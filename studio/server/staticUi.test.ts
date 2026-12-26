import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  isStudioDistFresh,
  serveStaticUiRequest,
  STUDIO_STATIC_HTML_CSP,
} from './staticUi.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('static production UI serving (staticUi.ts)', () => {
  it('detects missing, fresh, and stale studio/dist builds accurately', () => {
    const root = makeTempDir('mise-static-fresh-');
    try {
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(path.join(root, 'index.html'), '<html></html>', 'utf-8');
      const srcFile = path.join(root, 'src', 'App.tsx');
      fs.writeFileSync(srcFile, 'export const App = () => null;\n', 'utf-8');

      // Missing dist/
      const missing = isStudioDistFresh(root);
      assert.equal(missing.available, false);
      assert.equal(missing.fresh, false);
      assert.equal(missing.reason, 'missing');

      // Fresh dist/ (mtime newer than src)
      fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
      const distIndex = path.join(root, 'dist', 'index.html');
      fs.writeFileSync(distIndex, '<!doctype html><html><body>ok</body></html>', 'utf-8');
      const nowSec = Date.now() / 1000;
      fs.utimesSync(srcFile, nowSec - 10, nowSec - 10);
      fs.utimesSync(path.join(root, 'index.html'), nowSec - 10, nowSec - 10);
      fs.utimesSync(distIndex, nowSec, nowSec);

      const fresh = isStudioDistFresh(root);
      assert.equal(fresh.available, true);
      assert.equal(fresh.fresh, true);
      assert.equal(fresh.reason, 'fresh');

      // Stale dist/ (src edited > 500ms after dist/index.html)
      fs.utimesSync(srcFile, nowSec + 5, nowSec + 5);
      const stale = isStudioDistFresh(root);
      assert.equal(stale.available, true);
      assert.equal(stale.fresh, false);
      assert.equal(stale.reason, 'stale');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('serves built HTML + assets with CSP and cache headers, falls back for SPA routes, and blocks traversal/API paths', async () => {
    const root = makeTempDir('mise-static-http-');
    const distDir = path.join(root, 'dist');
    const outsideSecret = path.join(root, 'secret.txt');
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>Studio</body></html>', 'utf-8');
    fs.writeFileSync(path.join(distDir, 'assets', 'app-abc123.js'), 'console.log("ok");\n', 'utf-8');
    fs.writeFileSync(outsideSecret, 'TOP_SECRET', 'utf-8');

    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (serveStaticUiRequest(req, res, url.pathname, distDir)) return;
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Root index.html gets no-cache + Studio CSP
      const rootResp = await fetch(`${base}/`);
      assert.equal(rootResp.status, 200);
      assert.match(rootResp.headers.get('content-type') || '', /text\/html/);
      assert.equal(rootResp.headers.get('cache-control'), 'no-cache');
      assert.equal(rootResp.headers.get('content-security-policy'), STUDIO_STATIC_HTML_CSP);
      assert.match(await rootResp.text(), /Studio/);

      // 2. Hashed /assets/*.js gets immutable cache header
      const jsResp = await fetch(`${base}/assets/app-abc123.js`);
      assert.equal(jsResp.status, 200);
      assert.match(jsResp.headers.get('content-type') || '', /application\/javascript/);
      assert.equal(jsResp.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.equal(jsResp.headers.get('content-security-policy'), null);

      // 3. HEAD returns headers with empty body
      const headResp = await fetch(`${base}/assets/app-abc123.js`, { method: 'HEAD' });
      assert.equal(headResp.status, 200);
      assert.equal(await headResp.text(), '');

      // 4. Extensionless SPA route falls back to index.html
      const spaResp = await fetch(`${base}/review`);
      assert.equal(spaResp.status, 200);
      assert.match(await spaResp.text(), /Studio/);

      // 5. Missing file with extension returns 404 (no HTML fallback)
      const missingResp = await fetch(`${base}/assets/does-not-exist.js`);
      assert.equal(missingResp.status, 404);

      // 6. /api/* and /mcp never fall back to index.html
      const apiResp = await fetch(`${base}/api/unknown`);
      assert.equal(apiResp.status, 404);
      const mcpResp = await fetch(`${base}/mcp`);
      assert.equal(mcpResp.status, 404);

      // 7. Path traversal outside distDir is rejected (encoded slash survives URL parsing and hits resolveContainedPath -> 403)
      const travRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          { hostname: '127.0.0.1', port: addr.port, path: '/..%2fsecret.txt', method: 'GET' },
          (res) => {
            let body = '';
            res.on('data', (chunk) => (body += String(chunk)));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(travRes.status, 403);
      assert.doesNotMatch(travRes.body, /TOP_SECRET/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
