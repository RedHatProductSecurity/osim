<script setup lang="ts">
import { ref, watch } from 'vue';

import { DateTime } from 'luxon';
import sanitizeHtml from 'sanitize-html';

import { getJiraUser, jiraUserUrl } from '@/services/JiraService';
import { type ZodFlawCommentType } from '@/types/zodFlaw';
import LoadingSpinner from '@/widgets/LoadingSpinner/LoadingSpinner.vue';

const props = defineProps<{
  commentList: ZodFlawCommentType[];
}>();

const userDisplayNameCache: Record<string, string> = {};
const parsedComments = ref<string[]>([]);
const isParsingComments = ref(false);

async function resolveAccountId(accountId: string): Promise<string> {
  if (userDisplayNameCache[accountId]) {
    return userDisplayNameCache[accountId];
  }
  const user = await getJiraUser(accountId);
  const displayName = user?.displayName ?? accountId;
  userDisplayNameCache[accountId] = displayName;
  return displayName;
}

watch(() => props.commentList, async (comments) => {
  isParsingComments.value = true;

  // Pre-resolve display names for comment authors (accountId → displayName)
  await Promise.all(
    comments
      .filter(c => c.creator)
      .map(c => resolveAccountId(c.creator!)),
  );

  parsedComments.value = comments.map((c) => {
    // Convert <p> tags to simple line breaks
    const html = sanitizeHtml(c.text ?? '')
      .replace(/<\/p>\s*<p[^>]*>/gi, '<br>')  // Convert paragraph breaks to <br>
      .replace(/<\/?p[^>]*>/gi, '')             // Strip remaining <p> tags
      .replace(/(<br\s*\/?>[\s\n]*)+/gi, '<br>') // Collapse multiple <br>
      .trim();
    return html;
  });

  isParsingComments.value = false;
}, { immediate: true });
</script>

<template>
  <ul class="comments list-unstyled">
    <li
      v-for="(comment, commentIndex) in commentList"
      :key="commentIndex"
      class="p-4 mt-3 rounded-2 bg-light-orange"
    >
      <div class="d-flex border-bottom pb-3 align-items-center">
        <i class="bi bi-caret-right-fill me-2"></i>
        <a
          :href="jiraUserUrl(comment.creator || '')"
          target="_blank"
        >
          {{ comment.creator ? (userDisplayNameCache[comment.creator] ?? comment.creator) : '' }}
        </a>
        - {{ DateTime.fromISO(comment.created_dt ?? '',{ setZone: true })
          .toFormat('yyyy-MM-dd hh:mm a ZZZZ') }}
      </div>
      <LoadingSpinner v-if="isParsingComments" type="border" class="mt-2" />
      <!--eslint-disable-next-line vue/no-v-html -->
      <p v-else class="osim-flaw-comment" v-html="parsedComments[commentIndex]" />
    </li>
  </ul>
</template>
