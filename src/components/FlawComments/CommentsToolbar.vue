<script setup lang="ts">
import { jiraTaskUrl } from '@/services/JiraService';

defineProps<{
  internalCommentsAvailable: boolean;
  isAddingNewComment: boolean;
  isSaving: boolean;
  showJiraLink: boolean;
  taskKey: null | string | undefined;
}>();

const emit = defineEmits<{
  startNewComment: [];
}>();
</script>

<template>
  <div class="d-flex mb-4 sticky-top p-3 ps-0 border-bottom align-items-center" style="background-color: white;">
    <div class="d-flex gap-2">
      <button
        type="button"
        class="btn btn-secondary"
        :disabled="!internalCommentsAvailable || isSaving || isAddingNewComment"
        @click="emit('startNewComment')"
      >
        Add Internal Comment
      </button>
      <a
        v-if="showJiraLink"
        :href="taskKey ? jiraTaskUrl(taskKey) : '#'"
        target="_blank"
        class="btn tab-btn border border-secondary"
      >
        View in Jira
      </a>
    </div>
  </div>
</template>
