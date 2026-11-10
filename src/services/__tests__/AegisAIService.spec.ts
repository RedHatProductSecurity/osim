import { flushPromises } from '@vue/test-utils';
import { http, HttpResponse } from 'msw';
import { createPinia, setActivePinia } from 'pinia';

import { botEntry, botFeatures, botSnapshot, deferred } from '@/__tests__/botKpiFixtures';
import { osimRuntime } from '@/stores/osimRuntime';
import { useAuthStore } from '@/stores/AuthStore';
import { server } from '@/__tests__/setup';
import { encodeJWT } from '@/__tests__/helpers';
import type {
  AegisAIComponentFeatureNameType,
  AegisAICVEAnalysisParamsType,
  AegisAIComponentAnalysisParamsType,
  AegisBotKpiMetrics,
  AegisKpiMetrics,
} from '@/types/aegisAI';

import { AegisAIService } from '../AegisAIService';

// Mock the stores
const mockAddToast = vi.fn();
vi.mock('@/stores/ToastStore', () => ({
  useToastStore: vi.fn(() => ({
    addToast: mockAddToast,
  })),
}));

describe('aegisAIService', () => {
  let service: AegisAIService;
  const mockBaseUrl = 'http://localhost:8080';

  beforeEach(() => {
    setActivePinia(createPinia());
    service = new AegisAIService();

    // Ensure aegisai backend URL is set consistently for all tests
    // @ts-expect-error osimRuntime is a readOnly global ref in runtime, but mocked during testing
    osimRuntime.value.backends.aegisai = mockBaseUrl;
  });

  afterEach(() => {
    vi.clearAllMocks();
    mockAddToast.mockClear();
  });

  describe('analyzeComponent', () => {
    it('should make correct API call with parameters', async () => {
      const mockResponse = { component: 'test-component', analysis: 'AI analysis' };
      const params: AegisAIComponentAnalysisParamsType = {
        feature: 'component-intelligence',
        component: 'test-component',
        detail: true,
      };

      server.use(
        http.get(`${mockBaseUrl}/analysis/component`, ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get('feature')).toBe('component-intelligence');
          expect(url.searchParams.get('component_name')).toBe('test-component');
          expect(url.searchParams.get('detail')).toBe('true');
          return HttpResponse.json(mockResponse);
        }),
      );

      const result = await service.analyzeComponent(params);
      expect(result).toEqual(mockResponse);
    });

    it('should handle errors', async () => {
      const params: AegisAIComponentAnalysisParamsType = {
        feature: 'component-intelligence',
        component: 'invalid-component',
      };

      server.use(
        http.get(`${mockBaseUrl}/analysis/component`, () =>
          HttpResponse.json({ error: 'Component not found' }, { status: 404 }),
        ),
      );

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(service.analyzeComponent(params)).rejects.toBeDefined();
      consoleSpy.mockRestore();
    });
  });

  describe('analyzeCVE', () => {
    it('should make correct API call with parameters', async () => {
      const mockResponse = { cve_id: 'CVE-2024-1234', analysis: 'CVE analysis' };
      const params: AegisAICVEAnalysisParamsType = {
        feature: 'suggest-impact',
        cve_id: 'CVE-2024-1234',
      };

      server.use(
        http.get(`${mockBaseUrl}/analysis/cve`, ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get('feature')).toBe('suggest-impact');
          expect(url.searchParams.get('cve_id')).toBe('CVE-2024-1234');
          return HttpResponse.json(mockResponse);
        }),
      );

      const result = await service.analyzeCVE(params);
      expect(result).toEqual(mockResponse);
    });

    it('should handle errors', async () => {
      const params: AegisAICVEAnalysisParamsType = {
        feature: 'suggest-impact',
        cve_id: 'CVE-2024-9999',
      };

      server.use(
        http.get(`${mockBaseUrl}/analysis/cve`, () =>
          HttpResponse.json({ error: 'CVE not found' }, { status: 404 }),
        ),
      );

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(service.analyzeCVE(params)).rejects.toBeDefined();
      consoleSpy.mockRestore();
    });
  });

  describe('analyzeCVEWithContext', () => {
    it('should make correct API call with context data', async () => {
      const mockResponse = { cve_id: 'CVE-2021-47553', analysis: 'Enhanced CVE analysis' };
      const feature: AegisAIComponentFeatureNameType = 'suggest-cwe';
      const params = {
        feature,
        cve_id: 'CVE-2021-47553',
        components: ['kernel', 'sched/scs'],
        title: 'Reset task stack state in bringup_cpu()',
        trackers: [],
        comment_zero: 'In the Linux kernel, the following vulnerability has been resolved...',
        detail: true,
      };

      server.use(
        http.post(`${mockBaseUrl}/analysis/cve/suggest-cwe`, async ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get('detail')).toBe('true');

          const body = await request.json();
          expect(body).toEqual({
            cve_id: 'CVE-2021-47553',
            components: ['kernel', 'sched/scs'],
            title: 'Reset task stack state in bringup_cpu()',
            trackers: [],
            comment_zero: 'In the Linux kernel, the following vulnerability has been resolved...',
          });

          return HttpResponse.json(mockResponse);
        }),
      );

      const result = await service.analyzeCVEWithContext(params);
      expect(result).toEqual(mockResponse);
    });

    it('should handle errors', async () => {
      const feature: AegisAIComponentFeatureNameType = 'suggest-cwe';
      const params = {
        feature,
        cve_id: 'CVE-2024-invalid',
      };

      server.use(
        http.post(`${mockBaseUrl}/analysis/cve/suggest-cwe`, () =>
          HttpResponse.json({ error: 'Invalid CVE format' }, { status: 400 }),
        ),
      );

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(service.analyzeCVEWithContext(params)).rejects.toBeDefined();
      consoleSpy.mockRestore();
    });
  });

  describe('analyzeCVEMultipleFeatures', () => {
    it('posts the current context and features and preserves partial failures', async () => {
      const params = {
        cve_id: 'CVE-2024-1234',
        features: ['suggest-impact', 'suggest-cwe'] as AegisAIComponentFeatureNameType[],
        title: 'Unsaved title',
        comment_zero: 'Current description',
        components: ['kernel'],
      };
      const response = {
        results: { 'suggest-impact': { impact: 'IMPORTANT' }, 'suggest-cwe': null },
        errors: { 'suggest-cwe': { error: 'RuntimeError', detail: 'Feature failed' } },
      };
      server.use(http.post(`${mockBaseUrl}/analysis/cve`, async ({ request }) => {
        expect(new URL(request.url).search).toBe('');
        expect(await request.json()).toEqual(params);
        return HttpResponse.json(response);
      }));

      expect(await service.analyzeCVEMultipleFeatures(params)).toEqual(response);
      expect(service.isFetching.value).toBe(false);
    });

    it('propagates request failures and clears loading state', async () => {
      server.use(http.post(`${mockBaseUrl}/analysis/cve`, () =>
        HttpResponse.json({ detail: 'Rate limit exceeded' }, { status: 429 }),
      ));

      await expect(service.analyzeCVEMultipleFeatures({ cve_id: 'CVE-2024-1234' }))
        .rejects.toMatchObject({ response: { status: 429 } });
      expect(service.isFetching.value).toBe(false);
    });
  });

  describe('generateResponse', () => {
    it('should make correct API call with prompt', async () => {
      const mockResponse = { response: 'Generated AI response' };
      const prompt = 'Analyze this vulnerability';

      server.use(
        http.post(`${mockBaseUrl}/generate_response`, async ({ request }) => {
          const body = await request.json();
          expect(body).toEqual({ prompt });
          return HttpResponse.json(mockResponse);
        }),
      );

      const result = await service.generateResponse(prompt);
      expect(result).toEqual(mockResponse);
    });

    it('should handle errors', async () => {
      server.use(
        http.post(`${mockBaseUrl}/generate_response`, () =>
          HttpResponse.json({ error: 'Rate limit exceeded' }, { status: 429 }),
        ),
      );

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(service.generateResponse('test')).rejects.toBeDefined();
      consoleSpy.mockRestore();
    });
  });

  describe('getConsole', () => {
    it('should retrieve console HTML', async () => {
      const mockHtml = '<html><body>AEGIS-AI Console</body></html>';

      server.use(
        http.get(`${mockBaseUrl}/console`, () =>
          new HttpResponse(mockHtml, {
            headers: { 'Content-Type': 'text/html' },
          }),
        ),
      );

      const result = await service.getConsole();
      expect(result).toBe(mockHtml);
    });

    it('should handle errors', async () => {
      server.use(
        http.get(`${mockBaseUrl}/console`, () =>
          HttpResponse.json({ error: 'Service unavailable' }, { status: 503 }),
        ),
      );

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(service.getConsole()).rejects.toBeDefined();
      consoleSpy.mockRestore();
    });
  });

  describe('network errors', () => {
    it('should reject with descriptive error on network connection failure', async () => {
      server.use(
        http.get(`${mockBaseUrl}/analysis/cve`, () => {
          return HttpResponse.error();
        }),
      );

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const params: AegisAICVEAnalysisParamsType = {
        feature: 'suggest-impact',
        cve_id: 'CVE-2024-1234',
      };

      await expect(service.analyzeCVE(params)).rejects.toMatchObject({
        message: 'Unable to connect to AEGIS-AI server. Please check your network connection or try again later.',
        isNetworkError: true,
      });

      // Toast is now handled by composables, not service
      expect(mockAddToast).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  describe('getKpiMetrics', () => {
    let accessToken: string;

    beforeEach(() => {
      accessToken = encodeJWT({ exp: Math.floor(Date.now() / 1000) + 3600, user_id: 1337 });
      useAuthStore().accessToken = accessToken;
    });

    const mockKpiMetrics: Omit<AegisKpiMetrics, 'all'> = {
      'suggest-cwe': {
        acceptance_percentage: 75.5,
        entries: [
          {
            datetime: '2025-01-15 10:00:00.000',
            accepted: true,
            aegis_version: '1.0.0',
          },
          {
            datetime: '2025-01-16 11:00:00.000',
            accepted: false,
            aegis_version: '1.0.0',
          },
        ],
      },
      'suggest-description': {
        acceptance_percentage: 80.0,
        entries: [
          {
            datetime: '2025-01-15 10:00:00.000',
            accepted: true,
            aegis_version: '1.0.0',
          },
        ],
      },
      'suggest-impact': {
        acceptance_percentage: 70.0,
        entries: [
          {
            datetime: '2025-01-15 10:00:00.000',
            accepted: true,
            aegis_version: '1.0.0',
          },
        ],
      },
      'suggest-mitigation': {
        acceptance_percentage: 73.0,
        entries: [
          {
            datetime: '2025-01-15 10:00:00.000',
            accepted: true,
            aegis_version: '1.0.0',
          },
        ],
      },
      'suggest-statement': {
        acceptance_percentage: 85.0,
        entries: [
          {
            datetime: '2025-01-15 10:00:00.000',
            accepted: true,
            aegis_version: '1.0.0',
          },
        ],
      },
      'suggest-title': {
        acceptance_percentage: 78.0,
        entries: [],
      },
      'suggest-cvss': {
        acceptance_percentage: 82.0,
        entries: [],
      },
    };

    it('should make correct API call with "all" feature parameter', async () => {
      server.use(
        http.get(`${mockBaseUrl}/analysis/kpi/cve`, ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get('feature')).toBe('all');
          expect(request.headers.get('Authorization')).toBe(`Bearer ${accessToken}`);
          return HttpResponse.json(mockKpiMetrics);
        }),
      );

      const result = await service.getKpiMetrics('all');
      expect(result).toEqual(mockKpiMetrics);
    });

    it('should make correct API call with specific feature parameter', async () => {
      const singleFeatureMetrics = {
        'suggest-cwe': mockKpiMetrics['suggest-cwe'],
      };

      server.use(
        http.get(`${mockBaseUrl}/analysis/kpi/cve`, ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get('feature')).toBe('suggest-cwe');
          return HttpResponse.json(singleFeatureMetrics);
        }),
      );

      const result = await service.getKpiMetrics('suggest-cwe');
      expect(result).toEqual(singleFeatureMetrics);
    });

    it('should default to "all" when no feature parameter is provided', async () => {
      server.use(
        http.get(`${mockBaseUrl}/analysis/kpi/cve`, ({ request }) => {
          const url = new URL(request.url);
          expect(url.searchParams.get('feature')).toBe('all');
          return HttpResponse.json(mockKpiMetrics);
        }),
      );

      const result = await service.getKpiMetrics();
      expect(result).toEqual(mockKpiMetrics);
    });

    it('encodes component, timestamp and repeated version filters on both KPI endpoints', async () => {
      const query = {
        detail: true,
        component: 'kernel',
        aegis_version: ['0.9.2+build1', ''],
        recorded_after: '2026-09-01T00:00:00Z',
        recorded_before: '2026-09-30T23:59:59.999Z',
      };
      for (const path of ['cve', 'osidb-bot']) {
        server.use(http.get(`${mockBaseUrl}/analysis/kpi/${path}`, ({ request }) => {
          const params = new URL(request.url).searchParams;
          expect(params.get('detail')).toBe('true');
          expect(params.get('component')).toBe('kernel');
          expect(params.getAll('aegis_version')).toEqual(['0.9.2+build1', '']);
          expect(params.get('recorded_after')).toBe(query.recorded_after);
          expect(params.get('recorded_before')).toBe(query.recorded_before);
          expect(params.has('changed_after')).toBe(false);
          return HttpResponse.json(path === 'cve'
            ? mockKpiMetrics
            : { entries: [], features: {}, total_flaws_processed: 0 });
        }));
      }
      await service.getKpiMetrics('all', query);
      await service.getBotKpiMetrics(query);
    });

    it('should handle errors', async () => {
      server.use(
        http.get(`${mockBaseUrl}/analysis/kpi/cve`, () =>
          HttpResponse.json({ error: 'Internal server error' }, { status: 500 }),
        ),
      );

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(service.getKpiMetrics('all')).rejects.toBeDefined();
      consoleSpy.mockRestore();
    });

    it('should update isFetching state during request', async () => {
      let resolveRequest: (value: any) => void;
      const requestPromise = new Promise((resolve) => {
        resolveRequest = resolve;
      });

      server.use(
        http.get(`${mockBaseUrl}/analysis/kpi/cve`, async () => {
          await requestPromise;
          return HttpResponse.json(mockKpiMetrics);
        }),
      );

      const fetchPromise = service.getKpiMetrics('all');
      expect(service.isFetching.value).toBe(true);

      resolveRequest!(null);
      await fetchPromise;

      expect(service.isFetching.value).toBe(false);
    });
  });

  describe('getBotKpiMetrics', () => {
    let accessToken: string;
    const botUrl = `${mockBaseUrl}/analysis/kpi/osidb-bot`;
    const completeSnapshot = botSnapshot([], { complete: true, refreshed_flaws: 0, selected_flaws: 0 });

    beforeEach(() => {
      accessToken = encodeJWT({ exp: Math.floor(Date.now() / 1000) + 3600, user_id: 1337 });
      useAuthStore().accessToken = accessToken;
    });

    // Serves the given snapshots in order and rejects any request beyond the
    // scripted list, recording every request URL for parameter assertions.
    function serveBotSnapshots(snapshots: AegisBotKpiMetrics[]) {
      const requests: URL[] = [];
      server.use(http.get(botUrl, ({ request }) => {
        const url = new URL(request.url);
        requests.push(url);
        const snapshot = snapshots[requests.length - 1];
        if (!snapshot) return HttpResponse.json({ detail: 'unexpected request' }, { status: 400 });
        return HttpResponse.json(snapshot);
      }));
      return requests;
    }

    // Serves a supersession scenario: the first fetch (component "kernel") has
    // its opening response held until released and must never issue a second
    // request, while a replacement fetch (component "openssl") completes over
    // two responses. Returns the recorded request URLs and the release control.
    function serveSupersededBotRefresh() {
      const requests: URL[] = [];
      let releaseSupersededResponse!: () => void;
      const supersededGate = new Promise<void>((resolve) => { releaseSupersededResponse = resolve; });
      const count = (component: string) =>
        requests.filter(url => url.searchParams.get('component') === component).length;
      server.use(http.get(botUrl, async ({ request }) => {
        const url = new URL(request.url);
        requests.push(url);
        if (url.searchParams.get('component') === 'kernel') {
          await supersededGate;
          return HttpResponse.json(
            botSnapshot([botEntry('CVE-2026-0001')], { complete: false, refreshed_flaws: 1, selected_flaws: 4 }),
          );
        }
        return count('openssl') > 1
          ? HttpResponse.json(botSnapshot(
            [botEntry('CVE-2026-0103')],
            { complete: true, refreshed_flaws: 4, selected_flaws: 4 },
            { available_components: ['openssl'], features: botFeatures, total_flaws_processed: 4 },
          ))
          : HttpResponse.json(botSnapshot(
            [botEntry('CVE-2026-0101'), botEntry('CVE-2026-0102')],
            { complete: false, refreshed_flaws: 2, selected_flaws: 4 },
          ));
      }));
      return { releaseSupersededResponse, requests };
    }

    it('repeats the identical request until the server reports the refresh complete', async () => {
      const first = botSnapshot(
        [botEntry('CVE-2026-0001'), botEntry('CVE-2026-0002')],
        { complete: false, refreshed_flaws: 2, selected_flaws: 5 },
      );
      const second = botSnapshot(
        [botEntry('CVE-2026-0003')],
        { complete: false, refreshed_flaws: 4, selected_flaws: 5 },
        { available_components: ['kernel'], total_flaws_processed: 4 },
      );
      const final = botSnapshot(
        [botEntry('CVE-2026-0005')],
        { complete: true, refreshed_flaws: 5, selected_flaws: 5 },
        { available_components: ['kernel', 'openssl'], features: botFeatures, total_flaws_processed: 5 },
      );
      const requests = serveBotSnapshots([first, second, final]);
      const onSnapshot = vi.fn();
      const onBotKpiProgress = vi.fn();
      service.onBotKpiProgress = onBotKpiProgress;

      const result = await service.getBotKpiMetrics({
        aegis_version: ['0.9.2'],
        component: 'kernel',
        recorded_after: '2026-09-01T00:00:00Z',
        recorded_before: '2026-09-30T23:59:59.999Z',
      }, { onSnapshot });

      expect(requests).toHaveLength(3);
      // The loop carries no cursor state: every request is the identical query.
      expect(requests.every(url => url.href === requests[0].href)).toBe(true);
      const params = requests[0].searchParams;
      expect(params.get('detail')).toBe('true');
      expect(params.get('limit')).toBe('1000');
      expect(params.get('component')).toBe('kernel');
      expect(params.getAll('aegis_version')).toEqual(['0.9.2']);
      expect(params.get('recorded_after')).toBe('2026-09-01T00:00:00Z');
      expect(params.get('recorded_before')).toBe('2026-09-30T23:59:59.999Z');
      for (const stale of ['last_cve', 'selection_id', 'run_id', 'delivery', 'max_refresh_secs']) {
        expect(params.has(stale)).toBe(false);
      }
      expect(onBotKpiProgress.mock.calls).toEqual([[2, 5], [4, 5], [5, 5]]);
      // Every response is published verbatim as a full best-effort snapshot;
      // only the final one is authoritative and returned.
      expect(onSnapshot.mock.calls.map(([metrics]) => metrics)).toEqual([first, second, final]);
      expect(result).toBe(onSnapshot.mock.calls[2][0]);
    });

    it('serves a fully cached selection from a single complete response', async () => {
      const only = botSnapshot(
        [botEntry('CVE-2026-0001')],
        { complete: true, refreshed_flaws: 3, selected_flaws: 3 },
        { available_components: ['kernel'], features: botFeatures, total_flaws_processed: 3 },
      );
      const requests = serveBotSnapshots([only]);
      const onSnapshot = vi.fn();
      const onBotKpiProgress = vi.fn();
      service.onBotKpiProgress = onBotKpiProgress;

      const result = await service.getBotKpiMetrics({}, { onSnapshot });

      expect(result).toEqual(only);
      expect(requests).toHaveLength(1);
      expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(result);
      expect(onBotKpiProgress).toHaveBeenCalledExactlyOnceWith(3, 3);
    });

    it('treats a response without a progress block as complete', async () => {
      const legacy = botSnapshot(
        [botEntry('CVE-2026-0001')],
        null,
        { available_components: null, features: botFeatures, total_flaws_processed: 1 },
      );
      const requests = serveBotSnapshots([legacy]);
      const onSnapshot = vi.fn();
      service.onBotKpiProgress = vi.fn();

      await expect(service.getBotKpiMetrics({}, { onSnapshot })).resolves.toEqual(legacy);
      expect(requests).toHaveLength(1);
      expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(legacy);
      expect(service.onBotKpiProgress).not.toHaveBeenCalled();
    });

    it('ends the loop on a progress-less response after incomplete ones', async () => {
      const legacy = botSnapshot([botEntry('CVE-2026-0002')], null, {
        features: botFeatures, total_flaws_processed: 2,
      });
      const requests = serveBotSnapshots([
        botSnapshot([botEntry('CVE-2026-0001')], { complete: false, refreshed_flaws: 1, selected_flaws: 2 }),
        legacy,
      ]);

      await expect(service.getBotKpiMetrics()).resolves.toEqual(legacy);
      expect(requests).toHaveLength(2);
    });

    it('finishes an empty selection from one complete response', async () => {
      const requests = serveBotSnapshots([completeSnapshot]);
      const onSnapshot = vi.fn();
      service.onBotKpiProgress = vi.fn();

      await expect(service.getBotKpiMetrics({}, { onSnapshot })).resolves.toMatchObject({
        entries: [], features: {}, total_flaws_processed: 0,
      });
      expect(requests).toHaveLength(1);
      expect(service.onBotKpiProgress).toHaveBeenCalledExactlyOnceWith(0, 0);
      expect(onSnapshot).toHaveBeenCalledTimes(1);
    });

    it('cuts off a server that never converges after 200 requests', async () => {
      const requests: Request[] = [];
      server.use(http.get(botUrl, ({ request }) => {
        requests.push(request);
        return HttpResponse.json(botSnapshot(
          [botEntry('CVE-2026-0001')],
          { complete: false, refreshed_flaws: 1, selected_flaws: 500_000 },
        ));
      }));

      await expect(service.getBotKpiMetrics()).rejects.toThrow(
        'osidb-bot KPI refresh did not complete after 200 requests.',
      );
      expect(requests).toHaveLength(200);
      expect(new Set(requests.map(request => request.url)).size).toBe(1);
    });

    it('rejects an aggregate-only response before publishing it', async () => {
      serveBotSnapshots([{ features: {}, total_flaws_processed: 3 } as unknown as AegisBotKpiMetrics]);
      const onSnapshot = vi.fn();
      await expect(service.getBotKpiMetrics({}, { onSnapshot })).rejects.toThrow(
        'The Aegis server does not support detailed bot KPI reports yet.',
      );
      expect(onSnapshot).not.toHaveBeenCalled();
    });

    it('rejects a later response without entries while keeping the earlier snapshot published', async () => {
      const first = botSnapshot(
        [botEntry('CVE-2026-0001')],
        { complete: false, refreshed_flaws: 1, selected_flaws: 2 },
      );
      serveBotSnapshots([first, { features: {}, total_flaws_processed: 3 } as unknown as AegisBotKpiMetrics]);
      const onSnapshot = vi.fn();
      await expect(service.getBotKpiMetrics({}, { onSnapshot })).rejects.toThrow(
        'The Aegis server does not support detailed bot KPI reports yet.',
      );
      expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(first);
    });

    it('captures the progress hook when the fetch starts', async () => {
      serveBotSnapshots([
        botSnapshot([], { complete: false, refreshed_flaws: 1, selected_flaws: 2 }),
        botSnapshot([], { complete: true, refreshed_flaws: 2, selected_flaws: 2 }),
      ]);
      const originalHook = vi.fn();
      const replacementHook = vi.fn();
      service.onBotKpiProgress = originalHook;
      const pending = service.getBotKpiMetrics({});
      service.onBotKpiProgress = replacementHook;
      await pending;
      expect(originalHook.mock.calls).toEqual([[1, 2], [2, 2]]);
      expect(replacementHook).not.toHaveBeenCalled();
    });

    it('rejects a later request failure while publishing the earlier best-effort snapshot', async () => {
      const first = botSnapshot(
        [botEntry('CVE-2026-0001')],
        { complete: false, refreshed_flaws: 1, selected_flaws: 2 },
      );
      const requests: URL[] = [];
      server.use(http.get(botUrl, ({ request }) => {
        const url = new URL(request.url);
        requests.push(url);
        return requests.length > 1
          ? HttpResponse.json({ detail: 'Flaw refresh failed' }, { status: 500 })
          : HttpResponse.json(first);
      }));

      const onSnapshot = vi.fn();
      await expect(service.getBotKpiMetrics({}, { onSnapshot })).rejects.toMatchObject({
        message: expect.stringContaining('Flaw refresh failed'),
        response: { status: 500 },
      });
      expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(first);
      expect(service.isFetching.value).toBe(false);
    });

    it('retries a transient OSIDB outage on the same request and completes', async () => {
      const final = botSnapshot(
        [botEntry('CVE-2026-0002')],
        { complete: true, refreshed_flaws: 2, selected_flaws: 2 },
        { features: botFeatures, total_flaws_processed: 2 },
      );
      const requests: URL[] = [];
      let outages = 2;
      server.use(http.get(botUrl, ({ request }) => {
        const url = new URL(request.url);
        requests.push(url);
        if (requests.length === 1) {
          return HttpResponse.json(botSnapshot(
            [botEntry('CVE-2026-0001')],
            { complete: false, refreshed_flaws: 1, selected_flaws: 2 },
          ));
        }
        if (outages-- > 0) return HttpResponse.json({ detail: 'Unable to connect to OSIDB.' }, { status: 503 });
        return HttpResponse.json(final);
      }));
      const onBotKpiProgress = vi.fn();
      service.onBotKpiProgress = onBotKpiProgress;

      const result = await service.getBotKpiMetrics();

      // The failed request was repeated identically, not skipped, and each
      // response's snapshot is published exactly once.
      expect(requests).toHaveLength(4);
      expect(requests.every(url => url.href === requests[0].href)).toBe(true);
      expect(result).toEqual(final);
      expect(onBotKpiProgress.mock.calls).toEqual([[1, 2], [2, 2]]);
      expect(service.isFetching.value).toBe(false);
    });

    it('gives up after three OSIDB outage retries and propagates the 503', async () => {
      const requests: URL[] = [];
      server.use(http.get(botUrl, ({ request }) => {
        requests.push(new URL(request.url));
        return HttpResponse.json({ detail: 'Unable to connect to OSIDB.' }, { status: 503 });
      }));

      await expect(service.getBotKpiMetrics()).rejects.toMatchObject({
        message: expect.stringContaining('Unable to connect to OSIDB.'),
        response: { status: 503 },
      });
      expect(requests).toHaveLength(4);
      expect(service.isFetching.value).toBe(false);
    });

    const outages = [
      { name: 'JSON', respond: () => HttpResponse.json({ detail: 'Service mesh unavailable' }, { status: 503 }) },
      { name: 'text', respond: () => HttpResponse.text('Unavailable', { status: 503 }) },
      { name: 'HTML', respond: () => HttpResponse.html('<h1>Unavailable</h1>', { status: 503 }) },
      { name: 'empty', respond: () => new HttpResponse(null, { status: 503 }) },
    ];
    it.each(['cve', 'osidb-bot'])('retries every 503 body on %s exactly three times', async (endpoint) => {
      for (const outage of outages) {
        const requests: Request[] = [];
        server.use(http.get(`${mockBaseUrl}/analysis/kpi/${endpoint}`, ({ request }) => {
          requests.push(request);
          return outage.respond();
        }));
        const pending = endpoint === 'cve' ? service.getKpiMetrics() : service.getBotKpiMetrics();
        await expect(pending).rejects.toMatchObject({ response: { status: 503 } });
        expect({ body: outage.name, requests: requests.length }).toEqual({ body: outage.name, requests: 4 });
        expect(new Set(requests.map(request => request.url)).size).toBe(1);
        expect(requests.every(request => request.cache === 'no-store')).toBe(true);
      }
    }, 15000);

    it.each(['cve', 'osidb-bot'])('stops on invalid-query, auth and other HTTP errors on %s', async (endpoint) => {
      // 409 no longer restarts the loop either: it is a plain terminal error.
      const statuses = [401, 403, 409, 410, 422, 429, 500, 502, 504];
      for (const status of statuses) {
        const requests: Request[] = [];
        server.use(http.get(`${mockBaseUrl}/analysis/kpi/${endpoint}`, ({ request }) => {
          requests.push(request);
          return HttpResponse.json({ detail: 'Unavailable' }, { status });
        }));
        const pending = endpoint === 'cve' ? service.getKpiMetrics() : service.getBotKpiMetrics();
        await expect(pending).rejects.toMatchObject({ response: { status } });
        expect({ status, requests: requests.length }).toEqual({ status, requests: 1 });
      }
    });

    it.each(['cve', 'osidb-bot'])('does not retry transport errors on %s', async (endpoint) => {
      const requests: Request[] = [];
      server.use(http.get(`${mockBaseUrl}/analysis/kpi/${endpoint}`, ({ request }) => {
        requests.push(request);
        return HttpResponse.error();
      }));
      const pending = endpoint === 'cve' ? service.getKpiMetrics() : service.getBotKpiMetrics();
      await expect(pending).rejects.toMatchObject({ isNetworkError: true });
      expect(requests).toHaveLength(1);
    });

    it.each(['cve', 'osidb-bot'])('does not send already-aborted %s requests', async (endpoint) => {
      const requests: Request[] = [];
      server.use(http.get(`${mockBaseUrl}/analysis/kpi/${endpoint}`, ({ request }) => {
        requests.push(request);
        return HttpResponse.json(endpoint === 'cve' ? {} : completeSnapshot);
      }));
      const controller = new AbortController();
      controller.abort();
      const pending = endpoint === 'cve'
        ? service.getKpiMetrics('all', {}, controller.signal)
        : service.getBotKpiMetrics({}, { signal: controller.signal });
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(requests).toEqual([]);
    });

    it('resets the retry budget per request and uses 250/500/1000ms backoffs on the same query', async () => {
      const requests: Request[] = [];
      const timeout = vi.spyOn(globalThis, 'setTimeout');
      server.use(http.get(botUrl, ({ request }) => {
        const index = requests.push(request);
        if (index === 1) return HttpResponse.json(botSnapshot([], {
          complete: false, refreshed_flaws: 0, selected_flaws: 2,
        }));
        if (index < 5) return HttpResponse.text('Retry', { status: 503 });
        return HttpResponse.json(botSnapshot(
          [botEntry('CVE-2026-0001')],
          { complete: true, refreshed_flaws: 2, selected_flaws: 2 },
          { features: botFeatures, total_flaws_processed: 2 },
        ));
      }));
      try {
        await expect(service.getBotKpiMetrics()).resolves.toMatchObject({ total_flaws_processed: 2 });
        expect(requests).toHaveLength(5);
        expect(timeout.mock.calls.filter(([, ms]) => [250, 500, 1000].includes(Number(ms))).map(([, ms]) => ms))
          .toEqual([250, 500, 1000]);
        expect(new Set(requests.map(request => request.url)).size).toBe(1);
      } finally {
        timeout.mockRestore();
      }
    }, 15000);

    it('requests responses back-to-back without pacing waits', async () => {
      const timeout = vi.spyOn(globalThis, 'setTimeout');
      serveBotSnapshots([
        botSnapshot([], { complete: false, refreshed_flaws: 0, selected_flaws: 2 }),
        botSnapshot([], { complete: true, refreshed_flaws: 2, selected_flaws: 2 }),
      ]);
      try {
        await expect(service.getBotKpiMetrics()).resolves.toMatchObject({ total_flaws_processed: 0 });
        expect(timeout).not.toHaveBeenCalled();
      } finally {
        timeout.mockRestore();
      }
    });

    it('supersedes an in-flight refresh when a newer fetch starts on the same service', async () => {
      const { releaseSupersededResponse, requests } = serveSupersededBotRefresh();

      const superseded = service.getBotKpiMetrics({ component: 'kernel' });
      void superseded.catch(() => {});
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      const replacement = service.getBotKpiMetrics({ component: 'openssl' });

      await expect(replacement).resolves.toEqual({
        available_components: ['openssl'],
        entries: [botEntry('CVE-2026-0103')],
        features: botFeatures,
        progress: { complete: true, refreshed_flaws: 4, selected_flaws: 4 },
        total_flaws_processed: 4,
      });
      expect(requests.filter(url => url.searchParams.get('component') === 'openssl')).toHaveLength(2);

      releaseSupersededResponse();
      await expect(superseded).rejects.toThrow(
        'osidb-bot KPI fetch was superseded by a newer request.',
      );
      expect(requests.filter(url => url.searchParams.get('component') === 'kernel')).toHaveLength(1);
      expect(service.isFetching.value).toBe(false);
    });

    it('keeps each progress hook scoped to the fetch that captured it when superseded', async () => {
      const { releaseSupersededResponse, requests } = serveSupersededBotRefresh();
      const firstHook = vi.fn();
      const secondHook = vi.fn();
      service.onBotKpiProgress = firstHook;

      const superseded = service.getBotKpiMetrics({ component: 'kernel' });
      void superseded.catch(() => {});
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      service.onBotKpiProgress = secondHook;
      const replacement = service.getBotKpiMetrics({ component: 'openssl' });

      await expect(replacement).resolves.toMatchObject({ total_flaws_processed: 4 });
      releaseSupersededResponse();
      await expect(superseded).rejects.toThrow('superseded by a newer request');

      // The superseded run never accepted a response; the replacement reports
      // its own per-response progress to the hook it captured at start.
      expect(firstHook).not.toHaveBeenCalled();
      expect(secondHook.mock.calls).toEqual([[2, 4], [4, 4]]);
    });

    it('stops retrying an OSIDB outage once superseded by a newer fetch', async () => {
      const requests: URL[] = [];
      let releaseOutage!: () => void;
      const outageGate = new Promise<void>((resolve) => { releaseOutage = resolve; });
      server.use(http.get(botUrl, async ({ request }) => {
        const url = new URL(request.url);
        requests.push(url);
        if (url.searchParams.get('component') === 'kernel') {
          // Hold the failing response until the replacement fetch is in
          // flight, so the supersession is already decided when it lands.
          await outageGate;
          return HttpResponse.json({ detail: 'Unable to connect to OSIDB.' }, { status: 503 });
        }
        return HttpResponse.json(botSnapshot(
          [botEntry('CVE-2026-0001')],
          { complete: true, refreshed_flaws: 1, selected_flaws: 1 },
          { features: botFeatures, total_flaws_processed: 1 },
        ));
      }));

      const superseded = service.getBotKpiMetrics({ component: 'kernel' });
      void superseded.catch(() => {});
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      const replacement = service.getBotKpiMetrics({ component: 'openssl' });
      await expect(replacement).resolves.toMatchObject({ total_flaws_processed: 1 });
      releaseOutage();

      await expect(superseded).rejects.toThrow(
        'osidb-bot KPI fetch was superseded by a newer request.',
      );
      // Only the initial attempt ran for the superseded fetch: the 503 would
      // have been retried had the fetch not been superseded first.
      expect(requests.filter(url => url.searchParams.get('component') === 'kernel')).toHaveLength(1);
    });

    it.each(['cve', 'osidb-bot'])('aborts pending %s HTTP promptly without a failure snapshot', async (endpoint) => {
      const gate = deferred();
      const requests: Request[] = [];
      server.use(http.get(`${mockBaseUrl}/analysis/kpi/${endpoint}`, async ({ request }) => {
        requests.push(request);
        await gate.promise;
        return HttpResponse.json(endpoint === 'cve' ? {} : completeSnapshot);
      }));
      const controller = new AbortController();
      const onSnapshot = vi.fn();
      const pending = endpoint === 'cve'
        ? service.getKpiMetrics('all', {}, controller.signal)
        : service.getBotKpiMetrics({}, { signal: controller.signal, onSnapshot });
      const settled = Promise.allSettled([pending]);
      try {
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        controller.abort();
        expect(requests[0].signal.aborted).toBe(true);
        expect(await settled).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
        expect(onSnapshot).not.toHaveBeenCalled();
      } finally {
        gate.resolve();
      }
    });

    it.each(['cve', 'osidb-bot'])(
      'cancels retry backoff on %s without waiting or another request',
      async (endpoint) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const requests: Request[] = [];
        server.use(http.get(`${mockBaseUrl}/analysis/kpi/${endpoint}`, ({ request }) => {
          requests.push(request);
          return HttpResponse.text('Unavailable', { status: 503 });
        }));
        const controller = new AbortController();
        const pending = endpoint === 'cve'
          ? service.getKpiMetrics('all', {}, controller.signal)
          : service.getBotKpiMetrics({}, { signal: controller.signal });
        const settled = Promise.allSettled([pending]);
        await flushPromises();
        await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
        controller.abort();
        expect(await settled).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
        await vi.advanceTimersByTimeAsync(5000);
        expect(requests).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
      });

    it('completes a later fetch normally after an earlier one finished', async () => {
      const only = botSnapshot(
        [botEntry('CVE-2026-0001')],
        { complete: true, refreshed_flaws: 2, selected_flaws: 2 },
        { available_components: ['kernel'], features: botFeatures, total_flaws_processed: 2 },
      );
      const requests = serveBotSnapshots([only, only]);
      const onBotKpiProgress = vi.fn();
      service.onBotKpiProgress = onBotKpiProgress;

      const first = await service.getBotKpiMetrics();
      const second = await service.getBotKpiMetrics();

      expect(first).toEqual(second);
      expect(requests).toHaveLength(2);
      expect(onBotKpiProgress.mock.calls).toEqual([[2, 2], [2, 2]]);
    });
  });

  describe('kpi authentication', () => {
    const initialTime = new Date('2026-10-01T12:00:00Z');
    const botMetrics = { entries: [], features: {}, total_flaws_processed: 0 };
    const cveMetrics = { 'suggest-cwe': { acceptance_percentage: 0, entries: [] } };
    let requests: Request[];
    let refreshRequests: Request[];

    function token(expiresInSeconds: number) {
      return encodeJWT({
        token_type: 'access',
        user_id: 1337,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
      });
    }

    beforeEach(() => {
      // Leave network timers real while advancing the JWT clock between page loads.
      vi.useFakeTimers({ toFake: ['Date'], now: initialTime });
      requests = [];
      refreshRequests = [];
      server.use(
        http.get(`${mockBaseUrl}/analysis/kpi/osidb-bot`, ({ request }) => {
          requests.push(request);
          return HttpResponse.json(botMetrics);
        }),
        http.get(`${mockBaseUrl}/analysis/kpi/cve`, ({ request }) => {
          requests.push(request);
          return HttpResponse.json(cveMetrics);
        }),
        http.get(`${osimRuntime.value.backends.osidb}/auth/token/refresh`, ({ request }) => {
          refreshRequests.push(request);
          return HttpResponse.json({ access: token(3600) });
        }),
      );
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(['cve', 'osidb-bot'])('reuses a valid JWT for repeated %s requests', async (endpoint) => {
      const accessToken = token(300);
      useAuthStore().accessToken = accessToken;

      for (let index = 0; index < 2; index++) {
        if (endpoint === 'cve') {
          expect(await service.getKpiMetrics('suggest-cwe')).toEqual(cveMetrics);
        } else {
          expect(await service.getBotKpiMetrics()).toEqual(botMetrics);
        }
      }

      expect(requests).toHaveLength(2);
      expect(refreshRequests).toHaveLength(0);
      for (const request of requests) {
        expect(request.headers.get('Authorization')).toBe(`Bearer ${accessToken}`);
        expect(request.credentials).toBe('include');
      }
    });

    it.each([false, true])(
      'refreshes once before parallel filtered requests after expiry (separate services: %s)',
      async (separateServices) => {
        const authStore = useAuthStore();
        const initialToken = token(300);
        authStore.accessToken = initialToken;
        const botService = separateServices ? new AegisAIService() : service;

        await Promise.all([service.getKpiMetrics(), botService.getBotKpiMetrics()]);
        expect(refreshRequests).toHaveLength(0);
        expect(requests.map(request => request.headers.get('Authorization')))
          .toEqual([`Bearer ${initialToken}`, `Bearer ${initialToken}`]);
        requests.length = 0;

        vi.setSystemTime(new Date(initialTime.getTime() + 301_000));
        const refreshedToken = token(3600);
        let releaseRefresh!: () => void;
        const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
        server.use(http.get(`${osimRuntime.value.backends.osidb}/auth/token/refresh`, async ({ request }) => {
          refreshRequests.push(request);
          await refreshGate;
          return HttpResponse.json({ access: refreshedToken });
        }));
        const query = {
          component: 'kernel & core',
          aegis_version: ['0.9.2+build1', ''],
          recorded_after: '2026-09-01T00:00:00Z',
          recorded_before: '2026-09-30T23:59:59.999Z',
        };

        const pending = Promise.all([
          service.getKpiMetrics('suggest-cwe', { ...query, detail: true }),
          botService.getBotKpiMetrics(query),
        ]);
        try {
          await vi.waitFor(() => expect(refreshRequests).toHaveLength(1));
          expect(requests).toHaveLength(0);
          expect(service.isFetching.value).toBe(true);
          expect(botService.isFetching.value).toBe(true);
        } finally {
          releaseRefresh();
        }
        expect(await pending).toEqual([cveMetrics, botMetrics]);

        expect(refreshRequests).toHaveLength(1);
        expect(refreshRequests[0].credentials).toBe('include');
        expect(authStore.accessToken).toBe(refreshedToken);
        expect(requests).toHaveLength(2);
        for (const request of requests) {
          expect(request.headers.get('Authorization')).toBe(`Bearer ${refreshedToken}`);
          expect(request.credentials).toBe('include');
          const url = new URL(request.url);
          expect(url.searchParams.get('component')).toBe(query.component);
          expect(url.searchParams.getAll('aegis_version')).toEqual(query.aegis_version);
          expect(url.searchParams.get('recorded_after')).toBe(query.recorded_after);
          expect(url.searchParams.get('recorded_before')).toBe(query.recorded_before);
          expect(url.searchParams.get('detail')).toBe('true');
          if (url.pathname.endsWith('/cve')) {
            expect(url.searchParams.get('feature')).toBe('suggest-cwe');
          }
        }
        expect(service.isFetching.value).toBe(false);
        expect(botService.isFetching.value).toBe(false);
      },
    );

    it.each(['cve', 'osidb-bot'])('acquires a JWT for %s when no access token is cached', async (endpoint) => {
      expect(useAuthStore().accessToken).toBeFalsy();

      if (endpoint === 'cve') {
        await service.getKpiMetrics();
      } else {
        await service.getBotKpiMetrics();
      }

      expect(refreshRequests).toHaveLength(1);
      expect(requests).toHaveLength(1);
      expect(requests[0].headers.get('Authorization')).toBe(`Bearer ${useAuthStore().accessToken}`);
      expect(requests[0].credentials).toBe('include');
    });

    it('refreshes a JWT inside the existing sixty-second safety window', async () => {
      const nearExpiryToken = token(30);
      useAuthStore().accessToken = nearExpiryToken;

      await Promise.all([service.getKpiMetrics(), service.getBotKpiMetrics()]);

      expect(refreshRequests).toHaveLength(1);
      expect(requests).toHaveLength(2);
      for (const request of requests) {
        expect(request.headers.get('Authorization')).toBe(`Bearer ${useAuthStore().accessToken}`);
        expect(request.headers.get('Authorization')).not.toBe(`Bearer ${nearExpiryToken}`);
      }
    });

    it('blocks both KPI calls on rejected refresh, clears loading, and can refresh on a later attempt', async () => {
      const authStore = useAuthStore();
      authStore.accessToken = token(-300);
      const botService = new AegisAIService();
      // Retain logout's state reset without navigating the test application.
      const logoutSpy = vi.spyOn(authStore, 'logout').mockImplementation(async () => { authStore.$reset(); });
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      let releaseRefresh!: () => void;
      const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
      server.use(http.get(`${osimRuntime.value.backends.osidb}/auth/token/refresh`, async ({ request }) => {
        refreshRequests.push(request);
        await refreshGate;
        return HttpResponse.json({ detail: 'Session expired' }, { status: 401 });
      }));

      try {
        const pending = Promise.allSettled([service.getKpiMetrics(), botService.getBotKpiMetrics()]);
        try {
          await vi.waitFor(() => expect(refreshRequests).toHaveLength(1));
          expect(service.isFetching.value).toBe(true);
          expect(botService.isFetching.value).toBe(true);
          expect(requests).toHaveLength(0);
        } finally {
          releaseRefresh();
        }
        const results = await pending;
        for (const result of results) {
          expect(result).toMatchObject({
            status: 'rejected', reason: { message: 'Unable to refresh access token' },
          });
        }
        expect(refreshRequests).toHaveLength(1);
        expect(requests).toHaveLength(0);
        expect(service.isFetching.value).toBe(false);
        expect(botService.isFetching.value).toBe(false);

        const recoveredToken = token(3600);
        server.use(http.get(`${osimRuntime.value.backends.osidb}/auth/token/refresh`, ({ request }) => {
          refreshRequests.push(request);
          return HttpResponse.json({ access: recoveredToken });
        }));
        expect(await Promise.all([service.getKpiMetrics(), botService.getBotKpiMetrics()]))
          .toEqual([cveMetrics, botMetrics]);
        expect(refreshRequests).toHaveLength(2);
        expect(requests).toHaveLength(2);
        for (const request of requests) {
          expect(request.headers.get('Authorization')).toBe(`Bearer ${recoveredToken}`);
        }
        expect(service.isFetching.value).toBe(false);
        expect(botService.isFetching.value).toBe(false);
      } finally {
        logoutSpy.mockRestore();
        consoleSpy.mockRestore();
      }
    });

    it('leaves non-KPI analysis requests independent of expired OSIDB auth', async () => {
      useAuthStore().accessToken = token(-300);
      const analysis = { impact: 'IMPORTANT' };
      let analysisRequest: Request | undefined;
      server.use(http.get(`${mockBaseUrl}/analysis/cve`, ({ request }) => {
        analysisRequest = request;
        return HttpResponse.json(analysis);
      }));

      expect(await service.analyzeCVE({ feature: 'suggest-impact', cve_id: 'CVE-2026-1234' }))
        .toEqual(analysis);
      expect(analysisRequest?.headers.has('Authorization')).toBe(false);
      expect(analysisRequest?.credentials).toBe('include');
      expect(refreshRequests).toHaveLength(0);
      expect(requests).toHaveLength(0);
    });
  });
});
