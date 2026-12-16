import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

function makeMinimalPng(width: number, height: number, fillByte: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  const ihdrCrc = Buffer.alloc(4, fillByte);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

function readPngDims(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test.describe('Manual Asset Override (in-place replace, destructive warnings, Unity guard & Undo)', () => {
  test('replaces same-size asset directly, warns on resized asset with Integration check, and restores cleanly on Undo', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    const watcher = attachErrorWatchers(page);

    try {
      // Commit baseline so git_changed is false on existing textures
      execFileSync('git', ['init'], { cwd: temp.gameDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'e2e@mise.local'], { cwd: temp.gameDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Mise E2E'], { cwd: temp.gameDir, stdio: 'ignore' });
      execFileSync('git', ['add', '.'], { cwd: temp.gameDir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'baseline'], { cwd: temp.gameDir, stdio: 'ignore' });

      const targetRel = 'textures/grass_tile.png';
      const targetFull = path.join(temp.gameDir, 'assets', targetRel);
      const dims = readPngDims(targetFull);
      const origBytes = fs.readFileSync(targetFull);

      await switchSidecarProject(temp.gameDir);
      await page.goto('/');
      await page.getByTestId('rail-tab-assets').click();

      const leftRail = page.getByTestId('assets-list-pane');
      await leftRail.getByText(`assets/${targetRel}`, { exact: true }).click();

      // 1. Safe same-dimension replacement completes immediately with zero dialog
      const sameSizePng = makeMinimalPng(dims.width, dims.height, 0x5a);
      await page.getByTestId('asset-replace-input').setInputFiles({
        name: 'custom_grass.png',
        mimeType: 'image/png',
        buffer: sameSizePng,
      });

      await expect(page.getByTestId('asset-replace-confirm-dialog')).toHaveCount(0);
      await expect(page.getByTestId('asset-replace-feedback')).toContainText('Replaced');
      await expect(page.getByTestId('asset-replace-queue-check-btn')).toBeVisible();
      await expect(page.getByTestId('asset-replace-undo-btn')).toBeVisible();
      expect(Buffer.compare(fs.readFileSync(targetFull), sameSizePng)).toBe(0);

      // Undo restores original bytes
      await page.getByTestId('asset-replace-undo-btn').click();
      await expect(page.getByTestId('asset-replace-feedback')).toContainText('Restored previous');
      expect(Buffer.compare(fs.readFileSync(targetFull), origBytes)).toBe(0);

      // 2. Resized replacement triggers destructive warning dialog with pre-checked Integration check
      const resizedPng = makeMinimalPng(dims.width * 2, dims.height * 2, 0x9c);
      await page.getByTestId('asset-replace-input').setInputFiles({
        name: 'grass_hd.png',
        mimeType: 'image/png',
        buffer: resizedPng,
      });

      const dialog = page.getByTestId('asset-replace-confirm-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('High risk');
      await expect(dialog).toContainText(`${dims.width}×${dims.height}`);
      await expect(page.getByTestId('asset-replace-queue-integration-checkbox')).toBeChecked();
      // File on disk must remain untouched until user confirms
      expect(Buffer.compare(fs.readFileSync(targetFull), origBytes)).toBe(0);

      await page.getByTestId('asset-replace-confirm-btn').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('asset-replace-feedback')).toContainText('Integration check queued for agent');
      expect(Buffer.compare(fs.readFileSync(targetFull), resizedPng)).toBe(0);

      // Verify Integration note landed in ledger while asset itself stayed approved
      const ledgerAfter = JSON.parse(
        fs.readFileSync(path.join(temp.gameDir, 'docs', 'review_ledger.json'), 'utf-8')
      ) as {
        assets: Record<string, { status: string; target_tier: string }>;
        general_notes: Array<{ category: string; note: string }>;
      };
      expect(ledgerAfter.assets[`assets/${targetRel}`]?.status).toBe('approved');
      expect(ledgerAfter.assets[`assets/${targetRel}`]?.target_tier).toBe('manual-provide');
      expect(
        ledgerAfter.general_notes.some(
          (n) => n.category === 'Integration' && n.note.includes('Do NOT regenerate, re-finish, or overwrite')
        )
      ).toBe(true);

      // Undo removes the auto-queued Integration note and restores original file
      await page.getByTestId('asset-replace-undo-btn').click();
      await expect(page.getByTestId('asset-replace-feedback')).toContainText('removed auto-queued Integration check');
      expect(Buffer.compare(fs.readFileSync(targetFull), origBytes)).toBe(0);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('enforces Unity safe-only guard in Driftline: disables Replace File on 3D .obj models, enables on audio', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('driftline');
    const watcher = attachErrorWatchers(page);

    try {
      await switchSidecarProject(temp.gameDir);
      await page.goto('/');
      await page.getByTestId('rail-tab-assets').click();

      const leftRail = page.getByTestId('assets-list-pane');

      // 3D .obj model in Unity is guarded
      await leftRail.getByText('assets/Art/Models/race.obj', { exact: true }).click();
      await expect(page.getByTestId('asset-replace-btn')).toBeDisabled();
      await expect(page.getByTestId('asset-unity-replace-hint')).toContainText('Unity 3D models');

      // Audio clip in Unity is enabled
      await leftRail.getByText('assets/Audio/boost_whoosh.ogg', { exact: true }).click();
      await expect(page.getByTestId('asset-replace-btn')).toBeEnabled();
      await expect(page.getByTestId('asset-unity-replace-hint')).toHaveCount(0);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
