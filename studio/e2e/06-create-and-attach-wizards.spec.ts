import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { attachErrorWatchers, switchSidecarProject, TOOL_ROOT } from './fixtures.ts';

test.describe('Create New Game & Attach Existing Project Wizards', () => {
  test('creates a new Phaser project with MCP docs and attaches an existing folder non-destructively', async ({
    page,
  }) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-maker-pw-wizards-'));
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
      // Stack-first Step 1: no Genre grid, 5 flagship stacks (including Unity) + Custom with Best for hints
      await expect(page.getByText('Genre & Perspective')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /TypeScript \+ Phaser/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /TypeScript \+ Three\.js/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /C# \+ MonoGame/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /Rust \+ Bevy/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /Unity \(C#\)/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /Other \/ Custom Stack/i })).toBeVisible();
      await expect(page.getByText(/Best for:/).first()).toBeVisible();
      await expect(page.locator('strong', { hasText: 'World & Scene' })).toBeVisible();

      // Verify switching stacks works cleanly and exposes aria-pressed before settling on Phaser
      const threeBtn = page.getByRole('button', { name: /TypeScript \+ Three\.js/i });
      const phaserBtn = page.getByRole('button', { name: /TypeScript \+ Phaser/i });
      await threeBtn.click();
      await expect(threeBtn).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: /C# \+ MonoGame/i }).click();
      await phaserBtn.click();
      await expect(phaserBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(threeBtn).toHaveAttribute('aria-pressed', 'false');

      // Verify Optional Starter Labs expose aria-pressed cleanly (then toggle back off to keep default Core-only test)
      await page.getByRole('button', { name: /Optional Starter Labs/i }).click();
      const narrOptBtn = page.getByTestId('new-game-modal').getByRole('button', { name: /Narrative Graph/i });
      await expect(narrOptBtn).toHaveAttribute('aria-pressed', 'false');
      await narrOptBtn.click();
      await expect(narrOptBtn).toHaveAttribute('aria-pressed', 'true');
      await narrOptBtn.click();
      await expect(narrOptBtn).toHaveAttribute('aria-pressed', 'false');

      await page
        .getByPlaceholder('e.g. Starlight Syndicate, Moss & Lantern, Orbital Salvage…')
        .fill('Nebula Drift');

      // Override parent directory to isolated temp dir so we never write outside /tmp
      await page.getByRole('button', { name: 'Edit folder' }).click();
      await page.getByLabel('Parent Directory').fill(newParentDir);

      // Step 1 -> Step 2 (per-modality sourcing without premature priority dropdowns) -> Step 3 -> Create
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByText('Default Visual Sourcing Priority')).toHaveCount(0);
      await expect(page.getByText('Default Audio Sourcing Priority')).toHaveCount(0);

      const visOpenBtn = page.getByTestId('sourcing-visual-allow_open_source');
      const audOpenBtn = page.getByTestId('sourcing-audio-allow_open_source');
      const visAiBtn = page.getByTestId('sourcing-visual-allow_ai_generation');
      const audAiBtn = page.getByTestId('sourcing-audio-allow_ai_generation');

      // Defaults: CC0 on for both, AI off for both
      await expect(visOpenBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(audOpenBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(visAiBtn).toHaveAttribute('aria-pressed', 'false');
      await expect(audAiBtn).toHaveAttribute('aria-pressed', 'false');

      // Non-binary: turn AI on for visuals while keeping CC0 on for visuals
      await visAiBtn.click();
      await expect(visOpenBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(visAiBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('sourcing-summary')).toContainText(
        'Visuals: Open-Source / CC0 + AI Generation · Audio: Open-Source / CC0'
      );

      // Turn CC0 off for visuals -> AI Visuals + CC0 Audio
      await visOpenBtn.click();
      await expect(visOpenBtn).toHaveAttribute('aria-pressed', 'false');
      await expect(audOpenBtn).toHaveAttribute('aria-pressed', 'true');
      await expect(audAiBtn).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('sourcing-summary')).toContainText(
        'Visuals: AI Generation · Audio: Open-Source / CC0'
      );

      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.getByRole('button', { name: 'Create Project & Generate Prompt' }).click();

      await expect(page.getByText('Created: Nebula Drift')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('new-game-handoff-mcp-panel')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Copy Kickoff Prompt' })).toBeVisible();

      // Verify scaffolded files on disk include MCP + tabMeta.mcp rules and mixed pipeline.config.json
      const createdDir = path.join(newParentDir, 'nebula-drift');
      expect(fs.existsSync(path.join(createdDir, 'studio.config.json'))).toBe(true);
      const agentsMd = fs.readFileSync(path.join(createdDir, 'AGENTS.md'), 'utf-8');
      expect(agentsMd).toContain('http://127.0.0.1:4174/mcp');
      expect(agentsMd).toContain('tabMeta.mcp');
      const pipelineCfg = JSON.parse(
        fs.readFileSync(path.join(createdDir, 'pipeline.config.json'), 'utf-8')
      );
      expect(pipelineCfg.sourcing.allow_open_source).toBe(true);
      expect(pipelineCfg.sourcing.allow_ai_generation).toBe(true);
      expect(pipelineCfg.sourcing.by_modality).toEqual({
        visual: { allow_open_source: false, allow_paid_packs: false, allow_ai_generation: true },
        audio: { allow_open_source: true, allow_paid_packs: false, allow_ai_generation: false },
      });
      expect(pipelineCfg.visual.default_tier).toBe('');
      expect(pipelineCfg.audio.default_tier).toBe('');
      expect(
        pipelineCfg.target_tiers.visual.find((t: { value: string }) => t.value === 'ai-generate-fast').enabled
      ).toBe(true);
      expect(
        pipelineCfg.target_tiers.visual.find((t: { value: string }) => t.value === 'tier0-opensource').enabled
      ).toBe(false);
      expect(
        pipelineCfg.target_tiers.audio.find((t: { value: string }) => t.value === 'tier0-opensource').enabled
      ).toBe(true);
      expect(
        pipelineCfg.target_tiers.audio.find((t: { value: string }) => t.value === 'ai-sfx').enabled
      ).toBe(false);

      // Project creation auto-switches Studio & MCP to the new game
      await expect(page.getByRole('button', { name: /Active in Studio/i })).toBeVisible({ timeout: 10_000 });
      await page.getByRole('button', { name: /Open Nebula Drift|Done/i }).click();
      await expect(page.getByTestId('rail-tab-assets')).toBeVisible();
      // Verify Settings -> Assets & Sourcing reflects the mixed toggles cleanly
      await page.getByTestId('rail-tab-pipeline').click();
      await page.getByRole('button', { name: 'Assets & Sourcing' }).click();
      await expect(page.getByTestId('settings-sourcing-visual-allow_ai_generation')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('settings-sourcing-visual-allow_open_source')).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('settings-sourcing-audio-allow_open_source')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('settings-sourcing-audio-allow_ai_generation')).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('settings-sourcing-summary')).toContainText(
        'Visuals: AI Generation · Audio: Open-Source / CC0'
      );
      // Verify Tuning tab renders empty state cleanly with zero React hooks crash
      await page.getByTestId('rail-tab-tuning').click();
      await expect(page.getByText(/No data files found under/i)).toBeVisible();
      await page.getByTestId('rail-tab-assets').click();
      // New games default cleanly to the 6 Core Workspaces only (no Genre Labs enabled by default)
      await expect(page.getByTestId('rail-tab-tuning')).toBeVisible();
      await expect(page.getByTestId('rail-tab-levels')).toBeVisible();
      await expect(page.getByTestId('rail-tab-captures')).toBeVisible();
      await expect(page.getByTestId('rail-tab-performance')).toBeVisible();
      await expect(page.getByTestId('rail-tab-balance')).toHaveCount(0);
      await expect(page.getByTestId('rail-tab-simulations')).toHaveCount(0);

      // 2. Open Attach Existing Project from the Project Switcher dropdown and pick folder via Browse…
      await page.route('**/api/system/pick-directory', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, path: existingDir, cancelled: false }),
        });
      });

      await page.getByRole('button', { name: /Nebula Drift/i }).first().click();
      await page.getByRole('button', { name: /Attach Existing Folder/i }).click();
      await expect(page.getByText('Attach Existing Game Folder')).toBeVisible();

      await page.getByRole('button', { name: 'Browse…' }).first().click();

      await expect(page.getByRole('button', { name: 'Attach & Get Integration Prompt' })).toBeVisible();
      await page.getByRole('button', { name: 'Attach & Get Integration Prompt' }).click();

      await expect(page.getByRole('button', { name: 'Copy Integration Prompt' })).toBeVisible({
        timeout: 10_000,
      });
      await expect(page.getByTestId('attach-handoff-mcp-panel')).toBeVisible();

      // Verify non-destructive CLAUDE.md preservation + docs/MISE_MAKER.md MCP guidance
      const claudeAfter = fs.readFileSync(path.join(existingDir, 'CLAUDE.md'), 'utf-8');
      expect(claudeAfter).toContain('# Existing Custom Rules');
      expect(claudeAfter).toContain('docs/MISE_MAKER.md');
      const miseDoc = fs.readFileSync(path.join(existingDir, 'docs', 'MISE_MAKER.md'), 'utf-8');
      expect(miseDoc).toContain('http://127.0.0.1:4174/mcp');
      expect(miseDoc).toContain('tabMeta.mcp');

      await page.getByRole('button', { name: /Open Project in Studio/i }).click();

      // Verify hiding/showing bundled demo games in the Project Switcher dropdown persists across reload
      await page.getByTestId('project-switcher-trigger').click();
      const switcherPopover = page.getByTestId('project-switcher-popover');
      await expect(switcherPopover).toBeVisible();
      await expect(switcherPopover.getByText(/Bundled demos \(\d+\)/)).toBeVisible();
      await expect(switcherPopover.getByRole('button', { name: /^Cinder Hop/i })).toBeVisible();

      await page.getByTestId('switcher-toggle-demos-btn').click();
      await expect(page.getByTestId('switcher-toggle-demos-btn')).toHaveAttribute('aria-pressed', 'true');
      await expect(switcherPopover.getByText(/Bundled demos/)).toHaveCount(0);
      await expect(switcherPopover.getByRole('button', { name: /Cinder Hop/i })).toHaveCount(0);
      await expect(switcherPopover.getByRole('button', { name: /^Legacy Game/i })).toBeVisible();
      await expect(switcherPopover.getByRole('button', { name: /^Nebula Drift/i })).toBeVisible();

      await page.reload();
      await page.getByTestId('project-switcher-trigger').click();
      await expect(page.getByTestId('switcher-toggle-demos-btn')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('project-switcher-popover').getByText(/Bundled demos/)).toHaveCount(0);

      await page.getByTestId('switcher-toggle-demos-btn').click();
      await expect(page.getByTestId('switcher-toggle-demos-btn')).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('project-switcher-popover').getByText(/Bundled demos \(\d+\)/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 3. Remove active attached project via Project Switcher (keep files on disk) -> returns to Welcome Launcher
      await page.getByRole('button', { name: /Legacy Game/i }).first().click();
      await page.getByRole('button', { name: 'Remove Legacy Game' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.getByRole('button', { name: 'Remove Project' }).click();

      await expect(page.getByTestId('welcome-screen')).toBeVisible({ timeout: 10_000 });
      expect(fs.existsSync(path.join(existingDir, 'studio.config.json'))).toBe(true);
      await expect(page.getByRole('button', { name: 'Remove Legacy Game' })).toHaveCount(0);

      // 4. Remove created project from Welcome Launcher with "Also delete studio.config.json"
      await page.getByRole('button', { name: 'Remove Nebula Drift' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Remove & Delete Config' }).click();

      await expect(page.getByRole('button', { name: 'Remove Nebula Drift' })).toHaveCount(0);
      expect(fs.existsSync(path.join(createdDir, 'studio.config.json'))).toBe(false);
      expect(fs.existsSync(path.join(createdDir, 'AGENTS.md'))).toBe(true);

      watcher.assertClean();
    } finally {
      await switchSidecarProject(path.join(TOOL_ROOT, 'examples', 'cinder-hop')).catch(() => {});
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('falls back to in-app folder and multi-file browser when native pickers return HTTP 501', async ({ page }) => {
    const watcher = attachErrorWatchers(page, {
      allowConsolePatterns: [/status of 501 \(Not Implemented\)/],
      allowApiPatterns: [/^501 POST \/api\/system\/pick-(?:directory|file)$/],
    });
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-e2e-inapp-browser-'));
    const existingDir = path.join(tmpRoot, 'portal-fallback-game');
    const zipsDir = path.join(tmpRoot, 'asset-packs');
    fs.mkdirSync(path.join(existingDir, 'assets'), { recursive: true });
    fs.mkdirSync(zipsDir, { recursive: true });
    fs.writeFileSync(
      path.join(existingDir, 'package.json'),
      JSON.stringify({ name: 'portal-fallback-game', dependencies: { phaser: '^3.80.0' } })
    );
    const zipPath = path.join(zipsDir, 'starter-sprites.zip');
    fs.writeFileSync(zipPath, 'PK\x03\x04dummy-zip');

    try {
      await switchSidecarProject(path.join(TOOL_ROOT, 'examples', 'cinder-hop'));
      await page.route('**/api/system/pick-directory', async (route) => {
        await route.fulfill({
          status: 501,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'No native Linux folder picker available.', code: 'NO_NATIVE_PICKER' }),
        });
      });
      await page.route('**/api/system/pick-file', async (route) => {
        await route.fulfill({
          status: 501,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'No native Linux file picker available.', code: 'NO_NATIVE_PICKER' }),
        });
      });

      await page.goto('/');
      await expect(page.getByTestId('rail-tab-assets')).toBeVisible();

      // 1. Open Attach Existing Game Folder and trigger in-app folder browser
      await page.getByTestId('project-switcher-trigger').click();
      await page.getByRole('button', { name: /Attach Existing Folder/i }).click();
      const attachModal = page.getByTestId('attach-project-modal');
      await expect(attachModal).toBeVisible();

      await attachModal.getByRole('button', { name: 'Browse…' }).first().click();
      const browserModal = page.getByTestId('in-app-file-browser-modal');
      await expect(browserModal).toBeVisible();

      // Pressing Escape closes ONLY the in-app file browser, NOT the Attach modal underneath
      await page.keyboard.press('Escape');
      await expect(browserModal).toHaveCount(0);
      await expect(attachModal).toBeVisible();

      // Re-open, navigate to temp dir via path bar, select folder, and confirm Attach inspects it
      await attachModal.getByRole('button', { name: 'Browse…' }).first().click();
      await expect(browserModal).toBeVisible();
      await browserModal.getByTestId('file-browser-path-input').fill(tmpRoot);
      await browserModal.getByRole('button', { name: 'Go', exact: true }).click();
      await expect(browserModal.getByTestId('file-browser-list').getByText('portal-fallback-game')).toBeVisible();
      await browserModal.getByTestId('file-browser-list').getByText('portal-fallback-game').click();
      await expect(browserModal.getByTestId('file-browser-confirm-btn')).toContainText('portal-fallback-game');
      await browserModal.getByTestId('file-browser-confirm-btn').click();
      await expect(browserModal).toHaveCount(0);
      await expect(attachModal.getByRole('button', { name: 'Attach & Get Integration Prompt' })).toBeVisible();

      // Close Attach modal cleanly
      await page.keyboard.press('Escape');
      await expect(attachModal).toHaveCount(0);

      // 2. Open New Game modal and test multi-file .zip picker fallback
      await page.getByTestId('project-switcher-trigger').click();
      await page.getByRole('button', { name: /\+ New Game/i }).click();
      const newGameModal = page.getByTestId('new-game-modal');
      await expect(newGameModal).toBeVisible();

      // Fill required title on step 1 and advance to the step containing the zip picker button
      await newGameModal
        .getByPlaceholder('e.g. Starlight Syndicate, Moss & Lantern, Orbital Salvage…')
        .fill('Portal Test Game');
      const chooseZipBtn = newGameModal.getByTestId('new-game-choose-zip-btn');
      if (!(await chooseZipBtn.isVisible().catch(() => false))) {
        await newGameModal.getByRole('button', { name: 'Next', exact: true }).click();
      }
      if (!(await chooseZipBtn.isVisible().catch(() => false))) {
        await newGameModal.getByRole('button', { name: 'Next', exact: true }).click();
      }
      await expect(chooseZipBtn).toBeVisible();
      await chooseZipBtn.click();

      await expect(browserModal).toBeVisible();
      await browserModal.getByTestId('file-browser-path-input').fill(zipsDir);
      await browserModal.getByRole('button', { name: 'Go', exact: true }).click();
      await expect(browserModal.getByTestId('file-browser-list').getByText('starter-sprites.zip')).toBeVisible();
      await browserModal.getByTestId('file-browser-list').getByText('starter-sprites.zip').click();
      await expect(browserModal.getByTestId('file-browser-confirm-btn')).toContainText('Select 1 File');
      await browserModal.getByTestId('file-browser-confirm-btn').click();
      await expect(browserModal).toHaveCount(0);
      await expect(newGameModal.getByText('starter-sprites.zip')).toBeVisible();

      watcher.assertClean();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('stays on Step 4 after creating from Welcome Launcher with an active project and allows re-copying in Settings', async ({
    page,
  }) => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-maker-pw-launcher-create-'));
    const newParentDir = path.join(tmpRoot, 'games');
    fs.mkdirSync(newParentDir, { recursive: true });
    const createdDir = path.join(newParentDir, 'lantern-echo');

    try {
      await switchSidecarProject(path.join(TOOL_ROOT, 'examples', 'cinder-hop'));
      const watcher = attachErrorWatchers(page);

      await page.goto('/');
      await expect(page.getByTestId('rail-tab-assets')).toBeVisible();

      // Return to Welcome Launcher / Dashboard while cinder-hop is still active
      await page.getByTestId('project-switcher-trigger').click();
      await page.getByRole('button', { name: /All Projects|Launcher|Dashboard/i }).click();
      await expect(page.getByTestId('welcome-screen')).toBeVisible();

      // Cancel from Step 1 should return to Welcome Launcher, not cinder-hop
      await page.getByRole('button', { name: /\+ Create New Game/i }).click();
      await expect(page.getByTestId('new-game-modal')).toBeVisible();
      await page.getByRole('button', { name: /← Dashboard|← Back to Setup/i }).click();
      await expect(page.getByTestId('welcome-screen')).toBeVisible();

      // Re-open inline wizard, create project, and assert Step 4 stays mounted without resetting to Step 1
      await page.getByRole('button', { name: /\+ Create New Game/i }).click();
      await expect(page.getByText('Start a New Game Project')).toBeVisible();
      await page
        .getByPlaceholder('e.g. Starlight Syndicate, Moss & Lantern, Orbital Salvage…')
        .fill('Lantern Echo');
      await page.getByRole('button', { name: 'Edit folder' }).click();
      await page.getByLabel('Parent Directory').fill(newParentDir);

      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.getByRole('button', { name: 'Create Project & Generate Prompt' }).click();

      await expect(page.getByText('Created: Lantern Echo')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole('button', { name: 'Copy Kickoff Prompt' })).toBeVisible();
      await expect(page.getByText('Start a New Game Project')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Active in Studio/i })).toBeVisible({ timeout: 10_000 });

      // Wait briefly to confirm SSE project_switched does not remount the modal
      await page.waitForTimeout(400);
      await expect(page.getByText('Created: Lantern Echo')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Copy Kickoff Prompt' })).toBeVisible();

      // Open project and verify Settings -> Studio & Agent exposes saved setup prompt
      await page.getByRole('button', { name: /Open Lantern Echo|Done/i }).click();
      await page.getByTestId('rail-tab-pipeline').click();
      const promptCard = page.getByTestId('settings-setup-prompt-card');
      await expect(promptCard).toBeVisible();
      await expect(promptCard.getByText('Saved in .mise-maker/setup-prompt.md')).toBeVisible();
      await expect(page.getByTestId('settings-copy-setup-prompt-btn')).toBeVisible();
      await promptCard.getByRole('button', { name: /View or edit prompt before copying/i }).click();
      await expect(page.getByTestId('settings-setup-prompt-textarea')).toHaveValue(/# New Game Kickoff: Lantern Echo/);

      // Remove saved file and verify reconstructed fallback works after reload
      fs.unlinkSync(path.join(createdDir, '.mise-maker', 'setup-prompt.md'));
      await page.reload();
      await page.getByTestId('rail-tab-pipeline').click();
      await expect(page.getByTestId('settings-setup-prompt-card').getByText('Reconstructed from project config')).toBeVisible();
      await page
        .getByTestId('settings-setup-prompt-card')
        .getByRole('button', { name: /View or edit prompt before copying/i })
        .click();
      await expect(page.getByTestId('settings-setup-prompt-textarea')).toHaveValue(/# New Game Kickoff: Lantern Echo/);

      watcher.assertClean();
    } finally {
      await switchSidecarProject(path.join(TOOL_ROOT, 'examples', 'cinder-hop')).catch(() => {});
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
