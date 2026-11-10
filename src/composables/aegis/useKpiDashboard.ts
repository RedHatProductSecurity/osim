import { computed, onUnmounted, ref, watch } from 'vue';

import { DateTime } from 'luxon';

import type {
  AegisBotKpiMetrics, AegisKpiMetrics, AegisKpiQuery,
} from '@/types/aegisAI';
import { AegisAIService } from '@/services/AegisAIService';
import {
  botObservations, canonicalKpiFeature, compareKpiVersions,
  feedbackObservations, KpiFeatureLabels,
} from '@/utils/kpi';

function httpStatusOf(reason: unknown): number | undefined {
  const error = reason && typeof reason === 'object' ? reason : {};
  const response = 'response' in error && error.response && typeof error.response === 'object'
    ? error.response
    : {};
  return 'status' in response && typeof response.status === 'number' ? response.status : undefined;
}

function kpiErrorMessage(source: string, reason: unknown, what = 'metrics'): string {
  const error = reason && typeof reason === 'object' ? reason : {};
  const status = httpStatusOf(reason);
  const message = 'message' in error && typeof error.message === 'string'
    ? error.message
    : 'errorMsg' in error && typeof error.errorMsg === 'string' ? error.errorMsg : '';
  let guidance = 'Select Refresh to try again.';
  if (status === 401 || message === 'Unable to refresh access token') {
    guidance = 'Authentication failed or your session expired. Sign in again, then refresh the metrics.';
  } else if (status === 403) {
    guidance = 'You do not have permission to load these metrics. Contact support if access is expected.';
  } else if ('isNetworkError' in error && error.isNetworkError) {
    guidance = 'Check your network connection, then select Refresh to try again.';
  } else if (status === 429) {
    guidance = 'Too many requests. Wait a moment, then select Refresh to try again.';
  } else if (message.includes('does not support detailed bot KPI reports')) {
    guidance = 'The Aegis server must be upgraded to support detailed bot KPI reports.';
  }
  const statusDetail = status && !message.includes(`HTTP ${status}`) ? `HTTP ${status}` : '';
  const detail = [statusDetail, message].filter(Boolean).join(': ');
  return `${source} ${what} could not be loaded.${detail ? ` ${detail}` : ''} ${guidance}`;
}

export function useKpiDashboard() {
  const feature = ref('all');
  const component = ref('');
  const versions = ref<string[]>([]);
  const fromDate = ref('');
  const toDate = ref('');
  const feedback = ref<AegisKpiMetrics>({});
  const bot = ref<AegisBotKpiMetrics | null>(null);
  // Cache refresh progress observed in the responses' progress blocks:
  // each request refreshes more stale flaws, so refreshed_flaws grows
  // request by request until it reaches selected_flaws.
  const botProgress = ref<{
    etaMs: null | number; refreshed: null | number; requests: number; selected: null | number;
  }>({ etaMs: null, refreshed: 0, requests: 0, selected: null });
  const botLoading = ref(false);
  const feedbackLoading = ref(false);
  const botComplete = ref(false);
  const loading = computed(() => botLoading.value || feedbackLoading.value);
  const botIncomplete = computed(() => !!bot.value && !botComplete.value);
  const errors = ref<string[]>([]);
  const loadedSources = ref<string[]>([]);
  const availableVersions = ref<string[]>([]);
  const availableComponents = ref<string[]>(['kernel']);
  const availableFeatures = ref(Object.keys(KpiFeatureLabels));
  const service = new AegisAIService();
  let requestId = 0;
  let controller: AbortController | undefined;
  // Responses received in the current bot run: every response publishes a
  // fresh best-effort snapshot and the resolved run re-publishes the final
  // snapshot object, so object identity separates new responses from
  // re-publishes.
  let botRequests = 0;
  let lastBotSnapshot: AegisBotKpiMetrics | undefined;
  // Cadence anchor for the remaining-time estimate: the first response
  // baselines the observed refresh rate from its own counts.
  let requestFirstAt = 0;
  let requestFirstRefreshed = 0;
  onUnmounted(() => {
    requestId++;
    controller?.abort();
  });

  const invalidRange = computed(() => !!(fromDate.value && toDate.value && fromDate.value > toDate.value));
  const query = computed<AegisKpiQuery>(() => ({
    detail: true,
    component: component.value.trim() || undefined,
    aegis_version: versions.value.length ? versions.value : undefined,
    recorded_after: fromDate.value
      ? DateTime.fromISO(fromDate.value, { zone: 'utc' }).startOf('day').toISO()!
      : undefined,
    recorded_before: toDate.value ? DateTime.fromISO(toDate.value, { zone: 'utc' }).endOf('day').toISO()! : undefined,
  }));

  function collectOptions() {
    const feedbackMetrics = Object.values(feedback.value);
    availableVersions.value = [...new Set([
      ...availableVersions.value,
      ...feedbackMetrics.flatMap(value => value.available_versions ?? value.entries.map(entry => entry.aegis_version)),
      ...(bot.value?.entries.map(entry => entry.aegis_version) ?? []),
    ])].sort(compareKpiVersions);
    availableComponents.value = [...new Set([
      ...availableComponents.value,
      ...(bot.value?.available_components ?? []),
      ...feedbackMetrics.flatMap(value => value.entries.flatMap(entry => entry.components?.suggested_components ?? [])),
    ])].sort();
    availableFeatures.value = [...new Set([
      ...availableFeatures.value,
      ...Object.keys(feedback.value).map(canonicalKpiFeature),
      ...Object.keys(bot.value?.features ?? {}).map(canonicalKpiFeature),
    ])];
  }

  function resetResults() {
    feedback.value = {};
    bot.value = null;
    botProgress.value = { etaMs: null, refreshed: 0, requests: 0, selected: null };
    botRequests = 0;
    lastBotSnapshot = undefined;
    botComplete.value = false;
    requestFirstAt = 0;
    requestFirstRefreshed = 0;
    errors.value = [];
    loadedSources.value = [];
    botLoading.value = !invalidRange.value;
    feedbackLoading.value = !invalidRange.value;
  }

  function publishBot(metrics: AegisBotKpiMetrics, id: number) {
    if (id !== requestId) return;
    const now = Date.now();
    if (metrics !== lastBotSnapshot) {
      lastBotSnapshot = metrics;
      botRequests++;
      if (!requestFirstAt) {
        requestFirstAt = now;
        requestFirstRefreshed = metrics.progress?.refreshed_flaws ?? 0;
      }
    }
    bot.value = metrics;
    const refreshed = metrics.progress?.refreshed_flaws ?? null;
    const selected = metrics.progress?.selected_flaws ?? null;
    const refreshedDelta = refreshed === null ? 0 : refreshed - requestFirstRefreshed;
    const etaMs = refreshed !== null && selected !== null && selected > refreshed
      && refreshedDelta > 0 && now > requestFirstAt
      ? Math.round(((selected - refreshed) / refreshedDelta) * (now - requestFirstAt))
      : null;
    botProgress.value = { etaMs, refreshed, requests: botRequests, selected };
    if (!loadedSources.value.includes('osidb-bot')) loadedSources.value.push('osidb-bot');
    collectOptions();
  }

  async function loadSource(source: string, id: number, load: () => Promise<void>) {
    try {
      await load();
    } catch (reason) {
      if (id === requestId) errors.value.push(kpiErrorMessage(source, reason));
    } finally {
      if (id === requestId) {
        if (source === 'Feedback') feedbackLoading.value = false;
        else botLoading.value = false;
      }
    }
  }

  async function refresh() {
    const id = ++requestId;
    controller?.abort();
    resetResults();
    if (invalidRange.value) return;
    controller = new AbortController();
    const signal = controller.signal;
    // An open-ended window is closed at the request moment so flaws updated
    // later cannot join the selection and shift the numbers between the
    // run's repeated requests.
    const currentQuery: AegisKpiQuery = {
      ...query.value,
      recorded_before: query.value.recorded_before ?? DateTime.utc().toISO()!,
    };
    await Promise.all([
      loadSource('Feedback', id, async () => {
        const metrics = await service.getKpiMetrics('all', currentQuery, signal);
        if (id !== requestId) return;
        feedback.value = metrics;
        loadedSources.value.push('Feedback');
        collectOptions();
      }),
      loadSource('osidb-bot', id, async () => {
        // Each request refreshes more stale flaws server-side, so repeating
        // the request brings the cache and the metrics up to date.
        const metrics = await service.getBotKpiMetrics(currentQuery, {
          signal, onSnapshot: value => publishBot(value, id),
        });
        if (id !== requestId) return;
        publishBot(metrics, id);
        botComplete.value = true;
      }),
    ]);
  }

  watch(query, refresh, { immediate: true });
  const observations = computed(() => [
    ...feedbackObservations(feedback.value),
    ...botObservations(bot.value?.entries ?? []),
  ].filter(entry => feature.value === 'all' || entry.feature === feature.value));

  function toggleVersion(version: string) {
    versions.value = versions.value.includes(version)
      ? versions.value.filter(value => value !== version)
      : [...versions.value, version];
  }

  function clearFilters() {
    feature.value = 'all';
    component.value = '';
    versions.value = [];
    fromDate.value = '';
    toDate.value = '';
  }

  return {
    feature,
    component,
    versions,
    fromDate,
    toDate,
    feedback,
    bot,
    botProgress,
    botLoading,
    feedbackLoading,
    botIncomplete,
    loading,
    errors,
    loadedSources,
    invalidRange,
    availableVersions,
    availableComponents,
    availableFeatures,
    observations,
    refresh,
    toggleVersion,
    clearFilters,
  };
}
