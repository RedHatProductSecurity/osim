<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { StateEnum } from '@/generated-client';
import type { ZodFlawType } from '@/types';
import { FlawLabelTypeEnum } from '@/types/zodFlaw';

import FlawLabelsContributor from './FlawLabelsContributor.vue';

const props = defineProps<{
  contextLabels?: string[];
  disabled?: boolean;
  initalLabel?: NonNullable<ZodFlawType['labels']>[number];
}>();

const emit = defineEmits<{
  cancel: [];
  save: [label: Omit<NonNullable<ZodFlawType['labels']>[number], 'uuid'>];
}>();

const labelState = ref<StateEnum>(props.initalLabel?.state ?? StateEnum.New);
const labelName = ref(props.initalLabel?.name ?? '');
const labelContributor = ref(props.initalLabel?.contributor ?? '');
const labelType = ref<FlawLabelTypeEnum>(props.initalLabel?.type ?? FlawLabelTypeEnum.CONTEXT_BASED);
const hasStateChanged = computed(() => labelState.value !== (props.initalLabel?.state ?? StateEnum.New));
const hasNameChanged = computed(() => labelName.value !== (props.initalLabel?.name ?? ''));
const hasContributorChanged = computed(() => labelContributor.value !== (props.initalLabel?.contributor ?? ''));
const hasTypeChanged = computed(() => labelType.value !== (props.initalLabel?.type ?? FlawLabelTypeEnum.CONTEXT_BASED));

const { contextLabels, initalLabel } = props;
const needsNewChoice = ref(false);
watch(() => props.initalLabel, (server, previous) => {
  if (!server || !previous || server === previous) return;
  if (server.uuid !== previous.uuid || server.type !== previous.type
    || server.name !== previous.name
    || (labelState.value !== (previous.state ?? StateEnum.New)
    && server.state !== previous.state && server.state !== labelState.value)
    || (labelContributor.value !== (previous.contributor ?? '')
    && server.contributor !== previous.contributor && (server.contributor ?? '') !== labelContributor.value)) {
    needsNewChoice.value = true;
    return;
  }
  if (labelState.value === (previous.state ?? StateEnum.New)) labelState.value = server.state ?? StateEnum.New;
  if (labelContributor.value === (previous.contributor ?? '')) {
    labelContributor.value = server.contributor ?? '';
  }
});

const isNewLabel = computed(() => !initalLabel);
const isAliasType = computed(() => labelType.value === FlawLabelTypeEnum.ALIAS);
const isBuType = computed(() => labelType.value === FlawLabelTypeEnum.BU);
const isWorkflowType = computed(() => labelType.value === FlawLabelTypeEnum.WORKFLOW);
const isProductFamilyType = computed(() => labelType.value === FlawLabelTypeEnum.PRODUCT_FAMILY);
const isNonEditableType = computed(() =>
  isWorkflowType.value || isProductFamilyType.value || isAliasType.value,
);
// BU state is derived from affects. The owner (contributor) stays editable.
const isStateEditable = computed(() => !isNonEditableType.value && !isBuType.value);

const emitSave = () => {
  if (needsNewChoice.value) return;
  // if nothing changed, do not emit save
  if (
    !hasStateChanged.value
    && !hasNameChanged.value
    && !hasContributorChanged.value
    && !hasTypeChanged.value
  ) {
    return emit('cancel');
  }

  // if label name is empty, do nothing
  if (!labelName.value) {
    return;
  }

  emit('save', {
    ...initalLabel,
    state: isNonEditableType.value ? undefined : labelState.value,
    name: labelName.value,
    contributor: isNonEditableType.value ? undefined : labelContributor.value,
    relevant: isNonEditableType.value ? undefined : (initalLabel?.relevant ?? true),
    type: labelType.value,
  });
};
</script>

<template>
  <td>
    <select
      v-if="isStateEditable"
      v-model="labelState"
      class="form-select"
      :disabled="disabled"
    >
      <option
        v-for="state in StateEnum"
        :key="state"
        :value="state"
      >{{ state }}</option>
    </select>
    <template v-else-if="isBuType">
      {{ initalLabel?.state }}
    </template>
  </td>
  <td>
    <!-- Type is only editable for new labels -->
    <select
      v-if="isNewLabel"
      v-model="labelType"
      class="form-select"
      :disabled="disabled"
      title="Label type"
    >
      <option :value="FlawLabelTypeEnum.ALIAS">alias</option>
      <option :value="FlawLabelTypeEnum.CONTEXT_BASED">context_based</option>
      <option :value="FlawLabelTypeEnum.WORKFLOW">workflow</option>
    </select>
    <template v-else>
      {{ initalLabel?.type }}
    </template>
  </td>
  <td
    :class="{
      'fw-bold': labelState === 'REQ',
      'text-decoration-line-through': initalLabel?.relevant === false,
    }"
  >
    <!-- Existing labels: name is immutable in OSIDB -->
    <template v-if="!isNewLabel">
      {{ initalLabel?.name }}
    </template>
    <!-- New alias and workflow labels use free text input -->
    <template v-else-if="isAliasType || isWorkflowType">
      <input
        v-model="labelName"
        :disabled="disabled"
        type="text"
        class="form-control"
        :placeholder="isWorkflowType ? 'Enter workflow label name' : 'Enter alias name'"
        required
      >
    </template>
    <!-- New context-based labels use dropdown -->
    <template v-else>
      <select
        v-model="labelName"
        class="form-select"
        :disabled="disabled"
        required
      >
        <option
          v-for="label in contextLabels"
          :key="label"
          :value="label"
        >{{ label }}</option>
      </select>
    </template>
  </td>
  <td>
    <FlawLabelsContributor v-if="!isNonEditableType" v-model="labelContributor" :disabled="disabled" />
  </td>
  <td>
    <div class="actions">
      <button
        type="button"
        class="btn btn-sm btn-dark"
        :title="needsNewChoice ? 'Cancel and reopen to review the changed server label' : 'Save'"
        :disabled="disabled || needsNewChoice"
        @click="emitSave"
      >
        <i class="bi bi-check2" />
      </button>
      <button
        type="button"
        class="btn btn-sm btn-dark"
        title="Cancel"
        :disabled="disabled"
        @click="emit('cancel')"
      >
        <i class="bi bi-x" />
      </button>
    </div>
  </td>
</template>

<style scoped lang="scss">
input,
select {
  padding: 0.15rem 0.5rem;
}
</style>
