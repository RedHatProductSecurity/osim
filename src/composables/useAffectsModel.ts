import { computed, reactive, readonly, toRaw, shallowRef, triggerRef } from 'vue';

import { createSharedComposable } from '@vueuse/core';

import {
  createCatchHandler,
  executeOperationsInParallel,
  showSuccessToast,
} from '@/composables/service-helpers';

import type { ZodAffectCVSSType, ZodAffectType, ZodFlawType } from '@/types';
import {
  deleteAffectCvssScore,
  deleteAffects,
  getAffect,
  postAffectCvssScore,
  postAffects,
  putAffectCvssScore,
} from '@/services/AffectService';
import { fileTrackingFor, findExistingTracker, parseTrackerId, updateExistingTracker } from '@/services/TrackerService';
import { AFFECT_REBASE_FIELDS, affectConflictLabel } from '@/utils/affectRebase';
import {
  type CvssScoreSnapshot,
  cvssScope,
  findMatchingCvssScore,
  hasCvssVector,
  isCvssWriteConflict,
  planCvssConflictRetry,
  replaceMatchingCvssScore,
} from '@/utils/cvssRebase';
import { affectRhCvss3, affectUUID, deepCopyFromRaw, jsonEquals, mergeBy } from '@/utils/helpers';

import {
  AffectReloadDiscarded,
  affectIdentityKey,
  affectWriteBody,
  bulkFailures,
  isAffectReloadDiscarded,
  isAlreadyDeleted,
  isDuplicateAffectFailure,
  useAffectCollision,
} from './useAffectCollision';
import {
  clearAffectCvssConflicts,
  recordCvssConflict,
} from './cvssConflictState';
import { CvssScoresConflict } from './sessionErrors';
import { useFlaw } from './useFlaw';

function flawStillLoaded(origin: ZodFlawType) {
  return useFlaw().flaw.value === origin;
}

type AffectSession = {
  affects: ZodAffectType[];
  baseline: ZodAffectType[];
  flaw: ZodFlawType;
};

function scoreWriteLanded(local: ZodAffectType, saved: ZodAffectType): boolean {
  const localScore = affectRhCvss3(local);
  const savedScore = affectRhCvss3(saved);
  // Cleared vector: landed only when the saved affect no longer carries that score.
  if (!hasCvssVector(localScore)) {
    if (localScore?.uuid) {
      return !savedScore?.uuid
        || savedScore.uuid !== localScore.uuid
        || !hasCvssVector(savedScore);
    }
    return !hasCvssVector(savedScore);
  }
  // Draft create landed only when the saved affect carries our score. A different
  // persisted vector/comment means another writer's row; keep the local draft.
  if (!localScore.uuid) {
    const matched = findMatchingCvssScore(saved.cvss_scores, localScore);
    if (!matched?.uuid) return false;
    if (hasCvssVector(matched) && matched.vector !== localScore.vector) return false;
    if (hasCvssVector(matched) && (matched.comment ?? '') !== (localScore.comment ?? '')) return false;
    return true;
  }
  return savedScore?.uuid === localScore.uuid
    && savedScore.vector === localScore.vector
    && (savedScore.comment ?? '') === (localScore.comment ?? '');
}

function scoreWasEdited(local: ZodAffectType, baseline: undefined | ZodAffectType): boolean {
  const localScore = affectRhCvss3(local);
  const initialScore = baseline ? affectRhCvss3(baseline) : undefined;
  // Blanking a persisted vector is an edit (pending DELETE).
  if (!hasCvssVector(localScore)) return hasCvssVector(initialScore);
  if (!initialScore) return true;
  return initialScore.uuid !== localScore.uuid
    || initialScore.vector !== localScore.vector
    || (initialScore.comment ?? '') !== (localScore.comment ?? '');
}

/** Only the fields the analyst changed vs baseline. Avoid restoring stale untouched values. */
function scoreEditsToPreserve(
  localScore: ZodAffectCVSSType,
  baseline: undefined | ZodAffectType,
): Partial<ZodAffectCVSSType> {
  const initial = baseline ? affectRhCvss3(baseline) : undefined;
  if (!initial) return structuredClone(toRaw(localScore));
  // Always keep issuer/version so a restore can recreate when the server row lacks the score.
  const edits: Partial<ZodAffectCVSSType> = {
    cvss_version: localScore.cvss_version,
    issuer: localScore.issuer,
  };
  if (initial.vector !== localScore.vector) {
    edits.vector = localScore.vector;
    edits.score = localScore.score;
  }
  if ((initial.comment ?? '') !== (localScore.comment ?? '')) {
    edits.comment = localScore.comment;
  }
  if (!localScore.uuid) edits.uuid = localScore.uuid;
  return edits;
}

/**
 * Rebuild the live score after a failed CVSS write.
 * - Server row gone: keep a full local draft so comment-only edits are not dropped.
 * - Vector edit failed after the server advanced: keep the local token so the next
 *   save 409s into a conflict instead of silently overwriting the newer vector.
 */
function scoreToRestore(
  localScore: ZodAffectCVSSType,
  savedScore: undefined | ZodAffectCVSSType,
  baseline: undefined | ZodAffectType,
): ZodAffectCVSSType {
  const edits = scoreEditsToPreserve(localScore, baseline);
  if (!savedScore?.uuid) {
    return {
      ...structuredClone(toRaw(localScore)),
      ...edits,
      updated_dt: null,
      uuid: null,
    } as ZodAffectCVSSType;
  }
  const restored = { ...savedScore, ...edits } as ZodAffectCVSSType;
  if (edits.vector !== undefined) {
    restored.uuid = localScore.uuid ?? null;
    restored.updated_dt = localScore.updated_dt ?? null;
  }
  return restored;
}

function affectFieldsEdited(local: ZodAffectType, baseline: ZodAffectType): boolean {
  return AFFECT_REBASE_FIELDS.some(field => !jsonEquals(local[field], baseline[field]));
}

function useAffects() {
  // Metadata
  const modifiedAffects = reactive<Set<string>>(new Set());
  const newAffects = reactive<Set<string>>(new Set());
  const removedAffects = reactive<Set<string>>(new Set());
  // Local ids replaced when a new row is linked to the server affect. Selection
  // and row actions may still hold the old id until the table refreshes.
  const affectIdAliases = shallowRef<Record<string, string>>({});

  // Data
  const initialAffects = shallowRef<ZodAffectType[]>([]);
  const currentAffects = shallowRef<ZodAffectType[]>([]);
  const wereAffectsEditedOrAdded = computed(() => modifiedAffects.size || newAffects.size);
  const hasChanges = computed(() => wereAffectsEditedOrAdded.value || removedAffects.size);

  // Calculate a Map of UUID:index when affect array is updated (shallowRef)
  const affectUUIDMap = computed(() => new Map(currentAffects.value.map((a, i) => [affectUUID(a), i])));

  function initializeAffects(affects: ZodAffectType[]) {
    initialAffects.value = deepCopyFromRaw(toRaw(affects));
    currentAffects.value = deepCopyFromRaw(toRaw(affects));
    reset();
  }

  function resetSavedAffects(savedAffects: ZodAffectType[]) {
    if (!savedAffects.length) {
      return;
    }

    // Adopt the server identity for successfully created affects before merging.
    // New affects are tracked by a local _uuid and have no server uuid or ps_module
    // yet. Match a PURL row by stream and PURL, and any other row by stream and
    // component. Assigning the saved uuid and ps_module lets mergeBy replace the
    // local affect in place, so a later edit is an update.
    const preservedScores = new Map<string, ZodAffectCVSSType>();
    for (const affect of savedAffects) {
      const wasNew = currentAffects.value.find(
        currentAffect =>
          currentAffect._uuid
          && newAffects.has(currentAffect._uuid)
          && !currentAffect.uuid
          && affectIdentityKey(currentAffect) === affectIdentityKey(affect),
      );
      const local = wasNew ?? currentAffects.value.find(current => current.uuid && current.uuid === affect.uuid);
      const localScore = local ? affectRhCvss3(local) : undefined;
      const baseline = local?.uuid
        ? initialAffects.value.find(current => current.uuid === local.uuid)
        : undefined;
      // Only keep fields the analyst edited. An unchanged local score that differs
      // from the saved payload must not be treated as a failed write.
      if (
        local
        && localScore
        && affect.uuid
        && !scoreWriteLanded(local, affect)
        && scoreWasEdited(local, baseline)
      ) {
        preservedScores.set(
          affect.uuid,
          scoreToRestore(localScore, affectRhCvss3(affect), baseline),
        );
      }

      if (wasNew?._uuid) {
        wasNew.uuid = affect.uuid;
        wasNew.ps_module = affect.ps_module;
        newAffects.delete(wasNew._uuid);
      }
    }

    // Sync server data (e.g. updated_dt, ps_module) so later edits don't 409
    currentAffects.value = mergeBy(currentAffects.value, savedAffects, 'uuid');
    initialAffects.value = mergeBy(initialAffects.value, savedAffects, 'uuid');

    // Remove successfully saved modified affects from tracking
    const savedUuids = new Set(savedAffects.map(affect => affect.uuid));
    for (const uuid of modifiedAffects) {
      if (savedUuids.has(uuid)) {
        modifiedAffects.delete(uuid);
      }
    }
    for (const affect of currentAffects.value) {
      const score = affectRhCvss3(affect);
      if (affect.uuid && savedUuids.has(affect.uuid) && hasCvssVector(score) && !score.uuid) {
        modifiedAffects.add(affect.uuid);
      }
    }
    if (preservedScores.size) {
      currentAffects.value = currentAffects.value.map((row) => {
        const restored = row.uuid ? preservedScores.get(row.uuid) : undefined;
        if (!restored || !row.uuid) return row;
        modifiedAffects.add(row.uuid);
        return {
          ...row,
          cvss_scores: replaceMatchingCvssScore(row.cvss_scores ?? [], restored),
        };
      });
    }
  }

  function resolveAffectId(id: string) {
    return affectIdAliases.value[id] ?? id;
  }

  function aliasAffectId(from: string, to: string) {
    if (!from || from === to) return;
    affectIdAliases.value = { ...affectIdAliases.value, [from]: to };
  }

  function markModified(id: string) {
    const uuid = resolveAffectId(id);
    if (!newAffects.has(uuid)) {
      modifiedAffects.add(uuid);
    }
  }

  function markNew(uuid: string) {
    newAffects.add(uuid);
  }

  function markRemoved(id: string) {
    const uuid = resolveAffectId(id);
    if (newAffects.has(uuid)) {
      newAffects.delete(uuid);
      currentAffects.value = currentAffects.value.filter(a => a._uuid !== uuid);
      return;
    }
    modifiedAffects.delete(uuid);
    removedAffects.add(uuid);
  }

  function revertAffect(id: string) {
    const uuid = resolveAffectId(id);
    if (newAffects.has(uuid)) {
      // Remove new affect entirely from currentAffects
      newAffects.delete(uuid);
      currentAffects.value = currentAffects.value.filter(
        a => affectUUID(a) !== uuid,
      );
    } else if (removedAffects.has(uuid)) {
      // Restore removed affect
      removedAffects.delete(uuid);
    } else if (modifiedAffects.has(uuid)) {
      // Revert to initial state
      const originalAffect = initialAffects.value.find(
        a => a.uuid === uuid,
      );
      if (originalAffect) {
        const index = affectUUIDMap.value.get(uuid);
        if (index !== undefined) {
          // Create new array to trigger shallowRef reactivity
          currentAffects.value = currentAffects.value.map((affect, i) =>
            i === index ? structuredClone(toRaw(originalAffect)) : affect,
          );
        }
      }
      modifiedAffects.delete(uuid);
    }
  }

  function refreshData() {
    // Trigger reactivity for shallowRef after mutations
    triggerRef(currentAffects);
  }

  const {
    applyAffectResolution,
    holdDeletesOfEditedAffects,
    integrateServerAffects,
    pendingAffectConflict,
    readServerAffects,
    reconcileDuplicateCreates,
    saveAffectUpdates,
    stageAffectConflicts,
    stageReloadedDeleteConflicts,
  } = useAffectCollision({
    aliasAffectId,
    currentAffects,
    initialAffects,
    markNew,
    modifiedAffects,
    newAffects,
    refreshData,
    removedAffects,
  });

  function reset() {
    modifiedAffects.clear();
    newAffects.clear();
    removedAffects.clear();
    affectIdAliases.value = {};
    pendingAffectConflict.value = null;
    clearAffectCvssConflicts();
  }

  const requestBodyFromAffect = (affect: ZodAffectType) => affectWriteBody(affect);

  function buildAffectOperations() {
    const toCreate: ZodAffectType[] = [];
    const toUpdate: ZodAffectType[] = [];

    for (const affect of currentAffects.value) {
      if (affect._uuid && newAffects.has(affect._uuid)) {
        toCreate.push(requestBodyFromAffect(affect));
      } else if (affect.uuid && modifiedAffects.has(affect.uuid)) {
        toUpdate.push(requestBodyFromAffect(affect));
      }
    }

    return { toCreate, toUpdate };
  }

  function buildCvssOperations(updatedAffects: ZodAffectType[]) {
    const toCreate: Record<string, ZodAffectCVSSType> = {};
    const toUpdate: Record<string, ZodAffectCVSSType> = {};
    const toDelete: Record<string, string> = {};

    // Process existing affects
    for (const affect of currentAffects.value) {
      const rhCvss3Score = affectRhCvss3(affect);

      if (affect.uuid && modifiedAffects.has(affect.uuid)) {
        // A just-created row may already have a server uuid before it is in initialAffects.
        const baseline = initialAffects.value.find(({ uuid }) => affect.uuid === uuid);
        const initialCvssScore = baseline ? affectRhCvss3(baseline) : undefined;

        // Gate on vector, not score: a nonempty CVSS 3.1 vector can validly score 0.0.
        if (!rhCvss3Score?.uuid && hasCvssVector(rhCvss3Score)) {
          toCreate[affect.uuid] = rhCvss3Score;
        } else if (hasCvssVector(rhCvss3Score) && !jsonEquals(initialCvssScore, rhCvss3Score)) {
          toUpdate[affect.uuid] = rhCvss3Score;
        } else if (
          !hasCvssVector(rhCvss3Score)
          && hasCvssVector(initialCvssScore)
          && initialCvssScore.uuid
        ) {
          // Only DELETE a score that actually persisted. A failed draft must not
          // land in the baseline and invent a delete for a score that never existed.
          toDelete[affect.uuid] = initialCvssScore.uuid;
        }
      } else if (affect._uuid && newAffects.has(affect._uuid) && hasCvssVector(rhCvss3Score)) {
        // ps_module is empty locally until OSIDB derives it. Match a PURL row by
        // stream and PURL, and any other row by stream and component.
        const matchingUpdatedAffect = updatedAffects.find(updatedAffect =>
          affectIdentityKey(updatedAffect) === affectIdentityKey(affect),
        );

        if (matchingUpdatedAffect?.uuid) {
          toCreate[matchingUpdatedAffect.uuid] = rhCvss3Score;
        }
      }
    }

    return { toCreate, toUpdate, toDelete };
  }

  function dropCvssScoreFromAffect(affect: undefined | ZodAffectType, deletedScoreUuid: string) {
    if (affect?.cvss_scores) {
      affect.cvss_scores = affect.cvss_scores.filter(score => score.uuid !== deletedScoreUuid);
    }
  }

  function updateCvssScoresInAffects(
    affects: ZodAffectType[],
    cvssScores: ZodAffectCVSSType[],
    deletedScores: Record<string, string>,
  ) {
    const patchRow = (affect: undefined | ZodAffectType, score: ZodAffectCVSSType) => {
      if (!affect) return;
      affect.cvss_scores = replaceMatchingCvssScore(affect.cvss_scores ?? [], score);
    };
    // Merge new/updated CVSS scores into live rows and the baseline so a sibling
    // conflict cannot leave a successful create as a draft that POSTs again.
    cvssScores.forEach((score) => {
      patchRow(
        affects.find(item => item.uuid === score.affect)
        ?? currentAffects.value.find(item => item.uuid === score.affect),
        score,
      );
      patchRow(initialAffects.value.find(item => item.uuid === score.affect), score);
    });

    // Remove deleted CVSS scores
    for (const affectUuid in deletedScores) {
      const deletedScoreUuid = deletedScores[affectUuid];
      dropCvssScoreFromAffect(
        affects.find(affect => affect.uuid === affectUuid)
        || currentAffects.value.find(affect => affect.uuid === affectUuid),
        deletedScoreUuid,
      );
      dropCvssScoreFromAffect(
        initialAffects.value.find(affect => affect.uuid === affectUuid),
        deletedScoreUuid,
      );
    }
  }

  async function saveCvssScores(updatedAffects: ZodAffectType[], origin: ZodFlawType) {
    const originAffects = currentAffects.value;
    const stillSameAffects = () => flawStillLoaded(origin) && currentAffects.value === originAffects;
    const { toCreate, toDelete, toUpdate } = buildCvssOperations(updatedAffects);

    const savedCvssScores: ZodAffectCVSSType[] = [];
    const deletedScores: Record<string, string> = {};
    // Count alone is not enough: re-recording the same scope replaces rows in place.
    let recordedConflict = false;

    const quietWrite = { suppressConflictToast: true };
    const loudWrite = { suppressConflictToast: false };
    type AffectCvssWrite =
      | { affectUuid: string; kind: 'deleted'; scoreUuid: string }
      | { kind: 'pending' }
      | { kind: 'saved'; score: ZodAffectCVSSType };

    const writeAffectScore = async (
      affectUuid: string,
      cvssScore: ZodAffectCVSSType,
      mode: 'create' | 'delete' | 'update',
    ): Promise<AffectCvssWrite> => {
      const send = (
        nextMode: typeof mode,
        score: ZodAffectCVSSType,
        options: { suppressConflictToast?: boolean } = quietWrite,
      ) => {
        if (nextMode === 'delete') return deleteAffectCvssScore(affectUuid, score.uuid!, options);
        if (nextMode === 'update') return putAffectCvssScore(affectUuid, score.uuid!, score, options);
        return postAffectCvssScore(affectUuid, score, options);
      };
      try {
        if (mode === 'delete') {
          await send(mode, cvssScore);
          return { affectUuid, kind: 'deleted', scoreUuid: cvssScore.uuid! };
        }
        const score = await send(mode, cvssScore) as ZodAffectCVSSType;
        return { kind: 'saved', score };
      } catch (error) {
        if (!isCvssWriteConflict(error)) throw error;
        if (!stillSameAffects()) throw new AffectReloadDiscarded();
        let serverAffect: ZodAffectType;
        try {
          serverAffect = await getAffect(affectUuid);
        } catch (reloadError) {
          // First CVSS write stayed quiet; surface a failed conflict reload.
          if (stillSameAffects()) {
            createCatchHandler('Error reloading Affect for CVSS conflict:', false)(reloadError);
          }
          throw reloadError;
        }
        if (!stillSameAffects()) throw new AffectReloadDiscarded();
        const loaded = initialAffects.value.find(affect => affect.uuid === affectUuid);
        const current = currentAffects.value.find(affect => affect.uuid === affectUuid) ?? serverAffect;
        const serverScore = findMatchingCvssScore(serverAffect.cvss_scores, cvssScore);
        const scope = cvssScope(cvssScore, affectUuid);
        const label = `${affectConflictLabel(current)} ${cvssScore.issuer} CVSS${cvssScore.cvss_version}`;
        const plan = planCvssConflictRetry(
          findMatchingCvssScore(loaded?.cvss_scores, cvssScore),
          cvssScore,
          serverScore,
          label,
          scope,
        );
        if (plan.kind === 'dialog') {
          // Record and continue other parallel writes; the end of saveCvssScores throws.
          recordCvssConflict({
            affectUuid,
            formEdits: plan.formEdits,
            issuer: cvssScore.issuer,
            local: cvssScore,
            scope,
            server: plan.server,
            version: cvssScore.cvss_version,
          }, plan.conflicts, origin.uuid);
          recordedConflict = true;
          return { kind: 'pending' };
        }
        if (plan.kind === 'adoptAbsence') {
          // Treat as a landed delete so resetSavedAffects cannot restore the score
          // from a parent response that still lists it.
          if (stillSameAffects() && cvssScore.uuid) {
            dropCvssScoreFromAffect(current, cvssScore.uuid);
            clearAffectCvssBaseline(affectUuid, cvssScore.issuer, cvssScore.cvss_version);
            return { affectUuid, kind: 'deleted', scoreUuid: cvssScore.uuid };
          }
          return { kind: 'pending' };
        }
        if (plan.kind === 'fail') throw error;
        // Retry a copy so a failed terminal write cannot leave server-only fields in the draft.
        const retryScore = { ...cvssScore, ...plan.merged } as ZodAffectCVSSType;
        if (plan.remove && plan.merged.uuid) {
          await send('delete', retryScore, loudWrite);
          if (stillSameAffects()) Object.assign(cvssScore, retryScore);
          return { affectUuid, kind: 'deleted', scoreUuid: plan.merged.uuid };
        }
        const retryMode = mode === 'create' && retryScore.uuid ? 'update' : mode;
        const response = await send(retryMode, retryScore, loudWrite) as ZodAffectCVSSType;
        if (stillSameAffects()) Object.assign(cvssScore, retryScore);
        return { kind: 'saved', score: response };
      }
    };

    const createOps = Object.entries(toCreate).map(([affectUuid, cvssScore]) =>
      writeAffectScore(affectUuid, cvssScore, 'create'),
    );

    const updateOps = Object.entries(toUpdate).map(([affectUuid, cvssScore]) =>
      writeAffectScore(affectUuid, cvssScore, 'update'),
    );

    // Route DELETE through the same conflict handler as create/update.
    const deleteOps = Object.entries(toDelete).map(async ([affectUuid, scoreUuid]) => {
      const local = currentAffects.value.find(affect => affect.uuid === affectUuid);
      const localScore = local ? affectRhCvss3(local) : undefined;
      const draft = {
        ...(localScore ?? { alerts: [], comment: '', cvss_version: 'V3', embargoed: false, issuer: 'RH' }),
        score: null,
        uuid: scoreUuid,
        vector: null,
      } as ZodAffectCVSSType;
      return writeAffectScore(affectUuid, draft, 'delete');
    });

    // Execute all operations in parallel
    const createResults = await executeOperationsInParallel(createOps);
    const updateResults = await executeOperationsInParallel(updateOps);
    const deleteResults = await executeOperationsInParallel(deleteOps);

    const collect = (results: AffectCvssWrite[]) => {
      for (const result of results) {
        if (result.kind === 'saved') savedCvssScores.push(result.score);
        if (result.kind === 'deleted') deletedScores[result.affectUuid] = result.scoreUuid;
      }
    };
    collect(createResults.successful);
    collect(updateResults.successful);
    collect(deleteResults.successful);

    const failed = [...createResults.failed, ...updateResults.failed, ...deleteResults.failed];
    if (failed.some(failure => isAffectReloadDiscarded(failure))) {
      clearAffectCvssConflicts(origin.uuid);
      throw new AffectReloadDiscarded();
    }

    // The requests finished on the affect that started the save. Skip the local
    // merge when another flaw is now loaded.
    if (stillSameAffects()) {
      updateCvssScoresInAffects(updatedAffects, savedCvssScores, deletedScores);
      // Only throw for conflicts this save recorded, not a pre-existing flaw CVSS dialog.
      if (recordedConflict) {
        throw new CvssScoresConflict();
      }
      showSuccessToast(
        createResults.successful.filter(result => result.kind === 'saved').length,
        'CVSS score',
        'created',
      );
      showSuccessToast(
        updateResults.successful.filter(result => result.kind === 'saved').length,
        'CVSS score',
        'updated',
      );
      showSuccessToast(Object.keys(deletedScores).length, 'CVSS score', 'deleted');
    } else {
      // Leave any open flaw-level CVSS dialog alone, and another flaw's affect dialog.
      clearAffectCvssConflicts(origin.uuid);
    }

    return createResults.hasErrors || updateResults.hasErrors || deleteResults.hasErrors;
  }

  // Promote created rows to their server uuid before CVSS runs. A CVSS conflict
  // must still find the row when the analyst confirms.
  function adoptSavedAffectIdentities(savedAffects: ZodAffectType[]) {
    const { acceptAddedAffects } = useFlaw();
    const adopted: ZodAffectType[] = [];
    for (const affect of savedAffects) {
      if (!affect.uuid) continue;
      const wasNew = currentAffects.value.find(
        currentAffect =>
          currentAffect._uuid
          && newAffects.has(currentAffect._uuid)
          && !currentAffect.uuid
          && affectIdentityKey(currentAffect) === affectIdentityKey(affect),
      );
      if (!wasNew?._uuid) continue;
      aliasAffectId(wasNew._uuid, affect.uuid);
      wasNew.uuid = affect.uuid;
      wasNew.ps_module = affect.ps_module;
      newAffects.delete(wasNew._uuid);
      modifiedAffects.add(affect.uuid);
      // Baseline needs the parent before CVSS runs. Keep the local CVSS draft on
      // currentAffects; use the saved row (without forcing it onto the draft).
      if (!initialAffects.value.some(row => row.uuid === affect.uuid)) {
        initialAffects.value = [...initialAffects.value, deepCopyFromRaw(affect)];
        adopted.push(affect);
      }
    }
    if (adopted.length) acceptAddedAffects(adopted);
  }

  // Post CVSS after new rows have their server identity, then sync the saved payload.
  async function commitSavedAffects(affects: ZodAffectType[], origin: ZodFlawType) {
    if (!flawStillLoaded(origin)) return false;
    const originAffects = currentAffects.value;
    adoptSavedAffectIdentities(affects);
    const cvssHasErrors = await saveCvssScores(affects, origin);
    // Skip the reset when another affect list replaced this session mid-save.
    if (!flawStillLoaded(origin) || currentAffects.value !== originAffects) return cvssHasErrors;
    resetSavedAffects(affects);
    return cvssHasErrors;
  }

  function affectSession(): AffectSession {
    return {
      affects: currentAffects.value,
      baseline: initialAffects.value,
      flaw: useFlaw().flaw.value,
    };
  }

  function sessionDiffers(origin: AffectSession) {
    const current = affectSession();
    return current.flaw !== origin.flaw
      || current.affects !== origin.affects
      || current.baseline !== origin.baseline;
  }

  async function saveAffects() {
    const origin = useFlaw().flaw.value;
    const session = affectSession();
    const { toCreate, toUpdate } = buildAffectOperations();
    const savedAffects: ZodAffectType[] = [];
    let hasErrors = false;

    if (toCreate.length) {
      let conflict = false;
      try {
        let failed: ReturnType<typeof bulkFailures> = [];
        try {
          const response = await postAffects(toCreate, { suppressErrorToast: true });
          const created = response?.data?.results ?? [];
          savedAffects.push(...created);
          showSuccessToast(created.length, 'affect', 'created');
          failed = bulkFailures(response?.data);
        } catch (error) {
          failed = bulkFailures((error as { response?: { data?: unknown } })?.response?.data);
          if (!failed.some(isDuplicateAffectFailure)) throw error;
        }
        // The PUT guard starts when the update begins. A switch during this POST would load the new flaw.
        if (sessionDiffers(session)) throw new AffectReloadDiscarded();
        const reconciled = await reconcileDuplicateCreates(toCreate, failed);
        savedAffects.push(...reconciled.adopted);
        if (reconciled.hadOtherErrors) hasErrors = true;
        conflict = reconciled.conflict;
      } catch (error) {
        if (isAffectReloadDiscarded(error)) throw error;
        createCatchHandler('Error creating Affects:', false)(error);
        hasErrors = true;
      }
      if (conflict) {
        if (flawStillLoaded(origin)) {
          await commitSavedAffects(savedAffects, origin);
          if (flawStillLoaded(origin)) useFlaw().acceptSavedAffects(savedAffects);
        }
        throw new Error('Affect already exists');
      }
    }

    if (!flawStillLoaded(origin)) throw new AffectReloadDiscarded();
    try {
      const updated = await saveAffectUpdates(toUpdate);
      if (flawStillLoaded(origin)) {
        if (updated.hasErrors) hasErrors = true;
        if (updated.results.length) {
          savedAffects.push(...updated.results);
          showSuccessToast(updated.results.length, 'affect', 'updated');
        }
      }
    } catch (error) {
      if (isAffectReloadDiscarded(error)) throw error;
      if (pendingAffectConflict.value?.conflicts.length && flawStillLoaded(origin)) {
        await commitSavedAffects(savedAffects, origin);
        if (flawStillLoaded(origin)) useFlaw().acceptSavedAffects(savedAffects);
        throw error;
      }
      if (!flawStillLoaded(origin)) throw new AffectReloadDiscarded();
      hasErrors = true;
    }

    if (!flawStillLoaded(origin)) throw new AffectReloadDiscarded();
    const cvssHasErrors = await commitSavedAffects(savedAffects, origin);
    if (!flawStillLoaded(origin)) throw new AffectReloadDiscarded();

    return { savedAffects, hasErrors: hasErrors || cvssHasErrors };
  }

  type fileTrackerFields = Pick<ZodAffectType, 'ps_update_stream' | 'updated_dt' | 'uuid'>;
  async function fileTracker(
    affectOrUuids: { affects: string[]; ps_update_stream: string } | fileTrackerFields,
  ) {
    if ('uuid' in affectOrUuids) {
      const { ps_update_stream, updated_dt, uuid } = affectOrUuids;
      const trackerToFile = {
        embargoed: useFlaw().flaw.value.embargoed,
        affects: [uuid!],
        ps_update_stream: ps_update_stream!,
        updated_dt: updated_dt!,
      };

      const result = await fileTrackingFor(trackerToFile);
      if (result && 'uuid' in result) {
        currentAffects.value.find(affect => affect.uuid === uuid)!.tracker = result;
      }
      return;
    }

    if (!('affects' in affectOrUuids)) return;
    const { affects, ps_update_stream } = affectOrUuids;
    const trackerToFile = {
      embargoed: useFlaw().flaw.value.embargoed,
      affects,
      ps_update_stream,
    };

    const result = await fileTrackingFor(trackerToFile);
    if (result && 'uuid' in result) {
      for (const affectUuid of affects) {
        const affect = currentAffects.value.find(a => a.uuid === affectUuid);
        if (affect) {
          affect.tracker = result;
        }
      }
    }
  }

  async function linkExistingTracker(affect: ZodAffectType, externalId: string): Promise<{ refreshFailed: boolean }> {
    if (!parseTrackerId(externalId)) throw new Error('Enter a valid Jira key or Bugzilla ID.');

    const { flaw, syncLinkedAffect } = useFlaw();
    const loadedFlaw = flaw.value;
    const initialSnapshot = initialAffects.value;
    const uuid = affect.uuid;
    const original = initialSnapshot.find(a => a.uuid === uuid);
    const current = () => currentAffects.value.find(a => a.uuid === uuid);
    const stillHere = () => flaw.value === loadedFlaw && initialAffects.value === initialSnapshot
      && current()?.uuid === uuid && !removedAffects.has(uuid!);

    if (!uuid || !loadedFlaw.uuid || !original || !stillHere() || newAffects.has(affect._uuid ?? uuid)) {
      throw new Error('Save this affect before linking a tracker.');
    }
    if (original.ps_update_stream !== current()!.ps_update_stream
      || original.ps_component !== current()!.ps_component) {
      throw new Error('Save affect stream and component changes before linking a tracker.');
    }

    const tracker = await findExistingTracker(externalId);
    if (!stillHere()) throw new Error('Flaw changed while linking. Try again.');
    if (current()!.tracker && current()!.tracker?.uuid !== tracker.uuid) {
      throw new Error('This affect already has a different tracker.');
    }

    // ponytail: This GET and the tracker PUT cannot atomically guard an affect being re-linked;
    // a server-side conditional link would be needed to close that race.
    let target: ZodAffectType;
    try {
      target = await getAffect(uuid);
    } catch (error: any) {
      if (error?.response?.status === 403 || error?.response?.status === 404) {
        throw new Error('Affect not found or inaccessible.');
      }
      throw error;
    }
    if (!stillHere()) throw new Error('Flaw changed while linking. Try again.');
    if (target.flaw !== loadedFlaw.uuid || target.ps_update_stream !== original.ps_update_stream
      || target.ps_component !== original.ps_component) {
      throw new Error('Affect stream, component or flaw changed. Reload before linking.');
    }
    if (original.updated_dt && target.updated_dt !== original.updated_dt) {
      throw new Error('This affect was modified. Reload before linking to preserve the latest changes.');
    }
    if (target.tracker && target.tracker.uuid !== tracker.uuid) {
      throw new Error('This affect already has a different tracker.');
    }
    if (tracker.ps_update_stream !== target.ps_update_stream) {
      throw new Error('Tracker and affect streams do not match.');
    }
    if (!target.tracker && tracker.affects.includes(uuid)) {
      throw new Error('Tracker association changed. Reload before linking.');
    }

    if (!target.tracker) {
      // The server enforces this too; compare an existing source when one is accessible.
      for (const sourceUuid of tracker.affects) {
        try {
          const source = await getAffect(sourceUuid);
          if (source.ps_update_stream !== target.ps_update_stream || source.ps_component !== target.ps_component) {
            throw new Error('Tracker and affect stream/component do not match.');
          }
          break;
        } catch (error: any) {
          if (error?.response?.status !== 403 && error?.response?.status !== 404) throw error;
        }
      }
    }
    if (!stillHere()) throw new Error('Flaw changed while linking. Try again.');
    if (current()!.ps_update_stream !== original.ps_update_stream
      || current()!.ps_component !== original.ps_component
      || (current()!.tracker && current()!.tracker?.uuid !== tracker.uuid)) {
      throw new Error('Affect changed while linking. Try again.');
    }

    // A server-linked affect needs no PUT; never overwrite an existing association.
    const linked = target.tracker ? tracker : await updateExistingTracker(tracker, uuid);
    let refreshFailed = false;
    let refreshed = target;
    if (!target.tracker) {
      try {
        refreshed = await getAffect(uuid);
        if (refreshed.tracker?.uuid !== tracker.uuid) throw new Error('Tracker was not returned on the affect.');
      } catch {
        refreshFailed = true;
      }
    }
    if (stillHere()) {
      const resolvedTracker = refreshed.tracker?.uuid === tracker.uuid ? refreshed.tracker : linked;
      const timestamp = refreshFailed ? undefined : refreshed.updated_dt;
      currentAffects.value = currentAffects.value.map(a => a.uuid === uuid
        ? { ...a, tracker: resolvedTracker, ...(timestamp ? { updated_dt: timestamp } : {}) }
        : a);
      initialAffects.value = initialAffects.value.map(a => a.uuid === uuid
        ? { ...a, tracker: resolvedTracker, ...(timestamp ? { updated_dt: timestamp } : {}) }
        : a);
      syncLinkedAffect(loadedFlaw, uuid, resolvedTracker, timestamp);
    }
    return { refreshFailed };
  }

  function forgetDeletedAffects(uuids: string[]) {
    if (!uuids.length) return;
    const gone = new Set(uuids);
    currentAffects.value = currentAffects.value.filter(affect => !gone.has(affect.uuid ?? ''));
    for (const uuid of uuids) removedAffects.delete(uuid);
    useFlaw().dropAffects(uuids);
  }

  async function deleteMarkedAffects(
    uuids: string[],
    options?: { recheck?: boolean },
  ): Promise<{ deletedUuids: string[]; hasErrors: boolean }> {
    if (!uuids.length) return { deletedUuids: [], hasErrors: false };

    const session = affectSession();
    try {
      await deleteAffects(uuids, { suppressErrorToast: true });
    } catch (error) {
      if (!isAlreadyDeleted(error)) {
        createCatchHandler('Error deleting Affect:', false)(error);
        return { deletedUuids: [], hasErrors: true };
      }
      // The reload guard starts at the GET. A switch during this DELETE would read the new flaw.
      if (sessionDiffers(session)) throw new AffectReloadDiscarded();

      let serverAffects: null | ZodAffectType[];
      try {
        serverAffects = await readServerAffects();
      } catch (reloadError) {
        console.error('useAffectsModel::removeAffects() failed to reload affects', reloadError);
        createCatchHandler('Error deleting Affect:', false)(error);
        return { deletedUuids: [], hasErrors: true };
      }
      if (!serverAffects) throw new AffectReloadDiscarded();

      const present = new Set(serverAffects.flatMap(affect => affect.uuid ? [affect.uuid] : []));
      const gone = uuids.filter(uuid => !present.has(uuid));
      const stillThere = uuids.filter(uuid => present.has(uuid));
      forgetDeletedAffects(gone);

      const blocked = new Set(options?.recheck
        ? stageReloadedDeleteConflicts(stillThere, serverAffects)
        : []);
      const clear = stillThere.filter(uuid => !blocked.has(uuid));
      if (clear.length) {
        const retrySession = affectSession();
        try {
          await deleteAffects(clear);
        } catch {
          return { deletedUuids: gone, hasErrors: true };
        }
        if (sessionDiffers(retrySession)) throw new AffectReloadDiscarded();
        forgetDeletedAffects(clear);
      }
      if (blocked.size) throw new Error('Affect was edited on the server');

      const deletedUuids = [...gone, ...clear];
      showSuccessToast(deletedUuids.length, 'affect', 'deleted');
      return { deletedUuids, hasErrors: false };
    }

    if (sessionDiffers(session)) throw new AffectReloadDiscarded();
    forgetDeletedAffects(uuids);
    showSuccessToast(uuids.length, 'affect', 'deleted');
    return { deletedUuids: uuids, hasErrors: false };
  }

  async function removeAffects(options?: { skipCheckFor?: string[] }) {
    const uuidsToDelete = [...removedAffects.values()];

    if (uuidsToDelete.length === 0) {
      return { deletedUuids: [], hasErrors: false };
    }

    const skip = new Set(options?.skipCheckFor ?? []);
    const approved = uuidsToDelete.filter(uuid => skip.has(uuid));
    const toCheck = uuidsToDelete.filter(uuid => !skip.has(uuid));
    const approvedResult = await deleteMarkedAffects(approved);
    if (!toCheck.length) return approvedResult;

    const held = await holdDeletesOfEditedAffects(toCheck);
    if (held === 'discarded') throw new AffectReloadDiscarded();
    if (held === 'error') return { deletedUuids: approvedResult.deletedUuids, hasErrors: true };
    if (held === 'conflict') throw new Error('Affect was edited on the server');

    const checked = await deleteMarkedAffects(toCheck, { recheck: true });
    return {
      deletedUuids: [...approvedResult.deletedUuids, ...checked.deletedUuids],
      hasErrors: approvedResult.hasErrors || checked.hasErrors,
    };
  }

  /** Set one affect's CVSS baseline to the conflict's server snapshot. */
  function acceptAffectCvssBaseline(affectUuid: string, score: CvssScoreSnapshot) {
    const baseline = initialAffects.value.find(item => item.uuid === affectUuid);
    if (!baseline) return;
    const current = findMatchingCvssScore(baseline.cvss_scores, score);
    baseline.cvss_scores = replaceMatchingCvssScore(
      baseline.cvss_scores ?? [],
      { ...(current ?? {}), ...deepCopyFromRaw(score) } as ZodAffectCVSSType,
    );
  }

  /** Drop a score from the affect baseline after accepting a server deletion. */
  function clearAffectCvssBaseline(
    affectUuid: string,
    issuer?: null | string,
    version?: null | string,
  ) {
    const baseline = initialAffects.value.find(item => item.uuid === affectUuid);
    if (!baseline?.cvss_scores) return;
    baseline.cvss_scores = baseline.cvss_scores.filter(
      score => !(score.issuer === issuer && score.cvss_version === version),
    );
  }

  // Sync only CVSS. Leave parent fields, the affect token, and modifiedAffects
  // alone so an affect-CVSS-only confirm cannot wipe them or pair a fresh token
  // with stale parent fields.
  function syncSavedAffectCvss(savedAffects: ZodAffectType[]) {
    if (!savedAffects.length) return;
    const byUuid = new Map(savedAffects.flatMap(affect =>
      affect.uuid ? [[affect.uuid, affect] as const] : []));
    const patch = (row: ZodAffectType) => {
      const saved = row.uuid ? byUuid.get(row.uuid) : undefined;
      if (!saved) return row;
      return {
        ...row,
        cvss_scores: deepCopyFromRaw(saved.cvss_scores ?? []),
      };
    };
    currentAffects.value = currentAffects.value.map(patch);
    initialAffects.value = initialAffects.value.map(patch);
    for (const saved of savedAffects) {
      if (!saved.uuid) continue;
      const local = currentAffects.value.find(affect => affect.uuid === saved.uuid);
      const baseline = initialAffects.value.find(affect => affect.uuid === saved.uuid);
      if (local && baseline && !affectFieldsEdited(local, baseline)) {
        modifiedAffects.delete(saved.uuid);
      }
    }
    useFlaw().acceptSavedAffectCvss(savedAffects);
  }

  async function saveAffectCvss() {
    const origin = useFlaw().flaw.value;
    const originAffects = currentAffects.value;
    const targets = currentAffects.value.filter(affect => affect.uuid && modifiedAffects.has(affect.uuid));
    const hasErrors = await saveCvssScores(targets.length ? targets : currentAffects.value, origin);
    if (!flawStillLoaded(origin) || currentAffects.value !== originAffects) {
      clearAffectCvssConflicts(origin.uuid);
      throw new AffectReloadDiscarded();
    }
    // Conflicts throw from saveCvssScores. Partial write failures skip the refresh.
    if (hasErrors) {
      return hasErrors;
    }
    // Commit confirmed CVSS to the flaw Reset baseline before the refresh GET.
    // A failed GET must not leave Reset restoring the pre-confirm score.
    const confirmed = targets
      .map(target => currentAffects.value.find(affect => affect.uuid === target.uuid))
      .filter((affect): affect is ZodAffectType => Boolean(affect));
    if (confirmed.length) useFlaw().acceptSavedAffectCvss(confirmed);

    try {
      const fresh = await Promise.all(targets.map(affect => getAffect(affect.uuid!)));
      if (!flawStillLoaded(origin) || currentAffects.value !== originAffects) {
        clearAffectCvssConflicts(origin.uuid);
        throw new AffectReloadDiscarded();
      }
      syncSavedAffectCvss(fresh);
      return false;
    } catch (error) {
      if (isAffectReloadDiscarded(error)) throw error;
      if (flawStillLoaded(origin) && currentAffects.value === originAffects) {
        createCatchHandler('Error refreshing Affect CVSS:', false)(error);
      }
      return true;
    }
  }

  return {
    state: {
      // Data
      currentAffects,
      initialAffects: readonly(initialAffects),
      pendingAffectConflict,

      // Metadata
      affectIdAliases,
      affectUUIDMap,
      hasChanges,
      modifiedAffects,
      newAffects,
      removedAffects,
      wereAffectsEditedOrAdded,
    },
    actions: {
      // Internal
      initializeAffects,
      markModified,
      markNew,
      markRemoved,
      refreshData,
      reset,
      resetSavedAffects,
      revertAffect,

      // External
      acceptAffectCvssBaseline,
      applyAffectResolution,
      clearAffectCvssBaseline,
      fileTracker,
      integrateServerAffects,
      linkExistingTracker,
      saveAffects,
      saveAffectCvss,
      stageAffectConflicts,
      removeAffects,
    },

  };
}

export const useAffectsModel = createSharedComposable(useAffects);
