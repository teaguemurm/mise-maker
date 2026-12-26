import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildMiseLaunchShim, writeNewProjectAgentDocs } from './agentDocs.ts';
import { findEnclosingGameDir, parseCliArgs, runCli } from './cli.ts';
import {
  getRuntimeStatePath,
  getStudioLogPath,
  readInstallPointer,
  readRuntimeState,
  STUDIO_ROOT,
  TOOL_ROOT,
  writeInstallPointer,
  writeRuntimeState,
} from './config.ts';
import { isStudioDistFresh } from './staticUi.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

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

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

describe('mise-maker CLI and launch shim', () => {
  it('parses CLI commands, ports, and flags accurately', () => {
    const def = parseCliArgs([]);
    assert.equal(def.command, 'open');
    assert.equal(def.noOpen, false);
    assert.equal(def.detach, false);
    assert.equal(def.dev, false);
    assert.equal(def.follow, false);
    assert.equal(def.lines, 80);
    assert.equal(def.launcher, false);
    assert.equal(def.apiPort, 4174);
    assert.equal(def.uiPort, 5173);
    assert.equal(def.uiPortExplicit, false);

    const devCmd = parseCliArgs(['open', '--dev']);
    assert.equal(devCmd.dev, true);
    assert.equal(devCmd.uiPortExplicit, false);

    const custom = parseCliArgs([
      'open',
      '/tmp/my-game',
      '--no-open',
      '-d',
      '--api-port=4274',
      '--ui-port',
      '5273',
    ]);
    assert.equal(custom.command, 'open');
    assert.equal(custom.targetDir, path.resolve('/tmp/my-game'));
    assert.equal(custom.noOpen, true);
    assert.equal(custom.detach, true);
    assert.equal(custom.apiPort, 4274);
    assert.equal(custom.uiPort, 5273);
    assert.equal(custom.uiPortExplicit, true);
    assert.equal(custom.error, undefined);

    const fgOverride = parseCliArgs(['-d', '--fg']);
    assert.equal(fgOverride.detach, false);

    const stopCmd = parseCliArgs(['stop', '--api-port', '4274']);
    assert.equal(stopCmd.command, 'stop');
    assert.equal(stopCmd.apiPort, 4274);

    const statusCmd = parseCliArgs(['status']);
    assert.equal(statusCmd.command, 'status');

    const logsCmd = parseCliArgs(['logs', '-f', '-n', '25']);
    assert.equal(logsCmd.command, 'logs');
    assert.equal(logsCmd.follow, true);
    assert.equal(logsCmd.lines, 25);

    const restartCmd = parseCliArgs(['restart', '/tmp/my-game', '--detach']);
    assert.equal(restartCmd.command, 'restart');
    assert.equal(restartCmd.targetDir, path.resolve('/tmp/my-game'));
    assert.equal(restartCmd.detach, true);

    const bad = parseCliArgs(['--bogus']);
    assert.match(bad.error || '', /Unknown option/);

    const badLines = parseCliArgs(['logs', '-n', '0']);
    assert.match(badLines.error || '', /Invalid line count/);

    // `help` only triggers help as the first subcommand, not as a target folder name after `open`
    const helpSub = parseCliArgs(['help']);
    assert.equal(helpSub.command, 'help');
    const openHelpDir = parseCliArgs(['open', 'help']);
    assert.equal(openHelpDir.command, 'open');
    assert.equal(openHelpDir.targetDir, path.resolve('help'));

    // `--` ends flag parsing so directories starting with `-` work cleanly
    const dashDir = parseCliArgs(['--', '-my-game']);
    assert.equal(dashDir.command, 'open');
    assert.equal(dashDir.targetDir, path.resolve('-my-game'));
    assert.equal(dashDir.error, undefined);

    // STUDIO_UI_PORT fallback works when VITE_PORT is unset
    const envPort = parseCliArgs([], { STUDIO_UI_PORT: '5333' });
    assert.equal(envPort.uiPort, 5333);
    assert.equal(envPort.uiPortExplicit, true);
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

  it('status, logs, and stop manage tracked Studio PIDs and refuse mismatched runnerPid', async () => {
    const root = makeTempDir('mise-cli-lifecycle-');
    const prevCache = process.env.MISE_MAKER_CACHE;
    const cacheDir = path.join(root, 'cache');
    process.env.MISE_MAKER_CACHE = cacheDir;

    const dummy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    assert.ok(dummy.pid);

    let healthRunnerPid: number | undefined = dummy.pid + 1; // intentionally mismatched first
    let healthAlive = true;
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/api/health') {
        if (!healthAlive) {
          res.writeHead(503);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, active: false, runnerPid: healthRunnerPid }));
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
      const logPath = getStudioLogPath(port);
      fs.mkdirSync(path.dirname(logPath), { recursive: true });

      // Missing log returns 1; existing log returns 0
      assert.equal(await runCli(['logs', '--api-port', String(port)]), 1);
      fs.writeFileSync(logPath, 'line 1\nline 2\n', 'utf-8');
      assert.equal(await runCli(['logs', '-n', '1', '--api-port', String(port)]), 0);

      writeRuntimeState({
        pid: dummy.pid,
        apiPort: port,
        uiPort: port + 1,
        detached: true,
        logPath,
        startedAt: new Date().toISOString(),
      });

      // status succeeds while healthy
      assert.equal(await runCli(['status', '--api-port', String(port)]), 0);

      // Mismatched runnerPid must refuse to kill dummy
      assert.equal(await runCli(['stop', '--api-port', String(port)]), 1);
      assert.equal(dummy.exitCode, null);

      // Matching runnerPid cleanly terminates dummy and clears runtime state
      healthRunnerPid = dummy.pid;
      const closeServerOnExit = new Promise<void>((resolve) => {
        dummy.once('exit', () => {
          healthAlive = false;
          resolve();
        });
      });
      const stopPromise = runCli(['stop', '--api-port', String(port)]);
      await closeServerOnExit;
      assert.equal(await stopPromise, 0);
      assert.equal(readRuntimeState(port), null);
      assert.equal(fs.existsSync(getRuntimeStatePath(port)), false);

      // status returns 1 when offline
      assert.equal(await runCli(['status', '--api-port', String(port)]), 1);
    } finally {
      if (dummy.exitCode === null) {
        dummy.kill('SIGKILL');
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
      else process.env.MISE_MAKER_CACHE = prevCache;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('cleanly shuts down foreground Studio on SIGINT and manages detached start/stop via bin/mise-maker.mjs', async () => {
    const root = makeTempDir('mise-cli-e2e-');
    const prevCache = process.env.MISE_MAKER_CACHE;
    const cacheDir = path.join(root, 'cache');
    process.env.MISE_MAKER_CACHE = cacheDir;
    const binPath = path.join(TOOL_ROOT, 'bin', 'mise-maker.mjs');
    const apiPort = await getFreePort();
    const uiPort = await getFreePort();

    const env = {
      ...process.env,
      MISE_MAKER_CACHE: cacheDir,
    };

    let fgChild: ReturnType<typeof spawn> | null = null;
    const detApiPort = await getFreePort();
    const detUiPort = await getFreePort();

    try {
      // 1. Foreground launch (default) -> wait for /api/health + runtime file -> SIGINT -> clean exit 0
      fgChild = spawn(
        process.execPath,
        [binPath, '--launcher', '--no-open', '--api-port', String(apiPort), '--ui-port', String(uiPort)],
        { cwd: root, env, stdio: 'pipe' }
      );

      let fgReady = false;
      const fgDeadline = Date.now() + 15000;
      while (Date.now() < fgDeadline) {
        if (fgChild.exitCode !== null) break;
        try {
          const [apiResp, uiResp] = await Promise.all([
            fetch(`http://127.0.0.1:${apiPort}/api/health`, {
              signal: AbortSignal.timeout(500),
            }),
            fetch(`http://127.0.0.1:${uiPort}/`, {
              signal: AbortSignal.timeout(500),
            }),
          ]);
          const rt = readRuntimeState(apiPort);
          if (apiResp.ok && uiResp.ok && rt?.uiPid && rt?.sidecarPid) {
            fgReady = true;
            break;
          }
        } catch {
          // wait
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.equal(fgReady, true, 'Foreground Studio should become healthy and write runtime state');
      const fgRuntime = readRuntimeState(apiPort);
      assert.ok(fgRuntime?.sidecarPid && fgRuntime?.uiPid);

      const fgExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        fgChild!.once('exit', (code, signal) => resolve({ code, signal }));
      });
      fgChild.kill('SIGINT');
      const fgRes = await Promise.race([
        fgExit,
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Foreground SIGINT timed out')), 7000)),
      ]);
      assert.equal(fgRes.code, 0);
      assert.equal(fs.existsSync(getRuntimeStatePath(apiPort)), false);
      assert.equal(isPidAlive(fgRuntime.sidecarPid), false, 'Foreground SIGINT must stop sidecar/watch');
      assert.equal(isPidAlive(fgRuntime.uiPid), false, 'Foreground SIGINT must stop Vite UI');
      assert.equal(await isPortFree(apiPort), true, 'Foreground SIGINT must free API port');
      assert.equal(await isPortFree(uiPort), true, 'Foreground SIGINT must free UI port');

      // 2. Detached launch (-d) -> status -> stop (and verify UI + sidecar + ports all release cleanly)
      execFileSync(
        process.execPath,
        [binPath, 'open', '-d', '--launcher', '--no-open', '--api-port', String(detApiPort), '--ui-port', String(detUiPort)],
        { cwd: root, env, encoding: 'utf-8' }
      );
      const detRuntime = readRuntimeState(detApiPort);
      assert.ok(detRuntime, 'Detached launch should write runtime state');
      assert.ok(detRuntime.sidecarPid && detRuntime.uiPid, 'Runtime state should record sidecarPid and uiPid');
      assert.equal(fs.existsSync(getStudioLogPath(detApiPort)), true);

      execFileSync(
        process.execPath,
        [binPath, 'status', '--api-port', String(detApiPort)],
        { cwd: root, env, encoding: 'utf-8' }
      );

      // Detached mode must ignore SIGHUP so closing a parent terminal never kills Studio
      if (process.platform !== 'win32') {
        process.kill(detRuntime.pid, 'SIGHUP');
        if (detRuntime.sidecarPid) process.kill(detRuntime.sidecarPid, 'SIGHUP');
        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.equal(isPidAlive(detRuntime.pid), true, 'Detached dev-runner must ignore SIGHUP');
        assert.equal(isPidAlive(detRuntime.sidecarPid), true, 'Detached sidecar must ignore SIGHUP');
        execFileSync(
          process.execPath,
          [binPath, 'status', '--api-port', String(detApiPort)],
          { cwd: root, env, encoding: 'utf-8' }
        );
      }

      execFileSync(
        process.execPath,
        [binPath, 'stop', '--api-port', String(detApiPort)],
        { cwd: root, env, encoding: 'utf-8' }
      );
      assert.equal(fs.existsSync(getRuntimeStatePath(detApiPort)), false);
      assert.equal(isPidAlive(detRuntime.pid), false, 'Detached stop must terminate dev-runner');
      assert.equal(isPidAlive(detRuntime.sidecarPid), false, 'Detached stop must terminate sidecar/watch');
      assert.equal(isPidAlive(detRuntime.uiPid), false, 'Detached stop must terminate Vite UI');
      assert.equal(await isPortFree(detApiPort), true, 'Detached stop must free API port');
      assert.equal(await isPortFree(detUiPort), true, 'Detached stop must free UI port');

      // 3. Immediately relaunching on the exact same ports must succeed (regression test for leaked Vite on 5173)
      execFileSync(
        process.execPath,
        [binPath, 'open', '-d', '--launcher', '--no-open', '--api-port', String(detApiPort), '--ui-port', String(detUiPort)],
        { cwd: root, env, encoding: 'utf-8' }
      );
      execFileSync(
        process.execPath,
        [binPath, 'stop', '--api-port', String(detApiPort)],
        { cwd: root, env, encoding: 'utf-8' }
      );
      assert.equal(await isPortFree(detApiPort), true);
      assert.equal(await isPortFree(detUiPort), true);
    } finally {
      if (fgChild && fgChild.exitCode === null) {
        fgChild.kill('SIGTERM');
      }
      await runCli(['stop', '--api-port', String(apiPort)]).catch(() => {});
      await runCli(['stop', '--api-port', String(detApiPort)]).catch(() => {});
      if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
      else process.env.MISE_MAKER_CACHE = prevCache;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('serves prebuilt studio/dist directly on apiPort in static production mode without spawning Vite', async (t) => {
    if (!isStudioDistFresh(STUDIO_ROOT).fresh) {
      t.skip('studio/dist is not freshly built in this pre-build test run');
      return;
    }
    const root = makeTempDir('mise-cli-static-');
    const prevCache = process.env.MISE_MAKER_CACHE;
    const cacheDir = path.join(root, 'cache');
    process.env.MISE_MAKER_CACHE = cacheDir;
    const binPath = path.join(TOOL_ROOT, 'bin', 'mise-maker.mjs');
    const apiPort = await getFreePort();
    const env: NodeJS.ProcessEnv = { ...process.env, MISE_MAKER_CACHE: cacheDir };
    delete env.VITE_PORT;
    delete env.STUDIO_UI_PORT;
    delete env.MISE_MAKER_DEV;

    try {
      execFileSync(
        process.execPath,
        [binPath, 'open', '-d', '--launcher', '--no-open', '--api-port', String(apiPort)],
        { cwd: root, env, encoding: 'utf-8' }
      );
      const rt = readRuntimeState(apiPort);
      assert.ok(rt, 'Static production launch should write runtime state');
      assert.equal(rt.apiPort, apiPort);
      assert.equal(rt.uiPort, apiPort, 'Static production mode should serve UI on apiPort');
      assert.ok(rt.sidecarPid, 'Sidecar PID should be recorded');
      assert.equal(rt.uiPid, undefined, 'Static production mode must not spawn a Vite UI child process');

      const [healthResp, htmlResp] = await Promise.all([
        fetch(`http://127.0.0.1:${apiPort}/api/health`),
        fetch(`http://127.0.0.1:${apiPort}/`),
      ]);
      assert.equal(healthResp.status, 200);
      const health = (await healthResp.json()) as { ok: boolean; servingStaticUi?: boolean; uiPort?: number };
      assert.equal(health.ok, true);
      assert.equal(health.servingStaticUi, true);
      assert.equal(health.uiPort, apiPort);

      assert.equal(htmlResp.status, 200);
      assert.match(htmlResp.headers.get('content-type') || '', /text\/html/);
      assert.ok(htmlResp.headers.get('content-security-policy'), 'Static HTML must include CSP header');
      assert.match(await htmlResp.text(), /<div id="root"/);

      execFileSync(process.execPath, [binPath, 'status', '--api-port', String(apiPort)], {
        cwd: root,
        env,
        encoding: 'utf-8',
      });
      execFileSync(process.execPath, [binPath, 'stop', '--api-port', String(apiPort)], {
        cwd: root,
        env,
        encoding: 'utf-8',
      });
      assert.equal(fs.existsSync(getRuntimeStatePath(apiPort)), false);
      assert.equal(await isPortFree(apiPort), true);
    } finally {
      await runCli(['stop', '--api-port', String(apiPort)]).catch(() => {});
      if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
      else process.env.MISE_MAKER_CACHE = prevCache;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
