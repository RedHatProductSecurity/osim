import { createTestingPinia } from '@pinia/testing';

import { blankFlaw } from '@/composables/useFlaw';
import { createSuccessHandler } from '@/composables/service-helpers';

import type { ZodFlawType } from '@/types';
import { getFlaw, putFlaw } from '@/services/FlawService';
import { server } from '@/__tests__/setup';
import { handlers } from '@/mock-server/handlers';
import { osimRuntime } from '@/stores/osimRuntime';

vi.mock('@/composables/service-helpers', () => ({
  createSuccessHandler: vi.fn().mockReturnValue(vi.fn()),
  createCatchHandler: vi.fn().mockReturnValue(vi.fn()),
}));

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

const putFlawCalls = (fetchSpy: any) => fetchSpy.mock.calls.filter(
  (call: [string, RequestInit]) => call[1].method?.toUpperCase() === 'PUT',
);

describe('flawService', () => {
  beforeAll(() => {
    createTestingPinia();
    server.use(...handlers);
  });

  it('should get flaw', async () => {
    const flaw = await getFlaw('1');

    flaw.embargoed = false;

    expect(flaw).toBeDefined();
    expect(flaw).toHaveProperty('uuid');
    // TODO: Remove this comment when OSIDB-3451 is resolved
    // expect(ZodFlawSchema.safeParse(flaw).success).toBe(true);
  });

  it('should update flaw', async () => {
    vi.spyOn(global, 'fetch');
    await putFlaw('1', {
      ...blankFlaw(),
      title: 'Test',
    }, false);

    expect(createSuccessHandler).toHaveBeenCalled();
  });

  it('should send a slim PUT body and exclude affects from the response when slimFlawSave is enabled', async () => {
    setRuntimeFlag('slimFlawSave', true);
    const fetchSpy = vi.spyOn(global, 'fetch');
    await putFlaw('1', {
      ...blankFlaw(),
      title: 'Test',
      history: [{ pgh_label: 'update' }],
    } as ZodFlawType, false);

    const putCalls = putFlawCalls(fetchSpy);
    expect(putCalls).toHaveLength(1);

    const [url, init] = putCalls[0] as [string, RequestInit];
    expect(String(url)).toContain('exclude_fields=affects');

    const body = JSON.parse(init.body as string);
    expect(body).not.toHaveProperty('affects');
    expect(body).not.toHaveProperty('history');
  });

  it('should send the full flaw body when slimFlawSave is disabled', async () => {
    setRuntimeFlag('slimFlawSave', false);
    const fetchSpy = vi.spyOn(global, 'fetch');
    await putFlaw('1', {
      ...blankFlaw(),
      title: 'Test',
      history: [{ pgh_label: 'update' }],
    } as ZodFlawType, false);

    const putCalls = putFlawCalls(fetchSpy);
    expect(putCalls).toHaveLength(1);

    const [url, init] = putCalls[0] as [string, RequestInit];
    expect(String(url)).not.toContain('exclude_fields');

    const body = JSON.parse(init.body as string);
    expect(body).toHaveProperty('affects');
    expect(body).toHaveProperty('history');
  });
});
