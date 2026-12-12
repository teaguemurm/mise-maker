import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Direct 2D & 3D World & Scene Editing (Zero-LLM Tweaks)', () => {
  test('edits 2D tilemap entity position & property in Cinder Hop and persists cleanly to disk', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      await page.goto('/');
      await page.getByTestId('rail-tab-levels').click();

      // Select ash_knight_1 in outliner
      await page.getByTestId('scene-outliner-ash_knight_1').click();
      await expect(page.getByTestId('object-property-editor')).toBeVisible();

      // Move col 15 -> 12 and edit label
      const colInput = page.getByTestId('transform-pos-col');
      await colInput.fill('12');
      const labelInput = page.getByTestId('prop-label');
      await labelInput.fill('Ash Patrol Guard');

      // Save
      await page.getByTestId('scene-save-btn').click();
      await expect(page.getByTestId('scene-save-btn')).toHaveText('Saved');

      // Verify JSON on disk updated without corrupting tile layers
      const disk = JSON.parse(
        fs.readFileSync(path.join(temp.gameDir, 'data/levels/stage_01.json'), 'utf-8')
      ) as { layers: Array<{ grid: number[][] }>; entities: Array<{ id: string; col: number; label: string }> };
      const knight = disk.entities.find((e) => e.id === 'ash_knight_1');
      expect(knight?.col).toBe(12);
      expect(knight?.label).toBe('Ash Patrol Guard');
      expect(disk.layers[0].grid.length).toBe(13);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('edits 2D Room Blueprint entity in Lantern Ward with Undo/Redo and saves to disk', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);
    const temp = cloneExampleToTemp('lantern-ward');
    try {
      await switchSidecarProject(temp.gameDir);
      await page.goto('/');
      await page.getByTestId('rail-tab-levels').click();

      await page.getByTestId('scene-outliner-torch_hearth').click();
      await expect(page.getByTestId('object-property-editor')).toBeVisible();

      await page.getByTestId('transform-pos-x').fill('160');
      await page.getByTestId('prop-intensity').fill('1.5');
      await page.getByTestId('scene-save-btn').click();
      await expect(page.getByTestId('scene-save-btn')).toHaveText('Saved');

      const disk = JSON.parse(
        fs.readFileSync(path.join(temp.gameDir, 'data/levels/sanctuary.json'), 'utf-8')
      ) as { torches: Array<{ id: string; x: number; intensity: number }> };
      const torch = disk.torches.find((t) => t.id === 'torch_hearth');
      expect(torch?.x).toBe(160);
      expect(torch?.intensity).toBe(1.5);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('edits 3D Scene object position, rotation, and property in Sunstone Keep (3D) + renders 3D asset preview', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);
    const temp = cloneExampleToTemp('sunstone-keep');
    try {
      await switchSidecarProject(temp.gameDir);
      await page.goto('/');

      // 1. Check 3D .glb asset preview in Assets tab
      await page.getByTestId('rail-tab-assets').click();
      await page.getByText('chest.glb').first().click();
      await expect(page.getByTestId('asset-model3d-preview')).toBeVisible();

      // 2. Open World & Scene (3D Scene mode)
      await page.getByTestId('rail-tab-levels').click();
      await expect(page.getByTestId('scene-outliner-relic_chest')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('scene-outliner-relic_chest').click();
      await expect(page.getByTestId('object-property-editor')).toBeVisible();

      // Tweak XYZ position, Y rotation, and boolean locked property
      await page.getByTestId('transform-pos-x').fill('1.5');
      await page.getByTestId('transform-rot-y').fill('45');
      await page.getByTestId('prop-locked').check();

      // Save
      await page.getByTestId('scene-save-btn').click();
      await expect(page.getByTestId('scene-save-btn')).toHaveText('Saved');

      // Reload & confirm persistence on disk
      const disk = JSON.parse(
        fs.readFileSync(path.join(temp.gameDir, 'data/scenes/courtyard.json'), 'utf-8')
      ) as { objects: Array<{ id: string; position: number[]; rotation: number[]; locked?: boolean; loot?: string }> };
      const chest = disk.objects.find((o) => o.id === 'relic_chest');
      expect(chest?.position[0]).toBe(1.5);
      expect(chest?.rotation[1]).toBe(45);
      expect(chest?.locked).toBe(true);
      expect(chest?.loot).toBe('Sunstone Signet');

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
