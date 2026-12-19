import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ingestPlaytestCapture } from './captures.ts';
import { loadStudioContextForDir, updateAssetsIgnoreAtomic } from './config.ts';
import {
  type LedgerStateCache,
  manageAssetGroups,
  promoteAssetOption,
  proposeAssetOptions,
  updateAssetVerdict,
} from './ledger.ts';
import {
  matchesAssetIgnore,
  readAssetFileMeta,
  readWavMetadata,
  scanAssetsNode,
  scanLocalAssetLibrary,
} from './nodeAssetScanner.ts';
import { readProvenancePayload } from './pipeline.ts';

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
      assert.match(res.rel, /^[^/]+\/phaser_.*\.png$/);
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

  it('extracts WAV audio duration/sample-rate/channels/peak_db and GLB triangle/node counts', () => {
    const dir = makeTempGame();
    try {
      // Build a minimal 16-bit mono 44100Hz 0.5s WAV file
      const sr = 44100;
      const samples = sr / 2;
      const wavBuf = Buffer.alloc(44 + samples * 2);
      wavBuf.write('RIFF', 0);
      wavBuf.writeUInt32LE(36 + samples * 2, 4);
      wavBuf.write('WAVEfmt ', 8);
      wavBuf.writeUInt32LE(16, 16);
      wavBuf.writeUInt16LE(1, 20);
      wavBuf.writeUInt16LE(1, 22);
      wavBuf.writeUInt32LE(sr, 24);
      wavBuf.writeUInt32LE(sr * 2, 28);
      wavBuf.writeUInt16LE(2, 32);
      wavBuf.writeUInt16LE(16, 34);
      wavBuf.write('data', 36);
      wavBuf.writeUInt32LE(samples * 2, 40);
      wavBuf.writeInt16LE(16384, 44); // ~ -6.0 dBFS peak
      fs.mkdirSync(path.join(dir, 'assets', 'audio'), { recursive: true });
      const wavPath = path.join(dir, 'assets', 'audio', 'hit.wav');
      fs.writeFileSync(wavPath, wavBuf);

      const parsedWav = readWavMetadata(wavPath);
      assert.ok(parsedWav);
      assert.equal(parsedWav.sample_rate, 44100);
      assert.equal(parsedWav.channels, 1);
      assert.ok(Math.abs(parsedWav.duration_sec - 0.5) < 0.01);
      assert.ok(parsedWav.peak_db > -7 && parsedWav.peak_db < -5);

      // Minimal valid GLB with 2 triangles & 2 nodes
      const gltfJson = JSON.stringify({
        asset: { version: '2.0' },
        nodes: [{ name: 'root' }, { name: 'mesh', mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
        accessors: [{ count: 6 }],
      });
      const jsonPad = Buffer.from(gltfJson.padEnd(Math.ceil(gltfJson.length / 4) * 4, ' '), 'utf-8');
      const glbBuf = Buffer.alloc(20 + jsonPad.length);
      glbBuf.write('glTF', 0);
      glbBuf.writeUInt32LE(2, 4);
      glbBuf.writeUInt32LE(glbBuf.length, 8);
      glbBuf.writeUInt32LE(jsonPad.length, 12);
      glbBuf.writeUInt32LE(0x4e4f534a, 16);
      jsonPad.copy(glbBuf, 20);
      fs.mkdirSync(path.join(dir, 'assets', 'models'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'assets', 'models', 'relic.glb'), glbBuf);

      const ctx = loadStudioContextForDir(dir);
      const { items } = scanAssetsNode(ctx);
      const audioItem = items.find((i) => i.rel === 'audio/hit.wav');
      const modelItem = items.find((i) => i.rel === 'models/relic.glb');
      assert.equal(audioItem?.meta?.sample_rate, 44100);
      assert.equal(audioItem?.meta?.channels, 1);
      assert.ok(Number(audioItem?.meta?.duration_sec) >= 0.49);
      assert.equal(modelItem?.meta?.triangles, 2);
      assert.equal(modelItem?.meta?.nodes, 2);
      assert.equal(modelItem?.meta?.has_bbmodel, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores Unity Library/.meta artifacts and classifies .fbx and .obj files as 3D models', () => {
    const dir = makeTempGame();
    try {
      fs.mkdirSync(path.join(dir, 'Assets', 'Models'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'Assets', 'Library'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'Assets', 'Models', 'crate.fbx'), Buffer.from('Kaydara FBX Binary'));
      fs.writeFileSync(path.join(dir, 'Assets', 'Models', 'crate.fbx.meta'), 'fileFormatVersion: 2\nguid: abc123\n');
      fs.writeFileSync(path.join(dir, 'Assets', 'Models', 'pillar.obj'), 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
      fs.writeFileSync(path.join(dir, 'Assets', 'Library', 'cached.png'), makeMinimalPng(32, 32));
      fs.writeFileSync(
        path.join(dir, 'studio.config.json'),
        JSON.stringify({
          project: 'unity-scan-test',
          title: 'Unity Scan Test',
          genre: '3d-action',
          assetsDir: 'Assets',
          dataDir: 'Assets/StreamingAssets',
          capturesDir: 'docs/captures',
          ledgerPath: 'docs/review_ledger.json',
          tabs: ['assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'],
          dataFormat: 'json',
        }),
        'utf-8'
      );

      const ctx = loadStudioContextForDir(dir);
      const { items } = scanAssetsNode(ctx);
      assert.equal(items.find((i) => i.rel.endsWith('crate.fbx'))?.modality, 'model');
      const objItem = items.find((i) => i.rel.endsWith('pillar.obj'));
      assert.equal(objItem?.modality, 'model');
      assert.equal(objItem?.meta?.has_bbmodel, false, '.obj models must never report has_bbmodel=true');
      assert.equal(items.some((i) => i.rel.endsWith('.meta')), false, 'Unity .meta files must be ignored');
      assert.equal(items.some((i) => i.rel.includes('Library/')), false, 'Unity Library/ dir must be ignored');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('proposes multiple options (existing & brand-new), promotes winner with provenance & staging cleanup, and rejects traversal', async () => {
    const dir = makeTempGame();
    try {
      const heroPath = path.join(dir, 'assets', 'sprites', 'hero.png');
      fs.writeFileSync(heroPath, makeMinimalPng(32, 32, 1));
      fs.mkdirSync(path.join(dir, 'assets', '_staging', 'sprites'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'assets', '_staging', 'items'), { recursive: true });

      const opt1Buf = makeMinimalPng(64, 64, 11);
      const opt2Buf = makeMinimalPng(64, 64, 22);
      const relic1Buf = makeMinimalPng(48, 48, 33);
      const relic2Buf = makeMinimalPng(48, 48, 44);
      fs.writeFileSync(path.join(dir, 'assets', '_staging', 'sprites', 'hero_c1.png'), opt1Buf);
      fs.writeFileSync(path.join(dir, 'assets', '_staging', 'sprites', 'hero_c2.png'), opt2Buf);
      fs.writeFileSync(path.join(dir, 'assets', '_staging', 'items', 'relic_a.png'), relic1Buf);
      fs.writeFileSync(path.join(dir, 'assets', '_staging', 'items', 'relic_b.png'), relic2Buf);

      const ctx = loadStudioContextForDir(dir);
      const initial = scanAssetsNode(ctx);
      const cache: LedgerStateCache = {
        ledger: initial.ledger,
        items: initial.items,
        waveformCache: new Map(),
      };

      // Staging metadata helper reads PNG dimensions
      const stagedMeta = readAssetFileMeta(
        path.join(dir, 'assets', '_staging', 'sprites', 'hero_c1.png'),
        'visual'
      );
      assert.equal(stagedMeta.width, 64);
      assert.equal(stagedMeta.height, 64);

      // 1. Propose 2 options replacing existing hero.png
      const heroProp = await proposeAssetOptions(ctx, cache, {
        targetRel: 'sprites/hero.png',
        summary: 'Two stronger silhouettes for dark tiles',
        options: [
          {
            candidateRel: 'sprites/hero_c1.png',
            label: 'Crimson Cloak',
            note: 'Warm cloak separation',
            source: 'AI Fast · seed 1',
            provenance: {
              source_type: 'ai_generated',
              license: 'Generated-In-House',
              author: 'Studio',
              pack_name: 'Hero Pass',
              source_url: '',
              attribution_required: false,
            },
          },
          {
            candidateRel: 'sprites/hero_c2.png',
            label: 'Bronze Guard',
            note: 'Earthy armor tone',
            source: 'CC0 kitbash',
          },
        ],
      });
      assert.equal(heroProp.isNewAsset, false);
      assert.equal(heroProp.optionCount, 2);
      assert.equal(heroProp.item?.status, 're-review');
      assert.equal(heroProp.item?.candidates?.length, 2);
      assert.equal(heroProp.item?.candidates?.[0].label, 'Crimson Cloak');
      assert.equal(heroProp.item?.candidates?.[0].meta.width, 64);

      // 2. Propose 2 options for a brand-new asset slot not yet in assets/
      const relicProp = await proposeAssetOptions(ctx, cache, {
        targetRel: 'items/sunstone_relic.png',
        summary: 'New relic icon directions',
        options: [
          { candidateRel: 'items/relic_a.png', label: 'Amber Crystal' },
          { candidateRel: 'items/relic_b.png', label: 'Solar Medallion' },
        ],
      });
      assert.equal(relicProp.isNewAsset, true);
      assert.equal(relicProp.item?.is_new_proposal, true);
      assert.equal(relicProp.item?.candidates?.length, 2);
      assert.equal(relicProp.item?.status, 're-review');

      // 3. Promote Option 1 for hero.png with approve + cleanup + provenance merge
      const promotedHero = await promoteAssetOption(ctx, cache, {
        key: 'assets/sprites/hero.png',
        candidateRel: 'sprites/hero_c1.png',
        targetRel: 'sprites/hero.png',
        approve: true,
        cleanupUnchosen: true,
      });
      assert.equal(promotedHero.approved, true);
      assert.equal(promotedHero.provenanceUpdated, true);
      assert.equal(promotedHero.cleanedFiles.length, 2);
      assert.deepEqual(fs.readFileSync(heroPath), opt1Buf);
      assert.equal(fs.existsSync(path.join(dir, 'assets', '_staging', 'sprites', 'hero_c1.png')), false);
      assert.equal(fs.existsSync(path.join(dir, 'assets', '_staging', 'sprites', 'hero_c2.png')), false);

      const heroAfter = promotedHero.items.find((i) => i.key === 'assets/sprites/hero.png');
      assert.equal(heroAfter?.status, 'approved');
      assert.equal(heroAfter?.candidates, undefined);
      assert.equal(heroAfter?.meta.width, 64);

      const prov = readProvenancePayload(ctx);
      assert.equal(prov.assets['sprites/hero.png']?.pack_name, 'Hero Pass');
      assert.match(prov.creditsMarkdown, /Hero Pass/);

      // 4. Promote Option 2 for brand-new relic slot (keep in review)
      const promotedRelic = await promoteAssetOption(ctx, cache, {
        key: 'assets/items/sunstone_relic.png',
        candidateRel: 'items/relic_b.png',
        targetRel: 'items/sunstone_relic.png',
        approve: false,
        cleanupUnchosen: true,
      });
      assert.equal(promotedRelic.approved, false);
      const relicDisk = path.join(dir, 'assets', 'items', 'sunstone_relic.png');
      assert.equal(fs.existsSync(relicDisk), true);
      assert.deepEqual(fs.readFileSync(relicDisk), relic2Buf);
      const relicAfter = promotedRelic.items.find((i) => i.key === 'assets/items/sunstone_relic.png');
      assert.equal(relicAfter?.is_new_proposal, undefined);
      assert.equal(relicAfter?.status, 're-review');

      // 5. Path traversal is strictly rejected
      await assert.rejects(
        () =>
          proposeAssetOptions(ctx, cache, {
            targetRel: '../escape.png',
            summary: 'bad',
            options: [{ candidateRel: 'items/relic_a.png', label: 'bad' }],
          }),
        /Invalid targetRel/
      );
      await assert.rejects(
        () =>
          proposeAssetOptions(ctx, cache, {
            targetRel: 'sprites/hero.png',
            summary: 'bad cand',
            options: [{ candidateRel: '../../studio.config.json', label: 'bad' }],
          }),
        /traversal|not found|denied/i
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tracks mtimeMs, real git_changed status, and persists virtual asset groups across scans and operations', async () => {
    const dir = makeTempGame();
    try {
      const heroPath = path.join(dir, 'assets', 'sprites', 'hero.png');
      const shotPath = path.join(dir, 'assets', 'audio', 'rifle_shot.wav');
      const reloadPath = path.join(dir, 'assets', 'audio', 'rifle_reload.wav');
      fs.writeFileSync(heroPath, makeMinimalPng(32, 32, 1));
      fs.writeFileSync(shotPath, Buffer.from('RIFF....WAVE'));
      fs.writeFileSync(reloadPath, Buffer.from('RIFF....WAVE'));

      // Initialize git repo and commit hero.png + rifle_reload.wav, leaving rifle_shot.wav untracked
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@mise.local'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Mise Test'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['add', 'studio.config.json', 'assets/sprites/hero.png', 'assets/audio/rifle_reload.wav'], {
        cwd: dir,
        stdio: 'ignore',
      });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });

      // Modify hero.png on disk and set distinct mtimes
      fs.writeFileSync(heroPath, makeMinimalPng(32, 32, 7));
      const tOld = new Date(Date.now() - 120_000);
      const tNew = new Date(Date.now() - 5_000);
      fs.utimesSync(reloadPath, tOld, tOld);
      fs.utimesSync(shotPath, tNew, tNew);

      const ctx = loadStudioContextForDir(dir);
      const first = scanAssetsNode(ctx);
      const cache: LedgerStateCache = {
        ledger: first.ledger,
        items: first.items,
        waveformCache: new Map(),
      };

      const shot = first.items.find((i) => i.key === 'assets/audio/rifle_shot.wav');
      const reload = first.items.find((i) => i.key === 'assets/audio/rifle_reload.wav');
      const hero = first.items.find((i) => i.key === 'assets/sprites/hero.png');
      assert.ok(shot && reload && hero);
      assert.ok(shot.mtimeMs > reload.mtimeMs, 'Expected newer file to have larger mtimeMs');
      assert.equal(shot.git_changed, true);
      assert.equal(shot.git_status, 'untracked');
      assert.equal(hero.git_changed, true);
      assert.equal(hero.git_status, 'modified');
      assert.equal(reload.git_changed, false);
      assert.equal(reload.git_status, null);

      // Assign groups, rename, and ensure rescan preserves them
      manageAssetGroups(ctx, cache, {
        action: 'assign',
        keys: ['assets/audio/rifle_shot.wav', 'audio/rifle_reload.wav'],
        group: 'GunSFX',
      });
      manageAssetGroups(ctx, cache, {
        action: 'assign',
        keys: ['assets/sprites/hero.png'],
        group: 'Characters',
      });
      manageAssetGroups(ctx, cache, {
        action: 'rename',
        fromGroup: 'Characters',
        toGroup: 'Character Models',
      });

      const second = scanAssetsNode(ctx);
      assert.equal(second.items.find((i) => i.key === 'assets/audio/rifle_shot.wav')?.group, 'GunSFX');
      assert.equal(second.items.find((i) => i.key === 'assets/audio/rifle_reload.wav')?.group, 'GunSFX');
      assert.equal(second.items.find((i) => i.key === 'assets/sprites/hero.png')?.group, 'Character Models');

      // Ungroup GunSFX clears metadata without touching files on disk
      manageAssetGroups(ctx, cache, { action: 'ungroup', group: 'GunSFX' });
      assert.equal(fs.existsSync(shotPath), true);
      assert.equal(cache.items.find((i) => i.key === 'assets/audio/rifle_shot.wav')?.group, null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prunes assetsIgnore folder/glob patterns and reports ignoredCount', () => {
    const dir = makeTempGame();
    try {
      assert.equal(matchesAssetIgnore('polygon_pack/Textures/a.png', ['polygon_*']), true);
      assert.equal(matchesAssetIgnore('raw_packs/nested/b.png', ['raw_packs/**']), true);
      assert.equal(matchesAssetIgnore('models/hero.fbx', ['*.fbx']), true);
      assert.equal(matchesAssetIgnore('models/hero.glb', ['*.fbx', 'polygon_*']), false);

      fs.mkdirSync(path.join(dir, 'assets', 'sprites'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'assets', 'polygon_generic_source', 'Textures'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'assets', 'raw_packs', 'sub'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'assets', 'sprites', 'hero.png'), makeMinimalPng(32, 32));
      fs.writeFileSync(path.join(dir, 'assets', 'polygon_generic_source', 'Textures', 'wall.png'), makeMinimalPng(16, 16));
      fs.writeFileSync(path.join(dir, 'assets', 'polygon_generic_source', 'Textures', 'floor.png'), makeMinimalPng(16, 16));
      fs.writeFileSync(path.join(dir, 'assets', 'raw_packs', 'sub', 'tree.png'), makeMinimalPng(16, 16));

      const ctx = loadStudioContextForDir(dir);
      const before = scanAssetsNode(ctx);
      assert.equal(before.items.length, 4);
      assert.equal(before.ignoredCount, 0);

      const saved = updateAssetsIgnoreAtomic(ctx, ['polygon_*', 'raw_packs/**', '../escape']);
      assert.deepEqual(saved, ['polygon_*', 'raw_packs/**']);

      const after = scanAssetsNode(ctx);
      assert.deepEqual(
        after.items.map((i) => i.key),
        ['assets/sprites/hero.png']
      );
      assert.equal(after.ignoredCount, 3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('excludes case-insensitive Assets/_Staging/ from canonical items while preserving staging candidates', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-unity-staging-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'Assets', 'Audio'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'Assets', '_Staging'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'Assets', 'StreamingAssets'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'studio.config.json'),
        JSON.stringify(
          {
            project: 'unity-staging-test',
            title: 'Unity Staging Test',
            genre: 'racing',
            engine: 'unity',
            assetsDir: 'Assets',
            dataDir: 'Assets/StreamingAssets',
            capturesDir: 'docs/captures',
            ledgerPath: 'docs/review_ledger.json',
            stagingDir: 'Assets/_Staging',
            tabs: ['assets', 'tuning', 'pipeline'],
            dataFormat: 'json',
          },
          null,
          2
        ),
        'utf-8'
      );
      fs.writeFileSync(path.join(dir, 'Assets', 'Audio', 'boss_hit.ogg'), Buffer.from('OggS'));
      fs.writeFileSync(path.join(dir, 'Assets', '_Staging', 'boss_hit_v1.ogg'), Buffer.from('OggS'));

      const ctx = loadStudioContextForDir(dir);
      const res = scanAssetsNode(ctx);
      assert.deepEqual(
        res.items.map((i) => i.key),
        ['assets/Audio/boss_hit.ogg']
      );
      assert.equal(res.items[0].candidates?.length, 1);
      assert.equal(res.items[0].candidates?.[0].rel, 'boss_hit_v1.ogg');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
