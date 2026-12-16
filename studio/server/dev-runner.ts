import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  clearRuntimeState,
  STUDIO_ROOT,
  TOOL_ROOT,
  tryResolveGameDir,
  writeInstallPointer,
  writeRuntimeState,
} from './config.ts';

function checkNodeVersion(): void {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 6)) {
    console.error(
      `[mise-maker] Node.js >= 22.6.0 is required (found v${process.versions.node}). Please upgrade Node.js and retry.`
    );
    process.exit(1);
  }
}

function isPortAvailable(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, host);
  });
}

async function isMiseSidecarHealthy(port: number): Promise<boolean> {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1200) });
    if (!resp.ok) return false;
    const json = (await resp.json()) as { ok?: boolean };
    return Boolean(json.ok);
  } catch {
    return false;
  }
}

async function waitForSidecarReady(
  port: number,
  sidecar: ChildProcess,
  timeoutMs = 15_000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (sidecar.exitCode !== null || sidecar.signalCode !== null) {
      return false;
    }
    if (await isMiseSidecarHealthy(port)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function main(): Promise<void> {
  checkNodeVersion();
  writeInstallPointer(TOOL_ROOT);

  const viteJs = path.join(STUDIO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteJs)) {
    console.error('[mise-maker] Dependencies are not installed yet.');
    console.error('Run this first:\n\n  npm run setup\n');
    process.exit(1);
  }

  const apiPort = Number(process.env.STUDIO_API_PORT || 4174);
  const uiPort = Number(process.env.VITE_PORT || 5173);
  const extraArgs = process.argv.slice(2);
  const hasExplicitGameDir =
    extraArgs.some((a) => a === '--game-dir' || a.startsWith('--game-dir=')) ||
    Boolean(process.env.STUDIO_GAME_DIR);
  const requestedGameDir = hasExplicitGameDir ? tryResolveGameDir(extraArgs) : null;

  const apiFree = await isPortAvailable(apiPort);
  const uiFree = await isPortAvailable(uiPort);
  if (!apiFree || !uiFree) {
    if (await isMiseSidecarHealthy(apiPort)) {
      if (requestedGameDir) {
        try {
          const cfgResp = await fetch(`http://127.0.0.1:${apiPort}/api/config`, {
            signal: AbortSignal.timeout(1200),
          });
          const cfg = cfgResp.ok
            ? ((await cfgResp.json()) as { gameDir?: string })
            : null;
          if (!cfg?.gameDir || path.resolve(cfg.gameDir) !== path.resolve(requestedGameDir)) {
            await fetch(`http://127.0.0.1:${apiPort}/api/projects/switch`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ gameDir: requestedGameDir }),
              signal: AbortSignal.timeout(10000),
            });
            console.log(`[mise-maker] Switched running Studio to ${requestedGameDir}`);
          }
        } catch {
          // non-fatal
        }
      }
      console.log(`[mise-maker] Already running!`);
      console.log(`  Studio UI : http://127.0.0.1:${uiPort}`);
      console.log(`  Local MCP : http://127.0.0.1:${apiPort}/mcp`);
      process.exit(0);
    }
    const busyPort = !apiFree ? apiPort : uiPort;
    console.error(
      `[mise-maker] Port ${busyPort} is already in use by another process. Free port ${busyPort} or set STUDIO_API_PORT / VITE_PORT.`
    );
    process.exit(1);
  }

  // Inspect initial resolution only for the startup banner; never pin it into
  // STUDIO_GAME_DIR / --game-dir so --watch restarts honor runtime project switches.
  const initialGameDir = tryResolveGameDir(extraArgs);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    STUDIO_API_PORT: String(apiPort),
    VITE_PORT: String(uiPort),
    MISE_MAKER_RUNNER_PID: String(process.pid),
  };
  const watchEnabled =
    process.env.MISE_MAKER_WATCH_SERVER !== '0' &&
    (process.platform === 'darwin' || process.platform === 'win32');
  const sidecarArgs = [
    ...(watchEnabled ? ['--watch-path=server', '--watch-path=src/shared', '--watch-preserve-output'] : []),
    '--experimental-strip-types',
    'server/index.ts',
    ...extraArgs,
  ];

  console.log('');
  console.log('  Mise Maker Studio');
  console.log(`  ├─ Studio UI  : http://127.0.0.1:${uiPort}`);
  console.log(`  ├─ Sidecar API: http://127.0.0.1:${apiPort}`);
  console.log(`  ├─ Local MCP  : http://127.0.0.1:${apiPort}/mcp`);
  console.log(`  └─ Project    : ${initialGameDir || 'Welcome Launcher'}`);
  console.log('');

  let ui: ChildProcess | null = null;
  let shuttingDown = false;

  const sidecar = spawn(process.execPath, sidecarArgs, {
    cwd: STUDIO_ROOT,
    env,
    stdio: 'inherit',
  });

  const terminateChild = async (child: ChildProcess | null, timeoutMs = 3500): Promise<void> => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      child.once('exit', done);
      try {
        child.kill('SIGTERM');
      } catch {
        done();
        return;
      }
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          if (process.platform === 'win32' && child.pid) {
            spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
          } else {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }
        done();
      }, timeoutMs);
      timer.unref();
    });
  };

  async function shutdown(exitCode = 0): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    await Promise.allSettled([terminateChild(sidecar), terminateChild(ui)]);
    clearRuntimeState(apiPort, process.pid);
    process.exit(exitCode);
  }

  process.on('SIGINT', () => void shutdown(0));
  process.on('SIGTERM', () => void shutdown(0));
  process.on('SIGHUP', () => void shutdown(0));
  process.on('exit', () => clearRuntimeState(apiPort, process.pid));

  sidecar.on('exit', (code) => {
    if (!shuttingDown) {
      void shutdown(code ?? 0);
    }
  });

  writeRuntimeState({
    pid: process.pid,
    apiPort,
    uiPort,
    detached: process.env.MISE_MAKER_DETACHED === '1',
    ...(process.env.MISE_MAKER_LOG_PATH ? { logPath: process.env.MISE_MAKER_LOG_PATH } : {}),
    startedAt: new Date().toISOString(),
  });

  // Wait for the sidecar API to bind before starting Vite so the first browser load never hits ECONNREFUSED.
  const sidecarReady = await waitForSidecarReady(apiPort, sidecar, 15_000);
  if (shuttingDown) return;
  if (!sidecarReady) {
    if (sidecar.exitCode !== null || sidecar.signalCode !== null) {
      await shutdown(sidecar.exitCode ?? 1);
      return;
    }
    console.warn(
      `[mise-maker] Sidecar on http://127.0.0.1:${apiPort} is taking longer than expected; starting Studio UI anyway.`
    );
  }

  // Spawn Vite via node + vite.js so macOS, Linux, and Windows all work identically
  ui = spawn(process.execPath, [viteJs, '--host', '127.0.0.1', '--port', String(uiPort)], {
    cwd: STUDIO_ROOT,
    env,
    stdio: 'inherit',
  });

  ui.on('exit', (code) => {
    if (!shuttingDown) {
      void shutdown(code ?? 0);
    }
  });
}

void main();
