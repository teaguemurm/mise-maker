import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Assets sorting, grouping & git-changed tracking', () => {
  test('sorts by date/name/type, groups via UI & multi-select, and syncs MCP asset_groups + review_mark_addressed', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    const watcher = attachErrorWatchers(page);

    try {
      // Initialize git in the temp clone so pre-existing pack assets are committed and a new file is untracked
      execFileSync('git', ['init'], { cwd: temp.gameDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'e2e@mise.local'], { cwd: temp.gameDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Mise E2E'], { cwd: temp.gameDir, stdio: 'ignore' });
      execFileSync('git', ['add', '.'], { cwd: temp.gameDir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'baseline'], { cwd: temp.gameDir, stdio: 'ignore' });

      // Set older mtime on existing assets so our new asset clearly sorts first by Date Modified
      const oldTime = new Date(Date.now() - 3_600_000);
      const jumpOgg = path.join(temp.gameDir, 'assets', 'audio', 'jump.ogg');
      if (fs.existsSync(jumpOgg)) {
        fs.utimesSync(jumpOgg, oldTime, oldTime);
      }

      // Add a brand-new canonical SFX file directly under assets/audio/
      const newWavRel = 'audio/rifle_shot_e2e.wav';
      const newWavPath = path.join(temp.gameDir, 'assets', newWavRel);
      fs.mkdirSync(path.dirname(newWavPath), { recursive: true });
      fs.writeFileSync(newWavPath, Buffer.from('RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00D\xac\x00\x00\x88X\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00'));

      await switchSidecarProject(temp.gameDir);
      await page.goto('/');
      await page.getByTestId('rail-tab-assets').click();

      const leftRail = page.getByTestId('assets-list-pane');

      // Git Changed chip appears for our new untracked file (and Date Modified puts it first)
      await expect(page.getByTestId('assets-git-filter-btn')).toBeVisible();
      await page.getByTestId('assets-git-filter-btn').click();
      await expect(leftRail.getByText(`assets/${newWavRel}`, { exact: true })).toBeVisible();
      await page.getByTestId('assets-git-filter-btn').click();

      // Select the new file and assign it to a new group "GunSFX" via VerdictPanel
      await leftRail.getByText(`assets/${newWavRel}`, { exact: true }).click();
      await page.getByTestId('verdict-new-group-btn').click();
      await page.getByTestId('verdict-new-group-input').fill('GunSFX');
      await page.getByTestId('verdict-new-group-save').click();

      await expect(page.getByTestId('assets-group-header-GunSFX')).toBeVisible();

      // Test sorting by Name & Date Modified
      await page.getByTestId('assets-sort-select').selectOption('name');
      await expect(page.getByTestId('assets-sort-dir-btn')).toHaveText('↑');
      await page.getByTestId('assets-sort-select').selectOption('date');
      await expect(page.getByTestId('assets-sort-dir-btn')).toHaveText('↓');

      // Test Group By switching (Folder -> Groups)
      await page.getByTestId('assets-groupby-select').selectOption('folder');
      await expect(page.getByTestId('assets-group-header-audio')).toBeVisible();
      await page.getByTestId('assets-groupby-select').selectOption('group');
      await expect(page.getByTestId('assets-group-header-GunSFX')).toBeVisible();

      // Call MCP asset_groups to assign audio/jump.ogg to GunSFX and review_mark_addressed on rifle_shot_e2e.wav
      const mcpAssign = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'asset_groups',
        arguments: {
          action: 'assign',
          keys: ['assets/audio/jump.ogg'],
          group: 'GunSFX',
        },
      });
      expect(JSON.parse(mcpAssign.content[0].text).groups.find((g: { name: string }) => g.name === 'GunSFX')?.count).toBe(2);

      const mcpAddr = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'assets',
          key: `assets/${newWavRel}`,
          summary: 'Added new rifle shot SFX.',
        },
      });
      expect(JSON.parse(mcpAddr.content[0].text).updated.status).toBe('re-review');

      // UI reflects live SSE updates (GunSFX count = 2, To Verify filter includes rifle_shot_e2e.wav)
      await expect(page.getByTestId('assets-group-header-GunSFX')).toContainText('(2)');
      await page.getByTestId('assets-filter-re-review').click();
      await expect(leftRail.getByText(`assets/${newWavRel}`, { exact: true })).toBeVisible();

      // Reset filter and test multi-select bulk grouping via Select mode
      await page.getByTestId('assets-filter-all').click();
      await page.getByTestId('assets-select-mode-btn').click();
      const firstCheck = leftRail.locator('input[type="checkbox"]').first();
      await firstCheck.check();
      await page.getByTestId('assets-bulk-new-group-btn').click();
      await page.getByTestId('assets-group-modal-input').fill('Featured');
      await page.getByTestId('assets-group-modal-save').click();
      await expect(page.getByTestId('assets-group-header-Featured')).toBeVisible();

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
