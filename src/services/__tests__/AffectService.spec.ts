import { createTestingPinia } from '@pinia/testing';

import { osidbFetch } from '@/services/OsidbAuthService';
import { AFFECT_LIST_FIELDS, getAffects } from '@/services/AffectService';
import { osimRuntime } from '@/stores/osimRuntime';

vi.mock('@/services/OsidbAuthService', () => ({
  osidbFetch: vi.fn(),
}));

const makeAffects = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => ({ uuid: `affect-${from + index}` }));

const pageResponse = (results: unknown[], count: number) => ({
  data: { count, results, next: null, previous: null },
  response: new Response(),
});

function setRuntimeFlag(flag: string, enabled: boolean) {
  // @ts-expect-error - osimRuntime is readonly in tests
  osimRuntime.value = {
    ...osimRuntime.value,
    flags: {
      ...osimRuntime.value.flags,
      [flag]: enabled,
    },
  };
}

describe('affectService', () => {
  beforeAll(() => {
    createTestingPinia();
  });

  beforeEach(() => {
    vi.mocked(osidbFetch).mockReset();
    vi.mocked(osidbFetch).mockImplementation(async () => pageResponse(makeAffects(0, 10), 10));
  });

  it('requests only the fields OSIM consumes when affectIncludeFields is enabled', async () => {
    setRuntimeFlag('affectIncludeFields', true);
    await getAffects('CVE-2025-0001');

    expect(osidbFetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(osidbFetch).mock.calls[0][0]).toEqual(expect.objectContaining({
      method: 'get',
      url: '/osidb/api/v2/affects',
      params: expect.objectContaining({
        cve_id: 'CVE-2025-0001',
        include_fields: AFFECT_LIST_FIELDS.join(','),
        limit: 100,
      }),
    }));
    const includeFields = String(vi.mocked(osidbFetch).mock.calls[0][0].params?.include_fields);
    expect(includeFields).not.toContain('ps_product');
    expect(includeFields).not.toContain('team');
  });

  it('requests all fields when affectIncludeFields is disabled', async () => {
    setRuntimeFlag('affectIncludeFields', false);
    await getAffects('CVE-2025-0001');

    expect(osidbFetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(osidbFetch).mock.calls[0][0].params).not.toHaveProperty('include_fields');
  });

  it('queries by flaw UUID when the identifier is not a CVE', async () => {
    setRuntimeFlag('affectIncludeFields', true);
    await getAffects('550e8400-e29b-41d4-a716-446655440000');

    expect(vi.mocked(osidbFetch).mock.calls[0][0].params).toEqual(expect.objectContaining({
      flaw__uuid: '550e8400-e29b-41d4-a716-446655440000',
    }));
  });
});
