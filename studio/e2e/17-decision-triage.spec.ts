import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  cloneExampleToTemp,
  E2E_API_URL,
  switchSidecarProject,
} from './fixtures.ts';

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

      // 2. Settings -> Decision Model card -> switch to Manual
      await page.getByTestId('rail-tab-pipeline').click();
      await expect(page.getByTestId('decision-settings-card')).toBeVisible();
      await page.getByTestId('decision-mode-manual').click();
      await expect(page.getByTestId('decision-mode-manual')).toHaveAttribute('aria-selected', 'true');

      // Confirm studio.config.json in game repo was NEVER modified
      expect(fs.readFileSync(studioCfgPath, 'utf-8')).toBe(studioCfgBefore);

      // 3. Return to Home -> Change Report toggle & unified hero card are now visible
      await page.getByTestId('rail-tab-home').click();
      await expect(page.getByTestId('home-view-changes-btn')).toBeVisible();
      await expect(page.getByTestId('home-decision-strip')).toBeVisible();
      await page.getByTestId('home-view-changes-btn').click();
      await expect(page.getByTestId('change-report-view')).toBeVisible();
      await expect(page.getByTestId('change-report-set-baseline-btn')).toBeVisible();

      // Set baseline cleanly
      await page.getByTestId('change-report-set-baseline-btn').click();
      await expect(page.getByTestId('home-toast')).toContainText('Baseline updated');

      // Light mode sanity check
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
      await expect(page.getByTestId('change-report-view')).toBeVisible();

      watcher.assertClean();
    } finally {
      // Restore off mode for other specs sharing E2E sidecar
      await fetch(`${E2E_API_URL}/api/decision-triage/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'off', apiKey: null }),
      }).catch(() => {});
      temp.cleanup();
    }
  });
});
