import { ref } from 'vue';

import { flushPromises } from '@vue/test-utils';

import { blankFlaw, useFlaw } from '@/composables/useFlaw';
import { useFlawAttributionsModel } from '@/composables/useFlawAttributionsModel';

import { getFlaw, postFlawAcknowledgment, postFlawReference, putFlawReference } from '@/services/FlawService';
import type { ZodFlawType, ZodFlawReferenceType } from '@/types/zodFlaw';

vi.mock('@/services/FlawService');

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
});
