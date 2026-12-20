export type FeedbackCategory =
  | 'Bug report'
  | 'Feature request'
  | 'UX / workflow friction'
  | 'General feedback';

export const FEEDBACK_CATEGORIES: readonly FeedbackCategory[] = [
  'Bug report',
  'Feature request',
  'UX / workflow friction',
  'General feedback',
] as const;

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  'Bug report': 'Bug report',
  'Feature request': 'Feature',
  'UX / workflow friction': 'UX friction',
  'General feedback': 'General',
};

export interface StudioDiagnosticsSnapshot {
  version: string;
  nodeVersion: string;
  platform: string;
  release: string;
  arch: string;
  project: {
    active: boolean;
    isDemo?: boolean;
    demoId?: string | null;
    stack?: string | null;
    tabsCount?: number;
    customTabsCount?: number;
  };
  mcp: {
    connected: boolean;
    activeSessions: number;
    totalRequests: number;
    lastTransport?: 'http' | 'stdio' | null;
  };
  gameProcess: {
    state: string;
    recentErrorCount: number;
  };
}

export interface FeedbackCrashContext {
  tabLabel: string;
  message: string;
  stack?: string;
}

export interface FeedbackFormEntries {
  category: string;
  summary: string;
  details: string;
  context: string;
  diagnostics: string;
  contact: string;
}

/**
 * Single source of truth for Mise Maker feedback endpoints.
 * Note: keep `site/.vitepress/feedback.ts` mirrored (checked by feedback.test.ts).
 */
export const FEEDBACK_CONFIG = {
  googleFormUrl:
    'https://docs.google.com/forms/d/e/1FAIpQLSdyEfu8ojGqiY-7Et391Xa8sRSsOhKgO9kxAJIdfEbLzSm9ng/viewform',
  googleFormEntries: {
    category: 'entry.1758250550',
    summary: 'entry.266366811',
    details: 'entry.1607570580',
    context: 'entry.2044351039',
    diagnostics: 'entry.896168164',
    contact: 'entry.976318154',
  } satisfies FeedbackFormEntries,
  githubRepoUrl: 'https://github.com/teaguemurm/mise-maker',
} as const;

const MAX_GOOGLE_FORM_URL_LENGTH = 3500;
export const MAX_GITHUB_URL_LENGTH = 6000;

export function isGoogleFormConfigured(
  config: { googleFormUrl: string; googleFormEntries: FeedbackFormEntries } = FEEDBACK_CONFIG
): boolean {
  const url = config.googleFormUrl.trim();
  if (!url || !/^https:\/\/docs\.google\.com\/forms\/d\/e\/[^/?#]+\/viewform/i.test(url)) {
    return false;
  }
  return Boolean(config.googleFormEntries.category.trim());
}

/**
 * Strips absolute local filesystem user paths (macOS, Linux, Windows) and file:// prefixes
 * from stack traces or error messages so reports never leak local usernames or repo roots.
 */
export function redactStackTrace(raw: string, maxLines = 10): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/\r\n/g, '\n')
    // Strip file:// URL prefixes while preserving filename/line/column
    .replace(/file:\/\/\/(?:Users|home)\/[^/\s:)"']+\/(?:[^\s:)"']*\/)?/gi, '<local>/')
    .replace(/file:\/\/\/[A-Za-z]:\/Users\/[^/\s:)"']+\/(?:[^\s:)"']*\/)?/gi, '<local>/')
    // macOS / Linux home directories
    .replace(/\/(?:Users|home)\/[^/\s:)"']+\/(?:[^\s:)"']*\/)?/g, '<local>/')
    .replace(/\/(?:Users|home)\/[^/\s:)"']+/g, '<local>')
    // Windows home directories (backslash and forward-slash forms)
    .replace(/[A-Za-z]:\\Users\\[^\\\s:)"']+(?:\\[^\s:)"']*)*\\([^\\\s:)"']+)/gi, '<local>/$1')
    .replace(/[A-Za-z]:\\Users\\[^\\\s:)"']+/gi, '<local>')
    .replace(/[A-Za-z]:\/Users\/[^/\s:)"']+(?:\/[^\s:)"']*)*\/([^/\s:)"']+)/gi, '<local>/$1')
    .replace(/[A-Za-z]:\/Users\/[^/\s:)"']+/gi, '<local>')
    // Common Linux temp/workspace paths containing user-like folders
    .replace(/\/private\/var\/folders\/[^\s:)"']+/g, '<tmp>');

  return cleaned
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1].length > 0))
    .slice(0, maxLines)
    .join('\n')
    .trim();
}

export function detectBrowserSummary(userAgent?: string): string {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  if (!ua) return 'Unknown browser';

  let browser = 'Unknown browser';
  const edge = ua.match(/Edg\/(\d+)/);
  const chrome = ua.match(/Chrome\/(\d+)/);
  const firefox = ua.match(/Firefox\/(\d+)/);
  const safari = ua.match(/Version\/(\d+(?:\.\d+)?).*Safari\//);

  if (edge) browser = `Edge ${edge[1]}`;
  else if (chrome) browser = `Chrome ${chrome[1]}`;
  else if (firefox) browser = `Firefox ${firefox[1]}`;
  else if (safari) browser = `Safari ${safari[1]}`;

  let osLabel = '';
  if (/Mac OS X|Macintosh/i.test(ua)) osLabel = 'macOS';
  else if (/Windows/i.test(ua)) osLabel = 'Windows';
  else if (/Linux/i.test(ua)) osLabel = 'Linux';

  return osLabel ? `${browser} (${osLabel})` : browser;
}

export function formatDiagnosticsText(
  snapshot: StudioDiagnosticsSnapshot | null,
  opts?: {
    browserSummary?: string;
    contextLabel?: string;
    crash?: FeedbackCrashContext | null;
  }
): string {
  const lines: string[] = [];
  if (snapshot) {
    lines.push(`Mise Maker: v${snapshot.version}`);
    lines.push(`OS / Node:  ${snapshot.platform} ${snapshot.release} (${snapshot.arch}) · Node ${snapshot.nodeVersion}`);
  } else {
    lines.push('Mise Maker: (diagnostics unavailable)');
  }
  lines.push(`Browser:    ${opts?.browserSummary || detectBrowserSummary()}`);
  if (opts?.contextLabel) {
    lines.push(`Context:    ${opts.contextLabel}`);
  }
  if (snapshot) {
    if (snapshot.project.active) {
      const kind = snapshot.project.isDemo
        ? `Bundled demo${snapshot.project.demoId ? ` (${snapshot.project.demoId})` : ''}`
        : 'Local project';
      const meta: string[] = [];
      if (snapshot.project.stack) meta.push(snapshot.project.stack);
      if (typeof snapshot.project.tabsCount === 'number') {
        meta.push(`${snapshot.project.tabsCount} tabs`);
      }
      if (typeof snapshot.project.customTabsCount === 'number') {
        meta.push(`${snapshot.project.customTabsCount} custom`);
      }
      lines.push(`Project:    ${kind}${meta.length > 0 ? ` · ${meta.join(', ')}` : ''}`);
    } else {
      lines.push('Project:    Welcome Launcher (no active project)');
    }
    const mcpLabel = snapshot.mcp.connected
      ? `connected (${snapshot.mcp.activeSessions} session${snapshot.mcp.activeSessions === 1 ? '' : 's'}${snapshot.mcp.lastTransport ? `, ${snapshot.mcp.lastTransport}` : ''})`
      : 'not connected';
    lines.push(`MCP:        ${mcpLabel}`);
    lines.push(
      `Game proc:  ${snapshot.gameProcess.state} (${snapshot.gameProcess.recentErrorCount} recent error${snapshot.gameProcess.recentErrorCount === 1 ? '' : 's'})`
    );
  }
  if (opts?.crash) {
    lines.push('');
    lines.push('Crash trace (redacted):');
    lines.push(`${opts.crash.tabLabel}: ${redactStackTrace(opts.crash.message, 3)}`);
    if (opts.crash.stack) {
      const redactedStack = redactStackTrace(opts.crash.stack, 8);
      if (redactedStack) lines.push(redactedStack);
    }
  }
  return lines.join('\n');
}

export interface FeedbackSubmissionPayload {
  category: FeedbackCategory;
  summary: string;
  details?: string;
  contextLabel: string;
  diagnostics?: string;
  contact?: string;
  environmentLine?: string;
}

export function buildGoogleFormUrl(
  payload: FeedbackSubmissionPayload,
  config: { googleFormUrl: string; googleFormEntries: FeedbackFormEntries } = FEEDBACK_CONFIG
): { url: string; truncated: boolean; configured: boolean } {
  if (!isGoogleFormConfigured(config)) {
    return { url: '', truncated: false, configured: false };
  }

  const baseUrl = config.googleFormUrl.trim().split('?')[0];
  const entries = config.googleFormEntries;

  const buildWithDiag = (diagText: string, detailsText: string): string => {
    const params = new URLSearchParams({ usp: 'pp_url' });
    if (entries.category) params.set(entries.category, payload.category);
    if (entries.summary && payload.summary.trim()) params.set(entries.summary, payload.summary.trim().slice(0, 300));
    if (entries.details && detailsText.trim()) params.set(entries.details, detailsText.trim());
    if (entries.context && payload.contextLabel.trim()) {
      params.set(entries.context, payload.contextLabel.trim().slice(0, 200));
    }
    if (entries.diagnostics && diagText.trim()) params.set(entries.diagnostics, diagText.trim());
    if (entries.contact && payload.contact?.trim()) {
      params.set(entries.contact, payload.contact.trim().slice(0, 200));
    }
    return `${baseUrl}?${params.toString()}`;
  };

  let details = payload.details?.trim() || '';
  let diag = payload.diagnostics?.trim() || '';
  let url = buildWithDiag(diag, details);
  let truncated = false;

  if (url.length > MAX_GOOGLE_FORM_URL_LENGTH && diag.length > 0) {
    truncated = true;
    const notice = '\n… [truncated — click "Copy diagnostics" in Studio to paste full output]';
    let low = 0;
    let high = diag.length;
    let best = buildWithDiag(notice.trim(), details);
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = buildWithDiag(diag.slice(0, mid).trimEnd() + notice, details);
      if (candidate.length <= MAX_GOOGLE_FORM_URL_LENGTH) {
        best = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    url = best;
  }

  if (url.length > MAX_GOOGLE_FORM_URL_LENGTH && details.length > 400) {
    truncated = true;
    const suffix = '\n… [truncated]';
    details = details.slice(0, 400).trimEnd() + suffix;
    url = buildWithDiag(diag ? '… [truncated — paste from Copy diagnostics]' : '', details);
  }

  return { url, truncated, configured: true };
}

export function buildGitHubIssueUrl(
  payload: FeedbackSubmissionPayload,
  repoUrl: string = FEEDBACK_CONFIG.githubRepoUrl
): { url: string; truncated: boolean } {
  const isFeature = payload.category === 'Feature request';
  const base = `${repoUrl.replace(/\/+$/, '')}/issues/new`;
  const params = new URLSearchParams();
  params.set('template', isFeature ? 'feature_request.yml' : 'bug_report.yml');

  if (payload.summary.trim()) {
    const prefix = isFeature ? '[Feature]: ' : payload.category === 'Bug report' ? '[Bug]: ' : `[${payload.category}]: `;
    params.set('title', `${prefix}${payload.summary.trim().slice(0, 140)}`);
  }

  const bodyDetails = [payload.contextLabel ? `Context: ${payload.contextLabel}` : '', payload.details?.trim() || '']
    .filter(Boolean)
    .join('\n\n');

  if (isFeature) {
    if (bodyDetails) params.set('problem', bodyDetails.slice(0, 1800));
  } else {
    if (bodyDetails) params.set('description', bodyDetails.slice(0, 1800));
    if (payload.environmentLine?.trim()) {
      params.set('environment', payload.environmentLine.trim().slice(0, 240));
    }
    if (payload.diagnostics?.trim()) {
      params.set('logs', payload.diagnostics.trim());
    }
  }

  let url = `${base}?${params.toString()}`;
  let truncated = false;
  if (url.length > MAX_GITHUB_URL_LENGTH) {
    truncated = true;
    const notice = '\n… [truncated — paste from Copy diagnostics]';
    if (!isFeature && params.has('logs')) {
      const logs = payload.diagnostics?.trim() || '';
      const strippedNotice = '… [truncated — paste from Copy diagnostics]';
      params.set('logs', strippedNotice);
      let best = `${base}?${params.toString()}`;
      let lo = 0;
      let hi = logs.length;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        params.set('logs', logs.slice(0, mid).trimEnd() + notice);
        const candidate = `${base}?${params.toString()}`;
        if (candidate.length <= MAX_GITHUB_URL_LENGTH) {
          best = candidate;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      url = best;
    }
    // If still oversized (including Feature requests), binary-trim problem/description as well.
    const bodyKey = isFeature ? 'problem' : 'description';
    if (url.length > MAX_GITHUB_URL_LENGTH && params.has(bodyKey)) {
      const fullBody = params.get(bodyKey) || '';
      const shortNotice = '\n… [truncated]';
      params.set(bodyKey, shortNotice.trim());
      let best = `${base}?${params.toString()}`;
      let lo = 0;
      let hi = fullBody.length;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        params.set(bodyKey, fullBody.slice(0, mid).trimEnd() + shortNotice);
        const candidate = `${base}?${params.toString()}`;
        if (candidate.length <= MAX_GITHUB_URL_LENGTH) {
          best = candidate;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      url = best;
    }
  }

  return { url, truncated };
}
