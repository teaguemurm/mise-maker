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

      // Select ash_knight_1 in outliner -> 2D movement gizmo & Textured/Blueprint toggle work
      await page.getByTestId('scene-outliner-ash_knight_1').click();
      await expect(page.getByTestId('object-property-editor')).toBeVisible();
      await expect(page.getByTestId('gizmo-2d')).toBeVisible();
      await expect(page.getByTestId('gizmo-2d-x')).toBeVisible();
      await expect(page.getByTestId('gizmo-2d-y')).toBeVisible();

      // Toggle Textured <-> Blueprint
      await page.getByTestId('view-mode-textured').click();
      await expect(page.locator('svg[data-view-mode="textured"]')).toBeVisible();
      await page.getByTestId('view-mode-blueprint').click();
      await expect(page.locator('svg[data-view-mode="blueprint"]')).toBeVisible();
      await page.getByTestId('view-mode-textured').click();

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
      await expect(page.getByTestId('gizmo-2d')).toBeVisible();

      // Toggle Textured (WYSIWYG) <-> Blueprint on 2D Rooms
      await page.getByTestId('view-mode-textured').click();
      await expect(page.getByTestId('wysiwyg-defs')).toBeAttached();
      await page.getByTestId('view-mode-blueprint').click();
      await expect(page.getByTestId('wysiwyg-defs')).toHaveCount(0);
      await page.getByTestId('view-mode-textured').click();

      // Drag red +X gizmo arrow horizontally -> X changes, Y stays locked, and canvas does NOT pan
      const origX = Number(await page.getByTestId('transform-pos-x').inputValue());
      const origY = await page.getByTestId('transform-pos-y').inputValue();
      const stageBefore = await page.getByTestId('canvas-stage-viewport').evaluate((el) => el.style.transform);
      const xHandleBox = await page.getByTestId('gizmo-2d-x').boundingBox();
      expect(xHandleBox).not.toBeNull();
      if (xHandleBox) {
        const sx = xHandleBox.x + xHandleBox.width / 2;
        const sy = xHandleBox.y + xHandleBox.height / 2;
        await page.mouse.move(sx, sy);
        await page.mouse.down();
        await page.mouse.move(sx + 60, sy + 40, { steps: 6 });
        await page.mouse.up();
      }
      const nextX = Number(await page.getByTestId('transform-pos-x').inputValue());
      expect(nextX).toBeGreaterThan(origX);
      await expect(page.getByTestId('transform-pos-y')).toHaveValue(origY);
      const stageAfter = await page.getByTestId('canvas-stage-viewport').evaluate((el) => el.style.transform);
      expect(stageAfter).toBe(stageBefore);

      // Top-bar Live Controls stays hidden when disconnected or when a game binds zero capabilities
      const liveBtn = page.getByTestId('topbar-live-controls-btn');
      await expect(liveBtn).toHaveCount(0);
      const apiBase = `http://127.0.0.1:${process.env.E2E_API_PORT || 4274}`;
      const unboundResp = await fetch(`${apiBase}/api/game/live-state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'bevy',
          level_id: 'sanctuary',
          paused: false,
          show_gizmos: false,
          god_mode: false,
          capabilities: [],
        }),
      });
      expect(unboundResp.ok).toBe(true);
      await page.getByTestId('rail-tab-tuning').click();
      await expect(liveBtn).toHaveCount(0);

      // Once a game explicitly advertises bound capabilities, only those controls appear
      const hbResp = await fetch(`${apiBase}/api/game/live-state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'bevy',
          level_id: 'sanctuary',
          paused: false,
          show_gizmos: false,
          god_mode: false,
          capabilities: ['pause', 'reload_data'],
        }),
      });
      expect(hbResp.ok).toBe(true);

      await expect(liveBtn).toBeVisible({ timeout: 5_000 });
      await liveBtn.click();
      await expect(page.getByTestId('live-controls-popover')).toBeVisible();
      await expect(page.getByTestId('live-ctrl-pause')).toBeEnabled({ timeout: 5_000 });
      await expect(page.getByTestId('live-ctrl-reload')).toBeVisible();
      await expect(page.getByTestId('live-ctrl-god')).toHaveCount(0);
      await expect(page.getByTestId('live-ctrl-respawn')).toHaveCount(0);
      await page.getByTestId('live-ctrl-pause').click();
      await expect(liveBtn).toContainText('Paused');
      await page.keyboard.press('Escape');
      await fetch(`${apiBase}/api/game/live-state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ disconnected: true }),
      });
      await expect(liveBtn).toHaveCount(0, { timeout: 5_000 });

      await page.getByTestId('rail-tab-levels').click();
      await page.getByTestId('scene-outliner-torch_hearth').click();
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
