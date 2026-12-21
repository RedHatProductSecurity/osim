import { computed, ref, type Ref } from 'vue';

import { AegisAIService } from '@/services/AegisAIService';
import { useToastStore } from '@/stores/ToastStore';
import { useUserStore } from '@/stores/UserStore';
import type { AegisAIComponentFeatureNameType, DescriptionSuggestionDetails } from '@/types/aegisAI';

import { useAISuggestionsWatcher } from './useAISuggestionsWatcher';
import { serializeAegisContext, type AegisSuggestionContextRefs } from './useAegisSuggestionContext';
import { useFullFlawSuggestionField, type FullFlawSuggestions } from './useFullFlawSuggestions';

type UseAegisTextSuggestionOptions = {
  context: AegisSuggestionContextRefs;
  coordinator?: FullFlawSuggestions;
  feedbackFeature: 'suggest-description' | 'suggest-title';
  /** Field name shared by the AI-suggestions watcher and the bulk coordinator. */
  fieldName: 'cve_description' | 'title';
  /** Human label used in toast messages, e.g. "Title". */
  label: string;
  suggestedKey: 'suggested_description' | 'suggested_title';
  valueRef: Ref<null | string | undefined>;
};

/** Shared request/apply/revert/feedback lifecycle for a flaw text suggestion field. */
export function useAegisTextSuggestion(options: UseAegisTextSuggestionOptions) {
  const toastStore = useToastStore();
  const userStore = useUserStore();
  const service = new AegisAIService();
  const watcher = useAISuggestionsWatcher(options.fieldName, options.valueRef);
  const isFetching = ref(false);
  const previousValue = ref<null | string | undefined>(null);
  const details = ref<DescriptionSuggestionDetails | null>(null);
  const requestDuration = ref<null | number>(null);
  const feedbackSubmitted = ref<Set<string>>(new Set());
  const { isBulkBusy, isBulkFetching } = useFullFlawSuggestionField({
    field: options.fieldName,
    value: options.valueRef,
    isFetching,
    apply: applySuggestion,
  }, options.coordinator);
  const isSuggesting = computed(() => isFetching.value || isBulkFetching.value);

  const canShowFeedback = computed(() => {
    const hasApplied = watcher.hasAppliedSuggestion.value;
    const notSuggesting = !isSuggesting.value;
    const suggestedValue = details.value?.[options.suggestedKey] ?? '';
    const feedbackNotSubmitted = !feedbackSubmitted.value.has(suggestedValue);

    return hasApplied && notSuggesting && feedbackNotSubmitted;
  });

  const isCveIdValid = computed(() => {
    const cveId = (options.context as any)?.cveId?.value ?? (options.context as any)?.cveId;
    if (!cveId) return false;
    return /^CVE-\d{4}-\d{4,7}$/i.test(cveId);
  });

  const canSuggest = computed(() => isCveIdValid.value && !isSuggesting.value && !isBulkBusy.value);

  /** Requests and applies an AI-generated value for the field. */
  async function suggest() {
    if (!canSuggest.value) {
      toastStore.addToast({ title: 'AI Suggestion', body: 'Valid CVE ID required for suggestions.' });
      return;
    }
    isFetching.value = true;
    const requestStartTime = Date.now();
    try {
      // Store previous value if not already stored
      if (!watcher.hasAppliedSuggestion.value && previousValue.value == null) {
        previousValue.value = options.valueRef.value;
      }

      const feature: AegisAIComponentFeatureNameType = 'suggest-description';
      const data = await service.analyzeCVEWithContext({
        feature,
        ...serializeAegisContext(options.context),
      });

      applySuggestion(data, Date.now() - requestStartTime);
    } catch (e: any) {
      const msg = e?.message ?? e?.data?.detail ?? 'Request failed';
      toastStore.addToast({ title: 'AI Suggestion Error', body: msg });
    } finally {
      isFetching.value = false;
    }
  }

  /** Applies data returned by either a single-field or bulk request. */
  function applySuggestion(data: DescriptionSuggestionDetails, duration: number) {
    const value = data[options.suggestedKey] ?? '';
    if (!value) {
      const body = `No valid ${options.label.toLowerCase()} suggestion received.`;
      toastStore.addToast({ title: 'AI Suggestion', body });
      return;
    }
    if (!watcher.hasAppliedSuggestion.value && previousValue.value == null) {
      previousValue.value = options.valueRef.value;
    }
    // A false return means the owning form was replaced while the request was
    // in flight; the response belongs to a flaw that is no longer displayed.
    if (!watcher.applyAISuggestion(value)) return;
    requestDuration.value = duration;
    details.value = {
      suggested_title: data.suggested_title,
      suggested_description: data.suggested_description,
      confidence: data.confidence,
      data_quality: data.data_quality,
      explanation: data.explanation,
      tools_used: data.tools_used,
    };
    if (!isBulkBusy.value) {
      toastStore.addToast({
        title: 'AI Suggestion Applied',
        body: `${options.label} suggestion applied. Always review AI generated responses prior to use.`,
        css: 'info',
        timeoutMs: 8000,
      });
    }
  }

  /** Restores the field value from before the suggestion session. */
  function revert() {
    if (previousValue.value !== null) {
      options.valueRef.value = previousValue.value;
    }
    previousValue.value = null;
    watcher.revertAISuggestion();
    details.value = null;
  }

  /** Sends feedback for the current suggestion. */
  async function sendFeedback(kind: 'negative' | 'positive', comment?: string) {
    try {
      const cveId = (options.context as any)?.cveId?.value ?? (options.context as any)?.cveId;
      if (!cveId) {
        toastStore.addToast({
          title: 'Feedback Error',
          body: 'Cannot submit feedback without a valid CVE ID.',
        });
        return;
      }

      const suggestedValue = details.value?.[options.suggestedKey] ?? '';

      // Check if feedback already submitted for this suggestion
      if (feedbackSubmitted.value.has(suggestedValue)) {
        toastStore.addToast({
          title: 'Feedback Already Submitted',
          body: `You have already provided feedback for this ${options.label.toLowerCase()} suggestion.`,
          css: 'warning',
        });
        return;
      }

      await service.sendFeedback({
        feature: options.feedbackFeature,
        cve_id: cveId,
        email: userStore.userEmail,
        request_time: `${requestDuration.value ?? 0}ms`,
        actual: suggestedValue,
        accept: kind === 'positive',
        ...(comment && { rejection_comment: comment }),
      });

      // Mark feedback as submitted for this suggestion
      feedbackSubmitted.value.add(suggestedValue);

      toastStore.addToast({
        title: 'AI Suggestion Feedback',
        body: kind === 'positive' ? 'Thanks for the positive feedback.' : 'Thanks for the feedback.',
        css: 'info',
      });
    } catch (error: any) {
      const detail = error?.data?.detail ?? error?.response?.data?.detail;
      const msg = typeof detail === 'string'
        ? detail
        : (error?.message ?? 'Failed to submit feedback');
      toastStore.addToast({
        title: 'Feedback Error',
        body: msg,
      });
    }
  }

  return {
    canShowFeedback,
    canSuggest,
    details,
    hasAppliedSuggestion: watcher.hasAppliedSuggestion,
    isSuggesting,
    revert,
    sendFeedback,
    suggest,
  };
}
