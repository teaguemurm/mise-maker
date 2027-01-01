import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { GameLogLine, GameProcessStatus, ProjectPreflightResult } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { findInstalledGodotBinary } from './godotEditor.ts';
import { killProcessTree, spawnCommand } from './processUtils.ts';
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
  stream?: 'browser' | 'unity' | 'godot';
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
  private setupChild: ChildProcess | null = null;
  private setupInFlight: Promise<GameProcessStatus> | null = null;
  private explicitStop = false;
  private state: GameProcessStatus['state'] = 'stopped';
  private url: string | null = null;
  private startedAt: string | null = null;
  private exitCode: number | null = null;
  private needsInstall = false;
  private nextLogId = 1;
  private logs: GameLogLine[] = [];
  private lastIngestStream: 'browser' | 'unity' | 'godot' | null = null;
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
    const binName = path.basename(cmdArr[0]).toLowerCase().replace(/\.(cmd|exe|bat)$/i, '');
    if (binName === 'godot' || binName === 'godot4') {
      const discovered = findInstalledGodotBinary();
      if (discovered) {
        return [discovered.binaryPath, cmdArr.slice(1)];
      }
    }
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
    const uiPort = Number(process.env.VITE_PORT || process.env.STUDIO_UI_PORT || 5173);
    const ignoredPorts = new Set<number>([this.ctx.apiPort || 4174, Number.isFinite(uiPort) ? uiPort : 5173]);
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
            line.includes('Godot Engine v') ||
            /\b(Local:|Playable at|listening on)\b/i.test(line))
        ) {
          this.state = 'running';
          this.notifyReadyWaiters();
        }
      }
    }
    if (added > 0) this.emitLogsChanged();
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
      const lowerSource = rawSource.toLowerCase();
      const targetStream: 'browser' | 'unity' | 'godot' =
        raw.stream === 'unity' || lowerSource.startsWith('unity')
          ? 'unity'
          : raw.stream === 'godot' || lowerSource.startsWith('godot')
            ? 'godot'
            : 'browser';
      const source = rawSource || (targetStream === 'unity' ? 'unity' : targetStream === 'godot' ? 'godot' : 'error');
      const normalizedSubSource =
        targetStream === 'unity'
          ? source.replace(/^unity[-_:./]?/i, '')
          : targetStream === 'godot'
            ? source.replace(/^godot[-_:./]?/i, '')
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

  /**
   * Returns a compact tail of recent runtime logs for capture metadata enrichment.
   * Prioritizes recent error/warn lines so agents see issues immediately without bloating .meta.json.
   */
  public getRecentLogTail(
    limit = 12
  ): Array<{ ts?: string; level: 'error' | 'warn' | 'info'; stream?: string; text: string }> {
    const cap = Math.max(1, Math.min(30, Math.round(limit)));
    if (this.logs.length === 0) return [];
    const notable = this.logs.filter((l) => l.level === 'error' || l.level === 'warn');
    const chosen = notable.length > 0 ? notable.slice(-cap) : this.logs.slice(-Math.min(8, cap));
    return chosen.map((l) => ({
      ts: l.ts,
      level: l.level === 'error' || l.level === 'warn' ? l.level : 'info',
      stream: l.stream,
      text: l.text.length > 320 ? `${l.text.slice(0, 317)}...` : l.text,
    }));
  }

  public clearLogs(): GameProcessStatus {
    this.logs = [];
    this.lastIngestStream = null;
    this.lastIngestBaseText = null;
    this.lastIngestRepeatCount = 1;
    this.emitLogsChanged();
    return this.getStatus();
  }

  public start(opts?: { extraEnv?: Record<string, string> }): GameProcessStatus {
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
    this.explicitStop = false;

    const apiPort = this.ctx.apiPort || 4174;
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      MISE_MAKER_API_PORT: String(apiPort),
      MISE_MAKER_API_URL: `http://127.0.0.1:${apiPort}`,
    };
    const mainChildEnv: NodeJS.ProcessEnv = {
      ...childEnv,
      ...(opts?.extraEnv || {}),
    };

    // First-launch Godot asset import: fresh clones omit .godot/imported/
    const isGodotBin = binName === 'godot' || binName === 'godot4';
    const needsGodotImport =
      isGodotBin &&
      fs.existsSync(path.join(this.ctx.gameDir, 'project.godot')) &&
      !fs.existsSync(path.join(this.ctx.gameDir, '.godot', 'imported'));

    const spawnMainChild = () => {
      if (this.explicitStop) {
        this.state = 'stopped';
        return;
      }
      this.pushLog('system', `Launching: ${cmd} ${args.join(' ')} (cwd: ${this.ctx.gameDir})`);

      const isWin = process.platform === 'win32';
      const child = spawnCommand(cmd, args, {
        cwd: this.ctx.gameDir,
        detached: !isWin,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: mainChildEnv,
      });
      this.child = child;
      this.attachChildHandlers(child, cmd);
    };

    if (needsGodotImport) {
      this.pushLog('system', 'First launch: importing Godot assets (.godot/imported/)…');
      const importChild = spawnCommand(cmd, ['--headless', '--path', this.ctx.gameDir, '--import', '--quit'], {
        cwd: this.ctx.gameDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: childEnv,
      });
      this.child = importChild;
      const timer = setTimeout(() => {
        try {
          importChild.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 45_000);
      timer.unref?.();
      importChild.stderr?.on('data', (d) => this.pushLog('stderr', String(d)));
      importChild.on('error', (err) => {
        clearTimeout(timer);
        this.pushLog('stderr', `Godot asset import failed: ${err.message}`);
        this.child = null;
        spawnMainChild();
      });
      importChild.on('close', () => {
        clearTimeout(timer);
        this.child = null;
        this.pushLog('system', 'Godot asset import complete.');
        spawnMainChild();
      });
      return this.getStatus();
    }

    spawnMainChild();
    return this.getStatus();
  }

  private attachChildHandlers(child: ChildProcess, cmd: string): void {

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    let stdoutBuf = '';
    let stderrBuf = '';

    const handleStreamChunk = (stream: 'stdout' | 'stderr', chunk: Buffer | string) => {
      if (this.child !== child) return;
      const decoded =
        stream === 'stdout'
          ? stdoutDecoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          : stderrDecoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const combined = (stream === 'stdout' ? stdoutBuf : stderrBuf) + decoded;
      const lastNl = combined.lastIndexOf('\n');
      const MAX_LINE_BUF = 64 * 1024;
      if (lastNl >= 0) {
        const complete = combined.slice(0, lastNl + 1);
        let remainder = combined.slice(lastNl + 1);
        if (remainder.length > MAX_LINE_BUF) {
          this.pushLog(stream, remainder);
          remainder = '';
        }
        if (stream === 'stdout') stdoutBuf = remainder;
        else stderrBuf = remainder;
        this.pushLog(stream, complete);
      } else if (combined.length > MAX_LINE_BUF) {
        if (stream === 'stdout') stdoutBuf = '';
        else stderrBuf = '';
        this.pushLog(stream, combined);
      } else {
        if (stream === 'stdout') stdoutBuf = combined;
        else stderrBuf = combined;
      }
    };

    const flushBuffers = () => {
      const remOut = stdoutBuf + stdoutDecoder.end();
      const remErr = stderrBuf + stderrDecoder.end();
      stdoutBuf = '';
      stderrBuf = '';
      if (remOut.trim()) this.pushLog('stdout', remOut);
      if (remErr.trim()) this.pushLog('stderr', remErr);
    };

    child.stdout?.on('data', (chunk) => handleStreamChunk('stdout', chunk));
    child.stderr?.on('data', (chunk) => handleStreamChunk('stderr', chunk));
    child.on('error', (err) => {
      if (this.child !== child) return;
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
      this.child = null;
      this.notifyReadyWaiters();
    });
    child.on('close', (code, signal) => {
      if (this.child !== child) return;
      flushBuffers();
      this.pushLog('system', `Process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`);
      const wasExplicitStop = this.explicitStop;
      this.explicitStop = false;
      this.exitCode = code ?? (wasExplicitStop ? 0 : signal ? 1 : 0);
      this.url = null;
      this.state = wasExplicitStop ? 'stopped' : 'exited';
      this.child = null;
      this.notifyReadyWaiters();
    });
  }

  public async startAndWait(
    timeoutMs = 1500,
    opts?: { extraEnv?: Record<string, string> }
  ): Promise<GameProcessStatus> {
    this.start(opts);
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
      timer.unref();
      this.readyWaiters.push(done);
    });
    return this.getStatus();
  }

  public async stop(): Promise<GameProcessStatus> {
    if (this.setupChild && this.setupChild.exitCode === null && this.setupChild.pid) {
      killProcessTree(this.setupChild.pid, 'SIGTERM');
    }
    const child = this.child;
    if (!child || child.exitCode !== null) {
      this.child = null;
      this.state = 'stopped';
      return this.getStatus();
    }
    const pid = child.pid;
    this.explicitStop = true;
    this.pushLog('system', `Stopping game process group (pid=${pid})…`);

    await new Promise<void>((resolve) => {
      let done = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve();
      };
      child.once('close', finish);

      const killTree = (signal: 'SIGTERM' | 'SIGKILL') => {
        if (pid) {
          killProcessTree(pid, signal);
        } else {
          try {
            child.kill(signal);
          } catch {
            // ignore
          }
        }
      };

      killTree('SIGTERM');

      timer = setTimeout(() => {
        if (!done) {
          killTree('SIGKILL');
          finish();
        }
      }, 2000);
      timer.unref();
    });

    if (this.child === child) {
      this.child = null;
      this.url = null;
      this.state = 'stopped';
    }
    return this.getStatus();
  }

  public async restart(): Promise<GameProcessStatus> {
    await this.stop();
    return this.startAndWait();
  }

  public async runSetup(mode?: 'deps' | 'runtime-install' | 'custom-setup'): Promise<GameProcessStatus> {
    if (this.setupInFlight) return this.setupInFlight;
    const run = async (): Promise<GameProcessStatus> => {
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
      this.needsInstall = false;
      this.pushLog('system', `Running setup: ${setupCmd.join(' ')} (cwd: ${this.ctx.gameDir})`);

      await new Promise<void>((resolve) => {
        const child = spawnCommand(cmd, args, {
          cwd: this.ctx.gameDir,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env },
        });
        this.setupChild = child;
        child.stdout?.on('data', (chunk) => this.pushLog('stdout', String(chunk)));
        child.stderr?.on('data', (chunk) => this.pushLog('stderr', String(chunk)));
        child.on('error', (err) => {
          if (this.setupChild === child) this.setupChild = null;
          this.pushLog('stderr', `Failed to run "${setupCmd.join(' ')}": ${err.message}`);
          this.needsInstall = true;
          resolve();
        });
        child.on('close', (code) => {
          if (this.setupChild === child) this.setupChild = null;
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
    };
    this.setupInFlight = run().finally(() => {
      this.setupInFlight = null;
    });
    return this.setupInFlight;
  }

  public async installDependencies(): Promise<GameProcessStatus> {
    if (this.setupInFlight) return this.setupInFlight;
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

    const run = async (): Promise<GameProcessStatus> => {
      this.needsInstall = false;
      this.pushLog('system', `Running: ${pkgMgr} install (cwd: ${this.ctx.gameDir})`);

      await new Promise<void>((resolve) => {
        const child = spawnCommand(pkgMgr, ['install'], {
          cwd: this.ctx.gameDir,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env },
        });
        this.setupChild = child;
        child.stdout?.on('data', (chunk) => this.pushLog('stdout', String(chunk)));
        child.stderr?.on('data', (chunk) => this.pushLog('stderr', String(chunk)));
        child.on('error', (err) => {
          if (this.setupChild === child) this.setupChild = null;
          this.pushLog('stderr', `Failed to run ${pkgMgr} install: ${err.message}`);
          this.needsInstall = true;
          resolve();
        });
        child.on('close', (code) => {
          if (this.setupChild === child) this.setupChild = null;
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
    };
    this.setupInFlight = run().finally(() => {
      this.setupInFlight = null;
    });
    return this.setupInFlight;
  }
}
