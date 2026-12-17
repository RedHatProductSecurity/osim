import { computed, ref, type Ref } from 'vue';

import { getJiraComments, postJiraComment } from '@/services/JiraService';
import type { ZodFlawCommentType, ZodFlawType } from '@/types/zodFlaw';
import { orderCommentsByDate } from '@/utils/helpers';

export function useFlawCommentsModel(flaw: Ref<ZodFlawType>, isSaving: Ref<boolean>) {
  const internalCommentsAvailable = ref(false);
  const isLoadingInternalComments = ref(false);
  const internalComments = ref<ZodFlawCommentType[]>([]);

  const orderedInternalComments = computed<ZodFlawCommentType[]>(
    () => orderCommentsByDate(internalComments.value),
  );

  function loadInternalComments() {
    isLoadingInternalComments.value = true;

    if (!flaw.value.task_key) {
      internalCommentsAvailable.value = false;
      isLoadingInternalComments.value = false;
      return;
    }

    getJiraComments(flaw.value.task_key)
      .then((res) => {
        if (res.response.ok) {
          internalCommentsAvailable.value = true;
        }
        if (res.data.comments.length >= 0) {
          internalComments.value = parseJiraComments(res.data.comments);
        }
      })
      .catch((res) => {
        if (res?.response?.status === 404) {
          console.error('useFlawCommentsModel::loadInternalComments() Error loading Jira comments: Task id not found.');
        } else {
          console.error('useFlawCommentsModel::loadInternalComments() Error loading Jira comments');
        }
        internalCommentsAvailable.value = false;
      })
      .finally(() => {
        isLoadingInternalComments.value = false;
      });
  }

  function addInternalComment(comment: string) {
    if (!flaw.value.task_key) {
      return;
    }
    isSaving.value = true;
    postJiraComment(flaw.value.task_key, comment)
      .then(() => {
        loadInternalComments();
      })
      .finally(() => isSaving.value = false);
  }

  function parseJiraComments(comments: ZodFlawCommentType[]) {
    return comments.map((comment: any) => ({
      // accountId used by CommentList.vue to build profile URL and resolve display name
      creator: comment.author.accountId,
      created_dt: comment.created,
      // renderedBody is pre-rendered HTML from Jira (requires ?expand=renderedBody)
      text: comment.renderedBody ?? '',
    })) as ZodFlawCommentType[];
  }

  return {
    internalComments: orderedInternalComments,
    addInternalComment,
    loadInternalComments,
    isLoadingInternalComments,
    internalCommentsAvailable,
  };
}
