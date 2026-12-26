import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Welcome Launcher & 7-Demo Full Tab Smoke Sweep', () => {
  test('boots into Welcome Launcher and sweeps every active tab across all 7 bundled demos with zero errors', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);

    // 1. Fresh sidecar boots in launcher mode -> calm 2-step Welcome Setup Wizard (no premature pre-project MCP step)
    await page.goto('/');
    await expect(page.getByTestId('welcome-screen')).toBeVisible();
    await expect(page.getByTestId('welcome-setup-wizard')).toBeVisible();
    await expect(page.getByTestId('wizard-step-1')).toBeVisible();
    await expect(page.getByTestId('welcome-dashboard')).toHaveCount(0);
    await expect(page.getByText("Add the director's touch to your agents").first()).toBeVisible();

    // Verify Poster Light / Matte Slate toggle persists across reload on wizard
    await expect(page.getByTestId('welcome-theme-toggle')).toBeVisible();
    await page.getByTestId('welcome-theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('welcome-theme-toggle').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'light');

    // Walk through Step 1 -> Step 2 (Pick a Project)
    await page.getByTestId('wizard-next-btn').click();
    await expect(page.getByTestId('wizard-step-2')).toBeVisible();
    await expect(page.getByTestId('welcome-start-guided-btn')).toBeVisible();

    // Opening Create New Game from Step 2 swaps cleanly in-place (no card-on-card modal), and Esc returns to Step 2
    await page.getByTestId('wizard-new-game-btn').click();
    await expect(page.getByTestId('new-game-modal')).toBeVisible();
    await expect(page.getByTestId('welcome-setup-wizard')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('wizard-step-2')).toBeVisible();

    // Skip to Dashboard persists across reload, and Setup Guide reopens the wizard
    await page.getByTestId('welcome-skip-to-dashboard-btn').click();
    await expect(page.getByTestId('welcome-dashboard')).toBeVisible();
    await expect(page.getByTestId('welcome-setup-wizard')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('welcome-dashboard')).toBeVisible();
    await page.getByTestId('welcome-reopen-setup-btn').click();
    await expect(page.getByTestId('welcome-setup-wizard')).toBeVisible();
    await page.getByTestId('welcome-skip-to-dashboard-btn').click();
    await expect(page.getByTestId('welcome-dashboard')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-cinder-hop')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-cinder-hop')).toHaveText('TS + Phaser');
    await expect(page.getByTestId('cinder-hop-quick-tour')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-cinder-hop').getByTestId('cinder-hop-quick-tour')).toHaveCount(0);
    await expect(page.getByTestId('welcome-demo-hexbound')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-hexbound')).toHaveText('C# + MonoGame');
    await expect(page.getByTestId('welcome-demo-lantern-ward')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-lantern-ward')).toHaveText('Rust + Bevy');
    await expect(page.getByTestId('welcome-demo-sunstone-keep')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-sunstone-keep')).toHaveText('TS + Three.js');
    await expect(page.getByTestId('welcome-demo-driftline')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-driftline')).toHaveText('Unity (C#)');
    await expect(page.getByTestId('welcome-demo-ember-vale')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-ember-vale')).toHaveText('Godot 4');

    const demos: Array<{
      slug: 'cinder-hop' | 'ashenvale-chronicles' | 'hexbound' | 'lantern-ward' | 'sunstone-keep' | 'driftline' | 'ember-vale';
      expectedTabs: string[];
    }> = [
      {
        slug: 'cinder-hop',
        expectedTabs: ['home', 'review', 'assets', 'tuning', 'sprites', 'levels', 'combat', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'ashenvale-chronicles',
        expectedTabs: ['home', 'review', 'assets', 'tuning', 'balance', 'narrative', 'sprites', 'levels', 'quest-ledger', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'hexbound',
        expectedTabs: ['home', 'review', 'assets', 'tuning', 'balance', 'simulations', 'levels', 'deck-curve', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'lantern-ward',
        expectedTabs: ['home', 'review', 'assets', 'tuning', 'design', 'narrative', 'levels', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'sunstone-keep',
        expectedTabs: ['home', 'review', 'assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'driftline',
        expectedTabs: ['home', 'review', 'assets', 'tuning', 'levels', 'track-designer', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'ember-vale',
        expectedTabs: ['home', 'review', 'assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'],
      },
    ];

    for (const demo of demos) {
      const temp = cloneExampleToTemp(demo.slug);
      try {
        await switchSidecarProject(temp.gameDir);
        await page.goto('/');
        await expect(page.getByTestId('rail-tab-home')).toBeVisible();
        await expect(page.getByTestId('project-home-tab')).toBeVisible();
        await expect(page.getByTestId('rail-tab-assets')).toBeVisible();

        for (const tabId of demo.expectedTabs) {
          const btn = page.getByTestId(`rail-tab-${tabId}`);
          await expect(btn, `Expected tab ${tabId} visible for ${demo.slug}`).toBeVisible();
          await btn.click();
          // Confirm no CustomTabErrorCard rendered
          await expect(page.getByText(/Custom Tab (Compile|Runtime) Error/)).toHaveCount(0);
        }
      } finally {
        temp.cleanup();
      }
    }

    // Verify global keyboard shortcuts: '?' opens HotkeyHelpModal (with dialog semantics), Escape closes it, ',' opens Settings
    await page.keyboard.press('Shift+?');
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText(/Keyboard Shortcuts/i).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press(',');
    await expect(page.getByText('Connect Your Agent (Local Bundled MCP)')).toBeVisible();
    await expect(page.getByTestId('settings-theme-card')).toBeVisible();
    await expect(page.getByRole('button', { name: /Python Add-On/i })).toHaveCount(0);

    // Verify workspace rail theme toggle switches to Poster Light and back cleanly
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'light');

    watcher.assertClean();
  });

  test('switching out of ashenvale-chronicles mid-load aborts stale /api/data/file fetches cleanly (zero 404s)', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);
    const ashenvale = cloneExampleToTemp('ashenvale-chronicles');
    const cinder = cloneExampleToTemp('cinder-hop');

    try {
      await switchSidecarProject(ashenvale.gameDir);
      await page.goto('/');
      await expect(page.getByTestId('rail-tab-balance')).toBeVisible();

      // Switch to Balance (which enumerates all 14 data files), then immediately switch project via UI
      await page.getByTestId('rail-tab-balance').click();
      await page.getByTestId('project-switcher-trigger').click();
      await expect(page.getByTestId('project-switcher-popover')).toBeVisible();
      await page.getByTestId('project-switcher-popover').getByRole('button', { name: /Cinder Hop/i }).first().click();

      await expect(page.getByTestId('project-switcher-trigger')).toContainText('Cinder Hop');
      await expect(page.getByTestId('rail-tab-home')).toBeVisible();

      // Switch back to Ashenvale, open Narrative (also enumerates all data files), and immediately switch out via UI
      await switchSidecarProject(ashenvale.gameDir);
      await page.goto('/');
      await expect(page.getByTestId('rail-tab-narrative')).toBeVisible();
      await page.getByTestId('rail-tab-narrative').click();
      await page.getByTestId('project-switcher-trigger').click();
      await expect(page.getByTestId('project-switcher-popover')).toBeVisible();
      await page.getByTestId('project-switcher-popover').getByRole('button', { name: /Cinder Hop/i }).first().click();

      await expect(page.getByTestId('project-switcher-trigger')).toContainText('Cinder Hop');
      await expect(page.getByTestId('rail-tab-home')).toBeVisible();

      watcher.assertClean();
    } finally {
      ashenvale.cleanup();
      cinder.cleanup();
    }
  });
});
