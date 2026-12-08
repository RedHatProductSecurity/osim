import { reactive } from 'vue';

import { mount } from '@vue/test-utils';

import EditableList from '@/widgets/EditableList/EditableList.vue';

function row(overrides: Record<string, any> = {}) {
  return {
    uuid: 'row-a',
    url: 'https://example.com/a',
    updated_dt: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

function mountList(items: any[]) {
  return mount(EditableList, {
    props: { mode: 'edit', entityName: 'Reference', modelValue: items },
    slots: {
      'create-form': '<span />',
      'edit-form': '<span />',
      'modal-body': '<span />',
      'modal-footer': '<span />',
      'modal-header': '<span />',
      'default': '<span />',
    },
  });
}

function saveButton(wrapper: ReturnType<typeof mountList>) {
  return wrapper.find('button.btn-primary');
}

function emittedSave(wrapper: ReturnType<typeof mountList>, call: number): any[] {
  return (wrapper.emitted('item:save') as any[][])[call][0];
}

describe('editableList', () => {
  it('baselines accepted rows so edits made while the save was pending stay modified', async () => {
    const items = reactive([row(), row({ uuid: 'row-b', url: 'https://example.com/b' })]);
    const wrapper = mountList(items);

    // The save submits the edited first row.
    items[0].url = 'https://example.com/a-edited';
    await saveButton(wrapper).trigger('click');
    expect(emittedSave(wrapper, 0)).toEqual([items[0]]);

    // Edits land in both rows while the save request is in flight.
    items[0].url = 'https://example.com/a-edited-more';
    items[1].url = 'https://example.com/b-edited';

    // The server accepted the submitted value of the first row.
    const accepted = row({ url: 'https://example.com/a-edited', updated_dt: '2024-06-01T00:00:00Z' });
    wrapper.vm.onSaveComplete([accepted]);

    // Both in-flight edits stay modified: the next save still submits them.
    await saveButton(wrapper).trigger('click');
    expect(emittedSave(wrapper, 1)).toEqual([items[0], items[1]]);
  });

  it('restores the accepted row on cancel, not the draft edited while the save was pending', async () => {
    const items = reactive([row()]);
    const wrapper = mountList(items);

    // Open the editor and edit the row.
    await wrapper.find('.bi-pencil').trigger('click');
    items[0].url = 'https://example.com/a-edited';

    // The save runs while the editor is open; a further edit lands after
    // submission, while the request is in flight.
    await saveButton(wrapper).trigger('click');
    items[0].url = 'https://example.com/a-edited-more';
    const accepted = row({ url: 'https://example.com/a-edited', updated_dt: '2024-06-01T00:00:00Z' });
    wrapper.vm.onSaveComplete([accepted]);

    // Cancel restores the server-accepted value, not the in-flight draft.
    await wrapper.find('.bi-x').trigger('click');
    expect(items[0]).toEqual(accepted);
  });

  it('keeps the edit snapshot of rows the save did not write', async () => {
    const items = reactive([row(), row({ uuid: 'row-b', url: 'https://example.com/b' })]);
    const wrapper = mountList(items);

    // The editor is open on the untouched second row while the first row saves.
    await wrapper.findAll('.bi-pencil')[1].trigger('click');
    items[1].url = 'https://example.com/b-edited-in-editor';
    items[0].url = 'https://example.com/a-edited';
    await saveButton(wrapper).trigger('click');

    const accepted = row({ url: 'https://example.com/a-edited', updated_dt: '2024-06-01T00:00:00Z' });
    wrapper.vm.onSaveComplete([accepted]);

    // Cancel on the unsaved row still restores the pre-edit value.
    await wrapper.find('.bi-x').trigger('click');
    expect(items[1]).toEqual(row({ uuid: 'row-b', url: 'https://example.com/b' }));
  });

  it('keeps rows the save could not give a server identity in the unsaved pipeline', async () => {
    const items = reactive([row(), row({ uuid: '', url: 'https://example.com/new', updated_dt: null })]);
    const wrapper = mountList(items);

    await saveButton(wrapper).trigger('click');
    // The create hands back no uuid, so nothing accepted identifies the row.
    wrapper.vm.onSaveComplete([]);

    // The uuid-less row still counts as unsaved local work.
    await saveButton(wrapper).trigger('click');
    expect(emittedSave(wrapper, 1)).toEqual([items[1]]);
  });

  it('falls back to the live rows when no accepted items are given', async () => {
    const items = reactive([row()]);
    const wrapper = mountList(items);

    items[0].url = 'https://example.com/a-edited';
    wrapper.vm.onSaveComplete();

    await saveButton(wrapper).trigger('click');
    expect(emittedSave(wrapper, 0)).toEqual([]);
  });

  it('restores the edited row by uuid after a merge removes a row before it', async () => {
    const items = reactive([
      row(),
      row({ uuid: 'row-b', url: 'https://example.com/b' }),
      row({ uuid: 'row-c', url: 'https://example.com/c' }),
    ]);
    const wrapper = mountList(items);

    // Open the editor on the middle row and edit it.
    await wrapper.findAll('.bi-pencil')[1].trigger('click');
    items[1].url = 'https://example.com/b-edited';

    // A background merge removes the first row, shifting the edited row up.
    items.splice(0, 1);

    await wrapper.find('.bi-x').trigger('click');

    // Cancel restores the edited row by its uuid, not whichever row now sits
    // at the index the editor opened on.
    expect(items[0]).toEqual(row({ uuid: 'row-b', url: 'https://example.com/b' }));
    expect(items[1]).toEqual(row({ uuid: 'row-c', url: 'https://example.com/c' }));
  });

  it('closes the editor without restoring when the merge removed the edited row', async () => {
    const items = reactive([
      row(),
      row({ uuid: 'row-b', url: 'https://example.com/b' }),
      row({ uuid: 'row-c', url: 'https://example.com/c' }),
    ]);
    const wrapper = mountList(items);

    await wrapper.findAll('.bi-pencil')[1].trigger('click');
    items[1].url = 'https://example.com/b-edited';

    // The merge removes the row being edited; the third row shifts into its
    // index, so the editor's cancel button now sits on a different row.
    items.splice(1, 1);

    await wrapper.find('.bi-x').trigger('click');

    // Nothing was restored over the shifted row, and the editor closed.
    expect(items).toEqual([row(), row({ uuid: 'row-c', url: 'https://example.com/c' })]);
    expect(wrapper.find('.bi-x').exists()).toBe(false);
  });
});
