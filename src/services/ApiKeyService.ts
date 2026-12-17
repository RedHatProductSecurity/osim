import { createCatchHandler } from '@/composables/service-helpers';

import { useSettingsStore } from '@/stores/SettingsStore';
import { useToastStore } from '@/stores/ToastStore';
import { osidbFetch } from '@/services/OsidbAuthService';

export interface IntegrationTokensResponse {
  jira: null | string;
}

export interface IntegrationTokensPatchRequest {
  jira?: string;
}

export function notifyApiKeyUnset() {
  const settingsStore = useSettingsStore();
  const { jiraApiKey } = settingsStore.apiKeys;

  if (!jiraApiKey) {
    const { addToast } = useToastStore();

    addToast({
      css: 'warning',
      title: 'Cannot Edit/Create Flaws',
      bodyHtml: true,
      body: 'You have not set the following keys in this tab: <ul><li>JIRA</li></ul>' +
      'Flaw creation requires your JIRA key to be set. ' +
      'Visit Settings to set any required keys.',
    });
  }
}

/**
 * Save API keys to the backend
 */
export async function saveApiKeysToBackend(apiKeys: IntegrationTokensPatchRequest) {
  return osidbFetch({
    method: 'PATCH',
    url: '/osidb/integrations',
    data: apiKeys,
  })
    .catch(createCatchHandler('Failed to save API keys'));
}

/**
 * Retrieve API keys from the backend
 */
export async function getApiKeysFromBackend(): Promise<IntegrationTokensResponse> {
  try {
    const response = await osidbFetch({
      method: 'get',
      url: '/osidb/integrations',
    });
    return response.data as IntegrationTokensResponse;
  } catch (error) {
    console.error('Failed to retrieve API keys:', error);
    throw error;
  }
}
