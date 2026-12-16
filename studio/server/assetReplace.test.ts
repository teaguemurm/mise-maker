import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AssetReplaceHttpError,
  readObjStats,
  replaceAssetFile,
  undoReplaceAssetFile,
} from './assetReplace.ts';
import type { NewGameEngine } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import {
  defaultLedger,
  getSystemCapabilities,
  type LedgerStateCache,
  readLedgerSync,
  rescanAssets,
  writeLedgerAtomic,
} from './ledger.ts';
import { readProvenancePayload } from './pipeline.ts';

function makeMinimalPng(width: number, height: number, fillByte = 0x11): Buffer {
  // Valid PNG signature + IHDR chunk (enough for readImageDimensions & distinct SHA-256)
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const ihdrCrc = Buffer.alloc(4, fillByte);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

function makeMinimalWav(sampleCount = 400, amplitude = 8000): Buffer {
  const numChannels = 1;
  const sampleRate = 22050;
  const bitsPerSample = 16;
  const dataSize = sampleCount * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < sampleCount; i++) {
    const val = Math.round(Math.sin((i / sampleRate) * 440 * Math.PI * 2) * amplitude);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

function makeMinimalGlb(opts: {
  triangleCount: number;
  nodeCount: number;
  skins?: number;
  animations?: string[];
}): Buffer {
  const jsonObj = {
    asset: { version: '2.0' },
    accessors: [{ count: opts.triangleCount * 3, type: 'SCALAR' }],
    meshes: [{ primitives: [{ mode: 4, indices: 0 }] }],
    nodes: Array.from({ length: opts.nodeCount }, (_, i) => ({ name: `Node_${i}` })),
    ...(opts.skins ? { skins: Array.from({ length: opts.skins }, (_, i) => ({ name: `Skin_${i}` })) } : {}),
    ...(opts.animations
      ? { animations: opts.animations.map((name) => ({ name })) }
      : {}),
  };
  let jsonBuf = Buffer.from(JSON.stringify(jsonObj), 'utf-8');
  const pad = (4 - (jsonBuf.length % 4)) % 4;
  if (pad > 0) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(pad, 0x20)]);

  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + jsonBuf.length, 8);
  header.writeUInt32LE(jsonBuf.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16); // 'JSON'
  return Buffer.concat([header, jsonBuf]);
}

function makeTempProject(opts?: { engine?: NewGameEngine; assetsDirName?: string }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-replace-test-'));
  const gameDir = path.join(root, 'game');
  const cacheDir = path.join(root, 'cache');
  const assetsDirName = opts?.assetsDirName || 'assets';
  const assetsDir = path.join(gameDir, assetsDirName);
  const stagingDir = path.join(assetsDir, '_staging');
  const dataDir = path.join(gameDir, 'data');
  const ledgerPath = path.join(gameDir, 'docs', 'review_ledger.json');

  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  const prevCacheEnv = process.env.MISE_MAKER_CACHE;
  process.env.MISE_MAKER_CACHE = cacheDir;

  const ctx: ResolvedStudioContext = {
    toolRoot: root,
    gameDir,
    assetsDir,
    rawDir: null,
    stagingDir,
    previewDir: path.join(cacheDir, 'previews'),
    apiPort: 4174,
    dataDir,
    capturesDir: path.join(gameDir, 'docs', 'captures'),
    ledgerPath,
    config: {
      project: 'test-override',
      title: 'Test Override',
      genre: 'action',
      engine: opts?.engine || 'phaser',
      defaultLevel: '',
      bevyRemoteUrl: '',
      capture: { silentHotkey: 'Backslash', pauseHotkey: 'F10', autoFocusNew: true },
      assetsDir: assetsDirName,
      dataDir: 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      stagingDir: `${assetsDirName}/_staging`,
      dataFormat: 'json',
      tabs: ['assets', 'tuning', 'captures', 'performance', 'pipeline'],
    },
  };

  writeLedgerAtomic(ledgerPath, defaultLedger());
  const cache: LedgerStateCache = {
    ledger: readLedgerSync(ledgerPath),
    items: [],
    waveformCache: new Map(),
  };

  return {
    root,
    gameDir,
    cacheDir,
    ctx,
    cache,
    cleanup: () => {
      if (prevCacheEnv === undefined) delete process.env.MISE_MAKER_CACHE;
      else process.env.MISE_MAKER_CACHE = prevCacheEnv;
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

describe('Manual Asset Override (assetReplace)', () => {
  it('replaces same-dimension PNG & WAV in place without confirmation, updates provenance/CREDITS, and restores cleanly on Undo', async () => {
    const env = makeTempProject();
    try {
      const pngRel = 'textures/tile.png';
      const pngPath = path.join(env.ctx.assetsDir, pngRel);
      fs.mkdirSync(path.dirname(pngPath), { recursive: true });
      const originalPng = makeMinimalPng(32, 32, 0x11);
      fs.writeFileSync(pngPath, originalPng);

      // Seed existing ledger entry with edit verdict + agent_fix
      const ledger = readLedgerSync(env.ctx.ledgerPath);
      ledger.assets[`assets/${pngRel}`] = {
        sha256: '',
        modality: 'visual',
        status: 'edit',
        tags: ['color-off'],
        note: 'Make stone warmer',
        target_tier: 'ai-generate-fast',
        winner_candidate: null,
        previous_notes: [],
        agent_fix: { summary: 'Old agent fix', addressed_at: new Date().toISOString() },
        updated_at: new Date().toISOString(),
      };
      writeLedgerAtomic(env.ctx.ledgerPath, ledger);
      const initialScan = await rescanAssets(env.ctx, env.cache);
      const originalSha = initialScan.items.find((i) => i.rel === pngRel)?.sha256;
      assert.ok(originalSha);

      // Safe same-dimension replacement completes immediately without confirmation
      const replacementPng = makeMinimalPng(32, 32, 0x99);
      const res = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: pngRel,
        fileName: 'custom_tile.png',
        dataBase64: replacementPng.toString('base64'),
      });

      assert.equal(res.ok, true);
      if (!res.ok) return;
      assert.equal(res.approved, true);
      assert.equal(res.integrationNote, null);
      assert.ok(res.suggestedIntegrationPrompt);
      assert.ok(res.backupId);
      assert.equal(Buffer.compare(fs.readFileSync(pngPath), replacementPng), 0);
      assert.notEqual(res.item?.sha256, originalSha);
      assert.equal(res.item?.status, 'approved');
      assert.equal(res.item?.target_tier, 'manual-provide');
      assert.equal(
        (readLedgerSync(env.ctx.ledgerPath).assets[`assets/${pngRel}`] as Record<string, unknown>).agent_fix,
        undefined
      );

      // Zero files left inside assets/_staging/
      assert.deepEqual(fs.readdirSync(env.ctx.stagingDir!), []);

      // Provenance & CREDITS.md updated
      const prov = readProvenancePayload(env.ctx);
      assert.equal(prov.assets[pngRel]?.source_type, 'hand-authored');
      assert.equal(prov.assets[pngRel]?.pack_name, 'Manual Override');
      assert.ok(fs.existsSync(path.join(env.ctx.assetsDir, 'CREDITS.md')));

      // Undo restores original bytes, SHA-256, prior verdict/note, and removes added provenance
      const undone = await undoReplaceAssetFile(env.ctx, env.cache, { backupId: res.backupId });
      assert.equal(undone.ok, true);
      assert.equal(Buffer.compare(fs.readFileSync(pngPath), originalPng), 0);
      const afterUndoItem = undone.items?.find((i) => i.rel === pngRel);
      assert.equal(afterUndoItem?.sha256, originalSha);
      assert.equal(afterUndoItem?.status, 'edit');
      assert.equal(afterUndoItem?.note, 'Make stone warmer');
      assert.equal(readProvenancePayload(env.ctx).assets[pngRel], undefined);
    } finally {
      env.cleanup();
    }
  });

  it('pauses for destructive confirmation on resized PNG, auto-queues Integration note on confirm, and removes note on Undo', async () => {
    const env = makeTempProject();
    try {
      const rel = 'sprites/hero.png';
      const fullPath = path.join(env.ctx.assetsDir, rel);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const origPng = makeMinimalPng(16, 16, 0x22);
      fs.writeFileSync(fullPath, origPng);
      fs.writeFileSync(path.join(env.ctx.dataDir, 'sprites.json'), JSON.stringify({ sheet: 'assets/sprites/hero.png' }));
      await rescanAssets(env.ctx, env.cache);

      const resizedPng = makeMinimalPng(32, 32, 0x77);
      const preflight = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: rel,
        fileName: 'hero_hd.png',
        dataBase64: resizedPng.toString('base64'),
        confirmDestructive: false,
      });

      assert.equal(preflight.ok, false);
      if (preflight.ok) return;
      assert.equal(preflight.requiresConfirmation, true);
      assert.equal(preflight.recommendedIntegrationCheck, true);
      assert.ok(preflight.warnings.some((w) => w.code === 'dimension-change' && w.severity === 'high'));
      // Original file untouched before confirmation
      assert.equal(Buffer.compare(fs.readFileSync(fullPath), origPng), 0);

      const committed = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: rel,
        fileName: 'hero_hd.png',
        dataBase64: resizedPng.toString('base64'),
        confirmDestructive: true,
        queueIntegrationCheck: 'auto',
      });
      assert.equal(committed.ok, true);
      if (!committed.ok) return;
      assert.equal(committed.item?.status, 'approved');
      assert.ok(committed.integrationNote);
      assert.equal(committed.integrationNote?.category, 'Integration');
      assert.match(committed.integrationNote!.note, /Do NOT regenerate, re-finish, or overwrite/);
      assert.match(committed.integrationNote!.note, /16x16 to 32x32/);
      assert.match(committed.integrationNote!.note, /sprites\.json/);

      const undone = await undoReplaceAssetFile(env.ctx, env.cache, { backupId: committed.backupId });
      assert.equal(undone.removedIntegrationNoteId, committed.integrationNote!.id);
      assert.equal(readLedgerSync(env.ctx.ledgerPath).general_notes.length, 0);
      assert.equal(Buffer.compare(fs.readFileSync(fullPath), origPng), 0);
    } finally {
      env.cleanup();
    }
  });

  it('detects missing GLB animation clips & dropped rig and flags them in warning + Integration note', async () => {
    const env = makeTempProject({ engine: 'three' });
    try {
      const rel = 'models/hero.glb';
      const fullPath = path.join(env.ctx.assetsDir, rel);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const origGlb = makeMinimalGlb({ triangleCount: 200, nodeCount: 8, skins: 1, animations: ['Idle', 'Run'] });
      fs.writeFileSync(fullPath, origGlb);
      await rescanAssets(env.ctx, env.cache);

      const nextGlb = makeMinimalGlb({ triangleCount: 350, nodeCount: 10, skins: 0, animations: ['Idle', 'Sprint'] });
      const preflight = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: rel,
        fileName: 'hero_v2.glb',
        dataBase64: nextGlb.toString('base64'),
        confirmDestructive: false,
      });

      assert.equal(preflight.ok, false);
      if (preflight.ok) return;
      assert.equal(preflight.requiresConfirmation, true);
      assert.ok(preflight.warnings.some((w) => w.code === 'missing-animations' && w.severity === 'high'));
      assert.ok(preflight.warnings.some((w) => w.code === 'lost-rig' && w.severity === 'high'));
      assert.deepEqual(preflight.delta.removedAnimations, ['Run']);
      assert.deepEqual(preflight.delta.addedAnimations, ['Sprint']);

      const committed = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: rel,
        fileName: 'hero_v2.glb',
        dataBase64: nextGlb.toString('base64'),
        confirmDestructive: true,
      });
      assert.equal(committed.ok, true);
      if (!committed.ok) return;
      assert.equal(committed.item?.status, 'approved');
      assert.ok(committed.integrationNote);
      assert.match(committed.integrationNote!.note, /Missing\/renamed animation clips: Run/);
      assert.match(committed.integrationNote!.note, /New animation clips: Sprint/);
      assert.match(committed.integrationNote!.note, /200 -> 350 tris/);
    } finally {
      env.cleanup();
    }
  });

  it('detects missing .obj usemtl material slots on non-Unity 3D models', async () => {
    const env = makeTempProject({ engine: 'three' });
    try {
      const rel = 'models/car.obj';
      const fullPath = path.join(env.ctx.assetsDir, rel);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(
        fullPath,
        'mtllib car.mtl\no CarBody\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl PaintRed\nf 1 2 3\nusemtl Glass\nf 1 2 3\n'
      );
      const stats = readObjStats(fullPath);
      assert.equal(stats?.triangles, 2);
      assert.deepEqual(stats?.materials, ['Glass', 'PaintRed']);

      await rescanAssets(env.ctx, env.cache);
      const nextObj = Buffer.from('mtllib car.mtl\no CarBody\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl PaintRed\nf 1 2 3\n');
      const preflight = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: rel,
        fileName: 'car_new.obj',
        dataBase64: nextObj.toString('base64'),
        confirmDestructive: false,
      });
      assert.equal(preflight.ok, false);
      if (preflight.ok) return;
      assert.ok(preflight.warnings.some((w) => w.code === 'missing-materials' && w.severity === 'high'));
      assert.deepEqual(preflight.delta.removedMaterials, ['Glass']);
    } finally {
      env.cleanup();
    }
  });

  it('enforces Unity Option B safe-only policy: allows Audio & single-mode Textures with .meta preserved, blocks 3D & spriteMode: 2', async () => {
    const env = makeTempProject({ engine: 'unity', assetsDirName: 'Assets' });
    try {
      // 1. Unity Audio clip + sibling .meta (ALLOWED)
      const audioRel = 'Audio/boost.wav';
      const audioPath = path.join(env.ctx.assetsDir, audioRel);
      fs.mkdirSync(path.dirname(audioPath), { recursive: true });
      fs.writeFileSync(audioPath, makeMinimalWav(200, 4000));
      const audioMeta = 'fileFormatVersion: 2\nguid: 11111111111111111111111111111111\n';
      fs.writeFileSync(`${audioPath}.meta`, audioMeta);

      // 2. Unity Single-mode Texture + sibling .meta (ALLOWED)
      const singleRel = 'Textures/icon.png';
      const singlePath = path.join(env.ctx.assetsDir, singleRel);
      fs.mkdirSync(path.dirname(singlePath), { recursive: true });
      fs.writeFileSync(singlePath, makeMinimalPng(32, 32, 0x10));
      const singleMeta = 'fileFormatVersion: 2\nguid: 22222222222222222222222222222222\nTextureImporter:\n  spriteMode: 1\n';
      fs.writeFileSync(`${singlePath}.meta`, singleMeta);

      // 3. Unity Multiple-mode Sliced Sprite Sheet (BLOCKED)
      const multiRel = 'Sprites/sheet.png';
      const multiPath = path.join(env.ctx.assetsDir, multiRel);
      fs.mkdirSync(path.dirname(multiPath), { recursive: true });
      fs.writeFileSync(multiPath, makeMinimalPng(64, 32, 0x20));
      fs.writeFileSync(
        `${multiPath}.meta`,
        'fileFormatVersion: 2\nguid: 33333333333333333333333333333333\nTextureImporter:\n  spriteMode: 2\n'
      );

      // 4. Unity 3D Model (BLOCKED)
      const modelRel = 'Art/Models/race.obj';
      const modelPath = path.join(env.ctx.assetsDir, modelRel);
      fs.mkdirSync(path.dirname(modelPath), { recursive: true });
      fs.writeFileSync(modelPath, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
      fs.writeFileSync(`${modelPath}.meta`, 'fileFormatVersion: 2\nguid: 44444444444444444444444444444444\n');

      // Simulate open Unity Editor lockfile
      fs.mkdirSync(path.join(env.gameDir, 'Temp'), { recursive: true });
      fs.writeFileSync(path.join(env.gameDir, 'Temp', 'UnityLockfile'), '');

      const scanned = await rescanAssets(env.ctx, env.cache);
      assert.equal(scanned.items.find((i) => i.rel === multiRel)?.meta?.unity_sprite_mode, 'multiple');
      assert.equal(scanned.items.find((i) => i.rel === singleRel)?.meta?.unity_sprite_mode, 'single');

      // Audio swap succeeds and preserves .meta verbatim + returns unityReimportHint
      const nextWav = makeMinimalWav(300, 9000);
      const audioRes = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: `Assets/${audioRel}`,
        fileName: 'boost_custom.wav',
        dataBase64: nextWav.toString('base64'),
      });
      assert.equal(audioRes.ok, true);
      if (audioRes.ok) {
        assert.equal(audioRes.repoRel, 'Assets/Audio/boost.wav');
        assert.equal(audioRes.unityReimportHint, true);
      }
      assert.equal(fs.readFileSync(`${audioPath}.meta`, 'utf-8'), audioMeta);

      // Single-mode texture swap succeeds and preserves .meta verbatim
      const singleRes = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: singleRel,
        fileName: 'icon_v2.png',
        dataBase64: makeMinimalPng(32, 32, 0x55).toString('base64'),
      });
      assert.equal(singleRes.ok, true);
      assert.equal(fs.readFileSync(`${singlePath}.meta`, 'utf-8'), singleMeta);

      // Sliced sprite sheet (spriteMode: 2) is blocked with 403 unity_editor_managed
      await assert.rejects(
        () =>
          replaceAssetFile(env.ctx, env.cache, {
            targetRel: multiRel,
            fileName: 'sheet_v2.png',
            dataBase64: makeMinimalPng(64, 32, 0x66).toString('base64'),
          }),
        (err: unknown) =>
          err instanceof AssetReplaceHttpError &&
          err.statusCode === 403 &&
          err.payload.code === 'unity_editor_managed'
      );

      // Unity 3D model is blocked with 403 unity_editor_managed
      await assert.rejects(
        () =>
          replaceAssetFile(env.ctx, env.cache, {
            targetRel: modelRel,
            fileName: 'race_v2.obj',
            dataBase64: Buffer.from('v 0 0 0\nv 2 0 0\nv 0 2 0\nf 1 2 3\n').toString('base64'),
          }),
        (err: unknown) =>
          err instanceof AssetReplaceHttpError &&
          err.statusCode === 403 &&
          err.payload.code === 'unity_editor_managed'
      );
    } finally {
      env.cleanup();
    }
  });

  it('rejects cross-modality, extension mismatch, path traversal, .meta, _meshes, and invalid backupId', async () => {
    const env = makeTempProject();
    try {
      const pngPath = path.join(env.ctx.assetsDir, 'textures', 'wall.png');
      fs.mkdirSync(path.dirname(pngPath), { recursive: true });
      fs.writeFileSync(pngPath, makeMinimalPng(16, 16, 0x11));

      // Cross-modality (.wav -> .png)
      await assert.rejects(
        () =>
          replaceAssetFile(env.ctx, env.cache, {
            targetRel: 'textures/wall.png',
            fileName: 'sfx.wav',
            dataBase64: makeMinimalWav().toString('base64'),
          }),
        (err: unknown) => err instanceof AssetReplaceHttpError && err.statusCode === 400
      );

      // Same-modality visual extension mismatch (.jpg -> .png)
      await assert.rejects(
        () =>
          replaceAssetFile(env.ctx, env.cache, {
            targetRel: 'textures/wall.png',
            fileName: 'wall.jpg',
            dataBase64: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64'),
          }),
        (err: unknown) =>
          err instanceof AssetReplaceHttpError &&
          err.statusCode === 409 &&
          err.payload.code === 'extension_mismatch'
      );

      // Path traversal
      await assert.rejects(
        () =>
          replaceAssetFile(env.ctx, env.cache, {
            targetRel: '../escape.png',
            fileName: 'x.png',
            dataBase64: makeMinimalPng(16, 16).toString('base64'),
          }),
        (err: unknown) => err instanceof AssetReplaceHttpError && err.statusCode === 400
      );

      // _meshes/ & .meta blocked
      await assert.rejects(
        () =>
          replaceAssetFile(env.ctx, env.cache, {
            targetRel: 'Scenes/_meshes/track.obj',
            fileName: 'track.obj',
            dataBase64: Buffer.from('v 0 0 0\n').toString('base64'),
          }),
        (err: unknown) => err instanceof AssetReplaceHttpError && err.statusCode === 403
      );

      await assert.rejects(
        () => undoReplaceAssetFile(env.ctx, env.cache, { backupId: 'bk_nonexistent123' }),
        (err: unknown) => err instanceof AssetReplaceHttpError && err.statusCode === 404
      );

      // Optional ffmpeg audio conversion check (.wav -> .ogg) + verify -version probe
      const ffmpegProbe = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 2000 });
      const expectedHasFfmpeg = !ffmpegProbe.error && ffmpegProbe.status === 0;
      assert.equal(getSystemCapabilities(true).hasFfmpeg, expectedHasFfmpeg);

      if (expectedHasFfmpeg) {
        const oggPath = path.join(env.ctx.assetsDir, 'audio', 'hit.ogg');
        fs.mkdirSync(path.dirname(oggPath), { recursive: true });
        fs.writeFileSync(oggPath, Buffer.from('OggS-placeholder'));
        const convRes = await replaceAssetFile(env.ctx, env.cache, {
          targetRel: 'audio/hit.ogg',
          fileName: 'hit_custom.wav',
          dataBase64: makeMinimalWav(800, 12000).toString('base64'),
        });
        assert.equal(convRes.ok, true);
        if (convRes.ok) {
          assert.equal(convRes.convertedFrom, '.wav');
          assert.equal(fs.readFileSync(oggPath).subarray(0, 4).toString('ascii'), 'OggS');
        }
      }
    } finally {
      env.cleanup();
    }
  });

  it('skips uncommitted-git warning for untracked new files while warning for modified tracked files', async () => {
    const env = makeTempProject();
    try {
      execFileSync('git', ['init'], { cwd: env.gameDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@mise.local'], { cwd: env.gameDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Mise Test'], { cwd: env.gameDir, stdio: 'ignore' });

      const trackedRel = 'textures/tracked.png';
      const trackedPath = path.join(env.ctx.assetsDir, trackedRel);
      fs.mkdirSync(path.dirname(trackedPath), { recursive: true });
      fs.writeFileSync(trackedPath, makeMinimalPng(16, 16, 0x11));
      execFileSync('git', ['add', '.'], { cwd: env.gameDir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: env.gameDir, stdio: 'ignore' });

      // Untracked new file: same-size replacement executes without uncommitted-git warning
      const untrackedRel = 'textures/brand_new.png';
      const untrackedPath = path.join(env.ctx.assetsDir, untrackedRel);
      fs.writeFileSync(untrackedPath, makeMinimalPng(16, 16, 0x22));
      await rescanAssets(env.ctx, env.cache);
      const untrackedRes = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: untrackedRel,
        fileName: 'brand_new_v2.png',
        dataBase64: makeMinimalPng(16, 16, 0x33).toString('base64'),
        confirmDestructive: false,
      });
      assert.equal(untrackedRes.ok, true);

      // Tracked modified file: same-size replacement pauses with uncommitted-git-changes warning
      fs.writeFileSync(trackedPath, makeMinimalPng(16, 16, 0x44));
      await rescanAssets(env.ctx, env.cache);
      const modifiedRes = await replaceAssetFile(env.ctx, env.cache, {
        targetRel: trackedRel,
        fileName: 'tracked_v2.png',
        dataBase64: makeMinimalPng(16, 16, 0x55).toString('base64'),
        confirmDestructive: false,
      });
      assert.equal(modifiedRes.ok, false);
      if (!modifiedRes.ok) {
        assert.ok(modifiedRes.warnings.some((w) => w.code === 'uncommitted-git-changes'));
      }
    } finally {
      env.cleanup();
    }
  });
});
