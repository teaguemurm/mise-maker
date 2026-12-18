/**
 * Feedback configuration mirrored from `studio/src/shared/feedback.ts`.
 * Verified to stay in sync by `studio/server/feedback.test.ts`.
 */
export const SITE_FEEDBACK_CONFIG = {
  googleFormUrl:
    'https://docs.google.com/forms/d/e/1FAIpQLSdyEfu8ojGqiY-7Et391Xa8sRSsOhKgO9kxAJIdfEbLzSm9ng/viewform',
  googleFormEntries: {
    category: 'entry.1758250550',
    summary: 'entry.266366811',
    details: 'entry.1607570580',
    context: 'entry.2044351039',
    diagnostics: 'entry.896168164',
    contact: 'entry.976318154',
  },
  githubRepoUrl: 'https://github.com/teaguemurm/mise-maker',
} as const;

export function isSiteGoogleFormConfigured(): boolean {
  const url = SITE_FEEDBACK_CONFIG.googleFormUrl.trim();
  return (
    Boolean(url) &&
    /^https:\/\/docs\.google\.com\/forms\/d\/e\/[^/?#]+\/viewform/i.test(url) &&
    Boolean(SITE_FEEDBACK_CONFIG.googleFormEntries.category.trim())
  );
}

export function buildSiteFeedbackUrl(pagePath?: string): string {
  const cleanPath = (pagePath || '/').trim() || '/';
  const contextLabel = `Website · ${cleanPath}`;

  if (!isSiteGoogleFormConfigured()) {
    return `${SITE_FEEDBACK_CONFIG.githubRepoUrl}/issues/new?template=bug_report.yml&description=${encodeURIComponent(
      `Context: ${contextLabel}\n\n`
    )}`;
  }

  const baseUrl = SITE_FEEDBACK_CONFIG.googleFormUrl.trim().split('?')[0];
  const params = new URLSearchParams({ usp: 'pp_url' });
  if (SITE_FEEDBACK_CONFIG.googleFormEntries.context) {
    params.set(SITE_FEEDBACK_CONFIG.googleFormEntries.context, contextLabel.slice(0, 200));
  }
  return `${baseUrl}?${params.toString()}`;
}

export function buildSiteGitHubIssueUrl(pagePath?: string): string {
  const cleanPath = (pagePath || '/').trim() || '/';
  const params = new URLSearchParams({
    template: 'bug_report.yml',
    description: `Context: Website · ${cleanPath}\n\n`,
  });
  return `${SITE_FEEDBACK_CONFIG.githubRepoUrl}/issues/new?${params.toString()}`;
}
