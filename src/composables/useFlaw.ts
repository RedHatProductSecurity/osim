import { ref, readonly, computed } from 'vue';

import { clearCvssConflict } from '@/composables/cvssConflictState';

import type { ZodAffectType } from '@/types';
import type { ZodFlawCVSSType, ZodFlawLabelType, ZodFlawType } from '@/types/zodFlaw';
import { replaceMatchingCvssScore } from '@/utils/cvssRebase';
import { deepCopyFromRaw, mergeBy, serializeWithExclude } from '@/utils/helpers';

const flaw = ref<ZodFlawType>(blankFlaw());
const initialFlaw = ref<ZodFlawType>(blankFlaw());
// Counts same-flaw model replacements (post-save syncs, refetches) so field
// state wiped by a resync can be restored. Navigation is not a resync.
const flawResyncCount = ref(0);
// Fields the user resolved a mid-air collision by taking the server value
// for. AI suggestion tracking retires suggestions for them instead of
// restoring, and only for the resync that adopted them.
const serverChosenFlawFields = ref<ReadonlySet<string>>(new Set());

function resetFlaw() {
  flaw.value = blankFlaw();
  initialFlaw.value = blankFlaw();
  serverChosenFlawFields.value = new Set();
  clearCvssConflict();
}

type FlawDataType = RelatedDataType | ZodFlawType;
type RelatedDataType = ZodAffectType[] | ZodFlawCVSSType[] | ZodFlawLabelType[];
type FlawFieldsWithEndpoints = 'affects' | 'cvss_scores' | 'labels';
type WithUUID = { uuid: string }[];
function setFlaw(flawData: FlawDataType, key?: FlawFieldsWithEndpoints, replace: boolean = true) {
  const previousFlaw = flaw.value;
  if (!key) {
    const nextFlaw = flawData as ZodFlawType;
    if (previousFlaw.uuid && nextFlaw.uuid !== previousFlaw.uuid) clearCvssConflict();
    flaw.value = nextFlaw;
    if (flawData !== previousFlaw && previousFlaw.uuid && (flawData as ZodFlawType).uuid === previousFlaw.uuid) {
      serverChosenFlawFields.value = new Set();
      flawResyncCount.value += 1;
    }
  } else if (!replace && Array.isArray(flawData)) {
    flaw.value[key] = mergeBy(flaw.value[key] as WithUUID, flawData as WithUUID, 'uuid') as any;
  } else {
    Object.assign(flaw.value, { [key]: flawData });
  }
  initialFlaw.value = deepCopyFromRaw(flaw.value);
}

/**
 * Applies a background-loaded field (affects, audit history) to the flaw model
 * and the save baseline. Unlike setFlaw(), the baseline of unrelated fields is
 * preserved so edits made while the field was still loading (e.g. AI suggestions)
 * keep the flaw marked as updated and are not silently skipped on save.
 */
function setLateFlawField<K extends 'affects' | 'history'>(key: K, value: NonNullable<ZodFlawType[K]>) {
  flaw.value[key] = value;
  initialFlaw.value[key] = deepCopyFromRaw(value);
}

function syncSavedLabels(labels: ZodFlawLabelType[]) {
  initialFlaw.value.labels = deepCopyFromRaw(labels);
}

// Update only server-owned affect fields; setFlaw would reset the baseline for unrelated dirty flaw edits.
function syncLinkedAffect(
  loadedFlaw: ZodFlawType, affectUuid: string, tracker: ZodAffectType['tracker'], updatedDt?: null | string,
) {
  if (flaw.value !== loadedFlaw || initialFlaw.value.uuid !== loadedFlaw.uuid) return;
  for (const snapshot of [flaw.value, initialFlaw.value]) {
    snapshot.affects = snapshot.affects.map(affect => affect.uuid === affectUuid
      ? { ...affect, tracker, ...(updatedDt ? { updated_dt: updatedDt } : {}) }
      : affect);
  }
  // Tracker updates may synchronously save the related flaw (and advance its updated_dt).
  // No flaw fetch here: later flaw PUTs may need a reload on 409 rather than a guessed timestamp.
}

const CHILD_COLLECTIONS = new Set<keyof ZodFlawType>([
  'acknowledgments',
  'affects',
  'comments',
  'cvss_scores',
  'labels',
  'references',
  'trackers',
]);

function cloneField<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

function acceptServerTimestamp(updatedDt: null | string | undefined) {
  if (!updatedDt) return;
  flaw.value.updated_dt = updatedDt;
  initialFlaw.value.updated_dt = updatedDt;
}

function acceptAddedAffects(affects: ZodAffectType[]) {
  const known = new Set(flaw.value.affects.flatMap(affect => affect.uuid ? [affect.uuid] : []));
  const added = affects.filter(affect => affect.uuid && !known.has(affect.uuid));
  if (!added.length) return;
  flaw.value.affects = [...flaw.value.affects, ...added];
  initialFlaw.value.affects = [...initialFlaw.value.affects, ...added.map(affect => cloneField(affect))];
}

function acceptSavedAffects(saved: ZodAffectType[]) {
  if (!saved.length) return;
  flaw.value.affects = mergeBy(flaw.value.affects, saved, 'uuid');
  initialFlaw.value.affects = mergeBy(
    initialFlaw.value.affects,
    saved.map(affect => cloneField(affect)),
    'uuid',
  );
}

function acceptSavedCvssScores(saved: ZodFlawCVSSType[]) {
  if (!saved.length) return;
  flaw.value.cvss_scores = saved.reduce(
    (scores, score) => replaceMatchingCvssScore(scores, score),
    flaw.value.cvss_scores ?? [],
  );
  // Advance only scores that saved. Copying flaw.value would mark unsaved
  // versions (e.g. V4 while V3 landed) as clean in the baseline.
  initialFlaw.value.cvss_scores = saved.reduce(
    (scores, score) => replaceMatchingCvssScore(scores, deepCopyFromRaw(score)),
    deepCopyFromRaw(initialFlaw.value.cvss_scores ?? []),
  );
}

function acceptDeletedCvssScores(deletedUuids: string[]) {
  if (!deletedUuids.length) return;
  const gone = new Set(deletedUuids);
  const keep = (scores: ZodFlawCVSSType[]) => scores.filter(score => !score.uuid || !gone.has(score.uuid));
  flaw.value.cvss_scores = keep(flaw.value.cvss_scores ?? []);
  initialFlaw.value.cvss_scores = keep(initialFlaw.value.cvss_scores ?? []);
}

/** Set the save baseline for one score to the conflict's server snapshot. */
function acceptCvssBaseline(score: ZodFlawCVSSType) {
  initialFlaw.value.cvss_scores = replaceMatchingCvssScore(
    initialFlaw.value.cvss_scores ?? [],
    deepCopyFromRaw(score),
  );
}

/** Drop a score from the flaw baseline after accepting a server deletion or recreate. */
function clearCvssBaseline(issuer?: null | string, version?: null | string) {
  initialFlaw.value.cvss_scores = (initialFlaw.value.cvss_scores ?? []).filter(
    score => !(score.issuer === issuer && score.cvss_version === version),
  );
}

/** Sync affect CVSS without replacing other local affect field edits. */
function acceptSavedAffectCvss(saved: ZodAffectType[]) {
  if (!saved.length) return;
  const byUuid = new Map(saved.flatMap(affect =>
    affect.uuid ? [[affect.uuid, affect] as const] : []));
  const patch = (row: ZodAffectType) => {
    const next = row.uuid ? byUuid.get(row.uuid) : undefined;
    if (!next) return row;
    return {
      ...row,
      cvss_scores: deepCopyFromRaw(next.cvss_scores ?? []),
      // Keep the previous affect token. Adopting next.updated_dt while parent
      // fields stay local would let a later PUT overwrite concurrent parent edits.
    };
  };
  flaw.value.affects = flaw.value.affects.map(patch);
  initialFlaw.value.affects = initialFlaw.value.affects.map(patch);
}

function dropAffects(uuids: string[]) {
  if (!uuids.length) return;
  const gone = new Set(uuids);
  const keep = (affects: ZodAffectType[]) => affects.filter(affect => !affect.uuid || !gone.has(affect.uuid));
  flaw.value.affects = keep(flaw.value.affects);
  initialFlaw.value.affects = keep(initialFlaw.value.affects);
}

// Copy the saved flaw onto both snapshots, leaving child collections dirty when they still differ.
// serverChosenFields are the fields the user kept the server value for in the
// collision resolution that produced this save.
function acceptServerFlaw(saved: ZodFlawType, serverChosenFields: Iterable<string> = []) {
  for (const key of Object.keys(saved) as (keyof ZodFlawType)[]) {
    if (CHILD_COLLECTIONS.has(key)) continue;
    flaw.value[key] = cloneField(saved[key]) as never;
    initialFlaw.value[key] = cloneField(saved[key]) as never;
  }
  serverChosenFlawFields.value = new Set(serverChosenFields);
  // Server-adopted values are a model resync, not user edits: AI suggestion
  // tracking must not record them as partial modifications of a suggestion.
  flawResyncCount.value += 1;
}

const isFlawUpdated = computed(
  () => {
    const keysToExclude: Array<keyof ZodFlawType> = ['affects', 'trackers', 'cvss_scores'];
    return serializeWithExclude(flaw.value, keysToExclude)
      !== serializeWithExclude(initialFlaw.value, keysToExclude);
  },
);

export function useFlaw() {
  return {
    flaw,
    flawResyncCount: readonly(flawResyncCount),
    serverChosenFlawFields: readonly(serverChosenFlawFields),
    initialFlaw: readonly(initialFlaw),
    isFlawUpdated,
    acceptServerFlaw,
    acceptServerTimestamp,
    acceptAddedAffects,
    acceptCvssBaseline,
    acceptDeletedCvssScores,
    acceptSavedAffectCvss,
    acceptSavedAffects,
    acceptSavedCvssScores,
    clearCvssBaseline,
    dropAffects,
    resetFlaw,
    setFlaw,
    setLateFlawField,
    syncLinkedAffect,
    syncSavedLabels,
  };
}

export function blankFlaw(): ZodFlawType {
  return {
    affects: [],
    classification: {
      state: 'NEW',
      workflow: '',
    },
    components: [],
    unembargo_dt: null,
    reported_dt: new Date().toISOString(),
    uuid: '',
    cve_id: '',
    cvss_scores: [],
    cwe_id: '',
    comment_zero: '',
    embargoed: false,
    impact: null,
    major_incident_state: '',
    source: '',
    title: '',
    owner: '',
    team_id: '',
    cve_description: '',
    statement: '',
    mitigation: '',
    task_key: '',
    comments: [],
    labels: [],
    references: [],
    acknowledgments: [],
    alerts: [],
  };
}
