import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ResolvedStudioContext } from './config.ts';

const execFileAsync = promisify(execFile);

export type SchemaKind = 'level' | 'sprite' | 'weapons' | 'enemies';

async function ensureCodecBinary(ctx: ResolvedStudioContext): Promise<string> {
  const codec = ctx.config.codec;
  if (!codec?.bin) {
    throw new Error('RON game requires studio.config.json codec.bin configuration.');
  }
  const binPath = path.resolve(ctx.gameDir, codec.bin);
  if (fs.existsSync(binPath)) {
    return binPath;
  }
  if (codec.buildCmd && codec.buildCmd.length > 0) {
    const [cmd, ...args] = codec.buildCmd;
    await execFileAsync(cmd, args, { cwd: ctx.gameDir, maxBuffer: 10 * 1024 * 1024 });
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
  });
  return JSON.parse(stdout) as T;
}

export async function writeSchemaFile(
  ctx: ResolvedStudioContext,
  kind: SchemaKind,
  relDataPath: string,
  payload: unknown
): Promise<void> {
  const fullPath = resolveSafeDataPath(ctx, relDataPath);
  const jsonText = JSON.stringify(payload, null, 2) + '\n';
  if (ctx.config.dataFormat === 'json' || fullPath.endsWith('.json')) {
    const tmp = `${fullPath}.tmp`;
    fs.writeFileSync(tmp, jsonText, 'utf-8');
    fs.renameSync(tmp, fullPath);
    return;
  }
  const binPath = await ensureCodecBinary(ctx);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(binPath, ['json2ron', kind, fullPath], { cwd: ctx.gameDir });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `data_codec exited with code ${code}`));
    });
    child.stdin.write(jsonText);
    child.stdin.end();
  });
}

function resolveSafeDataPath(ctx: ResolvedStudioContext, relDataPath: string): string {
  const root = fs.realpathSync(ctx.dataDir);
  const candidate = path.resolve(root, relDataPath);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw Object.assign(new Error('Data path traversal denied'), { statusCode: 403 });
  }
  return candidate;
}

export function listDataFiles(ctx: ResolvedStudioContext, subdir: string): string[] {
  const dir = path.join(ctx.dataDir, subdir);
  if (!fs.existsSync(dir)) return [];
  const ext = ctx.config.dataFormat === 'json' ? '.json' : '.ron';
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(ext) || f.endsWith('.json') || f.endsWith('.ron'))
    .sort()
    .map((f) => path.posix.join(subdir, f));
}

export function listCaptures(ctx: ResolvedStudioContext): Array<{ name: string; rel: string; mtimeMs: number }> {
  if (!fs.existsSync(ctx.capturesDir)) return [];
  return fs
    .readdirSync(ctx.capturesDir)
    .filter((f) => /\.(png|jpg|jpeg|webp)$/i.test(f))
    .sort()
    .map((f) => {
      const st = fs.statSync(path.join(ctx.capturesDir, f));
      return { name: f.replace(/\.[^.]+$/, ''), rel: f, mtimeMs: st.mtimeMs };
    });
}
