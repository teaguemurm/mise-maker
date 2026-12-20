import { type ChildProcess, type SpawnOptions, spawn, spawnSync } from 'node:child_process';

const WIN_CMD_SHIMS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun']);

/**
 * Parses and validates a TCP port number (1..65535). Returns `fallback` when empty/undefined,
 * or throws a clear error when explicitly set to an invalid value.
 */
export function parseValidPort(raw: unknown, fallback: number, label = 'port'): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid ${label}: "${String(raw)}" (expected integer 1..65535).`);
  }
  return n;
}

/**
 * Quote a single argument for `cmd.exe /d /s /c` on Windows without allowing
 * metacharacter injection (`&`, `|`, `>`, `<`, `^`, `%`, `!`, `;`).
 */
function quoteForWindowsCmd(arg: string): string {
  // Reject CR/LF/NUL which can terminate commands even inside double quotes in cmd.exe.
  if (/[\r\n\0]/.test(arg)) {
    throw new Error('Invalid control character in command argument');
  }
  // Escape trailing backslashes before quotes for MSVC CRT argv parsing and double embedded quotes.
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1""')
    .replace(/%/g, '%%');
  if (escaped === '' || /[\s&|<>^()!;,="]/.test(escaped)) {
    const withTrailing = escaped.replace(/(\\+)$/, '$1$1');
    return `"${withTrailing}"`;
  }
  return escaped;
}

/**
 * Cross-platform spawn that handles Windows `.cmd` package-manager shims
 * (`npm`, `npx`, `pnpm`, `yarn`, `bun`) without Node 22 DEP0190 warnings and
 * hides stray console windows on Windows.
 */
export function spawnCommand(
  cmd: string,
  args: string[],
  options: SpawnOptions = {}
): ChildProcess {
  if (/[\r\n\0]/.test(cmd) || args.some((a) => /[\r\n\0]/.test(a))) {
    throw new Error('Invalid control character in command or arguments');
  }
  const isWin = process.platform === 'win32';
  const baseLower = cmd.toLowerCase().replace(/\.(cmd|bat|exe)$/, '');
  const needsCmdShim = isWin && WIN_CMD_SHIMS.has(baseLower);

  if (needsCmdShim) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const cmdLine = [cmd, ...args].map(quoteForWindowsCmd).join(' ');
    // Wrap the whole command line in outer quotes so `cmd.exe /s /c` only strips the outer pair.
    return spawn(comspec, ['/d', '/s', '/c', `"${cmdLine}"`], {
      ...options,
      shell: false,
      windowsVerbatimArguments: true,
      windowsHide: options.windowsHide ?? true,
    });
  }

  return spawn(cmd, args, {
    ...options,
    windowsHide: options.windowsHide ?? true,
  });
}

/**
 * Terminates a process (and on Windows/POSIX process groups, its entire process tree).
 * Safe to call if the process has already exited.
 */
export function killProcessTree(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    const child = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {
      // fallback if taskkill is unavailable
      try {
        process.kill(pid);
      } catch {
        // already dead
      }
    });
    return;
  }

  // Try process-group kill first (works for detached children), then direct PID
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already dead
    }
  }
}

/**
 * Synchronous variant of `killProcessTree` for CLI shutdown escalation on Windows.
 */
export function killProcessTreeSync(pid: number, signal: NodeJS.Signals = 'SIGKILL'): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    if (res.error) {
      try {
        process.kill(pid);
      } catch {
        // already dead
      }
    }
    return;
  }

  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already dead
    }
  }
}
