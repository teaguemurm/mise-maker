import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildMiseLaunchShim, writeNewProjectAgentDocs } from './agentDocs.ts';
import { findEnclosingGameDir, parseCliArgs, runCli } from './cli.ts';
import { readInstallPointer, TOOL_ROOT, writeInstallPointer } from './config.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('mise-maker CLI and launch shim', () => {
  it('parses CLI commands, ports, and flags accurately', () => {
    const def = parseCliArgs([]);
    assert.equal(def.command, 'open');
    assert.equal(def.noOpen, false);
    assert.equal(def.foreground, false);
    assert.equal(def.launcher, false);
    assert.equal(def.apiPort, 4174);
    assert.equal(def.uiPort, 5173);

    const custom = parseCliArgs([
      'open',
      '/tmp/my-game',
      '--no-open',
      '--fg',
      '--api-port=4274',
      '--ui-port',
      '5273',
    ]);
    assert.equal(custom.command, 'open');
    assert.equal(custom.targetDir, path.resolve('/tmp/my-game'));
    assert.equal(custom.noOpen, true);
    assert.equal(custom.foreground, true);
    assert.equal(custom.apiPort, 4274);
    assert.equal(custom.uiPort, 5273);
    assert.equal(custom.error, undefined);

    const bad = parseCliArgs(['--bogus']);
    assert.match(bad.error || '', /Unknown option/);
  });

  it('finds enclosing studio.config.json from nested directories and skips TOOL_ROOT', () => {
    const root = makeTempDir('mise-cli-find-');
    try {
      const gameDir = path.join(root, 'my-game');
      const nested = path.join(gameDir, 'src', 'scenes');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(gameDir, 'studio.config.json'), '{}', 'utf-8');

      assert.equal(findEnclosingGameDir(nested, TOOL_ROOT), fs.realpathSync(gameDir));
      assert.equal(findEnclosingGameDir(root, TOOL_ROOT), null);
      assert.equal(findEnclosingGameDir(TOOL_ROOT, TOOL_ROOT), null);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('writes and reads local install.json pointer and resolves launch.mjs without PATH', () => {
    const root = makeTempDir('mise-cli-shim-');
    const prevCache = process.env.MISE_MAKER_CACHE;
    try {
      const cacheDir = path.join(root, 'cache');
      const pointerPath = path.join(cacheDir, 'install.json');
      writeInstallPointer(TOOL_ROOT, pointerPath);

      const loaded = readInstallPointer(pointerPath);
      assert.ok(loaded);
      assert.equal(loaded.toolRoot, fs.realpathSync(TOOL_ROOT));

      const gameDir = path.join(root, 'game');
      fs.mkdirSync(gameDir, { recursive: true });
      const created = writeNewProjectAgentDocs(gameDir, {
        title: 'Shim Test',
        genre: 'other',
        engine: 'phaser',
        dataFormat: 'json',
        assetsDir: 'assets',
        dataDir: 'data',
        toolRoot: TOOL_ROOT,
      });
      assert.ok(created.includes('.mise-maker/launch.mjs'));
      assert.equal(
        fs.readFileSync(path.join(gameDir, '.mise-maker', 'launch.mjs'), 'utf-8'),
        buildMiseLaunchShim()
      );

      // Run launch.mjs with empty PATH so it must resolve via install.json
      const out = execFileSync(
        process.execPath,
        [path.join(gameDir, '.mise-maker', 'launch.mjs'), '--version'],
        {
          cwd: gameDir,
          env: {
            ...process.env,
            PATH: '',
            MISE_MAKER_CACHE: cacheDir,
          },
          encoding: 'utf-8',
        }
      );
      assert.match(out.trim(), /^\d+\.\d+\.\d+/);
    } finally {
      if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
      else process.env.MISE_MAKER_CACHE = prevCache;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('switches an already-running sidecar only when active gameDir differs', async () => {
    const root = makeTempDir('mise-cli-switch-');
    const prevCache = process.env.MISE_MAKER_CACHE;
    process.env.MISE_MAKER_CACHE = path.join(root, 'cache');

    const gameA = path.join(root, 'game-a');
    const gameB = path.join(root, 'game-b');
    fs.mkdirSync(gameA, { recursive: true });
    fs.mkdirSync(gameB, { recursive: true });
    fs.writeFileSync(path.join(gameA, 'studio.config.json'), JSON.stringify({ title: 'Game A' }));
    fs.writeFileSync(path.join(gameB, 'studio.config.json'), JSON.stringify({ title: 'Game B' }));

    let activeDir = fs.realpathSync(gameA);
    let switchCalls = 0;

    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'GET' && req.url === '/api/config') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ gameDir: activeDir, title: activeDir === fs.realpathSync(gameA) ? 'Game A' : 'Game B' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/projects/switch') {
        let body = '';
        req.on('data', (c) => (body += String(c)));
        req.on('end', () => {
          switchCalls += 1;
          const parsed = JSON.parse(body) as { gameDir: string };
          activeDir = fs.realpathSync(parsed.gameDir);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ config: { gameDir: activeDir, title: 'Game B' } }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const port = addr.port;

    try {
      // Already on gameA -> should NOT trigger /api/projects/switch
      const codeA = await runCli([
        'open',
        gameA,
        '--no-open',
        '--api-port',
        String(port),
        '--ui-port',
        String(port + 1),
      ]);
      assert.equal(codeA, 0);
      assert.equal(switchCalls, 0);

      // Different gameB -> should call /api/projects/switch once
      const codeB = await runCli([
        'open',
        gameB,
        '--no-open',
        '--api-port',
        String(port),
        '--ui-port',
        String(port + 1),
      ]);
      assert.equal(codeB, 0);
      assert.equal(switchCalls, 1);
      assert.equal(activeDir, fs.realpathSync(gameB));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
      else process.env.MISE_MAKER_CACHE = prevCache;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
