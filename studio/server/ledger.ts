import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AssetItem,
  CaptureAnnotation,
  CaptureCropRect,
  CaptureReviewEntry,
  LevelPin,
  ReviewLedger,
  ReviewStatus,
  SystemCapabilities,
} from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { scanAssetsNode } from './nodeAssetScanner.ts';

const execFileAsync = promisify(execFile);
const VALID_CUSTOM_TAB_RE = /^[a-z0-9][a-z0-9-_]{0,48}$/;

let cachedCapabilities: SystemCapabilities | null = null;

function commandExists(cmd: string): boolean {
  try {
    const res = spawnSync(cmd, ['--version'], { stdio: 'ignore', timeout: 2000 });
    return !res.error && res.status === 0;
  } catch {
    return false;
  }
}

export function getSystemCapabilities(forceRefresh = false): SystemCapabilities {
  if (cachedCapabilities && !forceRefresh) return cachedCapabilities;
  const hasUv = commandExists('uv');
  const hasFfmpeg = commandExists('ffmpeg');
  const hasGit = commandExists('git');
  cachedCapabilities = {
    nodeVersion: process.version,
    hasUv,
    hasFfmpeg,
    hasGit,
    scannerMode: hasUv ? 'python-uv' : 'node-builtin',
  };
  return cachedCapabilities;
}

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
    capture_reviews: {},
    data_reviews: {},
    design_reviews: {},
    simulation_reviews: {},
    narrative_reviews: {},
    perf_reviews: {},
    custom_reviews: {},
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
      capture_reviews:
        parsed.capture_reviews && typeof parsed.capture_reviews === 'object'
          ? parsed.capture_reviews
          : {},
      data_reviews:
        parsed.data_reviews && typeof parsed.data_reviews === 'object'
          ? parsed.data_reviews
          : {},
      design_reviews:
        parsed.design_reviews && typeof parsed.design_reviews === 'object'
          ? parsed.design_reviews
          : {},
      simulation_reviews:
        parsed.simulation_reviews && typeof parsed.simulation_reviews === 'object'
          ? parsed.simulation_reviews
          : {},
      narrative_reviews:
        parsed.narrative_reviews && typeof parsed.narrative_reviews === 'object'
          ? parsed.narrative_reviews
          : {},
      perf_reviews:
        parsed.perf_reviews && typeof parsed.perf_reviews === 'object'
          ? parsed.perf_reviews
          : {},
      custom_reviews:
        parsed.custom_reviews && typeof parsed.custom_reviews === 'object'
          ? parsed.custom_reviews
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
    capture_reviews: ledger.capture_reviews || {},
    data_reviews: ledger.data_reviews || {},
    design_reviews: ledger.design_reviews || {},
    simulation_reviews: ledger.simulation_reviews || {},
    narrative_reviews: ledger.narrative_reviews || {},
    perf_reviews: ledger.perf_reviews || {},
    custom_reviews: ledger.custom_reviews || {},
  };
  const tmp = `${ledgerPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, ledgerPath);
  return next;
}

export async function rescanAssets(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): Promise<{ ledger: ReviewLedger; items: AssetItem[]; scanner: 'python-uv' | 'node-builtin' }> {
  const script = path.join(ctx.toolRoot, 'tools', 'asset_review.py');
  const caps = getSystemCapabilities();

  if (caps.hasUv && fs.existsSync(script)) {
    try {
      const args = ['run', script, 'scan-json', '--game-dir', ctx.gameDir, '--scope', 'all'];
      const { stdout } = await execFileAsync('uv', args, {
        cwd: ctx.gameDir,
        maxBuffer: 25 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout) as { ledger: ReviewLedger; items: AssetItem[] };
      cache.ledger = readLedgerSync(ctx.ledgerPath);
      cache.items = (parsed.items || [])
        .filter((it) => !(it.slot === 'asset' && typeof it.rel === 'string' && it.rel.startsWith('_staging/')))
        .map((it) => {
          const rawMod = String(it.modality || '');
          const modality: AssetItem['modality'] =
            rawMod === 'models' || rawMod === '3d'
              ? 'model'
              : rawMod === 'audio' || rawMod === 'model'
                ? (rawMod as AssetItem['modality'])
                : 'visual';
          return { ...it, modality };
        });
      return { ledger: cache.ledger, items: cache.items, scanner: 'python-uv' };
    } catch (err) {
      console.warn(
        '[sidecar] uv asset scan failed, falling back to built-in Node scanner:',
        err instanceof Error ? err.message : err
      );
    }
  }

  const out = scanAssetsNode(ctx);
  cache.ledger = out.ledger;
  cache.items = out.items;
  return { ledger: out.ledger, items: out.items, scanner: 'node-builtin' };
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
  const caps = getSystemCapabilities();
  const script = path.join(ctx.toolRoot, 'tools', 'asset_review.py');
  if (!caps.hasUv || !fs.existsSync(script)) {
    const fallback = { peaks: [], duration: 0, fallback: true };
    cache.waveformCache.set(key, fallback);
    return fallback;
  }
  try {
    const { stdout } = await execFileAsync('uv', ['run', script, 'waveform', filePath], {
      cwd: ctx.gameDir,
      maxBuffer: 4 * 1024 * 1024,
    });
    const wf = JSON.parse(stdout);
    cache.waveformCache.set(key, wf);
    return wf;
  } catch {
    const fallback = { peaks: [], duration: 0, fallback: true };
    cache.waveformCache.set(key, fallback);
    return fallback;
  }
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
  section:
    | 'animation_reviews'
    | 'combat_reviews'
    | 'level_entity_reviews'
    | 'data_reviews'
    | 'design_reviews'
    | 'simulation_reviews'
    | 'narrative_reviews'
    | 'perf_reviews',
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

export function deleteSectionVerdict(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  section:
    | 'animation_reviews'
    | 'combat_reviews'
    | 'level_entity_reviews'
    | 'data_reviews'
    | 'design_reviews'
    | 'simulation_reviews'
    | 'narrative_reviews'
    | 'perf_reviews',
  key: string
): ReviewLedger {
  if (!key) throw new Error('Missing review key');
  const ledger = readLedgerSync(ctx.ledgerPath);
  if (key in ledger[section]) {
    delete ledger[section][key];
    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    return saved;
  }
  return ledger;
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

function defaultCaptureReview(now: string): CaptureReviewEntry {
  return {
    status: 'unreviewed',
    tags: [],
    note: '',
    annotations: [],
    updated_at: now,
  };
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, Math.round(n * 10000) / 10000));
}

function sanitizeCrop(crop: CaptureCropRect): CaptureCropRect {
  const x = clamp01(crop.x);
  const y = clamp01(crop.y);
  const w = clamp01(Math.min(crop.w, 1 - x));
  const h = clamp01(Math.min(crop.h, 1 - y));
  return { x, y, w: Math.max(0.002, w), h: Math.max(0.002, h) };
}

export function updateCaptureReview(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: {
    rel: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }
): ReviewLedger {
  if (!payload.rel) throw new Error('Missing capture rel');
  if (payload.status && !VALID_STATUSES.has(payload.status)) {
    throw new Error(`Invalid status: ${payload.status}`);
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const existing = ledger.capture_reviews[payload.rel] || defaultCaptureReview(now);
  ledger.capture_reviews[payload.rel] = {
    status: payload.status ?? existing.status,
    tags:
      payload.tags !== undefined
        ? Array.from(new Set(payload.tags.map((t) => t.trim()).filter(Boolean))).sort()
        : existing.tags || [],
    note: payload.note !== undefined ? String(payload.note) : existing.note || '',
    annotations: Array.isArray(existing.annotations) ? existing.annotations : [],
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function upsertCaptureAnnotation(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: {
    rel: string;
    annotation: Partial<CaptureAnnotation> & { crop: CaptureCropRect };
  }
): { ledger: ReviewLedger; annotation: CaptureAnnotation } {
  if (!payload.rel) throw new Error('Missing capture rel');
  if (!payload.annotation?.crop) throw new Error('Missing annotation crop rect');
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const existing = ledger.capture_reviews[payload.rel] || defaultCaptureReview(now);
  const list = Array.isArray(existing.annotations) ? [...existing.annotations] : [];
  const annIn = payload.annotation;
  const id =
    annIn.id && /^[a-zA-Z0-9_-]+$/.test(annIn.id)
      ? annIn.id
      : `cann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const idx = list.findIndex((a) => a.id === id);
  const prev = idx >= 0 ? list[idx] : null;
  const nextAnn: CaptureAnnotation = {
    id,
    label: annIn.label ?? prev?.label ?? `#${list.length + 1}`,
    crop: sanitizeCrop(annIn.crop),
    crop_image: annIn.crop_image !== undefined ? annIn.crop_image : prev?.crop_image,
    category: annIn.category ?? prev?.category ?? 'visual',
    tags:
      annIn.tags !== undefined
        ? Array.from(new Set(annIn.tags.map((t) => t.trim()).filter(Boolean))).sort()
        : prev?.tags || [],
    note: annIn.note !== undefined ? String(annIn.note) : prev?.note || '',
    status: annIn.status ?? prev?.status ?? 'open',
    world_pos: annIn.world_pos !== undefined ? annIn.world_pos : (prev?.world_pos ?? null),
    nearby_entities:
      annIn.nearby_entities !== undefined ? annIn.nearby_entities : (prev?.nearby_entities || []),
    linked_pin_id:
      annIn.linked_pin_id !== undefined ? annIn.linked_pin_id : (prev?.linked_pin_id ?? null),
    updated_at: now,
  };
  if (idx >= 0) {
    list[idx] = nextAnn;
  } else {
    list.push(nextAnn);
  }
  const hasOpen = list.some((a) => a.status === 'open');
  const nextStatus: ReviewStatus =
    existing.status === 'unreviewed' && hasOpen ? 'edit' : existing.status;

  ledger.capture_reviews[payload.rel] = {
    ...existing,
    status: nextStatus,
    annotations: list,
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return { ledger: saved, annotation: nextAnn };
}

export function deleteCaptureAnnotation(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rel: string,
  annotationId: string
): { ledger: ReviewLedger; removedCropImage?: string } {
  const ledger = readLedgerSync(ctx.ledgerPath);
  const existing = ledger.capture_reviews[rel];
  if (!existing) return { ledger };
  let removedCropImage: string | undefined;
  const remaining = (existing.annotations || []).filter((a) => {
    if (a.id === annotationId) {
      removedCropImage = a.crop_image;
      return false;
    }
    return true;
  });
  ledger.capture_reviews[rel] = {
    ...existing,
    annotations: remaining,
    updated_at: new Date().toISOString(),
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return { ledger: saved, removedCropImage };
}

export function removeCaptureReview(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rel: string
): ReviewLedger {
  const ledger = readLedgerSync(ctx.ledgerPath);
  if (rel in ledger.capture_reviews) {
    delete ledger.capture_reviews[rel];
    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    return saved;
  }
  return ledger;
}

export function updateCustomSectionVerdict(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  tabId: string,
  payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }
): ReviewLedger {
  const cleanTab = String(tabId || '').trim();
  if (!VALID_CUSTOM_TAB_RE.test(cleanTab)) {
    throw Object.assign(new Error(`Invalid custom tab ID: ${tabId}`), { statusCode: 400 });
  }
  if (!payload.key) {
    throw Object.assign(new Error('Missing review key'), { statusCode: 400 });
  }
  if (payload.status && !VALID_STATUSES.has(payload.status)) {
    throw Object.assign(new Error(`Invalid status: ${payload.status}`), { statusCode: 400 });
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  if (!ledger.custom_reviews[cleanTab]) {
    ledger.custom_reviews[cleanTab] = {};
  }
  const existing = ledger.custom_reviews[cleanTab][payload.key] || {
    status: 'unreviewed' as ReviewStatus,
    tags: [],
    note: '',
    updated_at: now,
  };
  ledger.custom_reviews[cleanTab][payload.key] = {
    status: payload.status ?? existing.status,
    tags:
      payload.tags !== undefined
        ? Array.from(new Set(payload.tags.map((t) => t.trim()).filter(Boolean))).sort()
        : existing.tags,
    note: payload.note !== undefined ? String(payload.note) : existing.note,
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}
