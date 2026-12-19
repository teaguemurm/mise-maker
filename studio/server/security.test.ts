import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { callBevyRemote } from './bevyProxy.ts';
import { loadStudioContextForDir, STUDIO_ROOT } from './config.ts';
import { readTuningFile, writeTuningFile } from './gameData.ts';
import { deletePerfRun, readPerfRun } from './perf.ts';
import {
  isAllowedLiveRpcMethod,
  isAllowedLoopbackHost,
  isAllowedLoopbackOrigin,
  isPathWithinRoot,
  resolveContainedPath,
  sanitizePathSlug,
  validateLoopbackHttpUrl,
} from './security.ts';
import { deleteSimulationRun, readSimulationRun } from './simulations.ts';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to bind ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function rawHttpRequest(opts: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
  readBody?: boolean;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let gotResponse = false;
    const bodyBuf = opts.body !== undefined ? Buffer.from(opts.body, 'utf-8') : undefined;
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    if (bodyBuf && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = String(bodyBuf.length);
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: opts.port,
        method: opts.method || 'GET',
        path: opts.path,
        headers,
      },
      (res) => {
        gotResponse = true;
        if (opts.readBody === false) {
          const out = { status: res.statusCode || 0, headers: res.headers, body: '' };
          res.destroy();
          if (!settled) {
            settled = true;
            resolve(out);
          }
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          if (!settled) {
            settled = true;
            resolve({
              status: res.statusCode || 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf-8'),
            });
          }
        });
      }
    );
    req.on('error', (err) => {
      // Ignore write-side EPIPE/ECONNRESET once the server has already begun responding (e.g. early 413).
      // Under load, ECONNRESET can fire on the write side a tick before Node emits the buffered 413 'response'.
      if (gotResponse || settled) return;
      const code = (err as NodeJS.ErrnoException)?.code;
      if ((code === 'ECONNRESET' || code === 'EPIPE') && bodyBuf && bodyBuf.length > 65536) {
        setTimeout(() => {
          if (gotResponse || settled) return;
          settled = true;
          reject(err);
        }, 150).unref();
        return;
      }
      settled = true;
      reject(err);
    });
    if (bodyBuf !== undefined) {
      if (bodyBuf.length > 256 * 1024) {
        // Flush headers first so early 413 responses arrive before writing megabytes into a closing socket.
        req.flushHeaders();
        let off = 0;
        const chunkSize = 64 * 1024;
        const writeNext = () => {
          if (gotResponse || settled || req.destroyed) return;
          while (off < bodyBuf.length) {
            const slice = bodyBuf.subarray(off, Math.min(bodyBuf.length, off + chunkSize));
            off += slice.length;
            const ok = req.write(slice);
            if (!ok) {
              req.once('drain', writeNext);
              return;
            }
          }
          req.end();
        };
        setTimeout(writeNext, 25).unref();
      } else {
        req.write(bodyBuf);
        req.end();
      }
    } else {
      req.end();
    }
  });
}

async function waitForHealth(port: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await rawHttpRequest({ port, path: '/api/health' });
      if (res.status === 200) return;
    } catch {
      // retry until listening
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for sidecar on 127.0.0.1:${port}`);
}

async function killChildCleanly(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
  });
  child.kill('SIGTERM');
  await Promise.race([exited, new Promise((r) => setTimeout(r, 2500))]);
  if (child.exitCode === null) {
    child.kill('SIGKILL');
  }
}

test('security primitives: loopback Host, Origin, URL, slug, and RPC prefix validation', () => {
  assert.equal(isAllowedLoopbackHost('127.0.0.1:4174'), true);
  assert.equal(isAllowedLoopbackHost('localhost:5173'), true);
  assert.equal(isAllowedLoopbackHost('[::1]:4174'), true);
  assert.equal(isAllowedLoopbackHost('localhost'), true);
  assert.equal(isAllowedLoopbackHost('evil.com:4174'), false);
  assert.equal(isAllowedLoopbackHost('127.0.0.1.evil.com:4174'), false);
  assert.equal(isAllowedLoopbackHost('127.0.0.1:99999'), false);
  assert.equal(isAllowedLoopbackHost(undefined), false);

  assert.equal(isAllowedLoopbackOrigin('http://127.0.0.1:5173'), true);
  assert.equal(isAllowedLoopbackOrigin('http://localhost:5174'), true);
  assert.equal(isAllowedLoopbackOrigin('https://[::1]:8443'), true);
  assert.equal(isAllowedLoopbackOrigin('https://evil.com'), false);
  assert.equal(isAllowedLoopbackOrigin('http://localhost.evil.com'), false);
  assert.equal(isAllowedLoopbackOrigin('null'), false);
  assert.equal(isAllowedLoopbackOrigin('file:///tmp/index.html'), false);

  assert.equal(validateLoopbackHttpUrl('http://127.0.0.1:15702'), 'http://127.0.0.1:15702');
  assert.equal(validateLoopbackHttpUrl('http://localhost:15702'), 'http://localhost:15702');
  assert.equal(validateLoopbackHttpUrl('http://[::1]:15702'), 'http://[::1]:15702');
  assert.throws(() => validateLoopbackHttpUrl('http://169.254.169.254/latest/meta-data/'), /loopback/i);
  assert.throws(() => validateLoopbackHttpUrl('https://evil.example/rpc'), /loopback/i);
  assert.throws(() => validateLoopbackHttpUrl('file:///etc/passwd'), /http/i);
  assert.throws(() => validateLoopbackHttpUrl('http://user:pass@127.0.0.1:15702'), /credentials/i);

  assert.equal(sanitizePathSlug('cinder-hop', 'project'), 'cinder-hop');
  assert.equal(sanitizePathSlug('../../etc/passwd', 'project'), 'etc-passwd');
  assert.equal(sanitizePathSlug('...', 'project'), 'project');

  assert.equal(isAllowedLiveRpcMethod('mise/get_snapshot'), true);
  assert.equal(isAllowedLiveRpcMethod('bevy/query'), true);
  assert.equal(isAllowedLiveRpcMethod('bevy/get'), true);
  assert.equal(isAllowedLiveRpcMethod('bevy/list'), true);
  assert.equal(isAllowedLiveRpcMethod('bevy/destroy'), false);
  assert.equal(isAllowedLiveRpcMethod('bevy/spawn'), false);

  const root = path.resolve('/tmp/mise-root');
  assert.equal(isPathWithinRoot(path.join(root, 'data', 'quests.json'), root, false), true);
  assert.equal(isPathWithinRoot(root, root, true), true);
  assert.equal(isPathWithinRoot(root, root, false), false);
  assert.equal(isPathWithinRoot(`${root}-sibling`, root, true), false);
});

const DIR_SYMLINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function tryFileSymlink(target: string, linkPath: string): boolean {
  try {
    fs.symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (process.platform === 'win32' && (err as NodeJS.ErrnoException)?.code === 'EPERM') {
      return false;
    }
    throw err;
  }
}

test('config.ts & bevyProxy.ts enforce path containment, slug sanitization, and loopback SSRF defense', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-sec-cfg-'));
  try {
    const outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top-secret', 'utf-8');

    const makeProject = (name: string, cfg: Record<string, unknown>) => {
      const dir = path.join(tmpRoot, name);
      fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'studio.config.json'), JSON.stringify(cfg, null, 2), 'utf-8');
      return dir;
    };

    const traversalAssets = makeProject('p-assets', {
      project: 'p-assets',
      assetsDir: '../outside',
    });
    assert.throws(() => loadStudioContextForDir(traversalAssets), /Path traversal denied/i);

    const ssrfProject = makeProject('p-ssrf', {
      project: 'p-ssrf',
      bevyRemoteUrl: 'http://169.254.169.254/latest/meta-data/',
    });
    assert.throws(() => loadStudioContextForDir(ssrfProject), /loopback/i);

    const symlinkData = makeProject('p-symlink', {
      project: 'p-symlink',
      dataDir: 'linked-data',
    });
    fs.symlinkSync(outsideDir, path.join(symlinkData, 'linked-data'), DIR_SYMLINK_TYPE);
    assert.throws(() => loadStudioContextForDir(symlinkData), /Symlink escape denied/i);

    const slugTraversal = makeProject('p-slug', {
      project: '../../escape',
      defaultLevel: '../level',
      bevyRemoteUrl: '',
    });
    const ctx = loadStudioContextForDir(slugTraversal);
    assert.ok(ctx.previewDir.startsWith(os.tmpdir() + path.sep));
    assert.ok(!path.basename(ctx.previewDir).includes('..'));

    // Defense-in-depth inside callBevyRemote even if ctx was constructed in-memory
    const forgedCtx = {
      ...ctx,
      config: { ...ctx.config, bevyRemoteUrl: 'http://169.254.169.254/latest/meta-data/' },
    };
    const brp = await callBevyRemote(forgedCtx, 'mise/get_snapshot');
    assert.equal(brp.connected, false);
    assert.match(brp.error || '', /loopback/i);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('symlink containment blocks escapes in gameData, simulations, perf, and resolveContainedPath', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-sec-sym-'));
  try {
    const outsideFile = path.join(tmpRoot, 'outside.json');
    fs.writeFileSync(outsideFile, '{"secret":true}\n', 'utf-8');

    const gameDir = path.join(tmpRoot, 'game');
    fs.mkdirSync(path.join(gameDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'docs', 'captures'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'docs', 'simulations'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'docs', 'perf'), { recursive: true });
    fs.writeFileSync(
      path.join(gameDir, 'studio.config.json'),
      JSON.stringify({ project: 'sym-test', dataFormat: 'json' }, null, 2),
      'utf-8'
    );
    const ctx = loadStudioContextForDir(gameDir);

    // 1. gameData symlink read & write (file symlinks require elevation/Developer Mode on Windows)
    if (tryFileSymlink(outsideFile, path.join(ctx.dataDir, 'leak.json'))) {
      await assert.rejects(() => readTuningFile(ctx, 'leak.json'), /Symlink escape denied/i);
      await assert.rejects(
        () => writeTuningFile(ctx, { path: 'leak.json', mode: 'raw', rawText: '{"pwn":1}' }),
        /Symlink/i
      );
    }

    // 2. simulations symlink read & delete
    if (tryFileSymlink(outsideFile, path.join(ctx.gameDir, 'docs', 'simulations', 'leak.json'))) {
      assert.throws(() => readSimulationRun(ctx, 'leak.json'), /Symlink/i);
      assert.throws(() => deleteSimulationRun(ctx, 'leak.json'), /Symlink/i);
      assert.equal(fs.existsSync(outsideFile), true);
    }

    // 3. perf symlink read & delete
    if (tryFileSymlink(outsideFile, path.join(ctx.gameDir, 'docs', 'perf', 'leak.json'))) {
      assert.throws(() => readPerfRun(ctx, 'leak.json'), /Symlink/i);
      assert.throws(() => deletePerfRun(ctx, 'leak.json'), /Symlink/i);
      assert.equal(fs.existsSync(outsideFile), true);
    }

    // 4. resolveContainedPath blocks creating files inside a symlinked ancestor directory
    const outsideSub = path.join(tmpRoot, 'outside-sub');
    fs.mkdirSync(outsideSub, { recursive: true });
    fs.symlinkSync(outsideSub, path.join(ctx.assetsDir, 'linked-sub'), DIR_SYMLINK_TYPE);
    assert.throws(
      () =>
        resolveContainedPath(ctx.assetsDir, 'linked-sub/new-file.png', {
          label: 'upload target',
          allowRoot: false,
          rejectSymlinkLeaf: true,
        }),
      /Symlink escape denied/i
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('sidecar HTTP, SSE, /api/files SVG CSP, and /mcp enforce Host, Origin, CSRF, size caps, and RPC allowlist', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-sec-http-'));
  const cacheDir = path.join(tmpRoot, 'cache');
  const gameDir = path.join(tmpRoot, 'game');
  const outsideDir = path.join(tmpRoot, 'outside');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.mkdirSync(path.join(gameDir, 'assets', 'textures'), { recursive: true });
  fs.mkdirSync(path.join(gameDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(gameDir, 'docs', 'captures'), { recursive: true });
  fs.writeFileSync(
    path.join(gameDir, 'studio.config.json'),
    JSON.stringify({ project: 'sec-http', title: 'Sec HTTP', dataFormat: 'json' }, null, 2),
    'utf-8'
  );
  fs.writeFileSync(
    path.join(gameDir, 'assets', 'textures', 'icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    'utf-8'
  );
  fs.symlinkSync(outsideDir, path.join(gameDir, 'assets', 'escape_dir'), DIR_SYMLINK_TYPE);

  const apiPort = await getFreePort();
  let sidecar: ChildProcess | null = null;

  try {
    sidecar = spawn(process.execPath, ['--experimental-strip-types', 'server/index.ts', '--game-dir', gameDir], {
      cwd: STUDIO_ROOT,
      env: {
        ...process.env,
        STUDIO_API_PORT: String(apiPort),
        MISE_MAKER_CACHE: cacheDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForHealth(apiPort);

    // 1. DNS rebinding blocked via Host validation
    const rebindHealth = await rawHttpRequest({
      port: apiPort,
      path: '/api/health',
      headers: { Host: `evil.com:${apiPort}` },
    });
    assert.equal(rebindHealth.status, 403);

    const rebindMcp = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/mcp',
      headers: { Host: `evil.com:${apiPort}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(rebindMcp.status, 403);

    // 2. Foreign Origin & Origin: null blocked on API, SSE, and MCP
    for (const badOrigin of ['https://evil.example', 'null']) {
      const badPost = await rawHttpRequest({
        port: apiPort,
        method: 'POST',
        path: '/api/actions/run',
        headers: { Origin: badOrigin, 'Content-Type': 'text/plain' },
        body: JSON.stringify({ action: 'rescan' }),
      });
      assert.equal(badPost.status, 403);

      const badSse = await rawHttpRequest({
        port: apiPort,
        path: '/api/ledger/events',
        headers: { Origin: badOrigin },
      });
      assert.equal(badSse.status, 403);

      const badMcp = await rawHttpRequest({
        port: apiPort,
        method: 'POST',
        path: '/mcp',
        headers: { Origin: badOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(badMcp.status, 403);
    }

    // 3. Cross-site mutating request without Origin blocked via Sec-Fetch-Site
    const crossSiteNoOrigin = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/api/overview/seen',
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(crossSiteNoOrigin.status, 403);

    // 4. Simple-request CSRF blocked (non-JSON Content-Type with body -> 415), empty-body POST allowed
    const textPlainPost = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/api/actions/run',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ action: 'rescan' }),
    });
    assert.equal(textPlainPost.status, 415);

    const emptyPost = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/api/overview/seen',
    });
    assert.equal(emptyPost.status, 200);
    assert.equal(emptyPost.headers['x-content-type-options'], 'nosniff');
    assert.equal(emptyPost.headers['x-frame-options'], 'SAMEORIGIN');

    // 5. Oversized JSON payload rejected with 413
    const hugeJson = JSON.stringify({ tool_feedback: 'x'.repeat(2_300_000) });
    const tooBig = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/api/ledger/tool-feedback',
      headers: { 'Content-Type': 'application/json' },
      body: hugeJson,
    });
    assert.equal(tooBig.status, 413);

    // 6. SSE streams never send wildcard '*' and reflect loopback Origin cleanly
    for (const ssePath of ['/api/ledger/events', '/api/game/logs/events', '/api/scene/events']) {
      const sseRes = await rawHttpRequest({
        port: apiPort,
        path: ssePath,
        headers: { Origin: 'http://localhost:5174' },
        readBody: false,
      });
      assert.equal(sseRes.status, 200);
      assert.equal(sseRes.headers['access-control-allow-origin'], 'http://localhost:5174');
      assert.notEqual(sseRes.headers['access-control-allow-origin'], '*');
      assert.equal(sseRes.headers['x-content-type-options'], 'nosniff');
    }

    // 7. SVG serving sets sandbox CSP and nosniff
    const svgRes = await rawHttpRequest({
      port: apiPort,
      path: '/api/files/asset/textures/icon.svg',
    });
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers['x-content-type-options'], 'nosniff');
    const csp = String(svgRes.headers['content-security-policy'] || '');
    assert.ok(csp.includes("default-src 'none'"), `expected default-src 'none' in CSP: ${csp}`);
    assert.ok(csp.includes('sandbox'), `expected sandbox in CSP: ${csp}`);

    // 8. /api/assets/upload blocks writing into symlinked subdirectory
    const symlinkUpload = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/api/assets/upload',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'pwn.png',
        subdir: 'escape_dir',
        dataBase64: Buffer.from('fake-png-bytes').toString('base64'),
      }),
    });
    assert.equal(symlinkUpload.status, 403);
    assert.equal(fs.existsSync(path.join(outsideDir, 'pwn.png')), false);

    // 9. /api/bevy/rpc enforces ALLOWED_LIVE_RPC_PREFIXES
    const badRpc = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/api/bevy/rpc',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'bevy/destroy', params: {} }),
    });
    assert.equal(badRpc.status, 403);

    // 10. /mcp enforces Content-Type (415), body size cap (413), and rejects unknown session IDs (404)
    const mcpBadCt = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/mcp',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(mcpBadCt.status, 415);

    const mcpHuge = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/mcp',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'a'.repeat(4_300_000) } }),
    });
    assert.equal(mcpHuge.status, 413);

    const mcpStaleSid = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/mcp',
      headers: {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': 'nonexistent-session-id',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    assert.equal(mcpStaleSid.status, 404);

    // Valid MCP initialize + session reuse succeeds
    const mcpInit = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/mcp',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'sec-test', version: '1.0' } },
      }),
    });
    assert.equal(mcpInit.status, 200);
    const sid = String(mcpInit.headers['mcp-session-id'] || '');
    assert.ok(sid.length > 0);

    const mcpPing = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/mcp',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    assert.equal(mcpPing.status, 200);

    // X-Mise-Game-Dir validation: missing dir -> 404, non-project dir -> 404, file path -> 400
    const missingDir = await rawHttpRequest({
      port: apiPort,
      path: '/api/ledger/open-queue',
      headers: { 'X-Mise-Game-Dir': path.join(tmpRoot, 'does-not-exist') },
    });
    assert.equal(missingDir.status, 404);

    const nonProjectDir = await rawHttpRequest({
      port: apiPort,
      path: '/api/ledger/open-queue',
      headers: { 'X-Mise-Game-Dir': outsideDir },
    });
    assert.equal(nonProjectDir.status, 404);

    const fileAsDir = await rawHttpRequest({
      port: apiPort,
      path: '/api/ledger/open-queue',
      headers: { 'X-Mise-Game-Dir': path.join(gameDir, 'studio.config.json') },
    });
    assert.equal(fileAsDir.status, 400);

    // Valid sibling project fails closed (409) on live-only & active-UI mutation routes
    const bgProjDir = path.join(tmpRoot, 'bg-game');
    fs.mkdirSync(bgProjDir, { recursive: true });
    fs.writeFileSync(
      path.join(bgProjDir, 'studio.config.json'),
      JSON.stringify({ project: 'bg-game', title: 'BG Game', genre: 'other', tabs: ['assets'], assetsDir: 'assets', dataDir: 'data', capturesDir: 'docs/captures', ledgerPath: 'docs/review_ledger.json', dataFormat: 'json' }),
      'utf-8'
    );
    const bgStop = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/api/game/stop',
      headers: { 'Content-Type': 'application/json', 'X-Mise-Game-Dir': bgProjDir },
      body: '{}',
    });
    assert.equal(bgStop.status, 409);

    const bgAction = await rawHttpRequest({
      port: apiPort,
      method: 'POST',
      path: '/api/actions/run',
      headers: { 'Content-Type': 'application/json', 'X-Mise-Game-Dir': bgProjDir },
      body: JSON.stringify({ action: 'rescan' }),
    });
    assert.equal(bgAction.status, 409);
  } finally {
    await killChildCleanly(sidecar);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
