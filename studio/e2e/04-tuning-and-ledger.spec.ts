import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Tuning Data Editor & Review Ledger Persistence', () => {
  test('edits movement.json in Tuning, persists across reload, and syncs review verdict to MCP queue', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');

    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      await page.goto('/');
      await page.getByTestId('rail-tab-tuning').click();

      // Select movement.json from the file list
      await page.getByRole('button', { name: /movement\.json/i }).click();

      // Switch to Raw JSON mode or edit the first numeric field and save
      const numInput = page.locator('input[type="number"]').first();
      await expect(numInput).toBeVisible();
      const origVal = Number(await numInput.inputValue());
      const nextVal = origVal + 11;
      await numInput.fill(String(nextVal));

      await page.getByRole('button', { name: /^Save$/ }).click();
      await expect(page.getByText(/Saved movement\.json/)).toBeVisible();

      // Reload the browser and confirm the updated value persisted on disk & UI
      await page.reload();
      await page.getByTestId('rail-tab-tuning').click();
      await page.getByRole('button', { name: /movement\.json/i }).click();
      await expect(page.locator('input[type="number"]').first()).toHaveValue(String(nextVal));

      // Verify actual disk JSON reflects the edit
      const diskText = fs.readFileSync(path.join(temp.gameDir, 'data', 'movement.json'), 'utf-8');
      expect(diskText).toContain(String(nextVal));

      // Leave a Tuning Verdict note -> verify it appears in MCP review_get_queue
      const feedbackBox = page.getByPlaceholder(
        'Describe what to change or how it should feel. Auto-saved to your Review Queue.'
      );
      await expect(feedbackBox).toBeVisible();
      await page.getByRole('button', { name: /^Tweak/i }).first().click();
      await feedbackBox.fill('Make air acceleration snappier during wall jumps.');
      await feedbackBox.blur();

      await expect
        .poll(async () => {
          const r = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
            name: 'review_get_queue',
            arguments: { section: 'tuning' },
          });
          return r.content[0].text;
        })
        .toContain('Make air acceleration snappier during wall jumps.');

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
