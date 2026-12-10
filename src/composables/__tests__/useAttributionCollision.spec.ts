import { ref } from 'vue';

import { flushPromises } from '@vue/test-utils';

import { blankFlaw, useFlaw } from '@/composables/useFlaw';
import { useFlawAttributionsModel } from '@/composables/useFlawAttributionsModel';
import {
  isAlreadyDeleted,
  isAttributionConflict,
  isMissingAttribution,
} from '@/composables/useAttributionCollision';

import type { ZodFlawAcknowledgmentType, ZodFlawReferenceType, ZodFlawType } from '@/types/zodFlaw';
import {
  deleteFlawAcknowledgment,
  deleteFlawReference,
  getFlaw,
  postFlawReference,
  putFlawAcknowledgment,
  putFlawReference,
} from '@/services/FlawService';

const mockAddToast = vi.fn();
vi.mock('@/stores/ToastStore', () => ({
  useToastStore: () => ({ addToast: mockAddToast }),
}));

vi.mock('@/services/FlawService');

function reference(overrides: Partial<ZodFlawReferenceType> = {}): ZodFlawReferenceType {
  return {
    description: 'loaded description',
    uuid: 'ref-a',
    type: 'EXTERNAL',
    url: 'https://example.com/a',
    embargoed: false,
    updated_dt: '2024-01-01T00:00:00Z',
    alerts: [],
    ...overrides,
  };
}

function acknowledgment(overrides: Partial<ZodFlawAcknowledgmentType> = {}): ZodFlawAcknowledgmentType {
  return {
    name: 'loaded name',
    affiliation: 'loaded affiliation',
    from_upstream: false,
    flaw: '',
    uuid: 'ack-1',
    embargoed: false,
    created_dt: null,
    updated_dt: '2024-01-01T00:00:00Z',
    alerts: [],
    ...overrides,
  };
}

function serverFlaw(collections: Pick<ZodFlawType, 'acknowledgments' | 'references'>): ZodFlawType {
  return {
    ...blankFlaw(),
    uuid: 'flaw-1',
    references: collections.references,
    acknowledgments: collections.acknowledgments,
  };
}

describe('useAttributionCollision', () => {
  const { flaw, initialFlaw, isFlawUpdated, resetFlaw, setFlaw } = useFlaw();
  const isSaving = ref(false);
  const afterSaveSuccess = vi.fn();

  function loadFlaw(references: ZodFlawReferenceType[], acknowledgments: ZodFlawAcknowledgmentType[] = []) {
    setFlaw(serverFlaw({ references, acknowledgments }));
  }

  function mountModel() {
    return useFlawAttributionsModel(flaw, isSaving, afterSaveSuccess);
  }

  /** Loads one reference, edits it, and saves into a 409 with a conflicting server copy. */
  async function stageReferenceConflict() {
    const loaded = reference();
    loadFlaw([loaded]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    const added = reference({ uuid: '', url: 'https://example.com/added', updated_dt: null });
    flaw.value.references = [edited, added];

    const serverCopy = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 409 } });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [serverCopy], acknowledgments: [] }));

    await expect(model.saveReferences([edited, added])).rejects.toMatchObject({ response: { status: 409 } });
    return { model, edited, added, serverCopy };
  }

  /** Saves [A, B] where A's write 409s and the reload stages a conflict on B only. */
  async function stageConflictOnSecondRow(serverA: ZodFlawReferenceType) {
    const loadedA = reference();
    const loadedB = reference({ uuid: 'ref-b', url: 'https://example.com/b' });
    loadFlaw([loadedA, loadedB]);
    const model = mountModel();
    const editedA = reference({ url: 'https://example.com/a-edited' });
    const editedB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited' });
    flaw.value.references = [editedA, editedB];

    // The stale concurrency token fails A's write, but the reload shows the
    // server left A alone and instead edited ref-b, which the form also
    // edited: the dialog shows B, not A.
    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 409 } });
    const serverB = reference({ uuid: 'ref-b', url: 'https://example.com/b-server', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [serverA, serverB], acknowledgments: [] }));

    await expect(model.saveReferences([editedA, editedB])).rejects.toMatchObject({ response: { status: 409 } });
    return { editedA, editedB, model, serverB };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetFlaw();
    isSaving.value = false;
  });

  it('does not report the items the user just saved as adopted server updates', async () => {
    loadFlaw([reference()]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    flaw.value.references = [edited];

    vi.mocked(putFlawReference).mockResolvedValue({
      data: { ...edited, updated_dt: '2024-06-02T00:00:00Z' },
    } as any);
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({
      references: [reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' })],
      acknowledgments: [],
    }));

    await model.saveReferences([edited]);
    await flushPromises();

    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-a',
      expect.objectContaining({ url: 'https://example.com/a-edited' }),
      { suppressConflictToast: true },
    );
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(isSaving.value).toBe(false);
    expect(afterSaveSuccess).toHaveBeenCalledTimes(1);
    // The server did not change anything the user cannot see: a "took server
    // updates" toast naming the user's own edit would be wrong.
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('no longer counts saved references as dirty after a save with no server-side changes', async () => {
    loadFlaw([reference()]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    flaw.value.references = [edited];
    expect(isFlawUpdated.value).toBe(true);

    vi.mocked(putFlawReference).mockResolvedValue({
      data: { ...edited, updated_dt: '2024-06-02T00:00:00Z' },
    } as any);
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({
      references: [reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' })],
      acknowledgments: [],
    }));

    await model.saveReferences([edited]);
    await flushPromises();

    // The just-saved values converged with the server, so the baseline
    // advanced and the save no longer counts as dirty work.
    expect(isFlawUpdated.value).toBe(false);
    expect(model.pendingAttributionConflict.value).toBeNull();
  });

  it('keeps uuid-less new references dirty after a save', async () => {
    loadFlaw([]);
    const model = mountModel();
    const added = reference({ uuid: '', url: 'https://example.com/added', updated_dt: null });
    flaw.value.references = [added];

    // The create did not hand back a server identity, so the item stays
    // genuinely unsaved local work.
    vi.mocked(postFlawReference).mockResolvedValue(undefined as never);
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [], acknowledgments: [] }));

    await model.saveReferences([added]);
    await flushPromises();

    expect(isFlawUpdated.value).toBe(true);
  });

  it('retries the interrupted save against the reloaded server state', async () => {
    loadFlaw([reference()]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    const added = reference({ uuid: '', url: 'https://example.com/added', updated_dt: null });
    flaw.value.references = [edited, added];

    vi.mocked(putFlawReference)
      .mockRejectedValueOnce({ response: { status: 409 } })
      .mockResolvedValue({ data: { ...edited, updated_dt: '2024-06-02T00:00:00Z' } } as any);
    vi.mocked(postFlawReference).mockResolvedValue({
      data: { ...added, uuid: 'ref-b', updated_dt: '2024-06-02T00:00:00Z' },
    } as any);
    // The reload shows the server only bumped the concurrency token; the
    // second fetch reflects the state after the retried save.
    vi.mocked(getFlaw)
      .mockResolvedValueOnce(serverFlaw({
        references: [reference({ updated_dt: '2024-06-01T00:00:00Z' })],
        acknowledgments: [],
      }))
      .mockResolvedValueOnce(serverFlaw({
        references: [
          reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' }),
          reference({ uuid: 'ref-b', url: 'https://example.com/added', updated_dt: '2024-06-02T00:00:00Z' }),
        ],
        acknowledgments: [],
      }));

    await model.saveReferences([edited, added]);
    await flushPromises();

    expect(putFlawReference).toHaveBeenNthCalledWith(
      1, 'flaw-1', 'ref-a', edited, { suppressConflictToast: true },
    );
    expect(putFlawReference).toHaveBeenNthCalledWith(
      2,
      'flaw-1',
      'ref-a',
      expect.objectContaining({ url: 'https://example.com/a-edited', updated_dt: '2024-06-01T00:00:00Z' }),
      undefined,
    );
    expect(postFlawReference).toHaveBeenCalledWith('flaw-1', expect.objectContaining({ url: 'https://example.com/added' }));
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(isSaving.value).toBe(false);
    expect(afterSaveSuccess).toHaveBeenCalledTimes(1);
  });

  it('stages a both-side conflict for the collision dialog and keeps the list dirty', async () => {
    const { added, edited, model } = await stageReferenceConflict();

    expect(postFlawReference).not.toHaveBeenCalled();
    expect(model.pendingAttributionConflict.value?.references?.conflicts).toEqual([
      expect.objectContaining({ kind: 'reference', uuid: 'ref-a' }),
    ]);
    expect(flaw.value.references).toEqual([edited, added]);
    expect(isSaving.value).toBe(false);
    expect(afterSaveSuccess).not.toHaveBeenCalled();
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('saves the kept local item with the server concurrency token', async () => {
    const { added, edited, model, serverCopy } = await stageReferenceConflict();

    vi.mocked(putFlawReference).mockClear();
    vi.mocked(putFlawReference).mockResolvedValue({
      data: { ...edited, updated_dt: '2024-06-02T00:00:00Z' },
    } as any);
    // The confirmation resumes the interrupted save of the new item.
    vi.mocked(postFlawReference).mockResolvedValue({
      data: { ...added, uuid: 'ref-b', updated_dt: '2024-06-02T00:00:00Z' },
    } as any);
    const resaved = reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' });
    const resumed = reference({ uuid: 'ref-b', url: 'https://example.com/added', updated_dt: '2024-06-02T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [resaved, resumed], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-a': 'mine' });
    await flushPromises();

    expect(putFlawReference).toHaveBeenCalledTimes(1);
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-a',
      expect.objectContaining({ url: 'https://example.com/a-edited', updated_dt: '2024-06-01T00:00:00Z' }),
      undefined,
    );
    // The new item the conflict interrupted is written by the resumed save.
    expect(postFlawReference).toHaveBeenCalledWith('flaw-1', expect.objectContaining({ url: 'https://example.com/added' }));
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references[0]).toMatchObject({ url: 'https://example.com/a-edited' });
    expect(flaw.value.references[1]).toMatchObject({ url: 'https://example.com/added', uuid: 'ref-b' });
    // The post-resolution baseline equals the final re-fetched server state,
    // not the conflict-time copy the resolution was picked against.
    expect(initialFlaw.value.references).toEqual([resaved, resumed]);
    expect(serverCopy.updated_dt).toBe('2024-06-01T00:00:00Z');
  });

  it('adopts the server copy of a resolved conflict without re-saving it', async () => {
    const { model, serverCopy } = await stageReferenceConflict();

    vi.mocked(putFlawReference).mockClear();
    // The confirmation resumes the interrupted save; the create hands back no
    // identity, so the item stays local-new rather than half-saved.
    vi.mocked(postFlawReference).mockResolvedValue(undefined as never);
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [serverCopy], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-a': 'server' });
    await flushPromises();

    expect(putFlawReference).not.toHaveBeenCalled();
    expect(postFlawReference).toHaveBeenCalledWith('flaw-1', expect.objectContaining({ url: 'https://example.com/added' }));
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references[0]).toEqual(serverCopy);
    expect(initialFlaw.value.references).toEqual([serverCopy]);
  });

  it('re-creates a server-removed item the user keeps', async () => {
    const loaded = reference();
    loadFlaw([loaded]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    flaw.value.references = [edited];

    // The server dropped the reference: the update fails with a 404.
    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 404 } });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [], acknowledgments: [] }));
    await expect(model.saveReferences([edited])).rejects.toMatchObject({ response: { status: 404 } });
    expect(model.pendingAttributionConflict.value?.references?.conflicts).toEqual([
      expect.objectContaining({ uuid: 'ref-a', server: 'Removed' }),
    ]);

    vi.mocked(postFlawReference).mockResolvedValue({
      data: { ...edited, uuid: 'ref-new', updated_dt: '2024-06-02T00:00:00Z' },
    } as any);
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({
      references: [reference({ uuid: 'ref-new', url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' })],
      acknowledgments: [],
    }));

    await model.applyAttributionResolution({ 'reference:ref-a': 'mine' });
    await flushPromises();

    expect(postFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      expect.objectContaining({ url: 'https://example.com/a-edited', uuid: '', updated_dt: null }),
    );
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references[0]).toMatchObject({ uuid: 'ref-new', url: 'https://example.com/a-edited' });
  });

  it('drops a server-removed item the user gives up', async () => {
    const loaded = reference();
    loadFlaw([loaded]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    flaw.value.references = [edited];

    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 404 } });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [], acknowledgments: [] }));
    await expect(model.saveReferences([edited])).rejects.toMatchObject({ response: { status: 404 } });

    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-a': 'server' });
    await flushPromises();

    expect(putFlawReference).toHaveBeenCalledTimes(1);
    expect(postFlawReference).not.toHaveBeenCalled();
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references).toEqual([]);
    expect(initialFlaw.value.references).toEqual([]);
  });

  it('stages a delete-versus-edit conflict with the local side shown as Removed', () => {
    const loadedSecond = reference({ uuid: 'ref-b', url: 'https://example.com/b' });
    loadFlaw([reference(), loadedSecond]);
    const model = mountModel();
    // The form deleted ref-b locally while the server edited it.
    flaw.value.references = [reference()];
    const serverEdited = reference({
      uuid: 'ref-b',
      url: 'https://example.com/b-server',
      updated_dt: '2024-06-01T00:00:00Z',
    });

    model.mergeServerAttributions({ references: [reference(), serverEdited], acknowledgments: [] });

    expect(model.pendingAttributionConflict.value?.references?.conflicts).toEqual([{
      itemLabel: 'https://example.com/b',
      kind: 'reference',
      mine: 'Removed',
      server: 'Link URL: https://example.com/b-server',
      uuid: 'ref-b',
    }]);
    expect(model.pendingAttributionConflict.value?.references?.conflictedRows).toEqual([
      { kind: 'reference', mine: null, server: serverEdited, uuid: 'ref-b' },
    ]);
    // The staged kind leaves both the local list and the baseline alone.
    expect(flaw.value.references).toEqual([reference()]);
    expect(initialFlaw.value.references).toEqual([reference(), loadedSecond]);
  });

  it('keeps a local deletion silent when the server copy is unchanged', () => {
    loadFlaw([reference(), reference({ uuid: 'ref-b', url: 'https://example.com/b' })]);
    const model = mountModel();
    flaw.value.references = [reference()];

    // Only the concurrency token moved: the editable fields are unchanged.
    model.mergeServerAttributions({
      references: [reference(), reference({ uuid: 'ref-b', url: 'https://example.com/b', updated_dt: '2024-06-01T00:00:00Z' })],
      acknowledgments: [],
    });

    expect(model.pendingAttributionConflict.value).toBeNull();
    // The deletion stays authoritative: the merge must not resurrect the item.
    expect(flaw.value.references).toEqual([reference()]);
    expect(mockAddToast).not.toHaveBeenCalled();
    // The deletion is still unsaved work, not something the merge swallowed.
    expect(isFlawUpdated.value).toBe(true);
  });

  it('resurrects the server-edited item when the user keeps the server side', async () => {
    loadFlaw([reference(), reference({ uuid: 'ref-b', url: 'https://example.com/b' })]);
    const model = mountModel();
    flaw.value.references = [reference()];
    const serverEdited = reference({
      uuid: 'ref-b',
      url: 'https://example.com/b-server',
      updated_dt: '2024-06-01T00:00:00Z',
    });
    model.mergeServerAttributions({ references: [reference(), serverEdited], acknowledgments: [] });

    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [reference(), serverEdited], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-b': 'server' });
    await flushPromises();

    expect(deleteFlawReference).not.toHaveBeenCalled();
    expect(putFlawReference).not.toHaveBeenCalled();
    expect(flaw.value.references).toEqual([reference(), serverEdited]);
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(isFlawUpdated.value).toBe(false);
  });

  it('deletes the server-edited item the user keeps removed', async () => {
    loadFlaw([reference(), reference({ uuid: 'ref-b', url: 'https://example.com/b' })]);
    const model = mountModel();
    flaw.value.references = [reference()];
    const serverEdited = reference({
      uuid: 'ref-b',
      url: 'https://example.com/b-server',
      updated_dt: '2024-06-01T00:00:00Z',
    });
    model.mergeServerAttributions({ references: [reference(), serverEdited], acknowledgments: [] });

    vi.mocked(deleteFlawReference).mockResolvedValue({} as any);
    // The fresh fetch reflects the completed deletion.
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [reference()], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-b': 'mine' });
    await flushPromises();

    expect(deleteFlawReference).toHaveBeenCalledWith('flaw-1', 'ref-b', { suppressErrorToast: true });
    expect(flaw.value.references).toEqual([reference()]);
    expect(initialFlaw.value.references).toEqual([reference()]);
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(isFlawUpdated.value).toBe(false);
  });

  it('resumes the items a confirmed conflict interrupted', async () => {
    const loadedA = reference();
    const loadedB = reference({ uuid: 'ref-b', url: 'https://example.com/b' });
    loadFlaw([loadedA, loadedB]);
    const model = mountModel();
    const editedA = reference({ url: 'https://example.com/a-edited' });
    const editedB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited' });
    flaw.value.references = [editedA, editedB];

    // The first write conflicts; the second item is never reached.
    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 409 } });
    // The reload shows the server edited ref-a but left ref-b alone.
    const serverA = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [serverA, loadedB], acknowledgments: [] }));
    await expect(model.saveReferences([editedA, editedB])).rejects.toMatchObject({ response: { status: 409 } });
    expect(model.pendingAttributionConflict.value?.references?.conflicts).toHaveLength(1);

    vi.mocked(putFlawReference).mockClear();
    vi.mocked(putFlawReference).mockResolvedValue({ data: {} } as any);
    const finalA = reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' });
    const finalB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited', updated_dt: '2024-06-02T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [finalA, finalB], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-a': 'mine' });
    await flushPromises();

    // The kept conflict item is saved with the server concurrency token...
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-a',
      expect.objectContaining({ url: 'https://example.com/a-edited', updated_dt: '2024-06-01T00:00:00Z' }),
      undefined,
    );
    // ...and the item the conflict interrupted is written by the resumed save,
    // stamped with the server token from the conflict-time read.
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-b',
      expect.objectContaining({ url: 'https://example.com/b-edited', updated_dt: '2024-01-01T00:00:00Z' }),
      { suppressConflictToast: true },
    );
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references).toEqual([finalA, finalB]);
    expect(initialFlaw.value.references).toEqual([finalA, finalB]);
  });

  it('re-stages a conflict hit while resuming the interrupted items', async () => {
    const loadedA = reference();
    const loadedB = reference({ uuid: 'ref-b', url: 'https://example.com/b' });
    loadFlaw([loadedA, loadedB]);
    const model = mountModel();
    const editedA = reference({ url: 'https://example.com/a-edited' });
    const editedB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited' });
    flaw.value.references = [editedA, editedB];

    vi.mocked(putFlawReference)
      .mockRejectedValueOnce({ response: { status: 409 } })
      .mockResolvedValueOnce({ data: {} } as any)
      .mockRejectedValueOnce({ response: { status: 409 } });
    const serverA = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [serverA, loadedB], acknowledgments: [] }));
    await expect(model.saveReferences([editedA, editedB])).rejects.toMatchObject({ response: { status: 409 } });

    // While the confirmation was running, the server also edited ref-b: the
    // resumed write for it hits its own conflict and re-stages the dialog.
    const serverB = reference({ uuid: 'ref-b', url: 'https://example.com/b-server', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [serverA, serverB], acknowledgments: [] }));
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [serverA, serverB], acknowledgments: [] }));

    await expect(model.applyAttributionResolution({ 'reference:ref-a': 'mine' }))
      .rejects.toMatchObject({ response: { status: 409 } });

    expect(model.pendingAttributionConflict.value?.references?.conflicts).toEqual([
      expect.objectContaining({ kind: 'reference', uuid: 'ref-b' }),
    ]);
    expect(putFlawReference).toHaveBeenCalledTimes(3);
    // The interrupted save stays incomplete: ref-b is still unwritten.
    expect(flaw.value.references[1]).toMatchObject({ url: 'https://example.com/b-edited' });
  });

  it('re-stages a failed resolution against the fresh server values', async () => {
    const { added, model } = await stageReferenceConflict();

    // The confirm write hits its own stale token...
    vi.mocked(putFlawReference).mockClear();
    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 409 } });
    // ...and the reload shows the server moved again while the write was failing.
    const fresherCopy = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-03T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [fresherCopy], acknowledgments: [] }));

    await expect(model.applyAttributionResolution({ 'reference:ref-a': 'mine' }))
      .rejects.toMatchObject({ response: { status: 409 } });

    // The dialog stays open, re-staged against the fresh server copy instead
    // of the stale one the failed write carried.
    expect(model.pendingAttributionConflict.value?.references?.conflictedRows[0]?.server)
      .toMatchObject({ updated_dt: '2024-06-03T00:00:00Z' });

    vi.mocked(putFlawReference).mockResolvedValue({ data: {} } as any);
    // The retried resolution resumes the interrupted create of the new item.
    vi.mocked(postFlawReference).mockResolvedValue({
      data: { ...added, uuid: 'ref-b', updated_dt: '2024-06-04T00:00:00Z' },
    } as any);
    // The fresh read reflects the state after the retried save.
    const resumed = reference({ uuid: 'ref-b', url: 'https://example.com/added', updated_dt: '2024-06-04T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [fresherCopy, resumed], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-a': 'mine' });
    await flushPromises();

    // The retry confirms against the fresh token instead of replaying the
    // stale one and failing again.
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-a',
      expect.objectContaining({ url: 'https://example.com/a-edited', updated_dt: '2024-06-03T00:00:00Z' }),
      undefined,
    );
    // The residual item the failed confirmation left in the queue is written
    // by the retried resolution.
    expect(postFlawReference).toHaveBeenCalledWith('flaw-1', expect.objectContaining({ url: 'https://example.com/added' }));
    expect(model.pendingAttributionConflict.value).toBeNull();
  });

  it('does not duplicate adopted server additions when a confirmation is retried', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    loadFlaw([reference()]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    flaw.value.references = [edited];
    const serverCopy = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });
    const added = reference({ uuid: 'ref-c', url: 'https://example.com/c', updated_dt: '2024-06-01T00:00:00Z' });
    // The server edited ref-a (a conflict) and added ref-c (an adoption).
    model.mergeServerAttributions({ references: [serverCopy, added], acknowledgments: [] });
    expect(model.pendingAttributionConflict.value).not.toBeNull();

    // The confirm keeps ref-a and fails its write; the re-stage reload fails
    // too, so the same pending result must survive the retry.
    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 409 } });
    vi.mocked(getFlaw).mockRejectedValueOnce(new Error('reload failed'));
    await expect(model.applyAttributionResolution({ 'reference:ref-a': 'mine' }))
      .rejects.toMatchObject({ response: { status: 409 } });
    // The first confirmation already folded the server addition into the list.
    expect(flaw.value.references).toEqual([
      expect.objectContaining({ uuid: 'ref-a', url: 'https://example.com/a-edited' }),
      expect.objectContaining({ uuid: 'ref-c' }),
    ]);

    vi.mocked(putFlawReference).mockResolvedValue({ data: {} } as any);
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [serverCopy, added], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-a': 'mine' });
    await flushPromises();

    expect(flaw.value.references.filter(item => item.uuid === 'ref-c')).toHaveLength(1);
    expect(flaw.value.references).toHaveLength(2);
    expect(model.pendingAttributionConflict.value).toBeNull();
  });

  it('stops saving references when the user navigates to another flaw mid-save', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    loadFlaw([reference(), reference({ uuid: 'ref-b', url: 'https://example.com/b' })]);
    const model = mountModel();
    const first = reference({ url: 'https://example.com/a-edited' });
    const second = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited' });
    flaw.value.references = [first, second];

    let resolveFirstPut!: (response: unknown) => void;
    vi.mocked(putFlawReference).mockImplementationOnce(() => new Promise((resolve) => {
      resolveFirstPut = resolve;
    }) as any);

    const saving = model.saveReferences([first, second]);
    // The user navigates while the first PUT is still in flight.
    setFlaw({ ...serverFlaw({ references: [], acknowledgments: [] }), uuid: 'flaw-2' });
    resolveFirstPut({ data: {} });
    // The abandoned save rejects instead of resolving as a success.
    await expect(saving).rejects.toThrow('the flaw changed during the save');
    await flushPromises();

    // Only the item saved before the navigation was written, and it went to
    // the flaw the save started on.
    expect(putFlawReference).toHaveBeenCalledTimes(1);
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-a',
      expect.objectContaining({ url: 'https://example.com/a-edited' }),
      { suppressConflictToast: true },
    );
    expect(getFlaw).not.toHaveBeenCalledWith('flaw-2', true);
    expect(isSaving.value).toBe(false);
    // An abandoned, partial save must not run the success callback.
    expect(afterSaveSuccess).not.toHaveBeenCalled();
  });

  it('ignores a dialog resolution after the user navigated to another flaw', async () => {
    const { model } = await stageReferenceConflict();
    setFlaw({ ...serverFlaw({ references: [], acknowledgments: [] }), uuid: 'flaw-2' });

    vi.mocked(putFlawReference).mockClear();
    await model.applyAttributionResolution({ 'reference:ref-a': 'mine' });

    expect(putFlawReference).not.toHaveBeenCalled();
    expect(postFlawReference).not.toHaveBeenCalled();
    expect(deleteFlawReference).not.toHaveBeenCalled();
    // The staged conflict survives for the flaw it belongs to.
    expect(model.pendingAttributionConflict.value).not.toBeNull();
    expect(isSaving.value).toBe(false);
  });

  it('drops a post-save integration read that a same-flaw reopen outlived', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    loadFlaw([reference()]);
    const model = mountModel();
    let resolveGet!: (serverFlaw: ZodFlawType) => void;
    vi.mocked(getFlaw).mockImplementationOnce(() => new Promise<ZodFlawType>((resolve) => {
      resolveGet = resolve;
    }) as any);

    const integrating = model.integrateServerAttributions();
    // The user leaves the flaw and comes back before the response lands: the
    // reopened form keeps the same uuid but a fresh load replaced its
    // baseline object.
    setFlaw(serverFlaw({ references: [reference()], acknowledgments: [] }));
    resolveGet(serverFlaw({
      references: [reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' })],
      acknowledgments: [],
    }));

    await integrating;
    await flushPromises();

    // The stale snapshot never merged: the reloaded form keeps its freshly
    // loaded row and baseline, with no adoption toast.
    expect(flaw.value.uuid).toBe('flaw-1');
    expect(flaw.value.references).toEqual([reference()]);
    expect(initialFlaw.value.references).toEqual([reference()]);
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('drops a post-save integration read that navigation to another flaw outlived', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    loadFlaw([reference()]);
    const model = mountModel();
    let resolveGet!: (serverFlaw: ZodFlawType) => void;
    vi.mocked(getFlaw).mockImplementationOnce(() => new Promise<ZodFlawType>((resolve) => {
      resolveGet = resolve;
    }) as any);

    const integrating = model.integrateServerAttributions();
    // The user opens another flaw before the response lands.
    setFlaw({ ...serverFlaw({ references: [], acknowledgments: [] }), uuid: 'flaw-2' });
    resolveGet(serverFlaw({
      references: [reference({ url: 'https://example.com/a-fresher', updated_dt: '2024-06-01T00:00:00Z' })],
      acknowledgments: [],
    }));

    await integrating;
    await flushPromises();

    expect(flaw.value.uuid).toBe('flaw-2');
    expect(flaw.value.references).toEqual([]);
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('folds server additions, updates, and removals into the model and baselines them', () => {
    loadFlaw(
      [reference(), reference({ uuid: 'ref-b', url: 'https://example.com/b' })],
      [acknowledgment()],
    );
    const model = mountModel();

    const serverReference = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });
    const addedReference = reference({ uuid: 'ref-c', url: 'https://example.com/c' });
    const serverAcknowledgment = acknowledgment({ name: 'server name', updated_dt: '2024-06-01T00:00:00Z' });

    model.mergeServerAttributions({
      references: [serverReference, addedReference],
      acknowledgments: [serverAcknowledgment],
    });

    expect(flaw.value.references).toEqual([serverReference, addedReference]);
    expect(flaw.value.acknowledgments).toEqual([serverAcknowledgment]);
    expect(initialFlaw.value.references).toEqual([serverReference, addedReference]);
    expect(isFlawUpdated.value).toBe(false);
    expect(mockAddToast).toHaveBeenCalledWith({
      title: 'Flaw saved with newer changes',
      body: 'Kept your edits and took server updates for '
      + 'https://example.com/a-server, https://example.com/c, server name.',
      css: 'info',
    });
  });

  it('drops items the server removed while the form left them alone', () => {
    loadFlaw([reference(), reference({ uuid: 'ref-b', url: 'https://example.com/b' })]);
    const model = mountModel();
    const kept = reference({ uuid: 'ref-b', url: 'https://example.com/b' });

    model.mergeServerAttributions({ references: [kept], acknowledgments: [] });

    expect(flaw.value.references).toEqual([kept]);
    expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.stringContaining('https://example.com/a'),
    }));
  });

  it('stages a both-side conflict from a merge without touching the local list', () => {
    loadFlaw([reference()]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    flaw.value.references = [edited];
    const serverCopy = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });

    model.mergeServerAttributions({ references: [serverCopy], acknowledgments: [] });

    expect(model.pendingAttributionConflict.value?.references?.conflicts).toHaveLength(1);
    expect(flaw.value.references).toEqual([edited]);
    // Staging must not advance the baseline: a canceled dialog has to be able
    // to re-detect the conflict on the next save.
    expect(initialFlaw.value.references).toEqual([reference()]);
    expect(isFlawUpdated.value).toBe(true);
  });

  it('re-stages a canceled conflict on the next save', async () => {
    loadFlaw([reference()]);
    const model = mountModel();
    const pendingConflict = model.pendingAttributionConflict;
    const edited = reference({ url: 'https://example.com/a-edited' });
    flaw.value.references = [edited];
    const serverCopy = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });
    model.mergeServerAttributions({ references: [serverCopy], acknowledgments: [] });
    expect(pendingConflict.value).not.toBeNull();
    // The user dismisses the dialog without choosing anything.
    pendingConflict.value = null;

    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 409 } });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [serverCopy], acknowledgments: [] }));

    await expect(model.saveReferences([edited])).rejects.toMatchObject({ response: { status: 409 } });

    expect(model.pendingAttributionConflict.value?.references?.conflicts).toEqual([
      expect.objectContaining({ kind: 'reference', uuid: 'ref-a' }),
    ]);
    expect(flaw.value.references).toEqual([edited]);
    // The page-load baseline survived staging and cancellation, so the save
    // re-detected the conflict instead of silently swallowing it.
    expect(initialFlaw.value.references).toEqual([reference()]);
  });

  it('treats a 404 delete as already gone and clears the item', async () => {
    loadFlaw([reference()]);
    const model = mountModel();
    vi.mocked(deleteFlawReference).mockRejectedValueOnce({ response: { status: 404, data: 'Not found.' } });

    await model.deleteReference('ref-a');

    expect(flaw.value.references).toEqual([]);
    expect(afterSaveSuccess).toHaveBeenCalledTimes(1);
    expect(mockAddToast).not.toHaveBeenCalled();
    expect(isSaving.value).toBe(false);
  });

  it('treats a "does not exist" delete error as already gone', async () => {
    loadFlaw([], [acknowledgment()]);
    const model = mountModel();
    vi.mocked(deleteFlawAcknowledgment).mockRejectedValueOnce({
      response: { status: 400, data: { detail: 'Acknowledgment does not exist.' } },
    });

    await model.deleteAcknowledgment('ack-1');

    expect(flaw.value.acknowledgments).toEqual([]);
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('baselines a confirmed reference removal while other items remain in the baseline', async () => {
    // The baseline update clones the remaining items out of the readonly
    // initialFlaw collection; the clone must not choke on the Vue proxies.
    const remaining = reference({ uuid: 'ref-b', url: 'https://example.com/b' });
    loadFlaw([reference(), remaining]);
    const model = mountModel();
    vi.mocked(deleteFlawReference).mockRejectedValueOnce({ response: { status: 404, data: 'Not found.' } });

    await model.deleteReference('ref-a');

    expect(flaw.value.references).toEqual([remaining]);
    expect(initialFlaw.value.references).toEqual([remaining]);
    expect(isSaving.value).toBe(false);
  });

  it('baselines a confirmed acknowledgment removal while other items remain in the baseline', async () => {
    const remaining = acknowledgment({ uuid: 'ack-2', name: 'second name' });
    loadFlaw([], [acknowledgment(), remaining]);
    const model = mountModel();
    vi.mocked(deleteFlawAcknowledgment).mockRejectedValueOnce({
      response: { status: 400, data: { detail: 'Acknowledgment does not exist.' } },
    });

    await model.deleteAcknowledgment('ack-1');

    expect(flaw.value.acknowledgments).toEqual([remaining]);
    expect(initialFlaw.value.acknowledgments).toEqual([remaining]);
  });

  it('toasts and rethrows other delete errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    loadFlaw([reference()]);
    const model = mountModel();
    vi.mocked(deleteFlawReference).mockRejectedValueOnce({ response: { status: 500, data: 'boom' } });

    await expect(model.deleteReference('ref-a')).rejects.toMatchObject({ response: { status: 500 } });

    expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Error deleting Reference:' }));
    expect(flaw.value.references).toHaveLength(1);
    expect(isSaving.value).toBe(false);
  });

  it('toasts and rethrows when the conflict reload fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    loadFlaw([reference()]);
    const model = mountModel();
    const edited = reference({ url: 'https://example.com/a-edited' });
    flaw.value.references = [edited];

    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 409 } });
    vi.mocked(getFlaw).mockRejectedValueOnce(new Error('reload failed'));

    await expect(model.saveReferences([edited])).rejects.toMatchObject({ response: { status: 409 } });

    expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Mid-air collision detected' }));
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(afterSaveSuccess).not.toHaveBeenCalled();
  });

  it('writes the residual item behind a re-staged conflict without replaying the settled one', async () => {
    const loadedA = reference();
    const loadedB = reference({ uuid: 'ref-b', url: 'https://example.com/b' });
    const loadedC = reference({ uuid: 'ref-c', url: 'https://example.com/c' });
    loadFlaw([loadedA, loadedB, loadedC]);
    const model = mountModel();
    const editedA = reference({ url: 'https://example.com/a-edited' });
    const editedB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited' });
    const editedC = reference({ uuid: 'ref-c', url: 'https://example.com/c-edited' });
    flaw.value.references = [editedA, editedB, editedC];

    // The save of [A, B, C] conflicts on A; B and C queue as its residual.
    vi.mocked(putFlawReference)
      .mockRejectedValueOnce({ response: { status: 409 } }) // A, the interrupted save
      .mockResolvedValueOnce({ data: {} } as any) // A, the first confirmation
      .mockRejectedValueOnce({ response: { status: 409 } }) // B, the resumed write
      .mockResolvedValueOnce({ data: {} } as any) // B, the second confirmation
      .mockResolvedValue({ data: {} } as any); // C, the residual write
    const serverA = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({
      references: [serverA, loadedB, loadedC],
      acknowledgments: [],
    }));
    await expect(model.saveReferences([editedA, editedB, editedC]))
      .rejects.toMatchObject({ response: { status: 409 } });
    expect(model.pendingAttributionConflict.value?.references?.conflicts).toEqual([
      expect.objectContaining({ kind: 'reference', uuid: 'ref-a' }),
    ]);

    // Confirming A resumes the queue; B's write hits its own 409 and the
    // dialog re-stages with C still queued behind it.
    const serverB = reference({ uuid: 'ref-b', url: 'https://example.com/b-server', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(getFlaw)
      .mockResolvedValueOnce(serverFlaw({ references: [serverA, serverB, loadedC], acknowledgments: [] }))
      .mockResolvedValueOnce(serverFlaw({ references: [serverA, serverB, loadedC], acknowledgments: [] }));
    await expect(model.applyAttributionResolution({ 'reference:ref-a': 'mine' }))
      .rejects.toMatchObject({ response: { status: 409 } });
    expect(model.pendingAttributionConflict.value?.references?.conflicts).toEqual([
      expect.objectContaining({ kind: 'reference', uuid: 'ref-b' }),
    ]);

    const finalA = reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' });
    const finalB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited', updated_dt: '2024-06-02T00:00:00Z' });
    const finalC = reference({ uuid: 'ref-c', url: 'https://example.com/c-edited', updated_dt: '2024-06-02T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [finalA, finalB, finalC], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-b': 'mine' });
    await flushPromises();

    // The residual item the re-staged dialog preserved is written, stamped
    // with the server token its snapshot paired with.
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-c',
      expect.objectContaining({ url: 'https://example.com/c-edited', updated_dt: '2024-01-01T00:00:00Z' }),
      { suppressConflictToast: true },
    );
    // A and B were each written exactly twice (their interrupted save and
    // their confirmation): the settled row is never replayed afterwards.
    const putTargets = vi.mocked(putFlawReference).mock.calls.map(call => call[1]);
    expect(putTargets.filter(uuid => uuid === 'ref-a')).toHaveLength(2);
    expect(putTargets.filter(uuid => uuid === 'ref-b')).toHaveLength(2);
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references).toEqual([finalA, finalB, finalC]);
    expect(isSaving.value).toBe(false);
  });

  it('skips the residual write for a converged row and writes the current values for a diverged one', async () => {
    const loadedA = reference();
    const loadedB = reference({ uuid: 'ref-b', url: 'https://example.com/b' });
    const loadedC = reference({ uuid: 'ref-c', url: 'https://example.com/c' });
    loadFlaw([loadedA, loadedB, loadedC]);
    const model = mountModel();
    const editedA = reference({ url: 'https://example.com/a-edited' });
    const editedB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited' });
    const editedC = reference({ uuid: 'ref-c', url: 'https://example.com/c-edited' });
    flaw.value.references = [editedA, editedB, editedC];

    // The server wrote ref-b to the same value the user did and only moved
    // ref-c's concurrency token: neither is a conflict.
    const serverA = reference({ url: 'https://example.com/a-server', updated_dt: '2024-06-01T00:00:00Z' });
    const serverB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited', updated_dt: '2024-06-01T00:00:00Z' });
    const serverC = reference({ uuid: 'ref-c', url: 'https://example.com/c', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(putFlawReference).mockRejectedValueOnce({ response: { status: 409 } });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({
      references: [serverA, serverB, serverC],
      acknowledgments: [],
    }));
    await expect(model.saveReferences([editedA, editedB, editedC]))
      .rejects.toMatchObject({ response: { status: 409 } });

    // While the dialog is open, a reconciliation rewrites ref-c's row past the
    // snapshot the interruption queued.
    const reconciledC = reference({ uuid: 'ref-c', url: 'https://example.com/c-edited-more' });
    flaw.value.references = [editedA, editedB, reconciledC];

    vi.mocked(putFlawReference).mockClear();
    vi.mocked(putFlawReference)
      .mockResolvedValueOnce({ data: {} } as any) // A, the confirmation write
      .mockResolvedValueOnce({ data: {} } as any); // C, the residual write
    const finalA = reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' });
    const finalC = reference({ uuid: 'ref-c', url: 'https://example.com/c-edited-more', updated_dt: '2024-06-02T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({
      references: [finalA, serverB, finalC],
      acknowledgments: [],
    }));

    await model.applyAttributionResolution({ 'reference:ref-a': 'mine' });
    await flushPromises();

    // ref-b already converged with the server copy: replaying it would only
    // resend known values, so it gets no write.
    expect(vi.mocked(putFlawReference).mock.calls.filter(call => call[1] === 'ref-b')).toHaveLength(0);
    // ref-c is written with the values its row holds now, not the stale queued
    // snapshot, stamped with the server token.
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-c',
      expect.objectContaining({ url: 'https://example.com/c-edited-more', updated_dt: '2024-06-01T00:00:00Z' }),
      { suppressConflictToast: true },
    );
    expect(putFlawReference).toHaveBeenCalledTimes(2);
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references).toEqual([finalA, serverB, finalC]);
  });

  it('keeps the failed row queued as residual when the dialog shows another row', async () => {
    const { model } = await stageConflictOnSecondRow(reference({ updated_dt: '2024-06-01T00:00:00Z' }));

    expect(model.pendingAttributionConflict.value?.references?.conflicts).toEqual([
      expect.objectContaining({ kind: 'reference', uuid: 'ref-b' }),
    ]);
    // A's edit is still unwritten work the confirmation must finish; the row
    // the dialog settles owns itself and must not queue.
    expect(model.pendingAttributionConflict.value?.residual.references.map(item => item.uuid))
      .toEqual(['ref-a']);
  });

  it('writes the failed row the dialog did not settle after confirming', async () => {
    const { model } = await stageConflictOnSecondRow(reference({ updated_dt: '2024-06-01T00:00:00Z' }));

    vi.mocked(putFlawReference).mockClear();
    vi.mocked(putFlawReference)
      .mockResolvedValueOnce({ data: {} } as any) // ref-b, the confirmation write
      .mockResolvedValueOnce({ data: {} } as any); // ref-a, the resumed write
    const finalA = reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-02T00:00:00Z' });
    const finalB = reference({ uuid: 'ref-b', url: 'https://example.com/b-edited', updated_dt: '2024-06-02T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({ references: [finalA, finalB], acknowledgments: [] }));

    await model.applyAttributionResolution({ 'reference:ref-b': 'mine' });
    await flushPromises();

    // The kept dialog row is saved with the server concurrency token...
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-b',
      expect.objectContaining({ url: 'https://example.com/b-edited', updated_dt: '2024-06-01T00:00:00Z' }),
      undefined,
    );
    // ...and the failed row the dialog never settled is written by the resumed
    // save with its live values, stamped with the server token.
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-a',
      expect.objectContaining({ url: 'https://example.com/a-edited', updated_dt: '2024-06-01T00:00:00Z' }),
      { suppressConflictToast: true },
    );
    expect(vi.mocked(putFlawReference).mock.calls.map(call => call[1])).toEqual(['ref-b', 'ref-a']);
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.references).toEqual([finalA, finalB]);
    expect(initialFlaw.value.references).toEqual([finalA, finalB]);
    expect(isSaving.value).toBe(false);
  });

  it('skips the residual write for a failed row that already converged with the server', async () => {
    // The server already holds the values the user wrote for A, so confirming
    // the dialog on B must not replay A's write.
    const serverA = reference({ url: 'https://example.com/a-edited', updated_dt: '2024-06-01T00:00:00Z' });
    const { model } = await stageConflictOnSecondRow(serverA);

    vi.mocked(putFlawReference).mockClear();
    vi.mocked(putFlawReference).mockResolvedValueOnce({ data: {} } as any); // ref-b, the confirmation write
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({
      references: [serverA, reference({ uuid: 'ref-b', url: 'https://example.com/b-server', updated_dt: '2024-06-01T00:00:00Z' })],
      acknowledgments: [],
    }));

    await model.applyAttributionResolution({ 'reference:ref-b': 'mine' });
    await flushPromises();

    expect(putFlawReference).toHaveBeenCalledTimes(1);
    expect(putFlawReference).toHaveBeenCalledWith(
      'flaw-1',
      'ref-b',
      expect.objectContaining({ url: 'https://example.com/b-edited', updated_dt: '2024-06-01T00:00:00Z' }),
      undefined,
    );
    expect(vi.mocked(putFlawReference).mock.calls.filter(call => call[1] === 'ref-a')).toHaveLength(0);
    // The converged row sits in the form as the server copy it adopted.
    expect(flaw.value.references[0]).toEqual(serverA);
    expect(flaw.value.references[1]).toMatchObject({ uuid: 'ref-b', url: 'https://example.com/b-edited' });
    expect(model.pendingAttributionConflict.value).toBeNull();
  });

  it('queues and writes the failed acknowledgment the dialog did not settle', async () => {
    const loadedA = acknowledgment();
    const loadedB = acknowledgment({ uuid: 'ack-2', name: 'second name' });
    loadFlaw([], [loadedA, loadedB]);
    const model = mountModel();
    const editedA = acknowledgment({ name: 'edited name' });
    const editedB = acknowledgment({ uuid: 'ack-2', name: 'edited second name' });
    flaw.value.acknowledgments = [editedA, editedB];

    // The stale concurrency token fails A's write, but the reload shows the
    // server edited only the acknowledgment the form also edited.
    vi.mocked(putFlawAcknowledgment).mockRejectedValueOnce({ response: { status: 409 } });
    const serverA = acknowledgment({ updated_dt: '2024-06-01T00:00:00Z' });
    const serverB = acknowledgment({ uuid: 'ack-2', name: 'server second name', updated_dt: '2024-06-01T00:00:00Z' });
    vi.mocked(getFlaw).mockResolvedValueOnce(serverFlaw({ references: [], acknowledgments: [serverA, serverB] }));

    await expect(model.saveAcknowledgments([editedA, editedB])).rejects.toMatchObject({ response: { status: 409 } });
    expect(model.pendingAttributionConflict.value?.references).toBeNull();
    expect(model.pendingAttributionConflict.value?.residual.acknowledgments.map(item => item.uuid))
      .toEqual(['ack-1']);
    expect(model.pendingAttributionConflict.value?.acknowledgments?.conflicts).toEqual([
      expect.objectContaining({ kind: 'acknowledgment', uuid: 'ack-2' }),
    ]);

    vi.mocked(putFlawAcknowledgment).mockClear();
    vi.mocked(putFlawAcknowledgment).mockResolvedValue({ data: {} } as any);
    vi.mocked(getFlaw).mockResolvedValue(serverFlaw({
      references: [],
      acknowledgments: [
        acknowledgment({ name: 'edited name', updated_dt: '2024-06-02T00:00:00Z' }),
        acknowledgment({ uuid: 'ack-2', name: 'edited second name', updated_dt: '2024-06-02T00:00:00Z' }),
      ],
    }));

    await model.applyAttributionResolution({ 'acknowledgment:ack-2': 'mine' });
    await flushPromises();

    expect(putFlawAcknowledgment).toHaveBeenCalledWith(
      'flaw-1',
      'ack-2',
      expect.objectContaining({ name: 'edited second name', updated_dt: '2024-06-01T00:00:00Z' }),
      undefined,
    );
    expect(putFlawAcknowledgment).toHaveBeenCalledWith(
      'flaw-1',
      'ack-1',
      expect.objectContaining({ name: 'edited name', updated_dt: '2024-06-01T00:00:00Z' }),
      { suppressConflictToast: true },
    );
    expect(model.pendingAttributionConflict.value).toBeNull();
    expect(flaw.value.acknowledgments[0]).toMatchObject({ name: 'edited name', updated_dt: '2024-06-02T00:00:00Z' });
    expect(flaw.value.acknowledgments[1])
      .toMatchObject({ uuid: 'ack-2', name: 'edited second name', updated_dt: '2024-06-02T00:00:00Z' });
    expect(isSaving.value).toBe(false);
  });
});

describe('attribution conflict classifiers', () => {
  it('detects missing attributions by status', () => {
    expect(isMissingAttribution({ response: { status: 404 } })).toBe(true);
    expect(isMissingAttribution({ response: { status: 409 } })).toBe(false);
    expect(isMissingAttribution({ response: { status: 500 } })).toBe(false);
    expect(isMissingAttribution(new Error('network'))).toBe(false);
  });

  it('treats stale-token 409s and missing-item 404s as reconcilable conflicts', () => {
    expect(isAttributionConflict({ response: { status: 409 } })).toBe(true);
    expect(isAttributionConflict({ response: { status: 404 } })).toBe(true);
    expect(isAttributionConflict({ response: { status: 500 } })).toBe(false);
    expect(isAttributionConflict(new Error('network'))).toBe(false);
  });

  it('detects already-deleted error bodies', () => {
    expect(isAlreadyDeleted({ response: { status: 400, data: 'Reference does not exist.' } })).toBe(true);
    expect(isAlreadyDeleted({ response: { status: 400, data: { detail: 'does not exist' } } })).toBe(true);
    expect(isAlreadyDeleted({ response: { status: 500, data: 'boom' } })).toBe(false);
    expect(isAlreadyDeleted({ response: { data: undefined } })).toBe(false);
    expect(isAlreadyDeleted(null)).toBe(false);
  });
});
