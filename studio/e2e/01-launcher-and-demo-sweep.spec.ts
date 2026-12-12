import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Welcome Launcher & 3-Demo Full Tab Smoke Sweep', () => {
  test('boots into Welcome Launcher and sweeps every active tab across all 3 bundled demos with zero errors', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);

    // 1. Fresh sidecar boots in launcher mode -> Welcome Screen
    await page.goto('/');
    await expect(page.getByTestId('welcome-screen')).toBeVisible();
    // Verify Welcome Architecture Brief + live MCP panel + hide/reopen persistence
    await expect(page.getByTestId('welcome-onboarding-brief')).toBeVisible();
    await expect(page.getByTestId('welcome-mcp-panel')).toBeVisible();
    await expect(page.getByTestId('welcome-start-guided-btn')).toBeVisible();
    await page.getByTestId('welcome-brief-hide-btn').click();
    await expect(page.getByTestId('welcome-onboarding-brief')).toHaveCount(0);
    await expect(page.getByTestId('welcome-brief-show-btn')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('welcome-onboarding-brief')).toHaveCount(0);
    await page.getByTestId('welcome-brief-show-btn').click();
    await expect(page.getByTestId('welcome-onboarding-brief')).toBeVisible();
    // Verify Poster Light / Matte Slate toggle persists across reload
    await expect(page.getByTestId('welcome-theme-toggle')).toBeVisible();
    await page.getByTestId('welcome-theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('welcome-theme-toggle').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'light');
    await expect(page.getByTestId('welcome-demo-cinder-hop')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-cinder-hop')).toHaveText('TS + Phaser');
    await expect(page.getByTestId('cinder-hop-quick-tour')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-hexbound')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-hexbound')).toHaveText('C# + MonoGame');
    await expect(page.getByTestId('welcome-demo-lantern-ward')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-lantern-ward')).toHaveText('Rust + Bevy');
    await expect(page.getByTestId('welcome-demo-sunstone-keep')).toBeVisible();
    await expect(page.getByTestId('welcome-demo-stack-sunstone-keep')).toHaveText('TS + Three.js');

    const demos: Array<{
      slug: 'cinder-hop' | 'hexbound' | 'lantern-ward' | 'sunstone-keep';
      expectedTabs: string[];
    }> = [
      {
        slug: 'cinder-hop',
        expectedTabs: ['assets', 'tuning', 'sprites', 'levels', 'combat', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'hexbound',
        expectedTabs: ['assets', 'tuning', 'balance', 'simulations', 'levels', 'deck-curve', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'lantern-ward',
        expectedTabs: ['assets', 'tuning', 'design', 'narrative', 'levels', 'captures', 'performance', 'pipeline'],
      },
      {
        slug: 'sunstone-keep',
        expectedTabs: ['assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'],
      },
    ];

    for (const demo of demos) {
      const temp = cloneExampleToTemp(demo.slug);
      try {
        await switchSidecarProject(temp.gameDir);
        await page.goto('/');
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

    // Verify workspace rail theme toggle switches to Poster Light and back cleanly
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'light');

    watcher.assertClean();
  });
});
