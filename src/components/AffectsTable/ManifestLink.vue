<script lang="ts" setup>
import { computed } from 'vue';

import type { ZodAffectType } from '@/types';

const props = defineProps<{
  affect: ZodAffectType;
}>();

const manifestUrl = computed(() => props.affect.assist_meta?.manifest_evidence?.manifest_url);
</script>
<template>
  <a
    v-if="manifestUrl"
    :href="manifestUrl"
    target="_blank"
    :title="manifestUrl"
    class="ms-1 text-nowrap flex-shrink-0"
  >Manifest <i class="bi-box-arrow-up-right"></i></a>
</template>
