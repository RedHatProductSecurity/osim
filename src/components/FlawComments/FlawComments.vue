<script setup lang="ts">
import { onMounted, ref } from 'vue';

import CommentList from '@/components/FlawComments/CommentList.vue';
import CommentsToolbar from '@/components/FlawComments/CommentsToolbar.vue';
import NewCommentForm from '@/components/FlawComments/NewCommentForm.vue';

import { type ZodFlawCommentType } from '@/types/zodFlaw';

const props = defineProps<{
  internalComments: ZodFlawCommentType[];
  internalCommentsAvailable: boolean;
  isLoadingInternalComments: boolean;
  isSaving: boolean;
  taskKey: null | string | undefined;
}>();

const emit = defineEmits<{
  'comment:addInternalComment': [comment: string];
  'loadInternalComments': [];
}>();

const isAddingNewComment = ref(false);

onMounted(() => {
  emit('loadInternalComments');
});

function handleCommentSave(newComment: string) {
  emit('comment:addInternalComment', newComment);
  isAddingNewComment.value = false;
}
</script>

<template>
  <section class="osim-comments">
    <h4>Comments</h4>
    <CommentsToolbar
      :isAddingNewComment
      :internalCommentsAvailable
      :isSaving
      :showJiraLink="internalCommentsAvailable && internalComments.length > 0"
      :taskKey
      @startNewComment="() => isAddingNewComment = true"
    />
    <div v-if="!internalCommentsAvailable" class="alert alert-danger">
      Internal comments not available
    </div>
    <NewCommentForm
      :taskKey
      :isAddingNewComment
      :isSaving
      @saveComment="(newComment) => handleCommentSave(newComment)"
      @cancelComment="() => isAddingNewComment = false"
    />
    <div style="min-height: 250px;">
      <span
        v-if="isLoadingInternalComments"
        class="spinner-border spinner-border-sm"
        role="status"
      >
        <span class="visually-hidden">Loading...</span>
      </span>
      <CommentList v-else-if="internalComments.length > 0" :commentList="internalComments" />
      <span v-else class="p-3">No internal comments</span>
    </div>
  </section>
</template>

<style scoped lang="scss">
.osim-comments {
  :deep(.osim-flaw-comment) {
    white-space: pre-wrap;
    line-height: 1.4;
  }
}
</style>
