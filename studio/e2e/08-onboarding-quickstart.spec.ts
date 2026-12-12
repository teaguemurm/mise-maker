import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  E2E_API_URL,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Developer Onboarding & Non-Blocking Quickstart Drawer', () => {
  test('shows non-blocking floating pill, opens Quickstart drawer, auto-detects MCP & Review Queue, and persists dismissal', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // Clear any prior onboarding state so we start from a fresh tester session
      await page.goto('/');
      await page.evaluate(() => window.localStorage.removeItem('mise-maker:onboarding:v1'));
      await page.reload();

      await expect(page.getByTestId('rail-tab-assets')).toBeVisible();

      // 1. Subtle first-visit floating pill is visible without blocking modal dialogs
      await expect(page.getByTestId('onboarding-floating-pill')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // 2. Open the non-blocking Quickstart drawer from the pill
      await page.getByTestId('onboarding-pill-open-btn').click();
      const drawer = page.getByTestId('onboarding-drawer');
      await expect(drawer).toBeVisible();
      await expect(page.getByRole('complementary', { name: 'Mise Maker Quickstart Guide' })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // Step 1 (open-project) is automatically detected
      await expect(page.getByTestId('onboarding-step-open-project')).toHaveAttribute('data-completed', 'true');

      // 3. Trigger a real MCP initialize + mise_status call and verify live status & auto-detection
      await callMcp('initialize', {
        protocolVersion: '2025-03-26',
        clientInfo: { name: 'playwright-onboarding', version: '1.0' },
      });
      await callMcp('tools/call', { name: 'mise_status', arguments: {} });

      // Refresh live MCP panel inside the drawer so we don't wait for the 4s poll
      await page.getByTestId('onboarding-mcp-panel').getByTitle('Refresh live MCP connection status').click();
      await expect(
        page.getByTestId('onboarding-mcp-panel').getByTestId('mcp-live-status-pill')
      ).toContainText(/Agent Connected/i);
      await expect(page.getByTestId('onboarding-step-connect-mcp')).toHaveAttribute('data-completed', 'true');

      // Also verify /api/mcp/status directly reports the dynamic E2E endpoint
      const statusResp = await fetch(`${E2E_API_URL}/api/mcp/status`);
      const statusJson = (await statusResp.json()) as { endpoint: string; connected: boolean };
      expect(statusJson.endpoint).toBe(`${E2E_API_URL}/mcp`);
      expect(statusJson.connected).toBe(true);

      // 4. Open Review Queue from Quickstart drawer -> closes Quickstart cleanly & auto-checks review-handoff
      await page.getByTestId('onboarding-action-review-queue').click();
      await expect(page.getByTestId('review-inbox-drawer')).toBeVisible();
      await expect(page.getByTestId('onboarding-drawer')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('review-inbox-drawer')).toHaveCount(0);

      // Reopen via left-rail Quickstart button and verify review-handoff is auto-checked
      await page.getByTestId('rail-quickstart-btn').click();
      await expect(page.getByTestId('onboarding-drawer')).toBeVisible();
      await expect(page.getByTestId('onboarding-step-review-handoff')).toHaveAttribute('data-completed', 'true');

      // 5. Manual checkbox toggle and Reset Checklist work cleanly
      await page.getByTestId('onboarding-toggle-play-game').click();
      await expect(page.getByTestId('onboarding-step-play-game')).toHaveAttribute('data-completed', 'true');
      await page.getByTestId('onboarding-reset-btn').click();
      await expect(page.getByTestId('onboarding-step-play-game')).toHaveAttribute('data-completed', 'false');

      // 6. Close drawer & dismiss floating pill -> persists across reload, rail button still reopens drawer
      await page.getByTestId('onboarding-drawer-close-btn').click();
      await expect(page.getByTestId('onboarding-floating-pill')).toBeVisible();
      await page.getByTestId('onboarding-pill-dismiss-btn').click();
      await expect(page.getByTestId('onboarding-floating-pill')).toHaveCount(0);

      await page.reload();
      await expect(page.getByTestId('rail-tab-assets')).toBeVisible();
      await expect(page.getByTestId('onboarding-floating-pill')).toHaveCount(0);
      await page.getByTestId('rail-quickstart-btn').click();
      await expect(page.getByTestId('onboarding-drawer')).toBeVisible();

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
