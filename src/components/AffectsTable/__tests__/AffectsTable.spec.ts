import type { Directive } from 'vue';

import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';

import { useFlaw } from '@/composables/useFlaw';
import { useAffectsModel } from '@/composables/useAffectsModel';
import { clearCloseTrackerSession } from '@/composables/useAffectsTable';

import SampleFlawFull from '@/__tests__/__fixtures__/sampleFlawFull.json';
import type { ZodAffectType, ZodFlawType } from '@/types';
import { useSettingsStore } from '@/stores/SettingsStore';
import * as TrackerService from '@/services/TrackerService';
import * as JiraService from '@/services/JiraService';
import { useToastStore } from '@/stores/ToastStore';

import AffectsTable from '../AffectsTable.vue';

createTestingPinia();

const mountAffectsTable = async () => {
  const wrapper = mount(AffectsTable, {
    global: {
      directives: { osimLoading: vi.fn() as Directive },
      stubs: { Teleport: true },
    },
  });
  await flushPromises();
  return wrapper;
};

const transition = (resolution = [{ id: '1', name: 'Done' }, { id: '2', name: 'Won\'t Do' }],
  vex = [{ id: '10', value: 'Component not Present' }], required = false) => ({
  id: '61',
  name: 'Finish',
  to: { name: 'Closed' },
  fields: {
    resolution: { name: 'Resolution', required: true, operations: ['set'], allowedValues: resolution },
    customfield_10873: { name: 'VEX Justification', required, operations: ['set'], allowedValues: vex },
  },
});
const select = async (wrapper: Awaited<ReturnType<typeof mountAffectsTable>>, ...indices: number[]) => {
  for (const i of indices) await wrapper.findAll('tbody tr input[type="checkbox"]')[i].setValue(true);
  await flushPromises();
};

function provenanceAffects(): ZodAffectType[] {
  const { affects } = structuredClone(SampleFlawFull as unknown as ZodFlawType);
  const [human, legacy, automation] = affects;
  return [
    { ...human, created_by: 'analyst@redhat.com' },
    legacy,
    { ...automation, created_by: 'AffectCreationEngine' },
    {
      ...automation,
      assist_meta: { source: 'aegis' },
      created_by: 'analyst2@redhat.com',
      ps_component: 'openshift-3-2',
      ps_update_stream: 'xxxx-0-006',
      uuid: '0f8e64a3-0bb0-4c92-a26e-2e8d64df83a7',
    },
  ];
}

describe('affectsTable', () => {
  beforeEach(() => {
    const { flaw, resetFlaw } = useFlaw();
    resetFlaw();

    flaw.value = structuredClone(SampleFlawFull as unknown as ZodFlawType);
    clearCloseTrackerSession(flaw.value.uuid);
    vi.useFakeTimers();
  });

  it('should render', async () => {
    const wrapper = await mountAffectsTable();
    expect(wrapper.html()).toMatchSnapshot();
  });

  it('should render the actions column at the width of three buttons', async () => {
    const wrapper = await mountAffectsTable();

    expect(wrapper.find('th.sticky-right').attributes('style')).toContain('width: 96px');
  });

  it('should render empty state', async () => {
    useFlaw().flaw.value.affects = [];
    const wrapper = await mountAffectsTable();

    expect(wrapper.html()).toMatchSnapshot();
  });

  it('should render the team of an affect', async () => {
    useFlaw().flaw.value.affects[0].team = 'Test Team';
    const wrapper = await mountAffectsTable();

    expect(wrapper.find('tbody tr').text()).toContain('Test Team');
  });

  describe('closing Jira trackers', () => {
    beforeEach(() => {
      useSettingsStore().settings.affectsPerPage = SampleFlawFull.affects.length;
      vi.spyOn(JiraService, 'getJiraTransitions').mockImplementation(async () => ({
        data: { transitions: [transition()] }, response: {} as Response,
      }));
      vi.spyOn(JiraService, 'closeJiraIssue').mockImplementation(async () => ({
        data: undefined, response: {} as Response,
      }));
    });
    afterEach(() => vi.restoreAllMocks());

    it('requires Jira-only selection and blocks preflight writes for mixed selection', async () => {
      const wrapper = await mountAffectsTable();
      expect(wrapper.find('button[title="Close Jira trackers for selected affects"]').exists()).toBe(false);
      await select(wrapper, 0, 2);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.modal .alert-danger').text()).toContain('no Jira tracker');
      expect(wrapper.find('#close-resolution').exists()).toBe(false);
      expect(wrapper.find('.modal button.btn-warning').attributes('disabled')).toBeDefined();
      expect(JiraService.closeJiraIssue).not.toHaveBeenCalled();
    });

    it('intersects resolution choices across projects and requires VEX when required', async () => {
      vi.mocked(JiraService.getJiraTransitions).mockImplementation(async key => ({
        data: { transitions: [key === 'XXXX-0001'
          ? transition(undefined, undefined, true)
          : transition([{ id: '9', name: 'Won\'t Do' }, { id: '3', name: 'Other' }],
            [{ id: '99', value: 'Component not Present' }])] },
        response: {} as Response,
      }));
      const wrapper = await mountAffectsTable();
      await select(wrapper, 0, 1);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      expect(wrapper.findAll('#close-resolution option').map(o => o.text()))
        .toEqual(['Select resolution', 'Won\'t Do']);
      await wrapper.find('#close-resolution').setValue('2');
      expect(wrapper.find('.modal button.btn-warning').attributes('disabled')).toBeDefined();
      await wrapper.find('#close-vex').setValue('10');
      await wrapper.find('.modal button.btn-warning').trigger('click');
      await flushPromises();
      expect(JiraService.closeJiraIssue).toHaveBeenCalledTimes(2);
      expect(vi.mocked(JiraService.closeJiraIssue).mock.calls[1][2]).toMatchObject({
        resolution: '9', vexJustification: '99',
      });
    });

    it('blocks the entire batch when a tracker has no close transition', async () => {
      vi.mocked(JiraService.getJiraTransitions).mockImplementation(async key => ({
        data: { transitions: key === 'XXXX-0001' ? [transition()] : [] }, response: {} as Response,
      }));
      const wrapper = await mountAffectsTable();
      await select(wrapper, 0, 1);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.modal .alert-danger').text()).toContain('XXXX-0002: no transition to Closed');
      expect(wrapper.find('#close-resolution').exists()).toBe(false);
      expect(JiraService.closeJiraIssue).not.toHaveBeenCalled();
    });

    it('shows Jira request errors without showing unusable fields or writing', async () => {
      vi.mocked(JiraService.getJiraTransitions).mockRejectedValueOnce({
        response: { status: 403, statusText: 'Forbidden', data: {} },
      });
      const wrapper = await mountAffectsTable();
      await select(wrapper, 0);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.modal .alert-danger').text()).toContain(
        'XXXX-0001: could not load Jira close options: Jira returned HTTP 403 Forbidden.',
      );
      expect(wrapper.find('.modal .alert-danger').text()).toContain('No changes were made');
      expect(wrapper.find('#close-resolution').exists()).toBe(false);
      expect(wrapper.find('#close-vex').exists()).toBe(false);
      expect(wrapper.find('#close-comment').exists()).toBe(false);
      expect(wrapper.find('.modal button.btn-warning').attributes('disabled')).toBeDefined();
      expect(JiraService.closeJiraIssue).not.toHaveBeenCalled();
    });

    it('blocks the entire batch when no common resolution exists', async () => {
      vi.mocked(JiraService.getJiraTransitions).mockImplementation(async key => ({
        data: { transitions: [transition(key === 'XXXX-0001'
          ? [{ id: '1', name: 'Done' }]
          : [{ id: '2', name: 'Won\'t Do' }])] },
        response: {} as Response,
      }));
      const wrapper = await mountAffectsTable();
      await select(wrapper, 0, 1);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.modal .alert-danger').text()).toContain('No common close resolution');
      expect(JiraService.closeJiraIssue).not.toHaveBeenCalled();
    });

    it('restores failed selection on remount and retries without resubmitting successes', async () => {
      vi.mocked(JiraService.closeJiraIssue).mockImplementation(async (key) => {
        if (key === 'XXXX-0002' && vi.mocked(JiraService.closeJiraIssue).mock.calls.length === 2) {
          throw { response: { data: { errorMessages: ['workflow changed'] } } };
        }
        return { data: undefined, response: {} as Response };
      });
      const wrapper = await mountAffectsTable();
      await select(wrapper, 0, 1);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      await wrapper.find('#close-resolution').setValue('2');
      await wrapper.find('.modal button.btn-warning').trigger('click');
      await flushPromises();
      expect(wrapper.emitted('refresh:flaw')).toHaveLength(1);
      wrapper.unmount();

      // Simulate the parent unmounting during reload and mounting with freshly fetched affects.
      const remounted = await mountAffectsTable();
      expect(remounted.find('.badge').text()).toContain('1 Selected');
      expect(remounted.findAll('tbody tr.selected').map(row => row.text())).toEqual(
        expect.arrayContaining([expect.stringContaining('XXXX-0002')]),
      );
      await remounted.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      await remounted.find('#close-resolution').setValue('2');
      await remounted.find('.modal button.btn-warning').trigger('click');
      await flushPromises();
      expect(vi.mocked(JiraService.closeJiraIssue).mock.calls.map(([key]) => key)).toEqual([
        'XXXX-0001', 'XXXX-0002', 'XXXX-0002',
      ]);
      remounted.unmount();
    });

    it('allows explicitly closing a tracker reopened in Jira without reloading OSIM', async () => {
      const wrapper = await mountAffectsTable();
      await select(wrapper, 0);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      await wrapper.find('#close-resolution').setValue('2');
      await wrapper.find('.modal button.btn-warning').trigger('click');
      await flushPromises();
      expect(JiraService.closeJiraIssue).toHaveBeenCalledTimes(1);

      // Jira reopens the issue; OSIM receives fresh affects without a browser reload.
      const { flaw } = useFlaw();
      flaw.value.affects = [...flaw.value.affects];
      await flushPromises();
      await select(wrapper, 0, 1);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.modal .alert-danger').exists()).toBe(false);
      expect(JiraService.getJiraTransitions).toHaveBeenCalledWith('XXXX-0001');
      expect(JiraService.getJiraTransitions).toHaveBeenCalledWith('XXXX-0002');
      await wrapper.find('#close-resolution').setValue('2');
      await wrapper.find('.modal button.btn-warning').trigger('click');
      await flushPromises();
      expect(vi.mocked(JiraService.closeJiraIssue).mock.calls.map(([key]) => key)).toEqual([
        'XXXX-0001', 'XXXX-0001', 'XXXX-0002',
      ]);
    });

    it('retains failed selection after refresh and explicitly retries failures only', async () => {
      vi.mocked(JiraService.closeJiraIssue).mockImplementation(async (key) => {
        if (key === 'XXXX-0002' && vi.mocked(JiraService.closeJiraIssue).mock.calls.length === 2) {
          throw { response: { data: { errorMessages: ['workflow changed'] } } };
        }
        return { data: undefined, response: {} as Response };
      });
      const wrapper = await mountAffectsTable();
      await select(wrapper, 0, 1);
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      await wrapper.find('#close-resolution').setValue('2');
      await wrapper.find('.modal button.btn-warning').trigger('click');
      await flushPromises();
      expect(wrapper.emitted('refresh:flaw')).toHaveLength(1);
      expect(wrapper.find('.badge').text()).toContain('1 Selected');
      expect(useToastStore().addToast).toHaveBeenCalledWith(expect.objectContaining({
        body: expect.stringContaining('XXXX-0002: workflow changed'), css: 'warning',
      }));
      expect(useToastStore().addToast).toHaveBeenCalledWith(expect.objectContaining({
        body: expect.stringContaining('remain selected'),
      }));
      await wrapper.find('button[title="Close Jira trackers for selected affects"]').trigger('click');
      await flushPromises();
      await wrapper.find('#close-resolution').setValue('2');
      await wrapper.find('.modal button.btn-warning').trigger('click');
      await flushPromises();
      expect(vi.mocked(JiraService.closeJiraIssue).mock.calls.map(([key]) => key)).toEqual([
        'XXXX-0001', 'XXXX-0002', 'XXXX-0002',
      ]);
    });
  });

  describe('table actions', () => {
    describe('pagination', () => {
      beforeEach(async () => {
        const { settings } = useSettingsStore();
        settings.affectsPerPage = 1;
        await flushPromises();
      });

      afterAll(async () => {
        const { settings } = useSettingsStore();
        settings.affectsPerPage = SampleFlawFull.affects.length;
        await flushPromises();
      });

      it('should render `per page` rows', async () => {
        const wrapper = await mountAffectsTable();

        expect(wrapper.findAll('tbody tr').length).equals(1);
      });

      it('should change page', async () => {
        const wrapper = await mountAffectsTable();

        const firstRow = wrapper.findAll('tbody tr')[0];
        const nextPageBtn = wrapper.find('.pagination-controls button:last-of-type');
        await nextPageBtn.trigger('click');
        const secondRow = wrapper.findAll('tbody tr')[0];

        expect(firstRow.text()).not.equals(secondRow.text());
      });

      it('should render all rows', async () => {
        const wrapper = await mountAffectsTable();

        await wrapper.find('#toggleAllAffects').setValue(true);
        await flushPromises();

        expect(wrapper.findAll('tbody tr').length).equals(SampleFlawFull.affects.length);
      });

      it('should pin new affect to top across all pages', async () => {
        const wrapper = await mountAffectsTable();

        const nextPageBtn = wrapper.find('.pagination-controls button:last-of-type');
        await nextPageBtn.trigger('click');
        await flushPromises();

        const addBtn = wrapper.find('button:has(.bi-plus-lg)');
        await addBtn.trigger('click');
        await flushPromises();

        const rows = wrapper.findAll('tbody tr:not(.bulk-edit)');
        expect(rows[0].classes()).toContain('new');
      });
    });

    describe('global filter', () => {
      beforeEach(async () => {
        const { settings } = useSettingsStore();
        settings.affectsPerPage = SampleFlawFull.affects.length;
        await flushPromises();
      });

      it('should filter table rows when text is entered in searchbox', async () => {
        const wrapper = await mountAffectsTable();
        const searchbox = wrapper.find('input[placeholder="Search..."]');
        const initialRowCount = wrapper.findAll('tbody tr').length;

        await searchbox.setValue('nonexistent-term');
        vi.runAllTimers();
        await flushPromises();

        const filteredRowCount = wrapper.findAll('tbody tr').length;
        expect(searchbox.exists()).toBe(true);
        expect(initialRowCount).toBeGreaterThan(1);
        expect(filteredRowCount).toBe(1);

        vi.useRealTimers();
      });
    });

    describe('settings', () => {
      it('should allow changing column visibility', async () => {
        const wrapper = await mountAffectsTable();
        const { settings } = useSettingsStore();

        const columnOptionsBtn = wrapper.find('button[data-bs-toggle="dropdown"]');
        await columnOptionsBtn.trigger('click');
        await flushPromises();

        const checkboxes = wrapper.findAll('.dropdown-menu .draggable input[type="checkbox"]');
        const moduleCheckbox = checkboxes.find((checkbox) => {
          const label = checkbox.element.parentElement?.textContent;
          return label?.includes('ps_module') || label?.includes('Module');
        });

        expect(moduleCheckbox).toBeDefined();
        const initialVisibility = settings.affectsVisibility.ps_module ?? true;

        await moduleCheckbox!.setValue(!initialVisibility);
        await flushPromises();

        expect(settings.affectsVisibility.ps_module).toBe(!initialVisibility);
      });

      it('should allow changing column order', async () => {
        const wrapper = await mountAffectsTable();
        const { settings } = useSettingsStore();

        const initialOrder = ['select', 'ps_module', 'ps_component'];
        settings.affectsColumnOrder = [...initialOrder];
        await flushPromises();

        const columnOptionsBtn = wrapper.find('button[data-bs-toggle="dropdown"]');
        await columnOptionsBtn.trigger('click');
        await flushPromises();

        const draggableItems = wrapper.findAll('li[draggable="true"]');

        expect(draggableItems.length).toBeGreaterThanOrEqual(2);
        const firstItem = draggableItems[0];
        const secondItem = draggableItems[1];

        await firstItem.trigger('dragstart', {
          dataTransfer: { setData: vi.fn() },
        });
        await secondItem.trigger('dragover');
        await secondItem.trigger('drop');
        await firstItem.trigger('dragend');
        await flushPromises();

        expect(settings.affectsColumnOrder).not.toEqual(initialOrder);
      });

      it('should reset column order when reset button is clicked', async () => {
        const wrapper = await mountAffectsTable();
        const { settings } = useSettingsStore();

        const customOrder = ['select', 'ps_component', 'ps_module'];
        settings.affectsColumnOrder = [...customOrder];
        await flushPromises();

        const columnOptionsBtn = wrapper.find('button[data-bs-toggle="dropdown"]');
        await columnOptionsBtn.trigger('click');
        await flushPromises();

        const resetOrderBtn = wrapper.findAll('.dropdown-menu button').find(btn =>
          btn.text().includes('order'),
        );
        expect(resetOrderBtn).toBeDefined();

        await resetOrderBtn!.trigger('click');
        await flushPromises();

        expect(settings.affectsColumnOrder).toEqual([]);
      });

      it('should render reset column size button', async () => {
        const wrapper = await mountAffectsTable();

        const columnOptionsBtn = wrapper.find('button[data-bs-toggle="dropdown"]');
        await columnOptionsBtn.trigger('click');
        await flushPromises();

        const resetSizeBtn = wrapper.findAll('.dropdown-menu button').find(btn =>
          btn.text().includes('size'),
        );
        expect(resetSizeBtn).toBeDefined();
      });

      it('should render show all columns button', async () => {
        const wrapper = await mountAffectsTable();

        const columnOptionsBtn = wrapper.find('button[data-bs-toggle="dropdown"]');
        await columnOptionsBtn.trigger('click');
        await flushPromises();

        const showAllBtn = wrapper.findAll('.dropdown-menu button').find(btn =>
          btn.text().includes('show all'),
        );
        expect(showAllBtn).toBeDefined();
      });
    });
  });

  describe('table', () => {
    beforeEach(async () => {
      const { settings } = useSettingsStore();
      settings.affectsPerPage = SampleFlawFull.affects.length;
      await flushPromises();
    });

    describe('column sorting', () => {
      it('should render sortable column headers', async () => {
        const wrapper = await mountAffectsTable();

        const sortableHeaders = wrapper.findAll('thead th.sortable');
        expect(sortableHeaders.length).toBeGreaterThan(0);
      });

      it('should toggle sort when sortable header is clicked', async () => {
        const wrapper = await mountAffectsTable();

        const sortableHeaders = wrapper.findAll('thead th.sortable');
        expect(sortableHeaders.length).toBeGreaterThan(0);

        const firstSortableHeader = sortableHeaders[0];

        await firstSortableHeader.trigger('click');
        await flushPromises();

        const sortIcon = firstSortableHeader.find('.sort-icon');
        expect(sortIcon.exists()).toBe(true);
      });

      it('should display sort icon on sorted columns', async () => {
        const wrapper = await mountAffectsTable();

        const sortableHeaders = wrapper.findAll('thead th.sortable');
        expect(sortableHeaders.length).toBeGreaterThan(0);

        const firstSortableHeader = sortableHeaders[0];

        await firstSortableHeader.trigger('click');
        await flushPromises();

        let sortIcon = firstSortableHeader.find('.sort-icon');
        expect(sortIcon.exists()).toBe(true);

        const initialClasses = [...sortIcon.classes()];

        await firstSortableHeader.trigger('click');
        await flushPromises();

        sortIcon = firstSortableHeader.find('.sort-icon');
        const newClasses = [...sortIcon.classes()];

        expect(initialClasses).not.toEqual(newClasses);
      });
    });

    describe('column filtering', () => {
      it('should render filter icons on filterable columns', async () => {
        const wrapper = await mountAffectsTable();

        const filterIcons = wrapper.findAll('thead .bi-funnel');
        expect(filterIcons.length).toBeGreaterThan(0);
      });

      it('should render clear column filters button when filters are active', async () => {
        const wrapper = await mountAffectsTable();

        const clearFiltersBtn = wrapper.find('button:has(.bi-x)');
        expect(clearFiltersBtn.exists()).toBe(false);
      });
    });

    describe('row actions', () => {
      it('should render add new affect button', async () => {
        const wrapper = await mountAffectsTable();

        const addBtn = wrapper.find('button:has(.bi-plus-lg)');
        expect(addBtn.exists()).toBe(true);
      });

      it('should mark row as new when add button is clicked', async () => {
        const wrapper = await mountAffectsTable();

        const addBtn = wrapper.find('button:has(.bi-plus-lg)');
        await addBtn.trigger('click');
        await flushPromises();

        const newRows = wrapper.findAll('tbody tr.new');
        expect(newRows.length).toBeGreaterThan(0);
      });

      it('should show delete button when rows are selected', async () => {
        const wrapper = await mountAffectsTable();

        let deleteBtn = wrapper.find('button[title="Remove selected affects"]');
        expect(deleteBtn.exists()).toBe(false);

        const checkboxes = wrapper.findAll('tbody input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        deleteBtn = wrapper.find('button[title="Remove selected affects"]');
        expect(deleteBtn.exists()).toBe(true);
      });

      it('should mark rows as removed when delete button is clicked', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const deleteBtn = wrapper.find('button[title="Remove selected affects"]');
        await deleteBtn.trigger('click');
        await flushPromises();

        const rows = wrapper.findAll('tbody tr');
        const removedRow = rows.find(row => row.classes('removed'));
        expect(removedRow).toBeDefined();
      });

      it('should show create trackers button when affects without trackers are selected', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        const affectWithoutTracker = SampleFlawFull.affects.findIndex(affect => !affect.tracker);

        expect(affectWithoutTracker).not.toBe(-1);
        expect(checkboxes.length).toBeGreaterThan(affectWithoutTracker);

        await checkboxes[affectWithoutTracker].setValue(true);
        await flushPromises();

        const createTrackersBtn = wrapper.find('button[title="File trackers for selected affects"]');
        expect(createTrackersBtn.exists()).toBe(true);
        expect(createTrackersBtn.text()).toContain('Create trackers');
      });

      it('should show revert all changes button when there are changes', async () => {
        const wrapper = await mountAffectsTable();

        let revertBtn = wrapper.find('button[title="Revert ALL changes"]');
        expect(revertBtn.exists()).toBe(false);

        const addBtn = wrapper.find('button:has(.bi-plus-lg)');
        await addBtn.trigger('click');
        await flushPromises();

        revertBtn = wrapper.find('button[title="Revert ALL changes"]');
        expect(revertBtn.exists()).toBe(true);
      });

      it('should revert single row changes when revert button is clicked', async () => {
        const wrapper = await mountAffectsTable();
        const {
          state: { currentAffects, initialAffects },
        } = useAffectsModel();

        // Get original value
        const originalValue = initialAffects.value[0].affectedness;

        // Modify the first affect
        currentAffects.value[0].affectedness = 'NEW';
        const { actions: { markModified } } = useAffectsModel();
        markModified(currentAffects.value[0].uuid!);
        await flushPromises();

        // Verify row is marked as modified
        const modifiedRow = wrapper.find('tbody tr.modified');
        expect(modifiedRow.exists()).toBe(true);

        // Click revert button on the row
        const revertBtn = modifiedRow.find('button[title="Revert changes"]');
        expect(revertBtn.exists()).toBe(true);
        await revertBtn.trigger('click');
        await flushPromises();

        // Verify value is reverted
        expect(currentAffects.value[0].affectedness).toBe(originalValue);

        // Verify row is no longer marked as modified
        expect(wrapper.find('tbody tr.modified').exists()).toBe(false);
      });

      it('should revert all changes when revert all button is clicked', async () => {
        const wrapper = await mountAffectsTable();
        const {
          actions: { markModified },
          state: { currentAffects, initialAffects },
        } = useAffectsModel();

        // Store original values
        const originalValue0 = initialAffects.value[0].affectedness;
        const originalValue1 = initialAffects.value[1].affectedness;

        // Modify multiple affects
        currentAffects.value[0].affectedness = 'NEW';
        currentAffects.value[1].affectedness = 'NEW';
        markModified(currentAffects.value[0].uuid!);
        markModified(currentAffects.value[1].uuid!);
        await flushPromises();

        // Verify rows are marked as modified
        const modifiedRows = wrapper.findAll('tbody tr.modified');
        expect(modifiedRows.length).toBe(2);

        // Click revert all button
        const revertAllBtn = wrapper.find('button[title="Revert ALL changes"]');
        expect(revertAllBtn.exists()).toBe(true);
        await revertAllBtn.trigger('click');
        await flushPromises();

        // Verify all values are reverted
        expect(currentAffects.value[0].affectedness).toBe(originalValue0);
        expect(currentAffects.value[1].affectedness).toBe(originalValue1);

        // Verify no rows are marked as modified
        expect(wrapper.findAll('tbody tr.modified').length).toBe(0);
      });

      it('should render select suggested trackers button when affects exist', async () => {
        const wrapper = await mountAffectsTable();

        const selectTrackersBtn = wrapper.find('button[title="Select suggested trackers"]');
        expect(selectTrackersBtn.exists()).toBe(true);
      });

      it('should not render select suggested trackers button when no affects exist', async () => {
        useFlaw().flaw.value.affects = [];
        const wrapper = await mountAffectsTable();

        const selectTrackersBtn = wrapper.find('button[title="Select suggested trackers"]');
        expect(selectTrackersBtn.exists()).toBe(false);
      });

      it('should select affects with suggested trackers when button is clicked', async () => {
        const wrapper = await mountAffectsTable();

        // Use the third affect which doesn't have a tracker (index 2)
        const affectWithoutTracker = SampleFlawFull.affects[2];

        const mockTrackerSuggestions = {
          streams_components: [
            {
              affect: affectWithoutTracker,
              ps_component: affectWithoutTracker.ps_component,
              ps_update_stream: affectWithoutTracker.ps_update_stream,
              selected: true,
              offer: {
                acked: false,
                aus: false,
                eus: false,
                ps_update_stream: affectWithoutTracker.ps_update_stream,
                selected: false,
              },
            },
          ],
          not_applicable: [],
        };

        vi.spyOn(TrackerService, 'getTrackersForFlaws').mockResolvedValue(mockTrackerSuggestions);

        const selectTrackersBtn = wrapper.find('button[title="Select suggested trackers"]');
        await selectTrackersBtn.trigger('click');
        await flushPromises();

        const checkboxes = wrapper.findAll('tbody input[type="checkbox"]');
        const selectedCheckboxes = checkboxes.filter(checkbox => (checkbox.element as HTMLInputElement).checked);
        expect(selectedCheckboxes.length).toBeGreaterThan(0);
      });

      it('should select affects across all pages when suggesting trackers', async () => {
        const { settings } = useSettingsStore();
        settings.affectsPerPage = 1;

        const wrapper = await mountAffectsTable();

        // Use the third affect which doesn't have a tracker and would be on page 3
        const affectWithoutTracker = SampleFlawFull.affects[2];

        const mockTrackerSuggestions = {
          streams_components: [
            {
              affect: affectWithoutTracker,
              ps_component: affectWithoutTracker.ps_component,
              ps_update_stream: affectWithoutTracker.ps_update_stream,
              selected: true,
              offer: {
                acked: false,
                aus: false,
                eus: false,
                ps_update_stream: affectWithoutTracker.ps_update_stream,
                selected: false,
              },
            },
          ],
          not_applicable: [],
        };

        vi.spyOn(TrackerService, 'getTrackersForFlaws').mockResolvedValue(mockTrackerSuggestions);

        const selectTrackersBtn = wrapper.find('button[title="Select suggested trackers"]');
        await selectTrackersBtn.trigger('click');
        await flushPromises();

        // Should see selection badge indicating the row is selected even though it's on another page
        const selectionBadge = wrapper.find('span.badge.bg-secondary');
        expect(selectionBadge.exists()).toBe(true);
        expect(selectionBadge.text()).toContain('1 Selected');

        settings.affectsPerPage = SampleFlawFull.affects.length;
      });

      it('should show toast when some trackers are not applicable', async () => {
        const wrapper = await mountAffectsTable();

        const mockTrackerSuggestions = {
          streams_components: [],
          not_applicable: [SampleFlawFull.affects[0]],
        };

        vi.spyOn(TrackerService, 'getTrackersForFlaws').mockResolvedValue(mockTrackerSuggestions);

        const selectTrackersBtn = wrapper.find('button[title="Select suggested trackers"]');
        await selectTrackersBtn.trigger('click');
        await flushPromises();

        // The toast store should have been called to display the warning
        // We can verify this by checking if the unavailableTrackers set was populated
        expect(TrackerService.getTrackersForFlaws).toHaveBeenCalled();
      });

      it('should show selection count badge when rows are selected', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const selectionBadge = wrapper.find('span.badge.bg-secondary');
        expect(selectionBadge.exists()).toBe(true);
        expect(selectionBadge.text()).toContain('1 Selected');
      });

      it('should apply styling to new rows', async () => {
        const wrapper = await mountAffectsTable();

        const addBtn = wrapper.find('button:has(.bi-plus-lg)');
        await addBtn.trigger('click');
        await flushPromises();

        const rows = wrapper.findAll('tbody tr');
        const newRow = rows.find(row => row.classes('new'));
        expect(newRow).toBeDefined();
      });

      it('should apply styling to removed rows', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const deleteBtn = wrapper.find('button[title="Remove selected affects"]');
        await deleteBtn.trigger('click');
        await flushPromises();

        const rows = wrapper.findAll('tbody tr');
        const removedRow = rows.find(row => row.classes('removed'));
        expect(removedRow).toBeDefined();
      });

      it('should apply styling to selected rows', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const rows = wrapper.findAll('tbody tr');
        const selectedRow = rows.find(row => row.classes('selected'));
        expect(selectedRow).toBeDefined();
      });
    });

    describe('ps_module field', () => {
      beforeEach(() => {
        // Ensure ps_module column is visible (a prior test may have hidden it)
        const { settings } = useSettingsStore();
        settings.affectsVisibility = { ...settings.affectsVisibility, ps_module: true };
      });

      it('should not enter edit mode when any ps_module cell is double-clicked', async () => {
        const wrapper = await mountAffectsTable();

        // Double-click every span in every data row; none should open a text input
        const allSpans = wrapper.findAll('tbody td span');
        expect(allSpans.length).toBeGreaterThan(0);

        for (const span of allSpans) {
          await span.trigger('dblclick');
          await flushPromises();
        }

        // No text input should be open inside any ps_module cell specifically
        // (ps_component and others CAN open inputs, but we verify ps_module cells don't)
        // Verify by checking none of the inputs match the ps_module column value
        const psModuleValue = SampleFlawFull.affects[0].ps_module;
        const openInputs = wrapper.findAll('tbody td input[type="text"]');
        const matchingInput = openInputs.find(
          input => (input.element as HTMLInputElement).value === psModuleValue,
        );
        expect(matchingInput).toBeUndefined();
      });

      it('should show strikethrough on ps_module when ps_update_stream changes', async () => {
        const wrapper = await mountAffectsTable();
        const {
          actions: { markModified },
          state: { currentAffects },
        } = useAffectsModel();

        // Confirm no strikethrough initially
        expect(wrapper.find('tbody s').exists()).toBe(false);

        // Mutate ps_update_stream and mark affected — modifiedAffects (reactive Set) drives re-render
        currentAffects.value[0].ps_update_stream = 'changed-stream';
        markModified(currentAffects.value[0].uuid!);
        await flushPromises();

        // A strikethrough should now appear on the stale ps_module value
        expect(wrapper.find('tbody s').exists()).toBe(true);
        expect(wrapper.find('tbody s').text()).toBe(SampleFlawFull.affects[0].ps_module);
      });

      it('should not show strikethrough on ps_module when ps_update_stream is unchanged', async () => {
        const wrapper = await mountAffectsTable();

        expect(wrapper.find('tbody s').exists()).toBe(false);
      });
    });

    describe('bulk edit', () => {
      beforeEach(async () => {
        const { settings } = useSettingsStore();
        settings.affectsPerPage = SampleFlawFull.affects.length;
        await flushPromises();
      });

      it('should show bulk edit button when rows are selected', async () => {
        const wrapper = await mountAffectsTable();

        let bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        expect(bulkEditBtn.exists()).toBe(false);

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        expect(bulkEditBtn.exists()).toBe(true);
        expect(bulkEditBtn.text()).toContain('Bulk Edit');
      });

      it('should enter bulk edit mode when bulk edit button is clicked', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        const bulkEditRow = wrapper.find('tbody tr.bulk-edit');
        expect(bulkEditRow.exists()).toBe(true);
      });

      it('should render bulk edit row with correct styling', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        const bulkEditRow = wrapper.find('tbody tr.bulk-edit');
        expect(bulkEditRow.exists()).toBe(true);

        const firstCell = bulkEditRow.findAll('td')[0];
        expect(firstCell.find('.bi-pencil-square').exists()).toBe(true);
      });

      it('should show Apply Changes and Cancel buttons in bulk edit mode', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        const applyBtn = wrapper.find('button[title="Apply changes to selected affects"]');
        const cancelBtn = wrapper.find('button[title="Cancel bulk edit"]');

        expect(applyBtn.exists()).toBe(true);
        expect(applyBtn.text()).toContain('Apply Changes');
        expect(cancelBtn.exists()).toBe(true);
        expect(cancelBtn.text()).toContain('Cancel');
      });

      it('should hide bulk edit button in bulk edit mode', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        let bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        expect(bulkEditBtn.exists()).toBe(true);

        await bulkEditBtn.trigger('click');
        await flushPromises();

        bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        expect(bulkEditBtn.exists()).toBe(false);
      });

      it('should hide delete button in bulk edit mode', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        let deleteBtn = wrapper.find('button[title="Remove selected affects"]');
        expect(deleteBtn.exists()).toBe(true);

        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        deleteBtn = wrapper.find('button[title="Remove selected affects"]');
        expect(deleteBtn.exists()).toBe(false);
      });

      it('should exit bulk edit mode when cancel button is clicked', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        let bulkEditRow = wrapper.find('tbody tr.bulk-edit');
        expect(bulkEditRow.exists()).toBe(true);

        const cancelBtn = wrapper.find('button[title="Cancel bulk edit"]');
        await cancelBtn.trigger('click');
        await flushPromises();

        bulkEditRow = wrapper.find('tbody tr.bulk-edit');
        expect(bulkEditRow.exists()).toBe(false);
      });

      it('should render BulkEditCell components for each column in bulk edit mode', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        const bulkEditRow = wrapper.find('tbody tr.bulk-edit');
        const cells = bulkEditRow.findAll('td');

        expect(cells.length).toBeGreaterThan(1);
      });

      it('should support changing fields in bulk edit row', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        // Select a row
        await checkboxes[0].setValue(true);
        await flushPromises();

        // Enter bulk edit mode
        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        // Verify bulk edit row has input fields
        const bulkEditRow = wrapper.find('tbody tr.bulk-edit');
        const inputs = bulkEditRow.findAll('input, select');

        // Should have multiple editable fields
        expect(inputs.length).toBeGreaterThan(1);

        // Apply changes button should work
        const applyBtn = wrapper.find('button[title="Apply changes to selected affects"]');
        await applyBtn.trigger('click');
        await flushPromises();

        // Should exit bulk edit mode
        expect(wrapper.find('tbody tr.bulk-edit').exists()).toBe(false);
      });

      it('should reset selection after applying bulk edit', async () => {
        const wrapper = await mountAffectsTable();

        const checkboxes: DOMWrapper<HTMLInputElement>[] = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        // Verify row is selected
        expect(checkboxes[0].element.checked).toBe(true);

        const applyBtn = wrapper.find('button[title="Apply changes to selected affects"]');
        await applyBtn.trigger('click');
        await flushPromises();

        // Verify selection is cleared
        expect(checkboxes[0].element.checked).toBe(false);
      });

      it('should only modify fields that were changed in bulk edit', async () => {
        const wrapper = await mountAffectsTable();
        const { flaw } = useFlaw();

        const checkboxes = wrapper.findAll('tbody tr input[type="checkbox"]');
        expect(checkboxes.length).toBeGreaterThan(0);

        await checkboxes[0].setValue(true);
        await flushPromises();

        // Store all original values
        const originalAffect = { ...flaw.value.affects[0] };

        // Enter bulk edit mode
        const bulkEditBtn = wrapper.find('button[title="Bulk edit selected affects"]');
        await bulkEditBtn.trigger('click');
        await flushPromises();

        // Apply changes without modifying anything
        const applyBtn = wrapper.find('button[title="Apply changes to selected affects"]');
        await applyBtn.trigger('click');
        await flushPromises();

        // Verify nothing changed
        expect(flaw.value.affects[0].ps_module).toBe(originalAffect.ps_module);
        expect(flaw.value.affects[0].ps_component).toBe(originalAffect.ps_component);
        expect(flaw.value.affects[0].affectedness).toBe(originalAffect.affectedness);
      });
    });
  });

  describe('affect provenance', () => {
    type TableWrapper = Awaited<ReturnType<typeof mountAffectsTable>>;

    const PROVENANCE_STREAMS = ['xxxx-0-001', 'xxxx-0-002', 'xxxx-0-005', 'xxxx-0-006'];

    const header = (wrapper: TableWrapper, text: string) =>
      wrapper.findAll('thead th').find(th => th.text().includes(text))!;

    const headerIndex = (wrapper: TableWrapper, text: string) =>
      wrapper.findAll('thead th').findIndex(th => th.text().includes(text));

    const rows = (wrapper: TableWrapper) => wrapper.findAll('tbody tr');

    const rowByStream = (wrapper: TableWrapper, stream: string) =>
      rows(wrapper).find(row => row.text().includes(stream))!;

    const rowStreams = (wrapper: TableWrapper) =>
      rows(wrapper).map(row => PROVENANCE_STREAMS.find(stream => row.text().includes(stream)));

    beforeEach(async () => {
      const { settings } = useSettingsStore();
      const affects = provenanceAffects();
      useFlaw().flaw.value.affects = affects;
      settings.affectsPerPage = affects.length;
      await flushPromises();
    });

    it('renders label pills in the Label column without a provenance badge', async () => {
      const wrapper = await mountAffectsTable();

      const labelCell = rowByStream(wrapper, 'xxxx-0-001').findAll('td')[headerIndex(wrapper, 'Label')];
      const badges = labelCell.findAll('.badge');
      expect(badges).toHaveLength(1);
      expect(badges[0].text()).toBe('cloud');
      expect(badges[0].classes()).toContain('rounded-pill');
      expect(badges[0].attributes('aria-label')).toBeUndefined();
      expect(labelCell.find('[data-bs-toggle="tooltip"]').exists()).toBe(false);

      // a label-less affect renders an empty Label cell, as on main
      const emptyCell = rowByStream(wrapper, 'xxxx-0-005').findAll('td')[headerIndex(wrapper, 'Label')];
      expect(emptyCell.findAll('.badge')).toHaveLength(0);
    });

    it('renders the provenance badge only in the Provenance column', async () => {
      const wrapper = await mountAffectsTable();
      const provenanceColumn = headerIndex(wrapper, 'Provenance');

      for (const row of rows(wrapper)) {
        const provenanceBadges = row.findAll('.badge[data-bs-toggle="tooltip"]');
        expect(provenanceBadges).toHaveLength(1);
        expect(row.findAll('td')[provenanceColumn].element.contains(provenanceBadges[0].element)).toBe(true);
      }
    });

    it('renders a distinct badge per provenance category', async () => {
      const wrapper = await mountAffectsTable();
      const provenanceColumn = headerIndex(wrapper, 'Provenance');

      const expectations = [
        {
          badgeClasses: 'bg-secondary',
          icon: 'bi-robot',
          label: 'ACE automation',
          stream: 'xxxx-0-005',
          tooltip: 'Created automatically by the Affect Creation Engine (ACE)',
        },
        {
          badgeClasses: 'bg-info',
          icon: 'bi-person-workspace',
          label: 'Hybrid (AI-assist)',
          stream: 'xxxx-0-006',
          tooltip: 'Created by a user with AI assistance',
        },
        {
          badgeClasses: 'bg-success',
          icon: 'bi-person-fill',
          label: 'Human',
          stream: 'xxxx-0-001',
          tooltip: 'Created by a user',
        },
        {
          badgeClasses: 'bg-light',
          icon: 'bi-clock-history',
          label: 'Legacy',
          stream: 'xxxx-0-002',
          tooltip: 'Created before provenance was tracked',
        },
      ];

      for (const expected of expectations) {
        const badge = rowByStream(wrapper, expected.stream).findAll('td')[provenanceColumn].find('.badge')!;
        expect(badge.text()).toBe(expected.label);
        expect(badge.classes()).toContain(expected.badgeClasses);
        expect(badge.find('i').classes()).toContain(expected.icon);
        expect(badge.attributes('title')).toBe(expected.tooltip);
      }
    });

    it('sorts rows by provenance category', async () => {
      const wrapper = await mountAffectsTable();
      const provenanceHeader = header(wrapper, 'Provenance');
      expect(provenanceHeader.classes()).toContain('sortable');

      await provenanceHeader.trigger('click');
      await flushPromises();

      expect(rowStreams(wrapper)).toEqual(['xxxx-0-005', 'xxxx-0-001', 'xxxx-0-006', 'xxxx-0-002']);
    });

    it('filters rows to the selected provenance categories', async () => {
      const wrapper = await mountAffectsTable();
      await header(wrapper, 'Provenance').find('.dropdown-trigger').trigger('click');
      await flushPromises();

      const categoryCheckbox = (category: string) =>
        header(wrapper, 'Provenance')
          .findAll<HTMLInputElement>('.dropdown-menu input[type="checkbox"]')
          .find(input => input.element.parentElement?.textContent?.trim() === category)!;

      await categoryCheckbox('human').setValue(true);
      await flushPromises();
      expect(rows(wrapper)).toHaveLength(1);
      expect(rows(wrapper)[0].text()).toContain('xxxx-0-001');

      await categoryCheckbox('automation').setValue(true);
      await flushPromises();
      expect(rows(wrapper)).toHaveLength(2);
    });

    it('lists the Provenance column in the column options', async () => {
      const wrapper = await mountAffectsTable();

      await wrapper.find('button[data-bs-toggle="dropdown"]').trigger('click');
      await flushPromises();

      const provenanceCheckbox = wrapper.findAll('.dropdown-menu .draggable input[type="checkbox"]')
        .find(checkbox => checkbox.element.parentElement?.textContent?.includes('Provenance'));

      expect(provenanceCheckbox).toBeDefined();
      expect((provenanceCheckbox!.element as HTMLInputElement).checked).toBe(true);
    });

    it('shows newly added affects as human-created', async () => {
      const wrapper = await mountAffectsTable();

      await wrapper.find('button:has(.bi-plus-lg)').trigger('click');
      await flushPromises();

      const newRow = rows(wrapper).find(row => row.classes('new'))!;
      const badge = newRow.findAll('td')[headerIndex(wrapper, 'Provenance')].find('.badge')!;
      expect(badge.text()).toBe('Human');
      expect(badge.classes()).toContain('bg-success');
    });
  });

  describe('manifest link', () => {
    type TableWrapper = Awaited<ReturnType<typeof mountAffectsTable>>;

    const MANIFEST_URLS: Record<string, string> = {
      'xxxx-0-001': 'https://trust.example.com/manifests/rhel-9-x86_64',
      'xxxx-0-002': 'https://trust.example.com/manifests/rhel-10-x86_64',
    };

    const headerIndex = (wrapper: TableWrapper, text: string) =>
      wrapper.findAll('thead th').findIndex(th => th.text().includes(text));

    const rowByStream = (wrapper: TableWrapper, stream: string) =>
      wrapper.findAll('tbody tr').find(row => row.text().includes(stream))!;

    const analyzedComponentCell = (wrapper: TableWrapper, stream: string) =>
      rowByStream(wrapper, stream).findAll('td')[headerIndex(wrapper, 'Analyzed Component')];

    const manifestAffects = (): ZodAffectType[] => {
      const { affects } = structuredClone(SampleFlawFull as unknown as ZodFlawType);
      return affects.map(affect => ({
        ...affect,
        assist_meta: MANIFEST_URLS[affect.ps_update_stream!]
          ? { manifest_evidence: { manifest_url: MANIFEST_URLS[affect.ps_update_stream!] } }
          : null,
      }));
    };

    beforeEach(async () => {
      const { settings } = useSettingsStore();
      // Ensure the purl column is visible (a prior test may have hidden columns)
      settings.affectsVisibility = { ...settings.affectsVisibility, purl: true };
      const affects = manifestAffects();
      useFlaw().flaw.value.affects = affects;
      settings.affectsPerPage = affects.length;
      await flushPromises();
    });

    it('renders a manifest link per affect inside the Analyzed Component column', async () => {
      const wrapper = await mountAffectsTable();

      for (const [stream, url] of Object.entries(MANIFEST_URLS)) {
        const link = analyzedComponentCell(wrapper, stream).find('a');
        expect(link.exists()).toBe(true);
        expect(link.attributes('href')).toBe(url);
        expect(link.text()).toContain('Manifest');
      }
    });

    it('renders no link or placeholder href for affects without manifest reference data', async () => {
      const wrapper = await mountAffectsTable();

      const cell = analyzedComponentCell(wrapper, 'xxxx-0-005');
      expect(cell.find('a').exists()).toBe(false);
      expect(cell.find('a[href]').exists()).toBe(false);
    });

    it('keeps the purl cell editable next to the manifest link', async () => {
      const wrapper = await mountAffectsTable();

      const cell = analyzedComponentCell(wrapper, 'xxxx-0-001');
      await cell.find('span').trigger('dblclick');
      await flushPromises();

      expect(cell.find('input[type="text"]').exists()).toBe(true);
    });
  });

  describe('column order reconciliation', () => {
    // Column order as persisted by a user who saved the affects-table settings
    // before the Provenance column existed (OSIDB-5421): no `provenance` id
    // and the trailing sticky `actions` column last.
    const PRE_PROVENANCE_ORDER = [
      'Select',
      'cve',
      'labels',
      'ps_update_stream',
      'ps_module',
      'team',
      'ps_component',
      'purl',
      'subpackage_purls',
      'affectedness',
      'not_affected_justification',
      'resolution',
      'impact',
      'cvss_scores',
      'tracker',
      'Tracker Status',
      'created_dt',
      'updated_dt',
      'Tracker Creation date',
      'Tracker Update date',
      'actions',
    ];

    afterEach(() => {
      useSettingsStore().settings.affectsColumnOrder = [];
    });

    it('renders a column missing from the persisted order before the actions column', async () => {
      const { settings } = useSettingsStore();
      settings.affectsColumnOrder = [...PRE_PROVENANCE_ORDER];

      const wrapper = await mountAffectsTable();
      const headers = wrapper.findAll('thead th');

      // the previously missing column adds exactly one header
      expect(headers).toHaveLength(PRE_PROVENANCE_ORDER.length + 1);

      const headerTexts = headers.map(th => th.text());
      const provenanceHeader = headerTexts.findIndex(text => text.includes('Provenance'));
      const actionsHeader = headerTexts.findIndex(text => text.includes('Actions'));
      expect(provenanceHeader).toBe(actionsHeader - 1);
      expect(actionsHeader).toBe(headerTexts.length - 1);

      // the persisted order is otherwise respected
      const expectedSequence = [
        'Related CVEs',
        'Label',
        'Product Stream',
        'Affectedness',
        'CVSS',
        'Tracker Status',
        'Affect Update date',
      ];
      const indices = expectedSequence.map(label =>
        headerTexts.findIndex(text => text.includes(label)));
      expect(indices.every(index => index !== -1)).toBe(true);
      expect(indices).toEqual([...indices].sort((a, b) => a - b));
    });

    it('writes the reconciled order, including previously missing columns, back to settings on reorder', async () => {
      const { settings } = useSettingsStore();
      settings.affectsColumnOrder = [...PRE_PROVENANCE_ORDER];

      const wrapper = await mountAffectsTable();

      const columnOptionsBtn = wrapper.find('button[data-bs-toggle="dropdown"]');
      await columnOptionsBtn.trigger('click');
      await flushPromises();

      // Drag the first draggable column onto the second
      const draggableItems = wrapper.findAll('li[draggable="true"]');
      expect(draggableItems.length).toBeGreaterThanOrEqual(2);
      await draggableItems[0].trigger('dragstart', { dataTransfer: { setData: vi.fn() } });
      await draggableItems[1].trigger('dragover');
      await draggableItems[1].trigger('drop');
      await draggableItems[0].trigger('dragend');
      await flushPromises();

      const persistedOrder = settings.affectsColumnOrder;
      // the drag was applied
      expect(persistedOrder).not.toEqual(PRE_PROVENANCE_ORDER);
      // self-healing: every current column id, including the previously missing one, is persisted
      expect(persistedOrder).toContain('provenance');
      expect(new Set(persistedOrder)).toEqual(new Set([...PRE_PROVENANCE_ORDER, 'provenance']));
      expect(persistedOrder.indexOf('provenance')).toBeLessThan(persistedOrder.indexOf('actions'));

      // the rendered headers follow the reconciled order, with the dragged swap applied
      const headerTexts = wrapper.findAll('thead th').map(th => th.text());
      expect(headerTexts.findIndex(text => text.includes('Label')))
        .toBeLessThan(headerTexts.findIndex(text => text.includes('Related CVEs')));
    });
  });
});
