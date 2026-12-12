import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CommandResult } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveSafeFile } from './files.ts';
import { type LedgerStateCache, recordLastVerify, rescanAssets } from './ledger.ts';
import { readPipelinePayload } from './pipeline.ts';
import { auditProjectParity, formatParityReport } from './sceneParity.ts';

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

  const runVerifyLike = async (kind: 'verify' | 'linter'): Promise<CommandResult> => {
    const configured =
      kind === 'verify'
        ? ctx.config.commands?.verify || ctx.config.commands?.linter
        : ctx.config.commands?.linter || ctx.config.commands?.verify;
    const [cmd, ...args] = configured || ['cargo', 'test', '-p', 'game_data'];
    const r = await runSpawn(cmd, args, ctx.gameDir);
    const parity = kind === 'verify' ? auditProjectParity(ctx) : null;
    const parityText = parity ? `\n${formatParityReport(parity)}` : '';
    const ok = r.exitCode === 0 && (parity ? parity.ok : true);
    const combinedOut = `${r.stdout}${parity && parity.ok ? parityText : ''}`;
    const combinedErr = `${r.stderr}${parity && !parity.ok ? parityText : ''}`;
    const summaryText = (ok ? combinedOut : combinedErr || combinedOut)
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .slice(-4)
      .join(' | ')
      .slice(0, 280);
    recordLastVerify(ctx, cache, {
      ok,
      command: [cmd, ...args].join(' '),
      exit_code: ok ? 0 : r.exitCode || 1,
      duration_ms: r.durationMs,
      summary: summaryText || (ok ? 'Smoke verification passed' : `Exited with code ${r.exitCode}`),
      ran_at: new Date().toISOString(),
    });
    return {
      action: kind,
      ok,
      ...r,
      stdout: combinedOut,
      stderr: combinedErr,
      exitCode: ok ? 0 : r.exitCode || 1,
      ...(parity ? { extra: { parity } } : {}),
    };
  };

  if (action === 'parity-audit') {
    const t0 = Date.now();
    const parity = auditProjectParity(ctx);
    const formatted = formatParityReport(parity);
    return {
      action,
      ok: parity.ok,
      exitCode: parity.ok ? 0 : 1,
      stdout: parity.ok ? formatted : '',
      stderr: parity.ok ? '' : formatted,
      durationMs: Date.now() - t0,
      extra: { parity },
    };
  }

  if (action === 'verify') {
    return runVerifyLike('verify');
  }

  if (action === 'linter') {
    return runVerifyLike('linter');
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
    const pipePix = readPipelinePayload(ctx).config.visual.pixelize;
    const pipePalette = readPipelinePayload(ctx).config.visual.palette;
    const rel = String(params.assetRel || '');
    const rawRel = String(params.rawRel || '');
    const alphaThreshold = Number(params.alphaThreshold ?? pipePix.alpha_threshold ?? 128);
    const autoCutout = Boolean(params.autoCutoutBg ?? pipePix.auto_cutout_bg ?? false);
    const size = Number(params.size ?? pipePix.size ?? 64);
    const colors = Number(params.colors ?? pipePix.colors ?? 16);
    const dither = String(params.dither ?? pipePix.dither ?? 'none');
    const applyInPlace = Boolean(params.applyInPlace ?? false);

    const srcFile = rawRel
      ? resolveSafeFile(ctx, 'raw', rawRel)
      : resolveSafeFile(ctx, 'asset', rel);
    const previewName = `${path.basename(rel || srcFile, path.extname(rel || srcFile))}_preview.png`;
    const outPath = applyInPlace
      ? resolveSafeFile(ctx, 'asset', rel)
      : path.join(ctx.previewDir, previewName);

    const pixelizeScript = path.join(ctx.toolRoot, 'addons', 'python-finishing', 'pixelize.py');
    const args = [
      'run',
      pixelizeScript,
      '--input',
      srcFile,
      '--output',
      outPath,
      '--size',
      String(Math.max(8, Math.min(512, Math.round(size)))),
      '--colors',
      String(Math.max(2, Math.min(256, Math.round(colors)))),
      '--dither',
      ['none', 'floyd', 'bayer'].includes(dither) ? dither : 'none',
      '--alpha-threshold',
      String(Math.max(0, Math.min(255, Math.round(alphaThreshold)))),
    ];
    if (autoCutout) args.push('--auto-cutout-bg');
    if (pipePalette) {
      const palPath = path.isAbsolute(pipePalette) ? pipePalette : path.resolve(ctx.gameDir, pipePalette);
      if (fs.existsSync(palPath)) args.push('--palette', palPath);
    }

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

  if (action === 'ingest-pack') {
    const sourcePath = String(params.source || '').trim();
    if (!sourcePath) {
      throw Object.assign(new Error('Missing local source path (.zip, folder, or file)'), { statusCode: 400 });
    }
    const targetSubdir = String(params.targetSubdir || 'textures').replace(/^\/+/, '');
    const finish = String(params.finish || 'none');
    const audioPreset = String(params.audioPreset || 'impact_dry');
    const glob = String(params.glob || '*');
    const sourceType = String(params.sourceType || 'cc0');
    const license = String(params.license || 'CC0-1.0');
    const author = String(params.author || 'Unknown');
    const packName = String(params.packName || '');
    const sourceUrl = String(params.sourceUrl || '');
    const attributionRequired = Boolean(params.attributionRequired ?? false);

    const ingestScript = path.join(ctx.toolRoot, 'addons', 'python-finishing', 'ingest_pack.py');
    const args = [
      'run',
      ingestScript,
      '--game-dir',
      ctx.gameDir,
      '--source',
      sourcePath,
      '--target-subdir',
      targetSubdir,
      '--finish',
      ['none', 'pixelize', 'pack-spritesheet', 'audio-dsp'].includes(finish) ? finish : 'none',
      '--audio-preset',
      audioPreset,
      '--glob',
      glob,
      '--source-type',
      sourceType,
      '--license',
      license,
      '--author',
      author,
      '--pack-name',
      packName,
      '--source-url',
      sourceUrl,
    ];
    if (attributionRequired) args.push('--attribution-required');

    const r = await runSpawn('uv', args, ctx.gameDir, { STUDIO_GAME_DIR: ctx.gameDir });
    if (r.exitCode === 0) {
      await rescanAssets(ctx, cache);
    }
    return { action, ok: r.exitCode === 0, ...r };
  }

  if (action === 'rebuild-credits') {
    const ingestScript = path.join(ctx.toolRoot, 'addons', 'python-finishing', 'ingest_pack.py');
    const r = await runSpawn(
      'uv',
      ['run', ingestScript, '--game-dir', ctx.gameDir, '--source', ctx.assetsDir, '--rebuild-credits-only'],
      ctx.gameDir
    );
    return { action, ok: r.exitCode === 0, ...r };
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
    const genAudioScript = path.join(ctx.toolRoot, 'addons', 'python-finishing', 'gen_audio.py');
    const ext = path.extname(candPath).toLowerCase();
    const isAudio = ['.wav', '.ogg', '.mp3', '.flac', '.m4a'].includes(ext);
    if (!isAudio || !fs.existsSync(genAudioScript)) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(candPath, targetPath);
      await rescanAssets(ctx, cache);
      return {
        action,
        ok: true,
        exitCode: 0,
        stdout: `Promoted ${candidateRel} → ${targetRel}`,
        stderr: '',
        durationMs: Date.now() - t0,
      };
    }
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
    if (r.exitCode !== 0) {
      // Fallback to direct pure-Node promotion when optional uv/ffmpeg audio mastering isn't installed
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(candPath, targetPath);
      await rescanAssets(ctx, cache);
      return {
        action,
        ok: true,
        exitCode: 0,
        stdout: `Promoted ${candidateRel} → ${targetRel} (pure-Node copy; optional uv audio mastering unavailable)`,
        stderr: '',
        durationMs: Date.now() - t0,
      };
    }
    await rescanAssets(ctx, cache);
    return { action, ok: true, ...r };
  }

  if (action === 'simulate') {
    const simCmd = ctx.config.commands?.simulate;
    if (!simCmd || simCmd.length === 0) {
      throw Object.assign(
        new Error('No commands.simulate configured in studio.config.json'),
        { statusCode: 400 }
      );
    }
    const [cmd, ...args] = simCmd;
    const rawLabel = String(params.label || 'run')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 48) || 'run';
    const seeds = Math.max(1, Math.min(10000, Math.round(Number(params.seeds ?? 25) || 25)));
    const suite = String(params.suite || 'all')
      .trim()
      .replace(/[^a-zA-Z0-9_,.-]+/g, '')
      .slice(0, 80) || 'all';
    const simDir = path.join(ctx.gameDir, 'docs', 'simulations');
    fs.mkdirSync(simDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '_');
    const suggestedOut = path.join(simDir, `${stamp}_${rawLabel}.json`);
    const r = await runSpawn(cmd, args, ctx.gameDir, {
      MISE_MAKER_SIM_LABEL: rawLabel,
      MISE_MAKER_SIM_SEEDS: String(seeds),
      MISE_MAKER_SIM_SUITE: suite,
      MISE_MAKER_SIM_OUT: suggestedOut,
      STUDIO_GAME_DIR: ctx.gameDir,
    });
    return { action, ok: r.exitCode === 0, ...r, extra: { suggestedOut } };
  }

  if (action === 'benchmark') {
    const benchCmd = ctx.config.commands?.benchmark;
    if (!benchCmd || benchCmd.length === 0) {
      throw Object.assign(
        new Error('No commands.benchmark configured in studio.config.json'),
        { statusCode: 400 }
      );
    }
    const [cmd, ...args] = benchCmd;
    const rawLabel =
      String(params.label || 'benchmark')
        .trim()
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 48) || 'benchmark';
    const durationS = Math.max(1, Math.min(300, Math.round(Number(params.durationS ?? 10) || 10)));
    const perfDir = path.join(ctx.gameDir, 'docs', 'perf');
    fs.mkdirSync(perfDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '_');
    const suggestedOut = path.join(perfDir, `${stamp}_${rawLabel}.json`);
    const r = await runSpawn(cmd, args, ctx.gameDir, {
      MISE_MAKER_PERF_LABEL: rawLabel,
      MISE_MAKER_PERF_DURATION_S: String(durationS),
      MISE_MAKER_PERF_OUT: suggestedOut,
      STUDIO_GAME_DIR: ctx.gameDir,
    });
    return { action, ok: r.exitCode === 0, ...r, extra: { suggestedOut } };
  }

  throw Object.assign(new Error(`Action '${action}' is not in the allowlist.`), { statusCode: 403 });
}
