import { computed, ref } from 'vue';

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
import { groupAffectConflicts } from '@/utils/affectRebase';
import { cvssFromChoices, hasCvssVector, replaceMatchingCvssScore } from '@/utils/cvssRebase';
import {
  flawBodyFromChoices,
  flawRebaseFieldLabel,
  formatCollisionValue,
  type CollisionChoice,
  type FlawRebaseField,
} from '@/utils/flawRebase';
import { deepCopyFromRaw, jsonEquals, mergeBy } from '@/utils/helpers';
import {
  flawSources,
  flawImpacts,
  flawIncidentStates,
  ZodFlawFormSchema,
  ZodFlawSchema,
  type ZodAffectCVSSType,
  type ZodFlawCVSSType,
  type ZodFlawType,
  type ZodAffectType,
} from '@/types';

import { createSuccessHandler, createCatchHandler } from './service-helpers';
import { useAffectsModel } from './useAffectsModel';
import { useCollisionConflict } from './useCollisionConflict';
import { pendingCvssConflict } from './cvssConflictState';
import { AffectReloadDiscarded } from './sessionErrors';

// Map field names to feature names for programmatic feedback
const FieldToFeatureName: Record<string, string> = {
  cwe_id: 'suggest-cwe',
  impact: 'suggest-impact',
  _cvss3_vector: 'suggest-cvss',
  statement: 'suggest-statement',
  mitigation: 'suggest-mitigation',
};

function labelValue(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return formatCollisionValue(value);
  const label = value as Record<string, unknown>;
  return [
    ['Name', label.name],
    ['Type', label.type === 'context_based' ? 'Context-based' : label.type],
    ['State', label.state],
    ['Contributor', label.contributor],
    ['Relevant', label.relevant],
    ['Reason', label.reason],
  ].filter(([, field]) => field !== undefined && field !== null)
    .map(([name, field]) => `${name}: ${formatCollisionValue(field)}`).join('\n');
}

export function useFlawModel() {
  const {
    acceptCvssBaseline,
    acceptDeletedCvssScores,
    acceptSavedAffects,
    acceptSavedCvssScores,
    acceptServerFlaw,
    clearCvssBaseline,
    flaw,
    initialFlaw,
    isFlawUpdated,
    setFlaw,
    setLateFlawField,
    syncSavedLabels,
  } = useFlaw();
  const savingRelated = ref(false);
  const activeSaves = ref(0);
  const isSaving = computed({
    get: () => activeSaves.value > 0 || savingRelated.value,
    set: (saving: boolean) => { savingRelated.value = saving; },
  });
  function beginSave() {
    activeSaves.value++;
  }
  function endSave() {
    activeSaves.value--;
  }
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

  const {
    cvssVector,
    cvssVersion,
    saveCvssScores,
    updateVector,
    wasFlawCvssModified,
  } = useCvssScores();

  const {
    actions: {
      acceptAffectCvssBaseline,
      applyAffectResolution,
      clearAffectCvssBaseline,
      initializeAffects,
      integrateServerAffects,
      removeAffects,
      resetSavedAffects,
      saveAffectCvss,
      saveAffects,
      stageAffectConflicts,
    },
    state: {
      currentAffects,
      pendingAffectConflict,
      removedAffects,
      wereAffectsEditedOrAdded,
    },
  } = useAffectsModel();

  const {
    applyConfirmedLabels, areLabelsUpdated, cancelLabelConflict, clearResolvedLabels, labelConflicts, labelLockEditor,
    labelLockFlawUuid, labelLockOperation, mergeSavedLabels, resolvedLabels,
    resolveLabelConflict, savingLabels, updateLabels,
  } = useFlawLabels();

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
    if (isSaving.value) return;
    beginSave();

    const validatedFlaw = validate();
    if (!validatedFlaw.success) {
      endSave();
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
      endSave();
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

  const showCollisionDialog = computed(() => pendingFlawConflict.value !== null
    || (pendingAffectConflict.value?.conflicts.length ?? 0) > 0
    || (pendingCvssConflict.value?.conflicts.length ?? 0) > 0 || labelConflicts.value.length > 0);

  const collisionConflicts = computed(() => labelConflicts.value.length
    ? labelConflicts.value.map(conflict => ({
      id: `${conflict.name}.${conflict.field}`,
      label: `Label ${conflict.name} (${conflict.field})`,
      mine: labelValue(conflict.mine),
      server: labelValue(conflict.server),
    }))
    : [
        ...(pendingFlawConflict.value?.conflicts ?? []).map(conflict => ({
          id: conflict.field,
          label: flawRebaseFieldLabel(conflict.field),
          mine: formatCollisionValue(conflict.mine),
          server: formatCollisionValue(conflict.server),
        })),
        ...groupAffectConflicts(pendingAffectConflict.value?.conflicts ?? []),
        ...(pendingCvssConflict.value?.conflicts ?? []).map(conflict => ({
          id: conflict.id,
          label: conflict.label,
          mine: conflict.mine,
          server: conflict.server,
        })),
      ]);

  function cancelCollisionDialog() {
    if (isSaving.value) return;
    if (Object.keys(resolvedLabels.value).length) applyConfirmedLabelsToFlaw();
    pendingFlawConflict.value = null;
    pendingAffectConflict.value = null;
    pendingCvssConflict.value = null;
    cancelLabelConflict();
  }

  function applyCvssResolution(choices: Record<string, CollisionChoice>) {
    const pending = pendingCvssConflict.value;
    if (!pending) return;
    for (const row of pending.scores) {
      const chosen = cvssFromChoices(row.local, row.server, row.formEdits, choices, row.scope);
      if (row.affectUuid) {
        const affect = currentAffects.value.find(item => item.uuid === row.affectUuid);
        if (!affect) continue;
        affect.cvss_scores = replaceMatchingCvssScore(
          affect.cvss_scores ?? [],
          chosen as ZodAffectCVSSType,
        );
        // Retry baseline is the conflict's server snapshot so untouched server fields
        // are not treated as analyst edits on the next rebase.
        if (row.server) {
          acceptAffectCvssBaseline(row.affectUuid, row.server);
        } else if (!chosen.uuid) {
          // Accepted server deletion: drop the score from the baseline so retry
          // does not send another DELETE.
          clearAffectCvssBaseline(row.affectUuid, row.issuer, row.version);
        }
        continue;
      }
      flaw.value.cvss_scores = replaceMatchingCvssScore(
        flaw.value.cvss_scores ?? [],
        chosen as ZodFlawCVSSType,
      );
      if (row.server) {
        acceptCvssBaseline(deepCopyFromRaw(row.server) as ZodFlawCVSSType);
      } else if (!chosen.uuid) {
        if (!hasCvssVector(chosen)) {
          // Accepted server deletion: drop from live form and baseline.
          const gone = (initialFlaw.value.cvss_scores ?? [])
            .filter(score => score.issuer === row.issuer && score.cvss_version === row.version)
            .flatMap(score => score.uuid ? [score.uuid] : []);
          if (gone.length) acceptDeletedCvssScores(gone);
        } else {
          // Recreate: keep the live vector; clear baseline so retry POSTs.
          clearCvssBaseline(row.issuer, row.version);
        }
      }
    }
    pendingCvssConflict.value = null;
  }

  function finishConfirmedAffects(deleteFailed: boolean, savedAffects: ZodAffectType[], saveFailed: boolean) {
    if (deleteFailed || saveFailed) {
      acceptSavedAffects(savedAffects);
      if (savedAffects.length) resetSavedAffects(savedAffects);
      return;
    }
    // Copy the affect list only. setFlaw would mark unsaved flaw fields and labels clean.
    setLateFlawField('affects', deepCopyFromRaw(currentAffects.value));
    initializeAffects(flaw.value.affects);
  }

  function applyConfirmedLabelsToFlaw() {
    const merged = applyConfirmedLabels(flaw.value.labels ?? []);
    flaw.value.labels?.splice(0, flaw.value.labels.length, ...merged);
    syncSavedLabels(merged);
  }

  function reconcileSavedLabels(updated: ZodFlawType) {
    const baseline = initialFlaw.value.labels ?? [];
    const pending = areLabelsUpdated.value || pendingFlawConflict.value || pendingAffectConflict.value;
    const edits = Object.fromEntries(Object.keys(flaw.value)
      .filter(key => key !== 'labels' && !jsonEquals(
        flaw.value[key as keyof ZodFlawType], initialFlaw.value[key as keyof ZodFlawType],
      )).map(key => [key, deepCopyFromRaw(flaw.value[key as keyof ZodFlawType])]));
    const overlap = Object.keys(edits).some((key) => {
      const field = key as keyof ZodFlawType;
      return !jsonEquals(updated[field], initialFlaw.value[field]) && !jsonEquals(updated[field], flaw.value[field]);
    });
    if (pending && !pendingFlawConflict.value && !overlap) {
      acceptServerFlaw(updated);
      Object.assign(flaw.value, edits);
    }
    const mergedLabels = mergeSavedLabels(updated.labels ?? [], baseline);
    if (pending || overlap) {
      flaw.value.labels?.splice(0, flaw.value.labels.length, ...mergedLabels);
      syncSavedLabels(mergedLabels);
    } else {
      setFlaw({ ...updated, affects: flaw.value.affects, labels: mergedLabels });
      Object.assign(flaw.value, edits);
    }
  }

  async function confirmCollisionDialog(choices: Record<string, CollisionChoice>) {
    if (isSaving.value) return;
    if (labelConflicts.value.length) {
      const flawUuid = flaw.value.uuid;
      const editorLabels = useFlawLabels().labels.value;
      const lockOperation = Symbol('label confirmation');
      const sameEditor = () => flaw.value.uuid === flawUuid && useFlawLabels().labels.value === editorLabels;
      beginSave();
      savingLabels.value = true;
      labelLockFlawUuid.value = flawUuid;
      labelLockEditor.value = editorLabels;
      labelLockOperation.value = lockOperation;
      try {
        const result = await resolveLabelConflict(choices);
        if (result === 'changed') {
          addToast({
            title: 'Label changed again',
            body: 'The label changed again. Review the latest value and choose a resolution again.',
            css: 'warning',
          });
        } else if (result === 'type-mismatch') {
          addToast({
            title: 'Label type changed',
            body: 'A label with this name has a different type. Cancel the resolution and reload to review it.',
            css: 'warning',
          });
        } else if (!result) {
          addToast({
            title: 'Could not resolve label conflict',
            body: 'The conflict is still open. Review your choices and try again.',
            css: 'warning',
          });
        } else {
          const updated = await getFlaw(flawUuid, true);
          if (sameEditor()) {
            reconcileSavedLabels(updated);
          }
        }
      } catch (error) {
        // The resolution may already have committed; keep its accepted rows in the saved baseline.
        if (sameEditor() && !labelConflicts.value.length && Object.keys(resolvedLabels.value).length) {
          applyConfirmedLabelsToFlaw();
        }
        createCatchHandler('Could not refresh Flaw', false)(error);
      } finally {
        if (!sameEditor() && labelLockOperation.value === lockOperation) clearResolvedLabels();
        if (labelLockOperation.value === lockOperation) {
          savingLabels.value = false;
          labelLockFlawUuid.value = undefined;
          labelLockEditor.value = undefined;
          labelLockOperation.value = undefined;
        }
        endSave();
      }
      return;
    }
    const pending = pendingFlawConflict.value;
    const affectPending = pendingAffectConflict.value;
    const cvssPending = pendingCvssConflict.value;
    const hasAffectConflict = (affectPending?.conflicts.length ?? 0) > 0;
    const hasCvssConflict = (cvssPending?.conflicts.length ?? 0) > 0;
    if (!pending && !hasAffectConflict && !hasCvssConflict) return;

    const approvedDeletes = (affectPending?.blockedDeletes ?? []).flatMap(affect =>
      affect.uuid && choices[`${affect.uuid}:deleted`] === 'mine' ? [affect.uuid] : []);
    const cvssAffectOnly = Boolean(
      hasCvssConflict && cvssPending?.scores.some(score => score.affectUuid) && !hasAffectConflict,
    );
    const retryFlawCvss = Boolean(cvssPending?.scores.some(score => !score.affectUuid));

    beginSave();
    try {
      if (pending) {
        const saved = await putFlaw(
          flaw.value.uuid,
          flawBodyFromChoices(pending.mine, pending.server, pending.formEdits, choices),
          shouldCreateJiraTask.value,
        );
        acceptServerFlaw(
          saved,
          pending.formEdits.filter(field => choices[field] === 'server'),
        );
        pendingFlawConflict.value = null;
        toastAdoptedFields(pending.adopted);
      }
      if (affectPending) {
        applyAffectResolution(choices);
        pendingAffectConflict.value = null;
      }
      applyCvssResolution(choices);
      const deleting = removedAffects.size > 0;
      let deletedUuids: string[] = [];
      let deleteFailed = false;
      if (deleting) {
        const removed = await removeAffects({ skipCheckFor: approvedDeletes });
        deletedUuids = removed.deletedUuids;
        deleteFailed = removed.hasErrors;
      }
      let savedAffects: ZodAffectType[] = [];
      let saveFailed = false;
      const saveAffectRows = hasAffectConflict || (wereAffectsEditedOrAdded.value && !cvssAffectOnly);
      if (saveAffectRows) {
        const saved = await saveAffects();
        savedAffects = saved.savedAffects;
        saveFailed = saved.hasErrors;
      } else if (cvssAffectOnly) {
        saveFailed = await saveAffectCvss();
      }
      // CVSS-only confirm must not full-reset when a queued delete finishes; that
      // would mark unrelated unsaved affect field edits clean.
      if (affectPending || saveAffectRows || (!cvssAffectOnly && (deleting || deletedUuids.length))) {
        finishConfirmedAffects(deleteFailed, savedAffects, saveFailed);
      }
      if (retryFlawCvss) {
        const originUuid = flaw.value.uuid;
        const savedScores = (await saveCvssScores())
          .filter((score): score is ZodFlawCVSSType => Boolean(score?.uuid));
        if (flaw.value.uuid !== originUuid) {
          throw new AffectReloadDiscarded();
        }
        // saveCvssScores already merged; keep a session uuid guard for navigation away.
        acceptSavedCvssScores(savedScores);
      }
      // Affects are saved before the flaw when the affect conflict stopped the queue first.
      // Leave the flaw updated_dt alone: copying a newer token here would hide a field collision.
      if (!pending && (isFlawUpdated.value || shouldCreateJiraTask.value)) {
        const validatedFlaw = validate();
        if (validatedFlaw.success) {
          const saved = await putFlawResolvingDisjointConflict({
            ...validatedFlaw.data,
            ...getAegisMetadataIfChanged(),
            updated_dt: flaw.value.updated_dt,
          });
          acceptServerFlaw(saved);
        }
      }
    } catch {
      // The save already shows the error. Leave the dialog open when a conflict remains.
    } finally {
      endSave();
    }
  }

  async function updateFlaw() {
    const { execute } = useNetworkQueue();
    const queue: (() => Promise<any>)[] = [];
    const afterSuccessQueue: (() => void)[] = [];
    const lockOperation = Symbol('label save');
    let ownsLabelLock = false;

    beginSave();
    const validatedFlaw = validate();

    if (!validatedFlaw.success) {
      endSave();
      return;
    }
    const savingFlawUuid = flaw.value.uuid;
    const submittedEditor = useFlawLabels().labels.value;
    const sameEditor = () => flaw.value.uuid === savingFlawUuid
      && useFlawLabels().labels.value === submittedEditor;
    const guardFlaw = () => {
      if (flaw.value.uuid !== savingFlawUuid) {
        throw new AffectReloadDiscarded();
      }
    };
    queue.push(async () => {
      guardFlaw();
      await integrateServerAffects();
    });
    // If the flaw is in triage and has no affects, we need to save the affects first
    if (isInTriageWithoutAffects.value && wereAffectsEditedOrAdded.value) {
      queue.push(async () => {
        guardFlaw();
        const response = await saveAffects();

        if (typeof response === 'object' && 'savedAffects' in response) {
          const { hasErrors, savedAffects } = response;
          // Always merge saved affects into flaw state (even on partial success)
          afterSuccessQueue.push(() => setFlaw(mergeBy(flaw.value.affects, savedAffects, 'uuid'), 'affects'));

          // Failed deletes may still be queued when this runs. A full reset would drop them.
          afterSuccessQueue.push(() => {
            if (hasErrors || removedAffects.size) resetSavedAffects(savedAffects);
            else initializeAffects(flaw.value.affects);
          });
        } else {
          afterSuccessQueue.push(() => setFlaw(response as ZodAffectType[], 'affects', false));
          afterSuccessQueue.push(() => initializeAffects(flaw.value.affects));
        }
      });
    }

    if (isFlawUpdated.value || shouldCreateJiraTask.value) {
      queue.push(async () => {
        guardFlaw();
        if (!sameEditor()) return;
        // Add aegis metadata if there are AI changes
        const payload = {
          ...validatedFlaw.data,
          ...getAegisMetadataIfChanged(),
        };
        let response: ZodFlawType;
        try {
          response = await putFlawResolvingDisjointConflict(payload);
        } catch (error) {
          if (pendingFlawConflict.value) await stageAffectConflicts();
          throw error;
        }
        // Keep the local labels reference while edits or conflicts remain; the watcher resets them on replacement.
        afterSuccessQueue.push(() => {
          if (!sameEditor()) return;
          setFlaw({
            ...response,
            affects: flaw.value.affects,
            ...(areLabelsUpdated.value || labelConflicts.value.length ? { labels: flaw.value.labels } : {}),
          });
        });
      },
      );
    }
    if (wasFlawCvssModified.value) {
      queue.push(async () => {
        guardFlaw();
        // Capture uuid, not object identity: a same-save parent PUT replaces the
        // flaw object before afterSuccessQueue runs.
        const originUuid = flaw.value.uuid;
        const response = await saveCvssScores();
        afterSuccessQueue.push(() => {
          if (flaw.value.uuid !== originUuid) return;
          // Merge written RH rows; do not wipe non-RH scores via setFlaw.
          acceptSavedCvssScores(response);
        });
      });
    }

    if (removedAffects.size) {
      queue.push(async () => {
        guardFlaw();
        const response = await removeAffects();

        if (response && typeof response === 'object' && 'deletedUuids' in response) {
          const { deletedUuids, hasErrors } = response;

          // Remove successfully deleted affects from flaw state
          if (deletedUuids.length > 0) {
            afterSuccessQueue.push(() =>
              setFlaw(flaw.value.affects.filter(({ uuid }) => uuid && !deletedUuids.includes(uuid)), 'affects'),
            );
          }

          // A later affect save owns the reset. Initializing here would drop edits
          // that save reports as failed, including a conflict still on screen.
          if (!hasErrors) {
            afterSuccessQueue.push(() => {
              if (!wereAffectsEditedOrAdded.value) initializeAffects(flaw.value.affects);
            });
          }
          // If hasErrors, failed deletions stay in removedAffects Set for retry
        }
      });
    }

    if (!isInTriageWithoutAffects.value && wereAffectsEditedOrAdded.value) {
      queue.push(async () => {
        guardFlaw();
        const response = await saveAffects();

        if (typeof response === 'object' && 'savedAffects' in response) {
          const { hasErrors, savedAffects } = response;
          // Always merge saved affects into flaw state (even on partial success)
          afterSuccessQueue.push(() => setFlaw(mergeBy(flaw.value.affects, savedAffects, 'uuid'), 'affects'));

          // Failed deletes may still be queued when this runs. A full reset would drop them.
          afterSuccessQueue.push(() => {
            if (hasErrors || removedAffects.size) resetSavedAffects(savedAffects);
            else initializeAffects(flaw.value.affects);
          });
        } else {
          afterSuccessQueue.push(() => setFlaw(response, 'affects', false));
          afterSuccessQueue.push(() => initializeAffects(flaw.value.affects));
        }
      });
    }

    if (areLabelsUpdated.value) {
      queue.push(async () => {
        guardFlaw();
        if (!sameEditor()) return;
        const editorLabels = submittedEditor;
        if (savingLabels.value && (labelLockFlawUuid.value === savingFlawUuid || !labelLockFlawUuid.value)
          && (!labelLockEditor.value || labelLockEditor.value === editorLabels)) return;
        savingLabels.value = true;
        labelLockFlawUuid.value = savingFlawUuid;
        labelLockOperation.value = lockOperation;
        labelLockEditor.value = editorLabels;
        ownsLabelLock = true;
        const { hasErrors } = await updateLabels();
        if (!sameEditor()) return;
        // Re-fetch the full flaw so backend side-effects (e.g. classification.state) are reflected.
        let updatedFlaw: ZodFlawType;
        try {
          updatedFlaw = await getFlaw(savingFlawUuid, true);
        } catch (error) {
          if (sameEditor()
            && !labelConflicts.value.length && Object.keys(resolvedLabels.value).length) {
            afterSuccessQueue.push(() => {
              if (!sameEditor()) return;
              applyConfirmedLabelsToFlaw();
            });
          }
          throw error;
        }
        if (!sameEditor()) return;
        // A label conflict is still awaiting a choice; replacing the flaw would reset the label editor.
        if (!labelConflicts.value.length) afterSuccessQueue.push(() => {
          if (!sameEditor()) return;
          if (Object.keys(resolvedLabels.value).length) {
            if (!updatedFlaw) return;
            reconcileSavedLabels(updatedFlaw);
          } else {
            setFlaw({
              ...updatedFlaw,
              affects: flaw.value.affects,
              // On partial failure, keep the local labels so unsaved/failed edits stay queued for retry
              ...(hasErrors ? { labels: flaw.value.labels } : {}),
            });
          }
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
      return;
    } finally {
      try {
        afterSaveSuccess(afterSuccessQueue);
      } finally {
        if (ownsLabelLock && labelLockOperation.value === lockOperation) {
          savingLabels.value = false;
          labelLockFlawUuid.value = undefined;
          labelLockOperation.value = undefined;
          labelLockEditor.value = undefined;
        }
      }
    }
  }

  async function afterSaveSuccess(queue?: (() => void)[]) {
    if (!queue) {
      savingRelated.value = false;
      return;
    }
    try {
      for (const fn of queue) fn();
    } finally {
      endSave();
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
    showCollisionDialog,
    updateFlaw,
    afterSaveSuccess,
    updateVector,
    ...useFlawCommentsModel(flaw, isSaving, afterSaveSuccess),
    ...useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess),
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
