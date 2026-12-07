import { ref } from 'vue';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { blankFlaw, useFlaw } from '@/composables/useFlaw';

import type { AegisChangeEntry, AegisMetadata } from '@/types/aegisAI';
import type { ImpactEnumWithBlankType } from '@/types/zodShared';
import { ZodAegisChangeTypeEnum } from '@/types/zodFlaw';

import { useAegisMetadataTracking } from '../useAegisMetadataTracking';
import { useAegisPendingSuggestion } from '../useAegisPendingSuggestion';

const tracking = useAegisMetadataTracking();
const pending: AegisChangeEntry = {
  type: 'AI-Bot-Pending',
  timestamp: '2026-11-20T10:00:00Z',
  value: 'LOW',
  explanation: 'External references indicate limited exploitability',
  confidence: 0.87,
  data_quality: 0.72,
  tools_used: ['external_references_tool', 'cve_tool'],
};

function usePendingField(
  fieldName: string,
  value: null | string | string[] | undefined,
) {
  const valueRef = ref<null | string | string[] | undefined>(value);
  return { ...useAegisPendingSuggestion(fieldName, valueRef), valueRef };
}

/**
 * Loads a flaw the way useFetchFlaw does: the tracking store is initialized
 * from the very object stored on the flaw, so both share the same arrays.
 */
function loadFlawWithMetadata(
  metadata: AegisMetadata,
  impact: ImpactEnumWithBlankType | null = 'CRITICAL',
) {
  const flawData = { ...blankFlaw(), impact, aegis_meta: metadata };
  useFlaw().setFlaw(flawData);
  tracking.setAegisMetadata(flawData.aegis_meta);
  return flawData;
}

beforeEach(() => {
  useFlaw().resetFlaw();
  tracking.setAegisMetadata({});
});

afterEach(() => {
  useFlaw().resetFlaw();
  tracking.setAegisMetadata({});
});

describe('useAegisPendingSuggestion pending detection', () => {
  it('accepts the AI-Bot decision change types without accepting arbitrary change types', () => {
    expect(ZodAegisChangeTypeEnum.parse(pending.type)).toBe('AI-Bot-Pending');
    expect(ZodAegisChangeTypeEnum.parse('AI-Bot-Rejected')).toBe('AI-Bot-Rejected');
    expect(ZodAegisChangeTypeEnum.safeParse('AI-Bot-Pending-Unprocessed').success).toBe(false);
  });

  it('exposes the unprocessed trailing suggestion for its field', () => {
    tracking.setAegisMetadata({ impact: [structuredClone(pending)] });
    const { pendingEntry } = usePendingField('impact', 'CRITICAL');
    expect(pendingEntry.value).toEqual(pending);
  });

  it('ignores suggestions recorded for other fields', () => {
    tracking.setAegisMetadata({
      impact_other: [structuredClone(pending)],
      title: [structuredClone(pending)],
    });
    const { pendingEntry } = usePendingField('impact', 'CRITICAL');
    expect(pendingEntry.value).toBeNull();
  });

  it.each(['AI', 'Partial AI', 'AI-Bot', 'AI-Bot-Skipped', 'AI-Bot-Rejected'] as const)(
    'treats a trailing %s entry as processed',
    (type) => {
      tracking.setAegisMetadata({
        impact: [
          structuredClone(pending),
          { type, timestamp: '2026-11-20T11:00:00Z', value: 'LOW' },
        ],
      });
      const { pendingEntry } = usePendingField('impact', 'CRITICAL');
      expect(pendingEntry.value).toBeNull();
    },
  );

  it.each([undefined, null, {}])('finds no suggestion without recorded metadata (%p)', (metadata) => {
    tracking.setAegisMetadata(metadata as AegisMetadata | null | undefined);
    const { pendingEntry } = usePendingField('impact', 'CRITICAL');
    expect(pendingEntry.value).toBeNull();
  });

  it('hides the suggestion once the current value matches it', () => {
    tracking.setAegisMetadata({ impact: [structuredClone(pending)] });
    const { pendingEntry } = usePendingField('impact', 'LOW');
    expect(pendingEntry.value).toBeNull();
  });

  it('hides an empty-list suggestion when the current list is already empty', () => {
    tracking.setAegisMetadata({ components: [{ ...structuredClone(pending), value: [] }] });
    expect(usePendingField('components', []).pendingEntry.value).toBeNull();
  });

  it('compares list suggestions by content', () => {
    const listPending = { ...structuredClone(pending), value: ['openssl', 'libxml2'] };
    tracking.setAegisMetadata({ components: [listPending] });

    expect(usePendingField('components', ['openssl', 'libxml2']).pendingEntry.value).toBeNull();
    expect(usePendingField('components', ['libxml2', 'openssl']).pendingEntry.value).toEqual(listPending);
    expect(usePendingField('components', []).pendingEntry.value).toEqual(listPending);
  });

  it('reactively clears the pending entry when the value becomes the suggestion', () => {
    tracking.setAegisMetadata({ impact: [structuredClone(pending)] });
    const { pendingEntry, valueRef } = usePendingField('impact', 'CRITICAL');
    expect(pendingEntry.value).toEqual(pending);

    valueRef.value = 'LOW';
    expect(pendingEntry.value).toBeNull();
  });
});

describe('useAegisPendingSuggestion accept', () => {
  it('applies the suggested value and records an AI-Bot entry superseding the pending one', () => {
    tracking.setAegisMetadata({ impact: [structuredClone(pending)] });
    const { accept, pendingEntry, valueRef } = usePendingField('impact', 'CRITICAL');
    const before = new Date().toISOString();
    accept();
    const after = new Date().toISOString();

    expect(valueRef.value).toBe('LOW');
    expect(pendingEntry.value).toBeNull();

    const entries = tracking.getAegisMetadata().impact;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual(pending);
    expect(entries[1]).toMatchObject({
      type: 'AI-Bot',
      value: 'LOW',
      explanation: pending.explanation,
      confidence: pending.confidence,
      data_quality: pending.data_quality,
      tools_used: pending.tools_used,
    });
    expect(new Date(entries[1].timestamp).getTime()).toBeGreaterThanOrEqual(new Date(before).getTime());
    expect(new Date(entries[1].timestamp).getTime()).toBeLessThanOrEqual(new Date(after).getTime());
  });

  it('records the accepted decision exactly once in the loaded flaw aegis_meta', () => {
    loadFlawWithMetadata({ impact: [structuredClone(pending)] });
    const { accept, valueRef } = usePendingField('impact', 'CRITICAL');
    accept();

    expect(valueRef.value).toBe('LOW');
    const expected = [pending, expect.objectContaining({ type: 'AI-Bot', value: 'LOW' })];
    expect(tracking.getAegisMetadata().impact).toEqual(expected);
    expect(useFlaw().flaw.value.aegis_meta?.impact).toEqual(expected);
    expect(useFlaw().isFlawUpdated.value).toBe(true);
  });

  it('keeps earlier field history when accepting and mirrors the decision on the loaded flaw', () => {
    const acceptedEarlier: AegisChangeEntry = {
      type: 'AI-Bot',
      timestamp: '2026-11-19T09:00:00Z',
      value: 'MODERATE',
    };
    loadFlawWithMetadata({ impact: [acceptedEarlier, structuredClone(pending)] });
    const { accept, valueRef } = usePendingField('impact', 'CRITICAL');
    accept();

    expect(valueRef.value).toBe('LOW');
    const expected = [
      acceptedEarlier,
      pending,
      expect.objectContaining({ type: 'AI-Bot', value: 'LOW' }),
    ];
    expect(tracking.getAegisMetadata().impact).toEqual(expected);
    expect(useFlaw().flaw.value.aegis_meta?.impact).toEqual(expected);
  });

  it('does nothing without a pending suggestion', () => {
    tracking.setAegisMetadata({
      impact: [{ type: 'AI-Bot', timestamp: '2026-11-19T09:00:00Z', value: 'LOW' }],
    });
    const { accept, pendingEntry, valueRef } = usePendingField('impact', 'CRITICAL');
    accept();

    expect(valueRef.value).toBe('CRITICAL');
    expect(pendingEntry.value).toBeNull();
    expect(tracking.getAegisMetadata().impact).toHaveLength(1);
  });

  it('exposes no applicable value without a pending suggestion', () => {
    const { hasApplicableValue } = usePendingField('impact', 'CRITICAL');
    expect(hasApplicableValue.value).toBe(false);
  });

  it.each<[string, AegisChangeEntry, boolean]>([
    ['a normal value', structuredClone(pending), true],
    ['an empty string', { ...structuredClone(pending), value: '' }, true],
    ['a non-empty list value', { ...structuredClone(pending), value: ['openssl', 'libxml2'] }, true],
    ['an empty list value', { ...structuredClone(pending), value: [] }, false],
    ['a missing value', { ...structuredClone(pending), value: undefined }, false],
    ['a null value', { ...structuredClone(pending), value: null } as unknown as AegisChangeEntry, false],
  ])('flags whether a pending suggestion with %s has a value to apply', (_label, entry, applicable) => {
    tracking.setAegisMetadata({ impact: [structuredClone(entry)] });
    const { hasApplicableValue } = usePendingField('impact', 'CRITICAL');
    expect(hasApplicableValue.value).toBe(applicable);
  });

  it.each<[string, AegisChangeEntry]>([
    ['a missing value', { ...structuredClone(pending), value: undefined }],
    ['a null value', { ...structuredClone(pending), value: null } as unknown as AegisChangeEntry],
    ['an empty list value', { ...structuredClone(pending), value: [] }],
  ])('does nothing when the pending suggestion has %s to apply', (_label, entry) => {
    tracking.setAegisMetadata({ impact: [structuredClone(entry)] });
    const { accept, pendingEntry, valueRef } = usePendingField('impact', 'CRITICAL');
    accept();

    expect(valueRef.value).toBe('CRITICAL');
    expect(pendingEntry.value).toEqual(entry);
    expect(tracking.getAegisMetadata().impact).toEqual([entry]);
  });

  it('still applies an empty-string suggestion value', () => {
    const emptyStringPending = { ...structuredClone(pending), value: '' };
    tracking.setAegisMetadata({ impact: [emptyStringPending] });
    const { accept, pendingEntry, valueRef } = usePendingField('impact', 'CRITICAL');
    accept();

    expect(valueRef.value).toBe('');
    expect(pendingEntry.value).toBeNull();
    expect(tracking.getAegisMetadata().impact).toEqual([
      emptyStringPending,
      expect.objectContaining({ type: 'AI-Bot', value: '' }),
    ]);
  });

  it('records the accepted decision once even when the flaw metadata is decoupled from the tracking store', () => {
    // After a post-save resync the flaw owns a clone of the server metadata.
    const flawData = {
      ...blankFlaw(),
      impact: 'CRITICAL' as const,
      aegis_meta: { impact: [structuredClone(pending)] },
    };
    useFlaw().setFlaw(flawData);
    tracking.setAegisMetadata(structuredClone(flawData.aegis_meta));

    const { accept } = usePendingField('impact', 'CRITICAL');
    accept();

    const expected = [pending, expect.objectContaining({ type: 'AI-Bot', value: 'LOW' })];
    expect(tracking.getAegisMetadata().impact).toEqual(expected);
    expect(useFlaw().flaw.value.aegis_meta?.impact).toEqual(expected);
    expect(useFlaw().isFlawUpdated.value).toBe(true);
  });
});

describe('useAegisPendingSuggestion reject', () => {
  it('appends an AI-Bot-Rejected entry carrying the discarded suggestion', () => {
    tracking.setAegisMetadata({ impact: [structuredClone(pending)] });
    const { pendingEntry, reject, valueRef } = usePendingField('impact', 'CRITICAL');
    const before = new Date().toISOString();
    reject();
    const after = new Date().toISOString();

    expect(pendingEntry.value).toBeNull();
    expect(valueRef.value).toBe('CRITICAL');

    const entries = tracking.getAegisMetadata().impact;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual(pending);
    expect(entries[1]).toMatchObject({
      type: 'AI-Bot-Rejected',
      value: 'LOW',
      explanation: pending.explanation,
      confidence: pending.confidence,
      data_quality: pending.data_quality,
      tools_used: pending.tools_used,
    });
    expect(new Date(entries[1].timestamp).getTime()).toBeGreaterThanOrEqual(new Date(before).getTime());
    expect(new Date(entries[1].timestamp).getTime()).toBeLessThanOrEqual(new Date(after).getTime());
    expect(tracking.hasAegisChanges()).toBe(true);
  });

  it('preserves earlier field history when rejecting', () => {
    const accepted: AegisChangeEntry = {
      type: 'AI-Bot',
      timestamp: '2026-11-19T09:00:00Z',
      value: 'MODERATE',
    };
    tracking.setAegisMetadata({ impact: [accepted, structuredClone(pending)] });
    const { reject } = usePendingField('impact', 'CRITICAL');
    reject();

    expect(tracking.getAegisMetadata().impact).toEqual([
      accepted,
      pending,
      expect.objectContaining({ type: 'AI-Bot-Rejected', value: 'LOW' }),
    ]);
  });

  it('leaves other fields and non-pending trailing entries untouched', () => {
    tracking.setAegisMetadata({
      impact: [{ type: 'AI', timestamp: '2026-11-19T09:00:00Z', value: 'LOW' }],
      title: [structuredClone(pending)],
    });
    const { reject } = usePendingField('impact', 'CRITICAL');
    reject();

    expect(tracking.getAegisMetadata().impact).toHaveLength(1);
    expect(tracking.getAegisMetadata().title).toEqual([pending]);
  });

  it.each(['AI', 'Partial AI', 'AI-Bot', 'AI-Bot-Skipped', 'AI-Bot-Rejected'] as const)(
    'does nothing when the trailing entry is an already-decided %s entry',
    (type) => {
      tracking.setAegisMetadata({
        impact: [
          structuredClone(pending),
          { type, timestamp: '2026-11-20T11:00:00Z', value: 'LOW' },
        ],
      });
      const { pendingEntry, reject, valueRef } = usePendingField('impact', 'CRITICAL');
      reject();

      expect(valueRef.value).toBe('CRITICAL');
      expect(pendingEntry.value).toBeNull();
      expect(tracking.getAegisMetadata().impact).toHaveLength(2);
    },
  );

  it.each<[string, AegisChangeEntry]>([
    ['a missing value', { ...structuredClone(pending), value: undefined }],
    ['a null value', { ...structuredClone(pending), value: null } as unknown as AegisChangeEntry],
  ])('still records the rejection of a pending suggestion with %s', (_label, entry) => {
    tracking.setAegisMetadata({ impact: [structuredClone(entry)] });
    const { pendingEntry, reject, valueRef } = usePendingField('impact', 'CRITICAL');
    reject();

    expect(pendingEntry.value).toBeNull();
    expect(valueRef.value).toBe('CRITICAL');
    expect(tracking.getAegisMetadata().impact).toEqual([
      entry,
      expect.objectContaining({ type: 'AI-Bot-Rejected' }),
    ]);
  });

  it('still records the rejection of a pending suggestion with an empty list value', () => {
    const emptyListPending = { ...structuredClone(pending), value: [] };
    tracking.setAegisMetadata({ components: [emptyListPending] });
    const { pendingEntry, reject, valueRef } = usePendingField('components', ['openssl']);
    reject();

    expect(pendingEntry.value).toBeNull();
    expect(valueRef.value).toEqual(['openssl']);
    expect(tracking.getAegisMetadata().components).toEqual([
      emptyListPending,
      expect.objectContaining({ type: 'AI-Bot-Rejected', value: [] }),
    ]);
  });

  it('does not flag the rejected value as bot-generated when the user later applies it manually', () => {
    tracking.setAegisMetadata({ impact: [structuredClone(pending)] });
    const { reject, valueRef } = usePendingField('impact', 'CRITICAL');
    reject();

    valueRef.value = 'LOW';
    expect(tracking.isFieldValueAIBot('impact', 'LOW')).toBe(false);
    expect(tracking.getAIBotEntry('impact')).toBeUndefined();
  });

  it('flags the field bot-generated again when a repeated suggestion is rejected and its value re-applied', () => {
    // Server log after an accepted LOW suggestion and a new pending LOW
    // suggestion that arrived while the field value differed.
    const accepted: AegisChangeEntry = {
      type: 'AI-Bot',
      timestamp: '2026-11-19T09:00:00Z',
      value: 'LOW',
    };
    loadFlawWithMetadata({ impact: [accepted, structuredClone(pending)] });
    const { reject, valueRef } = usePendingField('impact', 'CRITICAL');
    reject();
    expect(valueRef.value).toBe('CRITICAL');

    valueRef.value = 'LOW';
    expect(tracking.isFieldValueAIBot('impact', 'LOW')).toBe(true);
    expect(tracking.getAIBotEntry('impact')).toEqual(accepted);
  });

  it('mirrors the appended rejection entry on the loaded flaw aegis_meta so the decision is saved', () => {
    loadFlawWithMetadata({ impact: [structuredClone(pending)] });
    const { reject, valueRef } = usePendingField('impact', 'CRITICAL');
    reject();

    expect(valueRef.value).toBe('CRITICAL');
    const expected = [pending, expect.objectContaining({ type: 'AI-Bot-Rejected', value: 'LOW' })];
    expect(tracking.getAegisMetadata().impact).toEqual(expected);
    expect(useFlaw().flaw.value.aegis_meta?.impact).toEqual(expected);
    expect(useFlaw().isFlawUpdated.value).toBe(true);
    expect(tracking.hasAegisChanges()).toBe(true);
  });

  it('keeps earlier entries on the loaded flaw when rejecting', () => {
    const accepted: AegisChangeEntry = {
      type: 'AI-Bot',
      timestamp: '2026-11-19T09:00:00Z',
      value: 'MODERATE',
    };
    loadFlawWithMetadata({ impact: [accepted, structuredClone(pending)] });
    const { reject } = usePendingField('impact', 'CRITICAL');
    reject();

    const expected = [
      accepted,
      pending,
      expect.objectContaining({ type: 'AI-Bot-Rejected', value: 'LOW' }),
    ];
    expect(tracking.getAegisMetadata().impact).toEqual(expected);
    expect(useFlaw().flaw.value.aegis_meta?.impact).toEqual(expected);
    expect(useFlaw().isFlawUpdated.value).toBe(true);
  });

  it('records the rejected decision once even when the flaw metadata is decoupled from the tracking store', () => {
    // After a post-save resync the flaw owns a clone of the server metadata.
    const flawData = {
      ...blankFlaw(),
      impact: 'CRITICAL' as const,
      aegis_meta: { impact: [structuredClone(pending)] },
    };
    useFlaw().setFlaw(flawData);
    tracking.setAegisMetadata(structuredClone(flawData.aegis_meta));

    const { reject } = usePendingField('impact', 'CRITICAL');
    reject();

    const expected = [pending, expect.objectContaining({ type: 'AI-Bot-Rejected', value: 'LOW' })];
    expect(tracking.getAegisMetadata().impact).toEqual(expected);
    expect(useFlaw().flaw.value.aegis_meta?.impact).toEqual(expected);
    expect(useFlaw().isFlawUpdated.value).toBe(true);
  });
});
