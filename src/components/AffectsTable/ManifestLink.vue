<script lang="ts" setup>
import { computed } from 'vue';

import { osimRuntime } from '@/stores/osimRuntime';
import type { ZodAffectType } from '@/types';

const props = defineProps<{
  affect: ZodAffectType;
}>();

// the real BOMQ URL is deployment config (osim-ops ConfigMap), never committed here
const manifestUrl = computed(() => {
  const reference = props.affect.assist_meta?.manifest_evidence?.manifest_url;
  if (!reference) return undefined;
  try {
    return new URL(reference, osimRuntime.value.backends.bomq || 'http://bomq-service:8007').href;
  } catch {
    return undefined;
  }
});
</script>
<template>
  <a
    v-if="manifestUrl"
    :href="manifestUrl"
    target="_blank"
    rel="noopener noreferrer"
    :title="manifestUrl"
    class="ms-1 text-nowrap flex-shrink-0"
  >Manifest <i class="bi-box-arrow-up-right"></i></a>
</template>
