/** The affect list or flaw changed while a reload/save was in flight. */
export class AffectReloadDiscarded extends Error {
  constructor() {
    super('Affect reload discarded because the flaw changed.');
    this.name = 'AffectReloadDiscarded';
  }
}

export function isAffectReloadDiscarded(error: unknown): boolean {
  return error instanceof AffectReloadDiscarded;
}

/** Dialog recorded; the save must stop so the analyst can choose. */
export class CvssScoresConflict extends Error {
  constructor() {
    super('CVSS scores conflict');
    this.name = 'CvssScoresConflict';
  }
}

export function isCvssScoresConflict(error: unknown): boolean {
  return error instanceof CvssScoresConflict;
}
