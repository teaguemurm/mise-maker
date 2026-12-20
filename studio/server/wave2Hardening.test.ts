import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import { importStarterAssetsIntoProject } from './assetSeedImport.ts';
import { readJsonOrQuarantine, withKeyedLock, writeFileAtomic } from './atomicFs.ts';
import { getChangesSummary } from './changes.ts';
import { loadStudioContextForDir } from './config.ts';
import { streamFileWithRange } from './files.ts';
import { readLedgerSync, writeLedgerAtomic } from './ledger.ts';
import { scanAssetsNode } from './nodeAssetScanner.ts';
import { writePipelineConfigAtomic } from './pipeline.ts';
import { resolveContainedPath, validateLoopbackRequest } from './security.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildMinimalZip(entries: Array<{ name: string; data: Buffer; deflate?: boolean; fakeUncompressedSize?: number }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf-8');
    const payload = e.deflate ? zlib.deflateRawSync(e.data) : e.data;
    const method = e.deflate ? 8 : 0;
    const uncompSize = e.fakeUncompressedSize ?? e.data.length;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(uncompSize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    localParts.push(local, payload);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(uncompSize, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

describe('Wave 2 hardening: atomic I/O, security, range streaming, scanner & monorepo git', () => {
  it('quarantines corrupt JSON instead of returning an empty default that wipes data', () => {
    const dir = makeTempDir('mise-atomic-corrupt-');
    try {
      const target = path.join(dir, 'review_ledger.json');
      writeFileAtomic(target, '{corrupt json!!!');
      assert.throws(() => readJsonOrQuarantine(target, () => ({ ok: true })), /Corrupt JSON/i);
      const files = fs.readdirSync(dir);
      assert.ok(files.some((f) => f.startsWith('review_ledger.json.corrupt.')));
      // Original corrupt file still preserved on disk
      assert.equal(fs.readFileSync(target, 'utf-8'), '{corrupt json!!!');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serializes concurrent mutations with withKeyedLock', async () => {
    const order: string[] = [];
    await Promise.all([
      withKeyedLock('/tmp/shared-key', async () => {
        order.push('a-start');
        await new Promise((r) => setTimeout(r, 25));
        order.push('a-end');
      }),
      withKeyedLock('/tmp/shared-key', async () => {
        order.push('b-start');
        order.push('b-end');
      }),
    ]);
    assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
  });

  it('blocks prototype pollution in writePipelineConfigAtomic deepMerge', () => {
    const dir = makeTempDir('mise-proto-');
    try {
      fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'studio.config.json'), JSON.stringify({ project: 'proto-test', dataFormat: 'json' }));
      const ctx = loadStudioContextForDir(dir);
      const payload = JSON.parse('{"constructor":{"prototype":{"misePolluted":true}},"__proto__":{"misePolluted2":true}}');
      writePipelineConfigAtomic(ctx, payload);
      assert.equal(({} as Record<string, unknown>).misePolluted, undefined);
      assert.equal(({} as Record<string, unknown>).misePolluted2, undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects ZIP bombs claiming tiny uncompressedSize via inflateRawSync maxOutputLength', () => {
    const dir = makeTempDir('mise-zipbomb-');
    try {
      // Create a highly compressible 120 MB zero buffer but lie in ZIP header that uncompressedSize is 64 bytes
      const huge = Buffer.alloc(120 * 1024 * 1024, 0);
      const bombZip = buildMinimalZip([
        { name: 'sprites/bomb.png', data: huge, deflate: true, fakeUncompressedSize: 64 },
      ]);
      assert.throws(
        () =>
          importStarterAssetsIntoProject({
            targetDir: dir,
            assetsDir: 'assets',
            zipUpload: { name: 'bomb.zip', dataBase64: bombZip.toString('base64') },
          }),
        /exceeds maximum allowed|ZIP bomb/i
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows resolveContainedPath on non-existent rootDir and blocks cross-site sensitive GETs', () => {
    const dir = makeTempDir('mise-sec-root-');
    try {
      const uncreatedRoot = path.join(dir, 'future-data');
      const resolved = resolveContainedPath(uncreatedRoot, 'nested/enemy.json', {
        label: 'future data file',
      });
      assert.ok(resolved.endsWith(path.join('future-data', 'nested', 'enemy.json')));

      for (const url of ['/api/custom-tabs/demo', '/api/config', '/api/ledger', '/api/data/all']) {
        const fakeReq = {
          method: 'GET',
          url,
          headers: { host: '127.0.0.1:4174', 'sec-fetch-site': 'cross-site' },
        } as unknown as http.IncomingMessage;
        const guard = validateLoopbackRequest(fakeReq);
        assert.equal(guard.ok, false, `Expected cross-site GET ${url} to be blocked`);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles RFC 9110 suffix Range requests (bytes=-N), rejects bytes=-, and sets .gif/.m4a MIME types', async () => {
    const dir = makeTempDir('mise-range-');
    const gifPath = path.join(dir, 'anim.gif');
    const m4aPath = path.join(dir, 'sfx.m4a');
    fs.writeFileSync(gifPath, '0123456789', 'utf-8');
    fs.writeFileSync(m4aPath, 'audio-bytes', 'utf-8');

    const srv = http.createServer((req, res) => {
      if (req.url === '/gif') return streamFileWithRange(req, res, gifPath);
      if (req.url === '/m4a') return streamFileWithRange(req, res, m4aPath);
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;

    try {
      const suffix = await fetch(`http://127.0.0.1:${port}/gif`, { headers: { Range: 'bytes=-4' } });
      assert.equal(suffix.status, 206);
      assert.equal(suffix.headers.get('content-type'), 'image/gif');
      assert.equal(suffix.headers.get('content-range'), 'bytes 6-9/10');
      assert.equal(await suffix.text(), '6789');

      const badRange = await fetch(`http://127.0.0.1:${port}/gif`, { headers: { Range: 'bytes=-' } });
      assert.equal(badRange.status, 416);

      const m4aResp = await fetch(`http://127.0.0.1:${port}/m4a`);
      assert.equal(m4aResp.status, 200);
      assert.equal(m4aResp.headers.get('content-type'), 'audio/mp4');
    } finally {
      srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves previous_agent_fixes and persists fresh sha256 when prevSha is empty in scanAssetsNode', () => {
    const dir = makeTempDir('mise-scanner-sha-');
    try {
      fs.mkdirSync(path.join(dir, 'assets', 'sprites'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'studio.config.json'), JSON.stringify({ project: 'scan-test', dataFormat: 'json' }));
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      );
      fs.writeFileSync(path.join(dir, 'assets', 'sprites', 'hero.png'), pngBytes);

      const ctx = loadStudioContextForDir(dir);
      const initial = scanAssetsNode(ctx);
      assert.equal(initial.items.length, 1);

      // Simulate promoteAssetOption / replaceAssetFile clearing sha256 to '' while preserving approved status + previous_agent_fixes
      const ledger = readLedgerSync(ctx.ledgerPath);
      ledger.assets['assets/sprites/hero.png'] = {
        ...ledger.assets['assets/sprites/hero.png'],
        sha256: '',
        status: 'approved',
        previous_agent_fixes: [{ summary: 'Adjusted silhouette', addressed_at: '2026-01-01T00:00:00.000Z' }],
        replies: [{ id: 'rep_scan', author: 'human', text: 'Keep cape flow snappy', at: '2026-01-02T00:00:00.000Z' }],
      };
      writeLedgerAtomic(ctx.ledgerPath, ledger);

      const rescanned = scanAssetsNode(ctx);
      const afterDisk = readLedgerSync(ctx.ledgerPath);
      const entry = afterDisk.assets['assets/sprites/hero.png'];
      assert.equal(entry.status, 'approved');
      assert.ok(typeof entry.sha256 === 'string' && entry.sha256.length === 64, 'Expected fresh sha256 written to disk');
      assert.equal((entry.previous_agent_fixes as Array<{ summary: string }>)?.[0]?.summary, 'Adjusted silhouette');
      assert.equal((entry.replies as Array<{ text: string }>)?.[0]?.text, 'Keep cape flow snappy');
      assert.equal(rescanned.items[0].replies?.[0].text, 'Keep cape flow snappy');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scopes getChangesSummary git status to gameDir in monorepos, handles unborn HEAD, and ignores approved notes', async () => {
    const root = makeTempDir('mise-git-scope-');
    try {
      execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
      const gameDir = path.join(root, 'games', 'mini');
      fs.mkdirSync(path.join(gameDir, 'assets'), { recursive: true });
      fs.mkdirSync(path.join(gameDir, 'data', 'scenes'), { recursive: true });
      fs.writeFileSync(path.join(root, 'unrelated-root.txt'), 'outside\n');
      fs.writeFileSync(path.join(gameDir, 'studio.config.json'), JSON.stringify({ project: 'mini', dataFormat: 'json' }));
      fs.writeFileSync(path.join(gameDir, 'data', 'scenes', 'level1.json'), '{}');

      const ctx = loadStudioContextForDir(gameDir);
      const ledger = readLedgerSync(ctx.ledgerPath);
      ledger.level_entity_reviews['hero'] = {
        status: 'approved',
        tags: [],
        note: 'Looks great now',
        updated_at: new Date().toISOString(),
      };
      ledger.general_notes = [
        {
          id: 'gn_1',
          scope: 'game',
          source: 'human',
          category: 'gameplay',
          status: 'open',
          note: 'Check camera speed',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ];
      writeLedgerAtomic(ctx.ledgerPath, ledger);

      const summary = await getChangesSummary(ctx, { ledger, items: [], waveformCache: new Map() });
      assert.equal(summary.isGitRepo, true, 'Unborn HEAD repo should still report isGitRepo: true');
      assert.ok(!summary.files.some((f) => f.path.includes('unrelated-root.txt')), 'Should not bleed parent monorepo files');
      const sceneFile = summary.files.find((f) => f.path === 'data/scenes/level1.json');
      assert.ok(sceneFile, `Expected stripped game-relative path, got: ${JSON.stringify(summary.files)}`);
      assert.equal(sceneFile.tabId, 'levels');
      assert.equal(summary.ledgerCounts.entityReviews, 0, 'Approved note should not count as open');
      assert.equal(summary.ledgerCounts.hasGeneralFeedback, true, 'Open general_notes should set hasGeneralFeedback');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
