import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Expands a leading `~`, `~/`, or `~\` to the user's home directory across POSIX and Windows.
 */
export function expandTilde(raw: string): string {
  return raw.replace(/^~(?=[/\\]|$)/, os.homedir());
}

/**
 * Resolves `p` via `fs.realpathSync` when possible, falling back to `path.resolve`.
 */
export function canonicalPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Compares two filesystem paths canonically (case-insensitive on Windows).
 */
export function pathsEqual(a: string, b: string): boolean {
  const ca = canonicalPath(a);
  const cb = canonicalPath(b);
  return process.platform === 'win32' ? ca.toLowerCase() === cb.toLowerCase() : ca === cb;
}

/**
 * Creates a directory with owner-only `0o700` permissions on POSIX (no-op mode on Windows)
 * and tightens existing directory permissions to `0o700` when permitted.
 */
export function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // Non-fatal on exotic filesystems or when directory is owned by another user
    }
  }
}

export interface WriteAtomicOptions {
  /** Optional POSIX file mode (e.g. `0o600`) applied to the temp file before atomic rename. */
  mode?: number;
  /** Optional POSIX directory mode (e.g. `0o700`) applied when creating/tightening the parent dir. */
  dirMode?: number;
}

/**
 * Atomically writes text or binary content using a PID+random temp file in the same
 * directory, cleaning up on error and retrying brief Windows `EPERM`/`EBUSY` locks.
 */
export function writeFileAtomic(
  filePath: string,
  content: string | Buffer,
  opts?: WriteAtomicOptions
): void {
  const dir = path.dirname(filePath);
  if (opts?.dirMode !== undefined) {
    fs.mkdirSync(dir, { recursive: true, mode: opts.dirMode });
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(dir, opts.dirMode);
      } catch {
        // non-fatal
      }
    }
  } else {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    const fileOpts = opts?.mode !== undefined ? { mode: opts.mode } : undefined;
    if (typeof content === 'string') {
      fs.writeFileSync(tmp, content, { encoding: 'utf-8', ...(fileOpts || {}) });
    } else {
      fs.writeFileSync(tmp, content, fileOpts);
    }
    if (opts?.mode !== undefined && process.platform !== 'win32') {
      try {
        fs.chmodSync(tmp, opts.mode);
      } catch {
        // non-fatal
      }
    }
    const maxAttempts = process.platform === 'win32' ? 5 : 1;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        fs.renameSync(tmp, filePath);
        return;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if (process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY') && attempt + 1 < maxAttempts) {
          // Brief busy-wait retry for Windows antivirus/indexer transient handle locks
          const until = Date.now() + 25 * (attempt + 1);
          while (Date.now() < until) {
            // spin briefly
          }
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function writeJsonAtomic(
  filePath: string,
  value: unknown,
  opts?: WriteAtomicOptions
): void {
  writeFileAtomic(filePath, JSON.stringify(value, null, 2) + '\n', opts);
}

/**
 * Reads and parses a JSON file. If the file is missing or empty, returns `createDefault()`.
 * If an existing non-empty file contains corrupt JSON, quarantines a deduplicated
 * `.corrupt.<sha8>` copy and throws a 500 error so subsequent writes NEVER silently wipe
 * human review/project data.
 */
export function readJsonOrQuarantine<T>(
  filePath: string,
  createDefault: () => T,
  label = path.basename(filePath),
  opts?: { expectPlainObject?: boolean }
): T {
  const expectPlainObject = opts?.expectPlainObject ?? true;
  if (!fs.existsSync(filePath)) return createDefault();
  const raw = fs.readFileSync(filePath, 'utf-8');
  if (!raw.trim()) return createDefault();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object') {
      throw new SyntaxError('Root JSON value is not an object');
    }
    if (expectPlainObject && Array.isArray(parsed)) {
      throw new SyntaxError('Root JSON value is an array, expected a JSON object');
    }
    return parsed as T;
  } catch (err) {
    let quarantinePath: string | null = null;
    try {
      const sha8 = crypto.createHash('sha256').update(raw, 'utf-8').digest('hex').slice(0, 8);
      const candidate = `${filePath}.corrupt.${sha8}`;
      if (!fs.existsSync(candidate)) {
        fs.copyFileSync(filePath, candidate);
      }
      quarantinePath = candidate;
    } catch {
      // non-fatal if backup copy fails
    }
    const msg = err instanceof Error ? err.message : String(err);
    const note = quarantinePath ? ` (backup saved to ${path.basename(quarantinePath)})` : '';
    throw Object.assign(
      new Error(`Corrupt JSON in ${label}: ${msg}${note}. Refusing to overwrite with an empty default.`),
      { statusCode: 500, code: 'CORRUPT_JSON', quarantinePath }
    );
  }
}

const keyedLocks = new Map<string, Promise<void>>();

/**
 * Serializes async read-modify-write operations sharing the same canonical key (e.g., `ledgerPath`).
 */
export async function withKeyedLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
  const normKey = process.platform === 'win32' ? key.toLowerCase() : key;
  const prev = keyedLocks.get(normKey) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  keyedLocks.set(normKey, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (keyedLocks.get(normKey) === chained) {
      keyedLocks.delete(normKey);
    }
  }
}
