import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  cloneExampleToTemp,
  E2E_API_URL,
  switchSidecarProject,
} from './fixtures.ts';

function buildMockTriage(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    mode: 'manual',
    provider: 'gemini',
    model: 'gemini-decision-2',
    apiKeyConfigured: true,
    apiKeySource: 'local',
    running: false,
    stale: false,
    currentFingerprint: 'mock-fp-1',
    baseline: {
      hasBaseline: true,
      capturedAt: new Date().toISOString(),
      reason: 'manual_checkin',
      headSha: 'abc1234',
      totalChangedFiles: 3,
      gitAvailable: true,
      groups: [
        {
          id: 'G0',
          key: 'levels',
          label: 'World & Scene',
          tabId: 'levels',
          added: 0,
          modified: 2,
          deleted: 0,
          files: [
            { path: 'data/levels/room1.json', status: 'modified', sizeBytes: 420 },
            { path: 'data/levels/room2.json', status: 'modified', sizeBytes: 380 },
          ],
        },
        {
          id: 'G1',
          key: '__other__',
          label: 'Project files',
          added: 0,
          modified: 1,
          deleted: 0,
          files: [{ path: 'README.md', status: 'modified', sizeBytes: 120 }],
        },
      ],
    },
    result: {
      fingerprint: 'mock-fp-1',
      evaluatedAt: new Date().toISOString(),
      model: 'gemini-decision-2',
      rubricVersion: 'v2',
      baselineCapturedAt: new Date().toISOString(),
      baselineReason: 'manual_checkin',
      scope: {
        score: 2.15,
        level: 2,
        label: 'Multi-system batch',
        confidence: 0.91,
        probabilities: { '0': 0.02, '1': 0.14, '2': 0.68, '3': 0.16 },
      },
      signals: {
        playerVisible: { prob: 0.94, triggered: true },
        needsPlaytestCapture: { prob: 0.89, triggered: true },
        needsStudioSync: { prob: 0.78, triggered: true },
      },
      primaryFocus: {
        key: 'levels',
        label: 'World & Scene',
        tabId: 'levels',
        confidence: 0.88,
        probabilities: { levels: 0.88, tuning: 0.08, plumbing: 0.04 },
      },
      groupVerdicts: [
        {
          groupId: 'G0',
          key: 'levels',
          label: 'World & Scene',
          tabId: 'levels',
          display: 'spotlight',
          confidence: 0.92,
          probabilities: { spotlight: 0.92, standard: 0.07, fold_plumbing: 0.01 },
          fileCount: 2,
        },
        {
          groupId: 'G1',
          key: '__other__',
          label: 'Project files',
          display: 'fold_plumbing',
          confidence: 0.86,
          probabilities: { spotlight: 0.02, standard: 0.12, fold_plumbing: 0.86 },
          fileCount: 1,
        },
      ],
      commitVerdicts: [],
      noteMatches: [
        {
          sourceKind: 'group',
          sourceId: 'levels',
          sourceLabel: 'World & Scene',
          itemUid: 'general_notes:n_spawn',
          section: 'general_notes',
          key: 'n_spawn',
          title: 'Spawn platform feels cramped',
          tabId: 'review',
          matchProb: 0.91,
          confidence: 0.91,
        },
        {
          sourceKind: 'group',
          sourceId: 'levels',
          sourceLabel: 'World & Scene',
          itemUid: 'general_notes:n_lighting',
          section: 'general_notes',
          key: 'n_lighting',
          title: 'Room 2 exit light too dim',
          tabId: 'review',
          matchProb: 0.84,
          confidence: 0.84,
        },
      ],
      checklist: [
        {
          id: 'reconcile',
          kind: 'reconcile',
          label: 'Move likely-fixed items to Your Review',
          detail: '2 open items match this batch',
          count: 2,
          prob: 0.91,
        },
        {
          id: 'focus-levels',
          kind: 'workspace',
          label: 'Inspect World & Scene',
          detail: '2 changed',
          tabId: 'levels',
          paths: ['data/levels/room1.json', 'data/levels/room2.json'],
        },
        {
          id: 'playtest',
          kind: 'playtest',
          label: 'Playtest & snap verification frame',
          prob: 0.89,
          tabId: 'captures',
        },
        {
          id: 'sync',
          kind: 'sync',
          label: 'Sync Studio tabs & data fields',
          prob: 0.78,
        },
      ],
      rawAnswers: {},
      usage: { inputTokens: 1650, outputTokens: 0, totalTokens: 1650, estimatedUsd: 0.00017 },
      latencyMs: 310,
      fromCache: true,
    },
    error: null,
    ...overrides,
  };
}

test.describe('Decision Model Change Report (Machine-Local Prototype)', () => {
  test('stays hidden when off, saves settings locally without touching studio.config.json, and opens Change Report view', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    const studioCfgPath = path.join(temp.gameDir, 'studio.config.json');
    const studioCfgBefore = fs.readFileSync(studioCfgPath, 'utf-8');

    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // Ensure default off state
      await fetch(`${E2E_API_URL}/api/decision-triage/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'off', apiKey: null }),
      });

      await page.goto('/');
      await page.evaluate(() => {
        window.localStorage.setItem(
          'mise-maker:onboarding:v1',
          JSON.stringify({
            welcomeSetupCompleted: true,
            drawerOpen: false,
            workspacePromptDismissed: true,
            completed: {},
          })
        );
      });
      await page.reload();

      // 1. Default off: Home has zero Change Report toggle or scope strip, and Changes leads above Recent Activity
      await expect(page.getByTestId('project-home-tab')).toBeVisible();
      await expect(page.getByTestId('home-view-changes-btn')).toHaveCount(0);
      await expect(page.getByTestId('home-decision-strip')).toHaveCount(0);
      const changesBox = await page.getByTestId('home-changes-section').boundingBox();
      const activityBox = await page.getByTestId('home-activity-feed').boundingBox();
      expect(changesBox).not.toBeNull();
      expect(activityBox).not.toBeNull();
      expect(changesBox!.y).toBeLessThan(activityBox!.y);

      // Compact workspace chip navigates cleanly
      await expect(page.getByTestId('home-workspace-list')).toBeVisible();
      await page.getByTestId('home-workspace-link-tuning').click();
      await expect(page.getByTestId('rail-tab-tuning')).toHaveAttribute('data-active', 'true');

      // 2. Settings -> Decision Model card -> verify mode hints & switch to Manual
      await page.getByTestId('rail-tab-pipeline').click();
      await expect(page.getByTestId('decision-settings-card')).toBeVisible();
      await expect(page.getByTestId('decision-mode-hint')).toContainText('Off — Change Report is hidden');
      await page.getByTestId('decision-mode-manual').click();
      await expect(page.getByTestId('decision-mode-manual')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('decision-mode-hint')).toContainText('Auto-check is off');

      // Confirm studio.config.json in game repo was NEVER modified
      expect(fs.readFileSync(studioCfgPath, 'utf-8')).toBe(studioCfgBefore);

      // 3. Return to Home -> Change Report toggle, Auto: Off toggle, & unified hero card are now visible
      await page.getByTestId('rail-tab-home').click();
      await expect(page.getByTestId('home-view-changes-btn')).toBeVisible();
      await expect(page.getByTestId('home-decision-strip')).toBeVisible();
      await expect(page.getByTestId('home-decision-auto-toggle')).toContainText('Auto: Off');
      await expect(page.getByTestId('home-decision-auto-toggle')).toHaveAttribute('aria-pressed', 'false');
      await page.getByTestId('home-decision-auto-toggle').click();
      await expect(page.getByTestId('home-decision-auto-toggle')).toContainText('Auto: On');
      await expect(page.getByTestId('home-decision-auto-toggle')).toHaveAttribute('aria-pressed', 'true');
      await page.getByTestId('home-decision-auto-toggle').click();
      await expect(page.getByTestId('home-decision-auto-toggle')).toContainText('Auto: Off');

      await page.getByTestId('home-view-changes-btn').click();
      await expect(page.getByTestId('change-report-view')).toBeVisible();
      await expect(page.getByTestId('change-report-auto-toggle')).toContainText('Auto: Off');
      await expect(page.getByTestId('change-report-run-btn')).toBeVisible();
      await expect(page.getByTestId('change-report-set-baseline-btn')).toBeVisible();

      // Set baseline cleanly
      await page.getByTestId('change-report-set-baseline-btn').click();
      await expect(page.getByTestId('home-toast')).toContainText('Baseline updated');

      // Light mode sanity check
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
      await expect(page.getByTestId('change-report-view')).toBeVisible();

      watcher.assertClean();
    } finally {
      await fetch(`${E2E_API_URL}/api/decision-triage/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'off', apiKey: null }),
      }).catch(() => {});
      temp.cleanup();
    }
  });

  test('renders L2 guided checklist, actionable signals, batch reconciler, L0 quiet strip, and Agent Review badges', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      // Seed two open general_notes in ledger BEFORE switching sidecar so Review & Notes Agent Review shows Likely fixed badges
      const ledgerPath = path.join(temp.gameDir, 'docs', 'review_ledger.json');
      const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')) as Record<string, unknown>;
      ledger.general_notes = [
        {
          id: 'n_spawn',
          note: 'Spawn platform feels cramped',
          category: 'Gameplay',
          status: 'open',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        {
          id: 'n_lighting',
          note: 'Room 2 exit light too dim',
          category: 'Visual',
          status: 'open',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ];
      fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));

      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      let currentTriage = buildMockTriage();
      await page.route('**/api/overview', async (route) => {
        const resp = await route.fetch();
        const json = (await resp.json()) as Record<string, unknown>;
        json.decisionTriage = currentTriage;
        await route.fulfill({ response: resp, json });
      });

      await page.goto('/');
      await page.evaluate(() => {
        window.localStorage.setItem(
          'mise-maker:onboarding:v1',
          JSON.stringify({
            welcomeSetupCompleted: true,
            drawerOpen: false,
            workspacePromptDismissed: true,
            completed: {},
          })
        );
      });
      await page.reload();

      // L2 Home hero shows checklist, actionable signal buttons, and Move all 2 to Your Review
      const hero = page.getByTestId('home-decision-strip');
      await expect(hero).toHaveAttribute('data-mode', 'l2');
      await expect(page.getByTestId('home-decision-checklist')).toBeVisible();
      await expect(page.getByTestId('home-decision-play-snap-btn')).toBeVisible();
      await expect(page.getByTestId('home-decision-sync-btn')).toBeVisible();
      await expect(page.getByTestId('home-decision-reconcile-all-btn')).toContainText('Move all 2 to Your Review');

      // Review & Notes -> Agent Review renders Likely fixed pill + Move to Your Review button
      await page.getByTestId('rail-tab-review').click();
      await page.getByTestId('review-tab-agent').click();
      await expect(page.getByTestId('review-likely-fixed-n_spawn')).toContainText('Likely fixed · 91%');
      await expect(page.getByTestId('review-move-to-reverify-n_spawn')).toBeVisible();
      await expect(page.getByTestId('review-likely-fixed-n_lighting')).toContainText('Likely fixed · 84%');

      // Switch to L0 quiet housekeeping strip and verify calm 1-line mode on Home
      currentTriage = buildMockTriage({
        result: {
          ...(buildMockTriage().result as Record<string, unknown>),
          scope: { score: 0.2, level: 0, label: 'Tiny', confidence: 0.94, probabilities: { '0': 0.94 } },
          signals: {
            playerVisible: { prob: 0.1, triggered: false },
            needsPlaytestCapture: { prob: 0.05, triggered: false },
            needsStudioSync: { prob: 0.05, triggered: false },
          },
          noteMatches: [],
          checklist: [],
        },
      });
      await page.getByTestId('rail-tab-home').click();
      await expect(page.getByTestId('home-decision-strip')).toHaveAttribute('data-mode', 'quiet-l0');
      await expect(page.getByTestId('home-decision-strip')).toContainText('Housekeeping only');
      await expect(page.getByTestId('home-decision-auto-toggle')).toBeVisible();
      await expect(page.getByTestId('home-decision-run-btn')).toBeVisible();

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
