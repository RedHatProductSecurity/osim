import { flushPromises } from '@vue/test-utils';

import { useFlawLabels } from '@/composables/useFlawLabels';
import { useFlaw } from '@/composables/useFlaw';

import { mountWithConfig } from '@/__tests__/helpers';
import { FlawLabelTypeEnum } from '@/types/zodFlaw';
import { StateEnum } from '@/generated-client';

import FlawLabelsTable from '../FlawLabelsTable.vue';
import FlawLabelTableEditingRow from '../FlawLabelTableEditingRow.vue';

vi.mock('@/services/LabelsService', () => ({
  fetchLabels: vi.fn().mockResolvedValue([
    { type: 'context_based', name: 'test' },
    { type: 'context_based', name: 'test1' },
    { type: 'bu', name: 'core_bu' },
  ]),
}));

const originalLabel = {
  uuid: 'test-uuid',
  type: FlawLabelTypeEnum.CONTEXT_BASED,
  name: 'test',
  state: StateEnum.New,
  contributor: 'original',
};

const mountFlawLabelsTable = (props = {}) => mountWithConfig(FlawLabelsTable, {
  props: {
    modelValue: [
      { type: FlawLabelTypeEnum.CONTEXT_BASED, name: 'test', contributor: 'skynet', state: StateEnum.New },
    ],
    ...props,
  },
});

describe('flawLabelsTable', () => {
  it('should render flaw labels table', async () => {
    const wrapper = mountFlawLabelsTable();
    await flushPromises();

    expect(wrapper.html()).toMatchSnapshot();
  });

  it('should handle add label', async () => {
    const wrapper = mountFlawLabelsTable();
    const { areLabelsUpdated } = useFlawLabels();
    await flushPromises();

    await wrapper.find('.table-new-row td').trigger('click');
    const editRow = wrapper.findComponent(FlawLabelTableEditingRow);
    editRow.vm.$emit('save', {
      type: FlawLabelTypeEnum.CONTEXT_BASED,
      name: 'test1',
      contributor: 'skynet',
      state: StateEnum.New,
    });
    await flushPromises();

    expect(areLabelsUpdated.value).toBe(true);
    expect(wrapper.html()).toMatchSnapshot();
  });

  it('should handle edit label', async () => {
    const wrapper = mountFlawLabelsTable();
    const { areLabelsUpdated } = useFlawLabels();
    await flushPromises();

    await wrapper.find('button[title="Edit label"]').trigger('click');
    const editRow = wrapper.findComponent(FlawLabelTableEditingRow);
    editRow.vm.$emit('save', {
      type: FlawLabelTypeEnum.CONTEXT_BASED,
      name: 'test1',
      contributor: 'skynet',
      state: StateEnum.New,
    });
    await flushPromises();

    expect(areLabelsUpdated.value).toBe(true);
    expect(wrapper.html()).toMatchSnapshot();
  });

  it('does not allow editing a new label while its create is saving', async () => {
    const wrapper = mountFlawLabelsTable();
    const { labels, newLabels, savingLabels } = useFlawLabels();
    await flushPromises();
    labels.value.test1 = { name: 'test1', type: FlawLabelTypeEnum.CONTEXT_BASED, state: StateEnum.New };
    newLabels.value.add('test1');
    savingLabels.value = true;
    await flushPromises();
    const row = wrapper.findAll('tbody tr').find(item => item.text().includes('test1'))!;
    expect(row.find('button[title="Edit label"]').attributes('disabled')).toBeDefined();
    savingLabels.value = false;
    await flushPromises();
    expect(row.find('button[title="Edit label"]').attributes('disabled')).toBeUndefined();
  });

  it('allows editing a label named constructor without a pending conflict', async () => {
    const wrapper = mountFlawLabelsTable({ modelValue: [{ ...originalLabel, name: 'constructor' }] });
    await flushPromises();

    await wrapper.find('button[title="Edit label"]').trigger('click');
    expect(wrapper.findComponent(FlawLabelTableEditingRow).exists()).toBe(true);
    expect(wrapper.findComponent(FlawLabelTableEditingRow).find('input').attributes('disabled')).toBeUndefined();
  });

  it('keeps a conflicting draft mounted and disabled until the conflict is cancelled', async () => {
    const wrapper = mountFlawLabelsTable();
    const { pendingConflict } = useFlawLabels();
    await flushPromises();
    await wrapper.find('button[title="Edit label"]').trigger('click');
    await wrapper.findComponent(FlawLabelTableEditingRow).find('input').setValue('draft contributor');
    pendingConflict.value.test = { kind: 'update',
      name: 'test',
      mine: {
        name: 'test', type: FlawLabelTypeEnum.CONTEXT_BASED,
      } };
    await flushPromises();
    const editor = wrapper.findComponent(FlawLabelTableEditingRow);
    expect(editor.find('input').element.value).toBe('draft contributor');
    expect(editor.find('input').attributes('disabled')).toBeDefined();
    pendingConflict.value = {};
    await flushPromises();
    expect(wrapper.findComponent(FlawLabelTableEditingRow).find('input').element.value).toBe('draft contributor');
    expect(wrapper.findComponent(FlawLabelTableEditingRow).find('input').attributes('disabled')).toBeUndefined();
  });

  it('refreshes untouched draft fields when a server row is accepted', async () => {
    const original = originalLabel;
    const wrapper = mountFlawLabelsTable({ modelValue: [original] });
    const { labels, updatedLabels } = useFlawLabels();
    await flushPromises();
    await wrapper.find('button[title="Edit label"]').trigger('click');
    await wrapper.findComponent(FlawLabelTableEditingRow).find('input').setValue('local contributor');
    labels.value.test = { ...original, state: StateEnum.Req };
    await flushPromises();
    const editor = wrapper.findComponent(FlawLabelTableEditingRow);
    expect(editor.find('select').element.value).toBe(StateEnum.Req);
    expect(editor.find('input').element.value).toBe('local contributor');
    await editor.find('input').trigger('blur');
    await editor.find('button[title="Save"]').trigger('click');
    expect(updatedLabels.value.has('test')).toBe(true);
    expect(labels.value.test).toMatchObject({ state: StateEnum.Req, contributor: 'local contributor' });
  });

  it('blocks a typed contributor draft when the server changes that contributor before blur', async () => {
    const wrapper = mountFlawLabelsTable({ modelValue: [originalLabel] });
    const { labels, updatedLabels } = useFlawLabels();
    await flushPromises();
    await wrapper.find('button[title="Edit label"]').trigger('click');
    const editor = wrapper.findComponent(FlawLabelTableEditingRow);
    await editor.find('input').setValue('local contributor');
    labels.value.test = { ...originalLabel, contributor: 'server' };
    await flushPromises();
    expect(editor.find('input').element.value).toBe('local contributor');
    expect(editor.find('button:disabled').attributes('title')).toContain('Cancel and reopen');
    await editor.find('input').trigger('blur');
    await editor.find('button:disabled').trigger('click');
    expect(updatedLabels.value.size).toBe(0);
  });

  it('keeps server metadata when saving a draft after a row refresh', async () => {
    const wrapper = mountFlawLabelsTable({ modelValue: [originalLabel] });
    const { labels } = useFlawLabels();
    await flushPromises();
    await wrapper.find('button[title="Edit label"]').trigger('click');
    const editor = wrapper.findComponent(FlawLabelTableEditingRow);
    await editor.find('input').setValue('local contributor');
    labels.value.test = { ...originalLabel, relevant: false };
    await flushPromises();
    await editor.find('input').trigger('blur');
    await editor.find('button[title="Save"]').trigger('click');
    expect(labels.value.test).toMatchObject({ contributor: 'local contributor', relevant: false });
  });

  it('does not save an untouched draft after adopting server fields', async () => {
    const original = originalLabel;
    const wrapper = mountFlawLabelsTable({ modelValue: [original] });
    const { labels, updatedLabels } = useFlawLabels();
    await flushPromises();
    await wrapper.find('button[title="Edit label"]').trigger('click');
    labels.value.test = { ...original, state: StateEnum.Req, contributor: 'server' };
    await flushPromises();
    const editor = wrapper.findComponent(FlawLabelTableEditingRow);
    expect(editor.find('select').element.value).toBe(StateEnum.Req);
    expect(editor.find('input').element.value).toBe('server');
    await editor.find('input').trigger('blur');
    await editor.find('button[title="Save"]').trigger('click');
    expect(updatedLabels.value.size).toBe(0);
    expect(labels.value.test).toMatchObject({ state: StateEnum.Req, contributor: 'server' });
  });

  it('keeps flaw B label actions enabled while flaw A saves', async () => {
    const wrapper = mountFlawLabelsTable();
    const { flaw } = useFlaw();
    const { labelLockFlawUuid, savingLabels } = useFlawLabels();
    await flushPromises();
    labelLockFlawUuid.value = 'flaw-A';
    savingLabels.value = true;
    await flushPromises();
    expect(wrapper.find('button[title="Edit label"]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('.table-new-row').exists()).toBe(true);
    labelLockFlawUuid.value = flaw.value.uuid;
    await flushPromises();
    expect(wrapper.find('button[title="Edit label"]').attributes('disabled')).toBeDefined();
    savingLabels.value = false;
    labelLockFlawUuid.value = undefined;
  });

  it('requires a new choice when the server changes a field edited in the open draft', async () => {
    const original = originalLabel;
    const wrapper = mountFlawLabelsTable({ modelValue: [original] });
    const { labels, updatedLabels } = useFlawLabels();
    await flushPromises();
    await wrapper.find('button[title="Edit label"]').trigger('click');
    await wrapper.findComponent(FlawLabelTableEditingRow).find('select').setValue(StateEnum.Req);
    labels.value.test = { ...original, state: StateEnum.Done };
    await flushPromises();
    const editor = wrapper.findComponent(FlawLabelTableEditingRow);
    expect(editor.find('button[title="Cancel"]').attributes('disabled')).toBeUndefined();
    expect(editor.find('button:disabled').attributes('title')).toContain('Cancel and reopen');
    expect(updatedLabels.value.has('test')).toBe(false);
    await editor.find('button[title="Cancel"]').trigger('click');
    await wrapper.find('button[title="Edit label"]').trigger('click');
    expect(wrapper.findComponent(FlawLabelTableEditingRow).find('select').element.value).toBe(StateEnum.Done);
  });

  it('locks all label actions during reconciliation', async () => {
    const wrapper = mountFlawLabelsTable();
    const { savingLabels } = useFlawLabels();
    await flushPromises();
    savingLabels.value = true;
    await flushPromises();
    expect(wrapper.find('button[title="Edit label"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('button[title="Delete label"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('.table-new-row').exists()).toBe(false);
    savingLabels.value = false;
  });

  it('keeps an open label draft mounted and disabled during a save', async () => {
    const wrapper = mountFlawLabelsTable();
    const { savingLabels } = useFlawLabels();
    await flushPromises();
    await wrapper.find('button[title="Edit label"]').trigger('click');
    const editRow = wrapper.findComponent(FlawLabelTableEditingRow);
    const input = editRow.find('input');
    await input.setValue('draft contributor');
    savingLabels.value = true;
    await flushPromises();
    expect(wrapper.findComponent(FlawLabelTableEditingRow).exists()).toBe(true);
    expect(wrapper.findComponent(FlawLabelTableEditingRow).find('input').element.value).toBe('draft contributor');
    expect(wrapper.findComponent(FlawLabelTableEditingRow).find('button[title="Save"]')
      .attributes('disabled')).toBeDefined();
    savingLabels.value = false;
  });

  it('should not queue a redundant update for a still-unsaved new label', async () => {
    const wrapper = mountFlawLabelsTable();
    const { newLabels, updatedLabels } = useFlawLabels();
    await flushPromises();

    await wrapper.find('.table-new-row td').trigger('click');
    let editRow = wrapper.findComponent(FlawLabelTableEditingRow);
    editRow.vm.$emit('save', {
      type: FlawLabelTypeEnum.CONTEXT_BASED,
      name: 'test1',
      contributor: 'skynet',
      state: StateEnum.New,
    });
    await flushPromises();

    expect(newLabels.value.has('test1')).toBe(true);

    // edit the same label before it has ever been persisted (no uuid yet)
    const newRow = wrapper.findAll('tbody tr').find(row => row.text().includes('test1'))!;
    await newRow.find('button[title="Edit label"]').trigger('click');
    editRow = wrapper.findComponent(FlawLabelTableEditingRow);
    editRow.vm.$emit('save', {
      type: FlawLabelTypeEnum.CONTEXT_BASED,
      name: 'test1',
      contributor: 'agent-smith',
      state: StateEnum.New,
    });
    await flushPromises();

    expect(newLabels.value.has('test1')).toBe(true);
    expect(updatedLabels.value.has('test1')).toBe(false);
  });

  it.each([FlawLabelTypeEnum.CONTEXT_BASED, FlawLabelTypeEnum.BU])(
    'should allow editing fields on a %s label',
    async (type) => {
      const label = { uuid: 'test-uuid', type, name: 'test', contributor: 'skynet', state: StateEnum.New };
      const wrapper = mountFlawLabelsTable({ modelValue: [label] });
      const { labels, updatedLabels } = useFlawLabels();
      await flushPromises();

      await wrapper.find('button[title="Edit label"]').trigger('click');
      const editRow = wrapper.findComponent(FlawLabelTableEditingRow);
      await editRow.find('input').setValue('agent-smith');
      await editRow.find('input').trigger('blur');
      await editRow.find('button[title="Save"]').trigger('click');

      expect(labels.value.test).toEqual(expect.objectContaining({ ...label, contributor: 'agent-smith' }));
      expect(updatedLabels.value.has('test')).toBe(true);
    },
  );

  it.each([FlawLabelTypeEnum.WORKFLOW, FlawLabelTypeEnum.ALIAS, FlawLabelTypeEnum.PRODUCT_FAMILY])(
    'should not allow editing fields on a %s label',
    async (type) => {
      const wrapper = mountFlawLabelsTable({
        modelValue: [{ uuid: 'test-uuid', type, name: 'test', state: StateEnum.New }],
      });
      await flushPromises();

      expect(wrapper.find('button[title="Edit label"]').exists()).toBe(false);
      const editButton = wrapper.find('button:disabled');
      expect(editButton.exists()).toBe(true);
      await editButton.trigger('click');
      expect(wrapper.findComponent(FlawLabelTableEditingRow).exists()).toBe(false);
    },
  );

  it('should not allow field editing of a newly added workflow label', async () => {
    const wrapper = mountFlawLabelsTable({ modelValue: [] });
    await flushPromises();

    await wrapper.find('.table-new-row td').trigger('click');
    const editRow = wrapper.findComponent(FlawLabelTableEditingRow);
    await editRow.find('select[title="Label type"]').setValue(FlawLabelTypeEnum.WORKFLOW);
    await editRow.find('input[placeholder="Enter workflow label name"]').setValue('approved');
    await editRow.find('button[title="Save"]').trigger('click');

    expect(useFlawLabels().newLabels.value.has('approved')).toBe(true);
    expect(wrapper.find('button[title="Edit label"]').exists()).toBe(false);
    expect(wrapper.find('button:disabled').exists()).toBe(true);
    expect(wrapper.findComponent(FlawLabelTableEditingRow).exists()).toBe(false);
  });

  it('should handle delete label', async () => {
    const wrapper = mountFlawLabelsTable();
    const { areLabelsUpdated } = useFlawLabels();
    await flushPromises();

    await wrapper.find('button[title="Delete label"]').trigger('click');
    await flushPromises();

    expect(areLabelsUpdated.value).toBe(true);
    expect(wrapper.html()).toMatchSnapshot();
  });

  it('should not offer creating a BU label', async () => {
    const wrapper = mountFlawLabelsTable();
    const { newLabels } = useFlawLabels();
    await flushPromises();

    await wrapper.find('.table-new-row td').trigger('click');
    const editRow = wrapper.findComponent(FlawLabelTableEditingRow);
    const typeValues = editRow.find('select[title="Label type"]').findAll('option')
      .map(option => option.attributes('value'));
    expect(typeValues).not.toContain(FlawLabelTypeEnum.BU);

    editRow.vm.$emit('save', {
      type: FlawLabelTypeEnum.BU,
      name: 'core_bu',
      contributor: '',
      state: StateEnum.New,
    });
    await flushPromises();

    expect(newLabels.value.has('core_bu')).toBe(false);
  });

  it('should handle undo delete label', async () => {
    const wrapper = mountFlawLabelsTable();
    const { areLabelsUpdated } = useFlawLabels();
    await flushPromises();

    await wrapper.find('button[title="Delete label"]').trigger('click');
    await flushPromises();

    await wrapper.find('button[title="Undo delete"]').trigger('click');
    await flushPromises();

    expect(areLabelsUpdated.value).toBe(false);
    expect(wrapper.html()).toMatchSnapshot();
  });

  it.each([
    FlawLabelTypeEnum.WORKFLOW,
    FlawLabelTypeEnum.PRODUCT_FAMILY,
    FlawLabelTypeEnum.ALIAS,
  ])('should disable edit button for %s labels', async (type) => {
    const wrapper = mountFlawLabelsTable({
      modelValue: [
        { type, name: 'test-label', contributor: '', state: StateEnum.New },
      ],
    });
    await flushPromises();

    const editButton = wrapper.find('.actions button');
    expect(editButton.attributes('disabled')).toBeDefined();
  });

  it.each([
    FlawLabelTypeEnum.CONTEXT_BASED,
    FlawLabelTypeEnum.BU,
  ])('should enable edit button for %s labels', async (type) => {
    const wrapper = mountFlawLabelsTable({
      modelValue: [
        { type, name: 'test-label', contributor: '', state: StateEnum.New },
      ],
    });
    await flushPromises();

    const editButton = wrapper.find('button[title="Edit label"]');
    expect(editButton.exists()).toBe(true);
    expect(editButton.attributes('disabled')).toBeUndefined();
  });

  it.each([
    FlawLabelTypeEnum.PRODUCT_FAMILY,
    FlawLabelTypeEnum.BU,
  ])('should not show delete button for %s labels', async (type) => {
    const wrapper = mountFlawLabelsTable({
      modelValue: [
        { type, name: 'test-label', contributor: '', state: StateEnum.New },
      ],
    });
    await flushPromises();

    expect(wrapper.find('button[title="Delete label"]').exists()).toBe(false);
  });

  it.each([
    FlawLabelTypeEnum.WORKFLOW,
    FlawLabelTypeEnum.ALIAS,
  ])('should show delete button for %s labels', async (type) => {
    const wrapper = mountFlawLabelsTable({
      modelValue: [
        { type, name: 'test-label', contributor: '', state: StateEnum.New },
      ],
    });
    await flushPromises();

    expect(wrapper.find('button[title="Delete label"]').exists()).toBe(true);
  });

  it.each([
    FlawLabelTypeEnum.WORKFLOW,
    FlawLabelTypeEnum.PRODUCT_FAMILY,
    FlawLabelTypeEnum.ALIAS,
  ])('should not apply strikethrough to %s labels without relevant field', async (type) => {
    const wrapper = mountFlawLabelsTable({
      modelValue: [
        { type, name: 'test-label', contributor: '', state: StateEnum.New },
      ],
    });
    await flushPromises();

    const nameTd = wrapper.findAll('td')[2];
    expect(nameTd.classes()).not.toContain('text-decoration-line-through');
    expect(nameTd.attributes('title')).toBeUndefined();
  });

  it('should apply strikethrough to labels with relevant explicitly false', async () => {
    const wrapper = mountFlawLabelsTable({
      modelValue: [
        { type: FlawLabelTypeEnum.CONTEXT_BASED, name: 'test', contributor: '', state: StateEnum.New, relevant: false },
      ],
    });
    await flushPromises();

    const nameTd = wrapper.findAll('td')[2];
    expect(nameTd.classes()).toContain('text-decoration-line-through');
    expect(nameTd.attributes('title')).toBe('Associated affect was removed');
  });
});
