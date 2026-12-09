import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AssetItem, LevelPin, ReviewLedger, ReviewStatus } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';

const execFileAsync = promisify(execFile);

const VALID_STATUSES: Set<string> = new Set([
  'unreviewed',
  'approved',
  'edit',
  'redo',
  're-review',
  'deferred',
]);

export interface LedgerStateCache {
  ledger: ReviewLedger;
  items: AssetItem[];
  waveformCache: Map<string, unknown>;
}

function defaultLedger(): ReviewLedger {
  return {
    version: 1,
    updated_at: new Date().toISOString(),
    tool_feedback: '',
    general_feedback: '',
    assets: {},
    animation_reviews: {},
    level_pins: [],
    level_entity_reviews: {},
    level_general_feedback: {},
    combat_reviews: {},
  };
}

export function readLedgerSync(ledgerPath: string): ReviewLedger {
  if (!fs.existsSync(ledgerPath)) return defaultLedger();
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')) as Partial<ReviewLedger>;
    return {
      version: parsed.version ?? 1,
      updated_at: parsed.updated_at || new Date().toISOString(),
      tool_feedback: typeof parsed.tool_feedback === 'string' ? parsed.tool_feedback : '',
      general_feedback: typeof parsed.general_feedback === 'string' ? parsed.general_feedback : '',
      assets: parsed.assets && typeof parsed.assets === 'object' ? parsed.assets : {},
      animation_reviews:
        parsed.animation_reviews && typeof parsed.animation_reviews === 'object'
          ? parsed.animation_reviews
          : {},
      level_pins: Array.isArray(parsed.level_pins) ? parsed.level_pins : [],
      level_entity_reviews:
        parsed.level_entity_reviews && typeof parsed.level_entity_reviews === 'object'
          ? parsed.level_entity_reviews
          : {},
      level_general_feedback:
        parsed.level_general_feedback && typeof parsed.level_general_feedback === 'object'
          ? parsed.level_general_feedback
          : {},
      combat_reviews:
        parsed.combat_reviews && typeof parsed.combat_reviews === 'object'
          ? parsed.combat_reviews
          : {},
    };
  } catch {
    return defaultLedger();
  }
}

export function writeLedgerAtomic(ledgerPath: string, ledger: ReviewLedger): ReviewLedger {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const sortedAssets: Record<string, Record<string, unknown>> = {};
  for (const k of Object.keys(ledger.assets || {}).sort()) {
    sortedAssets[k] = ledger.assets[k];
  }
  const next: ReviewLedger = {
    version: 1,
    updated_at: new Date().toISOString(),
    tool_feedback: String(ledger.tool_feedback || ''),
    general_feedback: String(ledger.general_feedback || ''),
    assets: sortedAssets,
    animation_reviews: ledger.animation_reviews || {},
    level_pins: Array.isArray(ledger.level_pins) ? ledger.level_pins : [],
    level_entity_reviews: ledger.level_entity_reviews || {},
    level_general_feedback: ledger.level_general_feedback || {},
    combat_reviews: ledger.combat_reviews || {},
  };
  const tmp = `${ledgerPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, ledgerPath);
  return next;
}

export async function rescanAssets(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): Promise<{ ledger: ReviewLedger; items: AssetItem[] }> {
  const script = path.join(ctx.toolRoot, 'tools', 'asset_review.py');
  const args = ['run', script, 'scan-json', '--game-dir', ctx.gameDir, '--scope', 'all'];
  const { stdout } = await execFileAsync('uv', args, {
    cwd: ctx.gameDir,
    maxBuffer: 25 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout) as { ledger: ReviewLedger; items: AssetItem[] };
  cache.ledger = readLedgerSync(ctx.ledgerPath);
  cache.items = parsed.items || [];
  return { ledger: cache.ledger, items: cache.items };
}

export async function getWaveform(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  filePath: string
): Promise<unknown> {
  const stat = fs.statSync(filePath);
  const key = `${filePath}:${stat.mtimeMs}`;
  if (cache.waveformCache.has(key)) {
    return cache.waveformCache.get(key);
  }
  const script = path.join(ctx.toolRoot, 'tools', 'asset_review.py');
  const { stdout } = await execFileAsync('uv', ['run', script, 'waveform', filePath], {
    cwd: ctx.gameDir,
    maxBuffer: 4 * 1024 * 1024,
  });
  const wf = JSON.parse(stdout);
  cache.waveformCache.set(key, wf);
  return wf;
}

export function updateAssetVerdict(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
    target_tier?: string;
    winner_candidate?: string | null;
  }
): ReviewLedger {
  if (!payload.key) throw new Error('Missing asset key');
  if (payload.status && !VALID_STATUSES.has(payload.status)) {
    throw new Error(`Invalid status: ${payload.status}`);
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const prev = (ledger.assets[payload.key] || {
    sha256: '',
    modality: 'visual',
    status: 'unreviewed',
    tags: [],
    note: '',
    target_tier: '',
    winner_candidate: null,
    previous_notes: [],
  }) as Record<string, unknown>;

  if (payload.status !== undefined) prev.status = payload.status;
  if (payload.tags !== undefined) prev.tags = Array.from(new Set(payload.tags.map((t) => t.trim()).filter(Boolean))).sort();
  if (payload.note !== undefined) prev.note = String(payload.note);
  if (payload.target_tier !== undefined) prev.target_tier = String(payload.target_tier);
  if (payload.winner_candidate !== undefined) prev.winner_candidate = payload.winner_candidate || null;
  prev.updated_at = now;
  ledger.assets[payload.key] = prev;

  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  for (const item of cache.items) {
    if (item.key === payload.key) {
      item.status = prev.status as ReviewStatus;
      item.tags = prev.tags as string[];
      item.note = prev.note as string;
      item.target_tier = prev.target_tier as string;
      item.winner_candidate = (prev.winner_candidate as string | null) ?? null;
      item.updated_at = now;
    }
  }
  return saved;
}

export function updateSectionVerdict(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  section: 'animation_reviews' | 'combat_reviews' | 'level_entity_reviews',
  payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }
): ReviewLedger {
  if (!payload.key) throw new Error('Missing review key');
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const existing = ledger[section][payload.key] || {
    status: 'unreviewed' as ReviewStatus,
    tags: [],
    note: '',
    updated_at: now,
  };
  ledger[section][payload.key] = {
    status: payload.status ?? existing.status,
    tags: payload.tags !== undefined ? Array.from(new Set(payload.tags.filter(Boolean))).sort() : existing.tags,
    note: payload.note !== undefined ? String(payload.note) : existing.note,
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function upsertLevelPin(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  pin: Partial<LevelPin> & { level: string; x: number; y: number }
): ReviewLedger {
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const id = pin.id || `pin_${Date.now().toString(36)}`;
  const idx = ledger.level_pins.findIndex((p) => p.id === id);
  const nextPin: LevelPin = {
    id,
    level: pin.level,
    room_id: pin.room_id || 'unknown',
    x: Math.round(pin.x * 10) / 10,
    y: Math.round(pin.y * 10) / 10,
    elevation: pin.elevation ?? 0,
    status: pin.status || 'open',
    category: pin.category || 'layout',
    note: pin.note || '',
    updated_at: now,
  };
  if (idx >= 0) {
    ledger.level_pins[idx] = nextPin;
  } else {
    ledger.level_pins.push(nextPin);
  }
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function deleteLevelPin(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  pinId: string
): ReviewLedger {
  const ledger = readLedgerSync(ctx.ledgerPath);
  ledger.level_pins = ledger.level_pins.filter((p) => p.id !== pinId);
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function updateToolFeedback(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  text: string
): ReviewLedger {
  const ledger = readLedgerSync(ctx.ledgerPath);
  ledger.tool_feedback = String(text || '');
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function updateGeneralFeedback(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  text: string
): ReviewLedger {
  const ledger = readLedgerSync(ctx.ledgerPath);
  ledger.general_feedback = String(text || '');
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function updateLevelGeneralFeedback(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  levelId: string,
  text: string
): ReviewLedger {
  if (!levelId) throw new Error('Missing levelId');
  const ledger = readLedgerSync(ctx.ledgerPath);
  ledger.level_general_feedback[levelId] = String(text || '');
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}
