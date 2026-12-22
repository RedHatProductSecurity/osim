import { createTestingPinia } from '@pinia/testing';

import { osidbFetch } from '@/services/OsidbAuthService';
import { AFFECT_LIST_FIELDS, getAffects } from '@/services/AffectService';
import { osimRuntime } from '@/stores/osimRuntime';

vi.mock('@/services/OsidbAuthService', () => ({
  osidbFetch: vi.fn(),
}));

const makeAffects = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => ({ uuid: `affect-${from + index}` }));

const pageResponse = (results: unknown[], count: number, next: null | string = null) => ({
  data: { count, results, next, previous: null },
  response: new Response(),
});

function setRuntimeFlags(flags: Record<string, boolean>, config: Record<string, unknown> = {}) {
  // @ts-expect-error - osimRuntime is readonly in tests
  osimRuntime.value = {
    ...osimRuntime.value,
    ...config,
    flags: {
      ...osimRuntime.value.flags,
      ...flags,
    },
  };
}

// Paginated mock serving `count` affects like the OSIDB limit-offset endpoint:
// parallel requests carry `params`, sequential ones chase the `next` URL.
const maxInFlight = { value: 0 };
const mockPaginatedAffects = (count: number, delayMs = 0) => {
  let inFlight = 0;
  maxInFlight.value = 0;
  vi.mocked(osidbFetch).mockImplementation(async (config: any) => {
    inFlight++;
    maxInFlight.value = Math.max(maxInFlight.value, inFlight);
    if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));

    const query = config.url.includes('?') ? config.url.split('?')[1] : '';
    const urlParams = new URLSearchParams(query);
    const offset = Number(config.params?.offset ?? urlParams.get('offset') ?? 0);
    const limit = Number(config.params?.limit ?? urlParams.get('limit') ?? 100);
    const end = Math.min(offset + limit, count);
    const next = end < count
      ? `http://localhost:3000/osidb/api/v2/affects?limit=${limit}&offset=${end}`
      : null;

    inFlight--;
    return pageResponse(makeAffects(offset, end), count, next);
  });
};

describe('affectService', () => {
  beforeAll(() => {
    createTestingPinia();
  });

  beforeEach(() => {
    vi.mocked(osidbFetch).mockReset();
    mockPaginatedAffects(10);
  });

  it('requests only the fields OSIM consumes when affectIncludeFields is enabled', async () => {
    setRuntimeFlags({ affectIncludeFields: true });
    await getAffects('CVE-2025-0001');

    expect(osidbFetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(osidbFetch).mock.calls[0][0]).toEqual(expect.objectContaining({
      method: 'get',
      url: '/osidb/api/v2/affects',
      params: expect.objectContaining({
        cve_id: 'CVE-2025-0001',
        include_fields: AFFECT_LIST_FIELDS.join(','),
      }),
    }));
    expect(String(vi.mocked(osidbFetch).mock.calls[0][0].params?.include_fields)).not.toContain('ps_product');
    expect(String(vi.mocked(osidbFetch).mock.calls[0][0].params?.include_fields)).not.toContain('team');
  });

  it('requests all fields when affectIncludeFields is disabled', async () => {
    setRuntimeFlags({ affectIncludeFields: false });
    await getAffects('CVE-2025-0001');

    expect(osidbFetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(osidbFetch).mock.calls[0][0].params).not.toHaveProperty('include_fields');
  });

  it('queries by flaw UUID when the identifier is not a CVE', async () => {
    setRuntimeFlags({ affectIncludeFields: true });
    await getAffects('550e8400-e29b-41d4-a716-446655440000');

    expect(vi.mocked(osidbFetch).mock.calls[0][0].params).toEqual(expect.objectContaining({
      flaw__uuid: '550e8400-e29b-41d4-a716-446655440000',
    }));
  });

  describe('affectParallelPagination', () => {
    it('fetches all affects in a single request when they fit one page', async () => {
      setRuntimeFlags({ affectParallelPagination: true, affectIncludeFields: true });
      const { data } = await getAffects('CVE-2025-0001');

      expect(osidbFetch).toHaveBeenCalledTimes(1);
      expect(data.results).toHaveLength(10);
      expect(vi.mocked(osidbFetch).mock.calls[0][0].params).toEqual(expect.objectContaining({
        include_fields: AFFECT_LIST_FIELDS.join(','),
        limit: 500,
        offset: 0,
      }));
    });

    it('fetches the remaining pages in parallel and keeps the result order', async () => {
      setRuntimeFlags({ affectParallelPagination: true });
      mockPaginatedAffects(2600, 5);

      const { data } = await getAffects('CVE-2025-0001');

      // 2600 affects at 500 per page: first page + 5 offset pages
      expect(osidbFetch).toHaveBeenCalledTimes(6);
      expect(data.results).toHaveLength(2600);
      expect(data.results.map(affect => affect.uuid)).toEqual(
        makeAffects(0, 2600).map(affect => affect.uuid),
      );
      // Up to 4 pages at a time once the count is known
      expect(maxInFlight.value).toBeLessThanOrEqual(4);
      expect(maxInFlight.value).toBeGreaterThan(1);
      for (const [callIndex, offset] of [500, 1000, 1500, 2000, 2500].entries()) {
        expect(vi.mocked(osidbFetch).mock.calls[callIndex + 1][0].params).toEqual(
          expect.objectContaining({ offset, limit: 500 }),
        );
      }
    });

    it('keeps include_fields off the parallel queries when the flag is disabled', async () => {
      setRuntimeFlags({ affectParallelPagination: true, affectIncludeFields: false });
      await getAffects('CVE-2025-0001');

      expect(vi.mocked(osidbFetch).mock.calls[0][0].params).not.toHaveProperty('include_fields');
    });

    it('reports fetching progress', async () => {
      setRuntimeFlags({ affectParallelPagination: true });
      mockPaginatedAffects(2600);

      const onFetchedCallback = vi.fn();
      await getAffects('CVE-2025-0001', onFetchedCallback);

      expect(onFetchedCallback).toHaveBeenNthCalledWith(1, 500, 2600);
      expect(onFetchedCallback).toHaveBeenNthCalledWith(2, 2500, 2600);
      expect(onFetchedCallback).toHaveBeenLastCalledWith(2600, 2600);
      expect(onFetchedCallback).toHaveBeenCalledTimes(3);
    });

    it('falls back to sequential pagination when the flag is disabled', async () => {
      setRuntimeFlags({ affectParallelPagination: false, affectIncludeFields: true });
      mockPaginatedAffects(1200);

      const { data } = await getAffects('CVE-2025-0001');

      // 1200 affects at 100 per page, chased one by one via the `next` URL
      expect(osidbFetch).toHaveBeenCalledTimes(12);
      expect(data.results).toHaveLength(1200);
      expect(data.results.map(affect => affect.uuid)).toEqual(
        makeAffects(0, 1200).map(affect => affect.uuid),
      );
      expect(maxInFlight.value).toBe(1);
    });

    it('honors the runtime-configured page size and concurrency', async () => {
      setRuntimeFlags(
        { affectParallelPagination: true },
        { affectsPageSize: 250, affectsConcurrency: 2 },
      );
      mockPaginatedAffects(1000, 5);

      const { data } = await getAffects('CVE-2025-0001');

      // 1000 affects at 250 per page: first page + 3 offset pages
      expect(osidbFetch).toHaveBeenCalledTimes(4);
      expect(data.results).toHaveLength(1000);
      const limits = vi.mocked(osidbFetch).mock.calls.map(
        call => (call[0].params as Record<string, any>).limit,
      );
      expect(limits).toEqual([250, 250, 250, 250]);
      expect(maxInFlight.value).toBeLessThanOrEqual(2);
      expect(maxInFlight.value).toBeGreaterThan(1);
    });

    it('clamps the configured page size to the OSIDB hard cap', async () => {
      setRuntimeFlags({ affectParallelPagination: true }, { affectsPageSize: 1000 });
      mockPaginatedAffects(1200);

      await getAffects('CVE-2025-0001');

      // A page size above the OSIDB MAX_PAGE_SIZE of 500 would be silently
      // truncated by the server and corrupt the offset math, so 1000 -> 500
      expect(osidbFetch).toHaveBeenCalledTimes(3);
      expect(vi.mocked(osidbFetch).mock.calls[0][0].params).toEqual(
        expect.objectContaining({ limit: 500 }),
      );
    });

    it('falls back to the defaults for invalid settings', async () => {
      setRuntimeFlags(
        { affectParallelPagination: true },
        { affectsPageSize: Number.NaN, affectsConcurrency: 0 },
      );
      mockPaginatedAffects(2600, 5);

      const { data } = await getAffects('CVE-2025-0001');

      expect(osidbFetch).toHaveBeenCalledTimes(6);
      expect(data.results).toHaveLength(2600);
      expect(maxInFlight.value).toBeLessThanOrEqual(4);
    });
  });
});
