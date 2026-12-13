import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import { createDefaultProjectRequest } from '../src/shared/projectPresets.ts';
import { createNewProject } from './projects.ts';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

/** Builds a minimal valid ZIP archive buffer (method 0 stored or method 8 deflated). */
function buildTestZip(entries: Array<{ name: string; data: Buffer; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const ent of entries) {
    const nameBuf = Buffer.from(ent.name, 'utf-8');
    const method = ent.deflate ? 8 : 0;
    const payload = ent.deflate ? zlib.deflateRawSync(ent.data) : ent.data;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(0, 14); // crc ignored by pure-node reader
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(ent.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0, 8);
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt32LE(0, 16);
    cdHeader.writeUInt32LE(payload.length, 20);
    cdHeader.writeUInt32LE(ent.data.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(offset, 42);

    cdParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('createNewProject starter asset copy (.zip & folder, self-contained, strict mode)', () => {
  it('copies assets from a local folder into the new game without creating a live external link', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-seed-folder-'));
    const packDir = path.join(tmpRoot, 'my-pack');
    const gamesParent = path.join(tmpRoot, 'games');
    fs.mkdirSync(path.join(packDir, 'sprites'), { recursive: true });
    fs.mkdirSync(path.join(packDir, 'audio'), { recursive: true });
    fs.mkdirSync(gamesParent, { recursive: true });
    fs.writeFileSync(path.join(packDir, 'sprites', 'knight.png'), TINY_PNG);
    fs.writeFileSync(path.join(packDir, 'audio', 'slash.wav'), Buffer.from('RIFF0000WAVEfmt ', 'utf-8'));
    fs.writeFileSync(path.join(packDir, 'LICENSE.txt'), 'CC0 1.0', 'utf-8');
    fs.writeFileSync(path.join(packDir, '.DS_Store'), 'junk', 'utf-8');

    try {
      const req = {
        ...createDefaultProjectRequest(gamesParent),
        title: 'Folder Seed Game',
        slug: 'folder-seed-game',
        initGit: false,
        assetSourcePath: packDir,
        strictProvidedAssetsOnly: true,
      };
      const res = await createNewProject(req, { skipRegistryWrite: true });

      assert.equal(res.importedAssets?.sourceKind, 'folder');
      assert.equal(res.importedAssets?.copiedCount, 3);
      assert.equal(res.importedAssets?.byModality.visual, 1);
      assert.equal(res.importedAssets?.byModality.audio, 1);
      assert.equal(res.importedAssets?.byModality.other, 1);

      const gameDir = res.project.gameDir;
      assert.ok(fs.existsSync(path.join(gameDir, 'assets', 'sprites', 'knight.png')));
      assert.ok(fs.existsSync(path.join(gameDir, 'assets', 'audio', 'slash.wav')));
      assert.ok(fs.existsSync(path.join(gameDir, 'assets', 'LICENSE.txt')));
      assert.ok(!fs.existsSync(path.join(gameDir, 'assets', '.DS_Store')));
      assert.ok(fs.existsSync(path.join(gameDir, 'docs', 'imported_assets.json')));

      // Must NOT save a live external link in pipeline.config.json, and strict mode disables external sourcing
      const pipelineCfg = JSON.parse(fs.readFileSync(path.join(gameDir, 'pipeline.config.json'), 'utf-8'));
      assert.equal(pipelineCfg.sourcing.local_library_path, '');
      assert.equal(pipelineCfg.sourcing.allow_local_library, false);
      assert.equal(pipelineCfg.sourcing.allow_open_source, false);
      assert.equal(pipelineCfg.sourcing.allow_paid_packs, false);
      assert.equal(pipelineCfg.sourcing.allow_ai_generation, false);

      // Kickoff prompt enforces strict provided-assets-only + missing-asset gap reporting & matches copied style
      assert.match(res.kickoffPrompt, /Strict Provided-Assets-Only Rule/);
      assert.match(res.kickoffPrompt, /Missing-Asset Gap Check/);
      assert.match(res.kickoffPrompt, /Match the starter assets copied into `assets\/`/);

      // Deleting the original pack folder leaves the copied game assets completely intact
      fs.rmSync(packDir, { recursive: true, force: true });
      assert.ok(fs.existsSync(path.join(gameDir, 'assets', 'sprites', 'knight.png')));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('extracts a .zip pack safely (unwraps single root, blocks Zip-Slip, skips __MACOSX) via path and upload', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-seed-zip-'));
    const gamesParent = path.join(tmpRoot, 'games');
    fs.mkdirSync(gamesParent, { recursive: true });

    const zipBuf = buildTestZip([
      { name: 'kenney-pack/sprites/hero.png', data: TINY_PNG, deflate: true },
      { name: 'kenney-pack/models/tower.obj', data: Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), deflate: false },
      { name: '__MACOSX/kenney-pack/sprites/._hero.png', data: Buffer.from('macjunk') },
      { name: '../../escaped.png', data: TINY_PNG },
    ]);
    const zipPath = path.join(tmpRoot, 'kenney-pack.zip');
    fs.writeFileSync(zipPath, zipBuf);

    try {
      // 1. Local .zip path on disk (Unity project -> copies into Assets/)
      const resPath = await createNewProject(
        {
          ...createDefaultProjectRequest(gamesParent),
          title: 'Zip Path Unity',
          slug: 'zip-path-unity',
          engine: 'unity',
          initGit: false,
          assetSourcePath: zipPath,
          strictProvidedAssetsOnly: false,
        },
        { skipRegistryWrite: true }
      );
      assert.equal(resPath.importedAssets?.sourceKind, 'zip');
      assert.equal(resPath.importedAssets?.copiedCount, 2);
      assert.ok(fs.existsSync(path.join(resPath.project.gameDir, 'Assets', 'sprites', 'hero.png')));
      assert.ok(fs.existsSync(path.join(resPath.project.gameDir, 'Assets', 'models', 'tower.obj')));
      assert.ok(!fs.existsSync(path.join(tmpRoot, 'escaped.png')), 'Zip-Slip path must never escape');
      assert.ok(!fs.existsSync(path.join(resPath.project.gameDir, 'escaped.png')));

      // Non-strict mode keeps fallback open-source enabled
      const pCfg = JSON.parse(fs.readFileSync(path.join(resPath.project.gameDir, 'pipeline.config.json'), 'utf-8'));
      assert.equal(pCfg.sourcing.allow_open_source, true);
      assert.equal(pCfg.sourcing.local_library_path, '');

      // 2. Browser-uploaded .zip (base64 data URL)
      const resUpload = await createNewProject(
        {
          ...createDefaultProjectRequest(gamesParent),
          title: 'Zip Upload Phaser',
          slug: 'zip-upload-phaser',
          initGit: false,
          assetZipUpload: {
            name: 'kenney-pack.zip',
            dataBase64: `data:application/zip;base64,${zipBuf.toString('base64')}`,
          },
          strictProvidedAssetsOnly: true,
        },
        { skipRegistryWrite: true }
      );
      assert.equal(resUpload.importedAssets?.copiedCount, 2);
      assert.ok(fs.existsSync(path.join(resUpload.project.gameDir, 'assets', 'sprites', 'hero.png')));
      assert.ok(fs.existsSync(path.join(resUpload.project.gameDir, 'assets', 'models', 'tower.obj')));

      // 3. Multiple .zips + folder combined -> namespaced cleanly into assets/<pack>/
      const audioZipBuf = buildTestZip([
        { name: 'sfx/hit.wav', data: Buffer.from('RIFF0000WAVEfmt ', 'utf-8') },
        { name: 'LICENSE.txt', data: Buffer.from('CC0 Audio') },
      ]);
      const extraFolder = path.join(tmpRoot, 'ui-icons');
      fs.mkdirSync(extraFolder, { recursive: true });
      fs.writeFileSync(path.join(extraFolder, 'heart.png'), TINY_PNG);

      const resMulti = await createNewProject(
        {
          ...createDefaultProjectRequest(gamesParent),
          title: 'Multi Pack Game',
          slug: 'multi-pack-game',
          initGit: false,
          assetSourcePaths: [zipPath, extraFolder],
          assetZipUploads: [
            {
              name: 'sfx-pack.zip',
              dataBase64: `data:application/zip;base64,${audioZipBuf.toString('base64')}`,
            },
          ],
          strictProvidedAssetsOnly: true,
        },
        { skipRegistryWrite: true }
      );
      assert.equal(resMulti.importedAssets?.sourceKind, 'mixed');
      assert.equal(resMulti.importedAssets?.copiedCount, 5);
      assert.equal(resMulti.importedAssets?.sources?.length, 3);
      assert.ok(fs.existsSync(path.join(resMulti.project.gameDir, 'assets', 'sfx-pack', 'sfx', 'hit.wav')));
      assert.ok(fs.existsSync(path.join(resMulti.project.gameDir, 'assets', 'kenney-pack', 'sprites', 'hero.png')));
      assert.ok(fs.existsSync(path.join(resMulti.project.gameDir, 'assets', 'ui-icons', 'heart.png')));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
