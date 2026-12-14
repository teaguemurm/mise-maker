import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getAssetCacheRoot,
  STUDIO_ROOT,
  TOOL_ROOT,
  writeInstallPointer,
} from './config.ts';

export interface ParsedCliArgs {
  command: 'open' | 'help' | 'version';
  targetDir?: string;
  explicitGameDir?: string;
  noOpen: boolean;
  foreground: boolean;
  launcher: boolean;
  apiPort: number;
  uiPort: number;
  error?: string;
}

function resolveUserPath(raw: string): string {
  const expanded = raw.trim().replace(/^~(?=\/|$)/, os.homedir());
  return path.resolve(expanded);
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
  let command: ParsedCliArgs['command'] = 'open';
  let noOpen = false;
  let foreground = false;
  let launcher = false;
  let explicitGameDir: string | undefined;
  let positionalDir: string | undefined;
  let apiPort = Number(env.STUDIO_API_PORT || 4174);
  let uiPort = Number(env.VITE_PORT || 5173);
  let sawSubcommand = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h' || arg === 'help') {
      command = 'help';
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
    if (arg === '--foreground' || arg === '--fg') {
      foreground = true;
      continue;
    }
    if (arg === '--launcher') {
      launcher = true;
      continue;
    }
    if (arg === '--game-dir' && argv[i + 1]) {
      explicitGameDir = resolveUserPath(argv[++i]);
      continue;
    }
    if (arg.startsWith('--game-dir=')) {
      explicitGameDir = resolveUserPath(arg.slice('--game-dir='.length));
      continue;
    }
    if (arg === '--api-port' && argv[i + 1]) {
      apiPort = Number(argv[++i]);
      continue;
    }
    if (arg.startsWith('--api-port=')) {
      apiPort = Number(arg.slice('--api-port='.length));
      continue;
    }
    if (arg === '--ui-port' && argv[i + 1]) {
      uiPort = Number(argv[++i]);
      continue;
    }
    if (arg.startsWith('--ui-port=')) {
      uiPort = Number(arg.slice('--ui-port='.length));
      continue;
    }
    if (arg === '--') {
      continue;
    }
    if (arg.startsWith('-')) {
      return {
        command: 'open',
        noOpen,
        foreground,
        launcher,
        apiPort,
        uiPort,
        error: `Unknown option: ${arg}`,
      };
    }
    if (!sawSubcommand && arg === 'open') {
      sawSubcommand = true;
      command = 'open';
      continue;
    }
    if (!positionalDir) {
      positionalDir = resolveUserPath(arg);
      sawSubcommand = true;
      continue;
    }
    return {
      command: 'open',
      noOpen,
      foreground,
      launcher,
      apiPort,
      uiPort,
      error: `Unexpected argument: ${arg}`,
    };
  }

  if (!Number.isInteger(apiPort) || apiPort <= 0 || apiPort > 65535) {
    return {
      command: 'open',
      noOpen,
      foreground,
      launcher,
      apiPort: 4174,
      uiPort,
      error: `Invalid API port: ${apiPort}`,
    };
  }
  if (!Number.isInteger(uiPort) || uiPort <= 0 || uiPort > 65535) {
    return {
      command: 'open',
      noOpen,
      foreground,
      launcher,
      apiPort,
      uiPort: 5173,
      error: `Invalid UI port: ${uiPort}`,
    };
  }

  return {
    command,
    ...(positionalDir ? { targetDir: positionalDir } : {}),
    ...(explicitGameDir ? { explicitGameDir } : {}),
    noOpen,
    foreground,
    launcher,
    apiPort,
    uiPort,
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

async function isSidecarHealthy(apiPort: number): Promise<boolean> {
  try {
    const resp = await fetch(`http://127.0.0.1:${apiPort}/api/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!resp.ok) return false;
    const json = (await resp.json()) as { ok?: boolean };
    return Boolean(json.ok);
  } catch {
    return false;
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
  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
      return;
    }
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return;
    }
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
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

Starts Mise Maker Studio (or switches the already-running Studio) to the game
at [dir] (defaults to the current directory) and opens it in your browser.

Options:
  --game-dir <path>   Explicit game directory containing studio.config.json
  --launcher          Open the Welcome Launcher instead of a specific game
  --no-open           Start/switch Mise Maker without opening a browser tab
  --foreground, --fg  Run Mise Maker attached to this terminal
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
  logPath?: string;
}): void {
  console.log('');
  console.log('  Mise Maker Studio');
  console.log(`  ├─ Studio UI  : ${opts.uiUrl}`);
  console.log(`  ├─ Sidecar API: http://127.0.0.1:${opts.apiPort}`);
  console.log(`  ├─ Local MCP  : http://127.0.0.1:${opts.apiPort}/mcp`);
  console.log(`  ├─ Project    : ${opts.projectLabel}`);
  if (opts.logPath) {
    console.log(`  └─ Logs       : ${opts.logPath}`);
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

  const cwd = process.cwd();
  const uiUrl = `http://127.0.0.1:${parsed.uiPort}`;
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

  // 1. If Mise Maker is already running, switch projects if needed and open the browser.
  if (await isSidecarHealthy(parsed.apiPort)) {
    let projectLabel = 'Active Project';
    if (targetGameDir) {
      const current = await getActiveGameDir(parsed.apiPort);
      if (current && current.gameDir === targetGameDir) {
        projectLabel = current.title
          ? `${current.title} (${targetGameDir})`
          : targetGameDir;
        console.log(`[mise-maker] Already running on ${projectLabel}.`);
      } else {
        const switched = await switchRunningProject(parsed.apiPort, targetGameDir);
        projectLabel = switched.title
          ? `${switched.title} (${switched.gameDir})`
          : switched.gameDir;
        console.log(`[mise-maker] Switched running Studio to ${projectLabel}.`);
      }
    } else if (parsed.launcher) {
      console.log(`[mise-maker] Already running.`);
    }

    printReadyBanner({
      uiUrl,
      apiPort: parsed.apiPort,
      projectLabel: targetGameDir ? projectLabel : 'Running Studio',
    });

    if (!parsed.noOpen) {
      openUrlInBrowser(uiUrl);
    }
    return 0;
  }

  // 2. Not running yet — verify studio dependencies & port availability before launching.
  const viteJs = path.join(STUDIO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteJs)) {
    console.error('[mise-maker] Studio dependencies are not installed yet.');
    console.error(`Run this first:\n\n  npm --prefix "${TOOL_ROOT}" run setup\n`);
    return 1;
  }

  const [apiFree, uiFree] = await Promise.all([
    isPortAvailable(parsed.apiPort),
    isPortAvailable(parsed.uiPort),
  ]);
  if (!apiFree || !uiFree) {
    const busyPort = !apiFree ? parsed.apiPort : parsed.uiPort;
    console.error(
      `[mise-maker] Port ${busyPort} is already in use by another process. Free port ${busyPort} or pass --api-port / --ui-port.`
    );
    return 1;
  }

  const runnerArgs = ['--experimental-strip-types', 'server/dev-runner.ts'];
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
    VITE_PORT: String(parsed.uiPort),
  };

  if (parsed.foreground) {
    let exitCode: number | null = null;
    const child = spawn(process.execPath, runnerArgs, {
      cwd: STUDIO_ROOT,
      env: childEnv,
      stdio: 'inherit',
    });
    child.on('exit', (code) => {
      exitCode = code ?? 0;
    });

    if (!parsed.noOpen) {
      void waitForStudioReady(parsed.apiPort, parsed.uiPort, () => exitCode).then((ready) => {
        if (ready) openUrlInBrowser(uiUrl);
      });
    }

    return await new Promise<number>((resolve) => {
      child.on('exit', (code) => resolve(code ?? 0));
      child.on('error', () => resolve(1));
    });
  }

  // Detached background launch (ideal for game-repo terminals & coding agents).
  const cacheRoot = getAssetCacheRoot();
  fs.mkdirSync(cacheRoot, { recursive: true });
  const logPath = path.join(cacheRoot, 'studio.log');
  const logFd = fs.openSync(logPath, 'w');

  let earlyExitCode: number | null = null;
  const child = spawn(process.execPath, runnerArgs, {
    cwd: STUDIO_ROOT,
    env: childEnv,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.on('exit', (code) => {
    earlyExitCode = code ?? 1;
  });
  child.unref();
  try {
    fs.closeSync(logFd);
  } catch {
    // ignore
  }

  const ready = await waitForStudioReady(
    parsed.apiPort,
    parsed.uiPort,
    () => earlyExitCode,
    15000
  );
  if (!ready) {
    console.error('[mise-maker] Timed out or exited before Studio became ready.');
    try {
      const tail = fs.readFileSync(logPath, 'utf-8').trim().split('\n').slice(-20).join('\n');
      if (tail) console.error(`\n--- ${logPath} ---\n${tail}\n`);
    } catch {
      // ignore missing log
    }
    return 1;
  }

  printReadyBanner({
    uiUrl,
    apiPort: parsed.apiPort,
    projectLabel: targetGameDir || 'Welcome Launcher',
    logPath,
  });

  if (!parsed.noOpen) {
    openUrlInBrowser(uiUrl);
  }
  return 0;
}

const thisFile = canonicalSafe(fileURLToPath(import.meta.url));
const invokedFile = process.argv[1] ? canonicalSafe(process.argv[1]) : '';
if (thisFile === invokedFile) {
  void runCli().then((code) => process.exit(code));
}
