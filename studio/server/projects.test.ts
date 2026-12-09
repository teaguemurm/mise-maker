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
import { createNewProject, discoverProjects } from './projects.ts';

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
      assert.deepEqual(studioCfg.tabs, ['assets', 'captures', 'pipeline']);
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
});
