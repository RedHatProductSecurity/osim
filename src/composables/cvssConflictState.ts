import { shallowRef } from 'vue';

import type { CvssFieldConflict, CvssRebaseField, CvssScoreSnapshot } from '@/utils/cvssRebase';

export { CvssScoresConflict, isCvssScoresConflict } from './sessionErrors';

export type PendingCvssScore = {
  /** Set for an affect score. A flaw score leaves this empty. */
  affectUuid?: string;
  formEdits: CvssRebaseField[];
  issuer?: null | string;
  local: CvssScoreSnapshot;
  scope: string;
  server?: CvssScoreSnapshot;
  version?: null | string;
};

export type PendingCvssConflict = {
  conflicts: CvssFieldConflict[];
  /** Flaw that recorded the conflict. Stale saves for another flaw must not clear it. */
  flawUuid?: string;
  scores: PendingCvssScore[];
};

export const pendingCvssConflict = shallowRef<null | PendingCvssConflict>(null);

/** Clear the dialog. Pass a flaw uuid to leave another flaw's conflict alone. */
export function clearCvssConflict(forFlawUuid?: string) {
  if (
    forFlawUuid
    && pendingCvssConflict.value?.flawUuid
    && pendingCvssConflict.value.flawUuid !== forFlawUuid
  ) {
    return;
  }
  pendingCvssConflict.value = null;
}

/** Drop affect-scoped rows only. Flaw-level conflicts stay open across affect resets. */
export function clearAffectCvssConflicts(forFlawUuid?: string) {
  const pending = pendingCvssConflict.value;
  if (!pending) return;
  // A stale save for another flaw must not wipe this flaw's affect CVSS dialog.
  if (
    forFlawUuid
    && pending.flawUuid
    && pending.flawUuid !== forFlawUuid
  ) {
    return;
  }
  const flawScores = pending.scores.filter(score => !score.affectUuid);
  if (flawScores.length === pending.scores.length) return;
  if (!flawScores.length) {
    pendingCvssConflict.value = null;
    return;
  }
  const scopes = new Set(flawScores.map(score => score.scope));
  pendingCvssConflict.value = {
    conflicts: pending.conflicts.filter(conflict =>
      [...scopes].some(scope => conflict.id === scope || conflict.id.startsWith(`${scope}:`))),
    flawUuid: pending.flawUuid,
    scores: flawScores,
  };
}

export function recordCvssConflict(
  score: PendingCvssScore,
  conflicts: CvssFieldConflict[],
  flawUuid?: string,
) {
  if (!conflicts.length) return;
  const current = pendingCvssConflict.value ?? { conflicts: [], flawUuid, scores: [] };
  // Replace same-scope rows so a second save behind an open dialog cannot leave
  // stale choices keyed by the same conflict ids.
  const isScopeRow = (conflict: CvssFieldConflict) =>
    conflict.id === score.scope || conflict.id.startsWith(`${score.scope}:`);
  pendingCvssConflict.value = {
    conflicts: [...current.conflicts.filter(conflict => !isScopeRow(conflict)), ...conflicts],
    flawUuid: current.flawUuid ?? flawUuid,
    scores: [...current.scores.filter(row => row.scope !== score.scope), score],
  };
}
