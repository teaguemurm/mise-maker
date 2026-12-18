import { expect, test } from '@playwright/test';
import { attachErrorWatchers, cloneExampleToTemp, switchSidecarProject } from './fixtures.ts';

test.describe('Feedback & Bug Report Modal', () => {
  test('opens from Studio rail and Welcome Launcher with redacted diagnostics and pre-filled form URL', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);

    // Track window.open URLs without navigating away
    await page.addInitScript(() => {
      (window as unknown as { __openedUrls: string[] }).__openedUrls = [];
      window.open = ((url?: string | URL) => {
        (window as unknown as { __openedUrls: string[] }).__openedUrls.push(String(url || ''));
        return null;
      }) as typeof window.open;
    });

    // 1. Open from Studio left rail inside a cloned project
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      await page.goto('/');
      await expect(page.getByTestId('rail-feedback-btn')).toBeVisible();

      await page.getByTestId('rail-feedback-btn').click();
      await expect(page.getByTestId('feedback-modal')).toBeVisible();
      await expect(page.getByTestId('feedback-open-form-btn')).toBeEnabled();

      // Verify local path is never leaked in diagnostics preview
      const diagText = await page.getByTestId('feedback-diagnostics-preview').innerText();
      expect(diagText).toContain('Local project');
      expect(diagText).not.toContain(temp.gameDir);

      // Verify GitHub Issue button targets bug_report.yml
      await page.getByTestId('feedback-summary-input').fill('Sample bug');
      await page.getByTestId('feedback-open-github-btn').click();
      const ghUrls = await page.evaluate(
        () => (window as unknown as { __openedUrls: string[] }).__openedUrls
      );
      expect(ghUrls).toHaveLength(1);
      const ghUrl = new URL(ghUrls[0]);
      expect(ghUrl.hostname).toBe('github.com');
      expect(ghUrl.searchParams.get('template')).toBe('bug_report.yml');
      expect(ghUrl.searchParams.get('title')).toBe('[Bug]: Sample bug');

      // Escape closes modal
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('feedback-modal')).toHaveCount(0);

      // 2. Open from Welcome Launcher header (order-independent via sessionStorage flag)
      await page.evaluate(() => {
        window.sessionStorage.setItem('mise-maker:launcher-open', '1');
      });
      await page.reload();
      await expect(page.getByTestId('welcome-screen')).toBeVisible();
      if (await page.getByTestId('wizard-next-btn').isVisible()) {
        await page.getByTestId('wizard-next-btn').click();
        await page.getByTestId('welcome-skip-to-dashboard-btn').click();
      }
      await expect(page.getByTestId('welcome-feedback-btn')).toBeVisible();

      await page.getByTestId('welcome-feedback-btn').click();
      await expect(page.getByTestId('feedback-modal')).toBeVisible();
      await expect(page.getByTestId('feedback-diagnostics-preview')).toContainText('Mise Maker:');

      // Pick category, fill summary, and verify Google Form URL pre-fill params
      await page.getByTestId('feedback-cat-feature-request').click();
      await page.getByTestId('feedback-summary-input').fill('Timeline bookmark pins');
      await page.getByTestId('feedback-open-form-btn').click();

      await expect(page.getByTestId('feedback-modal')).toHaveCount(0);
      const launcherUrls = await page.evaluate(
        () => (window as unknown as { __openedUrls: string[] }).__openedUrls
      );
      expect(launcherUrls).toHaveLength(1);
      const parsedForm = new URL(launcherUrls[0]);
      expect(parsedForm.hostname).toBe('docs.google.com');
      expect(parsedForm.searchParams.get('usp')).toBe('pp_url');
      expect(parsedForm.searchParams.get('entry.1758250550')).toBe('Feature request');
      expect(parsedForm.searchParams.get('entry.266366811')).toBe('Timeline bookmark pins');
      expect(parsedForm.searchParams.get('entry.2044351039')).toBe('Studio · Welcome Launcher');
      expect(parsedForm.searchParams.get('entry.896168164')).toContain('Mise Maker:');

      // Clear launcher session flag so subsequent specs start clean
      await page.evaluate(() => {
        window.sessionStorage.removeItem('mise-maker:launcher-open');
      });
    } finally {
      temp.cleanup();
    }

    watcher.assertClean();
  });
});
