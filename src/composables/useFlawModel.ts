import { computed, ref, shallowRef } from 'vue';

import { useRouter } from 'vue-router';
import { type ZodIssue } from 'zod';

import { useFlaw } from '@/composables/useFlaw';
import { useFlawCommentsModel } from '@/composables/useFlawCommentsModel';
import { useFlawAttributionsModel } from '@/composables/useFlawAttributionsModel';
import { useNetworkQueue } from '@/composables/useNetworkQueue';
import { useCvssScores, validateCvssVector } from '@/composables/useCvssScores';
import { useFlawLabels } from '@/composables/useFlawLabels';
import { useAegisMetadataTracking } from '@/composables/aegis/useAegisMetadataTracking';

import {
  getFlaw,
  getFlawBugzillaLink,
  getFlawOsimLink,
  postFlaw,
  putFlaw,
} from '@/services/FlawService';
import { AegisAIService } from '@/services/AegisAIService';
import { useDraftFlawStore } from '@/stores/DraftFlawStore';
import { useToastStore } from '@/stores/ToastStore';
import { useUserStore } from '@/stores/UserStore';
import {
  flawBodyFromChoices,
  flawRebaseFieldLabel,
  formatCollisionValue,
  type CollisionChoice,
  type FlawRebaseField,
} from '@/utils/flawRebase';
import { attributionDialogRows } from '@/utils/attributionRebase';
import { mergeBy } from '@/utils/helpers';
import {
  flawSources,
  flawImpacts,
  flawIncidentStates,
  ZodFlawFormSchema,
  ZodFlawSchema,
  type ZodFlawType,
  type ZodFlawAcknowledgmentType,
  type ZodFlawReferenceType,
  type ZodAffectType,
} from '@/types';

import { createSuccessHandler, createCatchHandler } from './service-helpers';
import { useAffectsModel } from './useAffectsModel';
import { useCollisionConflict } from './useCollisionConflict';

// Map field names to feature names for programmatic feedback
const FieldToFeatureName: Record<string, string> = {
  cwe_id: 'suggest-cwe',
  impact: 'suggest-impact',
  _cvss3_vector: 'suggest-cvss',
  statement: 'suggest-statement',
  mitigation: 'suggest-mitigation',
};

export function useFlawModel() {
  const { acceptServerCollections, acceptServerFlaw, flaw, initialFlaw, isFlawUpdated, setFlaw } = useFlaw();
  const isSaving = ref(false);
  const { addToast } = useToastStore();
  const { adopted, pendingFlawConflict, resolveFlawSave } = useCollisionConflict();
  const userStore = useUserStore();
  const shouldCreateJiraTask = ref(false);
  const { getAegisMetadata, hasAegisChanges } = useAegisMetadataTracking();
  const aegisService = new AegisAIService();

  function getAegisMetadataIfChanged() {
    if (!hasAegisChanges()) return {};
    // Keep local notes, bot flags, and other non-history metadata authoritative.
    const localMetadata = Object.fromEntries(
      Object.entries(flaw.value.aegis_meta ?? {}).filter(([, value]) => !Array.isArray(value)),
    );
    return { aegis_meta: { ...getAegisMetadata(), ...localMetadata } };
  }

  function getFlawFieldValue(fieldName: string): string {
    // Handle special field name mappings
    if (fieldName === '_cvss3_vector') {
      return cvssVector.value ?? '';
    }
    const value = (flaw.value as Record<string, unknown>)[fieldName];
    return value != null ? String(value) : '';
  }

  function getFlawFieldValueIfChanged(fieldName: string): null | string {
    const initialValue = (initialFlaw.value as Record<string, unknown>)[fieldName];
    const currentValue = getFlawFieldValue(fieldName);
    return (initialValue === currentValue) ? null : currentValue;
  }

  async function maybeReportProgrammaticFeedback() {
    if (flaw.value.embargoed) return;

    const aegisMetadata = getAegisMetadata();
    if (Object.keys(aegisMetadata).length === 0) return;

    const cveId = flaw.value.cve_id;
    if (!cveId) return;

    for (const [fieldName, changes] of Object.entries(aegisMetadata)) {
      const feature = FieldToFeatureName[fieldName];
      if (!feature || !changes.length) continue;

      // Sort changes by timestamp in descending order
      const sortedChanges = changes.toSorted(
        (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

      const mostRecentSuggestion = sortedChanges.find(change => change.type === 'AI' || change.type === 'AI-Bot');
      const submittedValue = getFlawFieldValueIfChanged(fieldName);

      // Skip if there was no original suggestion or if no change was made
      if (!mostRecentSuggestion || !submittedValue) continue;

      await aegisService.sendProgrammaticFeedback({
        feature,
        cveId,
        email: userStore.userEmail,
        suggested_value: Array.isArray(mostRecentSuggestion.value)
          ? JSON.stringify(mostRecentSuggestion.value)
          : mostRecentSuggestion.value,
        submitted_value: submittedValue,
      });
    }
  }

  const flawAttributionsModel = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);
  // Fall back to an inert collision API when no attribution model exists, so a
  // stubbed useFlawAttributionsModel cannot break the flaw model setup: the
  // fallback never reports a conflict and keeps the local collections.
  const attributionCollisionFallback = {
    applyAttributionResolution: async () => {},
    mergeServerAttributions: () => ({
      acknowledgments: flaw.value.acknowledgments,
      references: flaw.value.references,
    }),
    pendingAttributionConflict: shallowRef(null),
  };
  const {
    applyAttributionResolution,
    mergeServerAttributions,
    pendingAttributionConflict,
  } = flawAttributionsModel ?? attributionCollisionFallback;

  const {
    cvssVector,
    cvssVersion,
    saveCvssScores,
    updateVector,
    wasFlawCvssModified,
  } = useCvssScores();

  const {
    actions: { initializeAffects, removeAffects, resetSavedAffects, saveAffects },
    state: { currentAffects, removedAffects, wereAffectsEditedOrAdded },
  } = useAffectsModel();

  const { areLabelsUpdated, updateLabels } = useFlawLabels();

  const router = useRouter();
  const { saveDraftFlaw } = useDraftFlawStore();

  const bugzillaLink = computed(() => getFlawBugzillaLink(flaw.value));
  const osimLink = computed(() => getFlawOsimLink(flaw.value.uuid));
  const isInTriageWithoutAffects = computed(() =>
    flaw.value.classification?.state === 'TRIAGE'
    && flaw.value.affects.every(affect => !affect.uuid),
  );

  function isValid() {
    const flawForValidation = {
      ...flaw.value,
      affects: currentAffects.value,
    };

    return ZodFlawSchema.safeParse(flawForValidation).success;
  }

  async function createFlaw() {
    isSaving.value = true;

    const validatedFlaw = validate();
    if (!validatedFlaw.success) {
      isSaving.value = false;
      return;
    }
    // Remove any empty fields before request and add aegis metadata if there are AI changes
    const flawForPost: any = {
      ...Object.fromEntries(
        Object.entries(validatedFlaw.data).filter(([, value]) => value !== ''),
      ),
      ...getAegisMetadataIfChanged(),
    };
    try {
      // TODO: Refactor promise chain
      await postFlaw(flawForPost)
        .then(createSuccessHandler({ title: 'Success!', body: 'Flaw created' }))
        .then(async (response: any) => {
          flaw.value.uuid = response.uuid;
          saveDraftFlaw(flaw.value);
          if (flaw.value.acknowledgments.length > 0) {
            const acknowledgments = await flawAttributionsModel.saveAcknowledgments(flaw.value.acknowledgments);
            response.acknowledgments = acknowledgments;
          }
          if (flaw.value.references.length > 0) {
            const references = await flawAttributionsModel.saveReferences(flaw.value.references);
            response.references = references;
          }
          // Send programmatic feedback for AI suggestions
          await maybeReportProgrammaticFeedback();
          return response;
        })
        .catch(createCatchHandler('Error creating Flaw'))
        .finally(async () => {
          if (flaw.value.uuid) {
            if (wasFlawCvssModified.value) {
              await saveCvssScores()
                .catch(createCatchHandler('Error saving CVSS scores after creating Flaw'));
            }

            router.push({ name: 'flaw-details', params: { id: flaw.value.uuid } });
          }
        });
    } catch (error) {
      console.error('useFlawModel::createFlaw() Error when saving flaw:', error);
    } finally {
      isSaving.value = false;
    }
  }

  function validate() {
    const flawForValidation = {
      ...flaw.value,
      affects: currentAffects.value,
    };

    const validatedFlaw = ZodFlawSchema.safeParse(flawForValidation);
    if (!validatedFlaw.success) {
      const errorMessage = ({ message, path }: ZodIssue) => `${path.join('/')}: ${message}`;

      addToast({
        title: 'Flaw validation failed before submission',
        body: validatedFlaw.error.issues.map(errorMessage).join('\n '),
        css: 'warning',
      });
    }

    if (wasFlawCvssModified.value) {
      const validatedCVSS = validateCvssVector(cvssVector.value, cvssVersion.value);
      if (validatedCVSS !== null) {
        addToast({
          title: 'CVSS Vector validation failed',
          body: validatedCVSS,
          css: 'warning',
        });
        validatedFlaw.success = false;
      }
    }

    return validatedFlaw;
  }

  async function putFlawResolvingDisjointConflict(payload: ZodFlawType): Promise<ZodFlawType> {
    const saved = await resolveFlawSave(
      initialFlaw.value,
      payload,
      (body, suppressConflictToast) => (
        suppressConflictToast
          ? putFlaw(flaw.value.uuid, body, shouldCreateJiraTask.value, { suppressConflictToast: true })
          : putFlaw(flaw.value.uuid, body, shouldCreateJiraTask.value)
      ),
      () => getFlaw(flaw.value.uuid, true),
      createCatchHandler('Could not update Flaw', false),
    );
    toastAdoptedFields(adopted.value);
    return saved;
  }

  function toastAdoptedFields(fields: FlawRebaseField[]) {
    if (fields.length === 0) return;
    addToast({
      title: 'Flaw saved with newer changes',
      body: `Kept your edits and took server updates for ${fields.map(flawRebaseFieldLabel).join(', ')}.`,
      css: 'info',
    });
  }

  const collisionConflicts = computed(() => [
    ...(pendingFlawConflict.value?.conflicts ?? []).map(conflict => ({
      id: conflict.field,
      label: flawRebaseFieldLabel(conflict.field),
      mine: formatCollisionValue(conflict.mine),
      server: formatCollisionValue(conflict.server),
    })),
    ...attributionDialogRows([
      ...(pendingAttributionConflict.value?.references?.conflicts ?? []),
      ...(pendingAttributionConflict.value?.acknowledgments?.conflicts ?? []),
    ]),
  ]);

  function cancelCollisionDialog() {
    pendingFlawConflict.value = null;
    pendingAttributionConflict.value = null;
  }

  async function confirmCollisionDialog(choices: Record<string, CollisionChoice>) {
    if (isSaving.value) return;
    const pending = pendingFlawConflict.value;
    const attributionPending = pendingAttributionConflict.value;
    if (!pending && !attributionPending) return;

    isSaving.value = true;
    try {
      if (pending) {
        const originUuid = flaw.value.uuid;
        const saved = await putFlaw(
          originUuid,
          flawBodyFromChoices(pending.mine, pending.server, pending.formEdits, choices),
          shouldCreateJiraTask.value,
        );
        // A navigation while the PUT was in flight must not apply flaw A's
        // response to the newly loaded flaw's form and baseline.
        if (flaw.value.uuid === originUuid) {
          acceptServerFlaw(
            saved,
            Object.keys(choices).filter(field => choices[field] === 'server'),
          );
          // acceptServerFlaw leaves the collections dirty; fold the server's
          // collection changes in so they surface. Conflicts with local unsaved
          // edits re-open the dialog as attribution rows.
          mergeServerAttributions(saved);
        }
        pendingFlawConflict.value = null;
        toastAdoptedFields(pending.adopted);
      }
      // The choices bind to the rows the dialog showed. When a flaw-field
      // conflict was also pending, merging its PUT response may have
      // re-staged or settled the attribution conflicts: only apply the
      // reviewed choices while the reviewed pending is still the staged one.
      if (attributionPending && pendingAttributionConflict.value === attributionPending) {
        await applyAttributionResolution(choices);
      }
    } catch {
      // putFlaw and the attribution saves already show their errors. The flaw
      // pending stays open for a retry; a failed attribution save keeps its
      // conflict pending for another confirm.
    } finally {
      isSaving.value = false;
    }
  }

  async function updateFlaw() {
    const { execute } = useNetworkQueue();
    const queue: (() => Promise<any>)[] = [];
    const afterSuccessQueue: (() => void)[] = [];
    // The freshest server flaw this save saw. Every deferred setFlaw rebuilds
    // the whole baseline from the working model, so the attribution baseline
    // is restored from this after they all run. The union-typed initializer
    // keeps the queue callbacks' assignments visible to the restore: a bare
    // null would flow-narrow the variable to null outside those callbacks.
    let serverAttributionSource = null as null | ZodFlawType;
    // Baselines each staged kind's confirmation was computed against,
    // refreshed after every merge below. A merge that settles a kind advances
    // its baseline, so a later merge that stages the kind must restore the
    // newer baseline, not the pre-save snapshot: server values an earlier
    // merge adopted would otherwise read as local edits. initialFlaw exposes
    // the baseline read-only; the cast matches it back to the mutable shape
    // acceptServerCollections clones from.
    let stagedAttributionBaselines: null | Pick<ZodFlawType, 'acknowledgments' | 'references'> = null;

    /** Capture the baselines the merges so far left behind for the deferred restore. */
    function captureStagedBaselines(): Pick<ZodFlawType, 'acknowledgments' | 'references'> {
      return {
        acknowledgments: initialFlaw.value.acknowledgments as ZodFlawAcknowledgmentType[],
        references: initialFlaw.value.references as ZodFlawReferenceType[],
      };
    }

    // Snapshot before any queue item can run a deferred setFlaw, which
    // rebuilds the whole baseline from the working model: when no merge
    // accepts a server response, unsaved attribution edits must stay dirty
    // against this snapshot instead of reading as clean.
    const preSaveAttributionBaselines = captureStagedBaselines();
    // Bind the deferred restores to the flaw the save started on, mirroring
    // the resolution path: a navigation mid-save must not re-baseline the
    // newly loaded flaw with this flaw's collections.
    const savedFlawUuid = flaw.value.uuid;

    isSaving.value = true;
    const validatedFlaw = validate();

    if (!validatedFlaw.success) {
      isSaving.value = false;
      return;
    }
    // If the flaw is in triage and has no affects, we need to save the affects first
    if (isInTriageWithoutAffects.value && wereAffectsEditedOrAdded.value) {
      queue.push(async () => {
        const response = await saveAffects();

        if (typeof response === 'object' && 'savedAffects' in response) {
          const { hasErrors, savedAffects } = response;
          // Always merge saved affects into flaw state (even on partial success)
          afterSuccessQueue.push(() => setFlaw(mergeBy(flaw.value.affects, savedAffects, 'uuid'), 'affects'));

          // If no errors, do full reset; if partial success, only reset saved items
          if (hasErrors && resetSavedAffects) {
            afterSuccessQueue.push(() => resetSavedAffects(savedAffects));
          } else {
            afterSuccessQueue.push(() => initializeAffects(flaw.value.affects));
          }
        } else {
          afterSuccessQueue.push(() => setFlaw(response as ZodAffectType[], 'affects', false));
          afterSuccessQueue.push(() => initializeAffects(flaw.value.affects));
        }
      });
    }

    if (isFlawUpdated.value || shouldCreateJiraTask.value) {
      queue.push(async () => {
        // Add aegis metadata if there are AI changes
        const payload = {
          ...validatedFlaw.data,
          ...getAegisMetadataIfChanged(),
        };
        const response = await putFlawResolvingDisjointConflict(payload);
        // The response belongs to the saved flaw: a navigation since the PUT
        // must not reconcile it against — nor install it onto — the newly
        // loaded flaw's form and reference drafts.
        if (flaw.value.uuid !== savedFlawUuid) return;
        // Fold the server's collection changes into the local edits (staging
        // any both-side overlap for the collision dialog) before the deferred
        // setFlaw replaces the model wholesale.
        const mergedAttributions = mergeServerAttributions(response);
        serverAttributionSource = response;
        stagedAttributionBaselines = captureStagedBaselines();
        // Apply the new updated_dt with setFlaw after the queue. Writing it here remounts
        // FlawEditView (keyed on updated_dt) and drops pending label edits before they save.
        afterSuccessQueue.push(() => {
          // Ownership may have changed again while later queue items ran.
          if (flaw.value.uuid !== savedFlawUuid) return;
          setFlaw({
            ...response,
            affects: flaw.value.affects,
            acknowledgments: mergedAttributions.acknowledgments,
            references: mergedAttributions.references,
          });
        });
      },
      );
    }
    if (wasFlawCvssModified.value) {
      queue.push(async () => {
        const response = await saveCvssScores();
        afterSuccessQueue.push(() => setFlaw(response, 'cvss_scores'));
      });
    }

    if (removedAffects.size) {
      queue.push(async () => {
        const response = await removeAffects();

        if (response && typeof response === 'object' && 'deletedUuids' in response) {
          const { deletedUuids, hasErrors } = response;

          // Remove successfully deleted affects from flaw state
          if (deletedUuids.length > 0) {
            afterSuccessQueue.push(() =>
              setFlaw(flaw.value.affects.filter(({ uuid }) => uuid && !deletedUuids.includes(uuid)), 'affects'),
            );
          }

          // Only do full reset if all deletions succeeded
          if (!hasErrors) {
            afterSuccessQueue.push(() => initializeAffects(flaw.value.affects));
          }
          // If hasErrors, failed deletions stay in removedAffects Set for retry
        }
      });
    }

    if (!isInTriageWithoutAffects.value && wereAffectsEditedOrAdded.value) {
      queue.push(async () => {
        const response = await saveAffects();

        if (typeof response === 'object' && 'savedAffects' in response) {
          const { hasErrors, savedAffects } = response;
          // Always merge saved affects into flaw state (even on partial success)
          afterSuccessQueue.push(() => setFlaw(mergeBy(flaw.value.affects, savedAffects, 'uuid'), 'affects'));

          // If no errors, do full reset; if partial success, only reset saved items
          if (hasErrors && resetSavedAffects) {
            afterSuccessQueue.push(() => resetSavedAffects(savedAffects));
          } else {
            afterSuccessQueue.push(() => initializeAffects(flaw.value.affects));
          }
        } else {
          afterSuccessQueue.push(() => setFlaw(response, 'affects', false));
          afterSuccessQueue.push(() => initializeAffects(flaw.value.affects));
        }
      });
    }

    if (areLabelsUpdated.value) {
      queue.push(async () => {
        const { hasErrors } = await updateLabels();
        // Re-fetch the full flaw so side-effects on the backend (e.g. classification.state
        // changing to DONE when approved/rejected label is added) are reflected immediately.
        const updatedFlaw = await getFlaw(flaw.value.uuid, true);
        // The label refresh belongs to the saved flaw; a navigation since the
        // label save must not merge or install it onto the loaded flaw.
        if (flaw.value.uuid !== savedFlawUuid) return;
        // Fold the server's collection changes into the local edits before the
        // deferred setFlaw replaces the model wholesale.
        const mergedAttributions = mergeServerAttributions(updatedFlaw);
        serverAttributionSource = updatedFlaw;
        stagedAttributionBaselines = captureStagedBaselines();
        afterSuccessQueue.push(() => {
          // Ownership may have changed again while later queue items ran.
          if (flaw.value.uuid !== savedFlawUuid) return;
          setFlaw({
            ...updatedFlaw,
            affects: flaw.value.affects,
            acknowledgments: mergedAttributions.acknowledgments,
            references: mergedAttributions.references,
            // On partial failure, keep the local labels so unsaved/failed edits stay queued for retry
            ...(hasErrors ? { labels: flaw.value.labels } : {}),
          });
        });
      });
    }

    try {
      const result = await execute(...queue);
      // Send programmatic feedback for AI suggestions after successful save
      await maybeReportProgrammaticFeedback();
      return result;
    } catch (error) {
      console.error('useFlawModel::updateFlaw() Error updating flaw:', error);
      isSaving.value = false;
      return;
    } finally {
      // Deferred setFlaw calls (affects, CVSS, labels) rebuild the whole
      // baseline from the working model; restore the server attribution
      // baseline after them all so unsaved reference edits stay dirty. The
      // per-kind choice between the staged and server baselines lives in
      // baselineFor below.
      const attributionSource = serverAttributionSource;
      if (attributionSource) {
        /**
         * Baseline to restore for one kind, chosen between named
         * candidates: a kind still staged for the collision dialog keeps
         * the baseline its staging was computed against — captured after
         * the last merge, the server response when no merge captured one —
         * so a canceled dialog can still surface its conflict; a settled
         * kind baselines on the server response.
         */
        const restoreBaselineFor = <T>(
          stillStaged: boolean,
          stagedBaseline: T | undefined,
          serverBaseline: T,
        ): T => (stillStaged ? stagedBaseline ?? serverBaseline : serverBaseline);
        afterSuccessQueue.push(() => {
          // The baseline belongs to the saved flaw, mirroring the pre-save
          // restore: navigation away must not re-baseline the loaded flaw.
          if (flaw.value.uuid !== savedFlawUuid) return;
          const staged = pendingAttributionConflict.value;
          const captured = stagedAttributionBaselines;
          acceptServerCollections({
            acknowledgments: restoreBaselineFor(
              staged?.acknowledgments != null,
              captured?.acknowledgments,
              attributionSource.acknowledgments,
            ),
            references: restoreBaselineFor(
              staged?.references != null,
              captured?.references,
              attributionSource.references,
            ),
          });
        });
      } else {
        // No merge accepted a server response, but a deferred setFlaw from an
        // earlier queue item may still have rebuilt the whole baseline from
        // the working model; restore the pre-save baselines so unsaved
        // attribution edits stay dirty and detectable.
        afterSuccessQueue.push(() => {
          // The baseline belongs to the saved flaw; skip it when navigation
          // changed the loaded flaw, as the resolution path does.
          if (flaw.value.uuid !== savedFlawUuid) return;
          acceptServerCollections(preSaveAttributionBaselines);
        });
      }
      afterSaveSuccess(afterSuccessQueue);
    }
  }

  async function afterSaveSuccess(queue?: (() => void)[]) {
    isSaving.value = false;
    if (!queue) return;
    const promisedQueue = queue.map(fn => new Promise(fn));
    for (const promise of promisedQueue) {
      await promise;
    }
  }

  let cachedFormErrors: { ackCount: number; errors: FlawFormErrors; refCount: number } | null = null;

  const errors = computed(() => {
    const parsed = ZodFlawFormSchema.safeParse(flaw.value);
    const refCount = flaw.value.references?.length ?? 0;
    const ackCount = flaw.value.acknowledgments?.length ?? 0;
    if (parsed.success) {
      if (cachedFormErrors?.refCount === refCount && cachedFormErrors.ackCount === ackCount) {
        return cachedFormErrors.errors;
      }
      const next = blankFormErrors(refCount, ackCount);
      cachedFormErrors = { ackCount, errors: next, refCount };
      return next;
    }

    cachedFormErrors = null;
    return formErrorsFromIssues(parsed.error.issues, refCount, ackCount);
  });

  const toggleShouldCreateJiraTask = () => {
    shouldCreateJiraTask.value = !shouldCreateJiraTask.value;
  };

  return {
    isSaving,
    isValid,
    errors,
    flawSources,
    flawImpacts,
    flawIncidentStates,
    osimLink,
    bugzillaLink,
    areLabelsUpdated,
    shouldCreateJiraTask,
    toggleShouldCreateJiraTask,
    cancelCollisionDialog,
    collisionConflicts,
    confirmCollisionDialog,
    createFlaw,
    showCollisionDialog: computed(() => pendingFlawConflict.value !== null
    || pendingAttributionConflict.value !== null),
    updateFlaw,
    afterSaveSuccess,
    updateVector,
    ...useFlawCommentsModel(flaw, isSaving, afterSaveSuccess),
    ...flawAttributionsModel,
  };
}

type NestedFormError = Record<string, null | string>;

type FlawFormErrors = {
  acknowledgments: NestedFormError[];
  comment_zero: null | string;
  components: null | string;
  cve_description: null | string;
  cve_id: null | string;
  cwe_id: null | string;
  impact: null | string;
  major_incident_state: null | string;
  mitigation: null | string;
  owner: null | string;
  references: NestedFormError[];
  reported_dt: null | string;
  source: null | string;
  statement: null | string;
  title: null | string;
  unembargo_dt: null | string;
};

function blankFormErrors(refCount: number, ackCount: number): FlawFormErrors {
  return {
    acknowledgments: Array.from({ length: ackCount }, () => ({})),
    comment_zero: null,
    components: null,
    cve_description: null,
    cve_id: null,
    cwe_id: null,
    impact: null,
    major_incident_state: null,
    mitigation: null,
    owner: null,
    references: Array.from({ length: refCount }, () => ({})),
    reported_dt: null,
    source: null,
    statement: null,
    title: null,
    unembargo_dt: null,
  };
}

function formErrorsFromIssues(
  issues: { message: string; path: PropertyKey[] }[],
  refCount: number,
  ackCount: number,
): FlawFormErrors {
  const errors: FlawFormErrors = blankFormErrors(refCount, ackCount);
  for (const { message, path } of issues) {
    assignFormIssue(errors, path, message);
  }
  return errors;
}

function assignFormIssue(errors: FlawFormErrors, path: PropertyKey[], message: string) {
  if (path.length === 0) return;

  let cursor: Record<PropertyKey, unknown> = errors;
  for (let index = 0; index < path.length - 1; index++) {
    const key = path[index];
    const next = path[index + 1];
    const current = cursor[key];
    if (current == null || typeof current !== 'object') {
      cursor[key] = typeof next === 'number' ? [] : {};
    }
    cursor = cursor[key] as Record<PropertyKey, unknown>;
  }
  cursor[path[path.length - 1]] = message;
}
