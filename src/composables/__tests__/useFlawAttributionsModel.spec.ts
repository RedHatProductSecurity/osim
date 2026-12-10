import { ref } from 'vue';

import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';

import { blankFlaw, useFlaw } from '@/composables/useFlaw';
import { useFlawAttributionsModel } from '@/composables/useFlawAttributionsModel';

import {
  getFlaw,
  postFlawAcknowledgment,
  postFlawReference,
  putFlawAcknowledgment,
  putFlawReference,
} from '@/services/FlawService';
import type { ZodFlawType, ZodFlawReferenceType } from '@/types/zodFlaw';

vi.mock('@/services/FlawService');

// The post-save integration reports adopted server changes through the toast
// store, which needs an active pinia outside a component context.
createTestingPinia();

describe('useFlawAttributionsModel', () => {
  // useAttributionCollision reconciles against the useFlaw() singleton, so the
  // model must be driven through the singleton's own flaw ref like useFlawModel
  // does; a detached local ref leaves the save bound to a blank flaw uuid.
  const { flaw, resetFlaw, setFlaw } = useFlaw();
  const isSaving = ref(false);
  const afterSaveSuccess = vi.fn();

  function loadFlaw() {
    setFlaw({
      ...blankFlaw(),
      uuid: 'uuid-123',
      references: [],
      acknowledgments: [],
    } as ZodFlawType);
    // The post-save reconciliation refetches the server collections.
    vi.mocked(getFlaw).mockResolvedValue({ ...blankFlaw(), uuid: 'uuid-123' } as ZodFlawType);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetFlaw();
    loadFlaw();
  });

  it('should update a reference successfully', async () => {
    const reference: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    flaw.value.references = [reference];
    vi.mocked(putFlawReference).mockResolvedValue({
      data: { ...reference, updated_dt: '2024-01-02T00:00:00Z' },
    } as any);

    const { flawReferences, updateReference } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);

    await updateReference(reference);
    await flushPromises();

    expect(putFlawReference).toHaveBeenCalledWith('uuid-123', 'ref-123', reference);
    expect(flawReferences.value[0].updated_dt).toBe('2024-01-02T00:00:00Z');
    expect(isSaving.value).toBe(false);
  });

  it('should handle error when updating a reference', async () => {
    const reference: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com',
      embargoed: false,
      updated_dt: null,
      alerts: [] };
    vi.mocked(putFlawReference).mockRejectedValue(new Error('Failed to update'));

    const { updateReference } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);

    await expect(updateReference(reference)).rejects.toThrow('Failed to update');
    await flushPromises();

    expect(putFlawReference).toHaveBeenCalledWith('uuid-123', 'ref-123', reference);
    expect(isSaving.value).toBe(false);
  });

  it('should create a reference successfully', async () => {
    const reference: ZodFlawReferenceType = {
      uuid: '',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com',
      embargoed: false,
      updated_dt: null,
      alerts: [] };
    vi.mocked(postFlawReference).mockResolvedValue();

    const { createReference } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);

    await createReference(reference);
    await flushPromises();

    expect(postFlawReference).toHaveBeenCalledWith('uuid-123', reference);
    expect(isSaving.value).toBe(false);
  });

  it('should save references successfully', async () => {
    const references: ZodFlawReferenceType[] = [
      {
        uuid: 'ref-123',
        description: 'desc',
        type: 'ARTICLE',
        url: 'http://example.com',
        embargoed: false,
        updated_dt: null,
        alerts: [] },
      {
        uuid: '',
        description: 'desc',
        type: 'ARTICLE',
        url: 'http://example.com',
        embargoed: false,
        updated_dt: null,
        alerts: [] },
    ];
    vi.mocked(postFlawReference).mockResolvedValue(undefined as never);
    vi.mocked(putFlawReference).mockResolvedValue(undefined as never);

    const { saveReferences } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);

    await saveReferences(references);
    await flushPromises();

    expect(postFlawReference).toHaveBeenCalledWith('uuid-123', references[1]);
    // List saves reconcile conflicts themselves, so updates suppress the toast.
    expect(putFlawReference).toHaveBeenCalledWith(
      'uuid-123',
      'ref-123',
      references[0],
      { suppressConflictToast: true },
    );
    expect(isSaving.value).toBe(false);
  });

  it('should return the accepted rows, excluding edits made while the request was in flight', async () => {
    const existing: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com/sent',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    const created: ZodFlawReferenceType = {
      uuid: '',
      description: 'new',
      type: 'ARTICLE',
      url: 'http://example.com/new',
      embargoed: false,
      updated_dt: null,
      alerts: [] };
    flaw.value.references = [existing, created];
    vi.mocked(putFlawReference).mockImplementationOnce(async () => {
      // An edit lands in the live row while the update request is in flight.
      existing.url = 'http://example.com/edited-during-save';
      return { data: { ...existing, url: 'http://example.com/sent', updated_dt: '2024-01-02T00:00:00Z' } } as any;
    });
    vi.mocked(postFlawReference).mockResolvedValue({
      data: { ...created, uuid: 'ref-456', updated_dt: '2024-01-02T00:00:00Z' },
    } as any);

    const { saveReferences } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);

    const accepted = await saveReferences([existing, created]);

    expect(accepted).toEqual([
      { ...existing, url: 'http://example.com/sent', updated_dt: '2024-01-02T00:00:00Z' },
      { ...created, uuid: 'ref-456', updated_dt: '2024-01-02T00:00:00Z' },
    ]);
    expect(isSaving.value).toBe(false);
  });

  it('should save acknowledgments successfully', async () => {
    const acknowledgment = {
      uuid: 'ack-123',
      name: 'name',
      affiliation: 'affiliation',
      from_upstream: false,
      flaw: '',
      embargoed: false,
      updated_dt: null,
      alerts: [] };
    vi.mocked(postFlawAcknowledgment).mockResolvedValue(undefined as never);

    const { createAcknowledgment } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);

    await createAcknowledgment(acknowledgment);
    await flushPromises();

    expect(postFlawAcknowledgment).toHaveBeenCalledWith('uuid-123', acknowledgment);
    expect(isSaving.value).toBe(false);
  });

  it('keeps a mid-flight edit in the live row while the accepted copy holds the submitted value', async () => {
    const existing: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com/sent',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    flaw.value.references = [existing];
    vi.mocked(putFlawReference).mockImplementationOnce(async () => {
      // An edit lands in the live row while the update request is in flight.
      existing.url = 'http://example.com/edited-during-save';
      return {
        data: {
          ...existing,
          url: 'http://example.com/sent',
          updated_dt: '2024-01-02T00:00:00Z',
          alerts: ['embargoed'],
        },
      } as any;
    });
    // The integrate read reflects the submitted value, not the in-flight edit.
    vi.mocked(getFlaw).mockResolvedValue({
      ...blankFlaw(),
      uuid: 'uuid-123',
      references: [{ ...existing, url: 'http://example.com/sent', updated_dt: '2024-01-02T00:00:00Z' }],
    } as ZodFlawType);

    const { saveReferences } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);

    const accepted = await saveReferences([existing]);
    await flushPromises();

    // The live row keeps the in-flight edit while the server-managed fields
    // (updated_dt, alerts) come from the response.
    expect(flaw.value.references[0]).toMatchObject({
      url: 'http://example.com/edited-during-save',
      updated_dt: '2024-01-02T00:00:00Z',
      alerts: ['embargoed'],
    });
    // The returned accepted row still reports the value the request submitted.
    expect(accepted).toEqual([
      expect.objectContaining({ url: 'http://example.com/sent', updated_dt: '2024-01-02T00:00:00Z' }),
    ]);
    expect(isSaving.value).toBe(false);
  });

  it('adopts a newer server change to a just-saved row instead of staging a conflict', async () => {
    const loaded: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com/b',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    setFlaw({
      ...blankFlaw(),
      uuid: 'uuid-123',
      references: [loaded],
      acknowledgments: [],
    } as ZodFlawType);
    const edited = { ...loaded, url: 'http://example.com/b-edited' };
    flaw.value.references = [edited];
    const acceptedRow = { ...edited, updated_dt: '2024-01-02T00:00:00Z' };
    vi.mocked(putFlawReference).mockResolvedValue({ data: acceptedRow } as any);
    // The integrate read shows the server changed the row again after the save.
    const serverChanged = { ...acceptedRow, url: 'http://example.com/b-server', updated_dt: '2024-01-03T00:00:00Z' };
    vi.mocked(getFlaw).mockResolvedValue({
      ...blankFlaw(),
      uuid: 'uuid-123',
      references: [serverChanged],
    } as ZodFlawType);

    const { pendingAttributionConflict, saveReferences } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);
    await saveReferences([edited]);
    await flushPromises();

    // The save advanced the baseline to what it wrote, so with the live row
    // equal to the accepted row the newer server change adopts instead of
    // staging a conflict against the page-load copy.
    expect(pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references[0]).toEqual(serverChanged);
  });

  it('still stages a conflict when the row was edited after submission', async () => {
    const loaded: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com/b',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    setFlaw({
      ...blankFlaw(),
      uuid: 'uuid-123',
      references: [loaded],
      acknowledgments: [],
    } as ZodFlawType);
    const edited = { ...loaded, url: 'http://example.com/b-edited' };
    flaw.value.references = [edited];
    const acceptedRow = { ...edited, updated_dt: '2024-01-02T00:00:00Z' };
    vi.mocked(putFlawReference).mockImplementationOnce(async () => {
      // A further edit lands while the request is in flight.
      edited.url = 'http://example.com/b-edited-more';
      return { data: acceptedRow } as any;
    });
    const serverChanged = { ...acceptedRow, url: 'http://example.com/b-server', updated_dt: '2024-01-03T00:00:00Z' };
    vi.mocked(getFlaw).mockResolvedValue({
      ...blankFlaw(),
      uuid: 'uuid-123',
      references: [serverChanged],
    } as ZodFlawType);

    const { pendingAttributionConflict, saveReferences } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);
    await saveReferences([edited]);

    // The after-submission edit keeps the row dirty against the advanced
    // baseline, so the newer server change stages the collision dialog.
    expect(pendingAttributionConflict.value?.references?.conflicts).toEqual([
      expect.objectContaining({ uuid: 'ref-123' }),
    ]);
    // The staged kind leaves the local list alone: the later edit survives.
    expect(flaw.value.references[0].url).toBe('http://example.com/b-edited-more');
  });

  it('rejects a single-item save abandoned during its final write', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reference: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    flaw.value.references = [reference];
    let resolvePut!: (response: unknown) => void;
    vi.mocked(putFlawReference).mockImplementationOnce(() => new Promise((resolve) => {
      resolvePut = resolve;
    }) as any);
    vi.mocked(getFlaw).mockResolvedValue({ ...blankFlaw(), uuid: 'uuid-123' } as ZodFlawType);

    const { saveReferences } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);
    const saving = saveReferences([reference]);
    // The user navigates while the only item's PUT is still in flight: the
    // queue empties before the loop's navigation guard can rerun.
    setFlaw({ ...blankFlaw(), uuid: 'uuid-456', references: [], acknowledgments: [] } as ZodFlawType);
    resolvePut({ data: {} });

    // The abandoned save rejects instead of resolving as a success.
    await expect(saving).rejects.toThrow('the flaw changed during the save');
    await flushPromises();

    // The one write went to the flaw the save started on.
    expect(putFlawReference).toHaveBeenCalledTimes(1);
    expect(putFlawReference).toHaveBeenCalledWith(
      'uuid-123',
      'ref-123',
      expect.objectContaining({ url: 'http://example.com' }),
      { suppressConflictToast: true },
    );
    expect(afterSaveSuccess).not.toHaveBeenCalled();
    expect(isSaving.value).toBe(false);
  });

  it('still resolves a save whose same-flaw reload fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reference: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    flaw.value.references = [reference];
    vi.mocked(putFlawReference).mockResolvedValue({
      data: { ...reference, updated_dt: '2024-01-02T00:00:00Z' },
    } as any);
    // The post-save reload of the same flaw fails.
    vi.mocked(getFlaw).mockRejectedValue(new Error('reload failed'));

    const { saveReferences } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);

    const accepted = await saveReferences([reference]);
    await flushPromises();

    // The server accepted the writes; a failed same-flaw reload cannot turn
    // the completed save into a failure.
    expect(accepted).toEqual([
      expect.objectContaining({ uuid: 'ref-123', updated_dt: '2024-01-02T00:00:00Z' }),
    ]);
    expect(afterSaveSuccess).toHaveBeenCalledTimes(1);
    expect(isSaving.value).toBe(false);
  });

  it('stops saving references when the same flaw is reopened mid-save', async () => {
    const first: ZodFlawReferenceType = {
      uuid: 'ref-123',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com/first',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    const second: ZodFlawReferenceType = {
      uuid: 'ref-456',
      description: 'desc',
      type: 'ARTICLE',
      url: 'http://example.com/second',
      embargoed: false,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    flaw.value.references = [first, second];
    let resolveFirstPut!: (response: unknown) => void;
    vi.mocked(putFlawReference).mockImplementationOnce(() => new Promise((resolve) => {
      resolveFirstPut = resolve;
    }) as any);

    const { saveReferences } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);
    const saving = saveReferences([first, second]);
    // The user leaves the flaw and reopens it before the first write lands:
    // the fresh load keeps the uuid but replaces the baseline object.
    setFlaw({ ...blankFlaw(), uuid: 'uuid-123', references: [], acknowledgments: [] } as ZodFlawType);
    resolveFirstPut({ data: {} });

    // The reopened form must not receive the rows queued from the old one.
    await expect(saving).rejects.toThrow('the flaw changed during the save');
    await flushPromises();

    expect(putFlawReference).toHaveBeenCalledTimes(1);
    expect(putFlawReference).toHaveBeenCalledWith(
      'uuid-123',
      'ref-123',
      expect.objectContaining({ url: 'http://example.com/first' }),
      { suppressConflictToast: true },
    );
    expect(getFlaw).not.toHaveBeenCalled();
    expect(afterSaveSuccess).not.toHaveBeenCalled();
    expect(isSaving.value).toBe(false);
  });

  it('stops saving acknowledgments when the same flaw is reopened mid-save', async () => {
    const first = {
      uuid: 'ack-123',
      name: 'first name',
      affiliation: 'affiliation',
      from_upstream: false,
      flaw: '',
      embargoed: false,
      created_dt: null,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    const second = {
      uuid: 'ack-456',
      name: 'second name',
      affiliation: 'affiliation',
      from_upstream: false,
      flaw: '',
      embargoed: false,
      created_dt: null,
      updated_dt: '2024-01-01T00:00:00Z',
      alerts: [] };
    flaw.value.acknowledgments = [first, second];
    let resolveFirstPut!: (response: unknown) => void;
    vi.mocked(putFlawAcknowledgment).mockImplementationOnce(() => new Promise((resolve) => {
      resolveFirstPut = resolve;
    }) as any);

    const { saveAcknowledgments } = useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);
    const saving = saveAcknowledgments([first, second]);
    // The fresh load of the same flaw replaces the baseline object identity.
    setFlaw({ ...blankFlaw(), uuid: 'uuid-123', references: [], acknowledgments: [] } as ZodFlawType);
    resolveFirstPut({ data: {} });

    await expect(saving).rejects.toThrow('the flaw changed during the save');
    await flushPromises();

    expect(putFlawAcknowledgment).toHaveBeenCalledTimes(1);
    expect(getFlaw).not.toHaveBeenCalled();
    expect(afterSaveSuccess).not.toHaveBeenCalled();
    expect(isSaving.value).toBe(false);
  });
});
