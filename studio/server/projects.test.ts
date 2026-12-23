import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildKickoffPrompt,
  createDefaultProjectRequest,
  slugifyProjectName,
} from '../src/shared/projectPresets.ts';
import type { PipelineConfig, StudioConfig } from '../src/shared/types.ts';
import { loadStudioContextForDir, tryResolveGameDir } from './config.ts';
import { auditProjectParity } from './sceneParity.ts';
import {
  attachExistingProject,
  browseFilesystem,
  createNewProject,
  discoverProjects,
  getProjectSetupPrompt,
  inspectExistingProject,
  pickDirectory,
  pickFile,
  recordProjectOpened,
  removeProjectFromConsole,
  resetBundledDemo,
  setProjectsHideDemos,
  SETUP_PROMPT_REL_PATH,
} from './projects.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('projectPresets', () => {
  it('slugifies titles cleanly with safe fallback', () => {
    assert.equal(slugifyProjectName('Starlight Syndicate!'), 'starlight-syndicate');
    assert.equal(slugifyProjectName('  Moss & Lantern 2D  '), 'moss-lantern-2d');
    assert.equal(slugifyProjectName('!!!'), 'new-game');
  });

  it('builds kickoff prompt with placeholder when pitch is empty and enforces disabled tabs & sourcing', () => {
    const req = createDefaultProjectRequest('/tmp/games');
    req.title = 'Orbital Deck';
    req.slug = 'orbital-deck';
    req.genre = 'strategy-puzzle';
    req.tabs = ['assets'];
    req.engine = 'web';
    req.dataFormat = 'json';
    req.sourcing.allow_ai_generation = false;
    req.sourcing.allow_paid_packs = false;
    req.pitch = '';

    const prompt = buildKickoffPrompt(req, {
      gameDir: '/tmp/games/orbital-deck',
      toolRoot: '/tmp/mise-maker',
    });

    assert.match(prompt, /\[DESCRIBE YOUR GAME HERE/);
    assert.match(prompt, /`\/tmp\/games\/orbital-deck`/);
    assert.match(prompt, /Disabled Built-In Labs.*`sprites`.*`combat`/);
    assert.match(prompt, /Do NOT Use:.*AI asset generation/);
    assert.match(prompt, /do NOT build a `data_codec` RON bridge/);
    assert.ok(!/antigravity/i.test(prompt), 'Kickoff prompt must be harness-agnostic');
    assert.ok(!/`read_file`/.test(prompt), 'Kickoff prompt must avoid AGY-specific tool names');
    assert.match(prompt, /CUSTOM_TABS\.md/);
  });

  it('embeds user pitch verbatim when provided', () => {
    const req = createDefaultProjectRequest('/tmp/games');
    req.title = 'Tidebreaker';
    req.slug = 'tidebreaker';
    req.pitch = 'A cozy lighthouse deckbuilder about guiding ships through fog.';

    const prompt = buildKickoffPrompt(req, {
      gameDir: '/tmp/games/tidebreaker',
      toolRoot: '/tmp/mise-maker',
    });

    assert.ok(prompt.includes('A cozy lighthouse deckbuilder about guiding ships through fog.'));
    assert.ok(!prompt.includes('[DESCRIBE YOUR GAME HERE'));
  });
});

describe('projects server module', () => {
  it('scaffolds a JSON strategy game with custom sourcing and rejects duplicates with 409', async () => {
    const root = makeTempDir('mise-maker-proj-test-');
    const regPath = path.join(root, 'projects.json');
    try {
      const req = createDefaultProjectRequest(root);
      req.title = 'Hex Harbor';
      req.slug = 'hex-harbor';
      req.parentDir = root;
      req.genre = 'strategy-puzzle';
      req.tabs = ['assets'];
      req.engine = 'web';
      req.dataFormat = 'json';
      req.sourcing.allow_ai_generation = false;
      req.sourcing.allow_open_source = true;
      req.visualStyle = 'stylized-2d';
      req.initGit = false;

      const res = await createNewProject(req, {
        toolRoot: path.join(root, 'mise-maker'),
        registryPath: regPath,
      });

      assert.equal(res.ok, true);
      assert.equal(res.project.project, 'hex-harbor');
      assert.equal(res.project.title, 'Hex Harbor');
      assert.equal(res.project.dataFormat, 'json');

      const studioCfg = JSON.parse(
        fs.readFileSync(path.join(res.project.gameDir, 'studio.config.json'), 'utf-8')
      ) as StudioConfig;
      assert.equal(studioCfg.genre, 'strategy-puzzle');
      assert.deepEqual(studioCfg.tabs, ['assets', 'tuning', 'captures', 'performance', 'pipeline']);
      assert.equal(studioCfg.codec, undefined);
      assert.deepEqual(studioCfg.commands?.play, ['npm', 'run', 'dev', '--', '--port', '5175']);

      const pipelineCfg = JSON.parse(
        fs.readFileSync(path.join(res.project.gameDir, 'pipeline.config.json'), 'utf-8')
      ) as PipelineConfig;
      assert.equal(pipelineCfg.sourcing.allow_ai_generation, false);
      assert.equal(pipelineCfg.sourcing.allow_open_source, true);
      assert.ok(fs.existsSync(path.join(res.project.gameDir, 'assets')));
      assert.ok(fs.existsSync(path.join(res.project.gameDir, 'docs', 'captures')));
      assert.ok(fs.existsSync(path.join(res.project.gameDir, '.gitignore')));

      // Duplicate creation must fail with 409 Conflict
      await assert.rejects(
        () =>
          createNewProject(req, {
            toolRoot: path.join(root, 'mise-maker'),
            registryPath: regPath,
          }),
        (err: unknown) => {
          return Boolean(err && typeof err === 'object' && (err as { statusCode?: number }).statusCode === 409);
        }
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('scaffolds a Bevy RON project with codec config and discovers sibling projects cleanly', async () => {
    const root = makeTempDir('dc-discover-test-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    fs.mkdirSync(fakeToolRoot, { recursive: true });

    try {
      const req1 = createDefaultProjectRequest(root);
      req1.title = 'Ember Spire';
      req1.slug = 'ember-spire';
      req1.parentDir = root;
      req1.genre = '2d-action-roguelike';
      req1.tabs = ['assets', 'sprites', 'levels', 'combat'];
      req1.engine = 'bevy';
      req1.dataFormat = 'ron';
      req1.initGit = false;

      const created1 = await createNewProject(req1, {
        toolRoot: fakeToolRoot,
        registryPath: regPath,
      });

      const studioCfg1 = JSON.parse(
        fs.readFileSync(path.join(created1.project.gameDir, 'studio.config.json'), 'utf-8')
      ) as StudioConfig;
      assert.equal(studioCfg1.dataFormat, 'ron');
      assert.equal(studioCfg1.codec?.bin, 'target/debug/data_codec');
      assert.ok(fs.existsSync(path.join(created1.project.gameDir, 'data')));

      const req2 = createDefaultProjectRequest(root);
      req2.title = 'Cloud Post';
      req2.slug = 'cloud-post';
      req2.parentDir = root;
      req2.genre = 'sim-sandbox';
      req2.tabs = ['assets'];
      req2.engine = 'custom';
      req2.initGit = false;

      const created2 = await createNewProject(req2, {
        toolRoot: fakeToolRoot,
        registryPath: regPath,
      });

      const discovered = discoverProjects(created1.project.gameDir, {
        toolRoot: fakeToolRoot,
        scanParentDir: root,
        registryPath: regPath,
      });

      assert.equal(discovered.projects.length, 2);
      assert.equal(discovered.projects[0].project, 'ember-spire');
      assert.equal(discovered.projects[0].active, true);
      assert.equal(discovered.projects[1].project, 'cloud-post');
      assert.equal(discovered.projects[1].active, false);
      assert.equal(discovered.projects[1].gameDir, created2.project.gameDir);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('supports Other custom choices plus reference links and attached files saved to docs/references/', async () => {
    const root = makeTempDir('dc-refs-test-');
    const regPath = path.join(root, 'projects.json');
    try {
      const req = createDefaultProjectRequest(root);
      req.title = 'Glass Harbor';
      req.slug = 'glass-harbor';
      req.parentDir = root;
      req.genre = 'other';
      req.customGenre = 'First-Person Detective';
      req.engine = 'custom';
      req.customEngine = 'Python + Pygame';
      req.visualStyle = 'other';
      req.customVisualStyle = '1-bit Obra Dinn dithering with amber highlights';
      req.audioScope = 'other';
      req.customAudioScope = 'Diegetic radio chatter + rain loops';
      req.milestone = 'other';
      req.customMilestone = 'Single interrogation room dialogue prototype';
      req.initGit = false;
      req.referenceLinks = [
        { id: 'r1', urlOrTitle: 'https://obradinn.com', note: '1-bit readability and stark contrast' },
        { id: 'r2', urlOrTitle: 'Case of the Golden Idol', note: 'Deduction board UX' },
      ];
      req.referenceFiles = [
        {
          name: 'moodboard palette.png',
          mimeType: 'image/png',
          dataBase64: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          note: 'Target amber/black palette',
        },
      ];

      const res = await createNewProject(req, {
        toolRoot: path.join(root, 'mise-maker'),
        registryPath: regPath,
      });

      const studioCfg = JSON.parse(
        fs.readFileSync(path.join(res.project.gameDir, 'studio.config.json'), 'utf-8')
      ) as StudioConfig;
      assert.equal(studioCfg.genre, 'first-person-detective');

      const pipelineCfg = JSON.parse(
        fs.readFileSync(path.join(res.project.gameDir, 'pipeline.config.json'), 'utf-8')
      ) as PipelineConfig;
      assert.equal(pipelineCfg.visual.style_prefix, '1-bit Obra Dinn dithering with amber highlights');

      const refImgPath = path.join(res.project.gameDir, 'docs', 'references', 'moodboard_palette.png');
      assert.ok(fs.existsSync(refImgPath));
      assert.ok(fs.statSync(refImgPath).size > 0);

      const refsMd = fs.readFileSync(path.join(res.project.gameDir, 'docs', 'REFERENCES.md'), 'utf-8');
      assert.match(refsMd, /https:\/\/obradinn\.com/);
      assert.match(refsMd, /Case of the Golden Idol/);
      assert.match(refsMd, /docs\/references\/moodboard_palette\.png/);

      assert.match(res.kickoffPrompt, /First-Person Detective/);
      assert.match(res.kickoffPrompt, /Python \+ Pygame/);
      assert.match(res.kickoffPrompt, /1-bit Obra Dinn dithering/);
      assert.match(res.kickoffPrompt, /Diegetic radio chatter/);
      assert.match(res.kickoffPrompt, /Single interrogation room dialogue prototype/);
      assert.match(res.kickoffPrompt, /## Reference Material & Inspirations/);
      assert.match(res.kickoffPrompt, /docs\/references\/moodboard_palette\.png/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('inspects and non-destructively attaches an existing game folder and discovers unattached siblings', () => {
    const root = makeTempDir('dc-attach-test-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    fs.mkdirSync(fakeToolRoot, { recursive: true });

    const existingGame = path.join(root, 'my-web-shooter');
    fs.mkdirSync(path.join(existingGame, 'assets', 'textures'), { recursive: true });
    fs.mkdirSync(path.join(existingGame, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(existingGame, 'package.json'),
      JSON.stringify({ name: 'my-web-shooter', scripts: { dev: 'vite' } }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(path.join(existingGame, 'assets', 'textures', 'hero.png'), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(existingGame, 'data', 'weapons.json'), '{"weapons": []}\n', 'utf-8');

    const activeGame = path.join(root, 'already-configured');
    fs.mkdirSync(activeGame, { recursive: true });
    fs.writeFileSync(
      path.join(activeGame, 'studio.config.json'),
      JSON.stringify({ project: 'already-configured', title: 'Already Configured' }),
      'utf-8'
    );

    try {
      const discovered = discoverProjects(activeGame, {
        toolRoot: fakeToolRoot,
        scanParentDir: root,
        registryPath: regPath,
      });
      assert.ok(discovered.unattachedSiblings?.some((s) => s.name === 'my-web-shooter' && s.detectedEngine === 'web'));

      const inspected = inspectExistingProject(existingGame, { toolRoot: fakeToolRoot });
      assert.equal(inspected.exists, true);
      assert.equal(inspected.isToolRoot, false);
      assert.equal(inspected.hasStudioConfig, false);
      assert.equal(inspected.detectedEngine, 'web');
      assert.equal(inspected.detectedDataFormat, 'json');
      assert.deepEqual(inspected.detectedPlayCmd, ['npm', 'run', 'dev']);
      assert.equal(inspected.counts.assetFiles, 1);
      assert.equal(inspected.counts.dataFiles, 1);

      const attached = attachExistingProject(
        {
          gameDir: existingGame,
          title: 'My Web Shooter',
          genre: '3d-action-rpg',
          engine: 'web',
          dataFormat: 'json',
          assetsDir: 'assets',
          dataDir: 'data',
          tabs: ['assets', 'tuning'],
          playCmd: ['npm', 'run', 'dev'],
          createPipelineConfig: true,
        },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );

      assert.equal(attached.ok, true);
      assert.ok(attached.createdFiles.includes('studio.config.json'));
      assert.ok(attached.createdFiles.includes('pipeline.config.json'));
      // Existing data file must remain completely untouched
      assert.equal(
        fs.readFileSync(path.join(existingGame, 'data', 'weapons.json'), 'utf-8'),
        '{"weapons": []}\n'
      );

      // Re-attaching must be strictly non-destructive
      const attachedAgain = attachExistingProject(
        {
          gameDir: existingGame,
          title: 'Should Not Overwrite',
          genre: 'other',
          engine: 'custom',
          dataFormat: 'json',
          assetsDir: 'assets',
          dataDir: 'data',
          tabs: ['assets'],
        },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );
      assert.equal(attachedAgain.createdFiles.length, 0);
      assert.equal(attachedAgain.config.title, 'My Web Shooter');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('scaffolds flagship TS + Phaser project with AGENTS.md, CLAUDE.md, copied starter assets, and harness-agnostic prompt', async () => {
    const root = makeTempDir('mise-maker-phaser-test-');
    const regPath = path.join(root, 'projects.json');
    const libDir = path.join(root, 'my-asset-packs');
    fs.mkdirSync(path.join(libDir, 'sprites'), { recursive: true });
    fs.writeFileSync(path.join(libDir, 'sprites', 'hero.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 32, 0, 0, 0, 32]));
    fs.writeFileSync(path.join(libDir, 'LICENSE.txt'), 'CC0-1.0\n');

    try {
      const req = createDefaultProjectRequest(root);
      assert.equal(req.engine, 'phaser');
      assert.equal(req.sourcing.allow_ai_generation, false);
      assert.equal(req.sourcing.allow_local_library, false);

      req.title = 'Neon Cards';
      req.slug = 'neon-cards';
      req.initGit = false;
      req.assetSourcePath = libDir;

      const res = await createNewProject(req, {
        toolRoot: path.join(root, 'mise-maker'),
        registryPath: regPath,
      });

      assert.ok(res.createdFiles.includes('AGENTS.md'));
      assert.ok(res.createdFiles.includes('CLAUDE.md'));
      assert.ok(res.createdFiles.includes('.mise-maker/README.md'));
      assert.ok(res.createdFiles.includes('docs/imported_assets.json'));
      assert.ok(fs.existsSync(path.join(res.project.gameDir, 'assets', 'sprites', 'hero.png')));

      const claudeMd = fs.readFileSync(path.join(res.project.gameDir, 'CLAUDE.md'), 'utf-8');
      assert.match(claudeMd, /@AGENTS\.md/);

      const agentsMd = fs.readFileSync(path.join(res.project.gameDir, 'AGENTS.md'), 'utf-8');
      assert.match(agentsMd, /STACK_PHASER\.md/);
      assert.match(agentsMd, /CUSTOM_TABS\.md/);
      assert.match(agentsMd, /ASSET_PIPELINE\.md/);

      assert.match(res.kickoffPrompt, /STACK_PHASER\.md/);
      assert.match(res.kickoffPrompt, /imported_assets\.json/);
      assert.match(res.kickoffPrompt, /\/api\/captures\/ingest/);
      assert.ok(!/antigravity/i.test(res.kickoffPrompt));

      const discovered = discoverProjects(null, {
        toolRoot: path.join(root, 'mise-maker'),
        scanParentDir: root,
        registryPath: regPath,
      });
      assert.equal(discovered.activeGameDir, '');
      assert.ok(discovered.projects.some((p) => p.project === 'neon-cards'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('auto-detects Phaser projects, preserves existing CLAUDE.md, and returns an integration prompt', () => {
    const root = makeTempDir('dc-attach-phaser-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    const existingPhaser = path.join(root, 'star-drifter');
    fs.mkdirSync(fakeToolRoot, { recursive: true });
    fs.mkdirSync(path.join(existingPhaser, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(existingPhaser, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(existingPhaser, 'package.json'),
      JSON.stringify({ name: 'star-drifter', scripts: { dev: 'vite' }, dependencies: { phaser: '^3.88.0' } }),
      'utf-8'
    );
    fs.writeFileSync(path.join(existingPhaser, 'CLAUDE.md'), '# Existing User Rules\nKeep my rules intact.\n', 'utf-8');

    try {
      const inspected = inspectExistingProject(existingPhaser, { toolRoot: fakeToolRoot });
      assert.equal(inspected.detectedEngine, 'phaser');
      assert.deepEqual(inspected.detectedPlayCmd, ['npm', 'run', 'dev', '--', '--port', '5175']);

      const attached = attachExistingProject(
        {
          gameDir: existingPhaser,
          title: 'Star Drifter',
          genre: '2d-action-roguelike',
          engine: 'phaser',
          dataFormat: 'json',
          assetsDir: 'assets',
          dataDir: 'data',
          tabs: ['assets', 'tuning'],
          writeAgentDocs: true,
          appendHarnessPointers: true,
        },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );

      assert.ok(attached.createdFiles.includes('docs/MISE_MAKER.md'));
      assert.ok(attached.createdFiles.includes('.mise-maker/README.md'));
      assert.ok(attached.createdFiles.includes('CLAUDE.md (updated)'));
      assert.match(attached.integrationPrompt, /STACK_PHASER\.md/);
      assert.match(attached.integrationPrompt, /\/api\/captures\/ingest/);
      assert.match(attached.integrationPrompt, /\.mise-maker\/tabs\/\*\.tsx/);

      const claudeContent = fs.readFileSync(path.join(existingPhaser, 'CLAUDE.md'), 'utf-8');
      assert.match(claudeContent, /Keep my rules intact\./);
      assert.match(claudeContent, /<!-- mise-maker:start -->/);

      // Re-attaching must remain idempotent (pointer not duplicated)
      attachExistingProject(
        {
          gameDir: existingPhaser,
          title: 'Star Drifter',
          genre: '2d-action-roguelike',
          engine: 'phaser',
          dataFormat: 'json',
          assetsDir: 'assets',
          dataDir: 'data',
          tabs: ['assets', 'tuning'],
        },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );
      const claudeAgain = fs.readFileSync(path.join(existingPhaser, 'CLAUDE.md'), 'utf-8');
      assert.equal(claudeAgain.split('<!-- mise-maker:start -->').length - 1, 1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('auto-detects Vite/Phaser public assets and src/game/config data dirs and strips pasted path quotes', () => {
    const root = makeTempDir('dc-vite-layout-');
    const fakeToolRoot = path.join(root, 'mise-maker');
    const game = path.join(root, 'drone-demo');
    fs.mkdirSync(fakeToolRoot, { recursive: true });
    fs.mkdirSync(path.join(game, 'public', 'audio', 'music'), { recursive: true });
    fs.mkdirSync(path.join(game, 'src', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(game, 'src', 'game', 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(game, 'package.json'),
      JSON.stringify({ name: 'drone-demo', scripts: { dev: 'vite' }, dependencies: { phaser: '^3.90.0' } }),
      'utf-8'
    );
    fs.writeFileSync(path.join(game, 'src', 'assets', 'main.css'), 'body {}\n', 'utf-8');
    fs.writeFileSync(path.join(game, 'public', 'audio', 'music', 'theme.ogg'), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(game, 'src', 'game', 'config', 'weapons.json'), '{"weapons":[]}\n', 'utf-8');
    fs.writeFileSync(path.join(game, 'src', 'game', 'config', 'perks.json'), '{"perks":[]}\n', 'utf-8');

    try {
      const inspected = inspectExistingProject(`'${game}'`, { toolRoot: fakeToolRoot });
      assert.equal(inspected.exists, true);
      assert.equal(inspected.detectedEngine, 'phaser');
      assert.equal(inspected.detectedAssetsDir, 'public');
      assert.equal(inspected.detectedDataDir, 'src/game/config');
      assert.equal(inspected.counts.assetFiles, 1);
      assert.equal(inspected.counts.dataFiles, 2);
      assert.deepEqual(inspected.detectedPlayCmd, ['npm', 'run', 'dev', '--', '--port', '5175']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('pickDirectory invokes native macOS/Linux/Windows pickers cleanly and handles cancellation', async () => {
    const root = makeTempDir('dc-picker-test-');
    try {
      // macOS selection with trailing slash normalized cleanly
      let darwinArgs: string[] = [];
      const macPicked = await pickDirectory(
        { prompt: 'Pick Game', defaultPath: root },
        {
          platform: 'darwin',
          run: async (cmd, args) => {
            assert.equal(cmd, 'osascript');
            darwinArgs = args;
            return { stdout: `${root}/\n`, stderr: '' };
          },
        }
      );
      assert.equal(macPicked.ok, true);
      assert.equal(macPicked.cancelled, false);
      assert.equal(macPicked.path, path.resolve(root));
      assert.equal(darwinArgs[darwinArgs.length - 2], 'Pick Game');
      assert.equal(darwinArgs[darwinArgs.length - 1], path.resolve(root));

      // macOS cancel (-128)
      const macCancelled = await pickDirectory(
        { prompt: 'Pick Game' },
        {
          platform: 'darwin',
          run: async () => {
            throw Object.assign(new Error('Command failed'), {
              stderr: 'execution error: User canceled. (-128)\n',
            });
          },
        }
      );
      assert.deepEqual(macCancelled, { ok: true, path: null, cancelled: true });

      // Linux zenity ENOENT falls back to kdialog
      const seenCmds: string[] = [];
      const linuxPicked = await pickDirectory(
        { prompt: 'Pick Game', defaultPath: root },
        {
          platform: 'linux',
          run: async (cmd) => {
            seenCmds.push(cmd);
            if (cmd === 'zenity') {
              throw Object.assign(new Error('not found'), { code: 'ENOENT' });
            }
            return { stdout: `${root}\n`, stderr: '' };
          },
        }
      );
      assert.deepEqual(seenCmds, ['zenity', 'kdialog']);
      assert.equal(linuxPicked.path, path.resolve(root));
      assert.equal(linuxPicked.cancelled, false);

      // Windows PowerShell cancel (empty stdout)
      const winCancelled = await pickDirectory(
        { prompt: 'Pick Game' },
        {
          platform: 'win32',
          run: async (cmd) => {
            assert.equal(cmd, 'powershell.exe');
            return { stdout: '\r\n', stderr: '' };
          },
        }
      );
      assert.deepEqual(winCancelled, { ok: true, path: null, cancelled: true });

      // Linux zenity & kdialog ENOENT falls back to XDG Desktop Portal
      const portalCalls: string[] = [];
      const portalPicked = await pickDirectory(
        { prompt: 'Pick Game', defaultPath: root },
        {
          platform: 'linux',
          run: async (cmd) => {
            portalCalls.push(cmd);
            throw Object.assign(new Error('not found'), { code: 'ENOENT' });
          },
          pickViaPortal: async (opts) => {
            portalCalls.push(`portal:${opts.directory ? 'dir' : 'file'}`);
            return { ok: true, path: path.resolve(root), paths: [path.resolve(root)], cancelled: false };
          },
        }
      );
      assert.deepEqual(portalCalls, ['zenity', 'kdialog', 'portal:dir']);
      assert.deepEqual(portalPicked, { ok: true, path: path.resolve(root), cancelled: false });

      // Linux portal cancel returns cancelled cleanly
      const portalCancelled = await pickDirectory(
        { prompt: 'Pick Game' },
        {
          platform: 'linux',
          run: async () => {
            throw Object.assign(new Error('not found'), { code: 'ENOENT' });
          },
          pickViaPortal: async () => ({ ok: true, path: null, paths: [], cancelled: true }),
        }
      );
      assert.deepEqual(portalCancelled, { ok: true, path: null, cancelled: true });

      // Linux all pickers unavailable returns HTTP 501 with NO_NATIVE_PICKER code
      await assert.rejects(
        () =>
          pickDirectory(
            { prompt: 'Pick Game' },
            {
              platform: 'linux',
              run: async () => {
                throw Object.assign(new Error('not found'), { code: 'ENOENT' });
              },
              pickViaPortal: async () => {
                throw new Error('portal down');
              },
            }
          ),
        (err: unknown) =>
          (err as { statusCode?: number; code?: string }).statusCode === 501 &&
          (err as { code?: string }).code === 'NO_NATIVE_PICKER'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('pickFile on Linux falls back zenity -> kdialog -> XDG Desktop Portal -> 501', async () => {
    const root = makeTempDir('dc-pickfile-test-');
    try {
      const seenKdialog: string[] = [];
      const kdialogPicked = await pickFile(
        { prompt: 'Pick Zips', defaultPath: root, extensions: ['zip'], multiple: true },
        {
          platform: 'linux',
          run: async (cmd, args) => {
            if (cmd === 'zenity') throw Object.assign(new Error('not found'), { code: 'ENOENT' });
            seenKdialog.push(cmd, ...args);
            return { stdout: `${path.join(root, 'a.zip')}\n${path.join(root, 'b.zip')}\n`, stderr: '' };
          },
        }
      );
      assert.equal(seenKdialog[0], 'kdialog');
      assert.ok(seenKdialog.includes('--multiple'));
      assert.ok(seenKdialog.includes('--getopenfilename'));
      assert.deepEqual(kdialogPicked, {
        ok: true,
        path: path.join(root, 'a.zip'),
        paths: [path.join(root, 'a.zip'), path.join(root, 'b.zip')],
        cancelled: false,
      });

      const portalPicked = await pickFile(
        { prompt: 'Pick GDD', defaultPath: root, extensions: ['md', 'pdf'], multiple: false },
        {
          platform: 'linux',
          run: async () => {
            throw Object.assign(new Error('not found'), { code: 'ENOENT' });
          },
          pickViaPortal: async (opts) => {
            assert.equal(opts.directory, false);
            assert.equal(opts.multiple, false);
            assert.deepEqual(opts.extensions, ['md', 'pdf']);
            return {
              ok: true,
              path: path.join(root, 'gdd.md'),
              paths: [path.join(root, 'gdd.md')],
              cancelled: false,
            };
          },
        }
      );
      assert.equal(portalPicked.path, path.join(root, 'gdd.md'));

      await assert.rejects(
        () =>
          pickFile(
            { prompt: 'Pick Zip' },
            {
              platform: 'linux',
              run: async () => {
                throw Object.assign(new Error('not found'), { code: 'ENOENT' });
              },
              pickViaPortal: async () => {
                throw new Error('no portal');
              },
            }
          ),
        (err: unknown) =>
          (err as { statusCode?: number; code?: string }).statusCode === 501 &&
          (err as { code?: string }).code === 'NO_NATIVE_PICKER'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('browseFilesystem lists directories/files safely with filtering, hidden toggle, and validation', () => {
    const root = makeTempDir('dc-browse-fs-');
    try {
      const gameDir = path.join(root, 'my-game');
      const plainDir = path.join(root, 'notes');
      const hiddenDir = path.join(root, '.secret');
      fs.mkdirSync(gameDir);
      fs.mkdirSync(plainDir);
      fs.mkdirSync(hiddenDir);
      fs.writeFileSync(path.join(gameDir, 'studio.config.json'), '{}');
      fs.writeFileSync(path.join(root, 'pack.zip'), 'zip-bytes');
      fs.writeFileSync(path.join(root, 'readme.txt'), 'hello');
      fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');

      // Directory-only view (default): hides files and dotfiles, detects studio.config.json
      const dirsOnly = browseFilesystem({ path: root });
      assert.equal(dirsOnly.currentPath, path.resolve(root));
      assert.deepEqual(
        dirsOnly.entries.map((e) => [e.name, e.kind, Boolean(e.hasStudioConfig)]),
        [
          ['my-game', 'dir', true],
          ['notes', 'dir', false],
        ]
      );
      assert.ok(dirsOnly.roots.length >= 1);

      // Include files with extension filter
      const zipsOnly = browseFilesystem({ path: root, includeFiles: true, extensions: ['zip'] });
      assert.deepEqual(
        zipsOnly.entries.map((e) => [e.name, e.kind]),
        [
          ['my-game', 'dir'],
          ['notes', 'dir'],
          ['pack.zip', 'file'],
        ]
      );

      // Show hidden entries
      const withHidden = browseFilesystem({ path: root, includeFiles: true, showHidden: true });
      assert.ok(withHidden.entries.some((e) => e.name === '.secret' && e.kind === 'dir'));
      assert.ok(withHidden.entries.some((e) => e.name === '.env' && e.kind === 'file'));
      assert.ok(withHidden.entries.some((e) => e.name === 'readme.txt' && e.kind === 'file'));

      // Null byte rejected with 400
      assert.throws(
        () => browseFilesystem({ path: `${root}\0bad` }),
        (err: unknown) => (err as { statusCode?: number }).statusCode === 400
      );

      // strict: true returns 404 on missing directory
      assert.throws(
        () => browseFilesystem({ path: path.join(root, 'missing-dir'), strict: true }),
        (err: unknown) => (err as { statusCode?: number }).statusCode === 404
      );

      // Non-strict falls back cleanly to parent directory hint
      const fallback = browseFilesystem({ path: path.join(root, 'missing-dir') });
      assert.equal(fallback.currentPath, path.resolve(root));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('removes projects from console list (hiding siblings without deleting files), supports optional config delete, and un-hides on reopen', () => {
    const root = makeTempDir('dc-remove-test-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    const demoDir = path.join(fakeToolRoot, 'examples', 'demo-game');
    const siblingA = path.join(root, 'alpha-game');
    const siblingB = path.join(root, 'beta-game');
    fs.mkdirSync(demoDir, { recursive: true });
    fs.mkdirSync(siblingA, { recursive: true });
    fs.mkdirSync(siblingB, { recursive: true });
    fs.writeFileSync(path.join(demoDir, 'studio.config.json'), JSON.stringify({ project: 'demo-game', title: 'Demo' }));
    fs.writeFileSync(path.join(siblingA, 'studio.config.json'), JSON.stringify({ project: 'alpha-game', title: 'Alpha' }));
    fs.writeFileSync(path.join(siblingB, 'studio.config.json'), JSON.stringify({ project: 'beta-game', title: 'Beta' }));
    fs.writeFileSync(path.join(siblingB, 'README.md'), 'keep me\n');

    try {
      recordProjectOpened(siblingA, { registryPath: regPath });
      recordProjectOpened(siblingB, { registryPath: regPath });

      // Bundled demo games cannot be removed
      assert.throws(
        () => removeProjectFromConsole({ gameDir: demoDir }, { toolRoot: fakeToolRoot, registryPath: regPath }),
        /Bundled demo games cannot be removed/
      );

      // 1. Non-destructive remove hides siblingA without deleting studio.config.json
      const resA = removeProjectFromConsole(
        { gameDir: siblingA, deleteStudioConfig: false },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );
      assert.deepEqual(resA.deletedFiles, []);
      assert.ok(fs.existsSync(path.join(siblingA, 'studio.config.json')));

      const afterA = discoverProjects(null, { toolRoot: fakeToolRoot, scanParentDir: root, registryPath: regPath });
      assert.ok(!afterA.projects.some((p) => p.project === 'alpha-game'));
      assert.ok(afterA.projects.some((p) => p.project === 'beta-game'));

      // Re-opening siblingA automatically un-hides it
      recordProjectOpened(siblingA, { registryPath: regPath });
      const reopened = discoverProjects(null, { toolRoot: fakeToolRoot, scanParentDir: root, registryPath: regPath });
      assert.ok(reopened.projects.some((p) => p.project === 'alpha-game'));

      // 2. Remove with deleteStudioConfig deletes only studio.config.json and leaves other files intact
      const resB = removeProjectFromConsole(
        { gameDir: siblingB, deleteStudioConfig: true },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );
      assert.deepEqual(resB.deletedFiles, ['studio.config.json']);
      assert.ok(!fs.existsSync(path.join(siblingB, 'studio.config.json')));
      assert.equal(fs.readFileSync(path.join(siblingB, 'README.md'), 'utf-8'), 'keep me\n');

      const afterB = discoverProjects(null, { toolRoot: fakeToolRoot, scanParentDir: root, registryPath: regPath });
      assert.ok(!afterB.projects.some((p) => p.project === 'beta-game'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('scaffolds TypeScript + Three.js and C# + MonoGame flagship projects with accurate stack guides and core tabs', async () => {
    const root = makeTempDir('dc-three-mg-create-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    fs.mkdirSync(fakeToolRoot, { recursive: true });

    try {
      // 1. Three.js 3D web flagship
      const threeReq = createDefaultProjectRequest(root);
      threeReq.title = 'Sunlit Ruins';
      threeReq.slug = 'sunlit-ruins';
      threeReq.engine = 'three';
      threeReq.visualStyle = 'lowpoly-3d';
      threeReq.initGit = false;

      const threeRes = await createNewProject(threeReq, { toolRoot: fakeToolRoot, registryPath: regPath });
      const threeAgents = fs.readFileSync(path.join(threeRes.project.gameDir, 'AGENTS.md'), 'utf-8');
      assert.match(threeAgents, /STACK_THREE\.md/);
      assert.match(threeRes.kickoffPrompt, /STACK_THREE\.md/);
      assert.match(threeRes.kickoffPrompt, /\/api\/bridge\/browser\.js/);
      assert.match(threeRes.kickoffPrompt, /includeUi: true/);
      assert.match(threeRes.kickoffPrompt, /toDataURL/);
      assert.match(threeRes.kickoffPrompt, /\/api\/captures\/ingest/);
      assert.match(threeRes.kickoffPrompt, /\/api\/scene\/events/);
      assert.match(threeRes.kickoffPrompt, /`assets`, `tuning`, `levels`, `captures`, `performance`, `pipeline`/);
      assert.ok(!/- \*\*Genre:\*\*/.test(threeRes.kickoffPrompt), 'Default stack-first prompt should omit redundant Genre line');

      // 2. C# + MonoGame native flagship
      const mgReq = createDefaultProjectRequest(root);
      mgReq.title = 'Iron Spire';
      mgReq.slug = 'iron-spire';
      mgReq.engine = 'monogame';
      mgReq.initGit = false;

      const mgRes = await createNewProject(mgReq, { toolRoot: fakeToolRoot, registryPath: regPath });
      const mgCfg = JSON.parse(
        fs.readFileSync(path.join(mgRes.project.gameDir, 'studio.config.json'), 'utf-8')
      ) as StudioConfig;
      assert.deepEqual(mgCfg.commands?.play, ['dotnet', 'run']);
      assert.deepEqual(mgCfg.commands?.linter, ['dotnet', 'test']);
      const mgGitignore = fs.readFileSync(path.join(mgRes.project.gameDir, '.gitignore'), 'utf-8');
      assert.match(mgGitignore, /^bin\/$/m);
      assert.match(mgGitignore, /^obj\/$/m);
      const mgAgents = fs.readFileSync(path.join(mgRes.project.gameDir, 'AGENTS.md'), 'utf-8');
      assert.match(mgAgents, /STACK_MONOGAME\.md/);
      assert.match(mgRes.kickoffPrompt, /STACK_MONOGAME\.md/);
      assert.match(mgRes.kickoffPrompt, /docs\/captures\//);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('auto-detects existing Three.js and MonoGame repos and links their stack guides on attach', () => {
    const root = makeTempDir('dc-three-mg-detect-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    const threeDir = path.join(root, 'orbit-walker');
    const mgDir = path.join(root, 'bastion-blade');
    fs.mkdirSync(fakeToolRoot, { recursive: true });

    // Existing Three.js project
    fs.mkdirSync(path.join(threeDir, 'assets', 'models'), { recursive: true });
    fs.mkdirSync(path.join(threeDir, 'data', 'scenes'), { recursive: true });
    fs.writeFileSync(
      path.join(threeDir, 'package.json'),
      JSON.stringify({ name: 'orbit-walker', scripts: { dev: 'vite' }, dependencies: { three: '^0.170.0' } }),
      'utf-8'
    );

    // Existing MonoGame project with bin/obj artifacts that should be skipped
    fs.mkdirSync(path.join(mgDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(mgDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(mgDir, 'bin', 'Debug'), { recursive: true });
    fs.mkdirSync(path.join(mgDir, 'obj', 'Debug'), { recursive: true });
    fs.writeFileSync(
      path.join(mgDir, 'BastionBlade.csproj'),
      '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="MonoGame.Framework.DesktopGL" Version="3.8.2" /></ItemGroup></Project>\n',
      'utf-8'
    );
    fs.writeFileSync(path.join(mgDir, 'assets', 'hero.png'), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(mgDir, 'bin', 'Debug', 'ignored.png'), Buffer.from([1, 2, 3]));
    fs.writeFileSync(path.join(mgDir, 'data', 'tuning.json'), '{"speed":5}\n', 'utf-8');

    try {
      const inspectedThree = inspectExistingProject(threeDir, { toolRoot: fakeToolRoot });
      assert.equal(inspectedThree.detectedEngine, 'three');
      assert.deepEqual(inspectedThree.detectedPlayCmd, ['npm', 'run', 'dev', '--', '--port', '5175']);
      assert.ok(inspectedThree.detectedTabs.includes('levels'));
      assert.ok(inspectedThree.detectedTabs.includes('performance'));

      const attachedThree = attachExistingProject(
        {
          gameDir: threeDir,
          title: 'Orbit Walker',
          genre: '3d-action-rpg',
          engine: 'three',
          dataFormat: 'json',
          assetsDir: 'assets',
          dataDir: 'data',
          tabs: inspectedThree.detectedTabs,
        },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );
      assert.match(attachedThree.integrationPrompt, /STACK_THREE\.md/);
      assert.match(attachedThree.integrationPrompt, /\/api\/bridge\/browser\.js/);
      assert.match(attachedThree.integrationPrompt, /includeUi: true/);
      assert.match(attachedThree.integrationPrompt, /toDataURL/);

      const inspectedMg = inspectExistingProject(mgDir, { toolRoot: fakeToolRoot });
      assert.equal(inspectedMg.detectedEngine, 'monogame');
      assert.deepEqual(inspectedMg.detectedPlayCmd, ['dotnet', 'run']);
      assert.equal(inspectedMg.counts.assetFiles, 1);

      // Discovery should also spot unattached MonoGame sibling repos via .csproj
      const discovered = discoverProjects(null, { toolRoot: fakeToolRoot, scanParentDir: root, registryPath: regPath });
      const siblingMg = discovered.unattachedSiblings?.find((s) => s.name === 'bastion-blade');
      assert.ok(siblingMg, 'Expected MonoGame folder in unattachedSiblings');
      assert.equal(siblingMg?.detectedEngine, 'monogame');

      const attachedMg = attachExistingProject(
        {
          gameDir: mgDir,
          title: 'Bastion Blade',
          genre: 'custom',
          engine: 'monogame',
          dataFormat: 'json',
          assetsDir: 'assets',
          dataDir: 'data',
          tabs: inspectedMg.detectedTabs,
        },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );
      assert.match(attachedMg.integrationPrompt, /STACK_MONOGAME\.md/);
      assert.match(attachedMg.integrationPrompt, /docs\/captures\//);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('tracks demoDirty and safely resets bundled examples while preserving gitignored caches and rejecting user repos', () => {
    const root = makeTempDir('dc-reset-demo-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    const demoDir = path.join(fakeToolRoot, 'examples', 'mini-demo');
    const userGameDir = path.join(root, 'real-user-game');
    fs.mkdirSync(path.join(demoDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(demoDir, 'docs', 'captures'), { recursive: true });
    fs.mkdirSync(userGameDir, { recursive: true });

    fs.writeFileSync(path.join(fakeToolRoot, '.gitignore'), 'examples/*/node_modules/\n', 'utf-8');
    fs.writeFileSync(
      path.join(demoDir, 'studio.config.json'),
      JSON.stringify({ project: 'mini-demo', title: 'Mini Demo', genre: 'custom', tabs: ['assets'] }, null, 2),
      'utf-8'
    );
    fs.writeFileSync(path.join(demoDir, 'data', 'tuning.json'), '{"speed":10}\n', 'utf-8');
    fs.writeFileSync(
      path.join(userGameDir, 'studio.config.json'),
      JSON.stringify({ project: 'real-user-game', title: 'Real User Game' }),
      'utf-8'
    );

    execFileSync('git', ['-C', fakeToolRoot, 'init', '-q']);
    execFileSync('git', ['-C', fakeToolRoot, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', fakeToolRoot, 'config', 'user.name', 'Test']);
    execFileSync('git', ['-C', fakeToolRoot, 'add', '.']);
    execFileSync('git', ['-C', fakeToolRoot, 'commit', '-q', '-m', 'init']);

    try {
      // Pristine state: demoDirty not set
      const cleanList = discoverProjects(null, { toolRoot: fakeToolRoot, scanParentDir: root, registryPath: regPath });
      const cleanDemo = cleanList.projects.find((p) => p.project === 'mini-demo');
      assert.equal(cleanDemo?.isExample, true);
      assert.equal(cleanDemo?.demoDirty, undefined);

      // Mutate tracked tuning file, add untracked capture, add gitignored node_modules cache
      fs.writeFileSync(path.join(demoDir, 'data', 'tuning.json'), '{"speed":999}\n', 'utf-8');
      fs.writeFileSync(path.join(demoDir, 'docs', 'captures', 'playtest_temp.png'), Buffer.from([1, 2, 3]));
      fs.mkdirSync(path.join(demoDir, 'node_modules'), { recursive: true });
      fs.writeFileSync(path.join(demoDir, 'node_modules', 'keep.txt'), 'cache-preserved\n', 'utf-8');

      const dirtyList = discoverProjects(null, { toolRoot: fakeToolRoot, scanParentDir: root, registryPath: regPath });
      const dirtyDemo = dirtyList.projects.find((p) => p.project === 'mini-demo');
      assert.equal(dirtyDemo?.demoDirty, true);

      // Reset bundled demo
      const resetRes = resetBundledDemo(demoDir, { toolRoot: fakeToolRoot });
      assert.equal(resetRes.ok, true);
      assert.equal(resetRes.slug, 'mini-demo');
      assert.equal(fs.readFileSync(path.join(demoDir, 'data', 'tuning.json'), 'utf-8'), '{"speed":10}\n');
      assert.equal(fs.existsSync(path.join(demoDir, 'docs', 'captures', 'playtest_temp.png')), false);
      assert.equal(fs.readFileSync(path.join(demoDir, 'node_modules', 'keep.txt'), 'utf-8'), 'cache-preserved\n');

      const afterReset = discoverProjects(null, { toolRoot: fakeToolRoot, scanParentDir: root, registryPath: regPath });
      assert.equal(afterReset.projects.find((p) => p.project === 'mini-demo')?.demoDirty, undefined);

      // Strictly reject resetting non-example user repos
      assert.throws(
        () => resetBundledDemo(userGameDir, { toolRoot: fakeToolRoot }),
        /Only bundled demo microgames/
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('omits bevyRemoteUrl for non-Bevy stacks, syncs pipeline target_tiers, and scaffolds optional starter', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-starter-test-'));
    try {
      const req = createDefaultProjectRequest(root, '');
      req.title = 'Sunspire Starter';
      req.engine = 'three';
      req.sourcing.allow_paid_packs = false;
      req.sourcing.allow_ai_generation = false;
      req.sourcing.allow_local_library = false;
      req.scaffoldStarter = true;
      req.initGit = false;

      const created = await createNewProject(req, { skipRegistryWrite: true });
      const rawStudio = JSON.parse(
        fs.readFileSync(path.join(created.project.gameDir, 'studio.config.json'), 'utf-8')
      ) as Record<string, unknown>;
      assert.equal('bevyRemoteUrl' in rawStudio, false);

      const rawPipe = JSON.parse(
        fs.readFileSync(path.join(created.project.gameDir, 'pipeline.config.json'), 'utf-8')
      ) as { target_tiers: { model: Array<{ value: string; enabled: boolean }> } };
      assert.equal(rawPipe.target_tiers.model.find((t) => t.value === 'ai-3d')?.enabled, false);
      assert.equal(rawPipe.target_tiers.model.find((t) => t.value === 'tier0-paid')?.enabled, false);
      assert.equal(rawPipe.target_tiers.model.find((t) => t.value === 'tier0-opensource')?.enabled, true);

      assert.ok(fs.existsSync(path.join(created.project.gameDir, 'package.json')));
      assert.ok(fs.existsSync(path.join(created.project.gameDir, 'vite.config.ts')));
      assert.ok(fs.existsSync(path.join(created.project.gameDir, 'src', 'miseBridge.ts')));
      assert.ok(fs.existsSync(path.join(created.project.gameDir, 'data', 'scenes', 'starter.json')));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('auto-detects Unity repos (version + productName) and embeds MCP + Playtest Tab Verification in onboarding prompts', async () => {
    const root = makeTempDir('mise-unity-attach-');
    const unityDir = path.join(root, 'starlight-unity');
    const regPath = path.join(root, 'projects.json');
    try {
      fs.mkdirSync(path.join(unityDir, 'ProjectSettings'), { recursive: true });
      fs.mkdirSync(path.join(unityDir, 'Assets', 'StreamingAssets'), { recursive: true });
      fs.mkdirSync(path.join(unityDir, 'Packages'), { recursive: true });
      fs.writeFileSync(
        path.join(unityDir, 'ProjectSettings', 'ProjectVersion.txt'),
        'm_EditorVersion: 6000.0.28f1\nm_EditorVersionWithRevision: 6000.0.28f1 (deadbeef)\n',
        'utf-8'
      );
      fs.writeFileSync(
        path.join(unityDir, 'ProjectSettings', 'ProjectSettings.asset'),
        '%YAML 1.1\nPlayerSettings:\n  productName: Starlight Siege\n',
        'utf-8'
      );
      fs.writeFileSync(path.join(unityDir, 'Packages', 'manifest.json'), '{"dependencies":{}}\n', 'utf-8');

      const inspected = inspectExistingProject(unityDir);
      assert.equal(inspected.detectedEngine, 'unity');
      assert.equal(inspected.detectedEngineVersion, 'Unity 6000.0.28f1');
      assert.equal(inspected.detectedTitle, 'Starlight Siege');
      assert.equal(inspected.detectedAssetsDir, 'Assets');
      assert.equal(inspected.detectedDataDir, 'Assets/StreamingAssets');
      assert.equal(inspected.detectedTabs.includes('levels'), true, 'Unity should include Read-Only World & Scene (levels) by default');
      assert.equal(inspected.detectedTabs.includes('tuning'), true, 'Unity should keep Tuning ON');

      const attached = attachExistingProject(
        {
          gameDir: unityDir,
          title: inspected.detectedTitle,
          engine: 'unity',
          genre: 'other',
          dataFormat: 'json',
          assetsDir: 'Assets',
          dataDir: 'Assets/StreamingAssets',
          tabs: inspected.detectedTabs,
          writeAgentDocs: true,
        },
        { skipRegistryWrite: true, registryPath: regPath }
      );
      assert.equal(attached.config.engine, 'unity');
      assert.equal(attached.config.tabs.includes('levels'), true);
      assert.match(attached.integrationPrompt, /Connect & Verify Mise Maker MCP/i);
      assert.match(attached.integrationPrompt, /Playtest Connection & Verify Tabs/i);
      assert.match(attached.integrationPrompt, /STACK_UNITY\.md/);
      assert.match(attached.integrationPrompt, /MiseBridge\.cs/);
      assert.match(attached.integrationPrompt, /MiseTuningSync\.cs/);

      const req = createDefaultProjectRequest(root);
      req.title = 'Nova Unity';
      req.slug = 'nova-unity';
      req.parentDir = root;
      req.engine = 'unity';
      req.tabs = []; // use engine default tabs
      req.initGit = false;
      const created = await createNewProject(req, { skipRegistryWrite: true, registryPath: regPath });
      const createdCfg = JSON.parse(
        fs.readFileSync(path.join(created.project.gameDir, 'studio.config.json'), 'utf-8')
      ) as StudioConfig;
      assert.equal(createdCfg.engine, 'unity');
      assert.equal(createdCfg.assetsDir, 'Assets');
      assert.equal(createdCfg.dataDir, 'Assets/StreamingAssets');
      assert.equal(createdCfg.tabs.includes('levels'), true, 'New Unity project should include Read-Only World & Scene by default');
      assert.equal(createdCfg.tabs.includes('tuning'), true);
      assert.match(created.kickoffPrompt, /Connect & Verify Mise Maker MCP/i);
      assert.match(created.kickoffPrompt, /Playtest Connection & Verify All Tabs/i);
      assert.match(created.kickoffPrompt, /STACK_UNITY\.md/);

      // Godot now defaults World & Scene (direct .tscn reader) ON and Tuning ON
      const godotDir = path.join(root, 'moss-godot');
      fs.mkdirSync(godotDir, { recursive: true });
      fs.writeFileSync(path.join(godotDir, 'project.godot'), 'config/name="Moss Godot"\n', 'utf-8');
      const godotInspected = inspectExistingProject(godotDir);
      assert.equal(godotInspected.detectedEngine, 'godot');
      assert.equal(godotInspected.detectedTabs.includes('levels'), true, 'Godot should default World & Scene (levels) ON');
      assert.equal(godotInspected.detectedTabs.includes('tuning'), true, 'Godot should keep Tuning ON');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('copies a Markdown GDD to docs/GAME_DESIGN.md, references it as source of truth, and keeps Design Audit off by default', async () => {
    const root = makeTempDir('dc-gdd-md-test-');
    const regPath = path.join(root, 'projects.json');
    const sourceGdd = path.join(root, 'my_original_gdd.md');
    const gddText = '# Relic Runners — GDD\n\n## Core Loop\nSprint, grapple, steal the relic, escape.\n';
    fs.writeFileSync(sourceGdd, gddText, 'utf-8');

    const packDir = path.join(root, 'starter-pack');
    fs.mkdirSync(packDir, { recursive: true });
    fs.writeFileSync(path.join(packDir, 'runner.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    try {
      const req = createDefaultProjectRequest(root);
      req.title = 'Relic Runners';
      req.slug = 'relic-runners';
      req.initGit = false;
      req.gddSourcePath = sourceGdd;
      req.assetSourcePaths = [packDir];
      req.strictProvidedAssetsOnly = true;
      req.pitch = 'Focus on the grappling hook room first.';

      const res = await createNewProject(req, { skipRegistryWrite: true, registryPath: regPath });

      assert.ok(res.importedGdd);
      assert.equal(res.importedGdd?.rel, 'docs/GAME_DESIGN.md');
      assert.equal(res.importedGdd?.kind, 'markdown');
      assert.equal(res.importedGdd?.originalName, 'my_original_gdd.md');
      assert.ok(res.createdFiles.includes('docs/GAME_DESIGN.md'));
      assert.equal(res.config.tabs.includes('design'), false, 'Design Audit tab must remain off by default');

      // Deleting original GDD proves the copy is self-contained
      fs.rmSync(sourceGdd);
      assert.equal(
        fs.readFileSync(path.join(res.project.gameDir, 'docs', 'GAME_DESIGN.md'), 'utf-8'),
        gddText
      );

      assert.match(res.kickoffPrompt, /## Game Design Document \(Source of Truth\)/);
      assert.match(res.kickoffPrompt, /`docs\/GAME_DESIGN\.md`/);
      assert.match(res.kickoffPrompt, /## Additional Focus & Milestone Notes/);
      assert.match(res.kickoffPrompt, /Focus on the grappling hook room first\./);
      assert.match(res.kickoffPrompt, /Step 1 \(Review GDD & Milestone 1 Plan\)/);
      assert.match(res.kickoffPrompt, /docs\/imported_assets\.json/);
      assert.equal(res.kickoffPrompt.includes('[DESCRIBE YOUR GAME HERE'), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('copies an uploaded PDF GDD to docs/gdd/<name> and references it cleanly without a pitch placeholder', async () => {
    const root = makeTempDir('dc-gdd-pdf-test-');
    const regPath = path.join(root, 'projects.json');
    const fakePdf = Buffer.from('%PDF-1.4\n% Fake GDD PDF payload\n');

    try {
      const req = createDefaultProjectRequest(root);
      req.title = 'Clockwork Spire';
      req.slug = 'clockwork-spire';
      req.initGit = false;
      req.pitch = '';
      req.gddUpload = {
        name: 'Clockwork Spire GDD v2.pdf',
        mimeType: 'application/pdf',
        dataBase64: `data:application/pdf;base64,${fakePdf.toString('base64')}`,
      };

      const res = await createNewProject(req, { skipRegistryWrite: true, registryPath: regPath });

      assert.ok(res.importedGdd);
      assert.equal(res.importedGdd?.rel, 'docs/gdd/Clockwork_Spire_GDD_v2.pdf');
      assert.equal(res.importedGdd?.kind, 'document');
      assert.equal(res.importedGdd?.originalName, 'Clockwork Spire GDD v2.pdf');
      assert.ok(res.createdFiles.includes('docs/gdd/Clockwork_Spire_GDD_v2.pdf'));
      assert.equal(res.config.tabs.includes('design'), false);

      const savedBuf = fs.readFileSync(
        path.join(res.project.gameDir, 'docs', 'gdd', 'Clockwork_Spire_GDD_v2.pdf')
      );
      assert.deepEqual(savedBuf, fakePdf);

      assert.match(res.kickoffPrompt, /## Game Design Document \(Source of Truth\)/);
      assert.match(res.kickoffPrompt, /`docs\/gdd\/Clockwork_Spire_GDD_v2\.pdf`/);
      assert.match(res.kickoffPrompt, /working summary in `docs\/GAME_DESIGN\.md`/);
      assert.equal(res.kickoffPrompt.includes('[DESCRIBE YOUR GAME HERE'), false);
      assert.equal(res.kickoffPrompt.includes('## Additional Focus & Milestone Notes'), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('skips hidden bundled demos in tryResolveGameDir and preserves lastGameDir when hideDemos is enabled', () => {
    const root = makeTempDir('dc-hide-demos-test-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    const demoDir = path.join(fakeToolRoot, 'examples', 'cinder-hop');
    const userDir = path.join(root, 'my-game');
    fs.mkdirSync(demoDir, { recursive: true });
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(demoDir, 'studio.config.json'), JSON.stringify({ project: 'cinder-hop', title: 'Cinder Hop' }));
    fs.writeFileSync(path.join(userDir, 'studio.config.json'), JSON.stringify({ project: 'my-game', title: 'My Game' }));

    try {
      const realDemo = fs.realpathSync(demoDir);
      const realUser = fs.realpathSync(userDir);
      const resolveOpts = { toolRoot: fakeToolRoot, scanParentDir: root, registryPath: regPath };

      // Initially hideDemos is unset -> opening demo sets lastGameDir to demo
      recordProjectOpened(userDir, { registryPath: regPath, toolRoot: fakeToolRoot });
      recordProjectOpened(demoDir, { registryPath: regPath, toolRoot: fakeToolRoot });
      assert.equal(tryResolveGameDir([], resolveOpts), realDemo);

      // Enabling hideDemos moves lastGameDir off the demo onto the most recent non-demo project
      assert.equal(setProjectsHideDemos(true, { toolRoot: fakeToolRoot, registryPath: regPath }), true);
      assert.equal(tryResolveGameDir([], resolveOpts), realUser);
      assert.equal(discoverProjects(null, resolveOpts).hideDemos, true);

      // Opening a demo while hideDemos is enabled does not overwrite lastGameDir back to the demo
      recordProjectOpened(demoDir, { registryPath: regPath, toolRoot: fakeToolRoot });
      assert.equal(tryResolveGameDir([], resolveOpts), realUser);

      // Even if projects.json manually has lastGameDir pointing at a demo while hideDemos is true, tryResolveGameDir skips it
      fs.writeFileSync(
        regPath,
        JSON.stringify({
          lastGameDir: realDemo,
          hideDemos: true,
          recent: [
            { gameDir: realDemo, lastOpenedAt: '2026-12-14T16:50:00.000Z' },
            { gameDir: realUser, lastOpenedAt: '2026-12-14T16:45:00.000Z' },
          ],
        })
      );
      assert.equal(tryResolveGameDir([], resolveOpts), realUser);

      // Disabling hideDemos allows lastGameDir demo resolution again
      assert.equal(setProjectsHideDemos(false, { toolRoot: fakeToolRoot, registryPath: regPath }), false);
      assert.equal(tryResolveGameDir([], resolveOpts), realDemo);
      assert.equal(discoverProjects(null, resolveOpts).hideDemos, false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('scaffolds Three.js starter that passes parity-audit and escapes apostrophes in Phaser starter titles', async () => {
    const root = makeTempDir('mise-starter-parity-');
    try {
      const threeReq = createDefaultProjectRequest(root);
      threeReq.title = "Dragon's Spire <3D>";
      threeReq.slug = 'dragons-spire';
      threeReq.engine = 'three';
      threeReq.genre = '3d-action-adventure';
      threeReq.scaffoldStarter = true;
      threeReq.initGit = false;
      const threeRes = await createNewProject(threeReq, {
        registryPath: path.join(root, 'projects.json'),
      });
      const threeCtx = loadStudioContextForDir(threeRes.project.gameDir);
      const parity = auditProjectParity(threeCtx);
      assert.equal(parity.ok, true, `Expected starter Three.js project to pass parity-audit, got: ${JSON.stringify(parity.errors)}`);
      const threeHtml = fs.readFileSync(path.join(threeRes.project.gameDir, 'index.html'), 'utf-8');
      assert.ok(threeHtml.includes('&lt;3D&gt;'));

      const phaserReq = createDefaultProjectRequest(root);
      phaserReq.title = "Dragon's Keep";
      phaserReq.slug = 'dragons-keep';
      phaserReq.engine = 'phaser';
      phaserReq.scaffoldStarter = true;
      phaserReq.initGit = false;
      const phaserRes = await createNewProject(phaserReq, {
        registryPath: path.join(root, 'projects.json'),
      });
      const phaserMain = fs.readFileSync(path.join(phaserRes.project.gameDir, 'src', 'main.ts'), 'utf-8');
      // Must be valid JSON-quoted string literal, not broken single-quoted 'Dragon's Keep'
      assert.ok(phaserMain.includes(JSON.stringify("Dragon's Keep — Starter Ready (press \\ to capture)")));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('computes isolated per-project queue summaries without mutating malformed ledgers', async () => {
    const root = makeTempDir('mise-proj-queues-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    try {
      const reqA = createDefaultProjectRequest(root);
      reqA.title = 'Alpha Quest';
      reqA.slug = 'alpha-quest';
      reqA.parentDir = root;
      reqA.initGit = false;
      const projA = await createNewProject(reqA, { toolRoot: fakeToolRoot, registryPath: regPath });

      const reqB = createDefaultProjectRequest(root);
      reqB.title = 'Beta Drift';
      reqB.slug = 'beta-drift';
      reqB.parentDir = root;
      reqB.initGit = false;
      const projB = await createNewProject(reqB, { toolRoot: fakeToolRoot, registryPath: regPath });

      const reqC = createDefaultProjectRequest(root);
      reqC.title = 'Gamma Broken';
      reqC.slug = 'gamma-broken';
      reqC.parentDir = root;
      reqC.initGit = false;
      const projC = await createNewProject(reqC, { toolRoot: fakeToolRoot, registryPath: regPath });

      // Alpha: 2 open for agent, 1 ready to verify
      fs.writeFileSync(
        path.join(projA.project.gameDir, 'docs', 'review_ledger.json'),
        JSON.stringify({
          version: 1,
          updated_at: '2026-01-01T00:00:00.000Z',
          general_notes: [
            { id: 'n1', scope: 'game', category: 'Gameplay', note: 'Open 1', status: 'open', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' },
            { id: 'n2', scope: 'game', category: 'Visual', note: 'Fixed 1', status: 're-review', agent_fix: { summary: 'Done', addressed_at: '2026-01-01T00:00:00.000Z' }, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' },
          ],
          data_reviews: {
            'movement.json': { status: 'edit', tags: [], note: 'Tune jump', updated_at: '2026-01-01T00:00:00.000Z' },
          },
        }),
        'utf-8'
      );

      // Beta: 0 open for agent, 2 ready to verify
      fs.writeFileSync(
        path.join(projB.project.gameDir, 'docs', 'review_ledger.json'),
        JSON.stringify({
          version: 1,
          updated_at: '2026-01-01T00:00:00.000Z',
          assets: {
            'assets/a.png': { status: 're-review', tags: [], note: '', updated_at: '2026-01-01T00:00:00.000Z' },
            'assets/b.png': { status: 're-review', tags: [], note: '', updated_at: '2026-01-01T00:00:00.000Z' },
          },
        }),
        'utf-8'
      );

      // Gamma: malformed JSON ledger must NOT be quarantined during discoverProjects()
      const brokenLedgerPath = path.join(projC.project.gameDir, 'docs', 'review_ledger.json');
      fs.writeFileSync(brokenLedgerPath, '{ not valid json', 'utf-8');

      const listed = discoverProjects(projA.project.gameDir, {
        toolRoot: fakeToolRoot,
        scanParentDir: root,
        registryPath: regPath,
      });
      const sumA = listed.projects.find((p) => p.project === 'alpha-quest');
      const sumB = listed.projects.find((p) => p.project === 'beta-drift');
      const sumC = listed.projects.find((p) => p.project === 'gamma-broken');

      assert.deepEqual(sumA?.queue, { reVerify: 1, forAgent: 2, total: 3 });
      assert.deepEqual(sumB?.queue, { reVerify: 2, forAgent: 0, total: 2 });
      assert.deepEqual(sumC?.queue, { reVerify: 0, forAgent: 0, total: 0 });
      assert.equal(fs.readFileSync(brokenLedgerPath, 'utf-8'), '{ not valid json');
      assert.equal(
        fs.readdirSync(path.join(projC.project.gameDir, 'docs')).some((f) => f.includes('corrupt')),
        false
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('persists setup-prompt.md on create and attach, and reconstructs cleanly when missing', async () => {
    const root = makeTempDir('mise-maker-setup-prompt-test-');
    const fakeToolRoot = path.join(root, 'tool');
    const regPath = path.join(root, 'projects.json');
    fs.mkdirSync(path.join(fakeToolRoot, 'docs', 'agent'), { recursive: true });

    try {
      // 1. Created project saves kickoff prompt & returns source: 'saved'
      const req = createDefaultProjectRequest(root);
      req.title = 'Prompt Persist Game';
      req.slug = 'prompt-persist-game';
      req.parentDir = root;
      req.initGit = false;
      const created = await createNewProject(req, { toolRoot: fakeToolRoot, registryPath: regPath });
      const createdPromptPath = path.join(created.project.gameDir, SETUP_PROMPT_REL_PATH);
      assert.ok(created.createdFiles.includes(SETUP_PROMPT_REL_PATH));
      assert.ok(fs.existsSync(createdPromptPath));
      assert.equal(fs.readFileSync(createdPromptPath, 'utf-8'), created.kickoffPrompt);

      const createdCtx = loadStudioContextForDir(created.project.gameDir);
      const savedKickoff = getProjectSetupPrompt(createdCtx, { toolRoot: fakeToolRoot });
      assert.equal(savedKickoff.ok, true);
      assert.equal(savedKickoff.source, 'saved');
      assert.equal(savedKickoff.kind, 'kickoff');
      assert.equal(savedKickoff.prompt, created.kickoffPrompt);

      // 2. Deleting setup-prompt.md reconstructs kickoff prompt with GDD & imported assets metadata
      fs.unlinkSync(createdPromptPath);
      fs.writeFileSync(path.join(created.project.gameDir, 'docs', 'GAME_DESIGN.md'), '# Design\nCore loop.\n', 'utf-8');
      fs.writeFileSync(
        path.join(created.project.gameDir, 'docs', 'imported_assets.json'),
        JSON.stringify({
          source_kind: 'zip',
          source_label: 'starter-pack.zip',
          copied_count: 2,
          by_modality: { visual: 2, audio: 0, model: 0, other: 0 },
          files: ['assets/hero.png', 'assets/tile.png'],
        }),
        'utf-8'
      );
      const reconstructedKickoff = getProjectSetupPrompt(createdCtx, { toolRoot: fakeToolRoot });
      assert.equal(reconstructedKickoff.ok, true);
      assert.equal(reconstructedKickoff.source, 'reconstructed');
      assert.equal(reconstructedKickoff.kind, 'kickoff');
      assert.match(reconstructedKickoff.prompt, /# New Game Kickoff: Prompt Persist Game/);
      assert.match(reconstructedKickoff.prompt, /docs\/GAME_DESIGN\.md/);
      assert.match(reconstructedKickoff.prompt, /docs\/imported_assets\.json/);

      // 3. Attached project saves integration prompt on first attach, stays non-destructive on re-attach, and reconstructs when deleted
      const existingDir = path.join(root, 'attached-prompt-game');
      fs.mkdirSync(path.join(existingDir, 'assets'), { recursive: true });
      fs.mkdirSync(path.join(existingDir, 'data'), { recursive: true });
      const attached = attachExistingProject(
        {
          gameDir: existingDir,
          title: 'Attached Prompt Game',
          genre: 'other',
          engine: 'phaser',
          dataFormat: 'json',
          assetsDir: 'assets',
          dataDir: 'data',
          tabs: ['assets', 'tuning', 'captures', 'performance', 'pipeline'],
        },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );
      const attachedPromptPath = path.join(existingDir, SETUP_PROMPT_REL_PATH);
      assert.ok(attached.createdFiles.includes(SETUP_PROMPT_REL_PATH));
      assert.equal(fs.readFileSync(attachedPromptPath, 'utf-8'), attached.integrationPrompt);

      const attachedAgain = attachExistingProject(
        {
          gameDir: existingDir,
          title: 'Attached Prompt Game',
          genre: 'other',
          engine: 'phaser',
          dataFormat: 'json',
          assetsDir: 'assets',
          dataDir: 'data',
          tabs: ['assets', 'tuning', 'captures', 'performance', 'pipeline'],
        },
        { toolRoot: fakeToolRoot, registryPath: regPath }
      );
      assert.equal(attachedAgain.createdFiles.length, 0);

      const attachedCtx = loadStudioContextForDir(existingDir);
      const savedIntegration = getProjectSetupPrompt(attachedCtx, { toolRoot: fakeToolRoot });
      assert.equal(savedIntegration.source, 'saved');
      assert.equal(savedIntegration.kind, 'integration');
      assert.equal(savedIntegration.prompt, attached.integrationPrompt);

      fs.unlinkSync(attachedPromptPath);
      const reconstructedIntegration = getProjectSetupPrompt(attachedCtx, { toolRoot: fakeToolRoot });
      assert.equal(reconstructedIntegration.source, 'reconstructed');
      assert.equal(reconstructedIntegration.kind, 'integration');
      assert.match(reconstructedIntegration.prompt, /# Mise Maker Integration: Attached Prompt Game/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('persists mixed and non-binary per-modality sourcing policies without forcing default priority tiers', async () => {
    const root = makeTempDir('mise-modality-sourcing-');
    const regPath = path.join(root, 'projects.json');
    const fakeToolRoot = path.join(root, 'mise-maker');
    fs.mkdirSync(fakeToolRoot, { recursive: true });
    try {
      // 1. Mixed binary split: AI visuals + CC0 audio
      const mixedReq = createDefaultProjectRequest(root);
      mixedReq.title = 'Hybrid Audio Visual';
      mixedReq.slug = 'hybrid-av';
      mixedReq.engine = 'three';
      mixedReq.initGit = false;
      mixedReq.sourcing = {
        ...mixedReq.sourcing,
        allow_open_source: true,
        allow_paid_packs: false,
        allow_ai_generation: true,
        by_modality: {
          visual: { allow_open_source: false, allow_paid_packs: false, allow_ai_generation: true },
          audio: { allow_open_source: true, allow_paid_packs: false, allow_ai_generation: false },
        },
      };

      const mixed = await createNewProject(mixedReq, {
        toolRoot: fakeToolRoot,
        registryPath: regPath,
      });

      const mixedPipe = JSON.parse(
        fs.readFileSync(path.join(mixed.project.gameDir, 'pipeline.config.json'), 'utf-8')
      ) as PipelineConfig;
      assert.equal(mixedPipe.sourcing.allow_open_source, true);
      assert.equal(mixedPipe.sourcing.allow_paid_packs, false);
      assert.equal(mixedPipe.sourcing.allow_ai_generation, true);
      assert.deepEqual(mixedPipe.sourcing.by_modality, {
        visual: { allow_open_source: false, allow_paid_packs: false, allow_ai_generation: true },
        audio: { allow_open_source: true, allow_paid_packs: false, allow_ai_generation: false },
      });
      assert.equal(mixedPipe.visual.default_tier, '');
      assert.equal(mixedPipe.audio.default_tier, '');
      assert.equal(mixedPipe.target_tiers.visual.find((t) => t.value === 'ai-generate-fast')?.enabled, true);
      assert.equal(mixedPipe.target_tiers.visual.find((t) => t.value === 'tier0-opensource')?.enabled, false);
      assert.equal(mixedPipe.target_tiers.model.find((t) => t.value === 'ai-3d')?.enabled, true);
      assert.equal(mixedPipe.target_tiers.model.find((t) => t.value === 'tier0-opensource')?.enabled, false);
      assert.equal(mixedPipe.target_tiers.audio.find((t) => t.value === 'tier0-opensource')?.enabled, true);
      assert.equal(mixedPipe.target_tiers.audio.find((t) => t.value === 'ai-sfx')?.enabled, false);

      assert.doesNotMatch(mixed.kickoffPrompt, /Primary Visual Sourcing:/);
      assert.doesNotMatch(mixed.kickoffPrompt, /Primary Audio Sourcing:/);
      assert.match(mixed.kickoffPrompt, /Visual Assets \(2D \/ 3D\) — Allowed:.*AI asset generation/);
      assert.match(mixed.kickoffPrompt, /Visual Assets \(2D \/ 3D\) — Do NOT Use:.*Open-source \/ CC0/);
      assert.match(mixed.kickoffPrompt, /Audio Assets \(SFX \/ Music\) — Allowed:.*Open-source \/ CC0/);
      assert.match(mixed.kickoffPrompt, /Audio Assets \(SFX \/ Music\) — Do NOT Use:.*AI asset generation/);
      assert.match(mixed.kickoffPrompt, /ASSET_PIPELINE\.md/);

      // Round-trip via reconstructed setup prompt
      fs.unlinkSync(path.join(mixed.project.gameDir, SETUP_PROMPT_REL_PATH));
      const mixedCtx = loadStudioContextForDir(mixed.project.gameDir);
      const recon = getProjectSetupPrompt(mixedCtx, { toolRoot: fakeToolRoot });
      assert.equal(recon.source, 'reconstructed');
      assert.match(recon.prompt, /Visual Assets \(2D \/ 3D\) — Allowed:.*AI asset generation/);
      assert.match(recon.prompt, /Audio Assets \(SFX \/ Music\) — Allowed:.*Open-source \/ CC0/);
      assert.doesNotMatch(recon.prompt, /Primary Visual Sourcing:/);

      // 2. Non-binary visuals (CC0 + AI) with CC0-only audio
      const nonBinReq = createDefaultProjectRequest(root);
      nonBinReq.title = 'Blend Visuals';
      nonBinReq.slug = 'blend-visuals';
      nonBinReq.engine = 'phaser';
      nonBinReq.initGit = false;
      nonBinReq.sourcing = {
        ...nonBinReq.sourcing,
        allow_open_source: true,
        allow_paid_packs: false,
        allow_ai_generation: true,
        by_modality: {
          visual: { allow_open_source: true, allow_paid_packs: false, allow_ai_generation: true },
          audio: { allow_open_source: true, allow_paid_packs: false, allow_ai_generation: false },
        },
      };

      const nonBin = await createNewProject(nonBinReq, {
        toolRoot: fakeToolRoot,
        registryPath: regPath,
      });
      const nonBinPipe = JSON.parse(
        fs.readFileSync(path.join(nonBin.project.gameDir, 'pipeline.config.json'), 'utf-8')
      ) as PipelineConfig;
      assert.equal(nonBinPipe.target_tiers.visual.find((t) => t.value === 'tier0-opensource')?.enabled, true);
      assert.equal(nonBinPipe.target_tiers.visual.find((t) => t.value === 'ai-generate-fast')?.enabled, true);
      assert.equal(nonBinPipe.target_tiers.audio.find((t) => t.value === 'tier0-opensource')?.enabled, true);
      assert.equal(nonBinPipe.target_tiers.audio.find((t) => t.value === 'ai-sfx')?.enabled, false);
      assert.match(nonBin.kickoffPrompt, /Visual Assets \(2D \/ 3D\) — Allowed:.*Open-source \/ CC0.*AI asset generation/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
