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

/**
 * Capture-native task labels matching Cropped Regions (`Unreviewed` · `Open` ·
 * `Ready to verify` · `Resolved`) so screenshots/videos never show asset-only
 * verdicts like `Needs edit`, `Replace`, or `Later`.
 */
export function formatCaptureStatus(status?: string): string {
  switch (status) {
    case 'approved':
    case 'resolved':
      return 'Resolved';
    case 'edit':
    case 'redo':
    case 'open':
      return 'Open';
    case 're-review':
      return 'Ready to verify';
    case 'deferred':
    case 'unreviewed':
    default:
      return 'Unreviewed';
  }
}
