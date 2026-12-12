/**
 * Shared human-readable labels for review ledger statuses so badges and action
 * buttons use one consistent vocabulary across VerdictPanel, ReviewInboxDrawer,
 * AgentFixBanner, and workspace tabs.
 */
export function formatReviewStatus(status?: string): string {
  switch (status) {
    case 'approved':
      return 'Approved';
    case 'edit':
      return 'Needs edit';
    case 'redo':
      return 'Replace';
    case 're-review':
      return 'Ready to verify';
    case 'deferred':
      return 'Later';
    case 'open':
      return 'Open';
    default:
      return 'Unreviewed';
  }
}
