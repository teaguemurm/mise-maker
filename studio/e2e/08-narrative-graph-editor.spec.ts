import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Blueprint-Style Narrative Graph & Raw Data Editing', () => {
  test('edits nodes, wires via drag/right-click, syncs Raw Data, saves cleanly, and reconciles LLM edits via sidecar layout', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page);
    const temp = cloneExampleToTemp('lantern-ward');
    try {
      await switchSidecarProject(temp.gameDir);
      await page.goto('/');

      // Open Narrative Graph tab
      await page.getByTestId('rail-tab-narrative').click();
      await expect(page.getByTestId('narrative-graph-canvas')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('narr-node-greeting')).toBeVisible();

      // 1. Right-click empty canvas (bottom-left open area) to add a new dialogue node
      const canvas = page.getByTestId('narrative-graph-canvas');
      const box = await canvas.boundingBox();
      expect(box).toBeTruthy();
      await page.mouse.click(box!.x + 64, box!.y + box!.height - 72, {
        button: 'right',
      });
      await page.getByRole('menuitem', { name: 'Add Dialogue Node Here' }).click();

      // New node should be created and selected in inspector
      await expect(page.getByTestId('narr-input-id')).toHaveValue('node');
      await page.getByTestId('narr-input-id').fill('secret_cellar');
      await page.getByTestId('narr-btn-rename').click();
      await expect(page.getByTestId('narr-node-secret_cellar')).toBeVisible();
      await page.getByTestId('narr-input-text').fill('A damp stone stair descends beneath the bar.');
      await page.getByTestId('narr-input-end').check();

      // 2. Drag wire from quiet_hint's linear Next pin onto secret_cellar's input pin
      const srcPin = page.getByTestId('narr-pin-out-quiet_hint-next');
      const dstPin = page.getByTestId('narr-pin-in-secret_cellar');
      const srcBox = await srcPin.boundingBox();
      const dstBox = await dstPin.boundingBox();
      expect(srcBox && dstBox).toBeTruthy();
      await page.mouse.move(srcBox!.x + srcBox!.width / 2, srcBox!.y + srcBox!.height / 2);
      await page.mouse.down();
      await page.mouse.move(dstBox!.x + dstBox!.width / 2, dstBox!.y + dstBox!.height / 2, {
        steps: 8,
      });
      await page.mouse.up();

      // Verify wire created
      const newEdge = page.getByTestId('narr-edge-quiet_hint::next->secret_cellar');
      await expect(newEdge).toBeVisible();

      // 3. Right-click edge -> Insert Node Between
      await newEdge.click({ button: 'right', force: true });
      await page.getByRole('menuitem', { name: 'Insert Node Between' }).click();
      await expect(page.getByTestId('narr-node-quiet_hint_beat')).toBeVisible();

      // 4. Switch to Raw Data mode, edit text directly, confirm live sync back to Flow Graph
      await page.getByTestId('narr-mode-raw').click();
      const rawEditor = page.getByTestId('narr-raw-editor');
      await expect(rawEditor).toBeVisible();
      const rawVal = await rawEditor.inputValue();
      expect(rawVal).toContain('secret_cellar');
      expect(rawVal).toContain('quiet_hint_beat');

      const editedRaw = rawVal.replace(
        'A damp stone stair descends beneath the bar.',
        'A damp stone stair descends beneath the tavern hearth.'
      );
      await rawEditor.fill(editedRaw);
      await expect(page.getByTestId('narr-raw-error')).toHaveCount(0);

      // Switch back to Flow Graph and Save
      await page.getByTestId('narr-mode-graph').click();
      await expect(page.getByTestId('narr-save-btn')).toHaveText('Save *');
      await page.getByTestId('narr-save-btn').click();
      await expect(page.getByTestId('narr-save-btn')).toHaveText('Saved');

      // 5. Verify clean JSON on disk (zero _layout pollution) + sidecar layout file persisted
      const innPath = path.join(temp.gameDir, 'data/dialogue/innkeeper.json');
      const disk = JSON.parse(fs.readFileSync(innPath, 'utf-8')) as {
        _layout?: unknown;
        nodes: Array<{ id: string; text: string; next?: string; end?: boolean }>;
      };
      expect(disk._layout).toBeUndefined();
      const secretNode = disk.nodes.find((n) => n.id === 'secret_cellar');
      expect(secretNode?.text).toBe('A damp stone stair descends beneath the tavern hearth.');
      expect(secretNode?.end).toBe(true);
      const beatNode = disk.nodes.find((n) => n.id === 'quiet_hint_beat');
      expect(beatNode?.next).toBe('secret_cellar');

      const layoutPath = path.join(temp.gameDir, '.mise-maker/narrative-layout.json');
      expect(fs.existsSync(layoutPath)).toBe(true);
      const layoutJson = JSON.parse(fs.readFileSync(layoutPath, 'utf-8')) as {
        files: Record<string, { nodes: Record<string, { x: number; y: number }> }>;
      };
      const savedGreetingPos = layoutJson.files['dialogue/innkeeper.json']?.nodes?.greeting;
      expect(savedGreetingPos).toBeTruthy();

      // 6. Simulate an external LLM edit adding a brand-new node directly to disk
      disk.nodes.push({
        id: 'llm_epilogue',
        speaker: 'Mara (Innkeeper)',
        text: 'May your lantern never gutter.',
        end: true,
      } as unknown as { id: string; text: string; end?: boolean });
      const beatDisk = disk.nodes.find((n) => n.id === 'secret_cellar')!;
      delete beatDisk.end;
      beatDisk.next = 'llm_epilogue';
      fs.writeFileSync(innPath, JSON.stringify(disk, null, 2) + '\n', 'utf-8');

      // Click Refresh -> existing nodes stay pinned while LLM node is auto-placed with banner
      await page.getByTestId('narr-btn-refresh').click();
      await expect(page.getByTestId('narr-node-llm_epilogue')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('narr-reconcile-banner')).toBeVisible();

      // 7. Quick-fix broken link & dead-end in crypt_seal.json
      await page.getByTestId('narr-file-quests/crypt_seal.json').click();
      await expect(page.getByTestId('narr-node-gate_opened')).toBeVisible();
      await page.getByTestId('narr-list-node-gate_opened').click();
      await page.getByTestId('narr-fix-broken-missing_boss_chamber').click();
      await expect(page.getByTestId('narr-node-missing_boss_chamber')).toBeVisible();

      // Undo should revert creating missing_boss_chamber
      await page.getByTestId('narr-btn-undo').click();
      await expect(page.getByTestId('narr-node-missing_boss_chamber')).toHaveCount(0);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('surfaces API load failures instead of No Branching Graph Files Found and recovers on Retry', async ({
    page,
  }) => {
    const watcher = attachErrorWatchers(page, {
      allowApiPatterns: [/500 GET \/api\/data\/all/],
      allowConsolePatterns: [/status of 500/],
    });
    const temp = cloneExampleToTemp('ashenvale-chronicles');
    try {
      await switchSidecarProject(temp.gameDir);
      await page.route('**/api/data/all', (route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Sidecar data listing unavailable' }),
        })
      );

      await page.goto('/');
      await page.getByTestId('rail-tab-narrative').click();

      await expect(page.getByText('Narrative & Dialogue Graph — Failed to Load Data Files')).toBeVisible();
      await expect(page.getByText(/Sidecar data listing unavailable/)).toBeVisible();
      await expect(page.getByText('No Branching Graph Files Found')).toHaveCount(0);

      await page.unroute('**/api/data/all');
      await page.getByTestId('lab-empty-retry-btn').click();

      await expect(page.getByTestId('narrative-graph-canvas')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('narr-node-warden_challenge')).toBeVisible();

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
