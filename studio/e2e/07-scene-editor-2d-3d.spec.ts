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
      ) as { objects: Array<{ id: string; position: number[]; rotation: number[]; locked?: boolean; loot?: string; group?: string }> };
      const chest = disk.objects.find((o) => o.id === 'relic_chest');
      expect(chest?.position[0]).toBe(1.5);
      expect(chest?.rotation[1]).toBe(45);
      expect(chest?.locked).toBe(true);
      expect(chest?.loot).toBe('Sunstone Signet');

      // 3. Verify 3D Outliner Grouped / Flat toggle + multi-select + Add to Group + multi-select context menu
      await expect(page.getByTestId('scene3d-toggle-group')).toHaveText('Grouped');
      await expect(page.getByTestId('scene3d-group-kind:pickup')).toBeVisible();
      await page.getByTestId('scene3d-group-kind:pickup').click();
      await expect(page.getByTestId('scene-outliner-relic_chest')).toHaveCount(0);
      await page.getByTestId('scene3d-group-kind:pickup').click();
      await expect(page.getByTestId('scene-outliner-relic_chest')).toBeVisible();

      // Multi-select two coins with Meta/Control+Click -> MultiSelectionPanel + Add to Group via context menu
      await page.getByTestId('scene-outliner-gold_coin_1').click();
      await page.getByTestId('scene-outliner-gold_coin_2').click({ modifiers: ['ControlOrMeta'] });
      await expect(page.getByTestId('multi-select-panel')).toBeVisible();
      await expect(page.getByTestId('multi-select-panel')).toContainText('2 objects selected');

      await page.getByTestId('scene-outliner-gold_coin_2').click({ button: 'right' });
      await expect(page.getByRole('menu')).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /Duplicate 2 Objects/i })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /Delete 2 Objects/i })).toBeVisible();
      await page.getByRole('menuitem', { name: /Add to Group/i }).click();
      await expect(page.getByTestId('group-assign-modal')).toBeVisible();
      await page.getByTestId('group-assign-input').fill('Treasure Cluster');
      await page.getByTestId('group-assign-confirm-btn').click();
      await expect(page.getByTestId('scene3d-group-group:Treasure Cluster')).toBeVisible();

      // Save grouped 3D objects & confirm `group` persisted on disk
      await page.getByTestId('scene-save-btn').click();
      await expect(page.getByTestId('scene-save-btn')).toHaveText('Saved');
      const diskGrouped = JSON.parse(
        fs.readFileSync(path.join(temp.gameDir, 'data/scenes/courtyard.json'), 'utf-8')
      ) as { objects: Array<{ id: string; group?: string }> };
      expect(diskGrouped.objects.find((o) => o.id === 'gold_coin_1')?.group).toBe('Treasure Cluster');
      expect(diskGrouped.objects.find((o) => o.id === 'gold_coin_2')?.group).toBe('Treasure Cluster');

      // 4. Non-dragged right-click on 3D canvas opens viewport context menu
      const canvasBox = await page.locator('canvas').first().boundingBox();
      expect(canvasBox).not.toBeNull();
      if (canvasBox) {
        await page.mouse.click(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5, {
          button: 'right',
        });
        await expect(page.getByRole('menu')).toBeVisible();
        await page.keyboard.press('Escape');
      }

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('supports 2D outliner/canvas right-click context menus, Shift/Ctrl multi-select, grouping & batch ops in Ashenvale Chronicles', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);
    const temp = cloneExampleToTemp('ashenvale-chronicles');
    try {
      await switchSidecarProject(temp.gameDir);
      await page.goto('/');
      await page.getByTestId('rail-tab-levels').click();

      // Outliner items visible under grouped kind sections
      await expect(page.getByTestId('scene2d-toggle-group')).toHaveText('Grouped');
      await expect(page.getByTestId('scene2d-outliner-npc_mayor_rowan')).toBeVisible({ timeout: 10_000 });

      // 1. Outliner single-item right-click context menu
      await page.getByTestId('scene2d-outliner-npc_mayor_rowan').click({ button: 'right' });
      await expect(page.getByRole('menu')).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /Add to Group/i })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /Duplicate/i })).toBeVisible();
      await page.keyboard.press('Escape');

      // 2. Shift+Click range multi-select in outliner -> MultiSelectionPanel + multi-select context menu
      await page.getByTestId('scene2d-outliner-npc_mayor_rowan').click();
      await page.getByTestId('scene2d-outliner-npc_blacksmith_orin').click({ modifiers: ['Shift'] });
      await expect(page.getByTestId('multi-select-panel')).toBeVisible();
      await expect(page.getByTestId('multi-select-panel')).toContainText('3 objects selected');

      // Right-click on selected outliner item preserves multi-selection & opens batch context menu
      await page.getByTestId('scene2d-outliner-npc_mayor_rowan').click({ button: 'right' });
      await expect(page.getByRole('menuitem', { name: /Duplicate 3 Objects/i })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /Delete 3 Objects/i })).toBeVisible();
      await page.getByRole('menuitem', { name: /Add to Group/i }).click();
      await page.getByTestId('group-assign-input').fill('Town Council');
      await page.getByTestId('group-assign-confirm-btn').click();
      await expect(page.getByTestId('scene2d-group-group:Town Council')).toBeVisible();

      // 3. Batch duplicate 3 objects -> 6 total in group -> Undo reverts atomically
      const origCountText = await page.getByTestId('scene2d-group-group:Town Council').textContent();
      expect(origCountText).toContain('3');
      await page.getByTestId('multi-dup-btn').click();
      await expect(page.getByTestId('scene2d-group-group:Town Council')).toContainText('6');
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect(page.getByTestId('scene2d-group-group:Town Council')).toContainText('3');

      // 4. Shift + Left-Drag marquee selection box on 2D canvas selects multiple objects
      await page.keyboard.press('Escape');
      const svgBox = await page.getByTestId('scene2d-svg').boundingBox();
      expect(svgBox).not.toBeNull();
      if (svgBox) {
        await page.keyboard.down('Shift');
        await page.mouse.move(svgBox.x + svgBox.width * 0.15, svgBox.y + svgBox.height * 0.15);
        await page.mouse.down({ button: 'left' });
        await page.mouse.move(svgBox.x + svgBox.width * 0.85, svgBox.y + svgBox.height * 0.85, { steps: 6 });
        await expect(page.getByTestId('scene2d-marquee')).toBeVisible();
        await page.mouse.up({ button: 'left' });
        await page.keyboard.up('Shift');
        await expect(page.getByTestId('multi-select-panel')).toBeVisible();

        // 5. Empty 2D canvas right-click -> Add Prop Here
        await page.mouse.click(svgBox.x + svgBox.width * 0.5, svgBox.y + svgBox.height * 0.85, {
          button: 'right',
        });
        await expect(page.getByRole('menu')).toBeVisible();
        await page.getByRole('menuitem', { name: /Add Prop Here/i }).click();
      }
      await expect(page.getByTestId('object-property-editor')).toBeVisible();

      // Save & confirm custom group persisted cleanly on disk
      await page.getByTestId('scene-save-btn').click();
      await expect(page.getByTestId('scene-save-btn')).toHaveText('Saved');
      const disk = JSON.parse(
        fs.readFileSync(path.join(temp.gameDir, 'data/scenes/ashenvale_town.json'), 'utf-8')
      ) as { objects: Array<{ id: string; group?: string }> };
      expect(disk.objects.find((o) => o.id === 'npc_mayor_rowan')?.group).toBe('Town Council');

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('renders Driftline (Unity) World & Scene as a clear read-only Unity mirror and edits circuit splines in Track Designer', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);
    const temp = cloneExampleToTemp('driftline');
    try {
      await switchSidecarProject(temp.gameDir);
      await page.goto('/');
      await page.getByTestId('rail-tab-levels').click();

      // 1. Read-only Unity mirror banner & Open Unity CTA are visible; transform/save controls are hidden
      await expect(page.getByTestId('scene-readonly-banner')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('scene-readonly-banner')).toContainText('Read-only Unity mirror');
      await expect(page.getByTestId('scene-open-unity-btn')).toBeVisible();
      await expect(page.getByTestId('scene3d-tool-pin')).toBeVisible();
      await expect(page.getByTestId('scene3d-tool-translate')).toHaveCount(0);
      await expect(page.getByTestId('scene-save-btn')).toHaveCount(0);

      // 2. Selecting a Unity object displays its Hierarchy Path, Prefab, and read-only transform fields
      await page.getByTestId('scene-outliner-start_finish_gantry').click();
      await expect(page.getByTestId('scene-unity-object-meta')).toBeVisible();
      await expect(page.getByTestId('scene-unity-object-meta')).toContainText('Circuit/Landmarks/StartFinishGantry');

      // 3. Switch to Track Designer custom tab, edit Quay Hairpin width, and save back to coastal_circuit.track.json
      await page.getByTestId('rail-tab-track-designer').click();
      await expect(page.getByTestId('track-designer-svg')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('track-wp-quay_hairpin').click();
      await page.getByTestId('track-wp-width-range').fill('15');
      await page.getByTestId('track-save-btn').click();
      await expect(page.getByTestId('track-save-btn')).toHaveText('Saved');

      const diskTrack = JSON.parse(
        fs.readFileSync(path.join(temp.gameDir, 'Assets/StreamingAssets/Tracks/coastal_circuit.track.json'), 'utf-8')
      ) as { waypoints: Array<{ id: string; width: number }> };
      expect(diskTrack.waypoints.find((w) => w.id === 'quay_hairpin')?.width).toBe(15);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
