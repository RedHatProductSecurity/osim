import { computed, type Ref } from 'vue';

import { useFlaw } from '@/composables/useFlaw';

import type { AegisChangeEntry } from '@/types/aegisAI';

import { useAegisMetadataTracking } from './useAegisMetadataTracking';

/** Builds the appended entry that supersedes a pending suggestion, carrying its suggestion payload. */
function decisionEntry(type: 'AI-Bot' | 'AI-Bot-Rejected', entry: AegisChangeEntry): AegisChangeEntry {
  return {
    type,
    timestamp: new Date().toISOString(),
    value: entry.value,
    explanation: entry.explanation,
    confidence: entry.confidence,
    data_quality: entry.data_quality,
    tools_used: entry.tools_used,
  };
}

/**
 * Accept and reject actions for an AI-Bot suggestion pending in aegis_meta.
 * Each decision appends a superseding entry so the metadata stays an
 * append-only event log: accepting appends an 'AI-Bot' entry carrying the
 * applied value, rejecting appends an 'AI-Bot-Rejected' entry carrying the
 * discarded suggestion. Both are mirrored on the flaw copy so the
 * updated-state check flips and the save payload records the decision.
 */
export function useAegisPendingSuggestion(
  fieldName: string,
  valueRef: Ref<null | string | string[] | undefined>,
) {
  const { flaw } = useFlaw();
  const { appendAegisChangeEntry, getPendingAIBotEntry } = useAegisMetadataTracking();

  const pendingEntry = computed(() => getPendingAIBotEntry(fieldName, valueRef.value));

  /** An empty list suggestion has no value to apply; an empty string deliberately remains applicable. */
  const hasApplicableValue = computed(() => {
    const value = pendingEntry.value?.value;
    return value != null && !(Array.isArray(value) && value.length === 0);
  });

  /** Applies the suggested value and records an 'AI-Bot' entry superseding the pending one. */
  function accept() {
    const entry = pendingEntry.value;
    if (!entry || !hasApplicableValue.value) return;

    valueRef.value = entry.value;
    appendAegisChangeEntry(fieldName, decisionEntry('AI-Bot', entry), flaw.value.aegis_meta);
  }

  /** Records an 'AI-Bot-Rejected' entry superseding the pending suggestion. */
  function reject() {
    const entry = pendingEntry.value;
    if (!entry) return;

    appendAegisChangeEntry(fieldName, decisionEntry('AI-Bot-Rejected', entry), flaw.value.aegis_meta);
  }

  return { accept, hasApplicableValue, pendingEntry, reject };
}
