import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  E2E_API_URL,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Project Home (Dailies Feed & Agent Activity)', () => {
  test('lands on Home by default, surfaces MCP fixes & activity, deep-links to tabs, and approves inline', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // Dismiss onboarding pill so it doesn't interfere with clicks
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

      // 1. Project opens directly on Home (Dailies Feed) instead of Assets
      await expect(page.getByTestId('project-home-tab')).toBeVisible();
      await expect(page.getByTestId('rail-tab-home')).toHaveAttribute('data-active', 'true');
      await expect(page.getByTestId('home-quality-gate')).toBeVisible();
      await expect(page.getByTestId('home-workspace-list')).toBeVisible();

      // 2. Discover an existing asset key from /api/ledger so we can run a real agent handoff loop
      const ledgerResp = await fetch(`${E2E_API_URL}/api/ledger`);
      const ledgerJson = (await ledgerResp.json()) as { items: Array<{ key: string }> };
      expect(ledgerJson.items.length).toBeGreaterThan(0);
      const targetAssetKey = ledgerJson.items[0].key;

      // Mark that asset as needing edit, then simulate an MCP agent fixing it & running verify
      await fetch(`${E2E_API_URL}/api/ledger/verdict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: targetAssetKey, status: 'edit', note: 'Boost edge highlight' }),
      });

      await callMcp('initialize', {
        protocolVersion: '2025-03-26',
        clientInfo: { name: 'Playwright Agent', version: '1.0' },
      });
      await callMcp('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'assets',
          key: targetAssetKey,
          summary: 'Boosted warm rim highlight along top edge.',
        },
      });
      await callMcp('tools/call', {
        name: 'review_get_queue',
        arguments: {},
      });

      // Reload Home and verify Ready to Verify, MCP actor badge, and Recent Activity
      await page.reload();
      await expect(page.getByTestId('project-home-tab')).toBeVisible();
      await expect(page.getByTestId('home-mcp-badge')).toContainText('Playwright Agent');

      const reVerifyItem = page.getByTestId(`home-reverify-item-${targetAssetKey}`);
      await expect(reVerifyItem).toBeVisible({ timeout: 8000 });
      await expect(reVerifyItem).toContainText('Boosted warm rim highlight along top edge.');

      const activityFeed = page.getByTestId('home-activity-feed');
      await expect(activityFeed).toContainText('Playwright Agent');
      await expect(activityFeed).toContainText(`Marked ${targetAssetKey} addressed`);

      // 3. Click Inspect on the Ready to Verify item -> deep-links straight into Assets tab
      await reVerifyItem.getByRole('button', { name: 'Inspect' }).click();
      await expect(page.getByTestId('rail-tab-assets')).toHaveAttribute('data-active', 'true');

      // 4. Return to Home via shortcut '0' and approve inline
      await page.keyboard.press('0');
      await expect(page.getByTestId('project-home-tab')).toBeVisible();
      await page.getByTestId(`home-reverify-item-${targetAssetKey}`).getByRole('button', { name: 'Approve' }).click();
      await expect(page.getByTestId(`home-reverify-item-${targetAssetKey}`)).toHaveCount(0, { timeout: 8000 });

      // 5. Workspace jump link navigates cleanly
      await page.getByTestId('home-workspace-link-tuning').click();
      await expect(page.getByTestId('rail-tab-tuning')).toHaveAttribute('data-active', 'true');

      // Return to Home, trigger Check in / Mark seen, and verify Poster Light theme parity
      await page.getByTestId('rail-tab-home').click();
      const [seenResp] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/api/overview/seen') && r.request().method() === 'POST'),
        page.getByTestId('home-mark-seen-btn').click(),
      ]);
      expect(seenResp.ok()).toBe(true);
      const overviewResp = await fetch(`${E2E_API_URL}/api/overview`);
      const overviewJson = (await overviewResp.json()) as { lastSeenAt: string | null };
      expect(overviewJson.lastSeenAt).toBeTruthy();

      await page.getByTestId('theme-toggle-btn').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.getByTestId('theme-toggle-btn').click();
      await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'light');

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
