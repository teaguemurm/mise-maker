import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { GameLogLine, GameProcessStatus, ProjectPreflightResult } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { checkProjectPreflight } from './toolchains.ts';

const MAX_LOG_LINES = 500;

function classifyLevel(line: string, stream: 'stdout' | 'stderr'): 'info' | 'warn' | 'error' {
  const upper = line.toUpperCase();
  if (
    upper.includes('ERROR') ||
    upper.includes('PANIC') ||
    upper.includes('FAILED') ||
    upper.includes('VALIDATION ERROR')
  ) {
    return 'error';
  }
  if (upper.includes('WARN')) return 'warn';
  if (stream === 'stderr' && /error\[E\d+\]/i.test(line)) return 'error';
  return 'info';
}

const LOCAL_URL_RE = /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(?:\/[^\s)\]"'<>]*)?/gi;

function extractGameUrl(line: string, ignoredPorts: Set<number>): string | null {
  LOCAL_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LOCAL_URL_RE.exec(line)) !== null) {
    const port = Number(match[1]);
    if (Number.isFinite(port) && !ignoredPorts.has(port)) {
      return match[0].replace(/[.,;!?]+$/, '');
    }
  }
  return null;
}

export interface BrowserLogIngestEntry {
  stream?: 'browser' | 'unity';
  level?: 'info' | 'warn' | 'error';
  source?: string;
  message?: string;
  stack?: string;
  url?: string;
  count?: number;
}

export interface GameProcessOptions {
  onLogsChanged?: (summary: { errorCount: number; warnCount: number; lastId: number }) => void;
}

export class GameProcessManager {
  private ctx: ResolvedStudioContext;
  private child: ChildProcess | null = null;
  private state: GameProcessStatus['state'] = 'stopped';
  private url: string | null = null;
  private startedAt: string | null = null;
  private exitCode: number | null = null;
  private needsInstall = false;
  private nextLogId = 1;
  private logs: GameLogLine[] = [];
  private lastIngestStream: 'browser' | 'unity' | null = null;
  private lastIngestBaseText: string | null = null;
  private lastIngestRepeatCount = 1;
  private readyWaiters: Array<() => void> = [];
  private onLogsChanged?: GameProcessOptions['onLogsChanged'];

  constructor(ctx: ResolvedStudioContext, opts?: GameProcessOptions) {
    this.ctx = ctx;
    this.onLogsChanged = opts?.onLogsChanged;
  }

  private emitLogsChanged(): void {
    if (!this.onLogsChanged) return;
    let errorCount = 0;
    let warnCount = 0;
    for (const l of this.logs) {
      if (l.level === 'error') errorCount++;
      else if (l.level === 'warn') warnCount++;
    }
    const lastId = this.logs.length > 0 ? this.logs[this.logs.length - 1].id : 0;
    this.onLogsChanged({ errorCount, warnCount, lastId });
  }

  private getPlayCommand(): [string, string[]] | null {
    const cmdArr = this.ctx.config.commands?.play;
    if (!cmdArr || cmdArr.length === 0) return null;
    return [cmdArr[0], cmdArr.slice(1)];
  }

  public getPreflight(forceRefresh = false): ProjectPreflightResult {
    return checkProjectPreflight(this.ctx, { forceRefresh });
  }

  private notifyReadyWaiters(): void {
    if (this.readyWaiters.length === 0) return;
    const list = this.readyWaiters.splice(0, this.readyWaiters.length);
    for (const fn of list) fn();
  }

  private pushLog(stream: GameLogLine['stream'], raw: string): void {
    const clean = raw.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/\r\n/g, '\n');
    const lines = clean.split('\n');
    const ignoredPorts = new Set<number>([this.ctx.apiPort || 4174, 5173]);
    let added = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      const level = stream === 'system' ? 'info' : classifyLevel(line, stream === 'stderr' ? 'stderr' : 'stdout');
      this.lastIngestStream = null;
      this.lastIngestBaseText = null;
      this.lastIngestRepeatCount = 1;
      this.logs.push({
        id: this.nextLogId++,
        ts: new Date().toISOString().slice(11, 19),
        stream,
        level,
        text: line,
      });
      added++;
      if (this.logs.length > MAX_LOG_LINES) {
        this.logs.shift();
      }
      if (stream !== 'system') {
        const foundUrl = extractGameUrl(line, ignoredPorts);
        if (foundUrl && !this.url) {
          this.url = foundUrl;
          if (this.state === 'starting') this.state = 'running';
          this.notifyReadyWaiters();
        } else if (
          this.state === 'starting' &&
          (line.includes('Creating new window') ||
            line.includes('AdapterInfo') ||
            line.includes('Window ready') ||
            /\b(Local:|Playable at|listening on)\b/i.test(line))
        ) {
          this.state = 'running';
          this.notifyReadyWaiters();
        }
      }
    }
    if (added > 0) this.emitLogsChanged();
  }

  public pushBrowserLogs(rawEntries: BrowserLogIngestEntry[]): { accepted: number; errorCount: number; warnCount: number } {
    return this.pushIngestedLogs(rawEntries);
  }

  public pushIngestedLogs(rawEntries: BrowserLogIngestEntry[]): { accepted: number; errorCount: number; warnCount: number } {
    let accepted = 0;
    for (const raw of rawEntries.slice(0, 100)) {
      const msg = typeof raw?.message === 'string' ? raw.message.trim().slice(0, 1000) : '';
      if (!msg) continue;
      const level: GameLogLine['level'] =
        raw.level === 'warn' || raw.level === 'info' || raw.level === 'error' ? raw.level : 'error';
      const rawSource =
        typeof raw.source === 'string' && raw.source.trim()
          ? raw.source.trim().replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 32)
          : '';
      const targetStream: 'browser' | 'unity' =
        raw.stream === 'unity' || rawSource.toLowerCase().startsWith('unity') ? 'unity' : 'browser';
      const source = rawSource || (targetStream === 'unity' ? 'unity' : 'error');
      const normalizedSubSource =
        targetStream === 'unity'
          ? source.replace(/^unity[-_:./]?/i, '')
          : source;
      const prefix = normalizedSubSource ? `[${targetStream}:${normalizedSubSource}]` : `[${targetStream}]`;
      const urlSuffix =
        typeof raw.url === 'string' && raw.url.trim() ? ` (${raw.url.trim().slice(0, 240)})` : '';
      const stackFirstLines =
        typeof raw.stack === 'string' && raw.stack.trim()
          ? '\n' +
            raw.stack
              .trim()
              .split('\n')
              .slice(0, 5)
              .map((l) => `  ${l.trim().slice(0, 240)}`)
              .join('\n')
          : '';
      const baseText = `${prefix} ${msg}${urlSuffix}${stackFirstLines}`;
      const repeatInc =
        typeof raw.count === 'number' && Number.isFinite(raw.count) && raw.count > 1
          ? Math.min(1000, Math.round(raw.count))
          : 1;

      const last = this.logs[this.logs.length - 1];
      if (
        last &&
        last.stream === targetStream &&
        last.level === level &&
        this.lastIngestStream === targetStream &&
        this.lastIngestBaseText === baseText
      ) {
        this.lastIngestRepeatCount += repeatInc;
        last.ts = new Date().toISOString().slice(11, 19);
        last.text = `${baseText} (×${this.lastIngestRepeatCount})`;
      } else {
        this.lastIngestStream = targetStream;
        this.lastIngestBaseText = baseText;
        this.lastIngestRepeatCount = repeatInc;
        this.logs.push({
          id: this.nextLogId++,
          ts: new Date().toISOString().slice(11, 19),
          stream: targetStream,
          level,
          text: repeatInc > 1 ? `${baseText} (×${repeatInc})` : baseText,
        });
        if (this.logs.length > MAX_LOG_LINES) {
          this.logs.shift();
        }
      }
      accepted++;
    }
    const errorCount = this.logs.filter((l) => l.level === 'error').length;
    const warnCount = this.logs.filter((l) => l.level === 'warn').length;
    if (accepted > 0) this.emitLogsChanged();
    return { accepted, errorCount, warnCount };
  }

  public getStatus(
    sinceId = 0,
    filters?: { level?: GameLogLine['level']; stream?: GameLogLine['stream'] }
  ): GameProcessStatus {
    const play = this.getPlayCommand();
    const preflight = this.getPreflight(false);
    let filtered = sinceId > 0 ? this.logs.filter((l) => l.id > sinceId) : this.logs;
    if (filters?.level) {
      filtered = filtered.filter((l) => l.level === filters.level);
    }
    if (filters?.stream) {
      filtered = filtered.filter((l) => l.stream === filters.stream);
    }
    const errorCount = this.logs.filter((l) => l.level === 'error').length;
    const warnCount = this.logs.filter((l) => l.level === 'warn').length;
    return {
      state: this.state,
      pid: this.child?.pid ?? null,
      command: play ? [play[0], ...play[1]].join(' ') : '',
      url: this.url,
      startedAt: this.startedAt,
      exitCode: this.exitCode,
      errorCount,
      warnCount,
      needsInstall:
        this.needsInstall || (preflight.status === 'missing-deps' && Boolean(preflight.setupCmd?.length)),
      preflight,
      logs: filtered,
    };
  }

  public clearLogs(): GameProcessStatus {
    this.logs = [];
    this.lastIngestStream = null;
    this.lastIngestBaseText = null;
    this.lastIngestRepeatCount = 1;
    this.emitLogsChanged();
    return this.getStatus();
  }

  public start(): GameProcessStatus {
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      return this.getStatus();
    }
    const play = this.getPlayCommand();
    // Reset stale logs & error badges from prior runs on a fresh launch
    this.logs = [];
    this.lastIngestStream = null;
    this.lastIngestBaseText = null;
    this.lastIngestRepeatCount = 1;
    this.exitCode = null;
    this.url = null;
    this.needsInstall = false;

    const preflight = this.getPreflight(false);
    if (!play || preflight.status === 'editor-managed') {
      this.state = 'stopped';
      this.exitCode = null;
      this.startedAt = null;
      this.pushLog('system', `${preflight.title}. ${preflight.detail}`);
      return this.getStatus();
    }

    if (preflight.status === 'missing-runtime') {
      this.state = 'exited';
      this.exitCode = 1;
      this.startedAt = null;
      this.pushLog(
        'stderr',
        `${preflight.title}. ${preflight.detail}${preflight.installHintCmd ? ` Suggested install: ${preflight.installHintCmd}` : ''}`
      );
      return this.getStatus();
    }

    const [cmd, args] = play;

    // Friendly pre-flight guard for web projects before package.json or node_modules is ready
    const binName = path.basename(cmd).toLowerCase().replace(/\.(cmd|exe|bat)$/i, '');
    const isJsPkgManager = binName === 'npm' || binName === 'pnpm' || binName === 'yarn' || binName === 'bun';
    const pkgJsonPath = path.join(this.ctx.gameDir, 'package.json');
    if (isJsPkgManager && !fs.existsSync(pkgJsonPath)) {
      this.state = 'exited';
      this.exitCode = 1;
      this.startedAt = null;
      this.pushLog(
        'system',
        `Cannot launch "${[cmd, ...args].join(' ')}" yet — no package.json found in ${this.ctx.gameDir}. Paste the Kickoff Prompt into your coding agent to scaffold the game first (or re-create with "Scaffold minimal runnable starter" enabled).`
      );
      return this.getStatus();
    }
    if (isJsPkgManager && fs.existsSync(pkgJsonPath) && !fs.existsSync(path.join(this.ctx.gameDir, 'node_modules'))) {
      let hasDeps = false;
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8')) as {
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
        };
        hasDeps =
          Object.keys(pkg.dependencies || {}).length > 0 || Object.keys(pkg.devDependencies || {}).length > 0;
      } catch {
        hasDeps = false;
      }
      if (hasDeps) {
        this.state = 'exited';
        this.exitCode = 1;
        this.startedAt = null;
        this.needsInstall = true;
        this.pushLog(
          'system',
          `Dependencies are not installed yet (node_modules/ missing in ${this.ctx.gameDir}). Click "Run ${binName} install" above or run "${binName} install" in your game folder, then press Play again.`
        );
        return this.getStatus();
      }
    }
    this.url = null;
    this.startedAt = new Date().toISOString();
    this.state = 'starting';
    this.pushLog('system', `Launching: ${cmd} ${args.join(' ')} (cwd: ${this.ctx.gameDir})`);

    const isWin = process.platform === 'win32';
    const child = spawn(cmd, args, {
      cwd: this.ctx.gameDir,
      detached: !isWin,
      shell: isWin && (isJsPkgManager || binName === 'npx'),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    this.child = child;

    child.stdout?.on('data', (chunk) => this.pushLog('stdout', String(chunk)));
    child.stderr?.on('data', (chunk) => this.pushLog('stderr', String(chunk)));
    child.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        const hint =
          cmd === 'dotnet'
            ? 'Install the .NET SDK (https://dot.net) to launch C# + MonoGame projects. All Mise Maker tabs still work without it.'
            : cmd === 'cargo'
              ? 'Install Rust / Cargo (https://rustup.rs) to launch Rust + Bevy projects. All Mise Maker tabs still work without it.'
              : cmd === 'godot'
                ? 'Install Godot 4 and ensure `godot` is in PATH to launch Godot projects.'
                : `Ensure \`${cmd}\` is installed and available in PATH.`;
        this.pushLog('stderr', `Toolchain '${cmd}' not found in PATH. ${hint}`);
      } else {
        this.pushLog('stderr', `Failed to launch process: ${err.message}`);
      }
      this.state = 'exited';
      this.exitCode = 1;
      if (this.child === child) this.child = null;
      this.notifyReadyWaiters();
    });
    child.on('close', (code, signal) => {
      this.pushLog('system', `Process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`);
      this.exitCode = code ?? 0;
      this.url = null;
      this.state = signal ? 'stopped' : 'exited';
      if (this.child === child) this.child = null;
      this.notifyReadyWaiters();
    });

    return this.getStatus();
  }

  public async startAndWait(timeoutMs = 1500): Promise<GameProcessStatus> {
    this.start();
    if (this.url || this.state === 'running' || this.state === 'exited' || this.state === 'stopped') {
      return this.getStatus();
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.readyWaiters.push(done);
    });
    return this.getStatus();
  }

  public async stop(): Promise<GameProcessStatus> {
    const child = this.child;
    if (!child || child.exitCode !== null) {
      this.child = null;
      this.state = 'stopped';
      return this.getStatus();
    }
    const pid = child.pid;
    this.pushLog('system', `Stopping game process group (pid=${pid})…`);

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once('close', finish);

      const killTree = (signal: 'SIGTERM' | 'SIGKILL') => {
        if (process.platform === 'win32' && pid) {
          spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' });
          return;
        }
        try {
          if (pid) process.kill(-pid, signal);
          else child.kill(signal);
        } catch {
          try {
            child.kill(signal);
          } catch {
            // ignore
          }
        }
      };

      killTree('SIGTERM');

      setTimeout(() => {
        if (!done) {
          killTree('SIGKILL');
          finish();
        }
      }, 2000);
    });

    this.child = null;
    this.url = null;
    this.state = 'stopped';
    return this.getStatus();
  }

  public async restart(): Promise<GameProcessStatus> {
    await this.stop();
    return this.startAndWait();
  }

  public async runSetup(mode?: 'deps' | 'runtime-install' | 'custom-setup'): Promise<GameProcessStatus> {
    const preflight = this.getPreflight(true);
    const setupCmd =
      mode === 'custom-setup' && this.ctx.config.commands?.setup?.length
        ? this.ctx.config.commands.setup
        : preflight.setupCmd;

    if (!setupCmd || setupCmd.length === 0) {
      this.pushLog(
        'stderr',
        preflight.installHintCmd
          ? `Automatic setup is unavailable on this platform. Run in your terminal: ${preflight.installHintCmd}`
          : 'No setup command is configured or needed for this project.'
      );
      return this.getStatus();
    }

    const [cmd, ...args] = setupCmd;
    const binName = path.basename(cmd).toLowerCase().replace(/\.(cmd|exe|bat)$/i, '');
    const isJsPkg = binName === 'npm' || binName === 'pnpm' || binName === 'yarn' || binName === 'bun';
    this.needsInstall = false;
    this.pushLog('system', `Running setup: ${setupCmd.join(' ')} (cwd: ${this.ctx.gameDir})`);
    const isWin = process.platform === 'win32';

    await new Promise<void>((resolve) => {
      const child = spawn(cmd, args, {
        cwd: this.ctx.gameDir,
        shell: isWin && isJsPkg,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      });
      child.stdout?.on('data', (chunk) => this.pushLog('stdout', String(chunk)));
      child.stderr?.on('data', (chunk) => this.pushLog('stderr', String(chunk)));
      child.on('error', (err) => {
        this.pushLog('stderr', `Failed to run "${setupCmd.join(' ')}": ${err.message}`);
        this.needsInstall = true;
        resolve();
      });
      child.on('close', (code) => {
        if (code === 0) {
          this.needsInstall = false;
          this.pushLog('system', `Setup completed cleanly (${setupCmd.join(' ')}). Click Play to launch.`);
        } else {
          this.needsInstall = true;
          this.pushLog('stderr', `Setup command exited with code ${code ?? 'unknown'}.`);
        }
        resolve();
      });
    });

    this.getPreflight(true);
    return this.getStatus();
  }

  public async installDependencies(): Promise<GameProcessStatus> {
    const preflight = this.getPreflight(true);
    if (preflight.setupCmd && preflight.setupCmd.length > 0 && preflight.setupMode !== 'runtime-install') {
      return this.runSetup(preflight.setupMode);
    }
    const pkgJsonPath = path.join(this.ctx.gameDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
      this.pushLog('stderr', `Cannot install dependencies — no package.json found in ${this.ctx.gameDir}.`);
      return this.getStatus();
    }
    const play = this.getPlayCommand();
    const binName = play ? path.basename(play[0]).toLowerCase().replace(/\.(cmd|exe|bat)$/i, '') : 'npm';
    const pkgMgr =
      binName === 'pnpm' || binName === 'yarn' || binName === 'bun' ? binName : 'npm';

    this.needsInstall = false;
    this.pushLog('system', `Running: ${pkgMgr} install (cwd: ${this.ctx.gameDir})`);
    const isWin = process.platform === 'win32';

    await new Promise<void>((resolve) => {
      const child = spawn(pkgMgr, ['install'], {
        cwd: this.ctx.gameDir,
        shell: isWin,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      });
      child.stdout?.on('data', (chunk) => this.pushLog('stdout', String(chunk)));
      child.stderr?.on('data', (chunk) => this.pushLog('stderr', String(chunk)));
      child.on('error', (err) => {
        this.pushLog('stderr', `Failed to run ${pkgMgr} install: ${err.message}`);
        this.needsInstall = true;
        resolve();
      });
      child.on('close', (code) => {
        if (code === 0) {
          this.needsInstall = false;
          this.pushLog('system', `Dependencies installed cleanly (${pkgMgr} install). Click Play to launch.`);
        } else {
          this.needsInstall = true;
          this.pushLog('stderr', `${pkgMgr} install exited with code ${code ?? 'unknown'}.`);
        }
        resolve();
      });
    });

    this.getPreflight(true);
    return this.getStatus();
  }
}
