import { computed, ref, watch } from 'vue';
import type { ComputedRef } from 'vue';

import { equals, groupWith } from 'ramda';
import { z } from 'zod';

import { useFlaw } from '@/composables/useFlaw';
import { useCvss4Calculator } from '@/composables/useCvss4Calculator';
import {
  parseCvss3Factors,
  calculateCvss3Score,
  formatCvss3Factors,
  useCvss3Calculator,
} from '@/composables/useCvss3Calculator';
import {
  clearCvssConflict,
  recordCvssConflict,
} from '@/composables/cvssConflictState';
import {
  AffectReloadDiscarded,
  CvssScoresConflict,
  isCvssScoresConflict,
} from '@/composables/sessionErrors';
import { createCatchHandler } from '@/composables/service-helpers';

import {
  type CvssScoreSnapshot,
  cvssScope,
  findMatchingCvssScore,
  hasCvssVector,
  isCvssWriteConflict,
  planCvssConflictRetry,
} from '@/utils/cvssRebase';
import { matcherForAffect } from '@/utils/helpers';
import { CVSS40 } from '@/utils/cvss40';
import { CvssVersionDisplayMap, CvssVersions, DEFAULT_CVSS_VERSION, CorrespondingCvssFactors } from '@/constants';
import { IssuerEnum } from '@/generated-client';
import { deleteFlawCvssScores, getFlaw, postFlawCvssScores, putFlawCvssScores } from '@/services/FlawService';
import type {
  Dict,
  Nullable,
  ZodAffectType,
  ZodAffectCVSSType,
  ZodFlawCVSSType,
  CvssEntity,
  Cvss,
  ZodFlawType,
} from '@/types';

const shouldSyncVectors = ref(false);
const cvssVersion = ref<CvssVersions>(DEFAULT_CVSS_VERSION);

function filterCvssData(issuer: string, version: string) {
  return (cvss: Cvss) => (cvss.issuer === issuer && cvss.cvss_version === version);
}

function getCvssData(entity: CvssEntity, issuer: string, version: string): Cvss | undefined {
  return entity.cvss_scores?.find(filterCvssData(issuer, version));
}

export function newAffectCvss(cvssVersion?: CvssVersions) {
  const { flaw } = useFlaw();

  return {
    // affect: z.string().uuid(),
    score: null,
    vector: null,
    comment: '',
    cvss_version: cvssVersion ?? DEFAULT_CVSS_VERSION, // TODO: change when affect CVSS4 is supported
    issuer: IssuerEnum.Rh,
    embargoed: flaw.value.embargoed,
    alerts: [],
  } as ZodAffectCVSSType;
}

function newFlawCvss(version: string = DEFAULT_CVSS_VERSION) {
  const { flaw } = useFlaw();

  return {
    score: null,
    vector: null,
    comment: '',
    cvss_version: version,
    issuer: IssuerEnum.Rh,
    embargoed: flaw.value.embargoed,
    created_dt: null,
    uuid: null,
  } as ZodFlawCVSSType;
}

export function validateCvssVector(cvssVector: null | string | undefined, version: CvssVersions) {
  if (version === CvssVersions.V3) {
    const cvss3VectorSchema = z.union([
      z.string().length(44, { message: 'Incomplete CVSS3.1 Vector. There are factors missing.' }),
      z.string().length(0).nullable(),
    ]);
    const parseResult = cvss3VectorSchema.safeParse(cvssVector);
    if (parseResult.success === false) {
      return parseResult.error.issues[0].message;
    }
  }

  if (version === CvssVersions.V4) {
    return new CVSS40(cvssVector).error || null;
  }

  return null;
}

function isAffect(maybeAffect: CvssEntity): maybeAffect is ZodAffectType {
  return 'ps_component' in maybeAffect;
}

function formatScore(score: Nullable<number>) {
  return score?.toFixed(1) ?? '';
}

export function useCvssScores(cvssEntity?: CvssEntity) {
  const { flaw, initialFlaw } = useFlaw();

  const rhFlawCvssScores = computed(() => Object.fromEntries(
    Object.values(CvssVersions).map(version => [
      version,
      getCvssData(flaw.value, IssuerEnum.Rh, version) as ZodFlawCVSSType ?? newFlawCvss(version),
    ]),
  ));
  const { cvss4Score, cvss4Selections, cvss4Vector, errorV4, parseVectorV4String, setMetric } = useCvss4Calculator();
  const rhCvssScores = ref(rhCvssByVersion());

  function rhCvssByVersion(): Dict<string, Cvss> {
    const entity: CvssEntity = cvssEntity ?? flaw.value;

    for (const version of Object.values(CvssVersions)) {
      if (getCvssData(entity, IssuerEnum.Rh, version)) continue;
      // Supply blank-slate CVSS objects if no scores exist
      if (isAffect(entity)) {
        (entity as ZodAffectType).cvss_scores?.push(newAffectCvss(version));
      } else {
        (entity as ZodFlawType).cvss_scores?.push(newFlawCvss(version));
      }
    }

    const object = Object.fromEntries(
      Object.values(CvssVersions).map((version) => {
        const cvss = getCvssData(entity, IssuerEnum.Rh, version);
        return [version, cvss as Cvss];
      }));
    return object;
  }

  const entity: CvssEntity = cvssEntity ?? flaw.value;
  const flawOrAffect = cvssEntity ? computed(() => cvssEntity) : flaw;

  const flawRhCvss = computed<ZodFlawCVSSType>(() => rhFlawCvssScores.value[cvssVersion.value]);

  const rhCvss = computed<Cvss>(() => rhCvssScores.value[
    // Tentatively, we are only supporting CVSS3 for affects; not clear if per-affect CVSS overrides are used widely
    isAffect(entity) ? CvssVersions.V3 : cvssVersion.value
  ]);

  const matchAffect = matcherForAffect(entity as ZodAffectType);
  const maybeAffect = flaw.value.affects.find(matchAffect);
  const maybeCvss = maybeAffect?.cvss_scores.find(filterCvssData(IssuerEnum.Rh, cvssVersion.value));

  const cvssVector = computed(() => rhCvss.value?.vector ? rhCvss.value?.vector : null);
  const cvssScore = computed(() => rhCvss.value?.score ?? null);
  const { cvss3Factors } = useCvss3Calculator(computed(() => rhCvssScores.value[CvssVersions.V3]?.vector ?? ''));

  const error = computed(() => {
    const errors = [validateCvssVector(cvssVector.value, cvssVersion.value)];
    if (cvssVersion.value === CvssVersions.V4) errors.push(errorV4.value);
    return errors.filter(Boolean).join('. ') || null;
  });

  if (isAffect(entity) && maybeAffect && !maybeCvss) {
    maybeAffect.cvss_scores.push(newAffectCvss());
  }

  const initialRhCvss = computed(() => initialFlaw.value.cvss_scores.find(
    cvss => cvss.issuer === IssuerEnum.Rh && cvss.cvss_version === cvssVersion.value),
  );

  const wasCvssModified = computed(() => !equals(
    initialRhCvss.value as Cvss | undefined,
    rhCvss.value as Cvss | undefined,
  ));
  const wasFlawCvssModified = computed(() => !isAffect(entity) && wasCvssModified.value);

  watch(rhCvss, () => {
    // if the modified CVSS value is from a flaw, set the flaw CVSS marker to true
    if (!isAffect(entity)) {
      flawRhCvss.value.score = rhCvss.value.score ?? null;
      flawRhCvss.value.vector = rhCvss.value.vector ?? null;
    }
    if (shouldSyncVectors.value) synchronizeFactors();
  }, { deep: true });

  watch(cvss3Factors, () => {
    updateUsingV3Vector(formatCvss3Factors(cvss3Factors.value));
  }, { deep: true });

  watch(() => flawOrAffect.value.updated_dt, () => {
    rhCvssScores.value = rhCvssByVersion();
  });

  // Confirmation can replace score rows without advancing the parent timestamp.
  // Rebind only when identity/token changes — not on every keystroke.
  watch(
    () => {
      if (isAffect(entity)) return null;
      return (flaw.value.cvss_scores ?? [])
        .map(score => `${score.uuid}:${score.updated_dt}`)
        .join('|');
    },
    (next, prev) => {
      if (next == null || next === prev) return;
      rhCvssScores.value = rhCvssByVersion();
      const v4 = rhCvssScores.value[CvssVersions.V4];
      parseVectorV4String(v4?.vector ?? null);
    },
  );

  watch(cvss4Score, (score) => {
    if (cvssVersion.value === CvssVersions.V4) updateScore(score);
  });

  watch(cvss4Vector, (vector) => {
    if (cvssVersion.value === CvssVersions.V4) updateVector(vector);
  });

  function synchronizeFactors() {
    const vector = rhCvss.value.vector || '';

    // Convert from CVSS4 to CVSS3
    if (cvssVersion.value === CvssVersions.V4) {
      const cvss4Metrics = cvss4Selections.value.BASE;
      for (const [metric, v4Value] of Object.entries(cvss4Metrics)) {
        if (metric === 'CVSS') continue;
        const factor: string = CorrespondingCvssFactors[metric] ?? metric;

        if (metric === 'UI' && v4Value !== null) {
          // CVSS3 just has N or R for UI metrics, where as CVSS4 has A, P, N for UI metrics
          cvss3Factors.value[factor] = v4Value === 'N' ? 'N' : 'R';
          continue;
        }

        if (factor in cvss3Factors.value) {
          if (cvssScore.value !== null && v4Value === null) continue;
          cvss3Factors.value[factor] = v4Value as string;
          rhCvssScores.value[CvssVersions.V3].vector = formatCvss3Factors({
            ...cvss3Factors.value, CVSS: CvssVersionDisplayMap[CvssVersions.V3],
          });
          rhCvssScores.value[CvssVersions.V3].score = calculateCvss3Score(cvss3Factors.value);
        }
      }
    }

    if (cvssVersion.value === CvssVersions.V3) {
      const factors = parseCvss3Factors(vector);
      for (const [factor, value] of Object.entries(factors)) {
        if (factor === 'CVSS' || value === '') continue;
        const correspondingMetric: string = CorrespondingCvssFactors[factor];
        if (!correspondingMetric) continue;

        // CVSS4 has 2 metrics A, P, N for UI metrics, and only a value of N can be mapped to its corresponding
        // metric factor in CVSS3; A and P would be correct translations of R, but this must be chosen by the user
        const factorValue = (factor === 'UI' && value === 'R') ? null : value;

        cvss4Selections.value['BASE'][correspondingMetric] = factorValue;
      }
      rhCvssScores.value[CvssVersions.V4].vector = cvss4Vector.value;
      rhCvssScores.value[CvssVersions.V4].score = cvss4Score.value;
    }
  }

  type DeletedFlawCvss = {
    cvss_version?: null | string;
    deletedUuid: string;
    issuer?: null | string;
  };

  function isDeletedFlawCvss(value: unknown): value is DeletedFlawCvss {
    return Boolean(value && typeof value === 'object' && 'deletedUuid' in value);
  }

  async function writeFlawScore(
    cvssData: ZodFlawCVSSType,
    flawId: string,
    embargoed: boolean,
    options: { suppressConflictToast?: boolean } = { suppressConflictToast: true },
  ) {
    // A silent merge may adopt the server uuid without created_dt. Prefer uuid.
    if (cvssData.uuid) {
      if (!hasCvssVector(cvssData)) {
        await deleteFlawCvssScores(flawId, cvssData.uuid, options);
        return {
          cvss_version: cvssData.cvss_version,
          deletedUuid: cvssData.uuid,
          issuer: cvssData.issuer,
        } satisfies DeletedFlawCvss;
      }
      cvssData.embargoed = embargoed;
      return putFlawCvssScores(flawId, cvssData.uuid, cvssData, options);
    }
    if (!hasCvssVector(cvssData)) return undefined;
    return postFlawCvssScores(flawId, {
      comment: cvssData.comment,
      cvss_version: cvssData.cvss_version,
      issuer: IssuerEnum.Rh,
      vector: cvssData.vector,
      embargoed,
    }, options);
  }

  async function saveOneFlawScore(
    cvssData: ZodFlawCVSSType,
    origin: ZodFlawType,
    baseline: { cvss_scores?: null | readonly CvssScoreSnapshot[] },
    onConflict?: () => void,
  ) {
    const stillHere = () => flaw.value === origin;
    try {
      return await writeFlawScore(cvssData, origin.uuid, Boolean(origin.embargoed));
    } catch (error) {
      if (!isCvssWriteConflict(error)) throw error;
      if (!stillHere()) throw new AffectReloadDiscarded();
      let serverFlaw: ZodFlawType;
      try {
        serverFlaw = await getFlaw(origin.uuid, true);
      } catch (reloadError) {
        // First CVSS write stayed quiet; surface a failed conflict reload.
        if (stillHere()) {
          createCatchHandler('Error reloading Flaw for CVSS conflict:', false)(reloadError);
        }
        throw reloadError;
      }
      if (!stillHere() || serverFlaw.uuid !== origin.uuid) {
        throw new AffectReloadDiscarded();
      }
      const scope = cvssScope(cvssData, 'flaw');
      const serverScore = findMatchingCvssScore(serverFlaw.cvss_scores, cvssData);
      const plan = planCvssConflictRetry(
        findMatchingCvssScore(baseline.cvss_scores, cvssData),
        cvssData,
        serverScore,
        `Flaw ${cvssData.issuer} CVSS${cvssData.cvss_version}`,
        scope,
      );
      if (plan.kind === 'dialog') {
        recordCvssConflict({
          formEdits: plan.formEdits,
          issuer: cvssData.issuer,
          local: cvssData,
          scope,
          server: plan.server,
          version: cvssData.cvss_version,
        }, plan.conflicts, origin.uuid);
        onConflict?.();
        return undefined;
      }
      if (plan.kind === 'adoptAbsence') {
        if (stillHere() && cvssData.uuid) {
          return {
            cvss_version: cvssData.cvss_version,
            deletedUuid: cvssData.uuid,
            issuer: cvssData.issuer,
          } satisfies DeletedFlawCvss;
        }
        return undefined;
      }
      if (plan.kind === 'fail') throw error;
      if (!stillHere()) throw new AffectReloadDiscarded();
      // Retry a copy so a failed terminal write cannot leave server-only fields in the draft.
      const retryScore = { ...cvssData, ...plan.merged } as ZodFlawCVSSType;
      if (plan.remove && retryScore.uuid) {
        const deleted = await writeFlawScore(
          { ...retryScore, vector: null },
          origin.uuid,
          Boolean(origin.embargoed),
          { suppressConflictToast: false },
        );
        if (stillHere()) Object.assign(cvssData, retryScore);
        return deleted;
      }
      // Report a conflict from the terminal retry; only the first attempt stays quiet.
      const response = await writeFlawScore(
        retryScore,
        origin.uuid,
        Boolean(origin.embargoed),
        { suppressConflictToast: false },
      );
      if (stillHere()) Object.assign(cvssData, retryScore);
      return response;
    }
  }

  type FlawCvssWriteResult = DeletedFlawCvss | ZodFlawCVSSType;

  function isPersistedFlawCvss(value: FlawCvssWriteResult): value is ZodFlawCVSSType {
    return !isDeletedFlawCvss(value) && 'uuid' in value;
  }

  function adoptCompletedCvssWrites(results: FlawCvssWriteResult[], origin: ZodFlawType) {
    if (flaw.value !== origin || !results.length) return;
    const { acceptDeletedCvssScores, acceptSavedCvssScores } = useFlaw();
    const persisted = results.filter(isPersistedFlawCvss);
    const deleted = results.filter(isDeletedFlawCvss);
    if (persisted.length) acceptSavedCvssScores(persisted);
    if (deleted.length) acceptDeletedCvssScores(deleted.map(score => score.deletedUuid));
  }

  async function saveCvssScores(): Promise<ZodFlawCVSSType[]> {
    const origin = flaw.value;
    const baseline = initialFlaw.value;
    // Count alone is not enough: re-recording the same scope replaces rows in place.
    let recordedConflict = false;
    const saved: FlawCvssWriteResult[] = [];
    try {
      for (const cvssData of Object.values(rhFlawCvssScores.value)) {
        if (flaw.value !== origin) {
          clearCvssConflict(origin.uuid);
          throw new AffectReloadDiscarded();
        }
        const response = await saveOneFlawScore(
          cvssData,
          origin,
          baseline,
          () => { recordedConflict = true; },
        );
        if (response) saved.push(response as FlawCvssWriteResult);
      }
      if (recordedConflict) {
        // Keep scores that already landed so confirm does not POST/DELETE them again.
        adoptCompletedCvssWrites(saved, origin);
        throw new CvssScoresConflict();
      }
      // Merge written rows (and deletes) so non-RH scores stay put. The save queue
      // may still re-apply via afterSuccessQueue after a parent PUT replaces the flaw.
      adoptCompletedCvssWrites(saved, origin);
      return saved.filter(isPersistedFlawCvss);
    } catch (error) {
      // Conflict path already adopted above. Other failures still need partial adopt.
      if (!isCvssScoresConflict(error)) {
        adoptCompletedCvssWrites(saved, origin);
      }
      throw error;
    }
  }

  function updateScore(score: null | number) {
    rhCvss.value.score = score;
  }

  function updateVector(vector: null | string) {
    rhCvss.value.vector = vector;
    if (cvssVersion.value === CvssVersions.V4 && vector === null) parseVectorV4String(null);
    if (cvssVersion.value === CvssVersions.V3 && vector === null) cvss3Factors.value = {};
  }

  function updateUsingV3Vector(newCvssVector: null | string | undefined) {
    // Should this just update V3 instead of returnin if v4
    if (cvssVersion.value === CvssVersions.V4) return;

    updateVector(newCvssVector ?? '');
    const factors = parseCvss3Factors(newCvssVector ?? '');
    const newScore = calculateCvss3Score(factors);
    updateScore(newScore);
  }

  function reset() {
    updateVector(null);
    updateScore(null);
  }

  return {
    updateVector,
    updateUsingV3Vector,
    updateScore,
    cvss3Factors,
    cvssVersion,
    cvssVector,
    cvss4Score,
    cvss4Selections,
    cvss4Vector,
    cvssScore,
    wasCvssModified,
    wasFlawCvssModified,
    flawRhCvss,
    rhCvss,
    reset,
    parseVectorV4String,
    saveCvssScores,
    setMetric,
    shouldSyncVectors,
    ...useFlawCvssStrings(flawRhCvss),
    error,
  };
}

function useFlawCvssStrings(flawRhCvss: ComputedRef<ZodFlawCVSSType>) {
  const { flaw } = useFlaw();

  const flawNvdCvss = computed(() => getCvssData(flaw.value, IssuerEnum.Nist, cvssVersion.value));

  const nvdCvssString = computed(() => {
    const values = [formatScore(flawNvdCvss.value?.score), flawNvdCvss.value?.vector].filter(Boolean);
    return values.join(' ') || '-';
  });

  const rhCvssString = computed(() => {
    if (flawRhCvss.value.cvss_version === CvssVersions.V3) {
      const values = [formatScore(flawRhCvss.value?.score), flawRhCvss.value?.vector].filter(Boolean);
      return values.join(' ');
    }
    if (flawRhCvss.value.cvss_version === CvssVersions.V4) {
      const { score, vector } = flawRhCvss.value;
      return score + ' ' + vector;
    }
    return '-';
  });

  const shouldDisplayEmailNistForm = computed(() => {
    if (['', '-'].includes(rhCvssString.value) || ['', '-'].includes(nvdCvssString.value)) {
      return false;
    }
    if (flawRhCvss.value.comment) {
      return true;
    }
    return `${rhCvssString.value}` !== `${nvdCvssString.value}`;
  });

  const highlightedNvdCvssString = computed(() => {
    if (!flawNvdCvss.value?.vector
      || flawNvdCvss.value?.vector === '-'
      || !flawRhCvss.value?.vector) {
      return [[{ char: '-', isHighlighted: false }]];
    }

    const result = [];
    const nvdCvssValue = flawNvdCvss.value?.vector || '-';
    const cvssValue = flawRhCvss.value?.vector || '-';
    const maxLength = Math.max(nvdCvssValue.length, cvssValue.length);

    if (formatScore(flawNvdCvss.value?.score) !== formatScore(flawRhCvss.value?.score)) {
      result.push(
        { char: formatScore(flawNvdCvss.value?.score), isHighlighted: true },
        { char: ' ', isHighlighted: false },
      );
    }

    for (let i = 0; i < maxLength; i++) {
      const charFromFlaw = i < nvdCvssValue.length ? nvdCvssValue[i] : '';
      const charFromCvss = i < cvssValue.length ? cvssValue[i] : '';
      result.push({
        char: charFromFlaw,
        isHighlighted: shouldDisplayEmailNistForm.value && charFromFlaw !== charFromCvss,
      });
    }

    return groupWith((a, b) => a.isHighlighted === b.isHighlighted, result);
  });

  return {
    rhCvssString,
    nvdCvssString,
    highlightedNvdCvssString,
    shouldDisplayEmailNistForm,
  };
}
