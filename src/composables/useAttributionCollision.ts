import { shallowRef } from 'vue';

import { createCatchHandler } from '@/composables/service-helpers';
import { useFlaw } from '@/composables/useFlaw';

import type { ZodFlawAcknowledgmentType, ZodFlawReferenceType, ZodFlawType } from '@/types';
import { getFlaw } from '@/services/FlawService';
import { useToastStore } from '@/stores/ToastStore';
import {
  ACKNOWLEDGMENT_CONFIG,
  REFERENCE_CONFIG,
  applyAttributionChoices,
  itemsEqual,
  rebaseAttributionCollection,
  type AttributionChoiceResult,
  type AttributionConfig,
  type AttributionItem,
  type AttributionRebaseResult,
} from '@/utils/attributionRebase';
import { isFlawConflict, type CollisionChoice } from '@/utils/flawRebase';

/** Flaw collection keys holding references and acknowledgments. */
export type AttributionCollection = 'acknowledgments' | 'references';

/** Both attribution collections as last read from the server. */
export type ServerAttributions = Pick<ZodFlawType, 'acknowledgments' | 'references'>;

/** Staged rebase results behind the collision dialog, one per conflicted kind. */
export type PendingAttributionConflict = {
  acknowledgments: AttributionRebaseResult<ZodFlawAcknowledgmentType> | null;
  /** Flaw the conflict staged on; the resolution is bound to it. */
  flawUuid: string;
  references: AttributionRebaseResult<ZodFlawReferenceType> | null;
  /** Items an interrupted list save never wrote; resumed after confirmation. */
  residual: {
    acknowledgments: ZodFlawAcknowledgmentType[];
    references: ZodFlawReferenceType[];
  };
  /** Server collections the results were rebased against; the new save baseline. */
  server: ServerAttributions;
};

/** Item savers from useFlawAttributionsModel, reused by the retry and resolution paths. */
type AttributionItemSavers<TItem> = {
  /** Write a new item, returning the server-accepted row. */
  create: (item: TItem) => Promise<TItem>;
  remove: (uuid: string) => Promise<unknown>;
  /** Update an item, returning the server-accepted row. */
  update: (item: TItem, options?: { suppressConflictToast?: boolean }) => Promise<TItem>;
};

export type AttributionCollisionState = {
  acknowledgments: AttributionItemSavers<ZodFlawAcknowledgmentType>;
  /** Own the shared isSaving flag across a multi-write collision resolution. */
  finishSaving: () => void;
  references: AttributionItemSavers<ZodFlawReferenceType>;
  startSaving: () => void;
};

const CONFLICT_TOAST_TITLES: Record<AttributionCollection, string> = {
  acknowledgments: 'Error updating Acknowledgment:',
  references: 'Error updating Reference:',
};

/** 404 is an item the server no longer has; the dialog offers the local edit or the removal. */
export function isMissingAttribution(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('response' in error)) return false;
  return (error as { response?: { status?: number } }).response?.status === 404;
}

/** 409 is a stale updated_dt and 404 a server-side removal; both reconcile through the dialog. */
export function isAttributionConflict(error: unknown): boolean {
  return isFlawConflict(error) || isMissingAttribution(error);
}

/** The server reports the item is already gone; a local delete can treat it as done. */
export function isAlreadyDeleted(error: unknown): boolean {
  const response = (error as { response?: { data?: unknown; status?: number } })?.response;
  // Only a missing-item status counts: a 500 whose text happens to match is a
  // server error, not a completed deletion.
  if (response?.status !== 400 && response?.status !== 404) return false;
  const data = response?.data;
  const text = typeof data === 'string' ? data : JSON.stringify(data ?? '');
  return /does not exist/i.test(text);
}

type ResolvedRecreation<TItem> = {
  /** The cleared copy to POST as a new item. */
  item: TItem;
  /** The conflicted row's uuid; restored when the POST fails so the row stays linked to its conflict. */
  uuid: string;
};

type ResolvedAttributionCollection<TItem> = {
  /** The rewritten collection with server adoptions and user choices applied. */
  collection: TItem[];
  /** Cleared copies of items kept over a server removal, with the conflict uuid each belongs to. */
  recreate: ResolvedRecreation<TItem>[];
};

/**
 * Rewrite a collection from a rebase result. With choices, conflicted rows take
 * the picked side; without (the adopt path), only the non-conflicting server
 * changes fold in. Items without a uuid are local-new and pass through. Server
 * additions and resurrected rows append only when their uuid is not already
 * present, so a failed confirmation cannot duplicate them on retry.
 */
function resolveAttributionCollection<TItem extends AttributionItem>(
  current: readonly TItem[],
  result: AttributionRebaseResult<TItem>,
  outcome: AttributionChoiceResult<TItem> | null,
): ResolvedAttributionCollection<TItem> {
  const dropUuids = new Set(outcome?.drop ?? []);
  const keepMineByUuid = new Map((outcome?.keepMine ?? [])
    .flatMap(item => item.uuid ? [[item.uuid, item] as const] : []));
  const adoptServerByUuid = new Map((outcome?.adoptServer ?? [])
    .flatMap(item => item.uuid ? [[item.uuid, item] as const] : []));
  const adoptedUpdateByUuid = new Map(result.adoptedUpdates
    .flatMap(item => item.uuid ? [[item.uuid, item] as const] : []));
  const serverRemovals = new Set(result.adoptedRemovals);
  // applyAttributionChoices clears the uuid of kept removals, so recover those
  // rows as the removed rows minus the drops the user accepted.
  const recreateUuids = new Set(result.conflictedRows
    .filter(row => row.server === null && !dropUuids.has(row.uuid))
    .map(row => row.uuid));

  const recreate: ResolvedRecreation<TItem>[] = [];
  const presentUuids = new Set<string>();
  const kept = current.flatMap((item) => {
    const uuid = item.uuid;
    if (!uuid) return [item];
    if (dropUuids.has(uuid) || serverRemovals.has(uuid)) return [];
    if (recreateUuids.has(uuid)) {
      const cleared = { ...item, updated_dt: null, uuid: '' };
      recreate.push({ item: cleared, uuid });
      return [cleared];
    }
    presentUuids.add(uuid);
    const chosen = keepMineByUuid.get(uuid) ?? adoptServerByUuid.get(uuid) ?? adoptedUpdateByUuid.get(uuid);
    return [chosen ?? item];
  });
  const appended: TItem[] = [];
  for (const item of [...result.adoptedAdditions, ...(outcome?.adoptServer ?? [])]) {
    if (!item.uuid || presentUuids.has(item.uuid)) continue;
    presentUuids.add(item.uuid);
    appended.push(item);
  }
  return { collection: [...kept, ...appended], recreate };
}

/**
 * The items an interrupted list save never wrote: the whole unwritten queue
 * minus rows the staged dialog settles themselves. The row whose write failed
 * stays queued when the dialog shows another row (e.g. a token-only 409), so
 * the confirmation finishes writing it instead of silently dropping its edit.
 */
function residualItems<TItem extends AttributionItem>(
  result: AttributionRebaseResult<TItem>,
  unsaved: readonly TItem[],
): TItem[] {
  const conflictedUuids = new Set(result.conflictedRows.map(row => row.uuid));
  return unsaved.filter(item => !item.uuid || !conflictedUuids.has(item.uuid));
}

/** Re-save the items a conflict interrupted, stamped with the server tokens. */
async function retryUnsavedItems<TItem extends AttributionItem>(
  unsaved: readonly TItem[],
  current: readonly TItem[],
  serverItems: readonly TItem[],
  savers: AttributionItemSavers<TItem>,
): Promise<TItem[]> {
  const serverByUuid = new Map(serverItems.flatMap(item => item.uuid ? [[item.uuid, item] as const] : []));
  const accepted: TItem[] = [];
  for (const item of unsaved) {
    if (!item.uuid) {
      accepted.push(await savers.create(item));
      continue;
    }
    const local = current.find(currentItem => currentItem.uuid === item.uuid);
    // Adoption dropped items the server removed; nothing is left to save for them.
    if (!local) continue;
    const serverItem = serverByUuid.get(item.uuid);
    accepted.push(await savers.update(serverItem ? { ...local, updated_dt: serverItem.updated_dt } : local));
  }
  return accepted;
}

/** Re-save the picked sides: kept items, confirmed removals, and kept removals as new items. */
async function resaveResolvedChoices<TItem extends AttributionItem>(
  outcome: AttributionChoiceResult<TItem>,
  recreate: readonly ResolvedRecreation<TItem>[],
  savers: AttributionItemSavers<TItem>,
  onSaved: (uuid: string) => void,
): Promise<void> {
  for (const item of outcome.keepMine) {
    await savers.update(item);
    onSaved(item.uuid);
  }
  for (const uuid of outcome.keepRemoved) {
    await savers.remove(uuid);
    onSaved(uuid);
  }
  for (const { item } of recreate) {
    await savers.create(item);
  }
}

/** Drop a saved row from the pending conflict so a retry cannot replay it. */
function forgetResolvedRow<TItem extends AttributionItem>(
  result: AttributionRebaseResult<TItem>,
  uuid: string,
) {
  result.conflictedRows = result.conflictedRows.filter(row => row.uuid !== uuid);
}

/**
 * Adopted server updates the local copy cannot see yet. Converged updates —
 * the form already holds the server values, e.g. items it just saved — are
 * not changes worth reporting or adopting.
 */
function unseenServerUpdates<TItem extends AttributionItem, TField extends keyof TItem & string>(
  config: AttributionConfig<TItem, TField>,
  result: AttributionRebaseResult<TItem>,
  mine: readonly TItem[],
): TItem[] {
  const mineByUuid = new Map(mine.flatMap(item => item.uuid ? [[item.uuid, item] as const] : []));
  return result.adoptedUpdates.filter((serverItem) => {
    const local = mineByUuid.get(serverItem.uuid);
    return local === undefined || !itemsEqual(local, serverItem, config.fields);
  });
}

/** Labels for the items the server removed while the form left them alone. */
function removalLabels<TItem extends AttributionItem>(
  labelItem: (item: TItem) => string,
  removals: readonly string[],
  current: readonly TItem[],
): string[] {
  return removals.flatMap((uuid) => {
    const item = current.find(currentItem => currentItem.uuid === uuid);
    return item ? [labelItem(item)] : [];
  });
}

/** Mirrors useFlawModel's toastAdoptedFields for adopted reference and acknowledgment items. */
function toastAdoptedAttributions(labels: readonly string[]) {
  if (labels.length === 0) return;
  const { addToast } = useToastStore();
  addToast({
    title: 'Flaw saved with newer changes',
    body: `Kept your edits and took server updates for ${labels.join(', ')}.`,
    css: 'info',
  });
}

/** Companion to the adoption toast for items the server removed. */
function toastRemovedAttributions(labels: readonly string[]) {
  if (labels.length === 0) return;
  const { addToast } = useToastStore();
  addToast({
    title: 'Flaw saved with newer changes',
    body: `Kept your edits and took server removals for ${labels.join(', ')}.`,
    css: 'info',
  });
}

type AttributionKindMerge<TItem> = {
  /** Toast labels for the adopted changes the local copy cannot see. */
  adoptedLabels: string[];
  /** The working array: merged, or the local array when nothing applied. */
  collection: TItem[];
  /** Toast labels for the items the server removed. */
  removedLabels: string[];
  /** Conflicts staged for the dialog: the kind is neither applied nor baselined. */
  staged: boolean;
};

/**
 * Replace rows whose editable values match the server copy with that copy so
 * server-managed metadata (updated_dt, alerts) converges into the working
 * array. Without this, a metadata-only server change leaves the working row
 * stale against the advanced baseline and the flaw stays dirty forever.
 */
function syncMatchingRows<TItem extends AttributionItem, TField extends keyof TItem & string>(
  config: AttributionConfig<TItem, TField>,
  rows: readonly TItem[],
  serverItems: readonly TItem[],
): TItem[] {
  const serverByUuid = new Map(serverItems.flatMap(item => item.uuid ? [[item.uuid, item] as const] : []));
  return rows.map((item) => {
    const server = item.uuid ? serverByUuid.get(item.uuid) : undefined;
    return server && itemsEqual(item, server, config.fields) ? server : item;
  });
}

/**
 * Merge one collection against the server. Conflicts stage the collision
 * dialog and leave the local array untouched; otherwise server-only changes
 * the local copy cannot see adopt. Updates the form already holds — converged
 * with the server, e.g. items it just saved — adopt nothing and toast nothing,
 * but still settle the kind so its baseline can advance.
 */
function mergeAttributionKind<TItem extends AttributionItem, TField extends keyof TItem & string>(
  config: AttributionConfig<TItem, TField>,
  base: readonly TItem[],
  mine: TItem[],
  serverItems: readonly TItem[],
  stage: (result: AttributionRebaseResult<TItem>) => void,
): AttributionKindMerge<TItem> {
  const result = rebaseAttributionCollection(base, mine, serverItems, config);
  if (result.conflicts.length > 0) {
    stage(result);
    return { adoptedLabels: [], collection: mine, removedLabels: [], staged: true };
  }

  const unseenUpdates = unseenServerUpdates(config, result, mine);
  const acted = unseenUpdates.length > 0
    || result.adoptedAdditions.length > 0
    || result.adoptedRemovals.length > 0;
  if (!acted) {
    return {
      adoptedLabels: [],
      // Metadata-only server changes still sync into the working copy so it
      // does not stay dirty against the advanced baseline.
      collection: syncMatchingRows(config, mine, serverItems),
      removedLabels: [],
      staged: false,
    };
  }

  return {
    adoptedLabels: [
      ...unseenUpdates.map(config.itemLabel),
      ...result.adoptedAdditions.map(config.itemLabel),
    ],
    collection: syncMatchingRows(config, resolveAttributionCollection(mine, result, null).collection, serverItems),
    removedLabels: removalLabels(config.itemLabel, result.adoptedRemovals, mine),
    staged: false,
  };
}

/**
 * Reference and acknowledgment save conflicts for one flaw.
 * Create this inside useFlawAttributionsModel so the dialog and the save share one pending result.
 */
export function useAttributionCollision(state: AttributionCollisionState) {
  const { acceptServerCollections, flaw, initialFlaw } = useFlaw();
  const pendingAttributionConflict = shallowRef<null | PendingAttributionConflict>(null);

  /**
   * Fresh server collections; the flaw model itself is left untouched. Bound
   * to `originUuid` when given so a continuation that started on another flaw
   * cannot fetch, adopt, or write against the wrong one.
   */
  async function readServerAttributions(originUuid?: string): Promise<ServerAttributions> {
    const uuid = originUuid ?? flaw.value.uuid;
    if (!uuid) throw new Error('useAttributionCollision::readServerAttributions() flaw has no uuid');
    // The form instance the read started on; the baseline object is replaced
    // on every flaw load, so a same-flaw reload during the fetch must drop
    // the read before its stale snapshot merges into the reloaded form.
    const startBaseline = initialFlaw.value;
    const serverFlaw = await getFlaw(uuid, true);
    // The user may have navigated to another flaw while the fetch was in
    // flight; the fetched collections would not belong to the current flaw.
    if (flaw.value.uuid !== uuid || initialFlaw.value !== startBaseline) {
      throw new Error('useAttributionCollision::readServerAttributions() flaw changed during reload');
    }
    return { acknowledgments: serverFlaw.acknowledgments, references: serverFlaw.references };
  }

  /**
   * Rebase the other kind's retained result against the incoming snapshot so
   * every staged result pairs with the same server read its confirmation
   * baselines to. A retained result the fresh read settled is dropped: its
   * rows must not resolve against a snapshot they were not computed from.
   */
  function rebaseRetainedResult(
    kind: AttributionCollection,
    server: ServerAttributions,
  ): AttributionRebaseResult<ZodFlawAcknowledgmentType | ZodFlawReferenceType> | null {
    if (!pendingAttributionConflict.value?.[kind]) return null;
    const rebased = kind === 'references'
      ? rebaseAttributionCollection(
        // The rebase only reads the baseline; initialFlaw exposes it read-only.
        initialFlaw.value.references as ZodFlawReferenceType[],
        flaw.value.references,
        server.references,
        REFERENCE_CONFIG,
      )
      : rebaseAttributionCollection(
        // The rebase only reads the baseline; initialFlaw exposes it read-only.
        initialFlaw.value.acknowledgments as ZodFlawAcknowledgmentType[],
        flaw.value.acknowledgments,
        server.acknowledgments,
        ACKNOWLEDGMENT_CONFIG,
      );
    return rebased.conflicts.length > 0 ? rebased : null;
  }

  /** Stage one kind's rebase result, rebasing the other kind's retained result against the same snapshot. */
  function stagePending(
    kind: AttributionCollection,
    result: AttributionRebaseResult<ZodFlawAcknowledgmentType | ZodFlawReferenceType>,
    server: ServerAttributions,
    residual?: readonly (ZodFlawAcknowledgmentType | ZodFlawReferenceType)[],
  ) {
    // The other kind's retained result must pair with the snapshot this stage
    // will baseline to: rebase it against the fresh read, or drop it when
    // that read settled its conflict.
    const retained = rebaseRetainedResult(kind === 'references' ? 'acknowledgments' : 'references', server);
    const previous = pendingAttributionConflict.value;
    pendingAttributionConflict.value = {
      acknowledgments: kind === 'acknowledgments'
        ? result as AttributionRebaseResult<ZodFlawAcknowledgmentType>
        : retained as AttributionRebaseResult<ZodFlawAcknowledgmentType> | null,
      flawUuid: flaw.value.uuid,
      references: kind === 'references'
        ? result as AttributionRebaseResult<ZodFlawReferenceType>
        : retained as AttributionRebaseResult<ZodFlawReferenceType> | null,
      // An interrupted list save's remainder survives re-staging: only an
      // explicit replacement (a new interruption of the same kind) overrides it.
      residual: {
        acknowledgments: kind === 'acknowledgments' && residual !== undefined
          ? [...residual] as ZodFlawAcknowledgmentType[]
          : previous?.residual.acknowledgments ?? [],
        references: kind === 'references' && residual !== undefined
          ? [...residual] as ZodFlawReferenceType[]
          : previous?.residual.references ?? [],
      },
      server,
    };
  }

  /**
   * Drop a settled kind's staged result: a conflict the fresh read no longer
   * reports must not stay in the dialog resolving against an older snapshot.
   * With no kind still conflicting, the pending conflict itself is dropped.
   */
  function clearStagedKind(kind: AttributionCollection) {
    const pending = pendingAttributionConflict.value;
    if (!pending?.[kind]) return;
    pendingAttributionConflict.value = pending[kind === 'references' ? 'acknowledgments' : 'references']
      ? { ...pending, [kind]: null }
      : null;
  }

  /** Reject saver calls once the save's flaw stopped being the current flaw. */
  function bindSaversToFlaw<TItem>(
    savers: AttributionItemSavers<TItem>,
    originUuid: string,
  ): AttributionItemSavers<TItem> {
    const assertCurrentFlaw = () => {
      if (flaw.value.uuid !== originUuid) {
        throw new Error('useAttributionCollision:: attribution continuation bound to a different flaw');
      }
    };
    return {
      create: (item) => { assertCurrentFlaw(); return savers.create(item); },
      remove: (uuid) => { assertCurrentFlaw(); return savers.remove(uuid); },
      update: (item, options) => { assertCurrentFlaw(); return savers.update(item, options); },
    };
  }

  /**
   * Reconcile a 409/404 from an item save, bound to the flaw the save
   * targeted. Either stages the conflicts for the collision dialog and
   * rethrows the save error (so the edit list stays dirty), or adopts the
   * server changes and retries the remaining unsaved items, returning what
   * the retried writes accepted. A navigation away from the origin flaw
   * rethrows without staging or retrying.
   */
  async function stageAttributionConflicts(
    kind: AttributionCollection,
    error: unknown,
    unsaved: readonly (ZodFlawAcknowledgmentType | ZodFlawReferenceType)[],
    originUuid: string,
  ): Promise<(ZodFlawAcknowledgmentType | ZodFlawReferenceType)[]> {
    // Bind the whole continuation to the flaw the interrupted save targeted.
    // A navigation since the write must stop it before it reads, adopts, or
    // writes against the newly loaded flaw.
    if (flaw.value.uuid !== originUuid) {
      createCatchHandler(CONFLICT_TOAST_TITLES[kind], false)(error);
      throw error;
    }
    let server: ServerAttributions;
    try {
      server = await readServerAttributions(originUuid);
    } catch (reloadError) {
      console.error('useAttributionCollision::stageAttributionConflicts() failed to reload flaw', reloadError);
      createCatchHandler(CONFLICT_TOAST_TITLES[kind], false)(error);
      throw error;
    }

    if (kind === 'references') {
      const result = rebaseAttributionCollection(
        // The rebase only reads the baseline; initialFlaw exposes it read-only.
        initialFlaw.value.references as ZodFlawReferenceType[],
        flaw.value.references,
        server.references,
        REFERENCE_CONFIG,
      );
      if (result.conflicts.length > 0) {
        stagePending('references', result, server, residualItems(result, unsaved));
        throw error;
      }
      const resolved = resolveAttributionCollection(flaw.value.references, result, null);
      flaw.value.references = resolved.collection;
      return retryUnsavedItems(
        unsaved as readonly ZodFlawReferenceType[],
        resolved.collection,
        server.references,
        bindSaversToFlaw(state.references, originUuid),
      );
    }

    const result = rebaseAttributionCollection(
      // The rebase only reads the baseline; initialFlaw exposes it read-only.
      initialFlaw.value.acknowledgments as ZodFlawAcknowledgmentType[],
      flaw.value.acknowledgments,
      server.acknowledgments,
      ACKNOWLEDGMENT_CONFIG,
    );
    if (result.conflicts.length > 0) {
      stagePending('acknowledgments', result, server, residualItems(result, unsaved));
      throw error;
    }
    const resolved = resolveAttributionCollection(flaw.value.acknowledgments, result, null);
    flaw.value.acknowledgments = resolved.collection;
    return retryUnsavedItems(
      unsaved as readonly ZodFlawAcknowledgmentType[],
      resolved.collection,
      server.acknowledgments,
      bindSaversToFlaw(state.acknowledgments, originUuid),
    );
  }

  /** Write one kind's residual items; see resumeInterruptedSaves. */
  async function resumeResidualItems<TItem extends AttributionItem, TField extends keyof TItem & string>(
    kind: AttributionCollection,
    pending: PendingAttributionConflict,
    settledUuids: ReadonlySet<string>,
    savers: AttributionItemSavers<TItem>,
    current: readonly TItem[],
    serverItems: readonly TItem[],
    residual: readonly TItem[],
    config: AttributionConfig<TItem, TField>,
  ) {
    // Stamps for the writes come from the snapshot the choices paired with.
    const serverByUuid = new Map(serverItems.flatMap(item => item.uuid ? [[item.uuid, item] as const] : []));
    const unsaved = residual.filter(item => !item.uuid || !settledUuids.has(item.uuid));
    for (let index = 0; index < unsaved.length; index += 1) {
      const item = unsaved[index];
      if (flaw.value.uuid !== pending.flawUuid) return;
      try {
        if (!item.uuid) {
          await savers.create(item);
        } else {
          // The queue only identifies the row: write the reconciled values it
          // holds now, not the queued snapshot the interruption captured.
          const local = current.find(row => row.uuid === item.uuid);
          // The resolution rewrite may have dropped the row; nothing to write.
          if (!local) continue;
          const serverItem = serverByUuid.get(item.uuid);
          // A row the reconciliation already converged with the server copy
          // needs no write; sending it would only replay known values.
          if (serverItem && itemsEqual(local, serverItem, config.fields)) continue;
          await savers.update(
            serverItem ? { ...local, updated_dt: serverItem.updated_dt } : local,
            { suppressConflictToast: true },
          );
        }
      } catch (error) {
        if (!isAttributionConflict(error)) throw error;
        await stageAttributionConflicts(
          kind,
          error,
          unsaved.slice(index) as unknown as (ZodFlawAcknowledgmentType | ZodFlawReferenceType)[],
          pending.flawUuid,
        );
        return;
      }
    }
  }

  /**
   * Write the items a staged conflict interrupted the list save of, in order.
   * Rows the confirmed dialog settled are skipped; a conflicting write
   * re-stages the dialog with the remaining items, and any other error
   * propagates to the caller's failure path.
   */
  async function resumeInterruptedSaves(pending: PendingAttributionConflict) {
    // Rows this confirmation already settled: the dialog's writes own them.
    const settledUuids = new Set([
      ...pending.references?.conflictedRows ?? [],
      ...pending.acknowledgments?.conflictedRows ?? [],
    ].map(row => row.uuid));
    await resumeResidualItems(
      'references',
      pending,
      settledUuids,
      bindSaversToFlaw(state.references, pending.flawUuid),
      flaw.value.references,
      pending.server.references,
      pending.residual.references,
      REFERENCE_CONFIG,
    );
    await resumeResidualItems(
      'acknowledgments',
      pending,
      settledUuids,
      bindSaversToFlaw(state.acknowledgments, pending.flawUuid),
      flaw.value.acknowledgments,
      pending.server.acknowledgments,
      pending.residual.acknowledgments,
      ACKNOWLEDGMENT_CONFIG,
    );
  }

  /** Apply the dialog picks, baseline the resolved collections, and re-save the kept items. */
  async function applyAttributionResolution(choices: Readonly<Record<string, CollisionChoice>>) {
    const pending = pendingAttributionConflict.value;
    if (!pending) return;
    // The dialog belongs to the flaw the conflict staged on; a navigation since
    // then must not write the picks against the newly loaded flaw.
    if (flaw.value.uuid !== pending.flawUuid) return;

    const resolutions: {
      acknowledgments: {
        outcome: AttributionChoiceResult<ZodFlawAcknowledgmentType>;
        recreate: ResolvedRecreation<ZodFlawAcknowledgmentType>[];
      } | null;
      references: {
        outcome: AttributionChoiceResult<ZodFlawReferenceType>;
        recreate: ResolvedRecreation<ZodFlawReferenceType>[];
      } | null;
    } = { acknowledgments: null, references: null };

    const referencePending = pending.references;
    if (referencePending) {
      const outcome = applyAttributionChoices(referencePending.conflictedRows, choices);
      const resolved = resolveAttributionCollection(flaw.value.references, referencePending, outcome);
      flaw.value.references = resolved.collection;
      resolutions.references = { outcome, recreate: resolved.recreate };
    }
    const acknowledgmentPending = pending.acknowledgments;
    if (acknowledgmentPending) {
      const outcome = applyAttributionChoices(acknowledgmentPending.conflictedRows, choices);
      const resolved = resolveAttributionCollection(flaw.value.acknowledgments, acknowledgmentPending, outcome);
      flaw.value.acknowledgments = resolved.collection;
      resolutions.acknowledgments = { outcome, recreate: resolved.recreate };
    }

    // Own the shared isSaving flag for the whole resolution: the per-item
    // saves must not clear it while writes or conflicts are still pending,
    // or the dialog could accept a duplicate confirmation mid-resolution.
    state.startSaving();
    try {
      if (resolutions.references && referencePending) {
        await resaveResolvedChoices(
          resolutions.references.outcome,
          resolutions.references.recreate,
          bindSaversToFlaw(state.references, pending.flawUuid),
          uuid => forgetResolvedRow(referencePending, uuid),
        );
      }
      if (resolutions.acknowledgments && acknowledgmentPending) {
        await resaveResolvedChoices(
          resolutions.acknowledgments.outcome,
          resolutions.acknowledgments.recreate,
          bindSaversToFlaw(state.acknowledgments, pending.flawUuid),
          uuid => forgetResolvedRow(acknowledgmentPending, uuid),
        );
      }

      // The writes may have outlived a navigation to another flaw: this
      // flaw's staged collections must not re-baseline the newly loaded one.
      if (flaw.value.uuid !== pending.flawUuid) return;

      // Baseline only the kinds this resolution settled; the other kind keeps
      // its baseline so its own conflicts stay detectable.
      acceptServerCollections({
        ...(resolutions.references && { references: pending.server.references }),
        ...(resolutions.acknowledgments && { acknowledgments: pending.server.acknowledgments }),
      });
      pendingAttributionConflict.value = null;

      // Finish the list save the staged conflict interrupted: the items the
      // dialog did not settle still need writing before the save counts done.
      await resumeInterruptedSaves(pending);
      await integrateServerAttributions(pending.flawUuid);
    } catch (error) {
      // A failed write keeps the dialog open. Re-link rows whose recreation
      // POST never succeeded: restoring the conflict uuid undoes the blanking
      // that would otherwise pass them through as plain local-new rows on the
      // retry. Rows whose POST succeeded were already replaced in the form by
      // their server copy, so restoring them changes nothing.
      for (const recreation of [
        ...resolutions.references?.recreate ?? [],
        ...resolutions.acknowledgments?.recreate ?? [],
      ]) {
        recreation.item.uuid = recreation.uuid;
      }
      // Re-stage against the fresh server so the next confirmation does not
      // replay stale tokens or skip rows whose identity a previous attempt
      // already cleared.
      await refreshPendingAttributions();
      throw error;
    } finally {
      state.finishSaving();
    }
  }

  /**
   * Re-read the server and re-stage whatever still conflicts. Used after a
   * failed resolution write: the staged tokens may be stale and the form may
   * already hold partially applied choices.
   */
  async function refreshPendingAttributions(): Promise<void> {
    const previous = pendingAttributionConflict.value;
    let server: ServerAttributions;
    try {
      server = await readServerAttributions(previous?.flawUuid);
    } catch (error) {
      console.error('useAttributionCollision::refreshPendingAttributions() failed to reload flaw', error);
      return;
    }
    // The staged pending stays for the merge: a kind the fresh read still
    // conflicts re-stages through stagePending, which preserves its residual
    // queue — the rows an interrupted list save still has to write — while
    // kinds the fresh read settles drop through clearStagedKind.
    mergeServerAttributions(server);
  }

  /**
   * Fetch the server collections and fold them in. Runs after a save finishes:
   * just-saved items compare equal against their synced responses, so only
   * unseen server changes adopt. A flaw without a uuid has nothing to fetch.
   * `originUuid` binds the fetch to the flaw the save started on.
   */
  async function integrateServerAttributions(originUuid?: string): Promise<void> {
    const uuid = originUuid ?? flaw.value.uuid;
    if (!uuid) return;
    let server: ServerAttributions;
    try {
      server = await readServerAttributions(uuid);
    } catch (error) {
      console.error('useAttributionCollision::integrateServerAttributions() failed to reload flaw', error);
      return;
    }
    mergeServerAttributions(server);
  }

  /**
   * Fold server-side additions, updates, and removals of both kinds into the
   * local model, staging any both-side overlap for the collision dialog.
   * Returns the working arrays — merged, or still local when a kind staged
   * conflicts — for callers that apply them through a deferred setFlaw.
   * Settled kinds re-baseline, converged saves included; staged kinds do not,
   * so a canceled dialog can still surface its conflict on the next save.
   * A kind the fresh read settles also loses any earlier staged result, and
   * the pending conflict clears once no kind still conflicts.
   */
  function mergeServerAttributions(server: ServerAttributions): ServerAttributions {
    const referencesMerge = mergeAttributionKind(
      REFERENCE_CONFIG,
      // The rebase only reads the baseline; initialFlaw exposes it read-only.
      initialFlaw.value.references as ZodFlawReferenceType[],
      flaw.value.references,
      server.references,
      result => stagePending('references', result, server),
    );
    if (!referencesMerge.staged) {
      flaw.value.references = referencesMerge.collection;
      clearStagedKind('references');
    }

    const acknowledgmentsMerge = mergeAttributionKind(
      ACKNOWLEDGMENT_CONFIG,
      // The rebase only reads the baseline; initialFlaw exposes it read-only.
      initialFlaw.value.acknowledgments as ZodFlawAcknowledgmentType[],
      flaw.value.acknowledgments,
      server.acknowledgments,
      result => stagePending('acknowledgments', result, server),
    );
    if (!acknowledgmentsMerge.staged) {
      flaw.value.acknowledgments = acknowledgmentsMerge.collection;
      clearStagedKind('acknowledgments');
    }

    acceptServerCollections({
      ...(!referencesMerge.staged && { references: server.references }),
      ...(!acknowledgmentsMerge.staged && { acknowledgments: server.acknowledgments }),
    });
    toastAdoptedAttributions([...referencesMerge.adoptedLabels, ...acknowledgmentsMerge.adoptedLabels]);
    toastRemovedAttributions([...referencesMerge.removedLabels, ...acknowledgmentsMerge.removedLabels]);
    return { acknowledgments: acknowledgmentsMerge.collection, references: referencesMerge.collection };
  }

  return {
    applyAttributionResolution,
    integrateServerAttributions,
    mergeServerAttributions,
    pendingAttributionConflict,
    readServerAttributions,
    stageAttributionConflicts,
  };
}
