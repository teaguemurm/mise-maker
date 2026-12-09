import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ingestPlaytestCapture } from './captures.ts';
import { loadStudioContextForDir } from './config.ts';
import { type LedgerStateCache, readLedgerSync, updateAssetVerdict } from './ledger.ts';
import { scanAssetsNode, scanLocalAssetLibrary } from './nodeAssetScanner.ts';

function makeMinimalPng(width: number, height: number, extraByte = 0): Buffer {
  // Valid PNG signature + IHDR chunk header carrying width & height
  const buf = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  buf[31] = extraByte;
  return buf;
}

function makeTempGame(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-nodescan-test-'));
  fs.mkdirSync(path.join(dir, 'assets', 'sprites'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', 'audio'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', '_staging'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify(
      {
        project: 'nodescan-test',
        title: 'Node Scan Test',
        genre: '2d-platformer',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        stagingDir: 'assets/_staging',
        tabs: ['assets', 'tuning', 'captures', 'pipeline'],
        dataFormat: 'json',
      },
      null,
      2
    ),
    'utf-8'
  );
  return dir;
}

describe('pure-Node asset scanner, local library indexer & browser capture ingest', () => {
  it('scans visual/audio assets, reads PNG dimensions, links staging candidates, and flips changed assets to re-review', () => {
    const dir = makeTempGame();
    try {
      const heroPath = path.join(dir, 'assets', 'sprites', 'hero.png');
      fs.writeFileSync(heroPath, makeMinimalPng(64, 48, 1));
      fs.writeFileSync(path.join(dir, 'assets', 'audio', 'jump.wav'), Buffer.from('RIFF....WAVE'));
      fs.writeFileSync(path.join(dir, 'assets', '_staging', 'hero_seed1.png'), makeMinimalPng(64, 48, 2));

      const ctx = loadStudioContextForDir(dir);
      const first = scanAssetsNode(ctx);
      assert.equal(first.items.length, 2);

      const hero = first.items.find((i) => i.key === 'assets/sprites/hero.png');
      assert.ok(hero);
      assert.equal(hero.modality, 'visual');
      assert.equal(hero.meta.width, 64);
      assert.equal(hero.meta.height, 48);
      assert.equal(hero.candidates?.length, 1);

      // Mark hero as edit with note, then overwrite file on disk
      const cache: LedgerStateCache = {
        ledger: first.ledger,
        items: first.items,
        waveformCache: new Map(),
      };
      updateAssetVerdict(ctx, cache, {
        key: 'assets/sprites/hero.png',
        status: 'edit',
        tags: ['silhouette'],
        note: 'Brighten cloak outline',
      });

      fs.writeFileSync(heroPath, makeMinimalPng(64, 48, 99));
      const second = scanAssetsNode(ctx);
      const heroAfter = second.items.find((i) => i.key === 'assets/sprites/hero.png');
      assert.ok(heroAfter);
      assert.equal(heroAfter.status, 're-review');
      assert.equal(heroAfter.previous_notes.length, 1);
      assert.equal(heroAfter.previous_notes[0].note, 'Brighten cloak outline');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('indexes a local asset library into docs/local_asset_inventory.json', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-locallib-test-'));
    try {
      const lib = path.join(root, 'library');
      fs.mkdirSync(path.join(lib, 'kenney-rpg', 'tiles'), { recursive: true });
      fs.mkdirSync(path.join(lib, 'sfx'), { recursive: true });
      fs.writeFileSync(path.join(lib, 'kenney-rpg', 'LICENSE.txt'), 'CC0\n');
      fs.writeFileSync(path.join(lib, 'kenney-rpg', 'tiles', 'grass.png'), makeMinimalPng(16, 16));
      fs.writeFileSync(path.join(lib, 'sfx', 'hit.ogg'), Buffer.from('OggS'));

      const outPath = path.join(root, 'docs', 'local_asset_inventory.json');
      const inv = scanLocalAssetLibrary(lib, outPath);

      assert.equal(inv.totalFiles, 2);
      assert.equal(inv.counts.visual, 1);
      assert.equal(inv.counts.audio, 1);
      assert.deepEqual(inv.licenseFiles, ['kenney-rpg/LICENSE.txt']);
      assert.equal(inv.items.find((i) => i.rel.endsWith('grass.png'))?.width, 16);
      assert.ok(fs.existsSync(outPath));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('ingests a browser PNG capture + meta.json atomically and rejects invalid signatures', () => {
    const dir = makeTempGame();
    try {
      const ctx = loadStudioContextForDir(dir);
      const pngBase64 = `data:image/png;base64,${makeMinimalPng(320, 180).toString('base64')}`;

      const res = ingestPlaytestCapture(ctx, {
        pngBase64,
        namePrefix: 'phaser',
        meta: {
          source: 'hotkey',
          level_id: 'stage_01',
          camera: { x: 100, y: 200, zoom: 2 },
          viewport: { width: 320, height: 180 },
        },
      });

      assert.equal(res.ok, true);
      assert.match(res.rel, /^phaser_.*\.png$/);
      assert.ok(fs.existsSync(path.join(ctx.capturesDir, res.rel)));
      const metaPath = path.join(ctx.capturesDir, res.rel.replace(/\.png$/, '.meta.json'));
      assert.ok(fs.existsSync(metaPath));
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { level_id: string };
      assert.equal(meta.level_id, 'stage_01');

      assert.throws(
        () =>
          ingestPlaytestCapture(ctx, {
            pngBase64: Buffer.from('not a png').toString('base64'),
          }),
        /Invalid PNG signature/
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
