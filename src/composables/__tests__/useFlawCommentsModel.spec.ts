import { ref } from 'vue';

import { flushPromises } from '@vue/test-utils';

import { useFlawCommentsModel } from '@/composables/useFlawCommentsModel';
import { blankFlaw } from '@/composables/useFlaw';

import { getJiraComments, postJiraComment } from '@/services/JiraService';
import type { ZodFlawType } from '@/types/zodFlaw';

vi.mock('@/services/JiraService');

describe('useFlawCommentsModel', () => {
  const flaw = ref<ZodFlawType>({
    ...blankFlaw(),
    comments: [],
    task_key: 'TASK-123',
    uuid: 'uuid-123',
    embargoed: false,
  });
  const isSaving = ref(false);

  it('should initialize correctly', () => {
    const {
      internalComments,
      internalCommentsAvailable,
      isLoadingInternalComments,
    } = useFlawCommentsModel(flaw, isSaving);

    expect(internalComments.value).toEqual([]);
    expect(isLoadingInternalComments.value).toBe(false);
    expect(internalCommentsAvailable.value).toBe(false);
  });

  it('should load internal comments when task_key is present', async () => {
    vi.mocked(getJiraComments, { partial: true }).mockResolvedValue({
      response: { ok: true } as Response,
      data: { comments: [{ author: { accountId: 'author' }, created: 'date', renderedBody: 'body' }] },
    });
    const {
      internalComments,
      internalCommentsAvailable,
      isLoadingInternalComments,
      loadInternalComments,
    } = useFlawCommentsModel(flaw, isSaving);

    loadInternalComments();
    await flushPromises();

    expect(internalCommentsAvailable.value).toBe(true);
    expect(internalComments.value).toEqual(
      [{ creator: 'author', created_dt: 'date', text: 'body' }],
    );
    expect(isLoadingInternalComments.value).toBe(false);
  });

  it('should handle error when loading internal comments', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getJiraComments).mockRejectedValue({ response: { ok: false, status: 404 } });
    const {
      internalCommentsAvailable,
      isLoadingInternalComments,
      loadInternalComments,
    } = useFlawCommentsModel(flaw, isSaving);

    loadInternalComments();
    await flushPromises();

    expect(internalCommentsAvailable.value).toBe(false);
    expect(isLoadingInternalComments.value).toBe(false);
  });

  it('should add an internal comment', async () => {
    vi.mocked(postJiraComment).mockResolvedValue({});
    vi.mocked(getJiraComments, { partial: true }).mockResolvedValue({
      response: { ok: true } as Response,
      data: { comments: [] },
    });
    const { addInternalComment } = useFlawCommentsModel(flaw, isSaving);

    addInternalComment('comment');
    await flushPromises();

    expect(postJiraComment).toHaveBeenCalledWith('TASK-123', 'comment');
    expect(isSaving.value).toBe(false);
  });

  it('should not add an internal comment without a task key', async () => {
    flaw.value.task_key = '';
    const { addInternalComment } = useFlawCommentsModel(flaw, isSaving);

    addInternalComment('comment');
    await flushPromises();

    expect(postJiraComment).not.toHaveBeenCalled();
    flaw.value.task_key = 'TASK-123';
  });
});
