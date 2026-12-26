import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BUILTIN_TABS_META } from '../src/shared/capabilities.ts';
import { buildInboxBuckets } from '../src/shared/reviewQueue.ts';
import {
  clearRuntimeState,
  ensureAssetCacheRoot,
  getStudioLogPath,
  loadStudioContextForDir,
  readRuntimeState,
  STUDIO_ROOT,
  TOOL_ROOT,
  writeInstallPointer,
} from './config.ts';
import {
  buildSinceCheckInSummary,
  getChangesSummary,
  getRecentGitCommits,
} from './changes.ts';
import { listCustomTabs } from './customTabs.ts';
import { computeBaselineDelta } from './decisionBaseline.ts';
import { GeminiDecisionsTransport } from './decisionClient.ts';
import { buildSingleCommitReplayPacket } from './decisionPacket.ts';
import { readStoredDecisionSettings, resolveDecisionApiKey } from './decisionSettings.ts';
import { buildTriageQuestions, interpretDecisionAnswers, runDecisionTriage } from './decisionTriage.ts';
import { type LedgerStateCache, readLedgerSync, rescanAssets } from './ledger.ts';
import { killProcessTree, killProcessTreeSync } from './processUtils.ts';
import { isStudioDistFresh } from './staticUi.ts';
import { detectStudioDrift } from './studioDrift.ts';

const execFileAsync = promisify(execFile);

export type CliCommand =
  | 'open'
  | 'stop'
  | 'status'
  | 'logs'
  | 'restart'
  | 'triage'
  | 'help'
  | 'version';

export interface ParsedCliArgs {
  command: CliCommand;
  targetDir?: string;
  explicitGameDir?: string;
  noOpen: boolean;
  detach: boolean;
  dev: boolean;
  follow: boolean;
  lines: number;
  launcher: boolean;
  apiPort: number;
  uiPort: number;
  uiPortExplicit: boolean;
  replay?: number;
  model?: string;
  json: boolean;
  error?: string;
}

function resolveUserPath(raw: string): string {
  const expanded = raw.trim().replace(/^~(?=[/\\]|$)/, os.homedir());
  return path.resolve(expanded);
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function canonicalSafe(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function parseCliArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env
): ParsedCliArgs {
  let command: CliCommand = 'open';
  let noOpen = false;
  let detach = false;
  let dev = env.MISE_MAKER_DEV === '1';
  let follow = false;
  let lines = 80;
  let launcher = false;
  let explicitGameDir: string | undefined;
  let positionalDir: string | undefined;
  let apiPort = Number(env.STUDIO_API_PORT || 4174);
  let uiPortExplicit = Boolean(env.VITE_PORT || env.STUDIO_UI_PORT);
  let uiPort = Number(env.VITE_PORT || env.STUDIO_UI_PORT || 5173);
  let replay: number | undefined;
  let model: string | undefined;
  let json = false;
  let sawSubcommand = false;
  let endOfFlags = false;

  const fail = (error: string): ParsedCliArgs => ({
    command: 'open',
    noOpen,
    detach,
    dev,
    follow,
    lines: Number.isInteger(lines) && lines > 0 ? lines : 80,
    launcher,
    apiPort: Number.isInteger(apiPort) && apiPort > 0 && apiPort <= 65535 ? apiPort : 4174,
    uiPort: Number.isInteger(uiPort) && uiPort > 0 && uiPort <= 65535 ? uiPort : 5173,
    uiPortExplicit,
    ...(replay !== undefined ? { replay } : {}),
    ...(model ? { model } : {}),
    json,
    error,
  });

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!endOfFlags) {
      if (arg === '--help' || arg === '-h' || (!sawSubcommand && arg === 'help')) {
        command = 'help';
        sawSubcommand = true;
        continue;
      }
      if (arg === '--version' || arg === '-v') {
        command = 'version';
        continue;
      }
      if (arg === '--no-open') {
        noOpen = true;
        continue;
      }
      if (arg === '-d' || arg === '--detach' || arg === '--bg') {
        detach = true;
        continue;
      }
      if (arg === '--foreground' || arg === '--fg') {
        detach = false;
        continue;
      }
      if (arg === '--dev') {
        dev = true;
        continue;
      }
      if (arg === '-f' || arg === '--follow') {
        follow = true;
        continue;
      }
      if (arg === '-n' || arg === '--lines') {
        const next = argv[i + 1];
        if (!next) return fail(`Missing value for ${arg}`);
        lines = Number(argv[++i]);
        continue;
      }
      if (arg.startsWith('--lines=')) {
        lines = Number(arg.slice('--lines='.length));
        continue;
      }
      if (arg === '--launcher') {
        launcher = true;
        continue;
      }
      if (arg === '--game-dir') {
        const next = argv[i + 1];
        if (!next) return fail('Missing value for --game-dir');
        explicitGameDir = resolveUserPath(argv[++i]);
        continue;
      }
      if (arg.startsWith('--game-dir=')) {
        explicitGameDir = resolveUserPath(arg.slice('--game-dir='.length));
        continue;
      }
      if (arg === '--api-port') {
        const next = argv[i + 1];
        if (!next) return fail('Missing value for --api-port');
        apiPort = Number(argv[++i]);
        continue;
      }
      if (arg.startsWith('--api-port=')) {
        apiPort = Number(arg.slice('--api-port='.length));
        continue;
      }
      if (arg === '--ui-port') {
        const next = argv[i + 1];
        if (!next) return fail('Missing value for --ui-port');
        uiPort = Number(argv[++i]);
        uiPortExplicit = true;
        continue;
      }
      if (arg.startsWith('--ui-port=')) {
        uiPort = Number(arg.slice('--ui-port='.length));
        uiPortExplicit = true;
        continue;
      }
      if (arg === '--replay') {
        const next = argv[i + 1];
        if (!next) return fail('Missing value for --replay');
        replay = Number(argv[++i]);
        continue;
      }
      if (arg.startsWith('--replay=')) {
        replay = Number(arg.slice('--replay='.length));
        continue;
      }
      if (arg === '--model') {
        const next = argv[i + 1];
        if (!next) return fail('Missing value for --model');
        model = argv[++i];
        continue;
      }
      if (arg.startsWith('--model=')) {
        model = arg.slice('--model='.length);
        continue;
      }
      if (arg === '--json') {
        json = true;
        continue;
      }
      if (arg === '--') {
        endOfFlags = true;
        continue;
      }
      if (arg.startsWith('-')) {
        return fail(`Unknown option: ${arg}`);
      }
    }
    if (
      !endOfFlags &&
      !sawSubcommand &&
      (arg === 'open' ||
        arg === 'stop' ||
        arg === 'status' ||
        arg === 'logs' ||
        arg === 'restart' ||
        arg === 'triage')
    ) {
      sawSubcommand = true;
      command = arg;
      continue;
    }
    if (!positionalDir && (command === 'open' || command === 'restart' || command === 'triage')) {
      positionalDir = resolveUserPath(arg);
      sawSubcommand = true;
      continue;
    }
    return fail(`Unexpected argument: ${arg}`);
  }

  if (!Number.isInteger(apiPort) || apiPort <= 0 || apiPort > 65535) {
    return fail(`Invalid API port: ${apiPort}`);
  }
  if (!Number.isInteger(uiPort) || uiPort <= 0 || uiPort > 65535) {
    return fail(`Invalid UI port: ${uiPort}`);
  }
  if (!Number.isInteger(lines) || lines <= 0) {
    return fail(`Invalid line count: ${lines}`);
  }
  if (replay !== undefined && (!Number.isInteger(replay) || replay <= 0 || replay > 100)) {
    return fail(`Invalid replay count: ${replay} (must be 1..100)`);
  }

  return {
    command,
    ...(positionalDir ? { targetDir: positionalDir } : {}),
    ...(explicitGameDir ? { explicitGameDir } : {}),
    noOpen,
    detach,
    dev,
    follow,
    lines,
    launcher,
    apiPort,
    uiPort,
    uiPortExplicit,
    ...(replay !== undefined ? { replay } : {}),
    ...(model ? { model } : {}),
    json,
  };
}

export function findEnclosingGameDir(
  startDir: string,
  toolRoot: string = TOOL_ROOT
): string | null {
  const canonToolRoot = canonicalSafe(toolRoot);
  let current = canonicalSafe(startDir);
  if (!fs.existsSync(current)) return null;
  try {
    if (!fs.statSync(current).isDirectory()) {
      current = path.dirname(current);
    }
  } catch {
    return null;
  }

  while (true) {
    if (current !== canonToolRoot && fs.existsSync(path.join(current, 'studio.config.json'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function isPortAvailable(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

async function isUrlReachable(url: string, timeoutMs = 1000): Promise<boolean> {
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return resp.ok;
  } catch {
    return false;
  }
}

interface HealthInfo {
  ok: boolean;
  active?: boolean;
  gameDir?: string | null;
  runnerPid?: number;
  uiPort?: number;
  servingStaticUi?: boolean;
}

async function fetchSidecarHealth(apiPort: number): Promise<HealthInfo | null> {
  try {
    const resp = await fetch(`http://127.0.0.1:${apiPort}/api/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as HealthInfo;
    return json.ok ? json : null;
  } catch {
    return null;
  }
}

async function isSidecarHealthy(apiPort: number): Promise<boolean> {
  const health = await fetchSidecarHealth(apiPort);
  return Boolean(health?.ok);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

async function getActiveGameDir(
  apiPort: number
): Promise<{ gameDir: string; title?: string } | null> {
  try {
    const resp = await fetch(`http://127.0.0.1:${apiPort}/api/config`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as { gameDir?: unknown; title?: unknown };
    if (typeof json.gameDir === 'string' && json.gameDir.trim()) {
      return {
        gameDir: canonicalSafe(json.gameDir),
        title: typeof json.title === 'string' ? json.title : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function switchRunningProject(
  apiPort: number,
  gameDir: string
): Promise<{ title?: string; gameDir: string }> {
  const resp = await fetch(`http://127.0.0.1:${apiPort}/api/projects/switch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gameDir }),
    signal: AbortSignal.timeout(15000),
  });
  const text = await resp.text();
  let parsed: { config?: { title?: string; gameDir?: string }; error?: string } = {};
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    // ignore non-json
  }
  if (!resp.ok) {
    throw new Error(parsed.error || `HTTP ${resp.status}: ${text}`);
  }
  return {
    title: parsed.config?.title,
    gameDir: parsed.config?.gameDir || gameDir,
  };
}

export function openUrlInBrowser(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
  } catch {
    return;
  }
  const safeUrl = parsed.toString();
  try {
    const child =
      process.platform === 'darwin'
        ? spawn('open', [safeUrl], { detached: true, stdio: 'ignore' })
        : process.platform === 'win32'
          ? spawn('cmd', ['/d', '/c', 'start', '', safeUrl], {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
            })
          : spawn('xdg-open', [safeUrl], { detached: true, stdio: 'ignore' });
    child.on('error', () => {
      // non-fatal if browser opener is missing on headless Linux
    });
    child.unref();
  } catch {
    // non-fatal if headless
  }
}

function readVersion(): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(TOOL_ROOT, 'package.json'), 'utf-8')
    ) as { version?: string };
    return pkg.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function printHelp(): void {
  console.log(`
Mise Maker CLI

Usage:
  mise-maker [open] [dir] [options]
  mise-maker stop [--api-port <port>]
  mise-maker status [--api-port <port>] [--ui-port <port>]
  mise-maker logs [-f] [-n <lines>] [--api-port <port>]
  mise-maker restart [dir] [options]
  mise-maker triage [--game-dir <dir>] [--replay <N>] [--model <id>] [--json]

Commands:
  open [dir]          Start Mise Maker in the foreground (default) or switch the
                      running Studio to [dir], then open your browser
  stop                Stop a running Mise Maker Studio instance
  status              Show running status, PID, ports, and active project
  logs                Print or follow background Studio logs
  restart [dir]       Stop any running Studio and start a fresh instance
  triage              Run Decision Model change triage or replay recent git commits

Options:
  -d, --detach        Run Mise Maker in the background and exit once ready
  --fg, --foreground  Run Mise Maker attached to this terminal (default)
  --dev               Force Vite HMR dev server instead of serving prebuilt studio/dist
  --game-dir <path>   Explicit game directory containing studio.config.json
  --launcher          Open the Welcome Launcher instead of a specific game
  --no-open           Start/switch Mise Maker without opening a browser tab
  -f, --follow        Stream new log lines continuously (with 'logs')
  -n, --lines <num>   Number of trailing log lines to show (default: 80)
  --replay <N>        Evaluate the last N git commits individually (with 'triage')
  --model <id>        Override decision model id (default: from local settings)
  --json              Print machine-readable JSON output (with 'triage')
  --api-port <port>   Sidecar API/MCP port (default: 4174 or STUDIO_API_PORT)
  --ui-port <port>    Web Studio UI port (default: 5173 or VITE_PORT)
  -v, --version       Print version
  -h, --help          Show this help
`.trim());
}

function printReadyBanner(opts: {
  uiUrl: string;
  apiPort: number;
  projectLabel: string;
  pid?: number;
  logPath?: string;
  hint?: string;
}): void {
  console.log('');
  console.log('  Mise Maker Studio');
  console.log(`  ├─ Studio UI  : ${opts.uiUrl}`);
  console.log(`  ├─ Sidecar API: http://127.0.0.1:${opts.apiPort}`);
  console.log(`  ├─ Local MCP  : http://127.0.0.1:${opts.apiPort}/mcp`);
  if (opts.pid) {
    console.log(`  ├─ PID        : ${opts.pid}`);
  }
  console.log(`  ├─ Project    : ${opts.projectLabel}`);
  if (opts.logPath) {
    console.log(`  ├─ Logs       : ${opts.logPath}`);
  }
  if (opts.hint) {
    console.log(`  └─ Lifecycle  : ${opts.hint}`);
  }
  console.log('');
}

async function waitForStudioReady(
  apiPort: number,
  uiPort: number,
  childExited: () => number | null,
  timeoutMs = 15000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const uiUrl = `http://127.0.0.1:${uiPort}/`;
  while (Date.now() < deadline) {
    if (childExited() !== null) return false;
    const [apiOk, uiOk] = await Promise.all([
      isSidecarHealthy(apiPort),
      isUrlReachable(uiUrl, 800),
    ]);
    if (apiOk && uiOk) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function stopStudio(apiPort: number, quietIfStopped = false): Promise<number> {
  const [health, runtime] = await Promise.all([
    fetchSidecarHealth(apiPort),
    Promise.resolve(readRuntimeState(apiPort)),
  ]);

  const trackedChildPids = [runtime?.sidecarPid, runtime?.uiPid].filter(
    (p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 0
  );
  const trackedUiPort = runtime?.uiPort ?? health?.uiPort;
  const anyTrackedAlive = (runnerPid?: number): boolean =>
    Boolean(runnerPid && isPidAlive(runnerPid)) || trackedChildPids.some((pid) => isPidAlive(pid));

  if (!health?.ok && (!runtime || !anyTrackedAlive(runtime.pid))) {
    if (runtime) clearRuntimeState(apiPort, runtime.pid);
    if (!quietIfStopped) {
      console.log(`[mise-maker] Mise Maker Studio is not running on port ${apiPort}.`);
    }
    return 0;
  }

  if (runtime && isPidAlive(runtime.pid) && health?.runnerPid && runtime.pid !== health.runnerPid) {
    console.error(
      `[mise-maker] Refusing to stop PID ${runtime.pid}: live sidecar on port ${apiPort} reports runner PID ${health.runnerPid}.`
    );
    return 1;
  }

  const targetPid = health?.runnerPid ?? runtime?.pid;
  if (!targetPid) {
    if (health?.ok) {
      // Allow graceful HTTP shutdown even when started externally without runnerPid metadata.
      try {
        await fetch(`http://127.0.0.1:${apiPort}/api/system/shutdown`, {
          method: 'POST',
          signal: AbortSignal.timeout(1500),
        });
        const extDeadline = Date.now() + 3000;
        while (Date.now() < extDeadline) {
          const healthy = await isSidecarHealthy(apiPort);
          const uiFree = trackedUiPort ? await isPortAvailable(trackedUiPort) : true;
          if (!healthy && uiFree) {
            console.log(`[mise-maker] Stopped Mise Maker Studio on port ${apiPort}.`);
            return 0;
          }
          await new Promise((r) => setTimeout(r, 120));
        }
        if (!(await isSidecarHealthy(apiPort))) {
          if (trackedUiPort && !(await isPortAvailable(trackedUiPort))) {
            console.warn(
              `[mise-maker] Stopped sidecar on port ${apiPort}, but UI port ${trackedUiPort} is still in use (started without PID metadata).`
            );
          } else {
            console.log(`[mise-maker] Stopped Mise Maker Studio on port ${apiPort}.`);
          }
          return 0;
        }
      } catch {
        // fall through to message below
      }
    }
    console.error(
      `[mise-maker] Mise Maker is running on port ${apiPort}, but no PID metadata was found (it may have been started externally). Stop it from its terminal with Ctrl+C.`
    );
    return 1;
  }

  // If sidecar is offline but a runtime file exists, ensure neither API nor UI port is still
  // active before treating the file as stale (avoids signaling a recycled PID while still
  // stopping an orphaned runner/Vite process holding uiPort).
  if (!health?.ok) {
    const [apiFree, uiFree] = await Promise.all([
      isPortAvailable(apiPort),
      runtime?.uiPort ? isPortAvailable(runtime.uiPort) : Promise.resolve(true),
    ]);
    if (apiFree && uiFree) {
      clearRuntimeState(apiPort, targetPid);
      if (!quietIfStopped) {
        console.log(`[mise-maker] Cleared stale runtime file (port ${apiPort} is not active).`);
      }
      return 0;
    }
  }

  if (!anyTrackedAlive(targetPid)) {
    clearRuntimeState(apiPort, targetPid);
    if (!quietIfStopped) {
      console.log(`[mise-maker] Mise Maker Studio is not running on port ${apiPort}.`);
    }
    return 0;
  }

  // 1. Prefer graceful loopback HTTP shutdown first so sidecar cleans up watchers,
  // stops any running game, and exits cleanly across macOS, Linux, and Windows.
  let requestedHttpShutdown = false;
  if (health?.ok) {
    try {
      const resp = await fetch(`http://127.0.0.1:${apiPort}/api/system/shutdown`, {
        method: 'POST',
        signal: AbortSignal.timeout(1500),
      });
      requestedHttpShutdown = resp.ok;
    } catch {
      // fall back to OS signal / process tree kill
    }
  }

  // Wait briefly for the sidecar worker to finish graceful HTTP cleanup before signaling
  // dev-runner / child trees (under `node --watch`, the watch supervisor and Vite UI stay
  // alive after the sidecar worker exits unless dev-runner is also signaled).
  if (requestedHttpShutdown) {
    const sidecarDeadline = Date.now() + 1800;
    while (Date.now() < sidecarDeadline) {
      if (!(await isSidecarHealthy(apiPort))) break;
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  // 2. Always signal dev-runner (and any surviving tracked child process groups if runner
  // already exited) so `node --watch` and Vite UI tear down cleanly instead of waiting for SIGKILL.
  if (process.platform === 'win32') {
    if (isPidAlive(targetPid)) {
      killProcessTreeSync(targetPid, 'SIGKILL');
    }
    for (const childPid of trackedChildPids) {
      if (isPidAlive(childPid)) {
        killProcessTreeSync(childPid, 'SIGKILL');
      }
    }
  } else {
    if (isPidAlive(targetPid)) {
      try {
        process.kill(targetPid, 'SIGTERM');
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') {
          console.error(
            `[mise-maker] Failed to stop PID ${targetPid}: ${err instanceof Error ? err.message : String(err)}`
          );
          return 1;
        }
      }
    } else {
      for (const childPid of trackedChildPids) {
        if (isPidAlive(childPid)) {
          killProcessTree(childPid, 'SIGTERM');
        }
      }
    }
  }

  const deadline = Date.now() + 4500;
  while (Date.now() < deadline) {
    const alive = anyTrackedAlive(targetPid);
    const healthy = await isSidecarHealthy(apiPort);
    const uiPortFree =
      runtime?.uiPid && runtime.uiPort ? await isPortAvailable(runtime.uiPort) : true;
    if (!alive && !healthy && uiPortFree) {
      clearRuntimeState(apiPort, targetPid);
      console.log(`[mise-maker] Stopped Mise Maker Studio (PID ${targetPid}).`);
      return 0;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  // 3. Escalate if graceful shutdown hung — kill both dev-runner and each tracked child
  // process group (sidecar & Vite run in their own POSIX process groups).
  if (isPidAlive(targetPid)) {
    killProcessTreeSync(targetPid, 'SIGKILL');
  }
  for (const childPid of trackedChildPids) {
    if (isPidAlive(childPid)) {
      killProcessTreeSync(childPid, 'SIGKILL');
    }
  }

  const killDeadline = Date.now() + 1500;
  while (Date.now() < killDeadline) {
    if (!anyTrackedAlive(targetPid) && !(await isSidecarHealthy(apiPort))) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  clearRuntimeState(apiPort, targetPid);
  if (anyTrackedAlive(targetPid) || (await isSidecarHealthy(apiPort))) {
    console.error(`[mise-maker] Timed out waiting for PID ${targetPid} to exit.`);
    return 1;
  }

  console.log(`[mise-maker] Stopped Mise Maker Studio (PID ${targetPid}).`);
  return 0;
}

async function statusStudio(apiPort: number, defaultUiPort: number): Promise<number> {
  const [health, runtime] = await Promise.all([
    fetchSidecarHealth(apiPort),
    Promise.resolve(readRuntimeState(apiPort)),
  ]);

  if (!health?.ok) {
    if (runtime && !isPidAlive(runtime.pid)) {
      clearRuntimeState(apiPort, runtime.pid);
    }
    console.log(`[mise-maker] Mise Maker Studio is stopped (API port ${apiPort}).`);
    return 1;
  }

  const active = await getActiveGameDir(apiPort);
  const uiPort = runtime?.uiPort || health.uiPort || defaultUiPort;
  const pid = health.runnerPid ?? runtime?.pid;
  const mode = runtime ? (runtime.detached ? 'detached' : 'foreground') : 'external';
  const logPath = runtime?.logPath || (runtime?.detached ? getStudioLogPath(apiPort) : undefined);
  const projectLabel = active
    ? active.title
      ? `${active.title} (${active.gameDir})`
      : active.gameDir
    : health.active === false
      ? 'Welcome Launcher'
      : 'Active Project';

  console.log('');
  console.log(`  Mise Maker Studio (running · ${mode})`);
  console.log(`  ├─ Studio UI  : http://127.0.0.1:${uiPort}`);
  console.log(`  ├─ Sidecar API: http://127.0.0.1:${apiPort}`);
  console.log(`  ├─ Local MCP  : http://127.0.0.1:${apiPort}/mcp`);
  if (pid) {
    console.log(`  ├─ PID        : ${pid}`);
  }
  console.log(`  ├─ Project    : ${projectLabel}`);
  if (logPath) {
    console.log(`  ├─ Logs       : ${logPath}`);
  }
  console.log(`  └─ Stop       : mise-maker stop${apiPort !== 4174 ? ` --api-port ${apiPort}` : ''}`);
  console.log('');
  return 0;
}

async function logsStudio(apiPort: number, follow: boolean, lines: number): Promise<number> {
  const runtime = readRuntimeState(apiPort);
  const logPath = runtime?.logPath || getStudioLogPath(apiPort);
  if (!fs.existsSync(logPath)) {
    console.error(`[mise-maker] No background log file found at ${logPath}.`);
    console.error(
      `[mise-maker] Foreground runs stream logs directly to the terminal; detached runs ('mise-maker -d') write to ${logPath}.`
    );
    return 1;
  }

  // Read tail bytes from EOF (capped at 512 KB) and capture exact offset atomically
  // so long-running log files don't consume unbounded RAM and bytes between read & follow aren't lost.
  const MAX_INITIAL_TAIL_BYTES = 512 * 1024;
  let offset = 0;
  {
    const fd = fs.openSync(logPath, 'r');
    try {
      const stat = fs.fstatSync(fd);
      const readStart = Math.max(0, stat.size - MAX_INITIAL_TAIL_BYTES);
      const len = stat.size - readStart;
      let content = '';
      if (len > 0) {
        const buf = Buffer.alloc(len);
        const bytesRead = fs.readSync(fd, buf, 0, len, readStart);
        offset = readStart + bytesRead;
        content = buf.subarray(0, bytesRead).toString('utf-8');
        if (readStart > 0) {
          const firstNl = content.indexOf('\n');
          if (firstNl >= 0) content = content.slice(firstNl + 1);
        }
      } else {
        offset = stat.size;
      }
      const split = content.split(/\r?\n/);
      if (split.length > 0 && split[split.length - 1] === '') split.pop();
      const tail = split.slice(-lines);
      if (tail.length > 0) {
        process.stdout.write(tail.join('\n') + '\n');
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  if (!follow) return 0;

  const decoder = new StringDecoder('utf-8');
  const drainNewBytes = () => {
    try {
      const stat = fs.statSync(logPath);
      if (stat.size < offset) offset = 0;
      if (stat.size === offset) return;
      const fd = fs.openSync(logPath, 'r');
      try {
        const len = Math.min(stat.size - offset, 256 * 1024);
        const buf = Buffer.alloc(len);
        const bytesRead = fs.readSync(fd, buf, 0, len, offset);
        if (bytesRead > 0) {
          offset += bytesRead;
          const chunk = decoder.write(buf.subarray(0, bytesRead));
          if (chunk) process.stdout.write(chunk);
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // ignore transient log rotation
    }
  };

  return await new Promise<number>((resolve) => {
    let watcher: fs.FSWatcher | null = null;
    try {
      watcher = fs.watch(logPath, drainNewBytes);
      watcher.on('error', () => {
        try {
          watcher?.close();
        } catch {
          // ignore
        }
        watcher = null;
      });
    } catch {
      // fallback to polling
    }
    const poll = setInterval(drainNewBytes, 300);
    const finish = () => {
      clearInterval(poll);
      watcher?.close();
      process.off('SIGINT', finish);
      process.off('SIGTERM', finish);
      resolve(0);
    };
    process.on('SIGINT', finish);
    process.on('SIGTERM', finish);
  });
}

async function runTriageCommand(parsed: ParsedCliArgs): Promise<number> {
  const startDir = parsed.explicitGameDir || parsed.targetDir || process.cwd();
  const gameDir = parsed.explicitGameDir
    ? (fs.existsSync(path.join(parsed.explicitGameDir, 'studio.config.json'))
        ? canonicalSafe(parsed.explicitGameDir)
        : null)
    : findEnclosingGameDir(startDir, TOOL_ROOT);
  if (!gameDir) {
    console.error(`[mise-maker triage] No studio.config.json found from ${startDir}. Pass --game-dir <path>.`);
    return 1;
  }

  const stored = readStoredDecisionSettings();
  const resolvedKey = resolveDecisionApiKey(process.env, stored);
  if (!resolvedKey.apiKey) {
    console.error(
      `[mise-maker triage] No Gemini API key configured. Export GEMINI_API_KEY or save a local BYOK key in Settings.`
    );
    return 1;
  }

  const gameCtx = loadStudioContextForDir(gameDir, parsed.apiPort);
  const model =
    parsed.model === 'gemini-decision-1' || parsed.model === 'gemini-decision-2'
      ? parsed.model
      : stored.model;
  const enabledTabs = new Set(gameCtx.config.tabs || []);
  const activeTabs = BUILTIN_TABS_META.filter((m) => m.tier === 'core' || enabledTabs.has(m.id)).map(
    (m) => ({ id: m.id, label: m.label })
  );
  const transport = new GeminiDecisionsTransport({ apiKey: resolvedKey.apiKey });

  if (parsed.replay && parsed.replay > 0) {
    if (!fs.existsSync(path.join(gameDir, '.git'))) {
      console.error(`[mise-maker triage] --replay requires a git repository at ${gameDir}.`);
      return 1;
    }
    const logOut = await execFileAsync(
      'git',
      ['-C', gameDir, 'log', `-n`, String(parsed.replay), '--format=%H'],
      { timeout: 5000 }
    );
    const shas = logOut.stdout
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    const rows: Array<Record<string, unknown>> = [];
    for (const sha of shas) {
      const replayData = await buildSingleCommitReplayPacket(gameCtx, sha, activeTabs, model);
      const questions = buildTriageQuestions(replayData.packet);
      const response = await transport.evaluate({
        model,
        input: replayData.packet.input,
        questions,
      });
      const result = interpretDecisionAnswers(replayData.packet, response, stored.thresholds);
      const commitVerdict = result.commitVerdicts[0];
      rows.push({
        sha: replayData.shortSha,
        subject: replayData.subject,
        files: replayData.filesCount,
        scope: result.scope.score,
        scopeLabel: result.scope.label,
        display: commitVerdict?.display || 'standard',
        playerVisible: result.signals.playerVisible.prob,
        needsCapture: result.signals.needsPlaytestCapture.prob,
        inputTokens: result.usage.inputTokens,
        estimatedUsd: result.usage.estimatedUsd,
      });
    }

    if (parsed.json) {
      console.log(JSON.stringify({ model, gameDir, rows }, null, 2));
      return 0;
    }
    console.log(`\nDecision Model Replay (${model}) — ${gameCtx.config.title}`);
    console.log('─'.repeat(96));
    for (const r of rows) {
      const pv = `${Math.round(Number(r.playerVisible) * 100)}%`;
      const cap = `${Math.round(Number(r.needsCapture) * 100)}%`;
      const usd = `$${Number(r.estimatedUsd).toFixed(5)}`;
      console.log(
        `${String(r.sha).padEnd(8)} scope=${Number(r.scope).toFixed(2)} (${String(r.scopeLabel).padEnd(18)}) ` +
          `disp=${String(r.display).padEnd(13)} vis=${pv.padStart(4)} cap=${cap.padStart(4)} ` +
          `${String(r.inputTokens).padStart(5)}tok ${usd}  ${String(r.subject).slice(0, 42)}`
      );
    }
    return 0;
  }

  const ledger = readLedgerSync(gameCtx.ledgerPath);
  const ledgerCache: LedgerStateCache = {
    ledger,
    items: [],
    waveformCache: new Map(),
    ignoredAssetCount: 0,
  };
  await rescanAssets(gameCtx, ledgerCache);
  const gitAvailable = fs.existsSync(path.join(gameDir, '.git'));
  const [changes, recentCommits, customTabsRes] = await Promise.all([
    getChangesSummary(gameCtx, ledgerCache),
    gitAvailable
      ? getRecentGitCommits(gameDir, 25, null, {
          assetsDir: gameCtx.config.assetsDir,
          dataDir: gameCtx.config.dataDir,
          stagingDir: gameCtx.config.stagingDir,
          assetsIgnore: gameCtx.config.assetsIgnore,
        })
      : Promise.resolve([]),
    listCustomTabs(gameCtx).catch(() => null),
  ]);
  const sinceCheckIn = buildSinceCheckInSummary(gameCtx, ledgerCache, changes, recentCommits, null, []);
  const customTabDataFiles = Array.from(
    new Set(
      (customTabsRes?.tabs || []).flatMap((t) => [
        ...(t.mcp?.dataFiles || []),
        ...(t.inferredDataFiles || []),
      ])
    )
  );
  const customTabLabels: Record<string, string> = {};
  const cliActiveTabs = [...activeTabs];
  for (const ct of customTabsRes?.tabs || []) {
    if (ct.id && ct.label) customTabLabels[ct.id] = ct.label;
    cliActiveTabs.push({ id: ct.id, label: ct.label });
  }
  const studioDrift = detectStudioDrift(gameCtx, ledgerCache, {
    sinceCheckIn,
    recentCommits,
    customTabDataFiles,
    hasCustomTabs: (customTabsRes?.tabs.length || 0) > 0,
  });
  const baselineDelta = computeBaselineDelta(gameCtx, ledgerCache, {
    gitAvailable,
    customTabLabels,
  });
  const inbox = buildInboxBuckets(ledgerCache.ledger, ledgerCache.items);
  const openItems = inbox.forAgent.slice(0, 15).map((it) => ({
    uid: it.uid,
    section: it.section,
    key: it.key,
    title: it.title,
    tabId: it.tabId,
    note: it.note || '',
  }));

  const result = await runDecisionTriage(gameCtx, ledgerCache, {
    baselineDelta,
    recentCommits,
    studioDrift,
    openItems,
    activeTabs: cliActiveTabs,
    transport,
    force: true,
  });

  if (parsed.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  console.log(`\nDecision Model Triage (${result.model}) — ${gameCtx.config.title}`);
  console.log(`Baseline: ${result.baselineReason} (${result.baselineCapturedAt || 'none'}) · ${baselineDelta.totalChangedFiles} files`);
  console.log(`Scope   : ${result.scope.score.toFixed(2)} / 3.0 — ${result.scope.label} (${Math.round(result.scope.confidence * 100)}% conf)`);
  console.log(`Focus   : ${result.primaryFocus.label} (${Math.round(result.primaryFocus.confidence * 100)}%)`);
  console.log(
    `Signals : playerVisible=${Math.round(result.signals.playerVisible.prob * 100)}% ` +
      `capture=${Math.round(result.signals.needsPlaytestCapture.prob * 100)}% ` +
      `sync=${Math.round(result.signals.needsStudioSync.prob * 100)}%`
  );
  if (result.groupVerdicts.length > 0) {
    console.log('Groups  :');
    for (const g of result.groupVerdicts) {
      console.log(`  - [${g.display}] ${g.label} (${g.fileCount} files, ${Math.round(g.confidence * 100)}% conf)`);
    }
  }
  console.log(
    `Usage   : ${result.usage.inputTokens} in / ${result.usage.outputTokens} out tok · $${result.usage.estimatedUsd.toFixed(5)} · ${result.latencyMs}ms`
  );
  return 0;
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseCliArgs(argv);
  if (parsed.error) {
    console.error(`[mise-maker] ${parsed.error}`);
    console.error(`Run 'mise-maker --help' for usage.`);
    return 1;
  }
  if (parsed.command === 'help') {
    printHelp();
    return 0;
  }
  if (parsed.command === 'version') {
    console.log(readVersion());
    return 0;
  }

  writeInstallPointer(TOOL_ROOT);

  if (parsed.command === 'stop') {
    return await stopStudio(parsed.apiPort);
  }
  if (parsed.command === 'status') {
    return await statusStudio(parsed.apiPort, parsed.uiPort);
  }
  if (parsed.command === 'logs') {
    return await logsStudio(parsed.apiPort, parsed.follow, parsed.lines);
  }
  if (parsed.command === 'triage') {
    return await runTriageCommand(parsed);
  }

  const cwd = process.cwd();
  let targetGameDir: string | null = null;

  if (!parsed.launcher) {
    if (parsed.explicitGameDir) {
      if (!fs.existsSync(path.join(parsed.explicitGameDir, 'studio.config.json'))) {
        console.error(
          `[mise-maker] No studio.config.json found in ${parsed.explicitGameDir}.`
        );
        return 1;
      }
      targetGameDir = canonicalSafe(parsed.explicitGameDir);
    } else {
      const startDir = parsed.targetDir || cwd;
      if (parsed.targetDir && !fs.existsSync(parsed.targetDir)) {
        console.error(`[mise-maker] Directory does not exist: ${parsed.targetDir}`);
        return 1;
      }
      targetGameDir = findEnclosingGameDir(startDir, TOOL_ROOT);
      if (!targetGameDir && canonicalSafe(startDir) !== canonicalSafe(TOOL_ROOT)) {
        console.log(
          `[mise-maker] No studio.config.json found in ${startDir} — opening Welcome Launcher.`
        );
      }
    }
  }

  if (parsed.command === 'restart') {
    const stopCode = await stopStudio(parsed.apiPort, true);
    if (stopCode !== 0) return stopCode;
  }

  // 1. If Mise Maker is already running, switch projects if needed and open the browser.
  const existingHealth = await fetchSidecarHealth(parsed.apiPort);
  if (existingHealth?.ok) {
    const runtime = readRuntimeState(parsed.apiPort);
    const activePid = existingHealth.runnerPid ?? runtime?.pid;
    const effectiveUiPort = runtime?.uiPort || existingHealth.uiPort || parsed.uiPort;
    const effectiveUiUrl = `http://127.0.0.1:${effectiveUiPort}`;
    let projectLabel = 'Active Project';
    if (targetGameDir) {
      const current = await getActiveGameDir(parsed.apiPort);
      if (current && samePath(current.gameDir, targetGameDir)) {
        projectLabel = current.title
          ? `${current.title} (${targetGameDir})`
          : targetGameDir;
        console.log(`[mise-maker] Already running on ${projectLabel}.`);
      } else {
        try {
          const switched = await switchRunningProject(parsed.apiPort, targetGameDir);
          projectLabel = switched.title
            ? `${switched.title} (${switched.gameDir})`
            : switched.gameDir;
          console.log(`[mise-maker] Switched running Studio to ${projectLabel}.`);
        } catch (err) {
          console.error(
            `[mise-maker] Failed to switch running Studio to ${targetGameDir}: ${err instanceof Error ? err.message : String(err)}`
          );
          return 1;
        }
      }
    } else if (parsed.launcher) {
      console.log(`[mise-maker] Already running.`);
    }

    const portFlag = parsed.apiPort !== 4174 ? ` --api-port ${parsed.apiPort}` : '';
    printReadyBanner({
      uiUrl: effectiveUiUrl,
      apiPort: parsed.apiPort,
      pid: activePid,
      projectLabel: targetGameDir ? projectLabel : 'Running Studio',
      logPath: runtime?.logPath,
      hint: `Already running — use 'mise-maker stop${portFlag}' or 'mise-maker restart${portFlag}'`,
    });

    if (!parsed.noOpen) {
      openUrlInBrowser(effectiveUiUrl);
    }
    return 0;
  }

  // 2. Not running yet — choose static production UI serving when studio/dist is built & fresh
  // (unless --dev or an explicit separate --ui-port was requested), otherwise spawn Vite dev server.
  const distCheck = isStudioDistFresh(STUDIO_ROOT);
  const useStaticProd =
    !parsed.dev &&
    distCheck.fresh &&
    (!parsed.uiPortExplicit || parsed.uiPort === parsed.apiPort);
  const launchUiPort = useStaticProd ? parsed.apiPort : parsed.uiPort;
  const uiUrl = `http://127.0.0.1:${launchUiPort}`;

  if (!useStaticProd) {
    const viteJs = path.join(STUDIO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    if (!fs.existsSync(viteJs)) {
      console.error('[mise-maker] Studio dependencies are not installed yet.');
      console.error(`Run this first:\n\n  npm --prefix "${TOOL_ROOT}" run setup\n`);
      return 1;
    }
  }

  const [apiFree, uiFree] = await Promise.all([
    isPortAvailable(parsed.apiPort),
    useStaticProd ? Promise.resolve(true) : isPortAvailable(launchUiPort),
  ]);
  if (!apiFree || !uiFree) {
    const busyPort = !apiFree ? parsed.apiPort : launchUiPort;
    console.error(
      `[mise-maker] Port ${busyPort} is already in use by another process. Free port ${busyPort} or pass --api-port / --ui-port.`
    );
    return 1;
  }

  const runnerArgs = ['--experimental-strip-types', 'server/dev-runner.ts'];
  if (useStaticProd) {
    runnerArgs.push('--prod');
  }
  if (parsed.launcher) {
    runnerArgs.push('--launcher');
  } else if (targetGameDir) {
    runnerArgs.push('--game-dir', targetGameDir);
  } else if (canonicalSafe(parsed.targetDir || cwd) !== canonicalSafe(TOOL_ROOT)) {
    runnerArgs.push('--launcher');
  }

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    STUDIO_API_PORT: String(parsed.apiPort),
    VITE_PORT: String(launchUiPort),
    STUDIO_UI_PORT: String(launchUiPort),
    ...(useStaticProd ? { MISE_MAKER_SERVE_STATIC: '1' } : {}),
  };

  if (!parsed.detach) {
    let exitCode: number | null = null;
    const child = spawn(process.execPath, runnerArgs, {
      cwd: STUDIO_ROOT,
      env: childEnv,
      stdio: 'inherit',
      windowsHide: true,
    });

    const forwardSignal = (sig: NodeJS.Signals) => {
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32' && child.pid) {
          void fetch(`http://127.0.0.1:${parsed.apiPort}/api/system/shutdown`, { method: 'POST' })
            .catch(() => {})
            .finally(() => {
              if (child.exitCode === null && child.pid) {
                killProcessTreeSync(child.pid, sig);
              }
            });
          return;
        }
        try {
          child.kill(sig);
        } catch {
          // ignore
        }
      }
    };
    const onSigint = () => forwardSignal('SIGINT');
    const onSigterm = () => forwardSignal('SIGTERM');
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);

    child.on('exit', (code) => {
      exitCode = code ?? 0;
    });

    if (!parsed.noOpen) {
      void waitForStudioReady(parsed.apiPort, launchUiPort, () => exitCode).then((ready) => {
        if (ready) openUrlInBrowser(uiUrl);
      });
    }

    return await new Promise<number>((resolve) => {
      const cleanupListeners = () => {
        process.off('SIGINT', onSigint);
        process.off('SIGTERM', onSigterm);
      };
      child.on('exit', (code, signal) => {
        cleanupListeners();
        if (signal === 'SIGINT' || signal === 'SIGTERM') {
          resolve(0);
          return;
        }
        resolve(code ?? 0);
      });
      child.on('error', (err) => {
        exitCode = 1;
        cleanupListeners();
        console.error(`[mise-maker] Failed to launch Studio: ${err.message}`);
        resolve(1);
      });
    });
  }

  // Detached background launch (-d / --detach, ideal for coding agents).
  ensureAssetCacheRoot();
  const logPath = getStudioLogPath(parsed.apiPort);
  const logFd = fs.openSync(logPath, 'w');

  let earlyExitCode: number | null = null;
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(process.execPath, runnerArgs, {
      cwd: STUDIO_ROOT,
      env: {
        ...childEnv,
        MISE_MAKER_DETACHED: '1',
        MISE_MAKER_LOG_PATH: logPath,
      },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
  } finally {
    try {
      fs.closeSync(logFd);
    } catch {
      // ignore
    }
  }
  child.on('error', () => {
    earlyExitCode = 1;
  });
  child.on('exit', (code) => {
    earlyExitCode = code ?? 1;
  });
  child.unref();

  const ready = await waitForStudioReady(
    parsed.apiPort,
    launchUiPort,
    () => earlyExitCode,
    15000
  );
  if (!ready) {
    if (child.pid && earlyExitCode === null) {
      killProcessTreeSync(child.pid, 'SIGTERM');
    }
    console.error('[mise-maker] Timed out or exited before Studio became ready.');
    try {
      const tail = fs.readFileSync(logPath, 'utf-8').trim().split('\n').slice(-20).join('\n');
      if (tail) console.error(`\n--- ${logPath} ---\n${tail}\n`);
    } catch {
      // ignore missing log
    }
    return 1;
  }

  const portFlag = parsed.apiPort !== 4174 ? ` --api-port ${parsed.apiPort}` : '';
  printReadyBanner({
    uiUrl,
    apiPort: parsed.apiPort,
    pid: child.pid,
    projectLabel: targetGameDir || 'Welcome Launcher',
    logPath,
    hint: `Stop with 'mise-maker stop${portFlag}' · Tail logs with 'mise-maker logs -f${portFlag}'`,
  });

  if (!parsed.noOpen) {
    openUrlInBrowser(uiUrl);
  }
  return 0;
}

const thisFile = canonicalSafe(fileURLToPath(import.meta.url));
const invokedFile = process.argv[1] ? canonicalSafe(process.argv[1]) : '';
if (invokedFile && samePath(thisFile, invokedFile)) {
  void runCli()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`[mise-maker] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
