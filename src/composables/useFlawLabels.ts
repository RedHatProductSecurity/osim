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
const savingLabels = ref(false);
const labelLockFlawUuid = ref<string>();
const labelLockOperation = ref<symbol>();
const labelLockEditor = ref<Record<string, ZodFlawLabelType>>();
const recheckLabels = new Set<string>();
export type LabelConflict = { field: string; mine: unknown; name: string; server: unknown };
const labelConflicts = ref<LabelConflict[]>([]);
// Accepted rows (including removals) from a partially resolved conflict stay scoped to this editor.
const resolvedLabels = ref<Record<string, undefined | ZodFlawLabelType>>({});
const resolvedDeletedUuids = ref<Set<string>>(new Set());
const resolvedWrites = ref<Set<string>>(new Set());
const beforeWrites = ref<Record<string, ZodFlawLabelType>>({});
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
  resolvedLabels.value = {};
  resolvedDeletedUuids.value = new Set();
  resolvedWrites.value = new Set();
  beforeWrites.value = {};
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

  // Refresh saved rows in place so the table watcher does not discard unsaved rows and markers.
  function syncResolvedLabels(refreshed: ZodFlawLabelType[]) {
    const pendingNames = new Set([...newLabels.value, ...updatedLabels.value, ...deletedLabels.value]);
    for (const label of refreshed) {
      if (!pendingNames.has(label.name)) labels.value[label.name] = label;
    }
    for (const name of Object.keys(resolvedLabels.value)) {
      const saved = refreshed.find(label => label.name === name);
      if (saved) labels.value[name] = saved;
      else delete labels.value[name];
    }
    for (const name of Object.keys(labels.value)) {
      if (!pendingNames.has(name) && !refreshed.some(label => label.name === name)) delete labels.value[name];
    }
    loadedLabels = {
      ...Object.fromEntries(refreshed.map(label => [label.name, deepCopyFromRaw(label)])),
      ...Object.fromEntries([...updatedLabels.value].filter(name => loadedLabels[name])
        .map(name => [name, loadedLabels[name]])),
    };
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
    // Keep the operation scope so the caller can own the save lock through reconciliation.
    {
      const settled = await Promise.allSettled(operations.map(({ request }) => request));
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
        const response = (result.reason as { response?: { data?: { name?: string[] }; status?: number } })?.response;
        const isDuplicate = operation.kind === 'create' && response?.status === 400
          && response.data?.name?.some(message => /already exists/i.test(message));
        if (response?.status !== 409 && response?.status !== 404 && !isDuplicate) {
          hasErrors = true;
          continue;
        }
        const kind = operation.kind;
        if (kind === 'update' && response?.status === 409) recheckLabels.add(operation.name);
        try {
          const fresh = (await getFlaw(flawUuid, true)).labels ?? [];
          if (flaw.value.uuid !== flawUuid || labels.value !== labelState
            || newLabels.value !== newState || updatedLabels.value !== updatedState
            || deletedLabels.value !== deletedState) return { hasErrors: true };
          const server = fresh.find(label => label.name === operation.name);
          const base = loadedLabels[operation.name];
          const mine = labels.value[operation.name];
          if (mine.type !== FlawLabelTypeEnum.ALIAS && mine.type !== FlawLabelTypeEnum.CONTEXT_BASED) {
            hasErrors = true;
            continue;
          }
          const conflict = (field: string, local: unknown, remote: unknown) => {
            labelConflicts.value.push({ name: operation.name, field, mine: local, server: remote });
            pendingConflict.value[operation.name] = { kind,
              mine: { ...mine },
              name: operation.name,
              server: server && { ...server } };
          };
          if (operation.kind === 'create') {
            if (server) conflict('create', mine, server);
            else hasErrors = true;
            continue;
          }
          if (operation.kind === 'delete') {
            if (!server) {
              operation.onSuccess();
            } else {
              conflict('delete', mine, server);
            }
            continue;
          }
          if (!server || !base || server.uuid !== base.uuid) {
            recheckLabels.delete(operation.name);
            if (!server || (base && server.uuid !== base.uuid) || response?.status === 409) {
              conflict('update', mine, server);
            } else hasErrors = true;
            continue;
          }
          const editable: (keyof ZodFlawLabelType)[] = ['state', 'contributor'];
          const normalized = (value: unknown) => value === '' ? null : value ?? null;
          const edits = editable.filter(field => !jsonEquals(normalized(base[field]), normalized(mine[field])));
          const overlaps = edits.filter(field => !jsonEquals(normalized(base[field]), normalized(server[field]))
            && !jsonEquals(normalized(mine[field]), normalized(server[field])));
          if (overlaps.length) {
            recheckLabels.delete(operation.name);
            for (const field of overlaps) conflict(field, mine[field], server[field]);
            continue;
          }
          if (edits.every(field => jsonEquals(normalized(mine[field]), normalized(server[field])))) {
            recheckLabels.delete(operation.name);
            labels.value[operation.name] = server;
            operation.onSuccess(server);
            continue;
          }
          const payload = { ...server, ...Object.fromEntries(edits.map(field => [field, mine[field]])) };
          let saved: { data?: ZodFlawLabelType } | undefined;
          try {
            saved = await updateLabel(flawUuid, payload) as { data?: ZodFlawLabelType } | undefined;
          } catch (error) {
            recheckLabels.add(operation.name);
            const status = (error as { response?: { status?: number } })?.response?.status;
            if (status === 409 || status === 404) {
              const latest = (await getFlaw(flawUuid, true)).labels?.find(label => label.name === operation.name);
              if (flaw.value.uuid !== flawUuid || labels.value !== labelState
                || newLabels.value !== newState || updatedLabels.value !== updatedState
                || deletedLabels.value !== deletedState) return { hasErrors: true };
              if (!latest || latest.uuid !== base.uuid || edits.some(field =>
                !jsonEquals(normalized(base[field]), normalized(latest[field]))
                && !jsonEquals(normalized(mine[field]), normalized(latest[field])))) {
                conflict('update', mine, latest);
              }
            }
            hasErrors = true;
            continue;
          }
          if (flaw.value.uuid !== flawUuid || labels.value !== labelState
            || newLabels.value !== newState || updatedLabels.value !== updatedState
            || deletedLabels.value !== deletedState) return { hasErrors: true };
          recheckLabels.delete(operation.name);
          labels.value[operation.name] = saved?.data ?? payload;
          operation.onSuccess(labels.value[operation.name]);
          beforeWrites.value[operation.name] = deepCopyFromRaw(server);
        } catch {
          hasErrors = true;
        }
      }

      return { hasErrors: hasErrors || labelConflicts.value.length > 0 };
    }
  };

  let resolvingConflict = false;
  async function resolveLabelConflict(choices: Record<string, 'mine' | 'server'>) {
    if (resolvingConflict) return false;
    const pending = pendingConflict.value;
    if (!Object.keys(pending).length || labelConflicts.value.some(item => !choices[`${item.name}.${item.field}`])) {
      return false;
    }
    const flawUuid = flaw.value.uuid;
    const pendingLabels = labels.value;
    const pendingState = pendingConflict.value;
    const newState = newLabels.value;
    const updatedState = updatedLabels.value;
    const deletedState = deletedLabels.value;
    resolvingConflict = true;
    try {
      for (const operation of Object.values(pending)) {
        const name = operation.name;
        let accepted: undefined | ZodFlawLabelType;
        let wroteLabel = false;
        try {
          const server = (await getFlaw(flawUuid, true)).labels?.find(label => label.name === name);
          if (flaw.value.uuid !== flawUuid || labels.value !== pendingLabels
            || newLabels.value !== newState || updatedLabels.value !== updatedState
            || deletedLabels.value !== deletedState || pendingConflict.value !== pendingState) return false;
          // A fresh comparison is required: another analyst may have changed the label while the dialog was open.
          if (!jsonEquals(server ?? null, operation.server ?? null)) {
            // Keep the pending edit and dialog; choices made against the old value are no longer valid.
            pendingConflict.value[name] = { ...operation,
              server,
              lastSeenUuid: server?.uuid ?? operation.lastSeenUuid ?? operation.server?.uuid };
            const replaced = operation.kind === 'update' && server?.uuid !== loadedLabels[name]?.uuid;
            labelConflicts.value = replaced
              ? [...labelConflicts.value.filter(item => item.name !== name),
                  { name, field: 'update', mine: operation.mine, server }]
              : labelConflicts.value.map((item) => {
                if (item.name !== name) return item;
                const wholeLabel = server?.type !== operation.mine.type
                  || item.field === 'create' || item.field === 'delete' || item.field === 'update';
                return { ...item, server: wholeLabel ? server : server?.[item.field as keyof ZodFlawLabelType] };
              });
            if (operation.kind === 'update' && server && server.uuid === loadedLabels[name]?.uuid) {
              for (const field of ['state', 'contributor'] as const) {
                if (!jsonEquals(loadedLabels[name][field] || null, operation.mine[field] || null)
                  && !jsonEquals(loadedLabels[name][field] || null, server[field] || null)
                  && !jsonEquals(operation.mine[field] || null, server[field] || null)
                  && !labelConflicts.value.some(item => item.name === name && item.field === field)) {
                  labelConflicts.value.push({ name, field, mine: operation.mine[field], server: server[field] });
                }
              }
            }
            return 'changed';
          }
          if (server && server.type !== operation.mine.type
            && (operation.kind === 'create' || operation.kind === 'update')
            && choices[`${name}.${operation.kind}`] === 'mine') {
            // A same-name label of a different type cannot be replaced with PUT.
            return 'type-mismatch';
          }
          const takeMine = labelConflicts.value.some(item => item.name === name
            && choices[`${item.name}.${item.field}`] === 'mine');
          if (operation.kind === 'create' && takeMine) {
            if (server?.type === FlawLabelTypeEnum.CONTEXT_BASED) {
              const payload = { ...server, state: operation.mine.state, contributor: operation.mine.contributor };
              const result = await updateLabel(flawUuid, payload) as { data?: ZodFlawLabelType } | undefined;
              wroteLabel = true;
              accepted = result?.data ?? payload;
            } else if (!server) {
              const result = await createLabel(flawUuid, operation.mine) as { data?: ZodFlawLabelType } | undefined;
              accepted = result?.data ?? (await getFlaw(flawUuid, true)).labels?.find(label => label.name === name);
              if (!accepted?.uuid) return false;
              wroteLabel = true;
            }
          }
          if (operation.kind === 'delete' && takeMine && server) await deleteLabel(flawUuid, server);
          if (operation.kind === 'update' && !server && takeMine) {
            const result = await createLabel(flawUuid, { ...operation.mine, uuid: undefined }) as
              { data?: ZodFlawLabelType } | undefined;
            accepted = result?.data ?? (await getFlaw(flawUuid, true)).labels?.find(label => label.name === name);
            if (!accepted?.uuid) return false;
            wroteLabel = true;
          }
          if (operation.kind === 'update' && server && choices[`${name}.update`] !== 'server') {
            const base = loadedLabels[name];
            const editable = operation.mine.type === FlawLabelTypeEnum.BU ? ['contributor'] : ['state', 'contributor'];
            const edits = editable.filter(field => !jsonEquals(base?.[field as keyof ZodFlawLabelType] || null,
              operation.mine[field as keyof ZodFlawLabelType] || null));
            const payload = choices[`${name}.update`] === 'mine'
              ? { ...server,
                  ...('state' in operation.mine ? { state: operation.mine.state } : {}),
                  contributor: operation.mine.contributor ?? '' }
              : { ...server,
                  ...Object.fromEntries(edits.filter(field => choices[`${name}.${field}`] !== 'server')
                    .map(field => [field, operation.mine[field as keyof ZodFlawLabelType]])) };
            const result = !jsonEquals(payload, server)
              ? await updateLabel(flawUuid, payload) as { data?: ZodFlawLabelType } | undefined
              : undefined;
            wroteLabel = !jsonEquals(payload, server);
            accepted = result?.data ?? payload;
          }
          if (flaw.value.uuid !== flawUuid || labels.value !== pendingLabels
            || newLabels.value !== newState || updatedLabels.value !== updatedState
            || deletedLabels.value !== deletedState || pendingConflict.value !== pendingState) return false;
          const removedUuid = !server && (operation.kind === 'update'
            ? loadedLabels[name]?.uuid
            : operation.lastSeenUuid ?? operation.server?.uuid);
          newLabels.value.delete(name);
          updatedLabels.value.delete(name);
          recheckLabels.delete(name);
          deletedLabels.value.delete(name);
          if ((operation.kind === 'delete' && (takeMine || !server))
            || (operation.kind === 'update' && !server && !takeMine)
            || (operation.kind === 'create' && !server && !takeMine)) {
            delete labels.value[name];
            delete loadedLabels[name];
          } else {
            const saved = accepted ?? server;
            if (saved) {
              labels.value[name] = saved;
              loadedLabels[name] = deepCopyFromRaw(saved);
            }
          }
          if (pendingConflict.value === pendingState) delete pendingConflict.value[name];
          labelConflicts.value = labelConflicts.value.filter(item => item.name !== name);
          resolvedLabels.value[name] = labels.value[name];
          if (wroteLabel) {
            resolvedWrites.value.add(name);
            if (server) beforeWrites.value[name] = deepCopyFromRaw(server);
          }
          if (removedUuid) resolvedDeletedUuids.value.add(removedUuid);
          if (operation.kind === 'delete' && takeMine && server?.uuid) resolvedDeletedUuids.value.add(server.uuid);
        } catch {
          return false;
        }
      }
      return true;
    } finally {
      resolvingConflict = false;
    }
  }

  function cancelLabelConflict() {
    if (resolvingConflict) return;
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
    syncResolvedLabels,
    resolveLabelConflict,
    cancelLabelConflict,
    newLabels,
    updatedLabels,
    deletedLabels,
    savingLabels,
    labelLockFlawUuid,
    labelLockOperation,
    labelLockEditor,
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
