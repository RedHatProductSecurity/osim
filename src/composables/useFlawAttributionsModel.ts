import { toRef, watch, toRaw, type Ref } from 'vue';

import { useFlaw } from '@/composables/useFlaw';
import { createCatchHandler } from '@/composables/service-helpers';
import {
  isAlreadyDeleted,
  isAttributionConflict,
  isMissingAttribution,
  useAttributionCollision,
} from '@/composables/useAttributionCollision';

import type {
  ZodFlawReferenceType,
  ZodFlawType,
  ZodFlawAcknowledgmentType,
} from '@/types/zodFlaw';
import { deepCopyFromRaw, jsonEquals } from '@/utils/helpers';
import {
  ACKNOWLEDGMENT_FIELDS,
  REFERENCE_FIELDS,
  type AttributionItem,
} from '@/utils/attributionRebase';
import {
  postFlawReference,
  putFlawReference,
  deleteFlawReference,
  postFlawAcknowledgment,
  putFlawAcknowledgment,
  deleteFlawAcknowledgment,
} from '@/services/FlawService';

/**
 * Apply a save response to a live row without losing edits that landed
 * while the request was in flight: server-managed fields (uuid,
 * updated_dt, alerts) come from the response, while user-editable fields
 * keep the live value whenever it moved past the submitted snapshot.
 */
function applyResponseToLiveRow<TItem extends Record<string, any>>(
  live: TItem,
  sent: TItem,
  response: Record<string, any>,
  editableFields: readonly string[],
): TItem {
  const merged = { ...live, ...response } as Record<string, any>;
  for (const field of editableFields) {
    if (!jsonEquals((live as Record<string, any>)[field], (sent as Record<string, any>)[field])) {
      merged[field] = (live as Record<string, any>)[field];
    }
  }
  return merged as TItem;
}

/**
 * The collection baseline with each accepted row advanced to its
 * server-accepted copy; rows the baseline never saw (creates) append.
 */
function advanceAcceptedRows<TItem extends AttributionItem>(
  baseline: readonly TItem[],
  accepted: readonly TItem[],
): TItem[] {
  const acceptedByUuid = new Map(accepted.flatMap(item => item.uuid ? [[item.uuid, item] as const] : []));
  const advanced = baseline.map(row => acceptedByUuid.get(row.uuid) ?? row);
  const baselineUuids = new Set(baseline.map(row => row.uuid).filter(Boolean));
  return [...advanced, ...accepted.filter(item => item.uuid && !baselineUuids.has(item.uuid))];
}

export function useFlawAttributionsModel(flaw: Ref<ZodFlawType>, isSaving: Ref<boolean>, afterSaveSuccess: () => void) {
  const { acceptServerCollections, initialFlaw } = useFlaw();
  const flawReferences: Ref<ZodFlawReferenceType[]> = toRef(flaw.value, 'references');
  const flawAcknowledgments: Ref<ZodFlawAcknowledgmentType[]> = toRef(flaw.value, 'acknowledgments');

  // Nested saves share one isSaving window: per-item operations must not end
  // the surrounding list save early, so only the outermost save clears the flag.
  let savingDepth = 0;

  function startSaving() {
    savingDepth += 1;
    isSaving.value = true;
  }

  function finishSaving() {
    savingDepth = Math.max(0, savingDepth - 1);
    if (savingDepth === 0) isSaving.value = false;
  }

  watch(() => flaw.value.references, () => {
    flawReferences.value = flaw.value.references;
  });

  watch(() => flaw.value.acknowledgments, () => {
    flawAcknowledgments.value = flaw.value.acknowledgments;
  });

  /** Sync the concurrency token from a PUT response back into the list. */
  function syncReferenceResponse(
    reference: { uuid: string },
    sent: ZodFlawReferenceType,
    response?: { data?: any },
  ) {
    if (!response?.data) return;
    const index = flawReferences.value.findIndex(ref => ref.uuid === reference.uuid);
    if (index === -1) return;
    flawReferences.value[index] = applyResponseToLiveRow(
      flawReferences.value[index],
      sent,
      response.data,
      REFERENCE_FIELDS,
    );
  }

  /**
   * PUT a reference, always forwarding the options argument positionally.
   * Returns the accepted row: the copy the request sent overlaid with the
   * server response, so edits landing while the request was in flight cannot
   * read as saved.
   */
  async function putReference(
    reference: ZodFlawReferenceType,
    options?: { suppressConflictToast?: boolean },
  ): Promise<ZodFlawReferenceType> {
    const sent = deepCopyFromRaw(reference);
    const response = await putFlawReference(flaw.value.uuid, reference.uuid, reference as any, options);
    syncReferenceResponse(reference, sent, response);
    return { ...sent, ...response?.data };
  }

  async function updateReference(
    reference: { uuid: string } & ZodFlawReferenceType,
    options?: { suppressConflictToast?: boolean },
  ): Promise<ZodFlawReferenceType> {
    startSaving();
    try {
      if (options) {
        return await putReference(reference, options);
      }
      // Option-less callers keep the plain three-argument service call.
      const sent = deepCopyFromRaw(reference);
      const response = await putFlawReference(flaw.value.uuid, reference.uuid, reference as any);
      syncReferenceResponse(reference, sent, response);
      return { ...sent, ...response?.data };
    } finally {
      finishSaving();
    }
  }

  async function createReference(reference: ZodFlawReferenceType): Promise<ZodFlawReferenceType> {
    startSaving();
    try {
      const sent = deepCopyFromRaw(reference);
      const response = await postFlawReference(flaw.value.uuid, reference);

      // Update the local reference with the UUID from the server response.
      // The list holds reactive proxies, so match the raw objects underneath.
      if (response?.data?.uuid) {
        const index = flawReferences.value.findIndex(ref => toRaw(ref) === toRaw(reference));
        if (index !== -1) {
          flawReferences.value[index] = applyResponseToLiveRow(
            flawReferences.value[index],
            sent,
            response.data,
            REFERENCE_FIELDS,
          );
        }
      }
      return { ...sent, ...response?.data };
    } finally {
      finishSaving();
    }
  }

  async function deleteReference(referenceId: string) {
    startSaving();
    try {
      await deleteFlawReference(flaw.value.uuid, referenceId, { suppressErrorToast: true });
    } catch (error) {
      // A 404 or a 'does not exist' body means the server already dropped it.
      if (!isAlreadyDeleted(error) && !isMissingAttribution(error)) {
        createCatchHandler('Error deleting Reference:', false)(error);
        throw error;
      }
      flaw.value.references = flaw.value.references.filter(ref => ref.uuid !== referenceId);
      // Baseline the server-confirmed removal so the form stays clean for it.
      // initialFlaw exposes the baseline read-only; the clone detaches it.
      acceptServerCollections({
        references: initialFlaw.value.references.filter(ref => ref.uuid !== referenceId) as ZodFlawReferenceType[],
      });
    } finally {
      finishSaving();
    }
    afterSaveSuccess();
  }

  function cancelAddReference(reference: ZodFlawReferenceType) {
    flawReferences.value.splice(flawReferences.value.indexOf(reference), 1);
  }

  function addBlankReference(isEmbargoed: boolean) {
    flawReferences.value.push({
      description: '',
      type: 'ARTICLE',
      url: '',
      embargoed: isEmbargoed,
      updated_dt: null,
      uuid: '',
      alerts: [],
    });
  }

  async function createAcknowledgment(acknowledgment: ZodFlawAcknowledgmentType): Promise<ZodFlawAcknowledgmentType> {
    startSaving();
    try {
      const sent = deepCopyFromRaw(acknowledgment);
      const response = await postFlawAcknowledgment(flaw.value.uuid, acknowledgment);

      // Update the local acknowledgment with the UUID from the server response.
      // The list holds reactive proxies, so match the raw objects underneath.
      if (response?.data?.uuid) {
        const index = flawAcknowledgments.value.findIndex(ack => toRaw(ack) === toRaw(acknowledgment));
        if (index !== -1) {
          flawAcknowledgments.value[index] = applyResponseToLiveRow(
            flawAcknowledgments.value[index],
            sent,
            response.data,
            ACKNOWLEDGMENT_FIELDS,
          );
        }
      }
      return { ...sent, ...response?.data };
    } finally {
      finishSaving();
    }
  }

  async function deleteAcknowledgment(acknowledgmentId: string) {
    startSaving();
    try {
      await deleteFlawAcknowledgment(flaw.value.uuid, acknowledgmentId, { suppressErrorToast: true });
    } catch (error) {
      // A 404 or a 'does not exist' body means the server already dropped it.
      if (!isAlreadyDeleted(error) && !isMissingAttribution(error)) {
        createCatchHandler('Error deleting Acknowledgment:', false)(error);
        throw error;
      }
      flaw.value.acknowledgments = flaw.value.acknowledgments.filter(ack => ack.uuid !== acknowledgmentId);
      // Baseline the server-confirmed removal so the form stays clean for it.
      // initialFlaw exposes the baseline read-only; the clone detaches it.
      acceptServerCollections({
        acknowledgments: initialFlaw.value.acknowledgments.filter(
          ack => ack.uuid !== acknowledgmentId,
        ) as ZodFlawAcknowledgmentType[],
      });
    } finally {
      finishSaving();
    }
    afterSaveSuccess();
  }

  /** Sync the concurrency token from a PUT response back into the list. */
  function syncAcknowledgmentResponse(
    acknowledgment: { uuid: string },
    sent: ZodFlawAcknowledgmentType,
    response?: { data?: any },
  ) {
    if (!response?.data) return;
    const index = flawAcknowledgments.value.findIndex(ack => ack.uuid === acknowledgment.uuid);
    if (index === -1) return;
    flawAcknowledgments.value[index] = applyResponseToLiveRow(
      flawAcknowledgments.value[index],
      sent,
      response.data,
      ACKNOWLEDGMENT_FIELDS,
    );
  }

  /**
   * PUT an acknowledgment, always forwarding the options argument positionally.
   * Returns the accepted row: the copy the request sent overlaid with the
   * server response, so edits landing while the request was in flight cannot
   * read as saved.
   */
  async function putAcknowledgment(
    acknowledgment: ZodFlawAcknowledgmentType,
    options?: { suppressConflictToast?: boolean },
  ): Promise<ZodFlawAcknowledgmentType> {
    const sent = deepCopyFromRaw(acknowledgment);
    const response = await putFlawAcknowledgment(
      flaw.value.uuid,
      acknowledgment.uuid,
      acknowledgment as any,
      options,
    );
    syncAcknowledgmentResponse(acknowledgment, sent, response);
    return { ...sent, ...response?.data };
  }

  async function updateAcknowledgment(
    acknowledgment: ZodFlawAcknowledgmentType,
    options?: { suppressConflictToast?: boolean },
  ): Promise<ZodFlawAcknowledgmentType> {
    startSaving();
    try {
      if (options) {
        return await putAcknowledgment(acknowledgment, options);
      }
      // Option-less callers keep the plain three-argument service call.
      const sent = deepCopyFromRaw(acknowledgment);
      const response = await putFlawAcknowledgment(flaw.value.uuid, acknowledgment.uuid, acknowledgment as any);
      syncAcknowledgmentResponse(acknowledgment, sent, response);
      return { ...sent, ...response?.data };
    } finally {
      finishSaving();
    }
  }

  const {
    applyAttributionResolution,
    integrateServerAttributions,
    mergeServerAttributions,
    pendingAttributionConflict,
    stageAttributionConflicts,
  } = useAttributionCollision({
    acknowledgments: {
      create: createAcknowledgment,
      remove: (uuid) => {
        // The collision resolution issues raw deletes; its own error handling
        // keeps the dialog open, so only the toast is suppressed here.
        return deleteFlawAcknowledgment(flaw.value.uuid, uuid, { suppressErrorToast: true });
      },
      update: putAcknowledgment,
    },
    finishSaving,
    references: {
      create: createReference,
      remove: (uuid) => {
        // The collision resolution issues raw deletes; its own error handling
        // keeps the dialog open, so only the toast is suppressed here.
        return deleteFlawReference(flaw.value.uuid, uuid, { suppressErrorToast: true });
      },
      update: putReference,
    },
    startSaving,
  });

  async function saveReferences(references: ZodFlawReferenceType[]): Promise<ZodFlawReferenceType[]> {
    startSaving();
    // Bind the save to the flaw it started on: a navigation mid-save must not
    // write the remaining items against the newly loaded flaw.
    const originUuid = flaw.value.uuid;
    // Guards the baseline advance below: the baseline object is replaced on
    // every flaw load, so a mid-save reload must not receive this save's rows.
    const originBaseline = initialFlaw.value;
    const unsaved = [...references];
    const accepted: ZodFlawReferenceType[] = [];
    try {
      while (unsaved.length > 0) {
        // The baseline object is replaced on every flaw load: an identity
        // change means the flaw was reloaded mid-save, even when the uuid is
        // the same again, and the queued rows must not write against it.
        if (flaw.value.uuid !== originUuid || initialFlaw.value !== originBaseline) {
          // The save is incomplete: reject instead of resolving so callers
          // cannot report an abandoned, partial save as a success.
          throw new Error('useFlawAttributionsModel::saveReferences() abandoned: the flaw changed during the save');
        }
        const reference = unsaved[0];
        try {
          accepted.push(reference.uuid
            ? await updateReference(reference, { suppressConflictToast: true })
            : await createReference(reference));
          unsaved.shift();
        } catch (error) {
          if (!isAttributionConflict(error)) throw error;
          // Staging either opens the collision dialog (it rethrows so the list
          // stays dirty) or adopts the server state and finishes the save.
          const retried = await stageAttributionConflicts('references', error, unsaved, originUuid);
          accepted.push(...retried as ZodFlawReferenceType[]);
          break;
        }
      }
      // Baseline the rows the server accepted so the reconcile below compares
      // against what this save wrote, not the page-load copies: a newer server
      // change can then adopt instead of conflicting with no draft present,
      // while edits made after submission still read as dirty.
      if (flaw.value.uuid === originUuid && initialFlaw.value === originBaseline) {
        acceptServerCollections({
          references: advanceAcceptedRows(initialFlaw.value.references as ZodFlawReferenceType[], accepted),
        });
      }
      // Fold in server-side changes the save did not touch, staging any
      // both-side overlap it finds for the collision dialog.
      await integrateServerAttributions(originUuid);
    } finally {
      finishSaving();
    }
    // The queue can empty before the loop guard runs again: reject a save the
    // user navigated away from during its final write or reload so callers
    // cannot report it as a success. A failed same-flaw reload stays a
    // success; the server accepted those writes.
    if (flaw.value.uuid !== originUuid) {
      throw new Error('useFlawAttributionsModel::saveReferences() abandoned: the flaw changed during the save');
    }
    afterSaveSuccess();
    return accepted;
  }

  async function saveAcknowledgments(
    acknowledgments: ZodFlawAcknowledgmentType[],
  ): Promise<ZodFlawAcknowledgmentType[]> {
    startSaving();
    // Bind the save to the flaw it started on: a navigation mid-save must not
    // write the remaining items against the newly loaded flaw.
    const originUuid = flaw.value.uuid;
    // Guards the baseline advance below: the baseline object is replaced on
    // every flaw load, so a mid-save reload must not receive this save's rows.
    const originBaseline = initialFlaw.value;
    const unsaved = [...acknowledgments];
    const accepted: ZodFlawAcknowledgmentType[] = [];
    try {
      while (unsaved.length > 0) {
        // The baseline object is replaced on every flaw load: an identity
        // change means the flaw was reloaded mid-save, even when the uuid is
        // the same again, and the queued rows must not write against it.
        if (flaw.value.uuid !== originUuid || initialFlaw.value !== originBaseline) {
          // The save is incomplete: reject instead of resolving so callers
          // cannot report an abandoned, partial save as a success.
          throw new Error('useFlawAttributionsModel::saveAcknowledgments()'
            + ' abandoned: the flaw changed during the save');
        }
        const acknowledgment = unsaved[0];
        try {
          accepted.push(acknowledgment.uuid
            ? await updateAcknowledgment(acknowledgment, { suppressConflictToast: true })
            : await createAcknowledgment(acknowledgment));
          unsaved.shift();
        } catch (error) {
          if (!isAttributionConflict(error)) throw error;
          // Staging either opens the collision dialog (it rethrows so the list
          // stays dirty) or adopts the server state and finishes the save.
          const retried = await stageAttributionConflicts('acknowledgments', error, unsaved, originUuid);
          accepted.push(...retried as ZodFlawAcknowledgmentType[]);
          break;
        }
      }
      // Baseline the rows the server accepted so the reconcile below compares
      // against what this save wrote, not the page-load copies: a newer server
      // change can then adopt instead of conflicting with no draft present,
      // while edits made after submission still read as dirty.
      if (flaw.value.uuid === originUuid && initialFlaw.value === originBaseline) {
        acceptServerCollections({
          acknowledgments: advanceAcceptedRows(
            initialFlaw.value.acknowledgments as ZodFlawAcknowledgmentType[],
            accepted,
          ),
        });
      }
      // Fold in server-side changes the save did not touch, staging any
      // both-side overlap it finds for the collision dialog.
      await integrateServerAttributions(originUuid);
    } finally {
      finishSaving();
    }
    // The queue can empty before the loop guard runs again: reject a save the
    // user navigated away from during its final write or reload so callers
    // cannot report it as a success. A failed same-flaw reload stays a
    // success; the server accepted those writes.
    if (flaw.value.uuid !== originUuid) {
      throw new Error('useFlawAttributionsModel::saveAcknowledgments()'
        + ' abandoned: the flaw changed during the save');
    }
    afterSaveSuccess();
    return accepted;
  }

  function addBlankAcknowledgment(isEmbargoed: boolean) {
    flawAcknowledgments.value.push({
      name: '',
      affiliation: '',
      from_upstream: false,
      flaw: '',
      uuid: '',
      embargoed: isEmbargoed,
      created_dt: null,
      updated_dt: null,
      alerts: [],
    });
  }

  function cancelAddAcknowledgment(acknowledgment: ZodFlawAcknowledgmentType) {
    flawAcknowledgments.value.splice(flawAcknowledgments.value.indexOf(acknowledgment), 1);
  }

  return {
    flawReferences,
    flawAcknowledgments,
    saveAcknowledgments,
    saveReferences,
    addBlankReference,
    addBlankAcknowledgment,
    cancelAddReference,
    cancelAddAcknowledgment,
    createReference,
    updateReference,
    deleteReference,
    createAcknowledgment,
    updateAcknowledgment,
    deleteAcknowledgment,
    applyAttributionResolution,
    integrateServerAttributions,
    mergeServerAttributions,
    pendingAttributionConflict,
    stageAttributionConflicts,
  };
}
