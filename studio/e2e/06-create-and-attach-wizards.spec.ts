import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { attachErrorWatchers, switchSidecarProject, TOOL_ROOT } from './fixtures.ts';

test.describe('Create New Game & Attach Existing Project Wizards', () => {
  test('creates a new Phaser project with MCP docs and attaches an existing folder non-destructively', async ({
    page,
  }) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-pw-wizards-'));
    const newParentDir = path.join(tmpRoot, 'new-games');
    const existingDir = path.join(tmpRoot, 'legacy-game');
    fs.mkdirSync(newParentDir, { recursive: true });
    fs.mkdirSync(path.join(existingDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(existingDir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(existingDir, 'package.json'),
      JSON.stringify({ name: 'legacy-game', dependencies: { phaser: '^3.80.0' }, scripts: { dev: 'vite' } }),
      'utf-8'
    );
    fs.writeFileSync(path.join(existingDir, 'CLAUDE.md'), '# Existing Custom Rules\nKeep me intact.\n', 'utf-8');

    try {
      // Ensure sidecar points at a valid directory (never a prior test's cleaned temp dir)
      await switchSidecarProject(path.join(TOOL_ROOT, 'examples', 'cinder-hop'));
      const watcher = attachErrorWatchers(page);

      // 1. Open + Create New Game from Welcome Launcher (or top switcher if already active)
      await page.goto('/');
      const welcomeNewBtn = page.getByRole('button', { name: /\+ Create New Game/i });
      if (await welcomeNewBtn.isVisible().catch(() => false)) {
        await welcomeNewBtn.click();
      } else {
        await page.locator('header button').first().click();
        await page.getByRole('button', { name: /\+ New Game/i }).click();
      }

      await expect(page.getByText('Start a New Game Project')).toBeVisible();
      await page
        .getByPlaceholder('e.g. Starlight Syndicate, Moss & Lantern, Orbital Salvage…')
        .fill('Nebula Drift');

      // Override parent directory to isolated temp dir so we never write outside /tmp
      await page.getByRole('button', { name: 'Edit folder' }).click();
      await page.getByLabel('Parent Directory').fill(newParentDir);

      // Step 1 -> Step 2 -> Step 3 -> Create
      await page.getByRole('button', { name: 'Next →' }).click();
      await page.getByRole('button', { name: 'Next →' }).click();
      await page.getByRole('button', { name: 'Create Project & Generate Prompt' }).click();

      await expect(page.getByText('Created: Nebula Drift')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole('button', { name: 'Copy Kickoff Prompt' })).toBeVisible();

      // Verify scaffolded files on disk include MCP + tabMeta.mcp rules
      const createdDir = path.join(newParentDir, 'nebula-drift');
      expect(fs.existsSync(path.join(createdDir, 'studio.config.json'))).toBe(true);
      const agentsMd = fs.readFileSync(path.join(createdDir, 'AGENTS.md'), 'utf-8');
      expect(agentsMd).toContain('http://127.0.0.1:4174/mcp');
      expect(agentsMd).toContain('tabMeta.mcp');

      await page.getByRole('button', { name: /Switch Console to Nebula Drift/i }).click();
      await page.getByRole('button', { name: 'Done' }).click();
      await expect(page.getByTestId('rail-tab-assets')).toBeVisible();

      // 2. Open Attach Existing Project from the Project Switcher dropdown
      await page.getByRole('button', { name: /Nebula Drift/i }).first().click();
      await page.getByRole('button', { name: /Attach Existing Folder/i }).click();
      await expect(page.getByText('Attach Existing Game Folder')).toBeVisible();

      const folderInput = page.locator('form input[type="text"]').first();
      await folderInput.fill(existingDir);
      await page.getByRole('button', { name: 'Inspect' }).click();

      await expect(page.getByRole('button', { name: 'Attach & Get Integration Prompt' })).toBeVisible();
      await page.getByRole('button', { name: 'Attach & Get Integration Prompt' }).click();

      await expect(page.getByRole('button', { name: 'Copy Integration Prompt' })).toBeVisible({
        timeout: 10_000,
      });

      // Verify non-destructive CLAUDE.md preservation + docs/DIRECTOR_CONSOLE.md MCP guidance
      const claudeAfter = fs.readFileSync(path.join(existingDir, 'CLAUDE.md'), 'utf-8');
      expect(claudeAfter).toContain('# Existing Custom Rules');
      expect(claudeAfter).toContain('docs/DIRECTOR_CONSOLE.md');
      const directorDoc = fs.readFileSync(path.join(existingDir, 'docs', 'DIRECTOR_CONSOLE.md'), 'utf-8');
      expect(directorDoc).toContain('http://127.0.0.1:4174/mcp');
      expect(directorDoc).toContain('tabMeta.mcp');

      await page.getByRole('button', { name: /Open Project in Console/i }).click();
      watcher.assertClean();
    } finally {
      await switchSidecarProject(path.join(TOOL_ROOT, 'examples', 'cinder-hop')).catch(() => {});
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
