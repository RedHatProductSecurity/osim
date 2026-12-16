<script lang="ts" setup>
import { computed, ref } from 'vue';

import { computedAsync, useToggle } from '@vueuse/core';

import { useFlawLabels } from '@/composables/useFlawLabels';
import { useFlaw } from '@/composables/useFlaw';

import LabelCollapsible from '@/widgets/LabelCollapsible/LabelCollapsible.vue';
import { FlawLabelTypeEnum, type ZodFlawLabelType } from '@/types/zodFlaw';

import FlawLabelTableEditingRow from './FlawLabelTableEditingRow.vue';

const labelsFromProps = defineModel<ZodFlawLabelType[]>({ required: true });

const {
  deletedLabels,
  isDeletedLabel,
  isNewLabel,
  isUpdatedLabel,
  labelLockFlawUuid,
  labels,
  loadContextLabels,
  newLabels,
  pendingConflict,
  savingLabels,
  updatedLabels,
} = useFlawLabels(labelsFromProps);

const { flaw } = useFlaw();
const labelsLocked = computed(() => savingLabels.value && (!labelLockFlawUuid.value
  || labelLockFlawUuid.value === flaw.value.uuid));
const isCreatingLabel = ref(false);
const isUpdatingLabel = ref<string>();
const contextLabels = computedAsync(loadContextLabels, []);
const availableLabels = computed(() =>
  contextLabels.value.filter(contextLabel =>
    !Object.values(labels.value).some(({ name }) => name === contextLabel),
  ),
);

const isExpandedDefault = labelsFromProps.value.some(label => label.contributor || label.state === 'NEW');
const [isExpanded, toggleExpanded] = useToggle(isExpandedDefault);

function hasPendingConflict(name: string) {
  return Object.keys(pendingConflict.value).includes(name);
}

function isFieldEditable(label: ZodFlawLabelType) {
  return label.type === FlawLabelTypeEnum.CONTEXT_BASED || label.type === FlawLabelTypeEnum.BU;
}

function isDeletable(label: ZodFlawLabelType) {
  return label.type !== FlawLabelTypeEnum.PRODUCT_FAMILY && label.type !== FlawLabelTypeEnum.BU;
}

function handleNewLabel(label: ZodFlawLabelType) {
  // BU labels are created from flaw affects, so a manual create is rejected by the API
  if (label.type === FlawLabelTypeEnum.BU) {
    return;
  }

  newLabels.value.add(label.name);
  labels.value[label.name] = label;
  isCreatingLabel.value = false;
}

function handleUpdateLabel(label: ZodFlawLabelType) {
  if (hasPendingConflict(label.name)) {
    isUpdatingLabel.value = undefined;
    return;
  }
  // a label that hasn't been created yet only needs its local value refreshed;
  // marking it "updated" too would queue a redundant update request with no uuid
  if (!newLabels.value.has(label.name)) {
    updatedLabels.value.add(label.name);
  }
  labels.value[label.name] = label;
  isUpdatingLabel.value = undefined;
}

function handleDeleteLabel(label: ZodFlawLabelType) {
  // if label is new, we can just remove it from the newLabels array
  if (newLabels.value.has(label.name)) {
    newLabels.value.delete(label.name);
    delete labels.value[label.name];
    return;
  }

  deletedLabels.value.add(label.name);
}

function handleUndoDelete(label: ZodFlawLabelType) {
  deletedLabels.value.delete(label.name);
}
</script>
<template>
  <LabelCollapsible :isExpanded @toggle-expanded="toggleExpanded()">
    <template #label>
      <span class="section-label">Labels</span>
    </template>
    <table class="table table-striped table-hover">
      <thead class="table-dark">
        <tr>
          <th>State</th>
          <th>Type</th>
          <th>Label</th>
          <th>Contributor</th>
          <th class="table-actions-header">Actions</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="label in labels"
          :key="label.name"
          :class="{
            'new': isNewLabel(label),
            'updated': isUpdatedLabel(label),
            'deleted': isDeletedLabel(label),
          }"
        >
          <FlawLabelTableEditingRow
            v-if="isFieldEditable(label) && isUpdatingLabel === label.name"
            :contextLabels="contextLabels"
            :initalLabel="label"
            :disabled="labelsLocked || hasPendingConflict(label.name)"
            @save="handleUpdateLabel"
            @cancel="isUpdatingLabel = undefined"
          />
          <template v-else>
            <td
              :class="{
                'fw-bold': label.state === 'REQ',
              }"
            >{{ label.state }}</td>
            <td>{{ label.type }}</td>
            <td
              :class="{
                'fw-bold': label.state === 'REQ',
                'text-decoration-line-through': label.relevant === false,
              }"
              :title="label.relevant === false ? 'Associated affect was removed' : undefined"
            >{{ label.name }}</td>
            <td>{{ label.contributor }}</td>
            <td>
              <div class="actions">
                <template v-if="!isDeletedLabel(label)">
                  <span
                    v-if="!isFieldEditable(label)"
                    title="Only context_based labels and the BU label owner can be edited"
                  >
                    <button
                      type="button"
                      class="btn btn-sm btn-dark"
                      disabled
                    >
                      <i class="bi bi-pencil" />
                    </button>
                  </span>
                  <button
                    v-else
                    type="button"
                    title="Edit label"
                    class="btn btn-sm btn-dark"
                    :disabled="hasPendingConflict(label.name) || labelsLocked"
                    @click="isUpdatingLabel = label.name"
                  >
                    <i class="bi bi-pencil" />
                  </button>
                </template>
                <button
                  v-if="isDeletedLabel(label)"
                  type="button"
                  title="Undo delete"
                  class="btn btn-sm btn-dark"
                  :disabled="labelsLocked"
                  @click="handleUndoDelete(label)"
                >
                  <i class="bi bi-arrow-counterclockwise" />
                </button>
                <button
                  v-if="isDeletable(label) && !isDeletedLabel(label)"
                  type="button"
                  title="Delete label"
                  class="btn btn-sm btn-dark"
                  :disabled="labelsLocked"
                  @click="handleDeleteLabel(label)"
                >
                  <i class="bi bi-trash" />
                </button>
              </div>
            </td>
          </template>
        </tr>
        <tr v-if="isCreatingLabel">
          <FlawLabelTableEditingRow
            :contextLabels="availableLabels"
            :disabled="labelsLocked"
            @save="handleNewLabel"
            @cancel="isCreatingLabel = false"
          />
        </tr>
        <tr v-if="!isCreatingLabel && !labelsLocked" class="table-new-row">
          <td
            colspan="100%"
            class="text-center"
            title="Add new label"
            @click="isCreatingLabel = true"
          >
            <i
              class="bi bi-plus"
            />
          </td>
        </tr>
      </tbody>
    </table>
  </LabelCollapsible>
</template>

<style scoped lang="scss">
.section-label {
  font-size: 1.5rem;
  margin-left: 0.5rem;
  font-weight: 500;
}

.table {
  --bs-table-bg: #eee;

  th {
    &:nth-of-type(1) {
      width: 10ch;
    }

    &:nth-of-type(2) {
      width: 30%;
    }

    &.table-actions-header {
      width: 10ch;
    }
  }

  tr {
    &.new td {
      border-color: #e0f0ff !important;
      background-color: #e0f0ff;
      color: #036;
    }

    &.updated td {
      border-color: #e9f7df !important;
      background-color: #e9f7df;
      color: #204d00;
    }

    &.deleted td {
      border-color: #ffe3d9 !important;
      background-color: #ffe3d9;
      color: #731f00;
    }

    :deep(td) {
      vertical-align: middle;
    }
  }

  .actions,
  :deep(.actions) {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;

    .btn {
      --bs-btn-padding-y: 0.2rem;
    }
  }
}

.table-new-row {
  cursor: pointer;
}
</style>
