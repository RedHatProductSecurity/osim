import { flushPromises, type VueWrapper } from '@vue/test-utils';
import { http, HttpResponse } from 'msw';
import { createPinia, setActivePinia } from 'pinia';

import { encodeJWT, mountWithConfig } from '@/__tests__/helpers';
import { botEntry, botFeatures, botSnapshot, deferred } from '@/__tests__/botKpiFixtures';
import { server } from '@/__tests__/setup';
import { useAuthStore } from '@/stores/AuthStore';
import { osimRuntime } from '@/stores/osimRuntime';
import KpiMetrics from '@/views/KpiMetrics.vue';

vi.mock('vue-data-ui/vue-ui-xy', () => ({
  VueUiXy: { name: 'VueUiXy', props: ['dataset', 'config'], template: '<div class="chart-stub"></div>' },
}));

const baseUrl = 'http://localhost:8080';
const feedback = { 'suggest-impact': { acceptance_percentage: 100,
  entries: [{ datetime: '2026-09-01 12:00:00', accepted: true, aegis_version: '0.9.2' }] } };
const completeSnapshot = botSnapshot([], { complete: true, refreshed_flaws: 0, selected_flaws: 0 });

describe('rendered KPI refresh loop with real service and HTTP', () => {
  let wrapper: undefined | VueWrapper;
  let pinia: ReturnType<typeof createPinia>;
  let consoleError: ReturnType<typeof vi.spyOn>;
  const gates: ReturnType<typeof deferred<void>>[] = [];
  const gate = () => {
    const value = deferred();
    gates.push(value);
    return value;
  };
  const button = (text: string) => wrapper!.findAll('button').find(item => item.text() === text)!;

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().accessToken = encodeJWT({ exp: Math.floor(Date.now() / 1000) + 3600, user_id: 1337 });
    // @ts-expect-error Runtime configuration is read-only outside tests.
    osimRuntime.value.backends.aegisai = baseUrl;
  });
  afterEach(async () => {
    wrapper?.unmount();
    wrapper = undefined;
    gates.splice(0).forEach(value => value.resolve());
    await flushPromises();
    vi.useRealTimers();
    consoleError.mockRestore();
  });

  it('renders live refresh progress and retains the last best-effort snapshot on failure', async () => {
    const firstGate = gate();
    const secondGate = gate();
    const failureGate = gate();
    const feedbackGate = gate();
    const entries = [botEntry('CVE-2026-1000'), botEntry('CVE-2026-1000', 'cwe')];
    const first = botSnapshot(
      entries,
      { complete: false, refreshed_flaws: 2, selected_flaws: 1000 },
      { total_flaws_processed: 2 },
    );
    // Every response re-serves the whole selection's entries: the client
    // accumulates nothing, so the refreshed snapshot includes the first
    // response's flaws again.
    const second = botSnapshot(
      [...entries, botEntry('CVE-2026-1001')],
      { complete: false, refreshed_flaws: 9, selected_flaws: 1000 },
      { features: botFeatures, total_flaws_processed: 9 },
    );
    const responses = [first, second];
    const responseGates = [firstGate, secondGate, failureGate];
    const requests: Request[] = [];
    server.use(
      http.get(`${baseUrl}/analysis/kpi/osidb-bot`, async ({ request }) => {
        const index = requests.push(request) - 1;
        await responseGates[index].promise;
        // 410 is a terminal error now: no restart, the partial stays.
        return index === 2
          ? HttpResponse.json({ detail: 'Run invalidated' }, { status: 410 })
          : HttpResponse.json(responses[index]);
      }),
      http.get(`${baseUrl}/analysis/kpi/cve`, async () => {
        await feedbackGate.promise;
        return HttpResponse.json(feedback);
      }),
    );
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);
    expect(wrapper.text()).toContain('0 flaws refreshed; awaiting the first response');
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBeUndefined();
    expect(button('Download CSV').attributes('disabled')).toBeDefined();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    feedbackGate.resolve();
    await vi.waitFor(() => expect(wrapper!.get('[data-testid="overall-rate"]').text()).toContain('1 of 1'));
    expect(wrapper.text()).toContain('Partial Acceptance Rate');
    firstGate.resolve();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(wrapper.text()).toContain('2 / 1000 flaws refreshed');
    // The bar tracks the exact refresh ratio: 2 of 1000 flaws so far.
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('0');
    expect(wrapper.get('[data-testid="overall-rate"]').text()).toContain('3 of 3');
    // Every response's best-effort aggregates render while the run loads.
    expect(wrapper.get('[data-testid="processed-flaws"]').text()).toContain('2 processed flaws');
    secondGate.resolve();
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(wrapper.text()).toContain('9 / 1000 flaws refreshed');
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('1');
    expect(wrapper.get('[data-testid="overall-rate"]').text()).toContain('4 of 4');
    expect(wrapper.get('tbody').text()).toContain('0.60');
    failureGate.resolve();
    await vi.waitFor(() => expect(wrapper!.text()).toContain('Run invalidated'));
    const warning = wrapper.get('p[role="status"]');
    expect(warning.text()).toContain('Incomplete osidb-bot metrics: 9 / 1000 selected flaws refreshed');
    expect(warning.text()).toContain('Charts and totals cover only the data refreshed so far');
    expect(warning.text()).toContain('Select Refresh to try again.');
    expect(wrapper.text()).not.toContain('expired or was invalidated');
    expect(wrapper.text()).toContain('Partial Acceptance Rate');
    expect(wrapper.get('[data-testid="overall-rate"]').text()).toContain('4 of 4');
    expect(button('Download CSV').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false);
    expect(requests).toHaveLength(3);
  });

  it('repeats the identical request while the server refreshes and renders the final report', async () => {
    const firstGate = gate();
    const secondGate = gate();
    const finalGate = gate();
    // A 3-flaw cold selection: each request refreshes more stale flaws, so
    // the refreshed count grows until the final response reports completion.
    const first = botSnapshot(
      [botEntry('CVE-2026-2000')],
      { complete: false, refreshed_flaws: 1, selected_flaws: 3 },
    );
    const second = botSnapshot(
      [botEntry('CVE-2026-2000'), botEntry('CVE-2026-2001')],
      { complete: false, refreshed_flaws: 2, selected_flaws: 3 },
    );
    const final = botSnapshot(
      [botEntry('CVE-2026-2000'), botEntry('CVE-2026-2001'), botEntry('CVE-2026-2002')],
      { complete: true, refreshed_flaws: 3, selected_flaws: 3 },
      { features: botFeatures, total_flaws_processed: 3 },
    );
    const responses = [first, second, final];
    const responseGates = [firstGate, secondGate, finalGate];
    const requests: Request[] = [];
    server.use(
      http.get(`${baseUrl}/analysis/kpi/osidb-bot`, async ({ request }) => {
        const index = requests.push(request) - 1;
        await responseGates[index].promise;
        return HttpResponse.json(responses[index]);
      }),
      http.get(`${baseUrl}/analysis/kpi/cve`, () => HttpResponse.json(feedback)),
    );
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    firstGate.resolve();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(wrapper.text()).toContain('1 / 3 flaws refreshed');
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('33');
    secondGate.resolve();
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(wrapper.text()).toContain('2 / 3 flaws refreshed');
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('67');
    // The loop carries no cursor: every request is the identical query.
    expect(new Set(requests.map(request => request.url)).size).toBe(1);
    finalGate.resolve();
    await vi.waitFor(() => expect(wrapper!.text()).toContain('Combined Acceptance Rate'));
    expect(wrapper.get('[data-testid="overall-rate"]').text()).toContain('4 of 4');
    expect(wrapper.get('[data-testid="processed-flaws"]').text()).toContain('3 processed flaws');
    expect(wrapper.text()).not.toContain('flaws refreshed');
    expect(wrapper.text()).not.toContain('could not be loaded');
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false);
    expect(button('Download CSV').attributes('disabled')).toBeUndefined();
    expect(requests).toHaveLength(3);
  });

  it('serves a fully cached selection from one complete response', async () => {
    const pageGate = gate();
    const only = botSnapshot(
      [botEntry('CVE-2026-1000')],
      { complete: true, refreshed_flaws: 1, selected_flaws: 1 },
      { features: botFeatures, total_flaws_processed: 1 },
    );
    const requests: Request[] = [];
    server.use(
      http.get(`${baseUrl}/analysis/kpi/osidb-bot`, async ({ request }) => {
        requests.push(request);
        await pageGate.promise;
        return HttpResponse.json(only);
      }),
      http.get(`${baseUrl}/analysis/kpi/cve`, () => HttpResponse.json(feedback)),
    );
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    pageGate.resolve();
    await vi.waitFor(() => expect(wrapper!.text()).toContain('Combined Acceptance Rate'));
    expect(requests).toHaveLength(1);
    expect(wrapper.get('[data-testid="processed-flaws"]').text()).toContain('1 processed flaws');
    expect(wrapper.text()).not.toContain('flaws refreshed');
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false);
  });

  it('completes an old server without progress blocks from one response', async () => {
    const pageGate = gate();
    const legacy = botSnapshot([botEntry('CVE-2026-1000')], null, {
      features: botFeatures, total_flaws_processed: 1,
    });
    const requests: Request[] = [];
    server.use(
      http.get(`${baseUrl}/analysis/kpi/osidb-bot`, async ({ request }) => {
        requests.push(request);
        await pageGate.promise;
        return HttpResponse.json(legacy);
      }),
      http.get(`${baseUrl}/analysis/kpi/cve`, () => HttpResponse.json(feedback)),
    );
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    pageGate.resolve();
    await vi.waitFor(() => expect(wrapper!.text()).toContain('Combined Acceptance Rate'));
    expect(requests).toHaveLength(1);
    // A progress-less run is complete: no incomplete warning follows.
    expect(wrapper.text()).not.toContain('Incomplete osidb-bot metrics');
    expect(wrapper.text()).not.toContain('flaws refreshed');
  });

  it('closes the selection window at the original request moment for every request of a run', async () => {
    const requestedAt = new Date();
    vi.useFakeTimers({ toFake: ['Date'], now: requestedAt });
    const firstGate = gate();
    const botRequests: Request[] = [];
    const feedbackRequests: Request[] = [];
    const entries = [botEntry('CVE-2026-1000'), botEntry('CVE-2026-1000', 'cwe')];
    const first = botSnapshot(entries, { complete: false, refreshed_flaws: 1, selected_flaws: 2 },
      { features: botFeatures, total_flaws_processed: 1 });
    const second = botSnapshot(entries, { complete: true, refreshed_flaws: 2, selected_flaws: 2 },
      { features: botFeatures, total_flaws_processed: 2 });
    const recordedBefore = (request: Request) => new URL(request.url).searchParams.get('recorded_before');
    server.use(
      http.get(`${baseUrl}/analysis/kpi/osidb-bot`, async ({ request }) => {
        const index = botRequests.push(request) - 1;
        if (index > 0) return HttpResponse.json(second);
        await firstGate.promise;
        return HttpResponse.json(first);
      }),
      http.get(`${baseUrl}/analysis/kpi/cve`, ({ request }) => {
        feedbackRequests.push(request);
        return HttpResponse.json(feedback);
      }),
    );
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);
    await vi.waitFor(() => expect(botRequests).toHaveLength(1));
    await vi.waitFor(() => expect(feedbackRequests).toHaveLength(1));
    expect(recordedBefore(botRequests[0])).toBe(requestedAt.toISOString());
    expect(recordedBefore(feedbackRequests[0])).toBe(requestedAt.toISOString());
    vi.setSystemTime(new Date(requestedAt.getTime() + 60_000));
    firstGate.resolve();
    await vi.waitFor(() => expect(wrapper!.text()).toContain('Combined Acceptance Rate'));
    expect(botRequests).toHaveLength(2);
    expect(recordedBefore(botRequests[1])).toBe(requestedAt.toISOString());
  });

  it.each(['filter', 'invalid range', 'unmount'])('cancels both pending HTTP sources on %s', async (action) => {
    const networkGate = gate();
    const requests: Request[] = [];
    for (const endpoint of ['cve', 'osidb-bot']) {
      server.use(http.get(`${baseUrl}/analysis/kpi/${endpoint}`, async ({ request }) => {
        requests.push(request);
        await networkGate.promise;
        return HttpResponse.json(endpoint === 'cve' ? feedback : completeSnapshot);
      }));
    }
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    const original = [...requests];
    if (action === 'filter') await wrapper.get('#kpi-component').setValue('kernel');
    if (action === 'invalid range') {
      await wrapper.get('#kpi-from').setValue('2026-09-03');
      await wrapper.get('#kpi-to').setValue('2026-09-01');
    }
    if (action === 'unmount') {
      wrapper.unmount();
      wrapper = undefined;
    }
    expect(original.every(request => request.signal.aborted)).toBe(true);
    networkGate.resolve();
    await flushPromises();
    if (action === 'filter') {
      await vi.waitFor(() => expect(wrapper!.text()).toContain('Combined Acceptance Rate'));
      expect(wrapper!.text()).not.toContain('could not be loaded');
    }
    if (action === 'invalid range') {
      expect(wrapper!.text()).toContain('start date must be on or before');
      expect(wrapper!.text()).not.toContain('could not be loaded');
      expect(wrapper!.find('[role="progressbar"]').exists()).toBe(false);
    }
  });

  it.each(['filter', 'invalid range', 'unmount'])('cancels both source retry backoffs on %s', async (action) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const requests: Request[] = [];
    for (const endpoint of ['cve', 'osidb-bot']) {
      server.use(http.get(`${baseUrl}/analysis/kpi/${endpoint}`, ({ request }) => {
        requests.push(request);
        return new URL(request.url).searchParams.get('component') === 'kernel'
          ? HttpResponse.json(endpoint === 'cve' ? feedback : completeSnapshot)
          : HttpResponse.text('Unavailable', { status: 503 });
      }));
    }
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);
    await flushPromises();
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(2));
    expect(requests).toHaveLength(2);
    if (action === 'filter') await wrapper.get('#kpi-component').setValue('kernel');
    if (action === 'invalid range') {
      await wrapper.get('#kpi-from').setValue('2026-09-03');
      await wrapper.get('#kpi-to').setValue('2026-09-01');
    }
    if (action === 'unmount') {
      wrapper.unmount();
      wrapper = undefined;
    }
    await flushPromises();
    const requestsAfterCancellation = requests.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(requests).toHaveLength(requestsAfterCancellation);
    expect(vi.getTimerCount()).toBe(0);
    if (action === 'filter') {
      expect(wrapper!.text()).toContain('Combined Acceptance Rate');
      expect(button('Download CSV').attributes('disabled')).toBeUndefined();
    }
    if (action === 'invalid range') expect(wrapper!.text()).toContain('start date must be on or before');
  });

  it('renders the refresh progress from each response while the loop runs', async () => {
    const secondGate = gate();
    // A 600-flaw selection with stale flaws: the first response already
    // reports 500 refreshed; the final one completes the run.
    const first = botSnapshot([botEntry('CVE-2026-1000')],
      { complete: false, refreshed_flaws: 500, selected_flaws: 600 });
    const second = botSnapshot([botEntry('CVE-2026-1001')],
      { complete: true, refreshed_flaws: 600, selected_flaws: 600 },
      { features: botFeatures, total_flaws_processed: 2 });
    const requests: Request[] = [];
    server.use(
      http.get(`${baseUrl}/analysis/kpi/cve`, () => HttpResponse.json(feedback)),
      http.get(`${baseUrl}/analysis/kpi/osidb-bot`, async ({ request }) => {
        const index = requests.push(request) - 1;
        if (index > 0) {
          await secondGate.promise;
          return HttpResponse.json(second);
        }
        return HttpResponse.json(first);
      }),
    );
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);
    await vi.waitFor(() => expect(wrapper!.text()).toContain('500 / 600 flaws refreshed'));
    expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('83');
    secondGate.resolve();
    await vi.waitFor(() => expect(wrapper!.text()).toContain('Combined Acceptance Rate'));
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('flaws refreshed');
    expect(wrapper.text()).not.toContain('of ~');
  });

  it('requests the first response immediately without any cache-refresh POST', async () => {
    const pageGate = gate();
    const refreshRequests: Request[] = [];
    const pageRequests: Request[] = [];
    // A one-flaw selection completes in a single response.
    const only = botSnapshot([botEntry('CVE-2026-1000')],
      { complete: true, refreshed_flaws: 1, selected_flaws: 1 },
      { features: botFeatures, total_flaws_processed: 1 });
    server.use(
      // Any drain attempt would land here; the repeat loop alone must load the run.
      http.post(`${baseUrl}/analysis/kpi/osidb-bot/cache-refresh`, ({ request }) => {
        refreshRequests.push(request);
        return HttpResponse.json({ detail: 'Not Found' }, { status: 404 });
      }),
      http.get(`${baseUrl}/analysis/kpi/osidb-bot`, async ({ request }) => {
        pageRequests.push(request);
        await pageGate.promise;
        return HttpResponse.json(only);
      }),
      http.get(`${baseUrl}/analysis/kpi/cve`, () => HttpResponse.json(feedback)),
    );
    wrapper = mountWithConfig(KpiMetrics, {}, [pinia]);

    // The GET is issued straight away: no drain happens first.
    await vi.waitFor(() => expect(pageRequests).toHaveLength(1));
    expect(pageRequests[0].method).toBe('GET');
    expect(pageRequests[0].headers.get('Authorization')).toMatch(/^Bearer /);
    expect(pageRequests[0].credentials).toBe('include');
    expect(pageRequests[0].cache).toBe('no-store');

    pageGate.resolve();
    await vi.waitFor(() => expect(wrapper!.text()).toContain('Combined Acceptance Rate'));
    expect(refreshRequests).toHaveLength(0);
    expect(pageRequests).toHaveLength(1);
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false);
  });
});
