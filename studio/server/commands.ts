import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CommandResult } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveSafeFile } from './files.ts';
import { type LedgerStateCache, rescanAssets } from './ledger.ts';

function runSpawn(
  cmd: string,
  args: string[],
  cwd: string,
  envExtra?: Record<string, string>
): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...envExtra },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', (err) => {
      resolve({
        exitCode: 1,
        stdout,
        stderr: stderr + '\n' + err.message,
        durationMs: Date.now() - t0,
      });
    });
    child.on('close', (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        durationMs: Date.now() - t0,
      });
    });
  });
}

/**
 * Strictly allowlisted local command actions — NEVER accepts raw shell commands from HTTP.
 */
export async function runAllowlistedCommand(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  action: string,
  params: Record<string, unknown> = {}
): Promise<CommandResult> {
  const t0 = Date.now();

  if (action === 'rescan') {
    const { items } = await rescanAssets(ctx, cache);
    return {
      action,
      ok: true,
      exitCode: 0,
      stdout: `Rescanned ${items.length} assets in ${ctx.assetsDir}`,
      stderr: '',
      durationMs: Date.now() - t0,
      extra: { count: items.length },
    };
  }

  if (action === 'linter') {
    const [cmd, ...args] = ctx.config.commands?.linter || ['cargo', 'test', '-p', 'game_data'];
    const r = await runSpawn(cmd, args, ctx.gameDir);
    return { action, ok: r.exitCode === 0, ...r };
  }

  if (action === 'capture-views') {
    const [cmd, ...args] = ctx.config.commands?.captureViews || [
      'cargo',
      'run',
      '-p',
      'game_app',
      '--',
      '--capture-views',
    ];
    const r = await runSpawn(cmd, args, ctx.gameDir);
    return { action, ok: r.exitCode === 0, ...r };
  }

  if (action === 'refinish-preview') {
    const rel = String(params.assetRel || '');
    const rawRel = String(params.rawRel || '');
    const alphaThreshold = Number(params.alphaThreshold ?? 128);
    const autoCutout = Boolean(params.autoCutoutBg ?? false);
    const size = Number(params.size ?? 64);
    const applyInPlace = Boolean(params.applyInPlace ?? false);

    const srcFile = rawRel
      ? resolveSafeFile(ctx, 'raw', rawRel)
      : resolveSafeFile(ctx, 'asset', rel);
    const previewName = `${path.basename(rel || srcFile, path.extname(rel || srcFile))}_preview.png`;
    const outPath = applyInPlace
      ? resolveSafeFile(ctx, 'asset', rel)
      : path.join(ctx.previewDir, previewName);

    const pixelizeScript = path.join(ctx.toolRoot, 'tools', 'pixelize.py');
    const args = [
      'run',
      pixelizeScript,
      '--input',
      srcFile,
      '--output',
      outPath,
      '--size',
      String(Math.max(8, Math.min(512, Math.round(size)))),
      '--alpha-threshold',
      String(Math.max(0, Math.min(255, Math.round(alphaThreshold)))),
    ];
    if (autoCutout) args.push('--auto-cutout-bg');

    const r = await runSpawn('uv', args, ctx.gameDir);
    if (r.exitCode === 0 && applyInPlace) {
      await rescanAssets(ctx, cache);
    }
    return {
      action,
      ok: r.exitCode === 0,
      ...r,
      extra: {
        previewUrl: applyInPlace
          ? `/api/files/asset/${encodeURIComponent(rel)}?t=${Date.now()}`
          : `/api/files/preview/${encodeURIComponent(previewName)}?t=${Date.now()}`,
        applied: applyInPlace,
      },
    };
  }

  if (action === 'promote-seed') {
    const candidateRel = String(params.candidateRel || '');
    const targetRel = String(params.targetRel || '');
    if (!candidateRel || !targetRel) {
      throw Object.assign(new Error('Missing candidateRel or targetRel'), { statusCode: 400 });
    }
    const candPath = resolveSafeFile(ctx, 'staging', candidateRel);
    const targetPath = path.resolve(ctx.assetsDir, targetRel);
    const realAssets = fs.realpathSync(ctx.assetsDir);
    if (!targetPath.startsWith(realAssets + path.sep)) {
      throw Object.assign(new Error('Target path escapes assets directory'), { statusCode: 403 });
    }
    const genAudioScript = path.join(ctx.toolRoot, 'tools', 'gen_audio.py');
    const args = [
      'run',
      genAudioScript,
      'promote',
      '--candidate',
      candPath,
      '--output',
      targetPath,
    ];
    const r = await runSpawn('uv', args, ctx.gameDir, {
      STUDIO_GAME_DIR: ctx.gameDir,
      STUDIO_PROJECT: ctx.config.project,
      STUDIO_LEVEL: ctx.config.defaultLevel,
    });
    if (r.exitCode === 0) {
      await rescanAssets(ctx, cache);
    }
    return { action, ok: r.exitCode === 0, ...r };
  }

  throw Object.assign(new Error(`Action '${action}' is not in the allowlist.`), { statusCode: 403 });
}
