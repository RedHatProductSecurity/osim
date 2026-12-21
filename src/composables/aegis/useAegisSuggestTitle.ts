import type { Ref } from 'vue';

import { useAegisTextSuggestion } from './useAegisTextSuggestion';
import type { AegisSuggestionContextRefs } from './useAegisSuggestionContext';
import type { FullFlawSuggestions } from './useFullFlawSuggestions';

export type UseAegisSuggestTitleOptions = {
  context: AegisSuggestionContextRefs;
  coordinator?: FullFlawSuggestions;
  titleRef: Ref<null | string | undefined>;
};

export type UseAegisSuggestTitleReturn = ReturnType<typeof useAegisSuggestTitle>;

/** Creates title suggestion actions for a flaw title ref. */
export function useAegisSuggestTitle(options: UseAegisSuggestTitleOptions) {
  const suggestion = useAegisTextSuggestion({
    context: options.context,
    coordinator: options.coordinator,
    feedbackFeature: 'suggest-title',
    fieldName: 'title',
    label: 'Title',
    suggestedKey: 'suggested_title',
    valueRef: options.titleRef,
  });

  return {
    canShowTitleFeedback: suggestion.canShowFeedback,
    canSuggest: suggestion.canSuggest,
    details: suggestion.details,
    hasAppliedTitleSuggestion: suggestion.hasAppliedSuggestion,
    isSuggesting: suggestion.isSuggesting,
    revertTitle: suggestion.revert,
    sendTitleFeedback: suggestion.sendFeedback,
    suggestTitle: suggestion.suggest,
  };
}
