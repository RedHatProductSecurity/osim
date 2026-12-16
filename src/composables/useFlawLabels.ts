import { computed, getCurrentScope, ref, toValue, watch, type DeepReadonly, type MaybeRef } from 'vue';

import { useFlaw } from '@/composables/useFlaw';

import { createLabel, deleteLabel, fetchLabels, updateLabel } from '@/services/LabelsService';
import { FlawLabelTypeEnum, type ZodFlawLabelType } from '@/types/zodFlaw';
import { deepCopyFromRaw, jsonEquals } from '@/utils/helpers';

const labels = ref<Record<string, ZodFlawLabelType>>({});
const newLabels = ref<Set<string>>(new Set<string>());
const updatedLabels = ref<Set<string>>(new Set<string>());
const deletedLabels = ref<Set<string>>(new Set<string>());
const recheckLabels = new Set<string>();
export type LabelConflict = { field: string; mine: unknown; name: string; server: unknown };
const labelConflicts = ref<LabelConflict[]>([]);
// Successful writes survive partial failures and reads that lag behind the write.
const resolvedLabels = ref<Record<string, undefined | ZodFlawLabelType>>({});
const resolvedDeletedUuids = ref<Set<string>>(new Set());
const resolvedWrites = ref<Set<string>>(new Set());
const beforeWrites = ref<Record<string, ZodFlawLabelType>>({});

function clearResolvedLabels() {
  resolvedLabels.value = {};
  resolvedDeletedUuids.value = new Set();
  resolvedWrites.value = new Set();
  beforeWrites.value = {};
}

let loadedLabels: Record<string, ZodFlawLabelType> = {};
const pendingConflict = ref<Record<string, {
  kind: 'create' | 'delete' | 'update';
  lastSeenUuid?: string;
  mine: ZodFlawLabelType;
  name: string;
  server?: ZodFlawLabelType;
}>>({});

function initLabels(labelArray: null | undefined | ZodFlawLabelType[]) {
  recheckLabels.clear();
  loadedLabels = Object.fromEntries((Array.isArray(labelArray) ? labelArray : [])
    .map(label => [label.name, deepCopyFromRaw(label)]));
  labelConflicts.value = [];
  pendingConflict.value = {};
  clearResolvedLabels();
  labels.value = Object.fromEntries((Array.isArray(labelArray) ? labelArray : [])
    .map(label => [label.name, label]));
  newLabels.value = new Set();
  updatedLabels.value = new Set();
  deletedLabels.value = new Set();
}

export function useFlawLabels(initialLabels?: MaybeRef<ZodFlawLabelType[]>) {
  if (initialLabels !== undefined) {
    initLabels(toValue(initialLabels));
    // Re-initialize when the prop changes (e.g. after a flaw refetch discards pending edits).
    // Only set up the watcher inside an active scope; Vue auto-disposes it on unmount.
    if (getCurrentScope()) watch(() => toValue(initialLabels), initLabels);
  }

  const { flaw } = useFlaw();
  const areLabelsUpdated = computed(() =>
    newLabels.value.size > 0 || updatedLabels.value.size > 0 || deletedLabels.value.size > 0,
  );

  const isNewLabel = (label: ZodFlawLabelType) => newLabels.value.has(label.name);
  const isUpdatedLabel = (label: ZodFlawLabelType) => updatedLabels.value.has(label.name);
  const isDeletedLabel = (label: ZodFlawLabelType) => deletedLabels.value.has(label.name);

  function finishSavedLabels(merged: ZodFlawLabelType[]) {
    syncResolvedLabels(merged);
    clearResolvedLabels();
    return merged;
  }

  function applyConfirmedLabels(current: ZodFlawLabelType[]) {
    const accepted = resolvedLabels.value;
    return finishSavedLabels([...current.filter(label => !(label.name in accepted)
      && !resolvedDeletedUuids.value.has(label.uuid ?? '')),
    ...Object.values(accepted).filter((label): label is ZodFlawLabelType => label !== undefined)]);
  }

  // Refresh saved rows in place so the table watcher does not discard unsaved rows and markers.
  function syncResolvedLabels(refreshed: ZodFlawLabelType[]) {
    const pendingNames = new Set([...newLabels.value, ...updatedLabels.value, ...deletedLabels.value]);
    const freshByName = Object.fromEntries(refreshed.map(label => [label.name, label]));
    for (const name of new Set([...Object.keys(labels.value), ...Object.keys(freshByName)])) {
      if (!pendingNames.has(name)) {
        if (freshByName[name]) labels.value[name] = freshByName[name];
        else delete labels.value[name];
      }
    }
    loadedLabels = {
      ...Object.fromEntries(refreshed.map(label => [label.name, deepCopyFromRaw(label)])),
      ...Object.fromEntries([...updatedLabels.value].filter(name => loadedLabels[name])
        .map(name => [name, loadedLabels[name]])),
    };
  }

  // Reconcile the server snapshot with writes that may not appear in the read yet.
  function mergeSavedLabels(refreshed: ZodFlawLabelType[], baseline: DeepReadonly<ZodFlawLabelType[]>) {
    const accepted = resolvedLabels.value;
    const originals = new Map(baseline.map(label => [label.name, label]));
    const retained = refreshed.map((server) => {
      const saved = accepted[server.name];
      return saved && server.uuid && server.uuid === originals.get(server.name)?.uuid && saved.uuid !== server.uuid
        ? saved
        : server;
    }).filter(server => !resolvedDeletedUuids.value.has(server.uuid ?? ''));
    const acceptedRows = Object.values(accepted)
      .filter((label): label is ZodFlawLabelType => label !== undefined
      && (resolvedWrites.value.has(label.name) || retained.some(server => server.name === label.name))
      && !retained.some(server => server.name === label.name && server.uuid !== label.uuid));
    const newer = (label: ZodFlawLabelType) => {
      const before = beforeWrites.value[label.name];
      const saved = accepted[label.name];
      // Labels have no revision, so exclude both known stale snapshots after a retry.
      return !!before && !!saved && resolvedWrites.value.has(label.name) && saved.uuid === label.uuid
        && !jsonEquals(label, originals.get(label.name)) && !jsonEquals(label, before) && !jsonEquals(label, saved);
    };
    const merged = [
      ...retained.filter(label => !((label.name in accepted && !accepted[label.name])
      && !refreshed.some(server => server.name === label.name
      && server.uuid !== originals.get(label.name)?.uuid))
      && (!resolvedWrites.value.has(label.name) || accepted[label.name]?.uuid !== label.uuid || newer(label)
      || jsonEquals(label, accepted[label.name]))),
      ...acceptedRows.filter(label => !retained.some(server => server.name === label.name)
      || (resolvedWrites.value.has(label.name) && retained.some(server => server.uuid === label.uuid
      && !newer(server) && !jsonEquals(server, label)))),
    ];
    return finishSavedLabels(merged);
  }

  const updateLabels = async () => {
    if (!flaw.value) {
      return { hasErrors: false };
    }

    const flawUuid = flaw.value.uuid;
    const labelState = labels.value;
    const newState = newLabels.value;
    const updatedState = updatedLabels.value;
    const deletedState = deletedLabels.value;
    if (Object.keys(pendingConflict.value).length) return { hasErrors: true };
    labelConflicts.value = [];
    const operations: {
      kind: 'create' | 'delete' | 'update';
      name: string;
      onSuccess: (saved?: ZodFlawLabelType) => void;
      request: Promise<unknown>;
    }[] = [];
    for (const newLabel of newLabels.value) {
      operations.push({
        kind: 'create',
        name: newLabel,
        request: createLabel(flawUuid, labels.value[newLabel]),
        onSuccess: (saved) => {
          newLabels.value.delete(newLabel);
          if (saved && labels.value[newLabel]) labels.value[newLabel] = saved;
          loadedLabels[newLabel] = deepCopyFromRaw(saved ?? labels.value[newLabel]);
          if (saved?.uuid) {
            resolvedLabels.value[newLabel] = labels.value[newLabel];
            resolvedWrites.value.add(newLabel);
          }
        },
      });
    }

    for (const updatedLabel of updatedLabels.value) {
      if (deletedLabels.value.has(updatedLabel)) continue;
      operations.push({
        kind: 'update',
        name: updatedLabel,
        request: recheckLabels.has(updatedLabel)
          ? Promise.reject({ response: { status: 409 } })
          : updateLabel(flawUuid, labels.value[updatedLabel]),
        onSuccess: (saved) => {
          if (saved?.uuid && loadedLabels[updatedLabel]) {
            beforeWrites.value[updatedLabel] = deepCopyFromRaw(loadedLabels[updatedLabel]);
          }
          updatedLabels.value.delete(updatedLabel);
          recheckLabels.delete(updatedLabel);
          loadedLabels[updatedLabel] = deepCopyFromRaw(saved ?? labels.value[updatedLabel]);
          if (saved?.uuid) {
            resolvedLabels.value[updatedLabel] = saved;
            resolvedWrites.value.add(updatedLabel);
          }
        },
      });
    }

    for (const deletedLabel of deletedLabels.value) {
      operations.push({
        kind: 'delete',
        name: deletedLabel,
        request: deleteLabel(flawUuid, labels.value[deletedLabel]),
        onSuccess: () => {
          const deletedUuid = loadedLabels[deletedLabel]?.uuid;
          if (deletedUuid) resolvedDeletedUuids.value.add(deletedUuid);
          deletedLabels.value.delete(deletedLabel);
          updatedLabels.value.delete(deletedLabel);
          delete labels.value[deletedLabel];
          delete loadedLabels[deletedLabel];
          resolvedLabels.value[deletedLabel] = undefined;
        },
      });
    }

    let hasErrors = false;
    const sameEditor = () => flaw.value.uuid === flawUuid && labels.value === labelState
      && newLabels.value === newState && updatedLabels.value === updatedState
      && deletedLabels.value === deletedState;
    const settled = await Promise.allSettled(operations.map(({ request }) => request));
    for (const [index, result] of settled.entries()) {
      if (!sameEditor()) return { hasErrors: true };
      const operation = operations[index];
      if (result.status === 'fulfilled') {
        operation.onSuccess(operation.kind === 'delete'
          ? undefined
          : (result.value as { data?: ZodFlawLabelType })?.data);
        continue;
      }
      hasErrors = true;
    }

    return { hasErrors: hasErrors || labelConflicts.value.length > 0 };
  };

  function cancelLabelConflict() {
    recheckLabels.clear();
    pendingConflict.value = {};
    labelConflicts.value = [];
  }

  return {
    labels,
    labelConflicts,
    pendingConflict,
    resolvedLabels,
    resolvedDeletedUuids,
    resolvedWrites,
    beforeWrites,
    applyConfirmedLabels,
    mergeSavedLabels,
    clearResolvedLabels,
    syncResolvedLabels,
    cancelLabelConflict,
    newLabels,
    updatedLabels,
    deletedLabels,
    areLabelsUpdated,
    loadContextLabels,
    isNewLabel,
    isUpdatedLabel,
    isDeletedLabel,
    updateLabels,
  };
}

async function loadContextLabels(): Promise<string[]> {
  const storageKey = 'osim-context-labels';
  const storedLabels = sessionStorage.getItem(storageKey);
  if (storedLabels) {
    return JSON.parse(storedLabels);
  }

  const labels = (await fetchLabels())
    .filter(({ type }) => type === FlawLabelTypeEnum.CONTEXT_BASED)
    .map(({ name }) => name);

  sessionStorage.setItem(storageKey, JSON.stringify(labels));

  return labels;
}
