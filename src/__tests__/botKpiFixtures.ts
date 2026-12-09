import type {
  AegisBotFeatureKpi, AegisBotKpiEntry, AegisBotKpiMetrics, AegisBotKpiProgress,
} from '@/types/aegisAI';

export const botEntry = (cve: string, feature = 'impact'): AegisBotKpiEntry => ({
  cve_id: cve,
  feature,
  aegis_version: '0.9.2',
  datetime: '2026-09-01T00:00:00Z',
  type: 'AI-Bot',
  deviation: 0,
  data_quality: 0.8,
  confidence: 0.9,
});

// Consecutive per-flaw entries (CVE-2026-0001, CVE-2026-0002, …) for sizing
// a selection, e.g. 1000 flaws refreshed per request.
export const botEntries = (first: number, count: number): AegisBotKpiEntry[] =>
  Array.from({ length: count }, (_, index) => botEntry(`CVE-2026-${String(first + index).padStart(4, '0')}`));

export const botFeatures: Record<string, AegisBotFeatureKpi> = {
  impact: {
    suggested: 2,
    kept: 1,
    modified: 1,
    skipped: 0,
    acceptance_rate: 50,
    avg_confidence: 0.7,
    avg_data_quality: 0.6,
    avg_suggestion_deviation: 0.5,
  },
};

// One response of the osidb-bot KPI refresh protocol: every response is a
// full best-effort snapshot of the whole selection (entries, features,
// total_flaws_processed, available_components) plus a `progress` block whose
// `complete` flag tells the client to stop repeating the request. A response
// without `progress` is treated as complete (old-server compat). Until
// complete the numbers are provisional, so only the final response is
// authoritative.
export function botSnapshot(
  entries: AegisBotKpiEntry[],
  progress?: AegisBotKpiProgress | null,
  overrides: Partial<AegisBotKpiMetrics> = {},
): AegisBotKpiMetrics {
  return {
    entries,
    features: {},
    progress: progress ?? undefined,
    total_flaws_processed: 0,
    ...overrides,
  };
}

export function deferred<T = void>() {
  let resolve!: (value: PromiseLike<T> | T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
