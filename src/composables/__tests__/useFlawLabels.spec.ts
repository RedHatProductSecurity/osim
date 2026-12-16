import { reactive } from 'vue';

import * as sampleFlawRequired from '@test-fixtures/sampleFlawRequired.json';

import { createLabel, deleteLabel, fetchLabels, updateLabel } from '@/services/LabelsService';
import { getFlaw } from '@/services/FlawService';
import { FlawLabelTypeEnum, type ZodFlawLabelType } from '@/types/zodFlaw';
import { StateEnum } from '@/generated-client';

import { useMockFlawWithModules } from './helpers';

vi.mock('@/services/LabelsService');
vi.mock('@/services/FlawService', () => ({ getFlaw: vi.fn() }));

afterEach(() => vi.clearAllMocks());

const useMocks = async () => await useMockFlawWithModules(sampleFlawRequired, vi)({
  useFlaw: '@/composables/useFlaw',
  useFlawLabels: '@/composables/useFlawLabels',
});
type MockTypes = Awaited<ReturnType<typeof useMocks>>;
type UseFlawLabels = MockTypes['useFlawLabels'];

async function pendingEdit(initial: ZodFlawLabelType, change: Partial<ZodFlawLabelType>) {
  const { useFlawLabels } = await useMocks();
  const model = useFlawLabels([initial]);
  model.labels.value[initial.name] = { ...initial, ...change };
  model.updatedLabels.value.add(initial.name);
  return model;
}

async function pendingDelete(initial: ZodFlawLabelType) {
  const { useFlawLabels } = await useMocks();
  const model = useFlawLabels([initial]);
  model.deletedLabels.value.add(initial.name);
  return model;
}

async function pendingCreate(mine: ZodFlawLabelType) {
  const { useFlawLabels } = await useMocks();
  const model = useFlawLabels([]);
  model.labels.value[mine.name] = mine;
  model.newLabels.value.add(mine.name);
  return model;
}

function latest(labels: ZodFlawLabelType[]) {
  vi.mocked(getFlaw).mockResolvedValueOnce({ labels } as Awaited<ReturnType<typeof getFlaw>>);
}

describe('useFlawLabels', () => {
  const baseLabel: ZodFlawLabelType = {
    name: 'test-label',
    type: FlawLabelTypeEnum.CONTEXT_BASED,
    state: StateEnum.New,
    relevant: true,
  };

  it('initializes from a reactive flaw label without cloning its proxy', async () => {
    const { useFlawLabels } = await useMocks();
    const model = useFlawLabels(reactive([baseLabel]));
    expect(model.labels.value[baseLabel.name]).toEqual(baseLabel);
  });

  it('initializes labels correctly', async () => {
    const initialLabels = [baseLabel];
    const { useFlawLabels } = await useMocks();
    const { areLabelsUpdated, deletedLabels, labels, newLabels, updatedLabels } = useFlawLabels(initialLabels);

    expect(labels.value).toEqual({ [baseLabel.name]: baseLabel });
    expect(newLabels.value).toEqual(new Set());
    expect(updatedLabels.value).toEqual(new Set());
    expect(deletedLabels.value).toEqual(new Set());
    expect(areLabelsUpdated.value).toBe(false);
  });

  it.each<[keyof Pick<ReturnType<UseFlawLabels>, 'deletedLabels' | 'newLabels' | 'updatedLabels'>, string]>([
    ['newLabels', 'new-label'],
    ['updatedLabels', 'updated-label'],
    ['deletedLabels', 'deleted-label'],
  ])('computes %s correctly', async (key, label) => {
    const { useFlawLabels } = await useMocks();
    const { areLabelsUpdated, [key]: labels } = useFlawLabels();

    labels.value.add(label);
    expect(areLabelsUpdated.value).toBe(true);
  });

  it('identifies new, updated, and deleted labels correctly', async () => {
    const { useFlawLabels } = await useMocks();
    const { deletedLabels, isDeletedLabel, isNewLabel, isUpdatedLabel, newLabels, updatedLabels } = useFlawLabels();

    newLabels.value.add('new-label');
    updatedLabels.value.add('updated-label');
    deletedLabels.value.add('deleted-label');

    expect(isNewLabel({ ...baseLabel, name: 'new-label' })).toBe(true);
    expect(isUpdatedLabel({ ...baseLabel, name: 'updated-label' })).toBe(true);
    expect(isDeletedLabel({ ...baseLabel, name: 'deleted-label' })).toBe(true);
  });

  it('updates labels correctly', async () => {
    const { useFlawLabels } = await useMocks();
    const { deletedLabels, newLabels, updatedLabels, updateLabels } = useFlawLabels([
      { ...baseLabel, name: 'new-label' },
      { ...baseLabel, name: 'updated-label' },
      { ...baseLabel, name: 'deleted-label' },
    ]);

    newLabels.value.add('new-label');
    updatedLabels.value.add('updated-label');
    deletedLabels.value.add('deleted-label');
    const testUuid = sampleFlawRequired.uuid;
    await updateLabels();

    expect(createLabel).toHaveBeenCalledWith(testUuid, { ...baseLabel, name: 'new-label' });
    expect(updateLabel).toHaveBeenCalledWith(testUuid, { ...baseLabel, name: 'updated-label' });
    expect(deleteLabel).toHaveBeenCalledWith(testUuid, { ...baseLabel, name: 'deleted-label' });
  });

  it('reports hasErrors and only prunes the labels that settled successfully', async () => {
    const { useFlawLabels } = await useMocks();
    const { deletedLabels, labels, newLabels, updatedLabels, updateLabels } = useFlawLabels([
      { ...baseLabel, name: 'new-label' },
      { ...baseLabel, name: 'updated-label' },
      { ...baseLabel, name: 'deleted-label' },
    ]);

    newLabels.value.add('new-label');
    updatedLabels.value.add('updated-label');
    deletedLabels.value.add('deleted-label');

    vi.mocked(createLabel).mockResolvedValueOnce(undefined);
    vi.mocked(updateLabel).mockRejectedValueOnce(new Error('boom'));
    vi.mocked(deleteLabel).mockResolvedValueOnce(undefined);

    const result = await updateLabels();

    expect(result).toEqual({ hasErrors: true });
    expect(newLabels.value.has('new-label')).toBe(false);
    expect(updatedLabels.value.has('updated-label')).toBe(true);
    expect(deletedLabels.value.has('deleted-label')).toBe(false);
    expect(labels.value['deleted-label']).toBeUndefined();
  });

  it('records the server update response rather than the submitted editor row', async () => {
    const { useFlawLabels } = await useMocks();
    const original = { ...baseLabel, uuid: 'label-1' };
    const model = useFlawLabels([original]);
    model.labels.value[original.name] = { ...original, state: StateEnum.Req };
    model.updatedLabels.value.add(original.name);
    const saved = { ...original, state: StateEnum.Req, contributor: 'server' };
    vi.mocked(updateLabel).mockResolvedValueOnce({ data: saved } as Awaited<ReturnType<typeof updateLabel>>);

    await model.updateLabels();
    expect(model.resolvedLabels.value[original.name]).toEqual(saved);
    expect(model.resolvedWrites.value.has(original.name)).toBe(true);
  });

  describe('concurrent label edits', () => {
    beforeEach(() => vi.resetAllMocks());
    const stale = { response: { status: 409 } };
    const duplicate = { response: { status: 400, data: { name: ['Label \'new\' already exists.'] } } };
    const existing = { ...baseLabel, uuid: 'label-1', contributor: 'original' };

    it('deletes without sending a queued edit and clears it only after a successful deletion', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      model.deletedLabels.value.add(existing.name);
      vi.mocked(deleteLabel).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(undefined);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).not.toHaveBeenCalled();
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
      model.deletedLabels.value.delete(existing.name); // Undo the deletion: the edit remains queued.
      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenCalledTimes(1);

      model.labels.value[existing.name] = { ...existing, contributor: 'next' };
      model.updatedLabels.value.add(existing.name);
      model.deletedLabels.value.add(existing.name);
      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(deleteLabel).toHaveBeenCalledTimes(2);
      expect(model.updatedLabels.value.has(existing.name)).toBe(false);
    });

    it('reports an unrelated failure even when a stale delete was already completed', async () => {
      const model = await pendingDelete(existing);
      model.labels.value.other = { ...baseLabel, name: 'other' };
      model.newLabels.value.add('other');
      vi.mocked(createLabel).mockRejectedValueOnce(new Error('network'));
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale);
      latest([]);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.newLabels.value.has('other')).toBe(true);
      expect(model.deletedLabels.value.size).toBe(0);
    });

    it('retries a disjoint change using the fresh label and preserves server fields', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      latest([{ ...existing, state: StateEnum.Req }]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);

      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid, {
        ...existing, state: StateEnum.Req, contributor: 'mine',
      });
      expect(model.updatedLabels.value.size).toBe(0);
    });

    it('uses the last saved value when retrying a later reversal', async () => {
      const model = await pendingEdit(existing, { state: StateEnum.Req });
      vi.mocked(updateLabel).mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);
      expect(await model.updateLabels()).toEqual({ hasErrors: false });

      model.labels.value[existing.name] = { ...existing };
      model.updatedLabels.value.add(existing.name);
      latest([{ ...existing, state: StateEnum.Req }]);
      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid, existing);
      expect(updateLabel).toHaveBeenCalledTimes(3);
    });

    it('does not retry overlapping values and keeps the edit pending for a choice', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      latest([{ ...existing, contributor: 'theirs' }]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
      expect(model.labelConflicts.value).toMatchObject([{
        name: existing.name, field: 'contributor', mine: 'mine', server: 'theirs',
      }]);
    });

    it('recovers a BU contributor update after a 409 without changing its state', async () => {
      const bu = { ...existing, type: FlawLabelTypeEnum.BU };
      const model = await pendingEdit(bu, { contributor: 'mine' });
      const server = { ...bu, state: StateEnum.Req };
      latest([server]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);
      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        { ...server, contributor: 'mine' });
      expect(model.updatedLabels.value.size).toBe(0);
    });

    it('clears a workflow deletion already completed on the server', async () => {
      const workflow = { ...existing, type: FlawLabelTypeEnum.WORKFLOW };
      const model = await pendingDelete(workflow);
      vi.mocked(deleteLabel).mockRejectedValueOnce({ response: { status: 404 } });
      latest([]);
      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(model.deletedLabels.value.size).toBe(0);
    });

    it('rechecks a 409 after the first refresh fails instead of repeating the stale PUT', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      vi.mocked(getFlaw).mockRejectedValueOnce(new Error('read failed'));
      expect(await model.updateLabels()).toEqual({ hasErrors: true });

      latest([{ ...existing, contributor: 'theirs' }]);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.labelConflicts.value).toMatchObject([{ field: 'contributor', server: 'theirs' }]);
    });

    it('rechecks on the next save if the second rebase read fails', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      latest([{ ...existing, state: StateEnum.Req }]);
      vi.mocked(getFlaw).mockRejectedValueOnce(new Error('read failed'));
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockRejectedValueOnce(stale);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      latest([{ ...existing, contributor: 'theirs' }]);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledTimes(2);
      expect(model.labelConflicts.value).toMatchObject([{ field: 'contributor', server: 'theirs' }]);
    });

    it('does not treat a 404 with a still-existing label as a deletion', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      latest([{ ...existing, uuid: 'replacement' }]);
      vi.mocked(updateLabel).mockRejectedValueOnce({ response: { status: 404 } });

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toEqual([expect.objectContaining({ field: 'update' })]);
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
    });

    it('accepts an identical server edit without a retry', async () => {
      const model = await pendingEdit(existing, { contributor: 'same' });
      latest([{ ...existing, contributor: 'same' }]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);

      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.updatedLabels.value.size).toBe(0);
    });

    it('does not prompt for a duplicate if the server no longer has the label', async () => {
      const model = await pendingCreate({ ...baseLabel, name: 'new' });
      latest([]);
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toEqual([]);
      expect(model.newLabels.value.has('new')).toBe(true);
    });

    it('does not treat an unrelated validation error as a collision', async () => {
      const model = await pendingCreate({ ...baseLabel, name: 'new' });
      vi.mocked(createLabel).mockRejectedValueOnce({ response: { status: 400, data: { state: ['Invalid state'] } } });

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(getFlaw).not.toHaveBeenCalled();
      expect(model.labelConflicts.value).toEqual([]);
    });

    it('does not retry deleting an already deleted label', async () => {
      const model = await pendingDelete(existing);
      latest([]);
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale);
      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(model.deletedLabels.value.size).toBe(0);
      expect(deleteLabel).toHaveBeenCalledTimes(1);
    });

    it('keeps edits if the refresh fails', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      vi.mocked(getFlaw).mockRejectedValueOnce(new Error('network'));
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
    });

  });

  describe('saved label reconciliation', () => {
    const original: ZodFlawLabelType = {
      name: 'first',
      uuid: 'old-uuid',
      type: FlawLabelTypeEnum.CONTEXT_BASED,
      state: StateEnum.New,
      contributor: 'original',
    };
    const saved = { ...original, state: StateEnum.Req, contributor: 'saved' };
    const replacement = { ...saved, uuid: 'new-uuid' };
    const mixed = { ...original, state: StateEnum.Req };
    const other = { ...original, name: 'other', uuid: 'other-uuid' };

    it('keeps a new draft queued under a confirmed deletion’s name', async () => {
      const model = await pendingCreate(saved);
      model.resolvedLabels.value.first = undefined;
      expect(model.mergeSavedLabels([], [original])).toEqual([]);
      expect(model.labels.value.first).toEqual(saved);
      expect(model.newLabels.value.has('first')).toBe(true);
    });

    it.each<{
      accepted: undefined | ZodFlawLabelType;
      before?: ZodFlawLabelType;
      deleted?: string[];
      expected: ZodFlawLabelType[];
      name: string;
      refreshed: ZodFlawLabelType[];
      wrote?: boolean;
    }>([
      { name: 'confirmed write missing from refresh',
        accepted: saved,
        wrote: true,
        refreshed: [],
        expected: [saved] },
      { name: 'untouched rows alongside a confirmed write',
        accepted: saved,
        wrote: true,
        refreshed: [other],
        expected: [other, saved] },
      { name: 'original snapshot after a rebased write',
        accepted: saved,
        before: mixed,
        wrote: true,
        refreshed: [original],
        expected: [saved] },
      { name: 'superseded UUID after accepting a replacement from Server',
        accepted: replacement,
        refreshed: [original],
        expected: [replacement] },
      { name: 'stale pre-write row',
        accepted: saved,
        wrote: true,
        refreshed: [original],
        expected: [saved] },
      { name: 'refresh echoes the write',
        accepted: saved,
        wrote: true,
        refreshed: [saved],
        expected: [saved] },
      { name: 'mixed newer server edit',
        accepted: saved,
        wrote: true,
        refreshed: [mixed],
        expected: [mixed] },
      { name: 'newer server value after accepting Server',
        accepted: original,
        refreshed: [saved],
        expected: [saved] },
      { name: 'server deletes a row after accepting Server',
        accepted: original,
        refreshed: [],
        expected: [] },
      { name: 'recreation followed by a stale old UUID',
        accepted: replacement,
        wrote: true,
        deleted: [original.uuid!],
        refreshed: [original],
        expected: [replacement] },
      { name: 'confirmed deletion followed by a stale old UUID',
        accepted: undefined,
        deleted: [original.uuid!],
        refreshed: [original],
        expected: [] },
      { name: 'server recreation after a confirmed deletion',
        accepted: undefined,
        deleted: [original.uuid!],
        refreshed: [replacement],
        expected: [replacement] },
      { name: 'server replacement after a saved write',
        accepted: saved,
        wrote: true,
        refreshed: [replacement],
        expected: [replacement] },
    ])('$name', async ({ accepted, before = original, deleted = [], expected, refreshed, wrote = false }) => {
      const { useFlawLabels } = await useMocks();
      const model = useFlawLabels([original]);
      model.resolvedLabels.value.first = accepted;
      model.resolvedDeletedUuids.value = new Set(deleted);
      if (wrote) {
        model.resolvedWrites.value.add('first');
        model.beforeWrites.value.first = before;
      }
      const editor = model.labels.value;

      expect(model.mergeSavedLabels(refreshed, [original])).toEqual(expected);
      expect(model.labels.value).toBe(editor);
      expect(model.labels.value).toEqual(Object.fromEntries(expected.map(label => [label.name, label])));
      expect(model.resolvedLabels.value).toEqual({});
      expect(model.resolvedDeletedUuids.value.size).toBe(0);
      expect(model.resolvedWrites.value.size).toBe(0);
      expect(model.beforeWrites.value).toEqual({});
    });
  });

  it('loads context labels correctly', async () => {
    const { useFlawLabels } = await useMocks();
    const { loadContextLabels } = useFlawLabels();
    const mockLabels = [
      { ...baseLabel, name: 'context-label' },
      { ...baseLabel, name: 'other-label', type: FlawLabelTypeEnum.PRODUCT_FAMILY },
    ];

    vi.mocked(fetchLabels).mockResolvedValue(mockLabels);

    const labels = await loadContextLabels();

    expect(labels).toEqual(['context-label']);
  });
});
