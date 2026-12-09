import assert from 'node:assert/strict';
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
import {
  attachExistingProject,
  createNewProject,
  discoverProjects,
  inspectExistingProject,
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
      toolRoot: '/tmp/director-console',
    });

    assert.match(prompt, /\[DESCRIBE YOUR GAME HERE/);
    assert.match(prompt, /`\/tmp\/games\/orbital-deck`/);
    assert.match(prompt, /Disabled Studio Tabs.*`sprites`.*`levels`.*`combat`/);
    assert.match(prompt, /Do NOT Use:.*AI asset generation/);
    assert.match(prompt, /do NOT build a `data_codec` RON bridge/);
  });

  it('embeds user pitch verbatim when provided', () => {
    const req = createDefaultProjectRequest('/tmp/games');
    req.title = 'Tidebreaker';
    req.slug = 'tidebreaker';
    req.pitch = 'A cozy lighthouse deckbuilder about guiding ships through fog.';

    const prompt = buildKickoffPrompt(req, {
      gameDir: '/tmp/games/tidebreaker',
      toolRoot: '/tmp/director-console',
    });

    assert.ok(prompt.includes('A cozy lighthouse deckbuilder about guiding ships through fog.'));
    assert.ok(!prompt.includes('[DESCRIBE YOUR GAME HERE'));
  });
});

describe('projects server module', () => {
  it('scaffolds a JSON strategy game with custom sourcing and rejects duplicates with 409', async () => {
    const root = makeTempDir('dc-proj-test-');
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
      req.sourcing.allow_drive_reuse = true;
      req.sourcing.allow_open_source = true;
      req.visualStyle = 'stylized-2d';
      req.initGit = false;

      const res = await createNewProject(req, {
        toolRoot: path.join(root, 'director-console'),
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
      assert.deepEqual(studioCfg.tabs, ['assets', 'tuning', 'captures', 'pipeline']);
      assert.equal(studioCfg.codec, undefined);
      assert.deepEqual(studioCfg.commands?.play, ['npm', 'run', 'dev']);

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
            toolRoot: path.join(root, 'director-console'),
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
    const fakeToolRoot = path.join(root, 'director-console');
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
        toolRoot: path.join(root, 'director-console'),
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
    const fakeToolRoot = path.join(root, 'director-console');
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
});
