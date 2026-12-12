import { type ChildProcess, spawn } from 'node:child_process';
import type { GameLogLine, GameProcessStatus } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';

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

export class GameProcessManager {
  private ctx: ResolvedStudioContext;
  private child: ChildProcess | null = null;
  private state: GameProcessStatus['state'] = 'stopped';
  private url: string | null = null;
  private startedAt: string | null = null;
  private exitCode: number | null = null;
  private nextLogId = 1;
  private logs: GameLogLine[] = [];
  private readyWaiters: Array<() => void> = [];

  constructor(ctx: ResolvedStudioContext) {
    this.ctx = ctx;
  }

  private getPlayCommand(): [string, string[]] {
    const cmdArr = this.ctx.config.commands?.play || ['cargo', 'run', '-p', 'game_app'];
    return [cmdArr[0], cmdArr.slice(1)];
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
    for (const line of lines) {
      if (!line.trim()) continue;
      const level = stream === 'system' ? 'info' : classifyLevel(line, stream);
      this.logs.push({
        id: this.nextLogId++,
        ts: new Date().toISOString().slice(11, 19),
        stream,
        level,
        text: line,
      });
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
  }

  public getStatus(sinceId = 0): GameProcessStatus {
    const [cmd, args] = this.getPlayCommand();
    const filtered = sinceId > 0 ? this.logs.filter((l) => l.id > sinceId) : this.logs;
    const errorCount = this.logs.filter((l) => l.level === 'error').length;
    return {
      state: this.state,
      pid: this.child?.pid ?? null,
      command: [cmd, ...args].join(' '),
      url: this.url,
      startedAt: this.startedAt,
      exitCode: this.exitCode,
      errorCount,
      logs: filtered,
    };
  }

  public clearLogs(): GameProcessStatus {
    this.logs = [];
    return this.getStatus();
  }

  public start(): GameProcessStatus {
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      return this.getStatus();
    }
    const [cmd, args] = this.getPlayCommand();
    this.exitCode = null;
    this.url = null;
    this.startedAt = new Date().toISOString();
    this.state = 'starting';
    this.pushLog('system', `Launching: ${cmd} ${args.join(' ')} (cwd: ${this.ctx.gameDir})`);

    const child = spawn(cmd, args, {
      cwd: this.ctx.gameDir,
      detached: true,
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

      try {
        if (pid) process.kill(-pid, 'SIGTERM');
        else child.kill('SIGTERM');
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }

      setTimeout(() => {
        if (!done) {
          try {
            if (pid) process.kill(-pid, 'SIGKILL');
            else child.kill('SIGKILL');
          } catch {
            // ignore
          }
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
}
