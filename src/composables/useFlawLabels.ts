import { computed, getCurrentScope, ref, toValue, watch, type DeepReadonly, type MaybeRef } from 'vue';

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
// Successful writes survive partial failures and reads that lag behind the write.
const resolvedLabels = ref<Record<string, undefined | ZodFlawLabelType>>({});
const resolvedDeletedUuids = ref<Set<string>>(new Set());
const resolvedWrites = ref<Set<string>>(new Set());
const beforeWrites = ref<Record<string, ZodFlawLabelType>>({});

const normalized = (value: unknown) => value === '' ? null : value ?? null;

function compareLabelFields(base: undefined | ZodFlawLabelType, mine: ZodFlawLabelType, server: ZodFlawLabelType) {
  const editable: (keyof ZodFlawLabelType)[] = mine.type === FlawLabelTypeEnum.BU
    ? ['contributor']
    : ['state', 'contributor'];
  const edits = editable.filter(field => !jsonEquals(normalized(base?.[field]), normalized(mine[field])));
  const overlaps = edits.filter(field => !jsonEquals(normalized(base?.[field]), normalized(server[field]))
    && !jsonEquals(normalized(mine[field]), normalized(server[field])));
  const identical = edits.every(field => jsonEquals(normalized(mine[field]), normalized(server[field])));
  return { edits, overlaps, identical };
}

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
  superseded?: string[];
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
    return finishSavedLabels([...current.filter(label => !Object.keys(accepted).includes(label.name)
      && !resolvedDeletedUuids.value.has(label.uuid ?? '')),
    ...Object.values(accepted).filter((label): label is ZodFlawLabelType => label !== undefined)]);
  }

  // Refresh saved rows in place so the table watcher does not discard unsaved rows and markers.
  function syncResolvedLabels(refreshed: ZodFlawLabelType[]) {
    const pendingNames = new Set([...newLabels.value, ...updatedLabels.value, ...deletedLabels.value]);
    const freshByName = Object.fromEntries(refreshed.map(label => [label.name, label]));
    for (const name of new Set([...Object.keys(labels.value), ...Object.keys(freshByName)])) {
      if (!pendingNames.has(name)) {
        if (Object.hasOwn(freshByName, name)) labels.value[name] = freshByName[name];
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
      return saved && server.uuid && saved.uuid !== server.uuid
        && (server.uuid === originals.get(server.name)?.uuid || resolvedDeletedUuids.value.has(server.uuid))
        ? saved
        : server;
    }).filter(server => !resolvedDeletedUuids.value.has(server.uuid ?? ''));
    const acceptedRows = Object.values(accepted)
      .filter((label): label is ZodFlawLabelType => label !== undefined
      && (resolvedWrites.value.has(label.name) || retained.some(server => server.name === label.name))
      && !retained.some(server => server.name === label.name && server.uuid !== label.uuid));
    const merged = [
      ...retained.filter(label => !((Object.keys(accepted).includes(label.name) && !accepted[label.name])
      && !refreshed.some(server => server.name === label.name
      && server.uuid !== originals.get(label.name)?.uuid))
      && (!resolvedWrites.value.has(label.name) || accepted[label.name]?.uuid !== label.uuid
      || jsonEquals(label, accepted[label.name]))),
      ...acceptedRows.filter(label => !retained.some(server => server.name === label.name)
      || (resolvedWrites.value.has(label.name) && retained.some(server => server.uuid === label.uuid
      && !jsonEquals(server, label)))),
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
    let snapshot: ReturnType<typeof getFlaw> | undefined;
    for (const [index, result] of settled.entries()) {
      if (!sameEditor()) return { hasErrors: true };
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
        snapshot ??= getFlaw(flawUuid, true);
        const fresh = (await snapshot).labels ?? [];
        if (!sameEditor()) return { hasErrors: true };
        const server = fresh.find(label => label.name === operation.name);
        const base = loadedLabels[operation.name];
        const mine = labels.value[operation.name];
        if (operation.kind === 'delete' && !server) {
          if (response?.status === 404) operation.onSuccess();
          else hasErrors = true; // A 409 plus a missing read does not confirm deletion.
          continue;
        }
        if (mine.type !== FlawLabelTypeEnum.ALIAS && mine.type !== FlawLabelTypeEnum.CONTEXT_BASED
          && !(kind === 'update' && mine.type === FlawLabelTypeEnum.BU
          && server?.uuid === base?.uuid)) {
          hasErrors = true;
          continue;
        }
        const conflict = (field: string, local: unknown, remote: unknown, observed: undefined | ZodFlawLabelType) => {
          labelConflicts.value.push({ name: operation.name, field, mine: local, server: remote });
          pendingConflict.value[operation.name] = { kind,
            mine: { ...mine },
            name: operation.name,
            server: observed && { ...observed } };
        };
        if (operation.kind === 'create') {
          if (server) conflict('create', mine, server, server);
          else hasErrors = true;
          continue;
        }
        if (operation.kind === 'delete') {
          conflict('delete', mine, server, server);
          continue;
        }
        if (!server || !base || server.uuid !== base.uuid) {
          recheckLabels.delete(operation.name);
          if (!server && mine.type === FlawLabelTypeEnum.BU) {
            hasErrors = true; // BU labels are derived from affects and cannot be recreated manually.
          } else if (!server || (base && server.uuid !== base.uuid) || response?.status === 409) {
            conflict('update', mine, server, server);
          } else hasErrors = true;
          continue;
        }
        const { identical, overlaps } = compareLabelFields(base, mine, server);
        if (overlaps.length) {
          recheckLabels.delete(operation.name);
          for (const field of overlaps) conflict(field, mine[field], server[field], server);
          continue;
        }
        if (identical && response?.status !== 404) {
          recheckLabels.delete(operation.name);
          labels.value[operation.name] = server;
          resolvedLabels.value[operation.name] = server;
          updatedLabels.value.delete(operation.name);
          loadedLabels[operation.name] = deepCopyFromRaw(server);
          continue;
        }
        // The comparison read can be shared across operations; recheck just before this retry.
        const latest = (await getFlaw(flawUuid, true)).labels?.find(label => label.name === operation.name);
        if (!sameEditor()) return { hasErrors: true };
        if (!latest || latest.uuid !== base.uuid) {
          recheckLabels.delete(operation.name);
          conflict('update', mine, latest, latest);
          continue;
        }
        const checked = compareLabelFields(base, mine, latest);
        if (checked.overlaps.length) {
          recheckLabels.delete(operation.name);
          for (const field of checked.overlaps) conflict(field, mine[field], latest[field], latest);
          continue;
        }
        if (checked.identical) {
          recheckLabels.delete(operation.name);
          labels.value[operation.name] = latest;
          resolvedLabels.value[operation.name] = latest;
          updatedLabels.value.delete(operation.name);
          loadedLabels[operation.name] = deepCopyFromRaw(latest);
          continue;
        }
        const payload = { ...latest, ...Object.fromEntries(checked.edits.map(field => [field, mine[field]])) };
        let saved: { data?: ZodFlawLabelType } | undefined;
        try {
          saved = await updateLabel(flawUuid, payload) as { data?: ZodFlawLabelType } | undefined;
        } catch (error) {
          if (!sameEditor()) return { hasErrors: true };
          recheckLabels.add(operation.name);
          const status = (error as { response?: { status?: number } })?.response?.status;
          if (status === 409 || status === 404) {
            const latest = (await getFlaw(flawUuid, true)).labels?.find(label => label.name === operation.name);
            if (!sameEditor()) return { hasErrors: true };
            if (!latest || latest.uuid !== base.uuid) {
              conflict('update', mine, latest, latest);
            } else {
              const { overlaps } = compareLabelFields(base, mine, latest);
              for (const field of overlaps) conflict(field, mine[field], latest[field], latest);
            }
          }
          hasErrors = true;
          continue;
        }
        if (!sameEditor()) return { hasErrors: true };
        recheckLabels.delete(operation.name);
        labels.value[operation.name] = saved?.data ?? payload;
        operation.onSuccess(labels.value[operation.name]);
        beforeWrites.value[operation.name] = deepCopyFromRaw(latest);
      } catch {
        hasErrors = true;
      }
    }

    return { hasErrors: hasErrors || labelConflicts.value.length > 0 };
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
    const sameEditor = () => flaw.value.uuid === flawUuid && labels.value === pendingLabels
      && newLabels.value === newState && updatedLabels.value === updatedState
      && deletedLabels.value === deletedState && pendingConflict.value === pendingState;
    resolvingConflict = true;
    try {
      for (const operation of Object.values(pending)) {
        const name = operation.name;
        let accepted: undefined | ZodFlawLabelType;
        let wroteLabel = false;
        try {
          const server = (await getFlaw(flawUuid, true)).labels?.find(label => label.name === name);
          if (!sameEditor()) return false;
          // A fresh comparison is required: another analyst may have changed the label while the dialog was open.
          if (!jsonEquals(server ?? null, operation.server ?? null)) {
            // Keep the pending edit and dialog; choices made against the old value are no longer valid.
            pendingConflict.value[name] = { ...operation,
              server,
              superseded: operation.server?.uuid && operation.server.uuid !== server?.uuid
                ? [...(operation.superseded ?? []), operation.server.uuid]
                : operation.superseded,
              lastSeenUuid: server?.uuid ?? operation.lastSeenUuid ?? operation.server?.uuid };
            let current: LabelConflict[];
            if (operation.kind !== 'update') {
              current = [{ name, field: operation.kind, mine: operation.mine, server }];
            } else if (!server || server.uuid !== loadedLabels[name]?.uuid || server.type !== operation.mine.type) {
              current = [{ name, field: 'update', mine: operation.mine, server }];
            } else {
              const { overlaps } = compareLabelFields(loadedLabels[name], operation.mine, server);
              current = overlaps.map(field => ({ name, field, mine: operation.mine[field], server: server[field] }));
              if (!current.length) {
                // No choice is needed; the next Save can rebase the queued edit.
                recheckLabels.add(name);
                delete pendingConflict.value[name];
              }
            }
            labelConflicts.value = [...labelConflicts.value.filter(item => item.name !== name), ...current];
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
          if (operation.kind === 'update' && !server && takeMine
            && operation.mine.type === FlawLabelTypeEnum.BU) return false;
          if (operation.kind === 'update' && !server && takeMine) {
            const result = await createLabel(flawUuid, { ...operation.mine, uuid: undefined }) as
              { data?: ZodFlawLabelType } | undefined;
            accepted = result?.data ?? (await getFlaw(flawUuid, true)).labels?.find(label => label.name === name);
            if (!accepted?.uuid) return false;
            wroteLabel = true;
          }
          if (operation.kind === 'update' && server && choices[`${name}.update`] !== 'server') {
            const base = loadedLabels[name];
            const { edits } = compareLabelFields(base, operation.mine, server);
            const payload = choices[`${name}.update`] === 'mine'
              ? { ...server,
                  ...(operation.mine.type !== FlawLabelTypeEnum.BU && 'state' in operation.mine
                    ? { state: operation.mine.state }
                    : {}),
                  contributor: operation.mine.contributor ?? '' }
              : { ...server,
                  ...Object.fromEntries(edits.filter(field => choices[`${name}.${field}`] !== 'server')
                    .map(field => [field, operation.mine[field]])) };
            const result = !jsonEquals(payload, server)
              ? await updateLabel(flawUuid, payload) as { data?: ZodFlawLabelType } | undefined
              : undefined;
            wroteLabel = !jsonEquals(payload, server);
            accepted = result?.data ?? payload;
          }
          if (!sameEditor()) return false;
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
          for (const uuid of operation.superseded ?? []) {
            if (uuid !== server?.uuid) resolvedDeletedUuids.value.add(uuid);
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
    for (const name of updatedLabels.value) recheckLabels.add(name);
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
