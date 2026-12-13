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
      const feedbackBox = page.getByTestId('verdict-notes-textarea');
      await expect(feedbackBox).toBeVisible();
      await page.getByRole('button', { name: /^Edit/i }).first().click();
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

  test('renders game-aware fields (color picker, .glb asset picker, filtered loot ref) in Tuning and World & Scene, plus broken-ref badge & inspect Review Queue mascot', async ({
    page,
  }) => {
    const sunstone = cloneExampleToTemp('sunstone-keep');
    const lantern = cloneExampleToTemp('lantern-ward');

    try {
      // 1. Sunstone Keep: Tuning smart fields (loot dropdown, .glb picker, color picker)
      await switchSidecarProject(sunstone.gameDir);
      const watcher = attachErrorWatchers(page);

      await page.goto('/');
      await page.getByTestId('rail-tab-tuning').click();
      await page.getByRole('button', { name: /courtyard\.json/i }).click();
      await page.getByRole('button', { name: 'relic_chest', exact: true }).click();

      // Color picker swatch is visible and bound to #e3b341
      const colorPicker = page.getByTestId('smart-field-color-color').locator('input[type="color"]');
      await expect(colorPicker).toBeVisible();
      await expect(colorPicker).toHaveValue('#e3b341');

      // Asset picker is a <select> restricted to .glb models
      const assetSelect = page.getByTestId('smart-field-asset');
      await expect(assetSelect).toBeVisible();
      await expect(assetSelect).toHaveValue('models/chest.glb');

      // Loot dropdown is populated from data/items.json filtered to droppable: true (omits Keep Master Key)
      const lootSelect = page.getByTestId('smart-field-loot');
      await expect(lootSelect).toBeVisible();
      await expect(lootSelect).toHaveValue('Sunstone Signet');
      const lootOptionTexts = await lootSelect.locator('option').allTextContents();
      expect(lootOptionTexts.some((t) => t.includes('Gilded Goblet'))).toBe(true);
      expect(lootOptionTexts.some((t) => t.includes('Keep Master Key'))).toBe(false);

      // Change loot to Gilded Goblet, save, and verify disk persistence
      await lootSelect.selectOption('Gilded Goblet');
      await page.getByRole('button', { name: /^Save$/ }).click();
      await expect(page.getByText(/Saved scenes\/courtyard\.json/)).toBeVisible();
      const savedCourtyard = fs.readFileSync(
        path.join(sunstone.gameDir, 'data', 'scenes', 'courtyard.json'),
        'utf-8'
      );
      expect(savedCourtyard).toContain('"loot": "Gilded Goblet"');

      // Verify World & Scene 3D inspector shares the exact same smart Loot dropdown on relic_chest
      await page.getByTestId('rail-tab-levels').click();
      await page.getByRole('button', { name: /Sunstone Relic Chest/i }).click();
      const sceneLootSelect = page.getByTestId('prop-loot');
      await expect(sceneLootSelect).toBeVisible();
      await expect(sceneLootSelect).toHaveValue('Gilded Goblet');

      // 2. Lantern Ward: $self broken-ref badge on crypt_seal.json + Review Queue inspect mascot
      await switchSidecarProject(lantern.gameDir);
      await page.goto('/');
      await page.getByTestId('rail-tab-tuning').click();
      await page.getByRole('button', { name: /crypt_seal\.json/i }).click();
      await page.getByRole('button', { name: 'gate_opened', exact: true }).click();

      await expect(page.getByTestId('missing-ref-next')).toContainText('missing_boss_chamber');

      // Open Review Queue drawer -> Mise magnifying glass ('inspect') mood renders when items are open
      await page.getByTestId('topbar-review-queue-btn').click();
      const drawer = page.getByTestId('review-inbox-drawer');
      await expect(drawer).toBeVisible();
      await expect(drawer.locator('svg[data-mise-mood="inspect"]').first()).toBeVisible();
      await page.keyboard.press('Escape');

      // 3. Assets tab keyboard-only flow: pressing E focuses Notes for Agent immediately, Esc blurs
      await page.getByTestId('rail-tab-assets').click();
      const notesArea = page.getByTestId('verdict-notes-textarea');
      await expect(notesArea).toBeVisible();
      await page.keyboard.press('e');
      await expect(notesArea).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(notesArea).not.toBeFocused();

      watcher.assertClean();
    } finally {
      sunstone.cleanup();
      lantern.cleanup();
    }
  });
});
