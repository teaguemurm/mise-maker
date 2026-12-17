import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  loadStudioContextForDir,
  normalizeTabsList,
  updateTabsConfigAtomic,
} from './config.ts';
import {
  inferCodecKinds,
  listAllTuningFiles,
  readTuningFile,
  writeTuningFile,
} from './gameData.ts';
import {
  type LedgerStateCache,
  readLedgerSync,
  updateSectionVerdict,
} from './ledger.ts';

function makeTempGame(extraConfig: Record<string, unknown> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-tuning-test-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify(
      {
        project: 'test-game',
        title: 'Test Game',
        genre: '3d-action-rpg',
        dataFormat: 'json',
        tabs: ['assets', 'captures', 'pipeline'],
        ...extraConfig,
      },
      null,
      2
    ),
    'utf-8'
  );
  return dir;
}

describe('workspace modules config', () => {
  it('always preserves core tabs, preserves valid custom tab slugs, and filters invalid IDs', () => {
    assert.deepEqual(normalizeTabsList([]), ['assets', 'tuning', 'captures', 'performance', 'pipeline']);
    assert.deepEqual(normalizeTabsList(['combat', 'deck-balancer', '../bad', 'INVALID!', 'sprites']), [
      'assets',
      'tuning',
      'sprites',
      'combat',
      'deck-balancer',
      'captures',
      'performance',
      'pipeline',
    ]);
  });

  it('persists toggled labs atomically to studio.config.json', () => {
    const dir = makeTempGame();
    try {
      const ctx = loadStudioContextForDir(dir);
      const updated = updateTabsConfigAtomic(ctx, ['levels', 'combat']);
      assert.deepEqual(updated, ['assets', 'tuning', 'levels', 'combat', 'captures', 'performance', 'pipeline']);

      const reloaded = loadStudioContextForDir(dir);
      assert.deepEqual(reloaded.config.tabs, ['assets', 'tuning', 'levels', 'combat', 'captures', 'performance', 'pipeline']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('universal tuning data inspector', () => {
  it('infers codec kinds from explicit map, stem, and singularized parent folder', () => {
    const dir = makeTempGame({
      dataFormat: 'ron',
      codec: {
        bin: 'target/debug/data_codec',
        kinds: { 'custom/special.ron': 'boss_table' },
      },
    });
    try {
      const ctx = loadStudioContextForDir(dir);
      assert.deepEqual(inferCodecKinds(ctx, 'weapons.ron'), ['weapons']);
      assert.deepEqual(inferCodecKinds(ctx, 'levels/wing_01.ron'), ['wing_01', 'level', 'levels']);
      assert.deepEqual(inferCodecKinds(ctx, 'sprites/hero.ron'), ['hero', 'sprite', 'sprites']);
      assert.deepEqual(inferCodecKinds(ctx, 'custom/special.ron')[0], 'boss_table');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists, reads, and writes structured JSON and falls back to raw mode for codec-less RON', async () => {
    const dir = makeTempGame();
    try {
      fs.mkdirSync(path.join(dir, 'data', 'balance'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'data', 'weapons.json'),
        JSON.stringify({ starter: 'pistol', weapons: [{ id: 'pistol', damage: 25 }] }, null, 2),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, 'data', 'balance', 'waves.ron'),
        '(base_hp: 150.0, max_alive: 18)\n',
        'utf-8'
      );

      const ctx = loadStudioContextForDir(dir);
      const list = listAllTuningFiles(ctx);
      assert.deepEqual(
        list.map((f) => f.rel),
        ['balance/waves.ron', 'weapons.json']
      );

      // Structured JSON read + write
      const jsonDoc = await readTuningFile(ctx, 'weapons.json');
      assert.equal(jsonDoc.mode, 'structured');
      assert.equal(jsonDoc.format, 'json');
      assert.equal((jsonDoc.data as { starter: string }).starter, 'pistol');

      const savedJson = await writeTuningFile(ctx, {
        path: 'weapons.json',
        mode: 'structured',
        data: { starter: 'pistol', weapons: [{ id: 'pistol', damage: 40 }] },
      });
      assert.equal(
        (savedJson.data as { weapons: Array<{ damage: number }> }).weapons[0].damage,
        40
      );

      // RON without codec falls back cleanly to raw mode
      const ronDoc = await readTuningFile(ctx, 'balance/waves.ron');
      assert.equal(ronDoc.mode, 'raw');
      assert.equal(ronDoc.format, 'ron');
      assert.match(ronDoc.rawText, /base_hp: 150\.0/);

      const savedRon = await writeTuningFile(ctx, {
        path: 'balance/waves.ron',
        mode: 'raw',
        rawText: '(base_hp: 175.0, max_alive: 22)\n',
      });
      assert.match(savedRon.rawText, /base_hp: 175\.0/);

      // Path traversal must be denied with 403
      await assert.rejects(
        () => readTuningFile(ctx, '../studio.config.json'),
        (err: unknown) =>
          Boolean(err && typeof err === 'object' && (err as { statusCode?: number }).statusCode === 403)
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists data_reviews entries in the review ledger', () => {
    const dir = makeTempGame();
    try {
      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = {
        ledger: readLedgerSync(ctx.ledgerPath),
        items: [],
        waveformCache: new Map(),
      };
      updateSectionVerdict(ctx, cache, 'data_reviews', {
        key: 'weapons.json::pistol',
        status: 'edit',
        tags: ['too-low', 'balance'],
        note: 'Bump base damage from 25 to 35',
      });

      const reloaded = readLedgerSync(ctx.ledgerPath);
      assert.equal(reloaded.data_reviews['weapons.json::pistol'].status, 'edit');
      assert.deepEqual(reloaded.data_reviews['weapons.json::pistol'].tags, ['balance', 'too-low']);
      assert.equal(reloaded.data_reviews['weapons.json::pistol'].note, 'Bump base damage from 25 to 35');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('attaches git_changed and git_status to data files inside a git repo', () => {
    const dir = makeTempGame();
    try {
      fs.mkdirSync(path.join(dir, 'data', 'balance'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'data', 'weapons.json'), JSON.stringify({ weapons: [{ id: 'pistol' }] }, null, 2));
      fs.writeFileSync(path.join(dir, 'data', 'balance', 'waves.ron'), '(base_hp: 100)\n');

      execFileSync('git', ['-C', dir, 'init', '-q']);
      execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
      execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
      execFileSync('git', ['-C', dir, 'add', '.']);
      execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'init']);

      // Modify weapons.json and add a brand-new world_gen.json
      fs.writeFileSync(path.join(dir, 'data', 'weapons.json'), JSON.stringify({ weapons: [] }, null, 2));
      fs.writeFileSync(path.join(dir, 'data', 'world_gen.json'), JSON.stringify({ seed: 42 }, null, 2));

      const ctx = loadStudioContextForDir(dir);
      const files = listAllTuningFiles(ctx);
      const weapons = files.find((f) => f.rel === 'weapons.json');
      const worldGen = files.find((f) => f.rel === 'world_gen.json');
      const waves = files.find((f) => f.rel === 'balance/waves.ron');

      assert.equal(weapons?.git_changed, true);
      assert.equal(weapons?.git_status, 'modified');
      assert.equal(worldGen?.git_changed, true);
      assert.equal(worldGen?.git_status, 'untracked');
      assert.equal(waves?.git_changed, false);
      assert.equal(waves?.git_status, null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
