import fs from 'node:fs';
import path from 'node:path';
import type { CommandResult } from '../src/shared/types.ts';
import { canonicalPath, withKeyedLock } from './atomicFs.ts';
import type { ResolvedStudioContext } from './config.ts';
import { findInstalledGodotBinary } from './godotEditor.ts';
import { type LedgerStateCache, promoteAssetOption, recordLastVerify, rescanAssets } from './ledger.ts';
import { rebuildCreditsMarkdown } from './pipeline.ts';
import { killProcessTree, spawnCommand } from './processUtils.ts';
import { auditProjectParity, formatParityReport } from './sceneParity.ts';

const MAX_COMMAND_OUTPUT_BYTES = 512 * 1024;
const DEFAULT_COMMAND_TIMEOUT_MS = 5 * 60 * 1000;

interface InFlightActionEntry {
  action: string;
  gameDir: string;
  startedAt: number;
}

const inFlightActions = new Map<string, InFlightActionEntry>();

function actionLockKey(gameDir: string, action: string): string {
  const canon = canonicalPath(gameDir);
  return `${process.platform === 'win32' ? canon.toLowerCase() : canon}::${action}`;
}

export function getInFlightActions(gameDir?: string): Array<{ action: string; gameDir: string; startedAt: number }> {
  const filterCanon = gameDir ? canonicalPath(gameDir) : null;
  const out: Array<{ action: string; gameDir: string; startedAt: number }> = [];
  for (const entry of inFlightActions.values()) {
    if (filterCanon) {
      const match =
        process.platform === 'win32'
          ? entry.gameDir.toLowerCase() === filterCanon.toLowerCase()
          : entry.gameDir === filterCanon;
      if (!match) continue;
    }
    out.push({ ...entry });
  }
  return out;
}

async function withExclusiveActionLock<T>(
  gameDir: string,
  action: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = actionLockKey(gameDir, action);
  const existing = inFlightActions.get(key);
  if (existing) {
    const elapsedSec = Math.max(0, Math.round((Date.now() - existing.startedAt) / 1000));
    throw Object.assign(
      new Error(`Action '${action}' is already running for this project (started ${elapsedSec}s ago).`),
      { statusCode: 409, code: 'ACTION_IN_PROGRESS' }
    );
  }
  inFlightActions.set(key, {
    action,
    gameDir: canonicalPath(gameDir),
    startedAt: Date.now(),
  });
  try {
    return await fn();
  } finally {
    inFlightActions.delete(key);
  }
}

function appendCappedTail(prev: string, chunk: string, maxBytes: number): string {
  const combined = prev + chunk;
  if (combined.length <= maxBytes) return combined;
  return '[...truncated earlier output...]\n' + combined.slice(combined.length - maxBytes);
}

function runSpawn(
  cmd: string,
  args: string[],
  cwd: string,
  envExtra?: Record<string, string>,
  timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS
): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }> {
  const t0 = Date.now();
  let resolvedCmd = cmd;
  const binName = path.basename(cmd).toLowerCase().replace(/\.(cmd|exe|bat)$/i, '');
  if (binName === 'godot' || binName === 'godot4') {
    const discovered = findInstalledGodotBinary();
    if (discovered) {
      resolvedCmd = discovered.binaryPath;
    }
  }
  return new Promise((resolve) => {
    const child = spawnCommand(resolvedCmd, args, {
      cwd,
      env: { ...process.env, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (exitCode: number, extraErr?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const finalErr = extraErr ? (stderr ? `${stderr}\n${extraErr}` : extraErr) : stderr;
      resolve({
        exitCode,
        stdout: stdout.trim(),
        stderr: finalErr.trim(),
        durationMs: Date.now() - t0,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) {
        killProcessTree(child.pid, 'SIGKILL');
      } else {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      finish(124, `Command timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }, timeoutMs);
    timer.unref();

    child.stdout?.on('data', (d) => {
      stdout = appendCappedTail(stdout, String(d), MAX_COMMAND_OUTPUT_BYTES);
    });
    child.stderr?.on('data', (d) => {
      stderr = appendCappedTail(stderr, String(d), MAX_COMMAND_OUTPUT_BYTES);
    });
    child.on('error', (err) => {
      finish(1, err.message);
    });
    child.on('close', (code) => {
      if (timedOut) return;
      finish(code ?? 1);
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

  const validateDataJsonFiles = (): { ok: boolean; checkedCount: number; errors: string[] } => {
    const errors: string[] = [];
    let checkedCount = 0;
    const maxFiles = 2000;
    const maxDepth = 16;
    const walk = (dir: string, depth: number) => {
      if (depth > maxDepth || checkedCount >= maxFiles || !fs.existsSync(dir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (checkedCount >= maxFiles) break;
        if (ent.name.startsWith('.') || ent.name === '_meshes') continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        if (ent.isFile() && ent.name.toLowerCase().endsWith('.json')) {
          checkedCount += 1;
          try {
            JSON.parse(fs.readFileSync(full, 'utf-8'));
          } catch (err) {
            const rel = path.relative(ctx.gameDir, full).replace(/\\/g, '/');
            errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    };
    walk(ctx.dataDir, 0);
    return { ok: errors.length === 0, checkedCount, errors };
  };

  const runVerifyLike = async (kind: 'verify' | 'linter'): Promise<CommandResult> => {
    const configured =
      kind === 'verify'
        ? ctx.config.commands?.verify || ctx.config.commands?.linter
        : ctx.config.commands?.linter || ctx.config.commands?.verify;
    const hasCargo = fs.existsSync(path.join(ctx.gameDir, 'Cargo.toml'));

    if (!configured && !hasCargo) {
      const jsonCheck = validateDataJsonFiles();
      const parity =
        kind === 'verify'
          ? await withKeyedLock(canonicalPath(ctx.ledgerPath), () => auditProjectParity(ctx))
          : null;
      const parityText = parity ? `\n${formatParityReport(parity)}` : '';
      const ok = jsonCheck.ok && (parity ? parity.ok : true);
      const commandLabel = `mise-maker ${kind} (data JSON + parity)`;
      const outMsg = `Checked ${jsonCheck.checkedCount} data JSON file(s)${parity && parity.ok ? parityText : ''}`;
      const errParts = [...jsonCheck.errors, ...(parity && !parity.ok ? [formatParityReport(parity)] : [])];
      const combinedOut = ok ? outMsg : '';
      const combinedErr = ok ? '' : errParts.join('\n');
      const durationMs = Date.now() - t0;
      const summaryText = (ok ? outMsg : combinedErr || outMsg)
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .slice(-4)
        .join(' | ')
        .slice(0, 280);
      recordLastVerify(ctx, cache, {
        ok,
        command: commandLabel,
        exit_code: ok ? 0 : 1,
        duration_ms: durationMs,
        summary: summaryText || (ok ? 'Smoke verification passed' : 'Verification failed'),
        ran_at: new Date().toISOString(),
      });
      return {
        action: kind,
        ok,
        exitCode: ok ? 0 : 1,
        stdout: combinedOut,
        stderr: combinedErr,
        durationMs,
        ...(parity ? { extra: { parity, jsonChecked: jsonCheck.checkedCount } } : { extra: { jsonChecked: jsonCheck.checkedCount } }),
      };
    }

    const [cmd, ...args] = configured || ['cargo', 'test', '-p', 'game_data'];
    const r = await runSpawn(cmd, args, ctx.gameDir);
    const parity =
      kind === 'verify'
        ? await withKeyedLock(canonicalPath(ctx.ledgerPath), () => auditProjectParity(ctx))
        : null;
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
    const parity = await withKeyedLock(canonicalPath(ctx.ledgerPath), () => auditProjectParity(ctx));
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
    return withExclusiveActionLock(ctx.gameDir, 'verify', () => runVerifyLike('verify'));
  }

  if (action === 'linter') {
    return withExclusiveActionLock(ctx.gameDir, 'linter', () => runVerifyLike('linter'));
  }

  if (action === 'capture-views') {
    return withExclusiveActionLock(ctx.gameDir, 'capture-views', async () => {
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
    });
  }

  if (action === 'rebuild-credits') {
    const res = rebuildCreditsMarkdown(ctx);
    return {
      action,
      ok: true,
      exitCode: 0,
      stdout: `Rebuilt assets/CREDITS.md (${res.assetCount} tracked asset${res.assetCount === 1 ? '' : 's'})`,
      stderr: '',
      durationMs: Date.now() - t0,
      extra: { assetCount: res.assetCount },
    };
  }

  if (action === 'promote-seed') {
    const candidateRel = String(params.candidateRel || '');
    const targetRel = String(params.targetRel || '');
    if (!candidateRel || !targetRel) {
      throw Object.assign(new Error('Missing candidateRel or targetRel'), { statusCode: 400 });
    }
    // Always keep approve: false on allowlisted studio action so MCP agents can never self-approve.
    const res = await promoteAssetOption(ctx, cache, {
      candidateRel,
      targetRel,
      approve: false,
      cleanupUnchosen: Boolean(params.cleanupUnchosen),
    });
    const cleanSuffix =
      res.cleanedFiles.length > 0
        ? ` (cleaned ${res.cleanedFiles.length} staged file${res.cleanedFiles.length === 1 ? '' : 's'})`
        : '';
    return {
      action,
      ok: true,
      exitCode: 0,
      stdout: `Promoted ${res.candidateRel} → ${res.targetRel}${cleanSuffix}`,
      stderr: '',
      durationMs: Date.now() - t0,
      extra: {
        key: res.key,
        cleanedFiles: res.cleanedFiles,
        provenanceUpdated: res.provenanceUpdated,
      },
    };
  }

  if (action === 'simulate') {
    const simCmd = ctx.config.commands?.simulate;
    if (!simCmd || simCmd.length === 0) {
      throw Object.assign(
        new Error('No commands.simulate configured in studio.config.json'),
        { statusCode: 400 }
      );
    }
    return withExclusiveActionLock(ctx.gameDir, 'simulate', async () => {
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
    });
  }

  if (action === 'benchmark') {
    const benchCmd = ctx.config.commands?.benchmark;
    if (!benchCmd || benchCmd.length === 0) {
      throw Object.assign(
        new Error('No commands.benchmark configured in studio.config.json'),
        { statusCode: 400 }
      );
    }
    return withExclusiveActionLock(ctx.gameDir, 'benchmark', async () => {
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
    });
  }

  throw Object.assign(new Error(`Action '${action}' is not in the allowlist.`), { statusCode: 403 });
}
