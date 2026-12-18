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
      const mcpPill = page.getByTestId('onboarding-mcp-panel').getByTestId('mcp-live-status-pill');
      await expect(mcpPill).toContainText(/Agent Connected/i);
      await expect(mcpPill).toHaveClass(/pill-re-review/);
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

      // 5. Manual checkbox toggle, Reset Checklist, and Review & Notes (Q) auto-detection
      await page.getByTestId('onboarding-toggle-play-game').click();
      await expect(page.getByTestId('onboarding-step-play-game')).toHaveAttribute('data-completed', 'true');
      await page.getByTestId('onboarding-reset-btn').click();
      await expect(page.getByTestId('onboarding-step-play-game')).toHaveAttribute('data-completed', 'false');
      await expect(page.getByTestId('onboarding-step-review-handoff')).toHaveAttribute('data-completed', 'false');

      // Navigating to Review & Notes (Q) from Quickstart auto-checks review-handoff
      await page.getByTestId('onboarding-action-review-notes').click();
      await expect(page.getByTestId('rail-tab-review')).toHaveAttribute('data-active', 'true');
      await expect(page.getByTestId('onboarding-step-review-handoff')).toHaveAttribute('data-completed', 'true');

      // Rail Quickstart tooltip reflects user-facing Quickstart Guide copy
      await expect(page.getByTestId('rail-quickstart-btn')).toHaveAttribute('title', /^Quickstart Guide \(\d+\/\d+\)$/);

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

  test('Welcome Setup Wizard retries transient /api/projects boot failures and surfaces persistent errors with Retry', async ({
    page,
  }) => {
    // Force zero-project launcher view and fresh wizard state
    await page.route('**/api/config', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ active: false, config: null }),
      });
    });

    // 1. Transient 503 on first attempt -> auto-retry succeeds without manual refresh
    let transientCalls = 0;
    await page.route('**/api/projects', async (route) => {
      transientCalls += 1;
      if (transientCalls === 1) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Sidecar still starting' }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/');
    await page.evaluate(() => {
      window.localStorage.removeItem('mise-maker:onboarding:v1');
      window.sessionStorage.removeItem('mise-maker:launcher-open');
    });
    await page.reload();

    await expect(page.getByTestId('welcome-setup-wizard')).toBeVisible();
    await page.getByTestId('wizard-nav-step-2').click();
    await expect(page.getByTestId('welcome-start-guided-btn')).toBeVisible();
    expect(transientCalls).toBeGreaterThanOrEqual(2);
    await page.unroute('**/api/projects');

    // 2. Persistent 503 across all auto-retries -> surfaces error banner and Retry recovers
    let failAll = true;
    await page.route('**/api/projects', async (route) => {
      if (failAll) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Mise Maker sidecar API is unreachable on http://127.0.0.1:4274' }),
        });
        return;
      }
      await route.continue();
    });

    await page.reload();
    await page.getByTestId('wizard-nav-step-2').click();
    await expect(page.getByTestId('welcome-projects-error')).toBeVisible();
    await expect(page.getByTestId('welcome-projects-error')).toContainText(/unreachable/i);

    failAll = false;
    await page.getByTestId('welcome-projects-retry-btn').click();
    await expect(page.getByTestId('welcome-projects-error')).toHaveCount(0);
    await expect(page.getByTestId('welcome-start-guided-btn')).toBeVisible();

    await page.unroute('**/api/projects');
    await page.unroute('**/api/config');
  });
});
