import type { Ref } from 'vue';

import { useAegisTextSuggestion } from './useAegisTextSuggestion';
import type { AegisSuggestionContextRefs } from './useAegisSuggestionContext';
import type { FullFlawSuggestions } from './useFullFlawSuggestions';

export type UseAegisSuggestDescriptionOptions = {
  context: AegisSuggestionContextRefs;
  coordinator?: FullFlawSuggestions;
  descriptionRef: Ref<null | string | undefined>;
};

export type UseAegisSuggestDescriptionReturn = ReturnType<typeof useAegisSuggestDescription>;

/** Creates description suggestion actions for a flaw description ref. */
export function useAegisSuggestDescription(options: UseAegisSuggestDescriptionOptions) {
  const suggestion = useAegisTextSuggestion({
    context: options.context,
    coordinator: options.coordinator,
    feedbackFeature: 'suggest-description',
    fieldName: 'cve_description',
    label: 'Description',
    suggestedKey: 'suggested_description',
    valueRef: options.descriptionRef,
  });

  return {
    canShowDescriptionFeedback: suggestion.canShowFeedback,
    canSuggest: suggestion.canSuggest,
    details: suggestion.details,
    hasAppliedDescriptionSuggestion: suggestion.hasAppliedSuggestion,
    isSuggesting: suggestion.isSuggesting,
    revertDescription: suggestion.revert,
    sendDescriptionFeedback: suggestion.sendFeedback,
    suggestDescription: suggestion.suggest,
  };
}
