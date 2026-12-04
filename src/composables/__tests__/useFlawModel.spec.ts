import { computed, type App } from 'vue';

import { flushPromises } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';

import { useFlawModel } from '@/composables/useFlawModel';
import { useAegisMetadataTracking } from '@/composables/aegis/useAegisMetadataTracking';
import { useAegisSteeringNotes } from '@/composables/aegis/useAegisSteeringNotes';
import { useAISuggestionsWatcher } from '@/composables/aegis/useAISuggestionsWatcher';

import sampleFlawFull from '@/__tests__/__fixtures__/sampleFlawFull.json';
import sampleFlawRequired from '@/__tests__/__fixtures__/sampleFlawRequired.json';
import { withSetup, router } from '@/__tests__/helpers';
import type { ZodFlawType, ZodAffectType } from '@/types';
import { FlawLabelTypeEnum } from '@/types/zodFlaw';
import { deleteAffects, getAffects, postAffects, putAffects } from '@/services/AffectService';
import { getFlaw, postFlaw, putFlaw } from '@/services/FlawService';
import { createLabel, updateLabel } from '@/services/LabelsService';
import { deepCopyFromRaw } from '@/utils/helpers';
import { useToastStore } from '@/stores/ToastStore';

import { useFlaw } from '../useFlaw';
import { useAffectsModel } from '../useAffectsModel';
import { useFlawLabels } from '../useFlawLabels';

function affectRow(uuid: string, impact: string): ZodAffectType {
  return {
    uuid,
    flaw: 'flaw-uuid',
    ps_module: 'my-module',
    ps_component: uuid,
    ps_update_stream: 'my-stream',
    embargoed: false,
    alerts: [],
    labels: [],
    cvss_scores: [],
    tracker: null,
    impact,
    updated_dt: '2026-01-01T00:00:00Z',
  } as unknown as ZodAffectType;
}

vi.mock('@/services/AffectService', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/AffectService')>(),
  deleteAffects: vi.fn(),
  getAffects: vi.fn().mockResolvedValue({ data: { results: [] } }),
  postAffects: vi.fn(),
  putAffects: vi.fn(),
}));

vi.mock('@/composables/useFlawCommentsModel', () => ({
  useFlawCommentsModel: vi.fn(),
}));

vi.mock('@/composables/useFlawAttributionsModel', () => ({
  useFlawAttributionsModel: vi.fn(),
}));

const sendProgrammaticFeedbackMock = vi.fn();
vi.mock('@/services/AegisAIService', () => ({
  AegisAIService: vi.fn().mockImplementation(function () {
    return {
      sendProgrammaticFeedback: sendProgrammaticFeedbackMock,
    };
  }),
}));

vi.mock('@/services/FlawService', () => ({
  getFlaw: vi.fn().mockResolvedValue({}),
  getFlawBugzillaLink: vi.fn().mockResolvedValue({}),
  getFlawOsimLink: vi.fn().mockResolvedValue({}),
  postFlaw: vi.fn().mockResolvedValue({}),
  putFlaw: vi.fn().mockResolvedValue({}),
  putFlawCvssScores: vi.fn().mockResolvedValue({}),
  deleteFlawCvssScores: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/services/LabelsService', () => ({
  createLabel: vi.fn().mockResolvedValue({}),
  deleteLabel: vi.fn().mockResolvedValue({}),
  fetchLabels: vi.fn().mockResolvedValue([]),
  updateLabel: vi.fn().mockResolvedValue({}),
}));

describe('useFlawModel', () => {
  let app: App;
  let watcherApp: App | undefined;
  const { resetFlaw: globalResetFlaw } = useFlaw();
  const { initializeAffects } = useAffectsModel().actions;

  const mountFlawModel = () => {
    const pinia = createTestingPinia();
    const plugins = [router, pinia];
    const [composable, _app] = withSetup(() => ({
      ...useFlawModel(),
      steeringNotes: useAegisSteeringNotes(useFlaw().flaw),
    }), plugins);
    app = _app;
    return composable;
  };

  /** Mounts a suggestion watcher bound to flaw.cve_description the way FlawForm wires it. */
  function mountDescriptionWatcher() {
    const descriptionRef = computed({
      get: () => useFlaw().flaw.value.cve_description,
      set: (value) => { useFlaw().flaw.value.cve_description = value; },
    });
    const [watcher, mountedApp] = withSetup(
      () => useAISuggestionsWatcher('cve_description', descriptionRef),
      [],
    );
    watcherApp = mountedApp;
    return watcher;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(deleteAffects).mockReset();
    vi.mocked(postAffects).mockReset();
    vi.mocked(putAffects).mockReset();
    vi.mocked(getAffects).mockReset();
    vi.mocked(getAffects).mockResolvedValue({ data: { results: [] } } as any);
    globalResetFlaw();
    useAegisMetadataTracking().setAegisMetadata({});
    initializeAffects([]); // Reset affects to empty array
    useFlawLabels([]);
  });

  afterEach(() => {
    app?.unmount();
    watcherApp?.unmount();
    watcherApp = undefined;
  });

  it('initializes with correct default values', () => {
    const { isSaving, isValid, shouldCreateJiraTask } = mountFlawModel();

    expect(isSaving.value).toBe(false);
    expect(isValid()).toBe(false);
    expect(shouldCreateJiraTask.value).toBe(false);
  });

  it('computes errors correctly', () => {
    const { errors } = mountFlawModel();

    expect(errors.value).toEqual(expect.objectContaining({
      comment_zero: expect.any(String),
      impact: expect.any(String),
      source: expect.any(String),
      title: expect.any(String),
      unembargo_dt: expect.any(String),
    }));
    expect(errors.value.components).toBeNull();
  });

  it('requires components outside NEW and REJECTED states', () => {
    const { flaw } = useFlaw();
    flaw.value.classification = { state: 'TRIAGE', workflow: 'DEFAULT' };
    const { errors } = mountFlawModel();

    expect(errors.value.components).toEqual(expect.any(String));
  });

  it('calls onSaveSuccess and resets isSaving in afterSaveSuccess', () => {
    const { afterSaveSuccess, isSaving } = mountFlawModel();

    isSaving.value = true;
    afterSaveSuccess();

    expect(isSaving.value).toBe(false);
  });

  describe('saveFlaw', () => {
    it('should prevent creating if not valid', () => {
      const { createFlaw } = mountFlawModel();

      createFlaw();

      expect(postFlaw).not.toHaveBeenCalled();
    });

    it('should prevent updating if not valid', () => {
      const { updateFlaw } = mountFlawModel();

      updateFlaw();

      expect(putFlaw).not.toHaveBeenCalled();
    });

    it('should apply the putFlaw response without replacing local affects', async () => {
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      const localAffects = [{ ...flawData.affects[0], uuid: 'local-affect' }];
      flawData.affects = localAffects;
      setFlaw(flawData);

      const serverAffects = [{ ...flawData.affects[0], uuid: 'from-put' }];
      vi.mocked(putFlaw).mockResolvedValue({
        ...flawData,
        title: 'from-put',
        affects: serverAffects,
      });

      const { updateFlaw } = mountFlawModel();
      flaw.value.title = 'altered';
      await flushPromises();
      await updateFlaw();
      await flushPromises();

      expect(putFlaw).toHaveBeenCalled();
      expect(flaw.value.title).toBe('from-put');
      expect(flaw.value.affects).toEqual(localAffects);
    });

    it('retries a 409 when the server changed fields the form did not edit', async () => {
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      const localAffects = flawData.affects;
      setFlaw(flawData);
      initializeAffects(localAffects);

      const conflict = { response: { status: 409, data: { detail: 'updated_dt mismatch' } } };
      const serverUpdatedDt = '2024-06-01T00:00:00Z';
      vi.mocked(putFlaw)
        .mockRejectedValueOnce(conflict)
        .mockResolvedValueOnce({
          ...flawData,
          title: 'analyst title',
          statement: 'bot statement',
          updated_dt: serverUpdatedDt,
          affects: [],
        });
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        statement: 'bot statement',
        updated_dt: serverUpdatedDt,
        affects: [],
      });

      const { updateFlaw } = mountFlawModel();
      flaw.value.title = 'analyst title';
      await flushPromises();
      await updateFlaw();
      await flushPromises();

      expect(putFlaw).toHaveBeenNthCalledWith(
        1,
        flawData.uuid,
        expect.objectContaining({ title: 'analyst title', statement: flawData.statement }),
        false,
        { suppressConflictToast: true },
      );
      expect(getFlaw).toHaveBeenCalledWith(flawData.uuid, true);
      expect(putFlaw).toHaveBeenNthCalledWith(
        2,
        flawData.uuid,
        expect.objectContaining({
          title: 'analyst title',
          statement: 'bot statement',
          updated_dt: serverUpdatedDt,
          affects: localAffects,
        }),
        false,
      );
      expect(flaw.value.title).toBe('analyst title');
      expect(flaw.value.statement).toBe('bot statement');
      expect(flaw.value.affects).toEqual(localAffects);
    });

    it('keeps the form and does not retry when the same field changed on the server', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      setFlaw(flawData);

      vi.mocked(putFlaw).mockRejectedValueOnce({ response: { status: 409 } });
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        title: 'bot title',
        updated_dt: '2024-06-01T00:00:00Z',
      });

      const { showCollisionDialog, updateFlaw } = mountFlawModel();
      flaw.value.title = 'analyst title';
      await flushPromises();
      await updateFlaw();
      await flushPromises();

      expect(putFlaw).toHaveBeenCalledTimes(1);
      expect(flaw.value.title).toBe('analyst title');
      expect(flaw.value.updated_dt).toBe(flawData.updated_dt);
      expect(showCollisionDialog.value).toBe(true);
    });

    it('saves the side chosen in the conflict dialog', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      const localAffects = flawData.affects;
      setFlaw(flawData);
      initializeAffects(localAffects);

      const serverUpdatedDt = '2024-06-01T00:00:00Z';
      vi.mocked(putFlaw)
        .mockRejectedValueOnce({ response: { status: 409 } })
        .mockResolvedValueOnce({
          ...flawData,
          title: 'bot title',
          updated_dt: serverUpdatedDt,
          affects: [],
        });
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        title: 'bot title',
        updated_dt: serverUpdatedDt,
        affects: [],
      });

      const { confirmCollisionDialog, updateFlaw } = mountFlawModel();
      flaw.value.title = 'analyst title';
      await flushPromises();
      await updateFlaw();
      await flushPromises();
      await confirmCollisionDialog({ title: 'server' });
      await flushPromises();

      expect(putFlaw).toHaveBeenNthCalledWith(
        2,
        flawData.uuid,
        expect.objectContaining({
          title: 'bot title',
          updated_dt: serverUpdatedDt,
          affects: localAffects,
        }),
        false,
      );
      expect(flaw.value.title).toBe('bot title');
      expect(flaw.value.updated_dt).toBe(serverUpdatedDt);
      expect(flaw.value.affects).toEqual(localAffects);
    });

    it('does not track a server-adopted suggestion field as a Partial AI user edit', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, flawResyncCount, isFlawUpdated, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      flawData.cve_description = 'Original description';
      setFlaw(flawData);

      const watcher = mountDescriptionWatcher();
      watcher.applyAISuggestion('AI description');
      await flushPromises();

      const serverUpdatedDt = '2024-06-01T00:00:00Z';
      vi.mocked(putFlaw)
        .mockRejectedValueOnce({ response: { status: 409 } })
        .mockResolvedValueOnce({
          ...flawData,
          cve_description: 'Server description',
          updated_dt: serverUpdatedDt,
          affects: [],
        });
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        cve_description: 'Server description',
        updated_dt: serverUpdatedDt,
        affects: [],
      });

      const { confirmCollisionDialog, updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();
      await flushPromises();

      // The conflict dialog offered the description; the user chose the server side.
      const resyncCount = flawResyncCount.value;
      await confirmCollisionDialog({ cve_description: 'server' });
      await flushPromises();

      expect(putFlaw).toHaveBeenNthCalledWith(
        2,
        flawData.uuid,
        expect.objectContaining({ cve_description: 'Server description' }),
        false,
      );
      // Adopting the saved flaw is a resync, not a user edit: no 'Partial AI'
      // is recorded and the suggestion is not restored over the server value.
      expect(flaw.value.cve_description).toBe('Server description');
      expect(watcher.hasPartialModification.value).toBe(false);
      // The overruled suggestion is retired: the field is not claimed as
      // AI-populated on the next save.
      expect(watcher.hasAppliedSuggestion.value).toBe(false);
      expect(useAegisMetadataTracking().getAegisMetadata().cve_description).toBeUndefined();
      expect(flawResyncCount.value).toBe(resyncCount + 1);
      // No restore re-dirtied the form against the adopted server state.
      expect(isFlawUpdated.value).toBe(false);
    });

    it('keeps an applied suggestion the collision save echoed back', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      flawData.cve_description = 'Original description';
      setFlaw(flawData);

      const watcher = mountDescriptionWatcher();
      watcher.applyAISuggestion('AI description');
      await flushPromises();

      const serverUpdatedDt = '2024-06-01T00:00:00Z';
      vi.mocked(putFlaw)
        .mockRejectedValueOnce({ response: { status: 409 } })
        .mockResolvedValueOnce({
          ...flawData,
          cve_description: 'AI description',
          updated_dt: serverUpdatedDt,
          affects: [],
        });
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        cve_description: 'Server description',
        updated_dt: serverUpdatedDt,
        affects: [],
      });

      const { confirmCollisionDialog, updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();
      await flushPromises();

      // The user kept their side for the description: the saved flaw echoes
      // the applied suggestion and the adoption must not disturb it.
      await confirmCollisionDialog({ cve_description: 'mine' });
      await flushPromises();

      expect(flaw.value.cve_description).toBe('AI description');
      expect(watcher.hasAppliedSuggestion.value).toBe(true);
      expect(watcher.hasPartialModification.value).toBe(false);

      // The adoption consumed the resync: a later genuine edit is the user's.
      flaw.value.cve_description = 'AI description (user edited)';
      await flushPromises();

      expect(watcher.hasPartialModification.value).toBe(true);
      const entries = useAegisMetadataTracking().getAegisMetadata().cve_description ?? [];
      expect(entries.filter(entry => entry.type === 'AI')).toHaveLength(1);
      const partialEntries = entries.filter(entry => entry.type === 'Partial AI');
      expect(partialEntries).toHaveLength(1);
      expect(partialEntries[0].value).toBe('AI description (user edited)');
    });

    it('does not restore a suggestion over a server choice matching the pre-suggestion edit', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, isFlawUpdated, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      flawData.cve_description = 'Original description';
      setFlaw(flawData);

      const watcher = mountDescriptionWatcher();
      // The user edited the description, then applied a suggestion on top of the edit.
      flaw.value.cve_description = 'User edited description';
      watcher.applyAISuggestion('AI description');
      await flushPromises();

      const serverUpdatedDt = '2024-06-01T00:00:00Z';
      vi.mocked(putFlaw)
        .mockRejectedValueOnce({ response: { status: 409 } })
        .mockResolvedValueOnce({
          ...flawData,
          cve_description: 'User edited description',
          updated_dt: serverUpdatedDt,
          affects: [],
        });
      // The server changed the description to the very value the user typed
      // before the suggestion was applied.
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        cve_description: 'User edited description',
        updated_dt: serverUpdatedDt,
        affects: [],
      });

      const { confirmCollisionDialog, updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();
      await flushPromises();

      await confirmCollisionDialog({ cve_description: 'server' });
      await flushPromises();

      // The adopted value equals the pre-suggestion edit: without retiring
      // the suggestion, the restore watcher would bring it back.
      expect(flaw.value.cve_description).toBe('User edited description');
      expect(watcher.hasAppliedSuggestion.value).toBe(false);
      expect(watcher.hasPartialModification.value).toBe(false);
      expect(useAegisMetadataTracking().getAegisMetadata().cve_description).toBeUndefined();
      // No restore re-dirtied the form against the adopted server value.
      expect(isFlawUpdated.value).toBe(false);
    });

    it('keeps a suggestion when the collision took the server side for another field', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      flawData.cve_description = 'Original description';
      setFlaw(flawData);

      const watcher = mountDescriptionWatcher();
      watcher.applyAISuggestion('AI description');
      flaw.value.title = 'Analyst title';
      await flushPromises();

      const serverUpdatedDt = '2024-06-01T00:00:00Z';
      vi.mocked(putFlaw)
        .mockRejectedValueOnce({ response: { status: 409 } })
        .mockResolvedValueOnce({
          ...flawData,
          title: 'Bot title',
          cve_description: 'AI description',
          updated_dt: serverUpdatedDt,
          affects: [],
        });
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        title: 'Bot title',
        cve_description: 'Server description',
        updated_dt: serverUpdatedDt,
        affects: [],
      });

      const { confirmCollisionDialog, updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();
      await flushPromises();

      // The user took the server title but kept their description.
      await confirmCollisionDialog({ title: 'server', cve_description: 'mine' });
      await flushPromises();

      expect(putFlaw).toHaveBeenNthCalledWith(
        2,
        flawData.uuid,
        expect.objectContaining({ title: 'Bot title', cve_description: 'AI description' }),
        false,
      );
      expect(flaw.value.title).toBe('Bot title');
      // Only the field resolved with 'server' retires its suggestion.
      expect(flaw.value.cve_description).toBe('AI description');
      expect(watcher.hasAppliedSuggestion.value).toBe(true);
      expect(watcher.hasPartialModification.value).toBe(false);
      const entries = useAegisMetadataTracking().getAegisMetadata().cve_description ?? [];
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ type: 'AI', value: 'AI description' });
    });

    it('ignores a second confirm while the chosen save is in flight', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      setFlaw(flawData);

      const serverUpdatedDt = '2024-06-01T00:00:00Z';
      let finishSave!: (saved: ZodFlawType) => void;
      vi.mocked(putFlaw)
        .mockRejectedValueOnce({ response: { status: 409 } })
        .mockImplementationOnce(() => new Promise((resolve) => {
          finishSave = resolve;
        }));
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        title: 'bot title',
        updated_dt: serverUpdatedDt,
      });

      const { confirmCollisionDialog, updateFlaw } = mountFlawModel();
      flaw.value.title = 'analyst title';
      await flushPromises();
      await updateFlaw();
      await flushPromises();

      const firstConfirm = confirmCollisionDialog({ title: 'server' });
      const secondConfirm = confirmCollisionDialog({ title: 'server' });
      finishSave({
        ...flawData,
        title: 'bot title',
        updated_dt: serverUpdatedDt,
        affects: [],
      });
      await Promise.all([firstConfirm, secondConfirm]);
      await flushPromises();

      expect(putFlaw).toHaveBeenCalledTimes(2);
    });

    it('should not initialize affects from server data when affect save fails', async () => {
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      setFlaw(flawData);

      const { actions, state } = useAffectsModel();
      actions.initializeAffects(flawData.affects);
      actions.markModified(flawData.affects[0].uuid!);
      const localAffects = deepCopyFromRaw(state.currentAffects.value);

      const initializeSpy = vi.spyOn(actions, 'initializeAffects');
      const saveAffectsSpy = vi.spyOn(actions, 'saveAffects').mockResolvedValue({
        hasErrors: true,
        savedAffects: [],
      });

      vi.mocked(putFlaw).mockResolvedValue({
        ...flawData,
        title: 'from-put',
        affects: [{ ...flawData.affects[0], uuid: 'stale-from-put' }],
      });

      const { updateFlaw } = mountFlawModel();
      flaw.value.title = 'altered';
      initializeSpy.mockClear();
      try {
        await flushPromises();
        await updateFlaw();
        await flushPromises();

        expect(putFlaw).toHaveBeenCalled();
        expect(initializeSpy).not.toHaveBeenCalled();
        expect(state.currentAffects.value).toEqual(localAffects);
      } finally {
        initializeSpy.mockRestore();
        saveAffectsSpy.mockRestore();
      }
    });

    it('should call postFlaw on createFlaw', () => {
      const { flaw } = useFlaw();
      flaw.value = sampleFlawRequired as ZodFlawType;
      const { createFlaw } = mountFlawModel();

      createFlaw();

      expect(postFlaw).toHaveBeenCalled();
    });

    it('should call putFlaw on updateFlaw', async () => {
      const { flaw } = useFlaw();
      flaw.value = sampleFlawFull as ZodFlawType;
      const { updateFlaw } = mountFlawModel();
      flaw.value.title = 'altered';
      await flushPromises();
      await updateFlaw();
      expect(putFlaw).toHaveBeenCalled();
    });

    it('saves pending labels before applying the flaw updated_dt', async () => {
      const { flaw, setFlaw } = useFlaw();
      const savedFlaw = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      const loadedUpdatedDt = '2024-01-01T00:00:00Z';
      const savedUpdatedDt = '2024-06-01T00:00:00Z';
      savedFlaw.updated_dt = loadedUpdatedDt;
      savedFlaw.labels = [];
      setFlaw(savedFlaw);

      const pendingLabel = { name: 'rejected', type: FlawLabelTypeEnum.WORKFLOW };
      const { labels, newLabels } = useFlawLabels();
      labels.value[pendingLabel.name] = pendingLabel;
      newLabels.value.add(pendingLabel.name);
      flaw.value.owner = 'user@redhat.com';

      const saved = {
        ...deepCopyFromRaw(savedFlaw),
        owner: 'user@redhat.com',
        updated_dt: savedUpdatedDt,
        labels: [pendingLabel],
      };
      vi.mocked(putFlaw).mockResolvedValue(saved);
      vi.mocked(getFlaw).mockResolvedValue(saved);

      let updatedDtDuringLabelSave: null | string | undefined;
      vi.mocked(createLabel).mockImplementation(async () => {
        updatedDtDuringLabelSave = flaw.value.updated_dt;
      });

      const { updateFlaw } = mountFlawModel();
      await updateFlaw();

      expect(createLabel).toHaveBeenCalledWith(savedFlaw.uuid, pendingLabel);
      // FlawEditView keys the form on updated_dt. Publishing the new token here
      // would remount the form and drop this label before createLabel runs.
      expect(updatedDtDuringLabelSave).toBe(loadedUpdatedDt);
      expect(flaw.value.updated_dt).toBe(savedUpdatedDt);
    });

    it('opens a collision dialog for a duplicate context label', async () => {
      const { setFlaw } = useFlaw();
      const loaded = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      loaded.labels = [];
      setFlaw(loaded);
      const pending = {
        name: 'kscope-in',
        type: FlawLabelTypeEnum.CONTEXT_BASED,
        state: 'NEW' as const,
        contributor: 'mine@local.invalid',
      };
      const serverLabel = { ...pending, uuid: 'server-label', contributor: 'server@local.invalid' };
      const model = mountFlawModel();
      const { labels, newLabels } = useFlawLabels();
      labels.value[pending.name] = pending;
      newLabels.value.add(pending.name);
      vi.mocked(createLabel).mockRejectedValueOnce({
        response: { status: 400, data: { name: ['Label \'kscope-in\' already exists.'] } },
      });
      vi.mocked(getFlaw).mockResolvedValue({ ...loaded, labels: [serverLabel] });

      await model.updateFlaw();
      await flushPromises();

      expect(model.showCollisionDialog.value).toBe(true);
      expect(model.collisionConflicts.value).toEqual([expect.objectContaining({
        id: 'kscope-in.create',
        label: 'Label kscope-in (create)',
      })]);
      expect(newLabels.value.has(pending.name)).toBe(true);
      expect(labels.value[pending.name]).toMatchObject(pending);

      await model.confirmCollisionDialog({ 'kscope-in.create': 'server' });
      expect(model.showCollisionDialog.value).toBe(false);
      expect(newLabels.value.size).toBe(0);
      expect(labels.value[pending.name]).toEqual(serverLabel);
    });

    it('opens a collision dialog for duplicate creation after a flaw save', async () => {
      const { flaw, setFlaw } = useFlaw();
      const loaded = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      loaded.labels = [];
      setFlaw(loaded);
      const model = mountFlawModel();
      const { labels, newLabels } = useFlawLabels();
      const pending = {
        name: 'kscope-in',
        type: FlawLabelTypeEnum.CONTEXT_BASED,
        state: 'NEW' as const,
        contributor: 'mine@local.invalid',
      };
      labels.value[pending.name] = pending;
      newLabels.value.add(pending.name);
      flaw.value.cve_description = 'Changed description';
      vi.mocked(createLabel).mockRejectedValueOnce({
        response: { status: 400, data: { name: ['Label \'kscope-in\' already exists.'] } },
      });
      vi.mocked(getFlaw).mockResolvedValue({ ...loaded, labels: [{ ...pending, uuid: 'server-label' }] });

      await model.updateFlaw();
      await flushPromises();

      expect(model.showCollisionDialog.value).toBe(true);
      expect(model.collisionConflicts.value).toEqual([expect.objectContaining({ id: 'kscope-in.create' })]);
      expect(newLabels.value.has(pending.name)).toBe(true);
    });

    it('preserves another pending label when a collision is resolved', async () => {
      const { flaw, setFlaw } = useFlaw();
      const loaded = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      loaded.labels = [{
        name: 'existing',
        uuid: 'label-1',
        type: FlawLabelTypeEnum.CONTEXT_BASED,
        contributor: 'original',
        state: 'NEW',
      }];
      setFlaw(loaded);
      const model = mountFlawModel();
      const { labels, newLabels, updatedLabels } = useFlawLabels(loaded.labels);
      labels.value.existing = { ...loaded.labels[0], contributor: 'mine' };
      updatedLabels.value.add('existing');
      const pending = { name: 'later', type: FlawLabelTypeEnum.CONTEXT_BASED, state: 'NEW' as const };
      labels.value.later = pending;
      newLabels.value.add('later');
      const serverLabel = { ...loaded.labels[0], contributor: 'theirs' };
      vi.mocked(updateLabel).mockRejectedValueOnce({ response: { status: 409 } });
      vi.mocked(createLabel).mockRejectedValueOnce(new Error('network'));
      vi.mocked(getFlaw).mockResolvedValue({ ...loaded, labels: [serverLabel] });

      await model.updateFlaw();
      await flushPromises();
      expect(model.collisionConflicts.value.map(item => item.id)).toEqual(['existing.contributor']);
      await model.confirmCollisionDialog({ 'existing.contributor': 'server' });

      expect(model.showCollisionDialog.value).toBe(false);
      expect(newLabels.value.has('later')).toBe(true);
      expect(labels.value.later).toEqual(pending);
      expect(flaw.value.labels).toEqual(loaded.labels);
    });

    it('notifies when a label changes again during conflict resolution', async () => {
      const { setFlaw } = useFlaw();
      const loaded = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      loaded.labels = [];
      setFlaw(loaded);
      const model = mountFlawModel();
      const { labels, newLabels } = useFlawLabels();
      const pending = { name: 'kscope-in', type: FlawLabelTypeEnum.CONTEXT_BASED, state: 'NEW' as const };
      labels.value[pending.name] = pending;
      newLabels.value.add(pending.name);
      const serverLabel = { ...pending, uuid: 'server-label' };
      vi.mocked(createLabel).mockRejectedValueOnce({
        response: { status: 400, data: { name: ['Label \'kscope-in\' already exists.'] } },
      });
      vi.mocked(getFlaw).mockResolvedValue({ ...loaded, labels: [serverLabel] });
      await model.updateFlaw();
      await flushPromises();
      vi.mocked(getFlaw).mockResolvedValue({ ...loaded, labels: [{ ...serverLabel, contributor: 'changed' }] });

      await model.confirmCollisionDialog({ 'kscope-in.create': 'mine' });

      expect(model.showCollisionDialog.value).toBe(true);
      expect(newLabels.value.has(pending.name)).toBe(true);
      expect(model.collisionConflicts.value[0].server).toContain('Contributor: changed');
      expect(useToastStore().addToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Label changed again' }));
      expect(createLabel).toHaveBeenCalledTimes(1);
    });

    it('discards a label-resolution refresh after navigation', async () => {
      const { flaw, setFlaw } = useFlaw();
      const loaded = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      loaded.labels = [];
      setFlaw(loaded);
      const model = mountFlawModel();
      const { labels, newLabels } = useFlawLabels();
      const pending = { name: 'kscope-in', type: FlawLabelTypeEnum.CONTEXT_BASED, state: 'NEW' as const };
      labels.value[pending.name] = pending;
      newLabels.value.add(pending.name);
      const server = { ...pending, uuid: 'server-label' };
      vi.mocked(createLabel).mockRejectedValueOnce({
        response: { status: 400, data: { name: ['Label \'kscope-in\' already exists.'] } },
      });
      vi.mocked(getFlaw).mockResolvedValue({ ...loaded, labels: [server] });
      await model.updateFlaw();
      await flushPromises();
      vi.mocked(getFlaw).mockResolvedValueOnce({ ...loaded, labels: [server] });
      vi.mocked(getFlaw).mockImplementationOnce(async () => {
        setFlaw({ ...loaded, uuid: 'another-flaw', labels: [] });
        return { ...loaded, labels: [server] };
      });

      await model.confirmCollisionDialog({ 'kscope-in.create': 'server' });
      expect(flaw.value.uuid).toBe('another-flaw');
      expect(flaw.value.labels).toEqual([]);
    });

    it('adopts server labels after a flaw-only save when no label edits are queued', async () => {
      const { flaw, setFlaw } = useFlaw();
      const loaded = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      loaded.labels = [];
      setFlaw(loaded);
      const server = { name: 'remote', uuid: 'server-label', type: FlawLabelTypeEnum.ALIAS };
      vi.mocked(putFlaw).mockResolvedValue({ ...loaded, title: 'Changed', labels: [server] });
      flaw.value.title = 'Changed';

      await mountFlawModel().updateFlaw();

      expect(flaw.value.labels).toEqual([server]);
    });

    it('should prevent saving if CVSS scores are invalid', async () => {
      const { setFlaw } = useFlaw();
      setFlaw(deepCopyFromRaw(sampleFlawFull as ZodFlawType));
      const { updateFlaw, updateVector } = mountFlawModel();

      updateVector('not valid');
      await flushPromises();
      await updateFlaw();

      expect(putFlaw).not.toHaveBeenCalled();
    });

    it('should call putFlaw when `shouldCreateJiraTask` is true', async () => {
      const { flaw } = useFlaw();
      flaw.value = sampleFlawFull as ZodFlawType;
      const { shouldCreateJiraTask, updateFlaw } = mountFlawModel();

      shouldCreateJiraTask.value = true;
      await flushPromises();
      await updateFlaw();

      expect(putFlaw).toHaveBeenCalled();
    });

    it('puts the flaw when an edit races the late affects load', async () => {
      const { flaw, isFlawUpdated, setFlaw, setLateFlawField } = useFlaw();
      // getFlaw excludes affects: the model loads without them and the
      // paginated affects fetch fills them in later.
      const flawData = { ...deepCopyFromRaw(sampleFlawFull as ZodFlawType), affects: [] };
      setFlaw(flawData);

      const { updateFlaw } = mountFlawModel();

      // An AI suggestion (or any edit) applied while affects were still loading.
      flaw.value.cve_description = 'AI suggested description';
      // The affects fetch lands afterwards, syncing only its own baseline.
      setLateFlawField('affects', [{ uuid: 'late-affect-uuid' }] as ZodAffectType[]);
      await flushPromises();
      expect(isFlawUpdated.value).toBe(true);

      await updateFlaw();
      await flushPromises();

      expect(putFlaw).toHaveBeenCalledTimes(1);
      expect(putFlaw).toHaveBeenCalledWith(
        flawData.uuid,
        expect.objectContaining({ cve_description: 'AI suggested description' }),
        false,
        { suppressConflictToast: true },
      );
    });
  });

  describe('affect conflict confirm', () => {
    afterEach(() => {
      vi.mocked(getFlaw).mockReset();
      vi.mocked(getFlaw).mockResolvedValue({} as ZodFlawType);
    });

    it('keeps the flaw token and pending labels when an affect conflict is resolved', async () => {
      const { flaw, setFlaw } = useFlaw();
      const affect = affectRow('affect-uuid', 'LOW');
      const flawData = {
        ...deepCopyFromRaw(sampleFlawRequired as ZodFlawType),
        affects: [affect],
        updated_dt: '2026-01-01T00:00:00Z',
      };
      setFlaw(flawData);
      initializeAffects([affect]);
      const { markRemoved, removeAffects } = useAffectsModel().actions;
      markRemoved(affect.uuid!);
      vi.mocked(getAffects).mockResolvedValue({
        data: { results: [{ ...affect, impact: 'IMPORTANT', updated_dt: '2026-03-01T00:00:00Z' }] },
      } as any);
      await expect(removeAffects()).rejects.toThrow('Affect was edited on the server');

      const { labels, newLabels } = useFlawLabels();
      labels.value.needs_review = { name: 'needs_review', type: FlawLabelTypeEnum.WORKFLOW };
      newLabels.value.add('needs_review');
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        title: 'someone else',
        updated_dt: '2026-04-01T00:00:00Z',
      });

      const { confirmCollisionDialog, showCollisionDialog } = mountFlawModel();
      await confirmCollisionDialog({ [`${affect.uuid}:deleted`]: 'server' });

      expect(showCollisionDialog.value).toBe(false);
      expect(flaw.value.updated_dt).toBe('2026-01-01T00:00:00Z');
      expect(flaw.value.title).toBe(flawData.title);
      expect(newLabels.value.has('needs_review')).toBe(true);
      expect(getFlaw).not.toHaveBeenCalled();
      expect(deleteAffects).not.toHaveBeenCalled();
      expect(useAffectsModel().state.currentAffects.value[0]).toMatchObject({
        impact: 'IMPORTANT',
        uuid: affect.uuid,
      });
    });

    it('removes a recreated affect from the new list after confirm saves it', async () => {
      const { flaw, setFlaw } = useFlaw();
      const affect = affectRow('affect-uuid', 'LOW');
      setFlaw({
        ...deepCopyFromRaw(sampleFlawRequired as ZodFlawType),
        affects: [affect],
        updated_dt: '2026-01-01T00:00:00Z',
      });
      initializeAffects([affect]);
      const { markModified, saveAffects } = useAffectsModel().actions;
      useAffectsModel().state.currentAffects.value[0].impact = 'CRITICAL';
      markModified(affect.uuid!);
      vi.mocked(getAffects).mockResolvedValue({ data: { results: [] } } as any);
      vi.mocked(putAffects).mockRejectedValue({ response: { status: 404 } });
      await expect(saveAffects()).rejects.toMatchObject({ response: { status: 404 } });

      const created = { ...affect, impact: 'CRITICAL', uuid: 'recreated-uuid', updated_dt: '2026-02-01T00:00:00Z' };
      vi.mocked(postAffects).mockResolvedValue({
        data: { failed: [], results: [created] },
      } as any);

      const { confirmCollisionDialog } = mountFlawModel();
      await confirmCollisionDialog({ [`${affect.uuid}:removed`]: 'mine' });

      expect(postAffects).toHaveBeenCalled();
      expect(useAffectsModel().state.newAffects.size).toBe(0);
      expect(flaw.value.affects.map(row => row.uuid)).toEqual(['recreated-uuid']);
      expect(flaw.value.updated_dt).toBe('2026-01-01T00:00:00Z');
    });

    it('checks a delete that the flaw dialog did not show', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      const affect = flawData.affects[0];
      affect.impact = 'LOW';
      flawData.title = 'original title';
      flawData.updated_dt = '2026-01-01T00:00:00Z';
      setFlaw(flawData);
      initializeAffects(flawData.affects);
      useAffectsModel().actions.markRemoved(affect.uuid!);
      vi.mocked(getAffects).mockResolvedValue({
        data: { results: [{ ...affect, impact: 'IMPORTANT' }] },
      } as any);
      const serverUpdatedDt = '2024-06-01T00:00:00Z';
      vi.mocked(putFlaw)
        .mockRejectedValueOnce({ response: { status: 409 } })
        .mockResolvedValueOnce({ ...flawData, title: 'bot title', updated_dt: serverUpdatedDt, affects: [] });
      vi.mocked(getFlaw).mockResolvedValue({
        ...flawData,
        title: 'bot title',
        updated_dt: '2026-05-01T00:00:00Z',
        affects: [],
      });

      const { confirmCollisionDialog, showCollisionDialog, updateFlaw } = mountFlawModel();
      flaw.value.title = 'analyst title';
      await updateFlaw();
      expect(showCollisionDialog.value).toBe(true);
      const flawFetches = vi.mocked(getFlaw).mock.calls.length;
      await confirmCollisionDialog({ title: 'server' });

      expect(deleteAffects).not.toHaveBeenCalled();
      expect(showCollisionDialog.value).toBe(true);
      expect(flaw.value.title).toBe('bot title');
      expect(flaw.value.updated_dt).toBe(serverUpdatedDt);
      expect(vi.mocked(getFlaw).mock.calls.length).toBe(flawFetches);
    });

    it('keeps the failed edit when a recreated affect is saved in the same confirm', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const gone = affectRow('gone-uuid', 'LOW');
      const edited = affectRow('edit-uuid', 'LOW');
      setFlaw({
        ...deepCopyFromRaw(sampleFlawRequired as ZodFlawType),
        affects: [gone, edited],
        updated_dt: '2026-01-01T00:00:00Z',
      });
      initializeAffects([gone, edited]);
      const { currentAffects, modifiedAffects } = useAffectsModel().state;
      currentAffects.value[0].impact = 'CRITICAL';
      currentAffects.value[1].impact = 'CRITICAL';
      const { markModified, saveAffects } = useAffectsModel().actions;
      markModified(gone.uuid!);
      markModified(edited.uuid!);
      vi.mocked(getAffects).mockResolvedValue({ data: { results: [edited] } } as any);
      vi.mocked(putAffects)
        .mockRejectedValueOnce({ response: { status: 404 } })
        .mockResolvedValueOnce({
          data: { failed: [{ errors: { impact: ['invalid'] }, index: 0 }], results: [] },
        } as any);
      await expect(saveAffects()).rejects.toMatchObject({ response: { status: 404 } });

      const created = {
        ...gone,
        impact: 'CRITICAL',
        uuid: 'recreated-uuid',
        updated_dt: '2026-02-01T00:00:00Z',
      };
      vi.mocked(postAffects).mockResolvedValue({
        data: { failed: [], results: [created] },
      } as any);

      const { confirmCollisionDialog } = mountFlawModel();
      await confirmCollisionDialog({ [`${gone.uuid}:removed`]: 'mine' });

      expect(flaw.value.affects.map(row => row.uuid).sort()).toEqual(['edit-uuid', 'recreated-uuid']);
      expect(currentAffects.value.find(row => row.uuid === edited.uuid)).toMatchObject({ impact: 'CRITICAL' });
      expect(modifiedAffects.has(edited.uuid!)).toBe(true);
    });

    it('keeps a failed affect edit when an earlier delete succeeds', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      setFlaw(flawData);
      initializeAffects(flawData.affects);
      const deleting = flawData.affects[0];
      const editing = flawData.affects[1];
      const { currentAffects, modifiedAffects } = useAffectsModel().state;
      const edit = currentAffects.value.find(row => row.uuid === editing.uuid)!;
      edit.impact = 'CRITICAL';
      useAffectsModel().actions.markModified(editing.uuid!);
      useAffectsModel().actions.markRemoved(deleting.uuid!);
      vi.mocked(getAffects).mockResolvedValue({
        data: { results: flawData.affects },
      } as any);
      vi.mocked(putAffects).mockResolvedValue({
        data: { failed: [{ errors: { impact: ['invalid'] }, index: 0 }], results: [] },
      } as any);

      const { updateFlaw } = mountFlawModel();
      await updateFlaw();

      const flawUuids = flaw.value.affects.map(row => row.uuid);
      const currentUuids = currentAffects.value.map(row => row.uuid);
      expect(flawUuids).not.toContain(deleting.uuid);
      expect(currentUuids).not.toContain(deleting.uuid);
      expect(currentUuids).toContain(editing.uuid);
      expect(currentAffects.value.find(row => row.uuid === editing.uuid)?.impact).toBe('CRITICAL');
      expect(modifiedAffects.has(editing.uuid!)).toBe(true);
      expect(deleteAffects).toHaveBeenCalled();
    });

    it('does not save a flaw that changed while its affects were reloading', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      setFlaw(flawData);
      initializeAffects(flawData.affects);
      flaw.value.title = 'analyst title';
      vi.mocked(getAffects).mockImplementation(async () => {
        setFlaw({ ...deepCopyFromRaw(sampleFlawFull as ZodFlawType), uuid: 'other-flaw' });
        return { data: { results: [] } } as any;
      });

      const { updateFlaw } = mountFlawModel();
      await updateFlaw();

      expect(putFlaw).not.toHaveBeenCalled();
      expect(flaw.value.uuid).toBe('other-flaw');
    });
  });

  describe('affect validation', () => {
    it('should reflect affect changes in validation', () => {
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      const affectWithInvalidPurl: ZodAffectType = {
        ...flawData.affects[0],
        purl: 'pkg:oci/namespace/image@1.0.0',
      };

      flawData.affects = [affectWithInvalidPurl];
      setFlaw(flawData);

      const { isValid } = mountFlawModel();
      const { initializeAffects } = useAffectsModel().actions;
      const { currentAffects } = useAffectsModel().state;

      initializeAffects(flaw.value.affects);

      expect(isValid()).toBe(false);

      const updatedAffect = {
        ...currentAffects.value[0],
        purl: 'pkg:oci/image@1.0.0',
      };
      currentAffects.value[0] = updatedAffect;

      expect(isValid()).toBe(true);
    });

    it('should validate with currentAffects, not flaw.value.affects', () => {
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      const affectWithValidPurl: ZodAffectType = {
        ...flawData.affects[0],
        purl: 'pkg:rpm/redhat/kernel@5.14.0',
      };

      flawData.affects = [affectWithValidPurl];
      setFlaw(flawData);

      const { isValid } = mountFlawModel();
      const { initializeAffects } = useAffectsModel().actions;
      const { currentAffects } = useAffectsModel().state;

      initializeAffects(flaw.value.affects);

      expect(isValid()).toBe(true);

      currentAffects.value[0] = {
        ...currentAffects.value[0],
        purl: 'pkg:oci/namespace/image@1.0.0',
      };

      expect(isValid()).toBe(false);

      expect(flaw.value.affects[0].purl).toBe('pkg:rpm/redhat/kernel@5.14.0');
      expect(currentAffects.value[0].purl).toBe('pkg:oci/namespace/image@1.0.0');
    });
  });

  describe.each(['create', 'update'] as const)('steering notes on %s', (mode) => {
    function loadFlaw(metadata: unknown) {
      const data = deepCopyFromRaw(sampleFlawRequired as ZodFlawType);
      if (mode === 'create') data.uuid = '';
      data.aegis_meta = metadata;
      useFlaw().setFlaw(data);
      useAegisMetadataTracking().setAegisMetadata(data.aegis_meta);
    }

    function mockSuccessfulSave() {
      if (mode === 'create') {
        vi.mocked(postFlaw).mockImplementationOnce(async data => ({
          ...deepCopyFromRaw(data), uuid: 'created-flaw',
        }));
      } else {
        vi.mocked(putFlaw).mockImplementationOnce(async (_uuid, data) => deepCopyFromRaw(data));
      }
    }

    function savedPayload(call = 0) {
      return mode === 'create'
        ? vi.mocked(postFlaw).mock.calls[call][0]
        : vi.mocked(putFlaw).mock.calls[call][1];
    }

    it.each(['  Internal context\n分析 🔒\t ', ''])('persists notes %j without AI changes or feedback', async (notes) => {
      loadFlaw({ steering_notes: 'Loaded context' });
      const { flaw, isFlawUpdated } = useFlaw();
      const model = mountFlawModel();
      model.steeringNotes.setDraft(notes);
      expect(isFlawUpdated.value).toBe(false);
      model.steeringNotes.save();
      model.steeringNotes.setDraft('Unapplied draft');
      expect(isFlawUpdated.value).toBe(true);
      expect(useAegisMetadataTracking().hasAegisChanges()).toBe(false);
      mockSuccessfulSave();

      await (mode === 'create' ? model.createFlaw() : model.updateFlaw());
      expect(mode === 'create' ? postFlaw : putFlaw).toHaveBeenCalledTimes(1);
      expect(savedPayload().aegis_meta).toEqual({ steering_notes: notes });
      expect(savedPayload()).not.toHaveProperty('steering_notes');
      expect(flaw.value.aegis_meta.steering_notes).toBe(notes);
      expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();
      expect(model.isSaving.value).toBe(false);
    });

    it.each(['Current analyst context', ''])('keeps notes %j authoritative alongside old and new AI histories',
      async (notes) => {
        const metadata = {
          steering_notes: 'Stale snapshot context',
          cwe_id: [{ type: 'AI-Bot', timestamp: '2024-01-01T00:00:00Z', value: 'CWE-79' }],
          aegis_bot_processed: true,
          custom: { source: 'original' },
          sources: ['existing source'],
        };
        loadFlaw(metadata);
        const { flaw } = useFlaw();
        const model = mountFlawModel();
        model.steeringNotes.setDraft(notes);
        model.steeringNotes.save();
        useAegisMetadataTracking().trackAIChange('title', 'AI', 'Fresh AI title');
        flaw.value.title = 'Fresh AI title';
        flaw.value.aegis_meta.aegis_bot_processed = false;
        flaw.value.aegis_meta.custom = { source: 'current analyst' };
        model.steeringNotes.setDraft('Unapplied draft');
        mockSuccessfulSave();

        await (mode === 'create' ? model.createFlaw() : model.updateFlaw());
        expect(mode === 'create' ? postFlaw : putFlaw).toHaveBeenCalledTimes(1);
        expect(savedPayload().aegis_meta).toEqual({
          ...metadata,
          steering_notes: notes,
          aegis_bot_processed: false,
          custom: { source: 'current analyst' },
          title: [expect.objectContaining({ type: 'AI', value: 'Fresh AI title' })],
        });
        expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();
      });

    it.each(['Recoverable context', ''])('retains applied notes %j and the draft after failure, then retries',
      async (notes) => {
        loadFlaw({ steering_notes: 'Loaded context' });
        const { flaw, initialFlaw, isFlawUpdated } = useFlaw();
        const model = mountFlawModel();
        model.steeringNotes.setDraft(notes);
        model.steeringNotes.save();
        model.steeringNotes.setDraft('Recoverable unapplied draft');
        const persistence = mode === 'create' ? vi.mocked(postFlaw) : vi.mocked(putFlaw);
        persistence.mockRejectedValueOnce(new Error('OSIDB unavailable'));
        const logError = vi.mocked(console.error);
        const failOnError = logError.getMockImplementation()!;
        logError.mockImplementation(() => {});
        try {
          await (mode === 'create' ? model.createFlaw() : model.updateFlaw());
        } finally {
          logError.mockImplementation(failOnError);
        }

        expect(persistence).toHaveBeenCalledTimes(1);
        expect(savedPayload().aegis_meta).toEqual({ steering_notes: notes });
        expect(flaw.value.aegis_meta).toEqual({ steering_notes: notes });
        expect(initialFlaw.value.aegis_meta).toEqual({ steering_notes: 'Loaded context' });
        expect(model.steeringNotes.draft.value).toBe('Recoverable unapplied draft');
        expect(isFlawUpdated.value).toBe(true);
        expect(model.isSaving.value).toBe(false);
        expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();

        mockSuccessfulSave();
        await (mode === 'create' ? model.createFlaw() : model.updateFlaw());
        expect(persistence).toHaveBeenCalledTimes(2);
        expect(savedPayload(1).aegis_meta).toEqual({ steering_notes: notes });
      });
  });

  describe('labels validation', () => {
    it('is valid when labels omit optional fields like state and relevant', () => {
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      // OSIDB only guarantees 'uuid' and 'name'; state/relevant/contributor vary per label type.
      flawData.labels = [{ uuid: 'uuid-1', name: 'core_bu', type: FlawLabelTypeEnum.BU }];
      setFlaw(flawData);

      const { isValid } = mountFlawModel();
      const { initializeAffects } = useAffectsModel().actions;
      initializeAffects(flaw.value.affects);

      expect(isValid()).toBe(true);
    });
  });

  describe('maybeReportProgrammaticFeedback', () => {
    const { setAegisMetadata } = useAegisMetadataTracking();

    beforeEach(() => {
      setAegisMetadata({});
    });

    it('should send feedback for AI type changes', async () => {
      const { flaw } = useFlaw();
      // Use direct assignment (not setFlaw) to avoid syncing initialFlaw
      flaw.value = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      const { updateFlaw } = mountFlawModel();

      // Set up AI metadata and change value AFTER mounting (like existing tests)
      setAegisMetadata({
        cwe_id: [{
          type: 'AI',
          timestamp: new Date().toISOString(),
          value: 'CWE-79',
        }],
      });

      // Change the field value (simulates user accepting suggestion)
      flaw.value.cwe_id = 'CWE-79';
      flaw.value.title = 'altered title';

      await flushPromises();
      await updateFlaw();

      expect(putFlaw).toHaveBeenCalled();
      expect(sendProgrammaticFeedbackMock).toHaveBeenCalledWith({
        feature: 'suggest-cwe',
        cveId: 'CVE-2024-1234',
        email: expect.any(String),
        suggested_value: 'CWE-79',
        submitted_value: 'CWE-79',
      });
    });

    it('should send feedback for Partial AI type changes', async () => {
      const { flaw } = useFlaw();
      // Use direct assignment (not setFlaw) to avoid syncing initialFlaw
      flaw.value = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      const { updateFlaw } = mountFlawModel();

      const aiTimestamp = new Date('2024-01-01T00:00:00Z').toISOString();
      const partialAiTimestamp = new Date('2024-01-02T00:00:00Z').toISOString();

      // Set up metadata with both AI and Partial AI entries
      // AI entry is preserved when Partial AI is added
      setAegisMetadata({
        cwe_id: [
          {
            type: 'AI',
            timestamp: aiTimestamp,
            value: 'CWE-79', // Original AI suggestion
          },
          {
            type: 'Partial AI',
            timestamp: partialAiTimestamp,
            value: 'CWE-79 (modified)', // User-modified value
          },
        ],
      });

      // Change the field value and title to ensure isFlawUpdated is true
      flaw.value.cwe_id = 'CWE-79 (modified)';
      flaw.value.title = 'altered title';

      await flushPromises();
      await updateFlaw();

      expect(putFlaw).toHaveBeenCalled();
      // suggested_value should use the AI entry value, not the Partial AI value
      expect(sendProgrammaticFeedbackMock).toHaveBeenCalledWith({
        feature: 'suggest-cwe',
        cveId: 'CVE-2024-1234',
        email: expect.any(String),
        suggested_value: 'CWE-79', // Original AI suggestion from AI entry
        submitted_value: 'CWE-79 (modified)', // User-modified value
      });
    });

    it('should not send feedback when aegis metadata is empty', async () => {
      const { flaw } = useFlaw();
      flaw.value = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      setAegisMetadata({});

      flaw.value.title = 'changed title';

      const { updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();

      expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();
    });

    it('should not send feedback when CVE ID is missing', async () => {
      const { flaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      flawData.cve_id = null;
      flaw.value = flawData;

      setAegisMetadata({
        cwe_id: [{
          type: 'AI',
          timestamp: new Date().toISOString(),
          value: 'CWE-79',
        }],
      });

      flaw.value.cwe_id = 'CWE-79';

      const { updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();

      expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();
    });

    it('should not send feedback when field value has not changed from initial', async () => {
      const { flaw, setFlaw } = useFlaw();
      const flawData = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      flawData.cwe_id = 'CWE-79'; // Same as suggestion
      // Use setFlaw to sync initialFlaw with flaw (both have CWE-79)
      setFlaw(flawData);

      setAegisMetadata({
        cwe_id: [{
          type: 'AI',
          timestamp: new Date().toISOString(),
          value: 'CWE-79',
        }],
      });

      // Need to trigger an update by changing something else
      flaw.value.title = 'changed title';

      const { updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();

      // cwe_id feedback should not be sent because flaw.cwe_id === initialFlaw.cwe_id
      expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();
    });

    it('should use the most recent change by timestamp when multiple exist', async () => {
      const { flaw } = useFlaw();
      flaw.value = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      const { updateFlaw } = mountFlawModel();

      const oldTimestamp = new Date('2024-01-01T00:00:00Z').toISOString();
      const newTimestamp = new Date('2024-01-02T00:00:00Z').toISOString();

      // Set up metadata with multiple entries (AI first, then Partial AI)
      setAegisMetadata({
        impact: [
          {
            type: 'AI',
            timestamp: oldTimestamp,
            value: 'LOW',
          },
          {
            type: 'Partial AI',
            timestamp: newTimestamp,
            value: 'MODERATE',
          },
        ],
      });

      // Change impact and title to ensure isFlawUpdated is true
      flaw.value.impact = 'MODERATE';
      flaw.value.title = 'altered title';

      await flushPromises();
      await updateFlaw();

      // Should always use the AI entry value for suggested_value, not the Partial AI value
      expect(putFlaw).toHaveBeenCalled();
      expect(sendProgrammaticFeedbackMock).toHaveBeenCalledWith({
        feature: 'suggest-impact',
        cveId: 'CVE-2024-1234',
        email: expect.any(String),
        suggested_value: 'LOW', // Original AI suggestion from AI entry
        submitted_value: 'MODERATE', // User-modified value
      });
    });

    it('should skip fields without a mapped feature name', async () => {
      const { flaw } = useFlaw();
      flaw.value = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      // Set up metadata for a field that doesn't have a feature mapping
      setAegisMetadata({
        unknown_field: [{
          type: 'AI',
          timestamp: new Date().toISOString(),
          value: 'some value',
        }],
      });

      flaw.value.title = 'changed';

      const { updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();

      expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();
    });

    it('should send programmatic feedback for AI-Bot changes', async () => {
      const { flaw } = useFlaw();
      flaw.value = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      setAegisMetadata({
        cwe_id: [{
          type: 'AI-Bot',
          timestamp: new Date('2024-01-01T00:00:00Z').toISOString(),
          value: 'CWE-89',
        }],
      });

      flaw.value.cwe_id = 'CWE-79'; // Different from suggested value

      const { updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();

      expect(putFlaw).toHaveBeenCalled();
      expect(sendProgrammaticFeedbackMock).toHaveBeenCalledWith({
        feature: 'suggest-cwe',
        cveId: 'CVE-2024-1234',
        suggested_value: 'CWE-89',
        submitted_value: 'CWE-79',
        email: '',
      });
    });

    it('should skip changes that are not AI, Partial AI, or AI-Bot type', async () => {
      const { flaw } = useFlaw();
      flaw.value = deepCopyFromRaw(sampleFlawFull as ZodFlawType);

      setAegisMetadata({
        cwe_id: [{
          type: 'Manual' as any,
          timestamp: new Date().toISOString(),
          value: 'CWE-79',
        }],
      });

      flaw.value.cwe_id = 'CWE-79';

      const { updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();

      expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();
    });

    it('should not send feedback when the flaw is embargoed', async () => {
      const { flaw } = useFlaw();
      flaw.value = deepCopyFromRaw(sampleFlawFull as ZodFlawType);
      flaw.value.embargoed = true;
      flaw.value.unembargo_dt = '2099-01-01T00:00:00Z';

      setAegisMetadata({
        cwe_id: [{
          type: 'AI',
          timestamp: new Date().toISOString(),
          value: 'CWE-79',
        }],
      });

      flaw.value.cwe_id = 'CWE-79';
      flaw.value.title = 'altered title';

      const { updateFlaw } = mountFlawModel();
      await flushPromises();
      await updateFlaw();

      expect(putFlaw).toHaveBeenCalled();
      expect(sendProgrammaticFeedbackMock).not.toHaveBeenCalled();
    });
  });
});
