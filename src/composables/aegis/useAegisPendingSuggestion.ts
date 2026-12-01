import { computed, type Ref } from 'vue';

import { useFlaw } from '@/composables/useFlaw';

import type { AegisChangeEntry } from '@/types/aegisAI';

import { useAegisMetadataTracking } from './useAegisMetadataTracking';

/**
 * Accept and reject actions for an AI-Bot suggestion pending in aegis_meta.
 * The decision is recorded as the aegis_meta change itself: accepting appends
 * an 'AI-Bot' entry that supersedes the pending one (keeping the suggestion
 * auditable), rejecting removes the pending entry. Both are mirrored on the
 * flaw copy so the updated-state check flips and the save payload cannot
 * resurrect the pending entry when the tracking store holds no other AI changes.
 */
export function useAegisPendingSuggestion(
  fieldName: string,
  valueRef: Ref<null | string | string[] | undefined>,
) {
  const { flaw } = useFlaw();
  const { appendAegisChangeEntry, getPendingAIBotEntry, removePendingAIBotEntry } = useAegisMetadataTracking();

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
    const acceptedEntry: AegisChangeEntry = {
      type: 'AI-Bot',
      timestamp: new Date().toISOString(),
      value: entry.value,
      explanation: entry.explanation,
      confidence: entry.confidence,
      data_quality: entry.data_quality,
      tools_used: entry.tools_used,
    };
    appendAegisChangeEntry(fieldName, acceptedEntry, flaw.value.aegis_meta);
  }

  /** Removes the pending entry; the removal itself is the recorded decision. */
  function reject() {
    if (!pendingEntry.value) return;
    removePendingAIBotEntry(fieldName, flaw.value.aegis_meta);
  }

  return { accept, hasApplicableValue, pendingEntry, reject };
}
