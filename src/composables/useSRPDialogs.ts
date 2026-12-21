import { ref } from 'vue';

import type { SRPReport, SRPReportMilestone } from '@/types/cra';

export function useSRPDialogs() {
  // Dialog visibility state
  const showReportDialog = ref(false);
  const showPayloadDialog = ref(false);

  // Editing state
  const editingReport = ref<SRPReport | undefined>();
  const viewPayloadReport = ref<SRPReport | undefined>();
  const viewPayloadMilestone = ref<SRPReportMilestone | undefined>();

  // Report dialog actions
  function openAddReportDialog() {
    editingReport.value = undefined;
    showReportDialog.value = true;
  }

  function openEditReportDialog(report: SRPReport) {
    editingReport.value = report;
    showReportDialog.value = true;
  }

  function closeReportDialog() {
    showReportDialog.value = false;
  }

  // Payload dialog actions
  function openViewPayload(report: SRPReport, milestone: SRPReportMilestone) {
    viewPayloadReport.value = report;
    viewPayloadMilestone.value = milestone;
    showPayloadDialog.value = true;
  }

  function closePayloadDialog() {
    showPayloadDialog.value = false;
    viewPayloadMilestone.value = undefined;
  }

  return {
    // Close functions
    closePayloadDialog,
    closeReportDialog,
    // State
    editingReport,
    // Open functions
    openAddReportDialog,
    openEditReportDialog,
    openViewPayload,
    // Dialog visibility
    showPayloadDialog,
    showReportDialog,
    viewPayloadMilestone,
    viewPayloadReport,
  };
}
