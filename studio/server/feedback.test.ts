import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SITE_FEEDBACK_CONFIG } from '../../site/.vitepress/feedback.ts';
import {
  buildGitHubIssueUrl,
  buildGoogleFormUrl,
  detectBrowserSummary,
  FEEDBACK_CONFIG,
  formatDiagnosticsText,
  isGoogleFormConfigured,
  redactStackTrace,
  type StudioDiagnosticsSnapshot,
} from '../src/shared/feedback.ts';
import { TOOL_ROOT } from './config.ts';

const MOCK_FORM_CONFIG = {
  googleFormUrl: 'https://docs.google.com/forms/d/e/1FAIpQLScExampleFormId/viewform',
  googleFormEntries: {
    category: 'entry.100001',
    summary: 'entry.100002',
    details: 'entry.100003',
    context: 'entry.100004',
    diagnostics: 'entry.100005',
    contact: 'entry.100006',
  },
};

const SAMPLE_SNAPSHOT: StudioDiagnosticsSnapshot = {
  version: '0.1.0',
  nodeVersion: 'v22.14.0',
  platform: 'darwin',
  release: '25.1.0',
  arch: 'arm64',
  project: {
    active: true,
    isDemo: true,
    demoId: 'sunstone-keep',
    stack: 'three',
    tabsCount: 8,
    customTabsCount: 1,
  },
  mcp: {
    connected: true,
    activeSessions: 1,
    totalRequests: 12,
    lastTransport: 'http',
  },
  gameProcess: {
    state: 'running',
    recentErrorCount: 0,
  },
};

test('feedback: studio and website configs stay synchronized and point to live form', () => {
  assert.equal(isGoogleFormConfigured(FEEDBACK_CONFIG), true);
  assert.equal(SITE_FEEDBACK_CONFIG.googleFormUrl, FEEDBACK_CONFIG.googleFormUrl);
  assert.deepEqual(SITE_FEEDBACK_CONFIG.googleFormEntries, FEEDBACK_CONFIG.googleFormEntries);
  assert.equal(SITE_FEEDBACK_CONFIG.githubRepoUrl, FEEDBACK_CONFIG.githubRepoUrl);
  assert.ok(FEEDBACK_CONFIG.googleFormEntries.category.startsWith('entry.'));
  assert.ok(FEEDBACK_CONFIG.googleFormEntries.summary.startsWith('entry.'));
  assert.ok(FEEDBACK_CONFIG.googleFormEntries.details.startsWith('entry.'));
  assert.ok(FEEDBACK_CONFIG.googleFormEntries.context.startsWith('entry.'));
  assert.ok(FEEDBACK_CONFIG.googleFormEntries.diagnostics.startsWith('entry.'));
  assert.ok(FEEDBACK_CONFIG.googleFormEntries.contact.startsWith('entry.'));
});

test('feedback: redactStackTrace strips macOS, Linux, Windows, and file:// home paths', () => {
  const raw = [
    'Error at file:///Users/alice/Documents/secret-game/studio/src/App.tsx:42:9',
    '  at render (/home/bob/work/mise-maker/studio/src/Scene.tsx:100:5)',
    '  at load (C:\\Users\\carol\\Projects\\mygame\\main.ts:12:3)',
    '  in /Users/alice',
  ].join('\n');

  const redacted = redactStackTrace(raw);
  assert.doesNotMatch(redacted, /alice|bob|carol|secret-game|mygame/i);
  assert.match(redacted, /App\.tsx:42:9/);
  assert.match(redacted, /Scene\.tsx:100:5/);
  assert.match(redacted, /main\.ts:12:3/);
});

test('feedback: buildGoogleFormUrl handles unconfigured state cleanly', () => {
  const emptyCfg = {
    googleFormUrl: '',
    googleFormEntries: {
      category: '',
      summary: '',
      details: '',
      context: '',
      diagnostics: '',
      contact: '',
    },
  };
  assert.equal(isGoogleFormConfigured(emptyCfg), false);
  const res = buildGoogleFormUrl(
    {
      category: 'Bug report',
      summary: 'Test',
      contextLabel: 'Studio · Assets',
    },
    emptyCfg
  );
  assert.equal(res.configured, false);
  assert.equal(res.url, '');
});

test('feedback: buildGoogleFormUrl encodes all entries and clamps oversized diagnostics', () => {
  const res = buildGoogleFormUrl(
    {
      category: 'Bug report',
      summary: 'Gizmo jumps on drag',
      details: 'Switch from Scale to Move and drag X axis.',
      contextLabel: 'Studio · World & Scene',
      diagnostics: formatDiagnosticsText(SAMPLE_SNAPSHOT, {
        browserSummary: 'Chrome 134 (macOS)',
        contextLabel: 'Studio · World & Scene',
      }),
      contact: '@indiedev',
    },
    MOCK_FORM_CONFIG
  );
  assert.equal(res.configured, true);
  assert.equal(res.truncated, false);
  const parsed = new URL(res.url);
  assert.equal(parsed.searchParams.get('usp'), 'pp_url');
  assert.equal(parsed.searchParams.get('entry.100001'), 'Bug report');
  assert.equal(parsed.searchParams.get('entry.100002'), 'Gizmo jumps on drag');
  assert.equal(parsed.searchParams.get('entry.100004'), 'Studio · World & Scene');
  assert.equal(parsed.searchParams.get('entry.100006'), '@indiedev');
  assert.match(parsed.searchParams.get('entry.100005') || '', /sunstone-keep/);

  const huge = buildGoogleFormUrl(
    {
      category: 'Bug report',
      summary: 'Huge trace',
      contextLabel: 'Studio · Tab Crash',
      diagnostics: 'stack line\n'.repeat(1200),
    },
    MOCK_FORM_CONFIG
  );
  assert.equal(huge.truncated, true);
  assert.ok(huge.url.length <= 3500, `expected <= 3500 chars, got ${huge.url.length}`);
  assert.match(new URL(huge.url).searchParams.get('entry.100005') || '', /truncated/i);
});

test('feedback: buildGitHubIssueUrl targets bug_report.yml or feature_request.yml accurately', () => {
  const bug = buildGitHubIssueUrl({
    category: 'Bug report',
    summary: 'Crash on capture',
    details: 'Press backslash twice.',
    contextLabel: 'Studio · Captures',
    environmentLine: 'darwin 25.1.0, Node v22.14.0',
    diagnostics: 'trace line 1',
  });
  const bugUrl = new URL(bug.url);
  assert.equal(bugUrl.searchParams.get('template'), 'bug_report.yml');
  assert.equal(bugUrl.searchParams.get('title'), '[Bug]: Crash on capture');
  assert.equal(bugUrl.searchParams.get('environment'), 'darwin 25.1.0, Node v22.14.0');
  assert.match(bugUrl.searchParams.get('logs') || '', /trace line 1/);

  const feat = buildGitHubIssueUrl({
    category: 'Feature request',
    summary: 'Timeline markers',
    details: 'Would love bookmark pins.',
    contextLabel: 'Studio · Performance',
  });
  const featUrl = new URL(feat.url);
  assert.equal(featUrl.searchParams.get('template'), 'feature_request.yml');
  assert.equal(featUrl.searchParams.get('title'), '[Feature]: Timeline markers');
  assert.match(featUrl.searchParams.get('problem') || '', /bookmark pins/);
});

test('feedback: formatDiagnosticsText omits private project names and redacts crash traces', () => {
  const text = formatDiagnosticsText(
    {
      ...SAMPLE_SNAPSHOT,
      project: { active: true, isDemo: false, demoId: null, stack: 'unity', tabsCount: 9, customTabsCount: 2 },
    },
    {
      browserSummary: detectBrowserSummary('Mozilla/5.0 (Macintosh) Chrome/134.0.0.0 Safari/537.36'),
      contextLabel: 'Studio · Tab Crash (World & Scene)',
      crash: {
        tabLabel: 'World & Scene',
        message: 'Failed reading /Users/privateuser/my-secret-rpg/scene.json',
        stack: 'at parse (/Users/privateuser/my-secret-rpg/parser.ts:12:4)',
      },
    }
  );
  assert.match(text, /Chrome 134 \(macOS\)/);
  assert.match(text, /Local project · unity, 9 tabs, 2 custom/);
  assert.doesNotMatch(text, /privateuser|my-secret-rpg/i);
  assert.match(text, /parser\.ts:12:4/);
});

test('feedback: /api/diagnostics route in index.ts never leaks gameDir or config.title', () => {
  const src = fs.readFileSync(path.join(TOOL_ROOT, 'studio', 'server', 'index.ts'), 'utf-8');
  const start = src.indexOf("pathname === '/api/diagnostics'");
  assert.ok(start > 0, 'Expected /api/diagnostics route in studio/server/index.ts');
  const block = src.slice(start, start + 1400);
  assert.match(block, /isDemo/);
  assert.match(block, /demoId:\s*isDemo\s*\?\s*ctx\.config\.project\s*:\s*null/);
  assert.doesNotMatch(block, /ctx\.config\.title/);
  assert.doesNotMatch(block, /gameDir:\s*ctx\.gameDir/);
});
