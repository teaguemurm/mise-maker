import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AssetGitStatus, TuningFileDocument, TuningFileSummary } from '../src/shared/types.ts';
import { writeFileAtomic } from './atomicFs.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveContainedPath } from './security.ts';

const execFileAsync = promisify(execFile);

export type SchemaKind = 'level' | 'sprite' | 'weapons' | 'enemies';

async function ensureCodecBinary(ctx: ResolvedStudioContext): Promise<string> {
  const codec = ctx.config.codec;
  if (!codec?.bin) {
    throw new Error('RON game requires studio.config.json codec.bin configuration.');
  }
  const binPath = resolveContainedPath(ctx.gameDir, codec.bin, {
    label: 'studio.config.json codec.bin',
    allowRoot: false,
    statusCode: 403,
  });
  if (fs.existsSync(binPath)) {
    return binPath;
  }
  if (codec.buildCmd && codec.buildCmd.length > 0) {
    const [cmd, ...args] = codec.buildCmd;
    await execFileAsync(cmd, args, {
      cwd: ctx.gameDir,
      maxBuffer: 10 * 1024 * 1024,
      timeout: 120_000,
    });
  }
  if (!fs.existsSync(binPath)) {
    throw new Error(`data_codec binary not found at ${binPath}`);
  }
  return binPath;
}

export async function readSchemaFile<T>(
  ctx: ResolvedStudioContext,
  kind: SchemaKind,
  relDataPath: string
): Promise<T> {
  const fullPath = resolveSafeDataPath(ctx, relDataPath);
  if (ctx.config.dataFormat === 'json' || fullPath.endsWith('.json')) {
    return JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as T;
  }
  const binPath = await ensureCodecBinary(ctx);
  const { stdout } = await execFileAsync(binPath, ['ron2json', kind, fullPath], {
    cwd: ctx.gameDir,
    maxBuffer: 10 * 1024 * 1024,
    timeout: 30_000,
  });
  return JSON.parse(stdout) as T;
}

export async function writeSchemaFile(
  ctx: ResolvedStudioContext,
  kind: SchemaKind,
  relDataPath: string,
  payload: unknown
): Promise<void> {
  const fullPath = resolveSafeDataPath(ctx, relDataPath, { forWrite: true });
  const jsonText = JSON.stringify(payload, null, 2) + '\n';
  if (ctx.config.dataFormat === 'json' || fullPath.endsWith('.json')) {
    writeFileAtomic(fullPath, jsonText);
    return;
  }
  const binPath = await ensureCodecBinary(ctx);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(binPath, ['json2ron', kind, fullPath], {
      cwd: ctx.gameDir,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let stderr = '';
    const maxStderr = 64 * 1024;
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error('data_codec json2ron timed out after 30s'));
    }, 30_000);
    timer.unref();
    child.stderr?.on('data', (d) => {
      if (stderr.length < maxStderr) {
        stderr += String(d).slice(0, maxStderr - stderr.length);
      }
    });
    child.stdin.on('error', () => {
      // Ignore EPIPE when codec exits early; exit handler reports stderr
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `data_codec exited with code ${code}`));
    });
    child.stdin.write(jsonText);
    child.stdin.end();
  });
}

function resolveSafeDataPath(
  ctx: ResolvedStudioContext,
  relDataPath: string,
  opts?: { forWrite?: boolean }
): string {
  if (!fs.existsSync(ctx.dataDir)) {
    throw Object.assign(new Error(`Data directory not found: ${ctx.config.dataDir}`), { statusCode: 404 });
  }
  return resolveContainedPath(ctx.dataDir, relDataPath, {
    label: 'data path',
    allowRoot: false,
    rejectSymlinkLeaf: Boolean(opts?.forWrite),
    statusCode: 403,
  });
}

const TUNING_EXTS = new Set(['.json', '.ron', '.toml', '.yaml', '.yml', '.tmj', '.ldtk']);

function singularizeFolder(name: string): string {
  if (name.endsWith('ies') && name.length > 3) return name.slice(0, -3) + 'y';
  if (name.endsWith('s') && name.length > 2) return name.slice(0, -1);
  return name;
}

export function inferCodecKinds(ctx: ResolvedStudioContext, relDataPath: string): string[] {
  const normalizedRel = relDataPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const out: string[] = [];
  const add = (k?: string) => {
    const clean = (k || '').trim().toLowerCase();
    if (clean && !out.includes(clean)) out.push(clean);
  };

  if (ctx.config.codec?.kinds?.[normalizedRel]) {
    add(ctx.config.codec.kinds[normalizedRel]);
  }
  const ext = path.posix.extname(normalizedRel);
  const stem = path.posix.basename(normalizedRel, ext);
  add(stem);

  const dir = path.posix.dirname(normalizedRel);
  if (dir && dir !== '.') {
    const parent = path.posix.basename(dir);
    add(singularizeFolder(parent));
    add(parent);
  }

  return out;
}

function collectGitDataChanges(ctx: ResolvedStudioContext): Map<string, AssetGitStatus> {
  const result = new Map<string, AssetGitStatus>();
  try {
    const dataRelFromGame = path.relative(ctx.gameDir, ctx.dataDir).split(path.sep).join('/');
    if (!dataRelFromGame || dataRelFromGame.startsWith('..')) return result;

    let repoPrefix = '';
    try {
      repoPrefix = execFileSync('git', ['-C', ctx.gameDir, 'rev-parse', '--show-prefix'], {
        encoding: 'utf-8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .trim()
        .replace(/\\/g, '/');
    } catch {
      repoPrefix = '';
    }

    const raw = execFileSync(
      'git',
      ['-C', ctx.gameDir, '-c', 'core.quotepath=false', 'status', '--porcelain', '-uall', '--', dataRelFromGame],
      { encoding: 'utf-8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const dataPrefix = `${dataRelFromGame.replace(/\/+$/, '')}/`;
    for (const line of raw.split('\n')) {
      if (line.length < 4) continue;
      const xy = line.slice(0, 2);
      if (xy.includes('D')) continue;
      let filePath = line.slice(3).trim();
      if (filePath.includes(' -> ')) {
        filePath = filePath.split(' -> ').pop()!.trim();
      }
      filePath = filePath.replace(/^"|"$/g, '').replace(/\\/g, '/');
      if (repoPrefix && filePath.startsWith(repoPrefix)) {
        filePath = filePath.slice(repoPrefix.length);
      }
      if (!filePath.startsWith(dataPrefix)) continue;
      const rel = filePath.slice(dataPrefix.length);
      let status: AssetGitStatus = 'modified';
      if (xy === '??') status = 'untracked';
      else if (xy.includes('R')) status = 'renamed';
      else if (xy.includes('A')) status = 'added';
      result.set(rel, status);
    }
  } catch {
    // Not a git repo or git unavailable
  }
  return result;
}

export function listAllTuningFiles(ctx: ResolvedStudioContext): TuningFileSummary[] {
  if (!fs.existsSync(ctx.dataDir)) return [];
  const root = fs.realpathSync(ctx.dataDir);
  const gitChanges = collectGitDataChanges(ctx);
  const results: TuningFileSummary[] = [];

  const walk = (cur: string, depth: number) => {
    if (depth > 5 || results.length >= 250) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= 250) return;
      if (ent.name.startsWith('.') || ent.name.endsWith('.tmp')) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!TUNING_EXTS.has(ext)) continue;
        let st: fs.Stats;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        const rel = path.relative(root, full).split(path.sep).join('/');
        const folder = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
        const gitStatus = gitChanges.get(rel) ?? null;
        results.push({
          rel,
          name: ent.name,
          folder,
          ext: ext.slice(1),
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
          git_changed: gitStatus !== null,
          git_status: gitStatus,
        });
      }
    }
  };

  walk(root, 0);
  results.sort((a, b) => a.rel.localeCompare(b.rel));
  return results;
}

function detectTuningFormat(fullPath: string): TuningFileDocument['format'] {
  const ext = path.extname(fullPath).toLowerCase();
  if (ext === '.json' || ext === '.tmj' || ext === '.ldtk') return 'json';
  if (ext === '.ron') return 'ron';
  if (ext === '.toml') return 'toml';
  if (ext === '.yaml' || ext === '.yml') return 'yaml';
  return 'text';
}

export async function readTuningFile(
  ctx: ResolvedStudioContext,
  relDataPath: string
): Promise<TuningFileDocument> {
  const fullPath = resolveSafeDataPath(ctx, relDataPath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw Object.assign(new Error(`Data file not found: ${relDataPath}`), { statusCode: 404 });
  }
  const rawText = fs.readFileSync(fullPath, 'utf-8');
  const format = detectTuningFormat(fullPath);

  if (format === 'json') {
    try {
      const data = JSON.parse(rawText);
      return { rel: relDataPath, format, mode: 'structured', data, rawText };
    } catch (err) {
      return {
        rel: relDataPath,
        format,
        mode: 'raw',
        rawText,
        warning: `Invalid JSON syntax (${err instanceof Error ? err.message : String(err)}) — opened in raw mode.`,
      };
    }
  }

  if (format === 'ron') {
    if (!ctx.config.codec?.bin) {
      return {
        rel: relDataPath,
        format,
        mode: 'raw',
        rawText,
        warning: 'No data_codec configured in studio.config.json — editing raw RON directly.',
      };
    }

    let binPath: string;
    try {
      binPath = await ensureCodecBinary(ctx);
    } catch (err) {
      return {
        rel: relDataPath,
        format,
        mode: 'raw',
        rawText,
        warning: `data_codec unavailable (${err instanceof Error ? err.message : String(err)}) — editing raw RON directly.`,
      };
    }

    const candidates = inferCodecKinds(ctx, relDataPath);
    for (const kind of candidates) {
      try {
        const { stdout } = await execFileAsync(binPath, ['ron2json', kind, fullPath], {
          cwd: ctx.gameDir,
          maxBuffer: 10 * 1024 * 1024,
          timeout: 30_000,
        });
        const data = JSON.parse(stdout);
        return {
          rel: relDataPath,
          format,
          mode: 'structured',
          codecKind: kind,
          data,
          rawText,
        };
      } catch {
        // try next inferred kind
      }
    }

    return {
      rel: relDataPath,
      format,
      mode: 'raw',
      rawText,
      warning: `data_codec did not recognize schema kind (tried: ${candidates.join(', ')}) — editing raw RON directly.`,
    };
  }

  return {
    rel: relDataPath,
    format,
    mode: 'raw',
    rawText,
  };
}

/**
 * Format JSON with 2-space indent while keeping short numeric tuples (2–4 numbers,
 * e.g. 3D position/rotation/scale vectors) compact on a single line for clean git diffs.
 */
export function stringifyCompactJson(data: unknown): string {
  const raw = JSON.stringify(data, null, 2);
  if (raw === undefined) return 'null\n';
  const compacted = raw.replace(
    /\[\n([ \t]+)(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?(?:,\n\1-?\d+(?:\.\d+)?(?:e[+-]?\d+)?){1,3})\n[ \t]*\]/gi,
    (_match, _indent, nums: string) => `[${nums.replace(/,\n[ \t]+/g, ', ')}]`
  );
  return compacted + '\n';
}

export async function writeTuningFile(
  ctx: ResolvedStudioContext,
  payload: {
    path: string;
    mode: 'structured' | 'raw';
    data?: unknown;
    rawText?: string;
    codecKind?: string;
  }
): Promise<TuningFileDocument> {
  const relDataPath = String(payload.path || '').trim();
  if (!relDataPath) {
    throw Object.assign(new Error('Missing data file path'), { statusCode: 400 });
  }
  const fullPath = resolveSafeDataPath(ctx, relDataPath, { forWrite: true });
  const format = detectTuningFormat(fullPath);

  if (payload.mode === 'structured') {
    if (format === 'json') {
      const jsonText = stringifyCompactJson(payload.data);
      writeFileAtomic(fullPath, jsonText);
      return readTuningFile(ctx, relDataPath);
    }
    if (format === 'ron') {
      const kind = (payload.codecKind || '').trim() || inferCodecKinds(ctx, relDataPath)[0];
      if (!kind) {
        throw Object.assign(new Error('Missing codecKind for structured RON write'), { statusCode: 400 });
      }
      const binPath = await ensureCodecBinary(ctx);
      const jsonText = stringifyCompactJson(payload.data);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(binPath, ['json2ron', kind, fullPath], {
          cwd: ctx.gameDir,
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'pipe'],
        });
        let stderr = '';
        const maxStderr = 64 * 1024;
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          reject(Object.assign(new Error('data_codec json2ron timed out after 30s'), { statusCode: 504 }));
        }, 30_000);
        timer.unref();
        child.stderr?.on('data', (d) => {
          if (stderr.length < maxStderr) {
            stderr += String(d).slice(0, maxStderr - stderr.length);
          }
        });
        child.stdin.on('error', () => {
          // Ignore EPIPE when codec exits early
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(Object.assign(new Error(stderr.trim() || `data_codec exited with code ${code}`), { statusCode: 400 }));
        });
        child.stdin.write(jsonText);
        child.stdin.end();
      });
      return readTuningFile(ctx, relDataPath);
    }
    throw Object.assign(new Error(`Structured write is not supported for .${format} files; use raw mode.`), {
      statusCode: 400,
    });
  }

  const rawText = String(payload.rawText ?? '');
  if (format === 'json') {
    try {
      JSON.parse(rawText);
    } catch (err) {
      throw Object.assign(
        new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`),
        { statusCode: 400 }
      );
    }
  }
  const normalized = rawText.endsWith('\n') ? rawText : rawText + '\n';
  writeFileAtomic(fullPath, normalized);
  return readTuningFile(ctx, relDataPath);
}

export function listDataFiles(ctx: ResolvedStudioContext, subdir: string): string[] {
  const dir = path.join(ctx.dataDir, subdir);
  if (!fs.existsSync(dir)) return [];
  const ext = ctx.config.dataFormat === 'json' ? '.json' : '.ron';
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && (ent.name.endsWith(ext) || ent.name.endsWith('.json') || ent.name.endsWith('.ron')))
      .map((ent) => ent.name)
      .sort()
      .map((f) => path.posix.join(subdir, f));
  } catch {
    return [];
  }
}
