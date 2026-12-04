import { computed, getCurrentScope, ref, toValue, watch, type MaybeRef } from 'vue';

import { useFlaw } from '@/composables/useFlaw';

import { createLabel, deleteLabel, fetchLabels, updateLabel } from '@/services/LabelsService';
import { getFlaw } from '@/services/FlawService';
import { FlawLabelTypeEnum, type ZodFlawLabelType } from '@/types/zodFlaw';
import { deepCopyFromRaw, jsonEquals } from '@/utils/helpers';

const labels = ref<Record<string, ZodFlawLabelType>>({});
const newLabels = ref<Set<string>>(new Set<string>());
const updatedLabels = ref<Set<string>>(new Set<string>());
const deletedLabels = ref<Set<string>>(new Set<string>());
export type LabelConflict = { field: string; mine: unknown; name: string; server: unknown };
const labelConflicts = ref<LabelConflict[]>([]);
let loadedLabels: Record<string, ZodFlawLabelType> = {};
const pendingConflict = ref<Record<string, {
  kind: 'create' | 'delete' | 'update'; mine: ZodFlawLabelType; name: string; server?: ZodFlawLabelType;
}>>({});

function initLabels(labelArray: null | undefined | ZodFlawLabelType[]) {
  loadedLabels = Object.fromEntries((Array.isArray(labelArray) ? labelArray : [])
    .map(label => [label.name, deepCopyFromRaw(label)]));
  labelConflicts.value = [];
  pendingConflict.value = {};
  labels.value = Array.isArray(labelArray)
    ? labelArray.reduce((acc: Record<string, ZodFlawLabelType>, label) => {
      acc[label.name] = label;
      return acc;
    }, {})
    : {};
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
          loadedLabels[newLabel] = deepCopyFromRaw(saved ?? labels.value[newLabel]);
        },
      });
    }

    for (const updatedLabel of updatedLabels.value) {
      if (deletedLabels.value.has(updatedLabel)) continue;
      operations.push({
        kind: 'update',
        name: updatedLabel,
        request: updateLabel(flawUuid, labels.value[updatedLabel]),
        onSuccess: (saved) => {
          updatedLabels.value.delete(updatedLabel);
          loadedLabels[updatedLabel] = deepCopyFromRaw(saved ?? labels.value[updatedLabel]);
        },
      });
    }

    for (const deletedLabel of deletedLabels.value) {
      operations.push({
        kind: 'delete',
        name: deletedLabel,
        request: deleteLabel(flawUuid, labels.value[deletedLabel]),
        onSuccess: () => {
          deletedLabels.value.delete(deletedLabel);
          updatedLabels.value.delete(deletedLabel);
          delete labels.value[deletedLabel];
          delete loadedLabels[deletedLabel];
        },
      });
    }

    const settled = await Promise.allSettled(operations.map(({ request }) => request));

    let hasErrors = false;
    let successfulResolution = 0;
    for (const [index, result] of settled.entries()) {
      if (flaw.value.uuid !== flawUuid || labels.value !== labelState
        || newLabels.value !== newState || updatedLabels.value !== updatedState
        || deletedLabels.value !== deletedState) return { hasErrors: true };
      const operation = operations[index];
      if (result.status === 'fulfilled') {
        operation.onSuccess(operation.kind === 'delete'
          ? undefined
          : (result.value as { data?: ZodFlawLabelType })?.data);
        continue;
      }
      hasErrors = true;
      const response = (result.reason as { response?: { data?: { name?: string[] }; status?: number } })?.response;
      const isDuplicate = operation.kind === 'create' && response?.status === 400
        && response.data?.name?.some(message => /already exists/i.test(message));
      if (response?.status !== 409 && response?.status !== 404 && !isDuplicate) continue;
      const kind = operation.kind;
      try {
        const fresh = (await getFlaw(flawUuid, true)).labels ?? [];
        if (flaw.value.uuid !== flawUuid || labels.value !== labelState
          || newLabels.value !== newState || updatedLabels.value !== updatedState
          || deletedLabels.value !== deletedState) return { hasErrors: true };
        const server = fresh.find(label => label.name === operation.name);
        const base = loadedLabels[operation.name];
        const mine = labels.value[operation.name];
        if (mine.type !== FlawLabelTypeEnum.ALIAS && mine.type !== FlawLabelTypeEnum.CONTEXT_BASED) continue;
        const conflict = (field: string, local: unknown, remote: unknown) => {
          labelConflicts.value.push({ name: operation.name, field, mine: local, server: remote });
          pendingConflict.value[operation.name] = { kind,
            mine: { ...mine },
            name: operation.name,
            server: server && { ...server } };
        };
        if (operation.kind === 'create') {
          if (server && server.type === mine.type) conflict('create', mine, server);
          continue;
        }
        if (operation.kind === 'delete') {
          if (!server) {
            operation.onSuccess();
            successfulResolution++;
          } else {
            conflict('delete', mine, server);
          }
          continue;
        }
        if (!server || !base || server.uuid !== base.uuid) {
          if (!server || (base && server.uuid !== base.uuid) || response?.status === 409) {
            conflict('update', mine, server);
          }
          continue;
        }
        const editable: (keyof ZodFlawLabelType)[] = ['state', 'contributor'];
        const edits = editable.filter(field => !jsonEquals(base[field] ?? null, mine[field] ?? null));
        const overlaps = edits.filter(field => !jsonEquals(base[field] ?? null, server[field] ?? null)
          && !jsonEquals(mine[field] ?? null, server[field] ?? null));
        if (overlaps.length) {
          for (const field of overlaps) conflict(field, mine[field], server[field]);
          continue;
        }
        if (edits.every(field => jsonEquals(mine[field] ?? null, server[field] ?? null))) {
          labels.value[operation.name] = server;
          operation.onSuccess(server);
          successfulResolution++;
          continue;
        }
        const payload = { ...server, ...Object.fromEntries(edits.map(field => [field, mine[field]])) };
        const saved = await updateLabel(flawUuid, payload) as { data?: ZodFlawLabelType } | undefined;
        if (flaw.value.uuid !== flawUuid || labels.value !== labelState
          || newLabels.value !== newState || updatedLabels.value !== updatedState
          || deletedLabels.value !== deletedState) return { hasErrors: true };
        labels.value[operation.name] = saved?.data ?? payload;
        operation.onSuccess(labels.value[operation.name]);
        successfulResolution++;
      } catch {
        hasErrors = true;
      }
    }

    return { hasErrors: (hasErrors && successfulResolution < settled.filter(item => item.status === 'rejected').length)
      || labelConflicts.value.length > 0 };
  };

  async function resolveLabelConflict(choices: Record<string, 'mine' | 'server'>) {
    const pending = pendingConflict.value;
    if (!Object.keys(pending).length || labelConflicts.value.some(item => !choices[`${item.name}.${item.field}`])) {
      return false;
    }
    const flawUuid = flaw.value.uuid;
    const pendingLabels = labels.value;
    const pendingState = pendingConflict.value;
    for (const operation of Object.values(pending)) {
      const name = operation.name;
      let accepted: undefined | ZodFlawLabelType;
      try {
        const server = (await getFlaw(flawUuid, true)).labels?.find(label => label.name === name);
        if (flaw.value.uuid !== flawUuid || labels.value !== pendingLabels
          || pendingConflict.value !== pendingState) return false;
        // A fresh comparison is required: another analyst may have changed the label while the dialog was open.
        if (!jsonEquals(server ?? null, operation.server ?? null)) {
          // Keep the pending edit and dialog; choices made against the old value are no longer valid.
          pendingConflict.value[name] = { ...operation, server };
          labelConflicts.value = labelConflicts.value.map((item) => {
            if (item.name !== name) return item;
            const wholeLabel = server?.type !== operation.mine.type
              || item.field === 'create' || item.field === 'delete' || item.field === 'update';
            return { ...item, server: wholeLabel ? server : server?.[item.field as keyof ZodFlawLabelType] };
          });
          return 'changed';
        }
        if (server && server.type !== operation.mine.type && operation.kind === 'create') {
          // A same-name label of a different type cannot be replaced with PUT.
          return false;
        }
        const takeMine = labelConflicts.value.some(item => item.name === name
          && choices[`${item.name}.${item.field}`] === 'mine');
        if (operation.kind === 'create' && takeMine && server && server.type === FlawLabelTypeEnum.CONTEXT_BASED) {
          const payload = { ...server, state: operation.mine.state, contributor: operation.mine.contributor };
          const result = await updateLabel(flawUuid, payload) as { data?: ZodFlawLabelType } | undefined;
          accepted = result?.data ?? payload;
        }
        if (operation.kind === 'delete' && takeMine && server) await deleteLabel(flawUuid, server);
        if (operation.kind === 'update' && !server && takeMine) {
          const result = await createLabel(flawUuid, { ...operation.mine, uuid: undefined }) as
            { data?: ZodFlawLabelType } | undefined;
          accepted = result?.data ?? { ...operation.mine, uuid: undefined };
        }
        if (operation.kind === 'update' && server) {
          const base = loadedLabels[name];
          const editable = operation.mine.type === FlawLabelTypeEnum.BU ? ['contributor'] : ['state', 'contributor'];
          const edits = editable.filter(field => !jsonEquals(base?.[field as keyof ZodFlawLabelType] ?? null,
            operation.mine[field as keyof ZodFlawLabelType] ?? null));
          const payload = { ...server,
            ...Object.fromEntries(edits.filter(field =>
              choices[`${name}.update`] !== 'server'
              && choices[`${name}.${field}`] !== 'server')
              .map(field => [field, operation.mine[field as keyof ZodFlawLabelType]])) };
          const result = !jsonEquals(payload, server)
            ? await updateLabel(flawUuid, payload) as { data?: ZodFlawLabelType } | undefined
            : undefined;
          accepted = result?.data ?? payload;
        }
        if (flaw.value.uuid !== flawUuid || labels.value !== pendingLabels
          || pendingConflict.value !== pendingState) return false;
        newLabels.value.delete(name);
        updatedLabels.value.delete(name);
        deletedLabels.value.delete(name);
        if ((operation.kind === 'delete' && takeMine) || (operation.kind === 'update' && !server && !takeMine)) {
          delete labels.value[name];
          delete loadedLabels[name];
        } else {
          const saved = accepted ?? server;
          if (saved) {
            labels.value[name] = saved;
            loadedLabels[name] = deepCopyFromRaw(saved);
          }
        }
        delete pendingConflict.value[name];
        labelConflicts.value = labelConflicts.value.filter(item => item.name !== name);
      } catch {
        return false;
      }
    }
    return true;
  }

  function cancelLabelConflict() {
    pendingConflict.value = {};
    labelConflicts.value = [];
  }

  return {
    labels,
    labelConflicts,
    resolveLabelConflict,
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
