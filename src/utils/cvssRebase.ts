import type { CollisionChoice } from '@/utils/flawRebase';

/** A stale CVSS token, or a create that matches an existing issuer and version. */
export function isCvssWriteConflict(error: unknown): boolean {
  const response = (error as { response?: { data?: unknown; status?: number } })?.response;
  if (response?.status === 409) return true;
  if (response?.status !== 400) return false;
  const text = typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? '');
  return /already exists|unique cvss/i.test(text);
}

/** Fields an analyst edits. The score is derived from the vector. */
export const CVSS_REBASE_FIELDS = ['comment', 'vector'] as const;

export type CvssRebaseField = typeof CVSS_REBASE_FIELDS[number];

export type CvssScoreSnapshot = {
  comment?: null | string;
  created_dt?: null | string;
  cvss_version?: null | string;
  issuer?: null | string;
  score?: null | number;
  updated_dt?: null | string;
  uuid?: null | string;
  vector?: null | string;
};

export type CvssFieldConflict = {
  field: 'removed' | CvssRebaseField;
  id: string;
  label: string;
  mine: string;
  server: string;
};

export type CvssRebaseResult = {
  conflicts: CvssFieldConflict[];
  formEdits: CvssRebaseField[];
  /** Local edits plus the server token. Null when the dialog has to choose or absence is adopted. */
  merged: CvssScoreSnapshot | null;
  /** Drop the local score (delete or adopt a server deletion). */
  remove: boolean;
};

export type CvssConflictRetryPlan =
  | {
    conflicts: CvssFieldConflict[];
    formEdits: CvssRebaseField[];
    kind: 'dialog';
    server?: CvssScoreSnapshot;
  }
  | { kind: 'adoptAbsence' }
  | { kind: 'fail' }
  | { kind: 'retry'; merged: CvssScoreSnapshot; remove: boolean };

const FIELD_LABELS: Record<'removed' | CvssRebaseField, string> = {
  comment: 'Comment',
  removed: 'Removed',
  vector: 'Vector',
};

function blank(value: unknown): string {
  return value == null ? '' : String(value);
}

function same(left: unknown, right: unknown): boolean {
  return blank(left) === blank(right);
}

export function hasCvssVector<T extends { vector?: null | string } | null | undefined>(
  score: T,
): score is { vector: string } & T {
  return score?.vector != null && score.vector !== '';
}

export function cvssScope(score: Pick<CvssScoreSnapshot, 'cvss_version' | 'issuer'>, owner: string): string {
  return `${owner}:${score.issuer ?? ''}:${score.cvss_version ?? ''}`;
}

export type CvssDiffPart = { changed: boolean; text: string };

function displayedCvss(value: string) {
  const at = value.indexOf('CVSS:');
  if (at < 0) return null;
  const [header, ...metrics] = value.slice(at).split('/');
  const byKey = new Map<string, string>();
  for (const metric of metrics) {
    const splitAt = metric.indexOf(':');
    // Comments like "Assessment CVSS:3.1/approved" are not vectors.
    if (splitAt <= 0) return null;
    byKey.set(metric.slice(0, splitAt), metric);
  }
  if (!byKey.size) return null;
  return { byKey, header, prefix: value.slice(0, at) };
}

/** Mark the score and vector metrics that differ. Other conflict text stays plain. */
export function cvssDiffParts(value: string, other: string): CvssDiffPart[] {
  const left = displayedCvss(value);
  const right = displayedCvss(other);
  if (!left || !right) return [{ changed: Boolean(left || right) && value !== other, text: value }];

  const parts: CvssDiffPart[] = [];
  const prefix = left.prefix.trimEnd();
  const gap = left.prefix.slice(prefix.length);
  if (prefix) parts.push({ changed: prefix !== right.prefix.trimEnd(), text: prefix });
  if (gap) parts.push({ changed: false, text: gap });
  parts.push({ changed: left.header !== right.header, text: left.header });
  for (const [key, metric] of left.byKey) {
    parts.push({ changed: false, text: '/' });
    parts.push({ changed: metric !== right.byKey.get(key), text: metric });
  }
  return parts;
}

function show(field: 'removed' | CvssRebaseField, score: CvssScoreSnapshot | undefined): string {
  if (!score || field === 'removed') return 'Removed';
  if (field === 'comment') return score.comment || 'Empty';
  const parts = [score.score, score.vector].filter(part => part != null && part !== '');
  return parts.length ? parts.join(' ') : 'Empty';
}

/** Vector/score plus comment so a removal choice does not hide what would be discarded. */
function showPresence(score: CvssScoreSnapshot | undefined): string {
  if (!score) return 'Removed';
  const head = show('vector', score);
  const comment = blank(score.comment);
  if (comment && head !== 'Empty') return `${head} · ${comment}`;
  if (comment) return comment;
  return head;
}

/**
 * Three-way compare for one CVSS score.
 * `base` is the page-load score, `local` is the unsaved score, `server` is the fresh copy.
 */
export function rebaseCvssScore(
  base: CvssScoreSnapshot | undefined,
  local: CvssScoreSnapshot,
  server: CvssScoreSnapshot | undefined,
  label: string,
  scope: string,
): CvssRebaseResult {
  if (!server) {
    if (!local.uuid) return { conflicts: [], formEdits: [], merged: local, remove: false };
    const localCleared = !hasCvssVector(local);
    const localMatchesBase = Boolean(base)
      && same(base?.vector, local.vector)
      && same(base?.comment, local.comment);
    // Unedited or already-cleared local: adopt the server deletion without a dialog.
    if (localCleared || localMatchesBase) {
      return { conflicts: [], formEdits: [], merged: null, remove: true };
    }
    return {
      conflicts: [{
        field: 'removed',
        id: `${scope}:removed`,
        label: `Removed · ${label}`,
        mine: showPresence(local),
        server: 'Removed',
      }],
      formEdits: [],
      merged: null,
      remove: false,
    };
  }

  // Classify row deletion before per-field conflicts so clearing the vector cannot
  // pair with a separate comment choice that still deletes the server comment.
  if (Boolean(base?.vector) && !local.vector) {
    const serverUnchanged = same(base?.vector, server.vector) && same(base?.comment, server.comment);
    if (!serverUnchanged) {
      return {
        conflicts: [{
          field: 'removed',
          id: `${scope}:removed`,
          label: `Removed · ${label}`,
          mine: 'Removed',
          server: showPresence(server),
        }],
        formEdits: ['vector'],
        merged: null,
        remove: false,
      };
    }
    return {
      conflicts: [],
      formEdits: ['vector'],
      merged: cvssFromChoices(local, server, ['vector'], {}, scope),
      remove: true,
    };
  }

  const conflicts: CvssFieldConflict[] = [];
  const formEdits: CvssRebaseField[] = [];
  for (const field of CVSS_REBASE_FIELDS) {
    const loaded = base?.[field];
    const formValue = local[field];
    const serverValue = server[field];
    // Create with no page-load baseline: blank draft defaults are not edits, so an
    // untouched empty comment cannot overwrite a server comment via "keep mine".
    const formChanged = base
      ? !same(loaded, formValue)
      : !same(serverValue, formValue) && blank(formValue) !== '';
    const serverChanged = base ? !same(loaded, serverValue) : false;
    if (formChanged) formEdits.push(field);
    if (formChanged && (serverChanged || !base) && !same(formValue, serverValue)) {
      conflicts.push({
        field,
        id: `${scope}:${field}`,
        label: `${FIELD_LABELS[field]} · ${label}`,
        mine: show(field, local),
        server: show(field, server),
      });
    }
  }

  if (conflicts.length) return { conflicts, formEdits, merged: null, remove: false };

  return {
    conflicts: [],
    formEdits,
    merged: cvssFromChoices(local, server, formEdits, {}, scope),
    remove: false,
  };
}

/** Shared catch-path planner for flaw and affect CVSS midair retries. */
export function planCvssConflictRetry(
  base: CvssScoreSnapshot | undefined,
  local: CvssScoreSnapshot,
  server: CvssScoreSnapshot | undefined,
  label: string,
  scope: string,
): CvssConflictRetryPlan {
  const result = rebaseCvssScore(base, local, server, label, scope);
  if (result.conflicts.length) {
    return {
      conflicts: result.conflicts,
      formEdits: result.formEdits,
      kind: 'dialog',
      server,
    };
  }
  if (result.remove && !result.merged) return { kind: 'adoptAbsence' };
  if (!result.merged) return { kind: 'fail' };
  return { kind: 'retry', merged: result.merged, remove: result.remove };
}

/** Prefer a persisted score when issuer+version appears more than once (e.g. local draft beside server). */
export function findMatchingCvssScore<T extends Pick<CvssScoreSnapshot, 'cvss_version' | 'issuer' | 'uuid'>>(
  scores: null | readonly T[] | undefined,
  target: Pick<CvssScoreSnapshot, 'cvss_version' | 'issuer'>,
): T | undefined {
  const matches = (scores ?? []).filter(
    score => score.issuer === target.issuer && score.cvss_version === target.cvss_version,
  );
  return matches.find(score => score.uuid) ?? matches[0];
}

type CvssScoreRow = {
  created_dt?: null | string;
} & Pick<CvssScoreSnapshot, 'cvss_version' | 'issuer' | 'uuid' | 'vector'>;

/**
 * One score per issuer and version. A saved score replaces the draft that has no uuid.
 * Clearing both vector and uuid removes the row (accepted deletion / server absence).
 */
export function replaceMatchingCvssScore<T extends CvssScoreRow>(
  scores: T[],
  saved: T,
): T[] {
  const index = scores.findIndex(score =>
    score.issuer === saved.issuer && score.cvss_version === saved.cvss_version);
  if (!hasCvssVector(saved) && !saved.uuid) {
    return index >= 0 ? scores.filter((_, itemIndex) => itemIndex !== index) : scores;
  }
  if (index < 0) return [...scores, saved];
  const next = scores.slice();
  next[index] = { ...scores[index], ...saved };
  if (!saved.uuid) delete next[index].created_dt;
  return next;
}

/** Apply dialog choices onto the local score and keep the server token. */
export function cvssFromChoices(
  local: CvssScoreSnapshot,
  server: CvssScoreSnapshot | undefined,
  formEdits: readonly CvssRebaseField[],
  choices: Readonly<Record<string, CollisionChoice>>,
  scope: string,
): CvssScoreSnapshot {
  if (choices[`${scope}:removed`] === 'mine') {
    // Confirm deletion of a score that still exists on the server.
    if (server?.uuid) {
      return {
        ...local,
        score: null,
        updated_dt: server.updated_dt ?? null,
        uuid: server.uuid,
        vector: null,
      };
    }
    // Server already deleted it; keep the local edit so the retry can recreate it.
    return { ...local, updated_dt: null, uuid: null };
  }
  if (choices[`${scope}:removed`] === 'server') {
    // Reject local deletion. Keep the server score when it still exists.
    if (server) return { ...server };
    return { ...local, score: null, updated_dt: null, uuid: null, vector: null };
  }
  if (!server) {
    return { ...local, score: null, updated_dt: null, uuid: null, vector: null };
  }

  const next: CvssScoreSnapshot = {
    ...local,
    updated_dt: server.updated_dt ?? local.updated_dt,
    uuid: server.uuid ?? local.uuid,
  };
  for (const field of CVSS_REBASE_FIELDS) {
    if (formEdits.includes(field) && choices[`${scope}:${field}`] !== 'server') continue;
    next[field] = server[field];
    if (field === 'vector') next.score = server.score;
  }
  return next;
}
