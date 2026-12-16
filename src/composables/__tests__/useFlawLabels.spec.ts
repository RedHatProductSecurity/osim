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

  it('refreshes and removes a constructor label without retaining inherited values', async () => {
    const { useFlawLabels } = await useMocks();
    const model = useFlawLabels([]);
    const named = { ...baseLabel, name: 'constructor' };

    model.syncResolvedLabels([named]);
    expect(Object.values(model.labels.value)).toEqual([named]);
    model.syncResolvedLabels([]);
    expect(Object.keys(model.labels.value)).toEqual([]);
    expect(Object.values(model.labels.value)).toEqual([]);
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

    async function conflictingEdit(initial: ZodFlawLabelType, change: Partial<ZodFlawLabelType>,
      server: ZodFlawLabelType) {
      const model = await pendingEdit(initial, change);
      latest([server]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      await model.updateLabels();
      return model;
    }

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

    it('keeps a 409 deletion pending when the refresh omits its row', async () => {
      const model = await pendingDelete(existing);
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale);
      latest([]);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.deletedLabels.value.has(existing.name)).toBe(true);
      expect(model.labels.value[existing.name]).toEqual(existing);
      expect(model.resolvedDeletedUuids.value.size).toBe(0);
    });

    it('reports an unrelated failure even when a stale delete remains pending', async () => {
      const model = await pendingDelete(existing);
      model.labels.value.other = { ...baseLabel, name: 'other' };
      model.newLabels.value.add('other');
      vi.mocked(createLabel).mockRejectedValueOnce(new Error('network'));
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale);
      latest([]);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.newLabels.value.has('other')).toBe(true);
      expect(model.deletedLabels.value.has(existing.name)).toBe(true);
    });

    it('accepts a deletion during retry without asking twice', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      latest([{ ...existing, state: StateEnum.Req }]);
      latest([]);
      latest([]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockRejectedValueOnce(stale);
      await model.updateLabels();
      expect(await model.resolveLabelConflict({ [`${existing.name}.update`]: 'server' })).toBe(true);
    });

    it('rereads immediately before a rebased retry and keeps intervening server fields', async () => {
      const model = await pendingEdit(existing, { state: StateEnum.Req });
      const compared = { ...existing, contributor: 'first' };
      const latestRow = { ...existing, contributor: 'second' };
      latest([compared]);
      latest([latestRow]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);

      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        { ...latestRow, state: StateEnum.Req });
    });

    it('retries a disjoint change using the fresh label and preserves server fields', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      latest([{ ...existing, state: StateEnum.Req }]);
      latest([{ ...existing, state: StateEnum.Req }]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);

      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid, {
        ...existing, state: StateEnum.Req, contributor: 'mine',
      });
      expect(model.updatedLabels.value.size).toBe(0);
    });

    it.each([
      { server: { ...existing, contributor: undefined, state: StateEnum.Req }, conflict: false },
      { server: { ...existing, contributor: 'theirs' }, conflict: true },
    ])('handles a cleared contributor against $server', async ({ conflict, server }) => {
      const model = await pendingEdit(existing, { contributor: '' });
      latest([server]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      expect(await model.updateLabels()).toEqual({ hasErrors: conflict });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      if (conflict) {
        expect(model.labelConflicts.value).toMatchObject([{ field: 'contributor', mine: '', server: 'theirs' }]);
        latest([server]);
        vi.mocked(updateLabel).mockResolvedValueOnce(undefined);
        expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe(true);
        expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
          { ...server, contributor: '' });
      } else {
        expect(model.labelConflicts.value).toEqual([]);
      }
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

    it.each(['mine', 'server'] as const)(
      'offers a choice when an edited label was deleted and keeps %s', async (choice) => {
        const model = await pendingEdit(existing, { contributor: 'mine' });
        const mine = model.labels.value[existing.name];
        latest([]);
        vi.mocked(updateLabel).mockRejectedValueOnce({ response: { status: 404 } });

        expect(await model.updateLabels()).toEqual({ hasErrors: true });
        expect(model.labelConflicts.value).toEqual([{
          name: existing.name, field: 'update', mine, server: undefined,
        }]);
        latest([]);
        if (choice === 'mine') latest([{ ...mine, uuid: 'restored-label' }]);
        expect(await model.resolveLabelConflict({ 'test-label.update': choice })).toBe(true);
        expect(model.updatedLabels.value.size).toBe(0);
        if (choice === 'mine') {
          expect(createLabel).toHaveBeenCalledWith(sampleFlawRequired.uuid, {
            ...mine, uuid: undefined,
          });
        } else {
          expect(createLabel).not.toHaveBeenCalled();
          expect(model.labels.value[existing.name]).toBeUndefined();
        }
      },
    );

    it('rechecks a failed rebased PUT and stages a new collision', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      const disjoint = { ...existing, state: StateEnum.Req };
      const overlapping = { ...disjoint, contributor: 'theirs' };
      latest([disjoint]);
      latest([disjoint]);
      latest([overlapping]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockRejectedValueOnce(stale);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toMatchObject([{ field: 'contributor', server: 'theirs' }]);
      expect(model.pendingConflict.value[existing.name].server).toEqual(overlapping);
      expect(updateLabel).toHaveBeenCalledTimes(2);
      latest([overlapping]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe(true);
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        { ...overlapping, contributor: 'mine' });
    });

    it('recovers a BU contributor update after a 409 without changing its state', async () => {
      const bu = { ...existing, type: FlawLabelTypeEnum.BU };
      const model = await pendingEdit(bu, { contributor: 'mine' });
      const server = { ...bu, state: StateEnum.Req };
      latest([server]);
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
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      latest([{ ...existing, contributor: 'theirs' }]);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.labelConflicts.value).toMatchObject([{ field: 'contributor', server: 'theirs' }]);
    });

    it('drops a duplicate creation if the server row disappears before choosing Server', async () => {
      const model = await pendingCreate({ ...baseLabel, name: 'new' });
      const server = { ...model.labels.value.new, uuid: 'server-label' };
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate);
      latest([server]);
      await model.updateLabels();
      latest([]);
      expect(await model.resolveLabelConflict({ 'new.create': 'server' })).toBe('changed');
      latest([]);
      expect(await model.resolveLabelConflict({ 'new.create': 'server' })).toBe(true);
      expect(model.labels.value.new).toBeUndefined();
      expect(model.newLabels.value.size).toBe(0);
      expect(model.resolvedDeletedUuids.value.has(server.uuid)).toBe(true);
    });

    it('keeps a restored label pending until its UUID can be loaded', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      vi.mocked(updateLabel).mockRejectedValueOnce({ response: { status: 404 } });
      latest([]);
      await model.updateLabels();
      latest([]);
      latest([]);

      expect(await model.resolveLabelConflict({ 'test-label.update': 'mine' })).toBe(false);
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
      expect(model.labelConflicts.value).toHaveLength(1);
    });

    it('keeps the edit pending if restoring the deleted label fails', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      latest([]);
      vi.mocked(updateLabel).mockRejectedValueOnce({ response: { status: 404 } });
      await model.updateLabels();
      latest([]);
      vi.mocked(createLabel).mockRejectedValueOnce(new Error('failed'));

      expect(await model.resolveLabelConflict({ 'test-label.update': 'mine' })).toBe(false);
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
    });

    it('offers a choice when a deleted label was replaced before the stale update returned 404', async () => {
      const { useFlawLabels } = await useMocks();
      const model = useFlawLabels([existing]);
      const mine = { ...existing, contributor: 'mine' };
      const server = { ...existing, uuid: 'replacement', contributor: 'theirs' };
      model.labels.value[existing.name] = mine;
      model.updatedLabels.value.add(existing.name);
      latest([server]);
      vi.mocked(updateLabel).mockRejectedValueOnce({ response: { status: 404 } });

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toEqual([{
        name: existing.name, field: 'update', mine, server,
      }]);
      latest([server]);
      expect(await model.resolveLabelConflict({ 'test-label.update': 'server' })).toBe(true);
      expect(model.labels.value[existing.name]).toEqual(server);
      expect(model.resolvedDeletedUuids.value.has(server.uuid)).toBe(false);
    });

    it('rejects Mine for a replacement of a different type but allows Server', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      const alias = { name: existing.name, uuid: 'alias-uuid', type: FlawLabelTypeEnum.ALIAS };
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      latest([alias]);
      await model.updateLabels();
      latest([alias]);
      expect(await model.resolveLabelConflict({ 'test-label.update': 'mine' })).toBe('type-mismatch');
      latest([alias]);
      expect(await model.resolveLabelConflict({ 'test-label.update': 'server' })).toBe(true);
      expect(model.labels.value[existing.name]).toEqual(alias);
      expect(updateLabel).toHaveBeenCalledTimes(1);
    });

    it('does not treat a 404 with a still-existing label as a deletion', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      latest([{ ...existing, uuid: 'replacement' }]);
      vi.mocked(updateLabel).mockRejectedValueOnce({ response: { status: 404 } });

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toEqual([expect.objectContaining({ field: 'update' })]);
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
    });

    it.each([
      [false, false], [true, false], [false, true], [true, true],
    ])('retains identical edits (recheck=%s, refreshed=%s)', async (recheck, refreshed) => {
      const model = await pendingEdit(existing, { state: StateEnum.Req });
      const accepted = { ...existing, state: StateEnum.Req, contributor: 'accepted' };
      latest([recheck ? existing : accepted]);
      if (recheck) latest([accepted]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);

      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.updatedLabels.value.size).toBe(0);
      expect(model.resolvedLabels.value[existing.name]).toEqual(accepted);
      expect(model.resolvedWrites.value.size).toBe(0);
      const newer = { ...accepted, state: StateEnum.Done, contributor: 'newer' };
      const result = refreshed
        ? model.mergeSavedLabels([newer], [existing])
        : model.applyConfirmedLabels([existing]);
      expect(result).toEqual([refreshed ? newer : accepted]);
      expect(model.labels.value[existing.name]).toEqual(refreshed ? newer : accepted);
    });

    it('accepts an identical server edit without a retry', async () => {
      const model = await pendingEdit(existing, { contributor: 'same' });
      latest([{ ...existing, contributor: 'same' }]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);

      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.updatedLabels.value.size).toBe(0);
    });

    it('keeps another flaw’s edits when navigation occurs during an automatic retry', async () => {
      const { useFlaw, useFlawLabels } = await useMocks();
      const model = useFlawLabels([existing]);
      model.labels.value[existing.name] = { ...existing, contributor: 'mine' };
      model.updatedLabels.value.add(existing.name);
      latest([{ ...existing, state: StateEnum.Req }]);
      latest([{ ...existing, state: StateEnum.Req }]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockImplementationOnce(async () => {
        useFlaw().setFlaw({ ...useFlaw().flaw.value, uuid: 'another-flaw' });
        const other = useFlawLabels([existing]);
        other.updatedLabels.value.add(existing.name);
      });

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledTimes(2);
      expect(useFlaw().flaw.value.uuid).toBe('another-flaw');
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
    });

    it('rechecks a cancelled overlap before allowing the next Save to write', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine' },
        { ...existing, contributor: 'theirs' });
      model.cancelLabelConflict();
      latest([{ ...existing, contributor: 'theirs' }]);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.labelConflicts.value).toMatchObject([{ field: 'contributor', server: 'theirs' }]);
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
    });

    it('rebases a disjoint edit after cancelling a conflict', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine' },
        { ...existing, contributor: 'theirs' });
      model.cancelLabelConflict();
      const disjoint = { ...existing, state: StateEnum.Req };
      latest([disjoint]);
      latest([disjoint]);
      vi.mocked(updateLabel).mockResolvedValueOnce(undefined);

      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        { ...disjoint, contributor: 'mine' });
    });

    it('keeps a successfully created label editable when another label conflicts', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      const created = { ...baseLabel, name: 'new' };
      const persisted = { ...created, uuid: 'created-uuid' };
      model.labels.value.new = created;
      model.newLabels.value.add('new');
      vi.mocked(createLabel).mockResolvedValueOnce({ data: persisted } as Awaited<ReturnType<typeof createLabel>>);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      latest([{ ...existing, contributor: 'theirs' }]);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toHaveLength(1);
      expect(model.labels.value.new).toEqual(persisted);
      model.labels.value.new = { ...model.labels.value.new, contributor: 'later' };
      model.updatedLabels.value.add('new');
      vi.mocked(updateLabel).mockResolvedValueOnce(undefined);
      model.cancelLabelConflict();
      latest([{ ...existing, contributor: 'theirs' }, persisted]);
      latest([{ ...existing, contributor: 'theirs' }, persisted]);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledWith(sampleFlawRequired.uuid,
        expect.objectContaining({ uuid: 'created-uuid', contributor: 'later' }));
    });

    it('does not repeat successful operations after another operation conflicts', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      model.labels.value.new = { ...baseLabel, name: 'new' };
      model.newLabels.value.add('new');
      latest([{ ...existing, contributor: 'theirs' }]);
      vi.mocked(createLabel).mockResolvedValueOnce(undefined);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.newLabels.value.size).toBe(0);
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
    });

    it.each([FlawLabelTypeEnum.ALIAS, FlawLabelTypeEnum.CONTEXT_BASED])(
      'offers a choice for a duplicate %s creation', async (type) => {
        const mine = { ...baseLabel, name: 'new', type, contributor: 'mine' };
        const server = { ...mine, uuid: 'server-label', contributor: 'theirs' };
        const model = await pendingCreate(mine);
        latest([server]);
        vi.mocked(createLabel).mockRejectedValueOnce(duplicate);

        expect(await model.updateLabels()).toEqual({ hasErrors: true });
        expect(model.labelConflicts.value).toEqual([{ name: 'new', field: 'create', mine, server }]);
        latest([server]);
        expect(await model.resolveLabelConflict({ 'new.create': 'server' })).toBe(true);
        expect(model.labels.value.new).toEqual(server);
        expect(model.newLabels.value.size).toBe(0);
      },
    );

    it('updates a duplicate context label on its existing UUID when the local creation is chosen', async () => {
      const mine = { ...baseLabel, name: 'new', state: StateEnum.Req, contributor: 'mine' };
      const server = { ...mine, uuid: 'server-label', state: StateEnum.New, contributor: 'theirs' };
      const model = await pendingCreate(mine);
      latest([server]);
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate);
      await model.updateLabels();
      latest([server]);

      expect(await model.resolveLabelConflict({ 'new.create': 'mine' })).toBe(true);
      expect(updateLabel).toHaveBeenCalledWith(sampleFlawRequired.uuid, {
        ...server, state: StateEnum.Req, contributor: 'mine',
      });
      expect(deleteLabel).not.toHaveBeenCalled();
      expect(createLabel).toHaveBeenCalledTimes(1);
      expect(model.labels.value.new.uuid).toBe(server.uuid);
      expect(model.newLabels.value.size).toBe(0);
    });

    it('creates the chosen local label if the duplicate disappears during resolution', async () => {
      const mine = { ...baseLabel, name: 'new' };
      const server = { ...mine, uuid: 'server-label' };
      const model = await pendingCreate(mine);
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate)
        .mockResolvedValueOnce({ data: { ...mine, uuid: 'created-uuid' } } as Awaited<ReturnType<typeof createLabel>>);
      latest([server]);
      await model.updateLabels();
      latest([]);

      expect(await model.resolveLabelConflict({ 'new.create': 'mine' })).toBe('changed');
      expect(createLabel).toHaveBeenCalledTimes(1);
      expect(model.labelConflicts.value).toMatchObject([{ field: 'create', server: undefined }]);
      latest([]);
      expect(await model.resolveLabelConflict({ 'new.create': 'mine' })).toBe(true);
      expect(createLabel).toHaveBeenCalledTimes(2);
      expect(model.labels.value.new.uuid).toBe('created-uuid');
      expect(model.newLabels.value.size).toBe(0);
    });

    it('keeps the creation conflict pending if updating the existing label fails', async () => {
      const mine = { ...baseLabel, name: 'new', contributor: 'mine' };
      const server = { ...mine, uuid: 'server-label', contributor: 'theirs' };
      const model = await pendingCreate(mine);
      latest([server]);
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate);
      await model.updateLabels();
      latest([server]);
      vi.mocked(updateLabel).mockRejectedValueOnce(new Error('failed'));

      expect(await model.resolveLabelConflict({ 'new.create': 'mine' })).toBe(false);
      expect(model.newLabels.value.has('new')).toBe(true);
      expect(model.labelConflicts.value).toHaveLength(1);
      expect(deleteLabel).not.toHaveBeenCalled();
    });

    it('leaves a different-type duplicate intact rather than updating or deleting it', async () => {
      const mine = { ...baseLabel, name: 'new' };
      const server = { name: 'new', uuid: 'alias-label', type: FlawLabelTypeEnum.ALIAS };
      const model = await pendingCreate(mine);
      latest([server]);
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate);
      await model.updateLabels();
      expect(model.labelConflicts.value).toMatchObject([{ field: 'create', server }]);
      latest([server]);
      expect(await model.resolveLabelConflict({ 'new.create': 'server' })).toBe(true);
      expect(model.newLabels.value.has('new')).toBe(false);
      expect(model.labels.value.new).toEqual(server);
      expect(deleteLabel).not.toHaveBeenCalled();
      expect(updateLabel).not.toHaveBeenCalled();
    });

    it('reports a type mismatch if the colliding label changes type before confirmation', async () => {
      const mine = { ...baseLabel, name: 'new' };
      const server = { ...mine, uuid: 'server-label' };
      const model = await pendingCreate(mine);
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate);
      latest([server]);
      await model.updateLabels();
      latest([{ name: 'new', uuid: 'replacement', type: FlawLabelTypeEnum.ALIAS }]);
      expect(await model.resolveLabelConflict({ 'new.create': 'mine' })).toBe('changed');
      latest([{ name: 'new', uuid: 'replacement', type: FlawLabelTypeEnum.ALIAS }]);
      expect(await model.resolveLabelConflict({ 'new.create': 'mine' })).toBe('type-mismatch');
      expect(model.labelConflicts.value).toHaveLength(1);
      expect(updateLabel).not.toHaveBeenCalled();
    });

    it('keeps the server alias when the local duplicate creation is chosen', async () => {
      const mine = { name: 'new', type: FlawLabelTypeEnum.ALIAS };
      const server = { ...mine, uuid: 'server-label' };
      const model = await pendingCreate(mine);
      latest([server]);
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate);
      await model.updateLabels();
      latest([server]);

      expect(await model.resolveLabelConflict({ 'new.create': 'mine' })).toBe(true);
      expect(model.labels.value.new).toEqual(server);
      expect(deleteLabel).not.toHaveBeenCalled();
      expect(updateLabel).not.toHaveBeenCalled();
      expect(createLabel).toHaveBeenCalledTimes(1);
    });

    it.each([FlawLabelTypeEnum.WORKFLOW, FlawLabelTypeEnum.PRODUCT_FAMILY])(
      'does not offer conflict resolution for %s label updates', async (type) => {
        const { useFlawLabels } = await useMocks();
        const label = { ...existing, type };
        const model = useFlawLabels([label]);
        model.labels.value[label.name] = { ...label, contributor: 'mine' };
        model.updatedLabels.value.add(label.name);
        latest([{ ...label, contributor: 'theirs' }]);
        vi.mocked(updateLabel).mockRejectedValueOnce(stale);

        expect(await model.updateLabels()).toEqual({ hasErrors: true });
        expect(model.labelConflicts.value).toEqual([]);
        expect(model.updatedLabels.value.has(label.name)).toBe(true);
      },
    );

    it('preserves server state when choosing Mine for a BU contributor conflict', async () => {
      const bu = { ...existing, type: FlawLabelTypeEnum.BU };
      const model = await pendingEdit(bu, { contributor: 'mine' });
      const server = { ...bu, state: StateEnum.Req, contributor: 'theirs' };
      latest([server]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toMatchObject([{ field: 'contributor' }]);
      const newer = { ...server, state: StateEnum.Done };
      latest([newer]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe('changed');
      latest([newer]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe(true);
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        { ...newer, contributor: 'mine' });
    });

    it('does not offer to recreate a removed BU label', async () => {
      const bu = { ...existing, type: FlawLabelTypeEnum.BU };
      const model = await pendingEdit(bu, { contributor: 'mine' });
      vi.mocked(updateLabel).mockRejectedValueOnce({ response: { status: 404 } });
      latest([]);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toEqual([]);
      expect(model.updatedLabels.value.has(bu.name)).toBe(true);
      expect(createLabel).not.toHaveBeenCalled();
    });

    it('offers a contributor choice for a BU label without changing its state', async () => {
      const bu = { ...existing, type: FlawLabelTypeEnum.BU };
      const model = await pendingEdit(bu, { contributor: 'mine' });
      const server = { ...bu, state: StateEnum.Req, contributor: 'theirs' };
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);
      latest([server]);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toMatchObject([{ field: 'contributor', server: 'theirs' }]);
      latest([server]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe(true);
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        { ...server, contributor: 'mine' });
    });

    it('does not retry deleting a changed label without a choice', async () => {
      const model = await pendingDelete(existing);
      latest([{ ...existing, contributor: 'theirs' }]);
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(deleteLabel).toHaveBeenCalledTimes(1);
      expect(model.deletedLabels.value.has(existing.name)).toBe(true);
      expect(model.labelConflicts.value).toHaveLength(1);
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

    it('retains the original base for an unsaved edit across a refresh', async () => {
      const { useFlawLabels } = await useMocks();
      const second = { ...existing, name: 'second', uuid: 'label-2' };
      const model = useFlawLabels([existing, second]);
      model.labels.value.second = { ...second, contributor: 'mine' };
      model.updatedLabels.value.add('second');
      vi.mocked(updateLabel).mockRejectedValueOnce(new Error('network'));
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      model.syncResolvedLabels([existing, { ...second, state: StateEnum.Done, contributor: 'theirs' }]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      latest([existing, { ...second, state: StateEnum.Done, contributor: 'theirs' }]);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toEqual([expect.objectContaining({ field: 'contributor' })]);
      expect(updateLabel).toHaveBeenCalledTimes(2);
    });

    it('resolves every conflicting label rather than dropping earlier choices', async () => {
      const { useFlawLabels } = await useMocks();
      const second = { ...existing, name: 'second', uuid: 'label-2' };
      const model = useFlawLabels([existing, second]);
      model.labels.value[existing.name] = { ...existing, contributor: 'mine-first' };
      model.labels.value[second.name] = { ...second, contributor: 'mine-second' };
      model.updatedLabels.value.add(existing.name);
      model.updatedLabels.value.add(second.name);
      const server = [{ ...existing, contributor: 'theirs-first' }, { ...second, contributor: 'theirs-second' }];
      latest(server);
      latest(server);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockRejectedValueOnce(stale);

      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.labelConflicts.value).toHaveLength(2);
      latest(server);
      latest(server);
      expect(await model.resolveLabelConflict({
        'test-label.contributor': 'mine', 'second.contributor': 'server',
      })).toBe(true);
      expect(updateLabel).toHaveBeenCalledTimes(3);
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        expect.objectContaining({ name: 'test-label', contributor: 'mine-first' }));
      expect(model.labels.value.second.contributor).toBe('theirs-second');
      expect(model.updatedLabels.value.size).toBe(0);
      expect(model.labelConflicts.value).toEqual([]);
    });

    it('keeps the accepted mix of local and server fields in the editor', async () => {
      const model = await pendingEdit(existing, { state: StateEnum.Req, contributor: 'mine' });
      const server = { ...existing, state: StateEnum.Done, contributor: 'theirs' };
      latest([server]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);
      await model.updateLabels();
      latest([server]);

      expect(await model.resolveLabelConflict({
        'test-label.state': 'mine', 'test-label.contributor': 'server',
      })).toBe(true);
      expect(model.labels.value[existing.name]).toEqual({ ...server, state: StateEnum.Req });
      expect(model.updatedLabels.value.size).toBe(0);
    });

    it('saves the full displayed edit when choosing Mine for a replaced label', async () => {
      const { useFlawLabels } = await useMocks();
      const model = useFlawLabels([existing]);
      const mine = { ...existing, state: StateEnum.New, contributor: 'mine' };
      const replacement = { ...existing, uuid: 'replacement', state: StateEnum.Done, contributor: 'theirs' };
      model.labels.value[existing.name] = mine;
      model.updatedLabels.value.add(existing.name);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);
      latest([replacement]);
      await model.updateLabels();
      latest([replacement]);

      expect(await model.resolveLabelConflict({ 'test-label.update': 'mine' })).toBe(true);
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid, {
        ...replacement, state: StateEnum.New, contributor: 'mine',
      });
    });

    it('clears an absent local contributor when choosing whole-label Mine', async () => {
      const { useFlawLabels } = await useMocks();
      const local = { ...existing, contributor: undefined };
      const model = useFlawLabels([local]);
      model.labels.value[existing.name] = { ...local, state: StateEnum.Req };
      model.updatedLabels.value.add(existing.name);
      const replacement = { ...existing, uuid: 'replacement', state: StateEnum.Done, contributor: 'theirs' };
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);
      latest([replacement]);
      await model.updateLabels();
      latest([replacement]);

      expect(await model.resolveLabelConflict({ 'test-label.update': 'mine' })).toBe(true);
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid, {
        ...replacement, state: StateEnum.Req, contributor: '',
      });
    });

    it('does not apply local edits after choosing the server for a replaced label', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      const replacement = { ...existing, uuid: 'replacement', contributor: 'theirs' };
      latest([replacement]);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      await model.updateLabels();
      latest([replacement]);

      expect(await model.resolveLabelConflict({ 'test-label.update': 'server' })).toBe(true);
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.labels.value[existing.name]).toEqual(replacement);
    });

    it('keeps a chosen server value and clears the pending edit', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine' }, { ...existing, contributor: 'theirs' });
      latest([{ ...existing, contributor: 'theirs' }]);

      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'server' })).toBe(true);
      expect(model.labels.value[existing.name].contributor).toBe('theirs');
      expect(model.updatedLabels.value.size).toBe(0);
      expect(updateLabel).toHaveBeenCalledTimes(1);
    });

    it('keeps a chosen local value and retries against the fresh server label', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine' }, { ...existing, contributor: 'theirs' });
      vi.mocked(updateLabel).mockResolvedValueOnce(undefined);
      latest([{ ...existing, contributor: 'theirs' }]);

      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe(true);
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        expect.objectContaining({ contributor: 'mine' }));
    });

    it('requires a new comparison if the server changes while the dialog is open', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine' }, { ...existing, contributor: 'theirs' });
      latest([{ ...existing, contributor: 'third' }]);

      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe('changed');
      expect(updateLabel).toHaveBeenCalledTimes(1);
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
      expect(model.labelConflicts.value).toMatchObject([{
        name: existing.name, field: 'contributor', server: 'third',
      }]);
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledTimes(1);
      latest([{ ...existing, contributor: 'third' }]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe(true);
      expect(updateLabel).toHaveBeenCalledTimes(2);
    });

    it('replaces field choices with a whole-label choice when the UUID changes', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine' }, { ...existing, contributor: 'theirs' });
      const replacement = { ...existing, uuid: 'replacement', contributor: 'other', state: StateEnum.Done };
      latest([replacement]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'server' })).toBe('changed');
      expect(model.labelConflicts.value).toEqual([{
        name: existing.name, field: 'update', mine: model.labels.value[existing.name], server: replacement,
      }]);
      latest([replacement]);
      expect(await model.resolveLabelConflict({ 'test-label.update': 'server' })).toBe(true);
      expect(model.labels.value[existing.name]).toEqual(replacement);
    });

    it('keeps one whole-label choice until the original UUID returns', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine' },
        { ...existing, contributor: 'theirs' });
      latest([]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'server' })).toBe('changed');
      expect(model.labelConflicts.value).toMatchObject([{ field: 'update', server: undefined }]);
      latest([{ ...existing, contributor: 'third' }]);
      expect(await model.resolveLabelConflict({ 'test-label.update': 'server' })).toBe('changed');
      expect(model.labelConflicts.value).toEqual([{
        name: existing.name, field: 'contributor', mine: 'mine', server: 'third',
      }]);
      latest([{ ...existing, contributor: 'third' }]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'server' })).toBe(true);
      expect(model.labels.value[existing.name].contributor).toBe('third');
    });

    it('drops an obsolete overlap when the server changes it to our value', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine', state: StateEnum.Req },
        { ...existing, contributor: 'theirs', state: StateEnum.Done });
      latest([{ ...existing, contributor: 'mine', state: StateEnum.Done }]);
      expect(await model.resolveLabelConflict({
        'test-label.contributor': 'server', 'test-label.state': 'server',
      })).toBe('changed');
      expect(model.labelConflicts.value).toEqual([{
        name: existing.name, field: 'state', mine: StateEnum.Req, server: StateEnum.Done,
      }]);
      latest([{ ...existing, contributor: 'mine', state: StateEnum.Done }]);
      expect(await model.resolveLabelConflict({ 'test-label.state': 'server' })).toBe(true);
      expect(model.labels.value[existing.name]).toMatchObject({ contributor: 'mine', state: StateEnum.Done });
    });

    it('rebases the next Save when all field overlaps disappear', async () => {
      const model = await conflictingEdit(existing, { contributor: 'mine' },
        { ...existing, contributor: 'theirs' });
      const server = { ...existing, state: StateEnum.Req };
      latest([server]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'server' })).toBe('changed');
      expect(model.labelConflicts.value).toEqual([]);
      latest([server]);
      latest([server]);
      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid,
        { ...server, contributor: 'mine' });
    });

    it('adds a new overlap when another field changes while the dialog is open', async () => {
      const model = await conflictingEdit(existing,
        { state: StateEnum.Req, contributor: 'mine' }, { ...existing, contributor: 'theirs' });
      latest([{ ...existing, state: StateEnum.Done, contributor: 'third' }]);

      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe('changed');
      expect(model.labelConflicts.value).toEqual([
        { name: existing.name, field: 'state', mine: StateEnum.Req, server: StateEnum.Done },
        { name: existing.name, field: 'contributor', mine: 'mine', server: 'third' },
      ]);
      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe(false);
      expect(updateLabel).toHaveBeenCalledTimes(1);
      latest([{ ...existing, state: StateEnum.Done, contributor: 'third' }]);
      expect(await model.resolveLabelConflict({
        'test-label.contributor': 'server', 'test-label.state': 'mine',
      })).toBe(true);
      expect(updateLabel).toHaveBeenLastCalledWith(sampleFlawRequired.uuid, {
        ...existing, state: StateEnum.Req, contributor: 'third',
      });
    });

    it('does not retry deleting a label after a confirmed 404', async () => {
      const model = await pendingDelete(existing);
      latest([]);
      vi.mocked(deleteLabel).mockRejectedValueOnce({ response: { status: 404 } });
      expect(await model.updateLabels()).toEqual({ hasErrors: false });
      expect(model.deletedLabels.value.size).toBe(0);
      expect(deleteLabel).toHaveBeenCalledTimes(1);
    });

    it('keeps a changed label when the server side of a deletion is chosen', async () => {
      const model = await pendingDelete(existing);
      const server = { ...existing, contributor: 'theirs' };
      latest([server]);
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale);
      await model.updateLabels();
      latest([server]);

      expect(await model.resolveLabelConflict({ 'test-label.delete': 'server' })).toBe(true);
      expect(model.labels.value[existing.name]).toEqual(server);
      expect(model.deletedLabels.value.size).toBe(0);
      expect(deleteLabel).toHaveBeenCalledTimes(1);
    });

    it('accepts Server when a conflicting deletion has since disappeared', async () => {
      const model = await pendingDelete(existing);
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale);
      latest([{ ...existing, contributor: 'theirs' }]);
      await model.updateLabels();
      const replacement = { ...existing, uuid: 'replacement', contributor: 'theirs' };
      latest([replacement]);
      expect(await model.resolveLabelConflict({ 'test-label.delete': 'server' })).toBe('changed');
      latest([]);
      expect(await model.resolveLabelConflict({ 'test-label.delete': 'server' })).toBe('changed');
      latest([]);
      expect(await model.resolveLabelConflict({ 'test-label.delete': 'server' })).toBe(true);
      expect(model.labels.value[existing.name]).toBeUndefined();
      expect(model.deletedLabels.value.size).toBe(0);
      expect(model.resolvedDeletedUuids.value.has(replacement.uuid)).toBe(true);
    });

    it('keeps a conflict open while a Mine write runs and settles it in the original editor', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      const server = { ...existing, contributor: 'theirs' };
      vi.mocked(updateLabel).mockRejectedValueOnce(stale).mockImplementationOnce(async () => {
        model.cancelLabelConflict();
        expect(model.labelConflicts.value).toHaveLength(1);
        return undefined;
      });
      latest([server]);
      await model.updateLabels();
      latest([server]);

      expect(await model.resolveLabelConflict({ 'test-label.contributor': 'mine' })).toBe(true);
      expect(model.labels.value[existing.name]).toEqual({ ...server, contributor: 'mine' });
      expect(model.labelConflicts.value).toEqual([]);
    });

    it('cleans up a committed deletion even if its conflict is cancelled during the write', async () => {
      const model = await pendingDelete(existing);
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale).mockImplementationOnce(async () => {
        model.cancelLabelConflict();
      });
      latest([{ ...existing, contributor: 'theirs' }]);
      await model.updateLabels();
      latest([{ ...existing, contributor: 'theirs' }]);
      expect(await model.resolveLabelConflict({ 'test-label.delete': 'mine' })).toBe(true);
      expect(model.labels.value[existing.name]).toBeUndefined();
      expect(model.deletedLabels.value.size).toBe(0);
    });

    it('requires a deliberate choice before deleting a changed label', async () => {
      const model = await pendingDelete(existing);
      latest([{ ...existing, contributor: 'theirs' }]);
      vi.mocked(deleteLabel).mockRejectedValueOnce(stale).mockResolvedValueOnce(undefined);
      await model.updateLabels();
      latest([{ ...existing, contributor: 'theirs' }]);
      expect(await model.resolveLabelConflict({ 'test-label.delete': 'mine' })).toBe(true);
      expect(deleteLabel).toHaveBeenCalledTimes(2);
      expect(model.deletedLabels.value.size).toBe(0);
    });

    it('does not clear another flaw’s conflicts if replacement fails after navigation', async () => {
      const { useFlaw, useFlawLabels } = await useMocks();
      const model = useFlawLabels([]);
      const mine = { ...baseLabel, name: 'new' };
      const server = { ...mine, uuid: 'server-label' };
      model.labels.value.new = mine;
      model.newLabels.value.add('new');
      latest([server]);
      vi.mocked(createLabel).mockRejectedValueOnce(duplicate);
      await model.updateLabels();
      latest([server]);
      vi.mocked(updateLabel).mockImplementationOnce(async () => {
        useFlaw().setFlaw({ ...useFlaw().flaw.value, uuid: 'another-flaw' });
        const other = useFlawLabels([]);
        other.labels.value.new = mine;
        other.newLabels.value.add('new');
        latest([server]);
        vi.mocked(createLabel).mockRejectedValueOnce(duplicate);
        await other.updateLabels();
        throw new Error('first flaw creation failed');
      });

      expect(await model.resolveLabelConflict({ 'new.create': 'mine' })).toBe(false);
      expect(model.labelConflicts.value).toEqual([{ name: 'new', field: 'create', mine, server }]);
      expect(model.newLabels.value.has('new')).toBe(true);
    });

    it('keeps edits if the refresh fails', async () => {
      const model = await pendingEdit(existing, { contributor: 'mine' });
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      vi.mocked(getFlaw).mockRejectedValueOnce(new Error('network'));
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(model.updatedLabels.value.has(existing.name)).toBe(true);
    });

    it('does not mark a new editor for recheck when the old retry fails after navigation', async () => {
      const { useFlaw, useFlawLabels } = await useMocks();
      const first = useFlawLabels([existing]);
      first.labels.value[existing.name] = { ...existing, contributor: 'mine' };
      first.updatedLabels.value.add(existing.name);
      let rejectRetry!: (error: unknown) => void;
      vi.mocked(updateLabel).mockRejectedValueOnce(stale)
        .mockImplementationOnce(() => new Promise((_, reject) => { rejectRetry = reject; }));
      latest([{ ...existing, state: StateEnum.Req }]);
      latest([{ ...existing, state: StateEnum.Req }]);
      const saving = first.updateLabels();
      await vi.waitFor(() => expect(updateLabel).toHaveBeenCalledTimes(2));
      useFlaw().setFlaw({ ...useFlaw().flaw.value, uuid: 'another-flaw' });
      const second = useFlawLabels([existing]);
      second.labels.value[existing.name] = { ...existing, contributor: 'other' };
      second.updatedLabels.value.add(existing.name);
      rejectRetry(stale);
      expect(await saving).toEqual({ hasErrors: true });
      vi.mocked(updateLabel).mockResolvedValueOnce(undefined);
      expect(await second.updateLabels()).toEqual({ hasErrors: false });
      expect(updateLabel).toHaveBeenCalledTimes(3);
    });

    it('does not apply a stale response after navigating to another flaw', async () => {
      const { useFlaw, useFlawLabels } = await useMocks();
      const model = useFlawLabels([existing]);
      model.labels.value[existing.name] = { ...existing, contributor: 'mine' };
      model.updatedLabels.value.add(existing.name);
      vi.mocked(updateLabel).mockRejectedValueOnce(stale);
      vi.mocked(getFlaw).mockImplementationOnce(async () => {
        useFlaw().setFlaw({ ...useFlaw().flaw.value, uuid: 'another-flaw' });
        return { labels: [existing] } as Awaited<ReturnType<typeof getFlaw>>;
      });
      expect(await model.updateLabels()).toEqual({ hasErrors: true });
      expect(updateLabel).toHaveBeenCalledTimes(1);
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

    it('preserves a confirmed constructor label when a refresh fails', async () => {
      const { useFlawLabels } = await useMocks();
      const model = useFlawLabels([]);
      const named = { ...saved, name: 'constructor' };
      model.resolvedLabels.value.constructor = named;

      expect(model.applyConfirmedLabels([])).toEqual([named]);
      expect(model.labels.value.constructor).toEqual(named);
    });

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
      { name: 'unfamiliar intermediate snapshot after confirmed write',
        accepted: saved,
        wrote: true,
        refreshed: [mixed],
        expected: [saved] },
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
