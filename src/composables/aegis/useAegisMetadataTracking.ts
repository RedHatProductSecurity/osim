import { ref } from 'vue';

import { jsonEquals } from '@/utils/helpers';

import type { ZodFlawHistoryItemType, AegisChangeType } from '../../types/zodFlaw';
import type { AegisChangeEntry, AegisMetadata, AegisSuggestionMetadata } from '../../types/aegisAI';

const aegisMetadata = ref<AegisMetadata>({});

function trackAIChange(fieldName: string, changeType: AegisChangeType, value?: string) {
  aegisMetadata.value[fieldName] ||= [];
  aegisMetadata.value[fieldName].push({
    type: changeType,
    timestamp: new Date().toISOString(),
    value,
  });
}

/**
 * Removes all AI tracking entries for a field.
 *
 * IMPORTANT: This should NOT be called when transitioning from "AI" to "Partial AI".
 * The "AI" entry must be preserved so that programmatic feedback can always find
 * the original AI suggestion value. Only call this when completely reverting/removing
 * AI tracking for a field (e.g., when user reverts the suggestion).
 */
function untrackAIChange(fieldName: string) {
  delete aegisMetadata.value[fieldName];
}

function getAegisMetadata(): AegisMetadata {
  return { ...aegisMetadata.value };
}

function setAegisMetadata(metadata: AegisMetadata | null | undefined) {
  // Analyst-authored notes belong to the local flaw, not the AI-change snapshot.
  aegisMetadata.value = Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([fieldName]) => fieldName !== 'steering_notes'),
  );
}

function hasAegisChanges(): boolean {
  return Object.keys(aegisMetadata.value).length > 0;
}

function getFieldAegisTypeFromHistory(
  fieldMetadata: AegisChangeEntry[]): AegisChangeType | null {
  if (!Array.isArray(fieldMetadata) || fieldMetadata.length === 0) return null;

  // Return the most recent aegis change type for this field
  // The presence of the field in aegis_meta for this history entry indicates it was AI-assisted
  const lastEntry = fieldMetadata[fieldMetadata.length - 1];
  return lastEntry?.type ?? null;
}

function getFieldAegisType(historyEntry: ZodFlawHistoryItemType, fieldName: string): null | string {
  if (!historyEntry.pgh_diff || fieldName === 'aegis_meta') return null;

  const aegisHistoryChanges = historyEntry.pgh_diff.aegis_meta;
  if (aegisHistoryChanges && Array.isArray(aegisHistoryChanges) && aegisHistoryChanges.length >= 2) {
    const newAegisMetaValue = aegisHistoryChanges[1];
    if (newAegisMetaValue && typeof newAegisMetaValue === 'object') {
      const fieldMetadata = newAegisMetaValue[fieldName];
      return getFieldAegisTypeFromHistory(fieldMetadata);
    }
  }

  return null;
}

function isFieldAegisChange(historyEntry: ZodFlawHistoryItemType, fieldName: string): boolean {
  return !!getFieldAegisType(historyEntry, fieldName);
}

function matchesCurrentValue(
  entryValue: null | string | string[] | undefined,
  currentValue: null | string | string[] | undefined,
): boolean {
  // Array values compare by content including order: order is part of the
  // stored value, matching how the server diffs list fields.
  if (Array.isArray(currentValue) && Array.isArray(entryValue)) {
    return jsonEquals(currentValue, entryValue);
  }

  // For string fields, compare strings directly
  return entryValue === currentValue;
}

function isFieldValueAIBot(fieldName: string, currentValue: null | string | string[] | undefined): boolean {
  const metadata = aegisMetadata.value[fieldName];
  if (!metadata?.length) return false;

  // Check if the most recent entry that matches the current value is AI-Bot type
  const matchingEntries = metadata.filter((entry) => {
    // Skipped attempts never change the provenance of the applied value.
    if (entry.type === 'AI-Bot-Skipped') return false;

    return matchesCurrentValue(entry.value, currentValue);
  });

  if (matchingEntries.length === 0) return false;

  // Get the most recent matching entry and check if it's AI-Bot type
  const mostRecentEntry = matchingEntries.pop();
  return mostRecentEntry?.type === 'AI-Bot';
}

function getAIBotEntry(fieldName: string): AegisChangeEntry | undefined {
  return aegisMetadata.value[fieldName]?.findLast(entry => entry.type === 'AI-Bot');
}

/**
 * Returns the field's trailing AI-Bot-Pending suggestion when it is still
 * unprocessed, i.e. no later entry has superseded it and its value differs
 * from the current field value (a matching value needs no decision).
 */
function getPendingAIBotEntry(
  fieldName: string,
  currentValue: null | string | string[] | undefined,
): AegisChangeEntry | null {
  const entries = aegisMetadata.value[fieldName];
  if (!Array.isArray(entries) || !entries.length) return null;

  const entry = entries[entries.length - 1];
  if (entry?.type !== 'AI-Bot-Pending') return null;

  if (matchesCurrentValue(entry.value, currentValue)) return null;

  return entry;
}

function appendEntryTo(metadata: AegisMetadata, fieldName: string, entry: AegisChangeEntry) {
  metadata[fieldName] ||= [];
  metadata[fieldName].push(entry);
}

function removeTrailingPendingEntryFrom(metadata: AegisMetadata, fieldName: string) {
  const entries = metadata[fieldName];
  if (!Array.isArray(entries) || !entries.length) return;
  if (entries[entries.length - 1]?.type !== 'AI-Bot-Pending') return;

  entries.pop();
  if (!entries.length) delete metadata[fieldName];
}

/**
 * Appends a complete AegisChangeEntry, preserving fields that trackAIChange
 * would drop (explanation, confidence, data_quality, tools_used). When
 * mirrorOn holds a second metadata object (e.g. the flaw copy), the same
 * entry is appended there too, unless both objects share the field's entry
 * array — then the store mutation already updated the mirror.
 */
function appendAegisChangeEntry(
  fieldName: string,
  entry: AegisChangeEntry,
  mirrorOn?: AegisMetadata | null,
) {
  appendEntryTo(aegisMetadata.value, fieldName, entry);
  if (mirrorOn && mirrorOn[fieldName] !== aegisMetadata.value[fieldName]) {
    appendEntryTo(mirrorOn, fieldName, entry);
  }
}

/**
 * Removes the field's trailing AI-Bot-Pending entry once a decision has been
 * recorded. Deletes the field key entirely if the array becomes empty. When
 * mirrorOn holds a second metadata object (e.g. the flaw copy), the same
 * trailing entry is removed there too, unless both objects share the field's
 * entry array — then the store mutation already updated the mirror.
 */
function removePendingAIBotEntry(fieldName: string, mirrorOn?: AegisMetadata | null) {
  removeTrailingPendingEntryFrom(aegisMetadata.value, fieldName);
  if (mirrorOn && mirrorOn[fieldName] !== aegisMetadata.value[fieldName]) {
    removeTrailingPendingEntryFrom(mirrorOn, fieldName);
  }
}

function formatAegisSuggestionValue(value: unknown): string {
  const values = Array.isArray(value) ? value : [value];
  return values
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim())
    .filter(Boolean)
    .join(', ');
}

function getAIBotSkipTooltip(fieldName: string): string {
  const entries = aegisMetadata.value[fieldName];
  if (!Array.isArray(entries)) return '';
  // A later suggestion or user change supersedes an earlier skip.
  const entry = entries[entries.length - 1];
  if (entry?.type !== 'AI-Bot-Skipped') return '';

  const reason = entry.skip_description?.trim() || entry.skip_reason?.trim();
  const title = 'Aegis-AI-Bot suggestion unavailable';
  let tooltip = reason ? `${title}\n\nReason: ${reason}` : title;
  const suggestion = formatAegisSuggestionValue(entry.value);
  if (suggestion) tooltip += `\n\nDiscarded suggestion: ${suggestion}`;
  return appendAegisSuggestionMetadata(tooltip, entry);
}

function formatUnitInterval(value: null | number | string | undefined): null | string {
  if (typeof value === 'string') value = value.trim();
  if (value == null || value === '') return null;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 1) return null;
  return numeric.toFixed(2);
}

/** Renders optional suggestion metadata. Missing or out-of-range values are omitted. */
export function formatAegisSuggestionMetadata(
  metadata: AegisSuggestionMetadata | null | undefined,
  separator = '\n',
): string {
  if (!metadata) return '';
  const lines: string[] = [];
  const dataQuality = formatUnitInterval(metadata.data_quality);
  const confidence = formatUnitInterval(metadata.confidence);
  if (dataQuality != null) lines.push(`Data quality: ${dataQuality}`);
  if (confidence != null) lines.push(`Confidence: ${confidence}`);
  const tools = Array.isArray(metadata.tools_used)
    ? metadata.tools_used.flatMap((tool) => {
      if (typeof tool !== 'string') return [];
      const name = tool.trim();
      return name ? [name] : [];
    })
    : [];
  if (tools.length) lines.push(`Tools used: ${tools.join(', ')}`);
  return lines.join(separator);
}

export function withAegisExplanation(
  base: string,
  explanation?: null | string,
  separator = '\n\n',
): string {
  if (!explanation) return base;
  return `${base}${separator}Explanation: ${explanation}`;
}

export function appendAegisSuggestionMetadata(
  tooltip: string,
  metadata?: AegisSuggestionMetadata | null,
  separator = '\n',
): string {
  const extra = formatAegisSuggestionMetadata(metadata, separator);
  if (!extra) return tooltip;
  if (!tooltip) return extra;
  return `${tooltip}${separator}${separator}${extra}`;
}

function getAIBotTooltip(fieldName: string): string {
  const baseText = 'Generated by Aegis-AI-Bot';
  const entry = getAIBotEntry(fieldName);
  const explanation = entry?.explanation;
  const tooltip = withAegisExplanation(baseText, explanation, '<br><br>');
  return appendAegisSuggestionMetadata(tooltip, entry);
}

function hasAIBotProcessing(aegisMetadata: AegisMetadata): boolean {
  if (!aegisMetadata) {
    return false;
  }

  for (const metadata of Object.values(aegisMetadata)) {
    if (Array.isArray(metadata) && metadata.length > 0) {
      const lastEntry = metadata[metadata.length - 1];
      if (lastEntry.type === 'AI-Bot') {
        return true;
      }
    }
  }

  return false;
}

export function useAegisMetadataTracking() {
  return {
    trackAIChange,
    untrackAIChange,
    getAegisMetadata,
    setAegisMetadata,
    hasAegisChanges,
    getFieldAegisType,
    isFieldAegisChange,
    isFieldValueAIBot,
    getAIBotEntry,
    getPendingAIBotEntry,
    appendAegisChangeEntry,
    removePendingAIBotEntry,
    getAIBotSkipTooltip,
    getAIBotTooltip,
    hasAIBotProcessing,
  };
}
