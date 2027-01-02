import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  LEDGER_SIMPLE_SECTIONS,
  type LedgerSimpleSection,
} from '../src/shared/capabilities.ts';
import { hasWholeCaptureTask, isArchivedCaptureRel, type InboxItemSection } from '../src/shared/reviewQueue.ts';
import type {
  AgentFixMetadata,
  AssetItem,
  AssetModality,
  AssetProposal,
  AssetProposalOption,
  CaptureAnnotation,
  CaptureAnnotationShape,
  CaptureCropRect,
  CaptureReviewEntry,
  FeedbackCommitRef,
  FeedbackIntent,
  GeneralFeedbackNote,
  GeneralFeedbackReply,
  GeneralNoteScope,
  GeneralNoteSource,
  LastVerifyStatus,
  LevelPin,
  ProvenanceEntry,
  QueuePreferences,
  ReviewLedger,
  ReviewReply,
  ReviewStatus,
  SimpleReviewEntry,
  SystemCapabilities,
  VerifyTarget,
} from '../src/shared/types.ts';
import { validateVerifyTargetInput } from '../src/shared/verifyTarget.ts';
import {
  canonicalPath,
  readJsonOrQuarantine,
  withKeyedLock,
  writeFileAtomic,
  writeJsonAtomic,
} from './atomicFs.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveSafeFile } from './files.ts';
import { classifyModality, matchesAssetIgnore, normalizeAssetGroup, scanAssetsNode } from './nodeAssetScanner.ts';
import { upsertAssetProvenance } from './pipeline.ts';
import { assertSafeObjectKey, hasOwn, resolveContainedPath } from './security.ts';

const VALID_CUSTOM_TAB_RE = /^[a-z0-9][a-z0-9-_]{0,48}$/;
const MAX_PREVIOUS_NOTES = 20;
const MAX_NOTE_TEXT_LEN = 16_000;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function clampNoteText(raw: unknown): string {
  const s = String(raw ?? '');
  return s.length > MAX_NOTE_TEXT_LEN ? s.slice(0, MAX_NOTE_TEXT_LEN) : s;
}

let cachedCapabilities: SystemCapabilities | null = null;

function commandExists(cmd: string, args: string[] = ['--version']): boolean {
  try {
    const res = spawnSync(cmd, args, { stdio: 'ignore', timeout: 2000 });
    return !res.error && res.status === 0;
  } catch {
    return false;
  }
}

export function getSystemCapabilities(forceRefresh = false): SystemCapabilities {
  if (cachedCapabilities && !forceRefresh) return cachedCapabilities;
  const hasFfmpeg = commandExists('ffmpeg', ['-version']);
  const hasGit = commandExists('git');
  cachedCapabilities = {
    nodeVersion: process.version,
    hasFfmpeg,
    hasGit,
    scannerMode: 'node-builtin',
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

function archiveAgentFix(
  history: AgentFixMetadata[] | undefined,
  fix: AgentFixMetadata | undefined
): AgentFixMetadata[] | undefined {
  const prevList = Array.isArray(history) ? history.filter((h) => Boolean(h?.summary)) : [];
  if (!fix || !fix.summary?.trim()) {
    return prevList.length > 0 ? prevList : undefined;
  }
  const tail = prevList[prevList.length - 1];
  if (tail && tail.summary === fix.summary && tail.addressed_at === fix.addressed_at) {
    return prevList;
  }
  const next = [...prevList, fix];
  return next.slice(-10);
}

export interface LedgerStateCache {
  ledger: ReviewLedger;
  items: AssetItem[];
  waveformCache: Map<string, unknown>;
  ignoredAssetCount?: number;
  lastScanAtMs?: number;
  lastLedgerMtimeMs?: number;
  rescanInFlight?: Promise<{ ledger: ReviewLedger; items: AssetItem[]; ignoredCount: number; scanner: 'node-builtin' }> | null;
  rescanPending?: boolean;
}

export function defaultLedger(): ReviewLedger {
  return {
    version: 1,
    updated_at: new Date().toISOString(),
    tool_feedback: '',
    general_feedback: '',
    general_notes: [],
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

function normalizeLedgerObject(parsed: Partial<ReviewLedger> | null | undefined): ReviewLedger {
  const safe = isPlainRecord(parsed) ? (parsed as Partial<ReviewLedger>) : {};
  const mapOrEmpty = <T>(v: unknown): Record<string, T> =>
    isPlainRecord(v) ? (v as Record<string, T>) : {};
  return {
    version: safe.version ?? 1,
    updated_at: safe.updated_at || new Date().toISOString(),
    tool_feedback: typeof safe.tool_feedback === 'string' ? safe.tool_feedback : '',
    general_feedback: typeof safe.general_feedback === 'string' ? safe.general_feedback : '',
    general_notes: Array.isArray(safe.general_notes) ? safe.general_notes : [],
    ...(isPlainRecord(safe.last_verify) ? { last_verify: safe.last_verify as unknown as LastVerifyStatus } : {}),
    ...(isPlainRecord(safe.queue_preferences) &&
    safe.queue_preferences.playtest_after_fixes === true
      ? { queue_preferences: { playtest_after_fixes: true } }
      : {}),
    assets: mapOrEmpty(safe.assets),
    animation_reviews: mapOrEmpty(safe.animation_reviews),
    level_pins: Array.isArray(safe.level_pins) ? safe.level_pins : [],
    level_entity_reviews: mapOrEmpty(safe.level_entity_reviews),
    level_general_feedback: mapOrEmpty(safe.level_general_feedback),
    combat_reviews: mapOrEmpty(safe.combat_reviews),
    capture_reviews: mapOrEmpty(safe.capture_reviews),
    data_reviews: mapOrEmpty(safe.data_reviews),
    design_reviews: mapOrEmpty(safe.design_reviews),
    simulation_reviews: mapOrEmpty(safe.simulation_reviews),
    narrative_reviews: mapOrEmpty(safe.narrative_reviews),
    perf_reviews: mapOrEmpty(safe.perf_reviews),
    custom_reviews: mapOrEmpty(safe.custom_reviews),
  };
}

export function readLedgerSync(ledgerPath: string): ReviewLedger {
  if (!fs.existsSync(ledgerPath)) return defaultLedger();
  const parsed = readJsonOrQuarantine<Partial<ReviewLedger>>(
    ledgerPath,
    defaultLedger,
    'review_ledger.json'
  );
  return normalizeLedgerObject(parsed);
}

/**
 * Passive, side-effect-free ledger read for multi-project listings (never quarantines
 * or writes files on disk if a sibling project has a missing or malformed ledger).
 */
export function readLedgerReadOnlySync(ledgerPath: string): ReviewLedger {
  if (!fs.existsSync(ledgerPath)) return defaultLedger();
  try {
    const raw = fs.readFileSync(ledgerPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<ReviewLedger>;
    return normalizeLedgerObject(parsed);
  } catch {
    return defaultLedger();
  }
}

export function writeLedgerAtomic(ledgerPath: string, ledger: ReviewLedger): ReviewLedger {
  const sortedAssets: Record<string, Record<string, unknown>> = {};
  for (const k of Object.keys(ledger.assets || {}).sort()) {
    sortedAssets[k] = ledger.assets[k];
  }
  const next: ReviewLedger = {
    version: 1,
    updated_at: new Date().toISOString(),
    tool_feedback: String(ledger.tool_feedback || ''),
    general_feedback: String(ledger.general_feedback || ''),
    general_notes: Array.isArray(ledger.general_notes) ? ledger.general_notes : [],
    ...(ledger.last_verify ? { last_verify: ledger.last_verify } : {}),
    ...(ledger.queue_preferences?.playtest_after_fixes === true
      ? { queue_preferences: { playtest_after_fixes: true } }
      : {}),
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
  writeJsonAtomic(ledgerPath, next);
  return next;
}

export async function rescanAssets(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): Promise<{ ledger: ReviewLedger; items: AssetItem[]; ignoredCount: number; scanner: 'node-builtin' }> {
  if (cache.rescanInFlight) {
    cache.rescanPending = true;
    return cache.rescanInFlight;
  }

  const runLoop = async (): Promise<{
    ledger: ReviewLedger;
    items: AssetItem[];
    ignoredCount: number;
    scanner: 'node-builtin';
  }> => {
    let lastResult: {
      ledger: ReviewLedger;
      items: AssetItem[];
      ignoredCount: number;
      scanner: 'node-builtin';
    };
    do {
      cache.rescanPending = false;
      lastResult = await withKeyedLock(ctx.ledgerPath, () => {
        const out = scanAssetsNode(ctx);
        cache.ledger = out.ledger;
        cache.items = out.items;
        cache.ignoredAssetCount = out.ignoredCount;
        cache.lastScanAtMs = Date.now();
        try {
          cache.lastLedgerMtimeMs = fs.existsSync(ctx.ledgerPath)
            ? fs.statSync(ctx.ledgerPath).mtimeMs
            : undefined;
        } catch {
          cache.lastLedgerMtimeMs = undefined;
        }
        return {
          ledger: out.ledger,
          items: out.items,
          ignoredCount: out.ignoredCount,
          scanner: 'node-builtin' as const,
        };
      });
    } while (cache.rescanPending);
    return lastResult;
  };

  const promise = runLoop().finally(() => {
    cache.rescanInFlight = null;
  });
  cache.rescanInFlight = promise;
  return promise;
}

/**
 * Ensures `cache.items` and `cache.ledger` are never served out of sync with disk.
 * Fast-paths when the cache has already scanned and matches `docs/review_ledger.json`,
 * otherwise triggers a coalesced `rescanAssets`.
 */
export async function ensureFreshAssetsCache(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): Promise<{ ledger: ReviewLedger; items: AssetItem[]; ignoredCount: number }> {
  if (!cache.lastScanAtMs) {
    const out = await rescanAssets(ctx, cache);
    return { ledger: out.ledger, items: out.items, ignoredCount: out.ignoredCount };
  }

  const diskLedger = readLedgerSync(ctx.ledgerPath);
  const itemByKey = new Map<string, AssetItem>();
  for (const it of cache.items) {
    itemByKey.set(it.key, it);
  }

  let drifted = diskLedger.updated_at !== cache.ledger.updated_at;
  const ignorePatterns = ctx.config.assetsIgnore;
  for (const [key, raw] of Object.entries(diskLedger.assets || {})) {
    if (drifted) break;
    const rel = key.replace(/^assets\//, '');
    if (matchesAssetIgnore(rel, ignorePatterns, false)) continue;
    const cached = itemByKey.get(key);
    if (!cached) {
      // Only treat as drift if the file actually exists on disk (or is a staged proposal)
      const fullPath = path.join(ctx.assetsDir, rel);
      const hasProposal = Boolean(raw && typeof raw === 'object' && (raw as Record<string, unknown>).proposal);
      if (hasProposal || fs.existsSync(fullPath)) {
        drifted = true;
        break;
      }
      continue;
    }
    const diskStatus = (raw as Record<string, unknown> | undefined)?.status;
    if (typeof diskStatus === 'string' && diskStatus !== cached.status) {
      drifted = true;
      break;
    }
    const diskSha = (raw as Record<string, unknown> | undefined)?.sha256;
    if (typeof diskSha === 'string' && diskSha && cached.sha256 && diskSha !== cached.sha256) {
      drifted = true;
      break;
    }
  }

  if (drifted) {
    const out = await rescanAssets(ctx, cache);
    return { ledger: out.ledger, items: out.items, ignoredCount: out.ignoredCount };
  }

  cache.ledger = diskLedger;
  return {
    ledger: cache.ledger,
    items: cache.items,
    ignoredCount: cache.ignoredAssetCount || 0,
  };
}

export async function getWaveform(
  _ctx: ResolvedStudioContext,
  _cache: LedgerStateCache,
  filePath: string
): Promise<unknown> {
  fs.statSync(filePath);
  // Waveforms are decoded natively in-browser via Web Audio API (zero Python dependency).
  return { peaks: [], duration: 0, fallback: true };
}

export function recordLastVerify(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  status: LastVerifyStatus
): ReviewLedger {
  const ledger = readLedgerSync(ctx.ledgerPath);
  ledger.last_verify = status;
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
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
    group?: string | null;
    winner_candidate?: string | null;
  }
): ReviewLedger {
  const assetKey = assertSafeObjectKey(payload.key, 'asset key');
  if (payload.status && !VALID_STATUSES.has(payload.status)) {
    throw new Error(`Invalid status: ${payload.status}`);
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const prev = (hasOwn(ledger.assets, assetKey) && isPlainRecord(ledger.assets[assetKey])
    ? ledger.assets[assetKey]
    : {
        sha256: '',
        modality: 'visual',
        status: 'unreviewed',
        tags: [],
        note: '',
        target_tier: '',
        winner_candidate: null,
        previous_notes: [],
      }) as Record<string, unknown>;

  if (payload.status !== undefined) {
    prev.status = payload.status;
    if (payload.status !== 're-review') {
      const archivedFixes = archiveAgentFix(
        prev.previous_agent_fixes as AgentFixMetadata[] | undefined,
        prev.agent_fix as AgentFixMetadata | undefined
      );
      if (archivedFixes) prev.previous_agent_fixes = archivedFixes;
      delete prev.agent_fix;
    }
    if (payload.status === 'approved') {
      delete prev.proposal;
    }
  }
  if (payload.tags !== undefined) prev.tags = Array.from(new Set(payload.tags.map((t) => t.trim()).filter(Boolean))).sort();
  if (payload.note !== undefined) prev.note = clampNoteText(payload.note);
  if (payload.target_tier !== undefined) prev.target_tier = String(payload.target_tier);
  if (payload.group !== undefined) {
    const nextGroup = normalizeAssetGroup(payload.group);
    if (nextGroup) prev.group = nextGroup;
    else delete prev.group;
  }
  if (payload.winner_candidate !== undefined) prev.winner_candidate = payload.winner_candidate || null;
  prev.updated_at = now;
  ledger.assets[assetKey] = prev;

  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  for (const item of cache.items) {
    if (item.key === assetKey) {
      item.status = prev.status as ReviewStatus;
      item.tags = prev.tags as string[];
      item.note = prev.note as string;
      item.target_tier = prev.target_tier as string;
      if (payload.group !== undefined) {
        item.group = normalizeAssetGroup(prev.group);
      }
      if (payload.status === 'approved') {
        item.proposal = null;
      }
      item.winner_candidate = (prev.winner_candidate as string | null) ?? null;
      item.updated_at = now;
    }
  }
  return saved;
}

const MAX_BATCH_ASSET_STATUS_KEYS = 200;

export function batchUpdateAssetStatus(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: { keys: string[]; status: ReviewStatus }
): { ledger: ReviewLedger; updatedKeys: string[] } {
  if (!Array.isArray(payload.keys) || payload.keys.length === 0) {
    throw Object.assign(new Error('Expected non-empty keys array'), { statusCode: 400 });
  }
  if (payload.keys.length > MAX_BATCH_ASSET_STATUS_KEYS) {
    throw Object.assign(
      new Error(`Batch update exceeds limit of ${MAX_BATCH_ASSET_STATUS_KEYS} assets`),
      { statusCode: 400 }
    );
  }
  if (!VALID_STATUSES.has(payload.status)) {
    throw Object.assign(new Error(`Invalid status: ${String(payload.status)}`), { statusCode: 400 });
  }

  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const uniqueKeys = Array.from(
    new Set(payload.keys.map((k) => String(k || '').trim()).filter(Boolean))
  );
  const updatedKeys: string[] = [];
  const keySet = new Set<string>();

  for (const key of uniqueKeys) {
    assertSafeObjectKey(key, 'asset key');
    const existing =
      hasOwn(ledger.assets, key) && isPlainRecord(ledger.assets[key])
        ? ledger.assets[key]
        : undefined;
    if (!existing) continue;
    existing.status = payload.status;
    if (payload.status !== 're-review') {
      const archivedFixes = archiveAgentFix(
        existing.previous_agent_fixes as AgentFixMetadata[] | undefined,
        existing.agent_fix as AgentFixMetadata | undefined
      );
      if (archivedFixes) existing.previous_agent_fixes = archivedFixes;
      delete existing.agent_fix;
    }
    if (payload.status === 'approved') {
      delete existing.proposal;
    }
    existing.updated_at = now;
    updatedKeys.push(key);
    keySet.add(key);
  }

  if (updatedKeys.length === 0) {
    return { ledger, updatedKeys: [] };
  }

  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  for (const item of cache.items) {
    if (!keySet.has(item.key)) continue;
    item.status = payload.status;
    if (payload.status === 'approved') {
      item.proposal = null;
    }
    item.updated_at = now;
  }
  return { ledger: saved, updatedKeys };
}

export interface AssetGroupSummaryItem {
  name: string;
  count: number;
  modalities: AssetModality[];
  reReviewCount: number;
  openCount: number;
}

export function listAssetGroups(items: AssetItem[]): {
  groups: AssetGroupSummaryItem[];
  ungroupedCount: number;
} {
  const byName = new Map<
    string,
    { count: number; modalities: Set<AssetModality>; reReviewCount: number; openCount: number }
  >();
  let ungroupedCount = 0;

  for (const it of items) {
    const grp = normalizeAssetGroup(it.group);
    if (!grp) {
      ungroupedCount++;
      continue;
    }
    let rec = byName.get(grp);
    if (!rec) {
      rec = { count: 0, modalities: new Set(), reReviewCount: 0, openCount: 0 };
      byName.set(grp, rec);
    }
    rec.count++;
    rec.modalities.add(it.modality);
    if (it.status === 're-review') rec.reReviewCount++;
    else if (it.status === 'edit' || it.status === 'redo') rec.openCount++;
  }

  const groups: AssetGroupSummaryItem[] = Array.from(byName.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, rec]) => ({
      name,
      count: rec.count,
      modalities: Array.from(rec.modalities).sort() as AssetModality[],
      reReviewCount: rec.reReviewCount,
      openCount: rec.openCount,
    }));

  return { groups, ungroupedCount };
}

export type ManageAssetGroupsPayload =
  | { action: 'assign'; keys: string[]; group: string | null }
  | { action: 'rename'; fromGroup: string; toGroup: string }
  | { action: 'ungroup'; group: string };

function normalizeAssetLedgerKey(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || cleaned.split('/').some((seg) => seg === '..' || seg === '.')) {
    throw Object.assign(new Error(`Invalid asset key: '${raw}'`), { statusCode: 400 });
  }
  return cleaned.startsWith('assets/') ? cleaned : `assets/${cleaned}`;
}

export function manageAssetGroups(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: ManageAssetGroupsPayload
): {
  ledger: ReviewLedger;
  items: AssetItem[];
  groups: AssetGroupSummaryItem[];
  ungroupedCount: number;
  updatedKeys: string[];
} {
  let ledger = readLedgerSync(ctx.ledgerPath);
  if (cache.items.length === 0) {
    const scanned = scanAssetsNode(ctx);
    ledger = scanned.ledger;
    cache.ledger = scanned.ledger;
    cache.items = scanned.items;
  }

  const now = new Date().toISOString();
  const updatedKeys: string[] = [];

  if (payload.action === 'assign') {
    const rawKeys = Array.isArray(payload.keys) ? payload.keys : [];
    const normalizedKeys = Array.from(new Set(rawKeys.map(normalizeAssetLedgerKey)));
    if (normalizedKeys.length === 0) {
      throw Object.assign(new Error('Missing asset keys to assign'), { statusCode: 400 });
    }

    // Auto-scan if any requested key exists on disk under assets/ but is not yet in ledger
    const missingFromLedger = normalizedKeys.some((k) => !(k in ledger.assets));
    if (missingFromLedger) {
      const scanned = scanAssetsNode(ctx);
      ledger = scanned.ledger;
      cache.ledger = scanned.ledger;
      cache.items = scanned.items;
    }

    for (const k of normalizedKeys) {
      if (!(k in ledger.assets)) {
        throw Object.assign(new Error(`Asset key not found in ledger: ${k}`), { statusCode: 404 });
      }
    }

    const nextGroup = normalizeAssetGroup(payload.group);
    for (const k of normalizedKeys) {
      const entry = ledger.assets[k];
      if (nextGroup) entry.group = nextGroup;
      else delete entry.group;
      entry.updated_at = now;
      updatedKeys.push(k);
    }

    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    const keySet = new Set(updatedKeys);
    for (const item of cache.items) {
      if (keySet.has(item.key)) {
        item.group = nextGroup;
        item.updated_at = now;
      }
    }
    const summary = listAssetGroups(cache.items);
    return { ledger: saved, items: cache.items, ...summary, updatedKeys };
  }

  if (payload.action === 'rename') {
    const fromNorm = normalizeAssetGroup(payload.fromGroup);
    const toNorm = normalizeAssetGroup(payload.toGroup);
    if (!fromNorm || !toNorm) {
      throw Object.assign(new Error('Both fromGroup and toGroup are required'), { statusCode: 400 });
    }
    for (const [k, entry] of Object.entries(ledger.assets || {})) {
      if (normalizeAssetGroup(entry?.group) === fromNorm) {
        entry.group = toNorm;
        entry.updated_at = now;
        updatedKeys.push(k);
      }
    }
    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    const keySet = new Set(updatedKeys);
    for (const item of cache.items) {
      if (keySet.has(item.key)) {
        item.group = toNorm;
        item.updated_at = now;
      }
    }
    const summary = listAssetGroups(cache.items);
    return { ledger: saved, items: cache.items, ...summary, updatedKeys };
  }

  if (payload.action === 'ungroup') {
    const targetNorm = normalizeAssetGroup(payload.group);
    if (!targetNorm) {
      throw Object.assign(new Error('Missing group name to ungroup'), { statusCode: 400 });
    }
    for (const [k, entry] of Object.entries(ledger.assets || {})) {
      if (normalizeAssetGroup(entry?.group) === targetNorm) {
        delete entry.group;
        entry.updated_at = now;
        updatedKeys.push(k);
      }
    }
    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    const keySet = new Set(updatedKeys);
    for (const item of cache.items) {
      if (keySet.has(item.key)) {
        item.group = null;
        item.updated_at = now;
      }
    }
    const summary = listAssetGroups(cache.items);
    return { ledger: saved, items: cache.items, ...summary, updatedKeys };
  }

  throw Object.assign(new Error('Unsupported group action (expected assign | rename | ungroup)'), {
    statusCode: 400,
  });
}

export function updateSectionVerdict(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  section: LedgerSimpleSection,
  payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }
): ReviewLedger {
  const key = assertSafeObjectKey(payload.key, 'review key');
  if (payload.status && !VALID_STATUSES.has(payload.status)) {
    throw Object.assign(new Error(`Invalid status: ${payload.status}`), { statusCode: 400 });
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const existing =
    hasOwn(ledger[section], key) && isPlainRecord(ledger[section][key])
      ? ledger[section][key]
      : {
          status: 'unreviewed' as ReviewStatus,
          tags: [],
          note: '',
          updated_at: now,
        };
  const nextStatus: ReviewStatus = payload.status ?? existing.status;
  const keepAgentFix = nextStatus === 're-review' && existing.agent_fix ? { agent_fix: existing.agent_fix } : {};
  const prevFixes =
    nextStatus !== 're-review' && existing.agent_fix
      ? archiveAgentFix(existing.previous_agent_fixes, existing.agent_fix)
      : existing.previous_agent_fixes;
  ledger[section][key] = {
    status: nextStatus,
    ...(existing.source ? { source: existing.source } : {}),
    tags: payload.tags !== undefined ? Array.from(new Set(payload.tags.filter(Boolean))).sort() : existing.tags,
    note: payload.note !== undefined ? clampNoteText(payload.note) : existing.note,
    ...keepAgentFix,
    ...(prevFixes?.length ? { previous_agent_fixes: prevFixes } : {}),
    ...(existing.replies?.length ? { replies: existing.replies } : {}),
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function deleteSectionVerdict(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  section: LedgerSimpleSection,
  key: string
): ReviewLedger {
  const safeKey = assertSafeObjectKey(key, 'review key');
  const ledger = readLedgerSync(ctx.ledgerPath);
  if (hasOwn(ledger[section], safeKey)) {
    delete ledger[section][safeKey];
    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    return saved;
  }
  return ledger;
}

export function renameSectionReviewKey(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  section: LedgerSimpleSection,
  fromKey: string,
  toKey: string
): ReviewLedger {
  const src = String(fromKey || '').trim();
  const dst = String(toKey || '').trim();
  if (!src || !dst || src === dst) {
    return readLedgerSync(ctx.ledgerPath);
  }
  assertSafeObjectKey(src, 'review key');
  assertSafeObjectKey(dst, 'review key');
  const ledger = readLedgerSync(ctx.ledgerPath);
  if (!hasOwn(ledger[section], src)) {
    return ledger;
  }
  const entry = ledger[section][src];
  delete ledger[section][src];
  ledger[section][dst] = {
    ...entry,
    updated_at: new Date().toISOString(),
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
  const id = pin.id || `pin_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const idx = ledger.level_pins.findIndex((p) => p.id === id);
  const prevPin = idx >= 0 ? ledger.level_pins[idx] : null;
  const nextStatus = pin.status || 'open';
  const noteChanged = pin.note !== undefined && prevPin !== null && String(pin.note) !== prevPin.note;
  const keepAgentFix =
    nextStatus === 'open' && !noteChanged && prevPin?.agent_fix ? { agent_fix: prevPin.agent_fix } : {};
  const prevPinFixes =
    (nextStatus !== 'open' || noteChanged) && prevPin?.agent_fix
      ? archiveAgentFix(prevPin.previous_agent_fixes, prevPin.agent_fix)
      : prevPin?.previous_agent_fixes;
  const nextPin: LevelPin = {
    id,
    level: pin.level,
    room_id: pin.room_id || 'unknown',
    x: Math.round(pin.x * 10) / 10,
    y: Math.round(pin.y * 10) / 10,
    ...(typeof pin.z === 'number' ? { z: pin.z } : typeof prevPin?.z === 'number' ? { z: prevPin.z } : {}),
    elevation: pin.elevation ?? 0,
    status: nextStatus,
    category: pin.category || 'layout',
    note: pin.note || '',
    ...keepAgentFix,
    ...(prevPinFixes?.length ? { previous_agent_fixes: prevPinFixes } : {}),
    ...(prevPin?.replies?.length ? { replies: prevPin.replies } : {}),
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
  const safeLevelId = assertSafeObjectKey(levelId, 'levelId');
  const ledger = readLedgerSync(ctx.ledgerPath);
  ledger.level_general_feedback[safeLevelId] = clampNoteText(text);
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

function normalizeFeedbackIntent(raw: unknown): FeedbackIntent | undefined {
  if (raw === 'discuss') return 'discuss';
  if (raw === 'implement') return 'implement';
  return undefined;
}

export function updateCaptureReview(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: {
    rel: string;
    status?: ReviewStatus | 'open' | 'resolved';
    tags?: string[];
    note?: string;
    intent?: FeedbackIntent;
  }
): ReviewLedger {
  const rel = assertSafeObjectKey(payload.rel, 'capture rel');
  const normalizedStatus: ReviewStatus | undefined =
    payload.status === 'open'
      ? 'edit'
      : payload.status === 'resolved'
        ? 'approved'
        : payload.status;
  if (normalizedStatus && !VALID_STATUSES.has(normalizedStatus)) {
    throw new Error(`Invalid status: ${payload.status}`);
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const existing =
    hasOwn(ledger.capture_reviews, rel) && isPlainRecord(ledger.capture_reviews[rel])
      ? ledger.capture_reviews[rel]
      : defaultCaptureReview(now);
  const nextTags =
    payload.tags !== undefined
      ? Array.from(new Set(payload.tags.map((t) => t.trim()).filter(Boolean))).sort()
      : existing.tags || [];
  const nextNote = payload.note !== undefined ? clampNoteText(payload.note) : existing.note || '';

  let nextStatus: ReviewStatus = normalizedStatus ?? existing.status;
  if (normalizedStatus === undefined && payload.note !== undefined) {
    if (nextNote.trim() && existing.status === 'unreviewed') {
      nextStatus = 'edit';
    } else if (
      !nextNote.trim() &&
      existing.note?.trim() &&
      existing.status === 'edit' &&
      nextTags.length === 0
    ) {
      nextStatus = 'unreviewed';
    }
  }

  const keepAgentFix =
    nextStatus === 're-review' && existing.agent_fix ? { agent_fix: existing.agent_fix } : {};
  const prevFixes =
    nextStatus !== 're-review' && existing.agent_fix
      ? archiveAgentFix(existing.previous_agent_fixes, existing.agent_fix)
      : existing.previous_agent_fixes;

  const parsedIntent = normalizeFeedbackIntent(payload.intent);
  const nextIntent: FeedbackIntent | undefined =
    nextStatus === 'unreviewed' &&
    !nextNote.trim() &&
    nextTags.length === 0 &&
    parsedIntent === undefined
      ? undefined
      : parsedIntent !== undefined
        ? parsedIntent === 'discuss'
          ? 'discuss'
          : undefined
        : existing.intent === 'discuss'
          ? 'discuss'
          : undefined;

  ledger.capture_reviews[rel] = {
    status: nextStatus,
    tags: nextTags,
    note: nextNote,
    ...(nextIntent === 'discuss' ? { intent: 'discuss' as const } : {}),
    annotations: Array.isArray(existing.annotations) ? existing.annotations : [],
    ...(existing.overview_image ? { overview_image: existing.overview_image } : {}),
    ...keepAgentFix,
    ...(prevFixes?.length ? { previous_agent_fixes: prevFixes } : {}),
    ...(existing.replies?.length ? { replies: existing.replies } : {}),
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

function sanitizeAnnotationShape(raw: unknown): CaptureAnnotationShape | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const c01 = (v: unknown) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(1, Math.round(n * 10000) / 10000));
  };
  if (obj.kind === 'rect') return { kind: 'rect' };
  if (obj.kind === 'ellipse') {
    return {
      kind: 'ellipse',
      cx: c01(obj.cx),
      cy: c01(obj.cy),
      rx: Math.max(0.005, c01(obj.rx)),
      ry: Math.max(0.005, c01(obj.ry)),
    };
  }
  if (obj.kind === 'arrow') {
    return {
      kind: 'arrow',
      x1: c01(obj.x1),
      y1: c01(obj.y1),
      x2: c01(obj.x2),
      y2: c01(obj.y2),
    };
  }
  if (obj.kind === 'pin') {
    return { kind: 'pin', x: c01(obj.x), y: c01(obj.y) };
  }
  if (obj.kind === 'freehand' && Array.isArray(obj.points)) {
    const pts: Array<[number, number]> = [];
    for (const p of obj.points.slice(0, 400)) {
      if (Array.isArray(p) && p.length >= 2) {
        pts.push([c01(p[0]), c01(p[1])]);
      }
    }
    return pts.length > 0 ? { kind: 'freehand', points: pts } : undefined;
  }
  return undefined;
}

function sanitizeRefImages(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = Array.from(
    new Set(
      raw
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim())
        .filter((s) => s.startsWith('_refs/') && !s.includes('..') && !s.includes('\\'))
    )
  ).slice(0, 4);
  return out.length > 0 ? out : undefined;
}

function sanitizeWorldPos3d(raw: unknown): [number, number, number] | null | undefined {
  if (raw === null) return null;
  if (!Array.isArray(raw) || raw.length < 3) return undefined;
  const nums: [number, number, number] = [Number(raw[0]), Number(raw[1]), Number(raw[2])];
  if (!nums.every(Number.isFinite)) return undefined;
  return [
    Math.round(nums[0] * 100) / 100,
    Math.round(nums[1] * 100) / 100,
    Math.round(nums[2] * 100) / 100,
  ];
}

function sanitizeUiHits(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = Array.from(
    new Set(raw.filter((s): s is string => typeof s === 'string').map((s) => s.trim().slice(0, 140)).filter(Boolean))
  ).slice(0, 6);
  return out.length > 0 ? out : undefined;
}

export function setCaptureOverviewImage(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rel: string,
  overviewRel: string
): ReviewLedger {
  const safeRel = assertSafeObjectKey(rel, 'capture rel');
  if (!overviewRel.startsWith('_crops/') || overviewRel.includes('..')) {
    throw new Error('Invalid overview_image path');
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const existing =
    hasOwn(ledger.capture_reviews, safeRel) && isPlainRecord(ledger.capture_reviews[safeRel])
      ? ledger.capture_reviews[safeRel]
      : defaultCaptureReview(now);
  ledger.capture_reviews[safeRel] = {
    ...existing,
    overview_image: overviewRel,
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function bulkUpdateCaptureStatus(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rels: string[],
  status: ReviewStatus | 'open' | 'resolved'
): ReviewLedger {
  const normalizedStatus: ReviewStatus =
    status === 'open' ? 'edit' : status === 'resolved' ? 'approved' : status;
  if (!VALID_STATUSES.has(normalizedStatus)) {
    throw new Error(`Invalid status: ${status}`);
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  let changed = false;
  for (const rawRel of Array.from(new Set(rels.map((r) => r.trim()).filter(Boolean)))) {
    const safeRel = assertSafeObjectKey(rawRel, 'capture rel');
    const existing =
      hasOwn(ledger.capture_reviews, safeRel) && isPlainRecord(ledger.capture_reviews[safeRel])
        ? ledger.capture_reviews[safeRel]
        : defaultCaptureReview(now);
    const nextAnns =
      normalizedStatus === 'approved'
        ? (existing.annotations || []).map((a) =>
            a.status === 'resolved' ? a : { ...a, status: 'resolved' as const, updated_at: now }
          )
        : existing.annotations || [];
    ledger.capture_reviews[safeRel] = {
      ...existing,
      status: normalizedStatus,
      annotations: nextAnns,
      updated_at: now,
    };
    changed = true;
  }
  if (!changed) return ledger;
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
    clearAgentFix?: boolean;
  }
): { ledger: ReviewLedger; annotation: CaptureAnnotation } {
  const rel = assertSafeObjectKey(payload.rel, 'capture rel');
  if (!payload.annotation?.crop) throw new Error('Missing annotation crop rect');
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const existing =
    hasOwn(ledger.capture_reviews, rel) && isPlainRecord(ledger.capture_reviews[rel])
      ? ledger.capture_reviews[rel]
      : defaultCaptureReview(now);
  const list = Array.isArray(existing.annotations) ? [...existing.annotations] : [];
  const annIn = payload.annotation;
  const id =
    annIn.id && /^[a-zA-Z0-9_-]+$/.test(annIn.id)
      ? annIn.id
      : `cann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const idx = list.findIndex((a) => a.id === id);
  const prev = idx >= 0 ? list[idx] : null;
  const nextStatus: 'open' | 'resolved' = annIn.status ?? prev?.status ?? 'open';
  const shouldClearFix = Boolean(payload.clearAgentFix) || nextStatus === 'resolved';
  const keptAgentFix = !shouldClearFix && prev?.agent_fix ? prev.agent_fix : undefined;
  const prevFixes =
    shouldClearFix && prev?.agent_fix
      ? archiveAgentFix(prev.previous_agent_fixes, prev.agent_fix)
      : prev?.previous_agent_fixes;
  const nextShape =
    annIn.shape !== undefined ? sanitizeAnnotationShape(annIn.shape) : prev?.shape;
  const nextRefs =
    annIn.reference_images !== undefined
      ? sanitizeRefImages(annIn.reference_images)
      : prev?.reference_images;
  const nextWorld3d =
    annIn.world_pos_3d !== undefined
      ? sanitizeWorldPos3d(annIn.world_pos_3d)
      : prev?.world_pos_3d;
  const nextUiHits =
    annIn.ui_hits !== undefined ? sanitizeUiHits(annIn.ui_hits) : prev?.ui_hits;
  const parsedAnnIntent = normalizeFeedbackIntent(annIn.intent);
  const nextAnnIntent: FeedbackIntent | undefined =
    parsedAnnIntent !== undefined
      ? parsedAnnIntent === 'discuss'
        ? 'discuss'
        : undefined
      : prev?.intent === 'discuss'
        ? 'discuss'
        : undefined;
  const nextAnn: CaptureAnnotation = {
    id,
    label: annIn.label ?? prev?.label ?? `#${list.length + 1}`,
    crop: sanitizeCrop(annIn.crop),
    ...(nextShape ? { shape: nextShape } : {}),
    crop_image: annIn.crop_image !== undefined ? annIn.crop_image : prev?.crop_image,
    ...(nextRefs?.length ? { reference_images: nextRefs } : {}),
    ...(typeof annIn.timestamp_sec === 'number' && Number.isFinite(annIn.timestamp_sec)
      ? { timestamp_sec: Math.max(0, Math.round(annIn.timestamp_sec * 100) / 100) }
      : typeof prev?.timestamp_sec === 'number'
        ? { timestamp_sec: prev.timestamp_sec }
        : {}),
    category: annIn.category ?? prev?.category ?? 'visual',
    tags:
      annIn.tags !== undefined
        ? Array.from(new Set(annIn.tags.map((t) => t.trim()).filter(Boolean))).sort()
        : prev?.tags || [],
    note: annIn.note !== undefined ? clampNoteText(annIn.note) : prev?.note || '',
    ...(nextAnnIntent === 'discuss' ? { intent: 'discuss' as const } : {}),
    status: nextStatus,
    world_pos: annIn.world_pos !== undefined ? annIn.world_pos : (prev?.world_pos ?? null),
    ...(nextWorld3d !== undefined ? { world_pos_3d: nextWorld3d } : {}),
    ...(nextUiHits?.length ? { ui_hits: nextUiHits } : {}),
    nearby_entities:
      annIn.nearby_entities !== undefined ? annIn.nearby_entities : (prev?.nearby_entities || []),
    linked_pin_id:
      annIn.linked_pin_id !== undefined ? annIn.linked_pin_id : (prev?.linked_pin_id ?? null),
    ...(keptAgentFix ? { agent_fix: keptAgentFix } : {}),
    ...(prevFixes?.length ? { previous_agent_fixes: prevFixes } : {}),
    ...(prev?.replies?.length ? { replies: prev.replies } : {}),
    updated_at: now,
  };
  if (idx >= 0) {
    list[idx] = nextAnn;
  } else {
    list.push(nextAnn);
  }
  // Crop annotations own their own open/resolved lifecycle; never mutate whole-screenshot status.
  ledger.capture_reviews[rel] = {
    ...existing,
    annotations: list,
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return { ledger: saved, annotation: nextAnn };
}

export function restoreCaptureState(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: {
    rel: string;
    annotationId?: string;
    whole?: {
      status: ReviewStatus;
      tags?: string[];
      note?: string;
      intent?: FeedbackIntent;
      agent_fix?: AgentFixMetadata | null;
      previous_agent_fixes?: AgentFixMetadata[];
      replies?: ReviewReply[];
    };
    annotation?: Omit<Partial<CaptureAnnotation>, 'agent_fix'> & {
      status: 'open' | 'resolved';
      agent_fix?: AgentFixMetadata | null;
      previous_agent_fixes?: AgentFixMetadata[];
      replies?: ReviewReply[];
    };
  }
): ReviewLedger {
  const rel = assertSafeObjectKey(payload.rel, 'capture rel');
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const existing =
    hasOwn(ledger.capture_reviews, rel) && isPlainRecord(ledger.capture_reviews[rel])
      ? ledger.capture_reviews[rel]
      : defaultCaptureReview(now);

  if (payload.annotationId && payload.annotation) {
    const list = Array.isArray(existing.annotations) ? [...existing.annotations] : [];
    const idx = list.findIndex((a) => a.id === payload.annotationId);
    if (idx >= 0) {
      const prev = list[idx];
      const nextAnn: CaptureAnnotation = {
        ...prev,
        ...(payload.annotation.category !== undefined ? { category: payload.annotation.category } : {}),
        ...(payload.annotation.tags !== undefined ? { tags: payload.annotation.tags } : {}),
        ...(payload.annotation.note !== undefined ? { note: payload.annotation.note } : {}),
        status: payload.annotation.status,
        updated_at: now,
      };
      if (payload.annotation.intent === 'discuss') {
        nextAnn.intent = 'discuss';
      } else if ('intent' in payload.annotation) {
        delete nextAnn.intent;
      }
      if (payload.annotation.agent_fix) {
        nextAnn.agent_fix = payload.annotation.agent_fix;
      } else {
        delete nextAnn.agent_fix;
      }
      if (payload.annotation.previous_agent_fixes?.length) {
        nextAnn.previous_agent_fixes = payload.annotation.previous_agent_fixes;
      } else {
        delete nextAnn.previous_agent_fixes;
      }
      if (payload.annotation.replies !== undefined) {
        if (payload.annotation.replies.length > 0) {
          nextAnn.replies = payload.annotation.replies;
        } else {
          delete nextAnn.replies;
        }
      }
      list[idx] = nextAnn;
      ledger.capture_reviews[payload.rel] = {
        ...existing,
        annotations: list,
        updated_at: now,
      };
    }
  } else if (payload.whole) {
    if (!VALID_STATUSES.has(payload.whole.status)) {
      throw new Error(`Invalid status: ${payload.whole.status}`);
    }
    const nextReplies =
      payload.whole.replies !== undefined ? payload.whole.replies : existing.replies;
    const nextWholeIntent: FeedbackIntent | undefined =
      payload.whole.intent !== undefined
        ? payload.whole.intent === 'discuss'
          ? 'discuss'
          : undefined
        : existing.intent === 'discuss'
          ? 'discuss'
          : undefined;
    ledger.capture_reviews[payload.rel] = {
      status: payload.whole.status,
      tags: payload.whole.tags !== undefined ? payload.whole.tags : existing.tags || [],
      note: payload.whole.note !== undefined ? payload.whole.note : existing.note || '',
      ...(nextWholeIntent === 'discuss' ? { intent: 'discuss' as const } : {}),
      annotations: Array.isArray(existing.annotations) ? existing.annotations : [],
      ...(existing.overview_image ? { overview_image: existing.overview_image } : {}),
      ...(payload.whole.agent_fix ? { agent_fix: payload.whole.agent_fix } : {}),
      ...(payload.whole.previous_agent_fixes?.length
        ? { previous_agent_fixes: payload.whole.previous_agent_fixes }
        : {}),
      ...(nextReplies?.length ? { replies: nextReplies } : {}),
      updated_at: now,
    };
  }

  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

export function deleteCaptureAnnotation(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rel: string,
  annotationId: string
): { ledger: ReviewLedger; removedCropImage?: string; removedReferenceImages: string[] } {
  const safeRel = assertSafeObjectKey(rel, 'capture rel');
  const ledger = readLedgerSync(ctx.ledgerPath);
  const existing =
    hasOwn(ledger.capture_reviews, safeRel) && isPlainRecord(ledger.capture_reviews[safeRel])
      ? ledger.capture_reviews[safeRel]
      : undefined;
  if (!existing) return { ledger, removedReferenceImages: [] };
  let removedCropImage: string | undefined;
  const removedReferenceImages: string[] = [];
  const remaining = (existing.annotations || []).filter((a) => {
    if (a.id === annotationId) {
      removedCropImage = a.crop_image;
      for (const refRel of a.reference_images || []) removedReferenceImages.push(refRel);
      return false;
    }
    return true;
  });
  const shouldResetLegacyEdit =
    remaining.length === 0 &&
    existing.status === 'edit' &&
    !existing.note?.trim() &&
    !(existing.tags && existing.tags.length > 0);
  ledger.capture_reviews[safeRel] = {
    ...existing,
    status: shouldResetLegacyEdit ? 'unreviewed' : existing.status,
    annotations: remaining,
    updated_at: new Date().toISOString(),
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return { ledger: saved, removedCropImage, removedReferenceImages };
}

export function removeCaptureReview(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rel: string
): ReviewLedger {
  const safeRel = assertSafeObjectKey(rel, 'capture rel');
  const ledger = readLedgerSync(ctx.ledgerPath);
  if (hasOwn(ledger.capture_reviews, safeRel)) {
    delete ledger.capture_reviews[safeRel];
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
  const key = assertSafeObjectKey(payload.key, 'review key');
  if (payload.status && !VALID_STATUSES.has(payload.status)) {
    throw Object.assign(new Error(`Invalid status: ${payload.status}`), { statusCode: 400 });
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  if (!hasOwn(ledger.custom_reviews, cleanTab) || !isPlainRecord(ledger.custom_reviews[cleanTab])) {
    ledger.custom_reviews[cleanTab] = {};
  }
  const existing =
    hasOwn(ledger.custom_reviews[cleanTab], key) && isPlainRecord(ledger.custom_reviews[cleanTab][key])
      ? ledger.custom_reviews[cleanTab][key]
      : {
          status: 'unreviewed' as ReviewStatus,
          tags: [],
          note: '',
          updated_at: now,
        };
  const nextStatus: ReviewStatus = payload.status ?? existing.status;
  const keepAgentFix = nextStatus === 're-review' && existing.agent_fix ? { agent_fix: existing.agent_fix } : {};
  const prevFixes =
    nextStatus !== 're-review' && existing.agent_fix
      ? archiveAgentFix(existing.previous_agent_fixes, existing.agent_fix)
      : existing.previous_agent_fixes;
  ledger.custom_reviews[cleanTab][key] = {
    status: nextStatus,
    ...(existing.source ? { source: existing.source } : {}),
    tags:
      payload.tags !== undefined
        ? Array.from(new Set(payload.tags.map((t) => t.trim()).filter(Boolean))).sort()
        : existing.tags,
    note: payload.note !== undefined ? clampNoteText(payload.note) : existing.note,
    ...keepAgentFix,
    ...(prevFixes?.length ? { previous_agent_fixes: prevFixes } : {}),
    ...(existing.replies?.length ? { replies: existing.replies } : {}),
    updated_at: now,
  };
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return saved;
}

const VALID_GENERAL_SCOPES = new Set<GeneralNoteScope>(['game', 'level', 'studio']);
const VALID_GENERAL_NOTE_STATUSES = new Set<GeneralFeedbackNote['status']>(['open', 're-review', 'approved']);

export function updateQueuePreferences(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  patch: Partial<QueuePreferences>
): { ledger: ReviewLedger; queue_preferences: QueuePreferences } {
  const ledger = readLedgerSync(ctx.ledgerPath);
  const playtest =
    typeof patch.playtest_after_fixes === 'boolean'
      ? patch.playtest_after_fixes
      : Boolean(ledger.queue_preferences?.playtest_after_fixes);
  if (playtest) {
    ledger.queue_preferences = { playtest_after_fixes: true };
  } else {
    delete ledger.queue_preferences;
  }
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return {
    ledger: saved,
    queue_preferences: { playtest_after_fixes: playtest },
  };
}

export function upsertGeneralNote(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: {
    id?: string;
    scope?: GeneralNoteScope;
    source?: GeneralNoteSource;
    level_id?: string;
    category?: string;
    note?: string;
    intent?: FeedbackIntent;
    status?: GeneralFeedbackNote['status'];
    replyText?: string;
    commit?: FeedbackCommitRef | null;
  }
): { ledger: ReviewLedger; note: GeneralFeedbackNote } {
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const list = Array.isArray(ledger.general_notes) ? [...ledger.general_notes] : [];
  const rawId = typeof payload.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(payload.id) ? payload.id : '';
  const id = rawId || `gnote_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const idx = list.findIndex((n) => n.id === id);
  const prev = idx >= 0 ? list[idx] : null;

  const text = payload.note !== undefined ? String(payload.note).trim() : (prev?.note || '').trim();
  if (!text) {
    throw Object.assign(new Error('General feedback note cannot be empty'), { statusCode: 400 });
  }
  const scope: GeneralNoteScope =
    payload.scope && VALID_GENERAL_SCOPES.has(payload.scope) ? payload.scope : prev?.scope || 'game';
  const cleanReply = typeof payload.replyText === 'string' ? payload.replyText.trim() : '';
  const status: GeneralFeedbackNote['status'] = cleanReply
    ? 'open'
    : payload.status && VALID_GENERAL_NOTE_STATUSES.has(payload.status)
      ? payload.status
      : prev?.status || 'open';
  const category =
    typeof payload.category === 'string' && payload.category.trim()
      ? payload.category.trim().slice(0, 48)
      : prev?.category || 'Gameplay';
  const levelId =
    scope === 'level'
      ? (typeof payload.level_id === 'string' && payload.level_id.trim()
          ? payload.level_id.trim()
          : prev?.level_id)
      : undefined;

  const keepAgentFix = status === 're-review' && prev?.agent_fix ? prev.agent_fix : undefined;
  const prevFixes =
    status !== 're-review' && prev?.agent_fix
      ? archiveAgentFix(prev.previous_agent_fixes, prev.agent_fix)
      : prev?.previous_agent_fixes;

  const prevReplies: GeneralFeedbackReply[] = Array.isArray(prev?.replies) ? [...prev.replies] : [];
  if (cleanReply) {
    prevReplies.push({
      id: `grep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      author: 'human',
      text: clampNoteText(cleanReply),
      at: now,
    });
    if (prevReplies.length > 50) {
      prevReplies.splice(0, prevReplies.length - 50);
    }
  }

  const nextCommit =
    payload.commit === null
      ? undefined
      : payload.commit && payload.commit.sha
        ? payload.commit
        : prev?.commit;

  const createdAt = prev?.created_at || prev?.updated_at || now;
  const approvedAt =
    status === 'approved'
      ? prev?.approved_at || now
      : undefined;

  const source: GeneralNoteSource | undefined =
    prev?.source || (payload.source === 'agent' || payload.source === 'human' ? payload.source : undefined);
  const parsedIntent = normalizeFeedbackIntent(payload.intent);
  const nextIntent: FeedbackIntent | undefined =
    parsedIntent !== undefined
      ? parsedIntent === 'discuss'
        ? 'discuss'
        : undefined
      : prev?.intent === 'discuss'
        ? 'discuss'
        : undefined;
  const nextNote: GeneralFeedbackNote = {
    id,
    scope,
    ...(source ? { source } : {}),
    ...(levelId ? { level_id: levelId } : {}),
    category,
    note: text,
    ...(nextIntent === 'discuss' ? { intent: 'discuss' as const } : {}),
    status,
    created_at: createdAt,
    ...(approvedAt ? { approved_at: approvedAt } : {}),
    ...(keepAgentFix ? { agent_fix: keepAgentFix } : {}),
    ...(prevFixes?.length ? { previous_agent_fixes: prevFixes } : {}),
    ...(prevReplies.length > 0 ? { replies: prevReplies } : {}),
    ...(nextCommit ? { commit: nextCommit } : {}),
    updated_at: now,
  };

  if (idx >= 0) {
    list[idx] = nextNote;
  } else {
    list.unshift(nextNote);
  }
  ledger.general_notes = list;
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return { ledger: saved, note: nextNote };
}

export function restoreGeneralNoteState(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: {
    id: string;
    snapshot: GeneralFeedbackNote;
  }
): { ledger: ReviewLedger; note: GeneralFeedbackNote } {
  const id = String(payload.id || payload.snapshot?.id || '').trim();
  if (!id || !payload.snapshot) {
    throw Object.assign(new Error('Missing general note snapshot'), { statusCode: 400 });
  }
  const ledger = readLedgerSync(ctx.ledgerPath);
  const now = new Date().toISOString();
  const list = Array.isArray(ledger.general_notes) ? [...ledger.general_notes] : [];
  const idx = list.findIndex((n) => n.id === id);
  const restored: GeneralFeedbackNote = {
    ...payload.snapshot,
    id,
    updated_at: now,
  };
  if (idx >= 0) {
    list[idx] = restored;
  } else {
    list.unshift(restored);
  }
  ledger.general_notes = list;
  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return { ledger: saved, note: restored };
}

export function deleteGeneralNote(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  noteId: string
): ReviewLedger {
  const id = String(noteId || '').trim();
  if (!id) throw Object.assign(new Error('Missing general note id'), { statusCode: 400 });
  const ledger = readLedgerSync(ctx.ledgerPath);
  const prevList = Array.isArray(ledger.general_notes) ? ledger.general_notes : [];
  const nextList = prevList.filter((n) => n.id !== id);
  if (nextList.length !== prevList.length) {
    ledger.general_notes = nextList;
    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    return saved;
  }
  return ledger;
}

const VALID_REPLY_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const MAX_REPLIES_PER_ITEM = 50;

export interface AddLedgerItemReplyPayload {
  section: InboxItemSection | string;
  key: string;
  annotationId?: string;
  customTabId?: string;
  text: string;
  reopen?: boolean;
  /** Optional preserved metadata when restoring a deleted comment via Undo */
  replyId?: string;
  at?: string;
  author?: 'human' | 'agent';
}

export interface DeleteLedgerItemReplyPayload {
  section: InboxItemSection | string;
  key: string;
  replyId: string;
  annotationId?: string;
  customTabId?: string;
  restoreReReview?: boolean;
  previousStatus?: string;
}

function appendReplyToList(
  existing: unknown,
  reply: ReviewReply
): ReviewReply[] {
  const list: ReviewReply[] = Array.isArray(existing) ? [...(existing as ReviewReply[])] : [];
  if (!list.some((r) => r && r.id === reply.id)) {
    list.push(reply);
  }
  if (list.length > MAX_REPLIES_PER_ITEM) {
    list.splice(0, list.length - MAX_REPLIES_PER_ITEM);
  }
  return list;
}

function popLastAgentFix(
  prevFixes: unknown
): { popped?: AgentFixMetadata; remaining?: AgentFixMetadata[] } {
  if (!Array.isArray(prevFixes) || prevFixes.length === 0) return {};
  const copy = [...(prevFixes as AgentFixMetadata[])];
  const popped = copy.pop();
  return {
    popped,
    remaining: copy.length > 0 ? copy : undefined,
  };
}

/**
 * Adds a threaded comment/reply to any reviewable item across the ledger.
 * When `reopen: true`, archives any active `agent_fix` into `previous_agent_fixes`
 * and moves the item back to `open` (general_notes/annotations/pins) or `edit`.
 */
export function addLedgerItemReply(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: AddLedgerItemReplyPayload
): { ledger: ReviewLedger; reply: ReviewReply; previousStatus: string; hadAgentFix: boolean } {
  const rawSec = String(payload.section || '').trim();
  const key = String(payload.key || '').trim();
  const cleanText = String(payload.text || '').trim();
  if (!rawSec) {
    throw Object.assign(new Error('Missing review section'), { statusCode: 400 });
  }
  if (!key) {
    throw Object.assign(new Error('Missing review key'), { statusCode: 400 });
  }
  if (!cleanText) {
    throw Object.assign(new Error('Reply text cannot be empty'), { statusCode: 400 });
  }

  const now = new Date().toISOString();
  const requestedId =
    typeof payload.replyId === 'string' && VALID_REPLY_ID_RE.test(payload.replyId.trim())
      ? payload.replyId.trim()
      : '';
  const reply: ReviewReply = {
    id: requestedId || `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    author: payload.author === 'agent' ? 'agent' : 'human',
    text: clampNoteText(cleanText),
    at: typeof payload.at === 'string' && payload.at.trim() ? payload.at.trim() : now,
  };

  const reopen = Boolean(payload.reopen);
  const ledger = readLedgerSync(ctx.ledgerPath);
  let previousStatus = '';
  let hadAgentFix = false;

  if (rawSec === 'assets') {
    assertSafeObjectKey(key, 'asset key');
    const resolvedKey = hasOwn(ledger.assets, key) ? key : normalizeAssetLedgerKey(key);
    assertSafeObjectKey(resolvedKey, 'asset key');
    const prev =
      hasOwn(ledger.assets, resolvedKey) && isPlainRecord(ledger.assets[resolvedKey])
        ? ledger.assets[resolvedKey]
        : undefined;
    if (!prev) {
      throw Object.assign(new Error(`Asset key not found in ledger: ${key}`), { statusCode: 404 });
    }
    previousStatus = String(prev.status || 'unreviewed');
    hadAgentFix = Boolean(prev.agent_fix);
    const nextReplies = appendReplyToList(prev.replies, reply);
    prev.replies = nextReplies;
    if (reopen) {
      if (prev.agent_fix) {
        const archived = archiveAgentFix(
          prev.previous_agent_fixes as AgentFixMetadata[] | undefined,
          prev.agent_fix as AgentFixMetadata
        );
        if (archived) prev.previous_agent_fixes = archived;
        delete prev.agent_fix;
      }
      prev.status = 'edit';
    }
    prev.updated_at = now;
    ledger.assets[resolvedKey] = prev;
    for (const item of cache.items) {
      if (item.key === resolvedKey) {
        item.replies = nextReplies;
        if (reopen) item.status = 'edit';
        item.updated_at = now;
      }
    }
  } else if ((LEDGER_SIMPLE_SECTIONS as readonly string[]).includes(rawSec)) {
    const sec = rawSec as LedgerSimpleSection;
    assertSafeObjectKey(key, `${sec} key`);
    const prev =
      hasOwn(ledger[sec], key) && isPlainRecord(ledger[sec][key])
        ? ledger[sec][key]
        : undefined;
    if (!prev) {
      throw Object.assign(new Error(`${sec} entry not found in ledger: ${key}`), { statusCode: 404 });
    }
    previousStatus = prev.status;
    hadAgentFix = Boolean(prev.agent_fix);
    const nextReplies = appendReplyToList(prev.replies, reply);
    const nextEntry: SimpleReviewEntry = {
      ...prev,
      replies: nextReplies,
      updated_at: now,
    };
    if (reopen) {
      if (prev.agent_fix) {
        const archived = archiveAgentFix(prev.previous_agent_fixes, prev.agent_fix);
        if (archived) nextEntry.previous_agent_fixes = archived;
        delete nextEntry.agent_fix;
      }
      nextEntry.status = 'edit';
    }
    ledger[sec][key] = nextEntry;
  } else if (rawSec === 'custom_reviews') {
    const tabId = String(payload.customTabId || '').trim();
    if (!tabId || !VALID_CUSTOM_TAB_RE.test(tabId)) {
      throw Object.assign(new Error('Missing or invalid customTabId for custom_reviews'), { statusCode: 400 });
    }
    assertSafeObjectKey(key, 'custom_reviews key');
    const prev =
      hasOwn(ledger.custom_reviews, tabId) &&
      isPlainRecord(ledger.custom_reviews[tabId]) &&
      hasOwn(ledger.custom_reviews[tabId], key) &&
      isPlainRecord(ledger.custom_reviews[tabId][key])
        ? ledger.custom_reviews[tabId][key]
        : undefined;
    if (!prev) {
      throw Object.assign(new Error(`custom_reviews entry not found: ${tabId}:${key}`), { statusCode: 404 });
    }
    previousStatus = prev.status;
    hadAgentFix = Boolean(prev.agent_fix);
    const nextReplies = appendReplyToList(prev.replies, reply);
    const nextEntry: SimpleReviewEntry = {
      ...prev,
      replies: nextReplies,
      updated_at: now,
    };
    if (reopen) {
      if (prev.agent_fix) {
        const archived = archiveAgentFix(prev.previous_agent_fixes, prev.agent_fix);
        if (archived) nextEntry.previous_agent_fixes = archived;
        delete nextEntry.agent_fix;
      }
      nextEntry.status = 'edit';
    }
    ledger.custom_reviews[tabId][key] = nextEntry;
  } else if (rawSec === 'capture_reviews') {
    assertSafeObjectKey(key, 'capture rel');
    const entry =
      hasOwn(ledger.capture_reviews, key) && isPlainRecord(ledger.capture_reviews[key])
        ? ledger.capture_reviews[key]
        : undefined;
    if (!entry) {
      throw Object.assign(new Error(`Capture review not found: ${key}`), { statusCode: 404 });
    }
    previousStatus = entry.status;
    hadAgentFix = Boolean(entry.agent_fix);
    entry.replies = appendReplyToList(entry.replies, reply);
    if (reopen) {
      if (entry.agent_fix) {
        const archived = archiveAgentFix(entry.previous_agent_fixes, entry.agent_fix);
        if (archived) entry.previous_agent_fixes = archived;
        delete entry.agent_fix;
      }
      entry.status = 'edit';
    }
    entry.updated_at = now;
  } else if (rawSec === 'capture_annotation') {
    assertSafeObjectKey(key, 'capture rel');
    const annId = String(payload.annotationId || '').trim();
    if (!annId) {
      throw Object.assign(new Error('Missing annotationId for capture_annotation reply'), { statusCode: 400 });
    }
    const entry =
      hasOwn(ledger.capture_reviews, key) && isPlainRecord(ledger.capture_reviews[key])
        ? ledger.capture_reviews[key]
        : undefined;
    const ann = entry && Array.isArray(entry.annotations)
      ? entry.annotations.find((a) => a && a.id === annId)
      : undefined;
    if (!entry || !ann) {
      throw Object.assign(new Error(`Capture annotation not found: ${key}:${annId}`), { statusCode: 404 });
    }
    previousStatus = ann.status;
    hadAgentFix = Boolean(ann.agent_fix);
    ann.replies = appendReplyToList(ann.replies, reply);
    if (reopen) {
      if (ann.agent_fix) {
        const archived = archiveAgentFix(ann.previous_agent_fixes, ann.agent_fix);
        if (archived) ann.previous_agent_fixes = archived;
        delete ann.agent_fix;
      }
      ann.status = 'open';
    }
    ann.updated_at = now;
    entry.updated_at = now;
  } else if (rawSec === 'general_notes') {
    const note = (ledger.general_notes || []).find((n) => n && n.id === key);
    if (!note) {
      throw Object.assign(new Error(`General feedback note not found: ${key}`), { statusCode: 404 });
    }
    previousStatus = note.status;
    hadAgentFix = Boolean(note.agent_fix);
    note.replies = appendReplyToList(note.replies, reply);
    if (reopen) {
      if (note.agent_fix) {
        const archived = archiveAgentFix(note.previous_agent_fixes, note.agent_fix);
        if (archived) note.previous_agent_fixes = archived;
        delete note.agent_fix;
      }
      note.status = 'open';
      delete note.approved_at;
    }
    note.updated_at = now;
  } else if (rawSec === 'level_pins') {
    const pin = (ledger.level_pins || []).find((p) => p && p.id === key);
    if (!pin) {
      throw Object.assign(new Error(`Level pin not found: ${key}`), { statusCode: 404 });
    }
    previousStatus = pin.status;
    hadAgentFix = Boolean(pin.agent_fix);
    pin.replies = appendReplyToList(pin.replies, reply);
    if (reopen) {
      if (pin.agent_fix) {
        const archived = archiveAgentFix(pin.previous_agent_fixes, pin.agent_fix);
        if (archived) pin.previous_agent_fixes = archived;
        delete pin.agent_fix;
      }
      pin.status = 'open';
    }
    pin.updated_at = now;
  } else {
    throw Object.assign(new Error(`Unsupported review section: ${rawSec}`), { statusCode: 400 });
  }

  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return { ledger: saved, reply, previousStatus, hadAgentFix };
}

/**
 * Deletes a single comment/reply from any reviewable ledger item.
 * When `restoreReReview: true` (used for Undo after Reply & Send Back), also pops
 * the most recent `previous_agent_fixes` entry back into `agent_fix` and restores status.
 */
export function deleteLedgerItemReply(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: DeleteLedgerItemReplyPayload
): { ledger: ReviewLedger; removedReply: ReviewReply | null } {
  const rawSec = String(payload.section || '').trim();
  const key = String(payload.key || '').trim();
  const replyId = String(payload.replyId || '').trim();
  if (!rawSec || !key || !replyId) {
    throw Object.assign(new Error('Missing section, key, or replyId'), { statusCode: 400 });
  }

  const now = new Date().toISOString();
  const restoreReReview = Boolean(payload.restoreReReview);
  const ledger = readLedgerSync(ctx.ledgerPath);
  let removedReply: ReviewReply | null = null;

  const removeFromList = (raw: unknown): ReviewReply[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    const next: ReviewReply[] = [];
    for (const item of raw as ReviewReply[]) {
      if (item && item.id === replyId) {
        removedReply = item;
        continue;
      }
      next.push(item);
    }
    return next.length > 0 ? next : undefined;
  };

  if (rawSec === 'assets') {
    assertSafeObjectKey(key, 'asset key');
    const resolvedKey = hasOwn(ledger.assets, key) ? key : normalizeAssetLedgerKey(key);
    assertSafeObjectKey(resolvedKey, 'asset key');
    const prev =
      hasOwn(ledger.assets, resolvedKey) && isPlainRecord(ledger.assets[resolvedKey])
        ? ledger.assets[resolvedKey]
        : undefined;
    if (!prev) {
      throw Object.assign(new Error(`Asset key not found in ledger: ${key}`), { statusCode: 404 });
    }
    const nextReplies = removeFromList(prev.replies);
    if (nextReplies) prev.replies = nextReplies;
    else delete prev.replies;
    if (restoreReReview) {
      const { popped, remaining } = popLastAgentFix(prev.previous_agent_fixes);
      if (popped) {
        prev.agent_fix = popped;
        if (remaining) prev.previous_agent_fixes = remaining;
        else delete prev.previous_agent_fixes;
      }
      const nextSt =
        payload.previousStatus && VALID_STATUSES.has(payload.previousStatus as ReviewStatus)
          ? (payload.previousStatus as ReviewStatus)
          : 're-review';
      prev.status = nextSt;
    }
    prev.updated_at = now;
    ledger.assets[resolvedKey] = prev;
    for (const item of cache.items) {
      if (item.key === resolvedKey) {
        item.replies = nextReplies;
        if (restoreReReview) item.status = prev.status as ReviewStatus;
        item.updated_at = now;
      }
    }
  } else if ((LEDGER_SIMPLE_SECTIONS as readonly string[]).includes(rawSec)) {
    const sec = rawSec as LedgerSimpleSection;
    assertSafeObjectKey(key, `${sec} key`);
    const prev =
      hasOwn(ledger[sec], key) && isPlainRecord(ledger[sec][key])
        ? ledger[sec][key]
        : undefined;
    if (!prev) {
      throw Object.assign(new Error(`${sec} entry not found in ledger: ${key}`), { statusCode: 404 });
    }
    const nextReplies = removeFromList(prev.replies);
    if (nextReplies) prev.replies = nextReplies;
    else delete prev.replies;
    if (restoreReReview) {
      const { popped, remaining } = popLastAgentFix(prev.previous_agent_fixes);
      if (popped) {
        prev.agent_fix = popped;
        if (remaining) prev.previous_agent_fixes = remaining;
        else delete prev.previous_agent_fixes;
      }
      prev.status =
        payload.previousStatus && VALID_STATUSES.has(payload.previousStatus as ReviewStatus)
          ? (payload.previousStatus as ReviewStatus)
          : 're-review';
    }
    prev.updated_at = now;
  } else if (rawSec === 'custom_reviews') {
    const tabId = String(payload.customTabId || '').trim();
    if (!tabId || !VALID_CUSTOM_TAB_RE.test(tabId)) {
      throw Object.assign(new Error('Missing or invalid customTabId for custom_reviews'), { statusCode: 400 });
    }
    assertSafeObjectKey(key, 'custom_reviews key');
    const prev =
      hasOwn(ledger.custom_reviews, tabId) &&
      isPlainRecord(ledger.custom_reviews[tabId]) &&
      hasOwn(ledger.custom_reviews[tabId], key) &&
      isPlainRecord(ledger.custom_reviews[tabId][key])
        ? ledger.custom_reviews[tabId][key]
        : undefined;
    if (!prev) {
      throw Object.assign(new Error(`custom_reviews entry not found: ${tabId}:${key}`), { statusCode: 404 });
    }
    const nextReplies = removeFromList(prev.replies);
    if (nextReplies) prev.replies = nextReplies;
    else delete prev.replies;
    if (restoreReReview) {
      const { popped, remaining } = popLastAgentFix(prev.previous_agent_fixes);
      if (popped) {
        prev.agent_fix = popped;
        if (remaining) prev.previous_agent_fixes = remaining;
        else delete prev.previous_agent_fixes;
      }
      prev.status =
        payload.previousStatus && VALID_STATUSES.has(payload.previousStatus as ReviewStatus)
          ? (payload.previousStatus as ReviewStatus)
          : 're-review';
    }
    prev.updated_at = now;
  } else if (rawSec === 'capture_reviews') {
    assertSafeObjectKey(key, 'capture rel');
    const entry =
      hasOwn(ledger.capture_reviews, key) && isPlainRecord(ledger.capture_reviews[key])
        ? ledger.capture_reviews[key]
        : undefined;
    if (!entry) {
      throw Object.assign(new Error(`Capture review not found: ${key}`), { statusCode: 404 });
    }
    const nextReplies = removeFromList(entry.replies);
    if (nextReplies) entry.replies = nextReplies;
    else delete entry.replies;
    if (restoreReReview) {
      const { popped, remaining } = popLastAgentFix(entry.previous_agent_fixes);
      if (popped) {
        entry.agent_fix = popped;
        if (remaining) entry.previous_agent_fixes = remaining;
        else delete entry.previous_agent_fixes;
      }
      entry.status =
        payload.previousStatus && VALID_STATUSES.has(payload.previousStatus as ReviewStatus)
          ? (payload.previousStatus as ReviewStatus)
          : 're-review';
    }
    entry.updated_at = now;
  } else if (rawSec === 'capture_annotation') {
    assertSafeObjectKey(key, 'capture rel');
    const annId = String(payload.annotationId || '').trim();
    if (!annId) {
      throw Object.assign(new Error('Missing annotationId for capture_annotation reply delete'), { statusCode: 400 });
    }
    const entry =
      hasOwn(ledger.capture_reviews, key) && isPlainRecord(ledger.capture_reviews[key])
        ? ledger.capture_reviews[key]
        : undefined;
    const ann = entry && Array.isArray(entry.annotations)
      ? entry.annotations.find((a) => a && a.id === annId)
      : undefined;
    if (!entry || !ann) {
      throw Object.assign(new Error(`Capture annotation not found: ${key}:${annId}`), { statusCode: 404 });
    }
    const nextReplies = removeFromList(ann.replies);
    if (nextReplies) ann.replies = nextReplies;
    else delete ann.replies;
    if (restoreReReview) {
      const { popped, remaining } = popLastAgentFix(ann.previous_agent_fixes);
      if (popped) {
        ann.agent_fix = popped;
        if (remaining) ann.previous_agent_fixes = remaining;
        else delete ann.previous_agent_fixes;
      }
      ann.status = payload.previousStatus === 'resolved' ? 'resolved' : 'open';
    }
    ann.updated_at = now;
    entry.updated_at = now;
  } else if (rawSec === 'general_notes') {
    const note = (ledger.general_notes || []).find((n) => n && n.id === key);
    if (!note) {
      throw Object.assign(new Error(`General feedback note not found: ${key}`), { statusCode: 404 });
    }
    const nextReplies = removeFromList(note.replies);
    if (nextReplies) note.replies = nextReplies;
    else delete note.replies;
    if (restoreReReview) {
      const { popped, remaining } = popLastAgentFix(note.previous_agent_fixes);
      if (popped) {
        note.agent_fix = popped;
        if (remaining) note.previous_agent_fixes = remaining;
        else delete note.previous_agent_fixes;
      }
      const nextSt: GeneralFeedbackNote['status'] =
        payload.previousStatus === 'approved' || payload.previousStatus === 'open' || payload.previousStatus === 're-review'
          ? payload.previousStatus
          : 're-review';
      note.status = nextSt;
      if (nextSt === 'approved' && !note.approved_at) {
        note.approved_at = now;
      }
    }
    note.updated_at = now;
  } else if (rawSec === 'level_pins') {
    const pin = (ledger.level_pins || []).find((p) => p && p.id === key);
    if (!pin) {
      throw Object.assign(new Error(`Level pin not found: ${key}`), { statusCode: 404 });
    }
    const nextReplies = removeFromList(pin.replies);
    if (nextReplies) pin.replies = nextReplies;
    else delete pin.replies;
    if (restoreReReview) {
      const { popped, remaining } = popLastAgentFix(pin.previous_agent_fixes);
      if (popped) {
        pin.agent_fix = popped;
        if (remaining) pin.previous_agent_fixes = remaining;
        else delete pin.previous_agent_fixes;
      }
      pin.status = payload.previousStatus === 'resolved' ? 'resolved' : 'open';
    }
    pin.updated_at = now;
  } else {
    throw Object.assign(new Error(`Unsupported review section: ${rawSec}`), { statusCode: 400 });
  }

  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  return { ledger: saved, removedReply };
}

export interface DismissQueueItemPayload {
  section: string;
  key: string;
  annotationId?: string;
  customTabId?: string;
}

/**
 * Removes a queued task from the review ledger without deleting any underlying game files,
 * assets, or screenshots on disk.
 */
export function dismissLedgerQueueItem(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: DismissQueueItemPayload
): { ledger: ReviewLedger; removedCropImage?: string } {
  const section = String(payload.section || '').trim();
  const key = String(payload.key || '').trim();
  if (!section) throw Object.assign(new Error('Missing section'), { statusCode: 400 });

  if (section === 'general_feedback') {
    return { ledger: updateGeneralFeedback(ctx, cache, '') };
  }
  assertSafeObjectKey(key, 'key');

  if (section === 'general_notes') {
    return { ledger: deleteGeneralNote(ctx, cache, key) };
  }
  if (section === 'capture_annotation') {
    const annId = String(payload.annotationId || '').trim();
    if (!annId) throw Object.assign(new Error('Missing annotationId'), { statusCode: 400 });
    return deleteCaptureAnnotation(ctx, cache, key, annId);
  }
  if (section === 'capture_reviews') {
    const ledger = readLedgerSync(ctx.ledgerPath);
    const existing =
      hasOwn(ledger.capture_reviews, key) && isPlainRecord(ledger.capture_reviews[key])
        ? ledger.capture_reviews[key]
        : undefined;
    if (!existing) return { ledger };
    const remainingAnns = Array.isArray(existing.annotations) ? existing.annotations : [];
    if (remainingAnns.length === 0) {
      delete ledger.capture_reviews[key];
    } else {
      ledger.capture_reviews[key] = {
        status: 'unreviewed',
        tags: [],
        note: '',
        annotations: remainingAnns,
        updated_at: new Date().toISOString(),
      };
    }
    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    return { ledger: saved };
  }
  if (section === 'level_pins') {
    return { ledger: deleteLevelPin(ctx, cache, key) };
  }
  if (section === 'assets') {
    const ledger = readLedgerSync(ctx.ledgerPath);
    const prev =
      hasOwn(ledger.assets, key) && isPlainRecord(ledger.assets[key])
        ? ledger.assets[key]
        : undefined;
    if (!prev) return { ledger };
    const now = new Date().toISOString();
    prev.status = 'unreviewed';
    prev.note = '';
    prev.tags = [];
    delete prev.agent_fix;
    delete prev.proposal;
    prev.updated_at = now;
    ledger.assets[key] = prev;
    const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
    cache.ledger = saved;
    for (const item of cache.items) {
      if (item.key === key) {
        item.status = 'unreviewed';
        item.note = '';
        item.tags = [];
        item.updated_at = now;
      }
    }
    return { ledger: saved };
  }
  if ((LEDGER_SIMPLE_SECTIONS as readonly string[]).includes(section)) {
    return { ledger: deleteSectionVerdict(ctx, cache, section as LedgerSimpleSection, key) };
  }
  if (section === 'custom_reviews') {
    const tabId = String(payload.customTabId || '').trim();
    if (!tabId || !VALID_CUSTOM_TAB_RE.test(tabId)) {
      throw Object.assign(new Error('Missing or invalid customTabId'), { statusCode: 400 });
    }
    const ledger = readLedgerSync(ctx.ledgerPath);
    if (
      hasOwn(ledger.custom_reviews, tabId) &&
      isPlainRecord(ledger.custom_reviews[tabId]) &&
      hasOwn(ledger.custom_reviews[tabId], key)
    ) {
      delete ledger.custom_reviews[tabId][key];
      const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
      cache.ledger = saved;
      return { ledger: saved };
    }
    return { ledger };
  }
  throw Object.assign(new Error(`Unsupported dismiss section: ${section}`), { statusCode: 400 });
}

function isActionableSimpleEntry(
  entry: SimpleReviewEntry | undefined,
  includeReReview = false
): boolean {
  if (!entry) return false;
  if (entry.status === 're-review') return includeReReview;
  if (entry.status === 'edit' || entry.status === 'redo') return true;
  if (entry.note && entry.note.trim().length > 0 && entry.status !== 'approved' && entry.status !== 'deferred') {
    return true;
  }
  return false;
}

export const PLAYTEST_AFTER_FIXES_GUIDANCE =
  'Human requested post-fix verification: launch/verify the running build, check runtime/browser logs, and attach verificationCapture where visually relevant (if interactive playtest is unavailable in this environment, verify via smoke checks/logs and note what remains).';

export interface OpenReviewQueueResult {
  feedbackSemantics: string;
  updatedAt: string;
  project?: {
    project: string;
    title: string;
    gameDir: string;
  };
  totalOpenCount: number;
  discussCount?: number;
  counts: Record<string, number>;
  awaiting_human_verification: {
    total: number;
    counts: Record<string, number>;
  };
  queue_preferences?: QueuePreferences;
  sections: {
    assets?: Array<{
      key: string;
      status: string;
      modality?: string;
      group?: string;
      tags: string[];
      note: string;
      target_tier?: string;
      winner_candidate?: string | null;
      agent_fix?: AgentFixMetadata;
      previous_agent_fixes?: AgentFixMetadata[];
      replies?: ReviewReply[];
      proposal_options?: Array<{ index: number; candidateRel: string; label: string }>;
    }>;
    capture_reviews?: Array<{
      rel: string;
      status: string;
      tags: string[];
      note: string;
      intent?: FeedbackIntent;
      whole_frame_open: boolean;
      agent_fix?: AgentFixMetadata;
      previous_agent_fixes?: AgentFixMetadata[];
      replies?: ReviewReply[];
      open_annotations: CaptureAnnotation[];
    }>;
    general_notes?: GeneralFeedbackNote[];
    level_pins?: LevelPin[];
    level_general_feedback?: Record<string, string>;
    custom_reviews?: Record<string, Record<string, SimpleReviewEntry>>;
    general_feedback?: string;
    tool_feedback?: string;
  } & Partial<Record<LedgerSimpleSection, Record<string, SimpleReviewEntry>>>;
}

export function buildOpenReviewQueue(
  ledger: ReviewLedger,
  sectionFilter = 'all',
  opts: { includeReReview?: boolean } = {}
): OpenReviewQueueResult {
  const includeReReview = Boolean(opts.includeReReview);
  const filter = (sectionFilter || 'all').trim().toLowerCase();
  const aliasMap: Record<string, string> = {
    all: 'all',
    assets: 'assets',
    captures: 'capture_reviews',
    capture_reviews: 'capture_reviews',
    tuning: 'data_reviews',
    data: 'data_reviews',
    data_reviews: 'data_reviews',
    design: 'design_reviews',
    design_reviews: 'design_reviews',
    simulations: 'simulation_reviews',
    simulation: 'simulation_reviews',
    simulation_reviews: 'simulation_reviews',
    narrative: 'narrative_reviews',
    narrative_reviews: 'narrative_reviews',
    perf: 'perf_reviews',
    performance: 'perf_reviews',
    perf_reviews: 'perf_reviews',
    sprites: 'animation_reviews',
    animation: 'animation_reviews',
    animation_reviews: 'animation_reviews',
    combat: 'combat_reviews',
    combat_reviews: 'combat_reviews',
    levels: 'levels',
    level_pins: 'level_pins',
    level_entity_reviews: 'level_entity_reviews',
    custom: 'custom_reviews',
    custom_reviews: 'custom_reviews',
    general: 'general_notes',
    general_notes: 'general_notes',
    general_feedback: 'general_feedback',
    tool_feedback: 'tool_feedback',
  };
  const resolved = aliasMap[filter] || filter;
  const want = (key: string) =>
    resolved === 'all' ||
    resolved === key ||
    (resolved === 'general_notes' && key === 'general_feedback') ||
    (resolved === 'levels' &&
      (key === 'level_pins' || key === 'level_entity_reviews' || key === 'level_general_feedback'));

  const sections: OpenReviewQueueResult['sections'] = {};
  const counts: Record<string, number> = {};
  const humanVerifyCounts: Record<string, number> = {};
  let totalOpenCount = 0;
  let totalHumanVerifyCount = 0;

  // Assets
  const openAssets: NonNullable<OpenReviewQueueResult['sections']['assets']> = [];
  let humanVerifyAssets = 0;
  for (const [key, raw] of Object.entries(ledger.assets || {})) {
    const status = String(raw?.status || 'unreviewed');
    const note = String(raw?.note || '').trim();
    if (status === 're-review') {
      humanVerifyAssets += 1;
      if (!includeReReview) continue;
    }
    if (
      status === 'edit' ||
      status === 'redo' ||
      (status === 're-review' && includeReReview) ||
      (note && status !== 'approved' && status !== 'deferred' && status !== 're-review')
    ) {
      const rawProposal = raw?.proposal as { options?: Array<{ candidateRel?: string; label?: string }> } | undefined;
      const proposalOptions = Array.isArray(rawProposal?.options)
        ? rawProposal.options
            .filter((o) => typeof o?.candidateRel === 'string' && o.candidateRel.trim())
            .map((o, idx) => ({
              index: idx + 1,
              candidateRel: String(o.candidateRel),
              label: String(o.label || o.candidateRel),
            }))
        : undefined;
      const group = normalizeAssetGroup(raw?.group);
      const prevAssetFixes = Array.isArray(raw?.previous_agent_fixes)
        ? (raw.previous_agent_fixes as AgentFixMetadata[])
        : [];
      const assetReplies = Array.isArray(raw?.replies) ? (raw.replies as ReviewReply[]) : [];
      openAssets.push({
        key,
        status,
        modality: typeof raw?.modality === 'string' ? raw.modality : undefined,
        ...(group ? { group } : {}),
        tags: Array.isArray(raw?.tags) ? (raw.tags as string[]) : [],
        note,
        target_tier: typeof raw?.target_tier === 'string' ? raw.target_tier : undefined,
        winner_candidate:
          typeof raw?.winner_candidate === 'string' ? raw.winner_candidate : null,
        agent_fix: raw?.agent_fix as AgentFixMetadata | undefined,
        ...(prevAssetFixes.length > 0 ? { previous_agent_fixes: prevAssetFixes } : {}),
        ...(assetReplies.length > 0 ? { replies: assetReplies } : {}),
        ...(proposalOptions && proposalOptions.length > 0 ? { proposal_options: proposalOptions } : {}),
      });
    }
  }
  counts.assets = openAssets.length;
  humanVerifyCounts.assets = humanVerifyAssets;
  totalOpenCount += openAssets.length;
  totalHumanVerifyCount += humanVerifyAssets;
  if (want('assets') && openAssets.length > 0) sections.assets = openAssets;

  // Simple sections (including perf_reviews)
  for (const sec of LEDGER_SIMPLE_SECTIONS) {
    const openMap: Record<string, SimpleReviewEntry> = {};
    let secHumanVerify = 0;
    for (const [key, entry] of Object.entries(ledger[sec] || {})) {
      if (entry?.status === 're-review') secHumanVerify += 1;
      if (isActionableSimpleEntry(entry, includeReReview)) {
        openMap[key] = entry;
      }
    }
    const n = Object.keys(openMap).length;
    counts[sec] = n;
    humanVerifyCounts[sec] = secHumanVerify;
    totalOpenCount += n;
    totalHumanVerifyCount += secHumanVerify;
    if (want(sec) && n > 0) {
      sections[sec] = openMap;
    }
  }

  // Capture reviews (exclude archived sessions `_archive/...`; track crops & whole-frame tasks independently)
  const openCaptures: NonNullable<OpenReviewQueueResult['sections']['capture_reviews']> = [];
  let captureIssueCount = 0;
  let humanVerifyCaptures = 0;
  for (const [rel, entry] of Object.entries(ledger.capture_reviews || {})) {
    if (isArchivedCaptureRel(rel) || !isPlainRecord(entry)) continue;
    const allOpenAnns = (Array.isArray(entry.annotations) ? entry.annotations : []).filter(
      (a) => a && typeof a === 'object' && a.status === 'open'
    );
    const fixedAnns = allOpenAnns.filter((a) => Boolean(a.agent_fix?.summary));
    const actionableAnns = includeReReview ? allOpenAnns : allOpenAnns.filter((a) => !a.agent_fix?.summary);
    humanVerifyCaptures += fixedAnns.length;

    const topIsReReview = entry.status === 're-review';
    if (topIsReReview) {
      humanVerifyCaptures += 1;
    }
    const wholeTask = hasWholeCaptureTask(entry);
    const wholeFrameOpen = wholeTask && (topIsReReview ? includeReReview : true);
    if (actionableAnns.length > 0 || wholeFrameOpen) {
      captureIssueCount += actionableAnns.length + (wholeFrameOpen ? 1 : 0);
      openCaptures.push({
        rel,
        status: entry.status,
        tags: entry.tags || [],
        note: entry.note || '',
        ...(entry.intent === 'discuss' ? { intent: 'discuss' as const } : {}),
        whole_frame_open: wholeFrameOpen,
        agent_fix: entry.agent_fix,
        ...(entry.previous_agent_fixes?.length
          ? { previous_agent_fixes: entry.previous_agent_fixes }
          : {}),
        ...(entry.replies?.length ? { replies: entry.replies } : {}),
        open_annotations: actionableAnns,
      });
    }
  }
  counts.capture_reviews = captureIssueCount;
  humanVerifyCounts.capture_reviews = humanVerifyCaptures;
  totalOpenCount += captureIssueCount;
  totalHumanVerifyCount += humanVerifyCaptures;
  if (want('capture_reviews') && openCaptures.length > 0) sections.capture_reviews = openCaptures;

  // First-class general feedback notes
  const allGeneralNotes = Array.isArray(ledger.general_notes) ? ledger.general_notes : [];
  const humanVerifyGeneralNotes = allGeneralNotes.filter(
    (n) => n && n.status !== 'approved' && (n.status === 're-review' || Boolean(n.agent_fix?.summary))
  ).length;
  const openGeneralNotes = allGeneralNotes.filter((n) => {
    if (!n || n.status === 'approved') return false;
    const isReReview = n.status === 're-review' || Boolean(n.agent_fix?.summary);
    return isReReview ? includeReReview : true;
  });
  counts.general_notes = openGeneralNotes.length;
  humanVerifyCounts.general_notes = humanVerifyGeneralNotes;
  totalOpenCount += openGeneralNotes.length;
  totalHumanVerifyCount += humanVerifyGeneralNotes;
  if (want('general_notes') && openGeneralNotes.length > 0) {
    sections.general_notes = openGeneralNotes;
  }

  // Level pins & general level notes
  const allOpenPins = (Array.isArray(ledger.level_pins) ? ledger.level_pins : []).filter(
    (p) => p && typeof p === 'object' && p.status === 'open'
  );
  const humanVerifyPins = allOpenPins.filter((p) => Boolean(p.agent_fix?.summary)).length;
  const openPins = includeReReview ? allOpenPins : allOpenPins.filter((p) => !p.agent_fix?.summary);
  counts.level_pins = openPins.length;
  humanVerifyCounts.level_pins = humanVerifyPins;
  totalOpenCount += openPins.length;
  totalHumanVerifyCount += humanVerifyPins;
  if (want('level_pins') && openPins.length > 0) sections.level_pins = openPins;

  const nonEmptyLevelNotes: Record<string, string> = {};
  for (const [lvl, txt] of Object.entries(ledger.level_general_feedback || {})) {
    if (txt && txt.trim()) nonEmptyLevelNotes[lvl] = txt.trim();
  }
  counts.level_general_feedback = Object.keys(nonEmptyLevelNotes).length;
  totalOpenCount += counts.level_general_feedback;
  if (want('level_general_feedback') && counts.level_general_feedback > 0) {
    sections.level_general_feedback = nonEmptyLevelNotes;
  }

  // Custom tab reviews
  const openCustom: Record<string, Record<string, SimpleReviewEntry>> = {};
  let customCount = 0;
  let humanVerifyCustom = 0;
  for (const [tabId, entries] of Object.entries(ledger.custom_reviews || {})) {
    const tabOpen: Record<string, SimpleReviewEntry> = {};
    for (const [key, entry] of Object.entries(entries || {})) {
      if (entry?.status === 're-review') humanVerifyCustom += 1;
      if (isActionableSimpleEntry(entry, includeReReview)) {
        tabOpen[key] = entry;
        customCount++;
      }
    }
    if (Object.keys(tabOpen).length > 0) openCustom[tabId] = tabOpen;
  }
  counts.custom_reviews = customCount;
  humanVerifyCounts.custom_reviews = humanVerifyCustom;
  totalOpenCount += customCount;
  totalHumanVerifyCount += humanVerifyCustom;
  if (want('custom_reviews') && customCount > 0) sections.custom_reviews = openCustom;

  // General & tool feedback
  if (ledger.general_feedback?.trim()) {
    counts.general_feedback = 1;
    totalOpenCount += 1;
    if (want('general_feedback')) sections.general_feedback = ledger.general_feedback.trim();
  } else {
    counts.general_feedback = 0;
  }

  if (ledger.tool_feedback?.trim()) {
    counts.tool_feedback = 1;
    if (want('tool_feedback')) sections.tool_feedback = ledger.tool_feedback.trim();
  } else {
    counts.tool_feedback = 0;
  }

  let discussCount = openGeneralNotes.filter((n) => n.intent === 'discuss').length;
  for (const cap of openCaptures) {
    if (cap.whole_frame_open && cap.intent === 'discuss') discussCount += 1;
    discussCount += cap.open_annotations.filter((a) => a.intent === 'discuss').length;
  }

  return {
    feedbackSemantics:
      'All notes are Feedback for Agent (engineering/art direction for you). Only items awaiting agent action are included in sections by default; items already fixed and awaiting human sign-off are reported separately under awaiting_human_verification. Never paste raw negative critique verbatim into generative prompts—translate into positive specifications, targeted asset replacements, or code/data fixes. Agents must never self-approve human verdicts.',
    updatedAt: ledger.updated_at,
    totalOpenCount,
    ...(discussCount > 0 ? { discussCount } : {}),
    counts,
    awaiting_human_verification: {
      total: totalHumanVerifyCount,
      counts: humanVerifyCounts,
    },
    ...(ledger.queue_preferences?.playtest_after_fixes === true
      ? { queue_preferences: { playtest_after_fixes: true } }
      : {}),
    sections,
  };
}

export interface MarkAddressedPayload {
  section: string;
  key?: string;
  summary: string;
  verifyHint?: string;
  note?: string;
  category?: string;
  scope?: GeneralNoteScope;
  levelId?: string;
  tabId?: string;
  annotationId?: string;
  verificationCapture?: string;
  verifyTarget?: VerifyTarget;
  commit?: string;
  resolvedCommit?: FeedbackCommitRef;
  status?: string;
}

/**
 * Soft, non-blocking check for proactive `general_notes` deliveries that look like
 * multiple distinct changes bundled into one card. Returns actionable guidance so
 * agents split future deliveries into individually verifiable items.
 */
export function detectBundledDeliveryHint(note: string, summary: string): string | undefined {
  const cleanNote = String(note || '').trim();
  const cleanSummary = String(summary || '').trim();
  const combinedLines = `${cleanNote}\n${cleanSummary}`.split(/\r?\n/);
  const listItemCount = combinedLines.filter((line) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line)).length;
  if (listItemCount >= 2) {
    return 'This general_notes delivery lists multiple bulleted items. Prefer splitting independently verifiable changes into separate review_mark_addressed items[] (one per feature/fix, or route asset/data/scene edits to assets, data_reviews, or level_entity_reviews) so each can be verified and approved individually.';
  }

  const fileRefs = cleanSummary.match(/(?:^|[\s(`'"])(?:assets|data)\/[a-zA-Z0-9_./-]+\.[a-z0-9]{2,5}/gi) || [];
  if (fileRefs.length >= 2 || (fileRefs.length >= 1 && cleanSummary.length > 180)) {
    return 'This general_notes delivery references assets/ or data/ files. Prefer routing file-backed changes to section="assets" or section="data_reviews" (and splitting code/gameplay changes into separate atomic general_notes items) so the human can jump straight to each workspace.';
  }

  const sentenceOrClauseBreaks = (cleanSummary.match(/(?:[.!?](?:\s+|$)|;\s+|\r?\n)/g) || []).length;
  if (cleanSummary.length > 360 && sentenceOrClauseBreaks >= 3) {
    return 'This general_notes delivery summary is long and covers multiple clauses. Split multi-part chat work into separate atomic items[] (one per independently verifiable change) with a short verifyHint on each.';
  }

  const headlineSeps = (cleanNote.match(/(?:;|\s\+\s|\s\/\s|,\s+and\s+)/gi) || []).length;
  if (headlineSeps >= 2 && cleanSummary.length > 220) {
    return 'This general_notes headline combines multiple topics. Split distinct features or fixes into separate items[] entries so the human can approve or send back each piece individually.';
  }

  return undefined;
}

function resolveProactiveDataReviewKey(ctx: ResolvedStudioContext, rawKey: string): string {
  const normalizedSlashes = rawKey.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const dataDirPrefix = `${ctx.config.dataDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}/`;
  let cleaned = normalizedSlashes;
  if (dataDirPrefix !== '/' && cleaned.startsWith(dataDirPrefix)) {
    cleaned = cleaned.slice(dataDirPrefix.length);
  } else if (cleaned.startsWith('data/')) {
    cleaned = cleaned.slice('data/'.length);
  }
  const [baseRel] = cleaned.split('::');
  if (
    !baseRel ||
    baseRel.includes('\0') ||
    baseRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
  ) {
    throw Object.assign(new Error(`Invalid data_reviews key: '${rawKey}'`), { statusCode: 400 });
  }
  const rootReal = fs.existsSync(ctx.dataDir) ? fs.realpathSync(ctx.dataDir) : path.resolve(ctx.dataDir);
  const candidate = path.resolve(rootReal, baseRel);
  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw Object.assign(new Error(`Data file path escapes ${ctx.config.dataDir}: '${rawKey}'`), {
      statusCode: 400,
    });
  }
  let isFile = false;
  try {
    isFile = fs.existsSync(candidate) && fs.statSync(candidate).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) {
    throw Object.assign(
      new Error(
        `Data file '${baseRel}' not found under ${ctx.config.dataDir}; verify the relative path or log a general_notes delivery for code changes.`
      ),
      { statusCode: 404 }
    );
  }
  return cleaned;
}

/**
 * Records an agent's fix summary on an open ledger item and transitions edit/redo
 * items to `re-review`. Strictly rejects any attempt to set `approved`.
 */
export function markLedgerItemAddressed(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: MarkAddressedPayload
): { ledger: ReviewLedger; updated: Record<string, unknown> } {
  if (payload.status && String(payload.status).toLowerCase() === 'approved') {
    throw Object.assign(
      new Error('Agents cannot approve review items. Human approval is required in Mise Maker.'),
      { statusCode: 403 }
    );
  }
  const summary = String(payload.summary || '').trim();
  if (!summary) {
    throw Object.assign(new Error('Missing fix summary'), { statusCode: 400 });
  }
  const rawSec = String(payload.section || '').trim();
  const isGeneralSection =
    rawSec === 'general_notes' || rawSec === 'general' || rawSec === 'general_feedback';
  const key = String(payload.key || '').trim();
  if (!key && !isGeneralSection) {
    throw Object.assign(new Error('Missing review item key'), { statusCode: 400 });
  }

  const now = new Date().toISOString();
  const cleanVerificationCapture = payload.verificationCapture?.trim()
    ? payload.verificationCapture.trim().replace(/^\/+/, '')
    : undefined;
  let verificationCaptureExists = true;
  if (cleanVerificationCapture) {
    if (
      cleanVerificationCapture.includes('\0') ||
      cleanVerificationCapture.includes('..') ||
      cleanVerificationCapture.includes('\\')
    ) {
      throw Object.assign(new Error('Invalid verificationCapture filename (must be relative to docs/captures/)'), {
        statusCode: 400,
      });
    }
    const resolvedCap = resolveContainedPath(ctx.capturesDir, cleanVerificationCapture, {
      label: 'verificationCapture',
      allowRoot: false,
      rejectSymlinkLeaf: true,
      statusCode: 400,
    });
    verificationCaptureExists = fs.existsSync(resolvedCap);
  }
  const cleanVerifyHint =
    typeof payload.verifyHint === 'string' && payload.verifyHint.trim()
      ? payload.verifyHint.trim().slice(0, 280)
      : undefined;
  const cleanVerifyTarget =
    payload.verifyTarget !== undefined
      ? validateVerifyTargetInput(payload.verifyTarget)
      : undefined;
  const agentFix: AgentFixMetadata = {
    summary,
    ...(cleanVerifyHint ? { verify_hint: cleanVerifyHint } : {}),
    ...(cleanVerifyTarget ? { verify_target: cleanVerifyTarget } : {}),
    ...(cleanVerificationCapture ? { verification_capture: cleanVerificationCapture } : {}),
    ...(payload.resolvedCommit ? { commit: payload.resolvedCommit } : {}),
    addressed_at: now,
  };

  let ledger = readLedgerSync(ctx.ledgerPath);
  let updated: Record<string, unknown> = {};

  if (rawSec === 'assets') {
    assertSafeObjectKey(key, 'asset key');
    let resolvedKey = hasOwn(ledger.assets, key) ? key : normalizeAssetLedgerKey(key);
    assertSafeObjectKey(resolvedKey, 'asset key');
    if (!hasOwn(ledger.assets, resolvedKey)) {
      const scanned = scanAssetsNode(ctx);
      ledger = scanned.ledger;
      cache.ledger = scanned.ledger;
      cache.items = scanned.items;
    }
    const prev =
      hasOwn(ledger.assets, resolvedKey) && isPlainRecord(ledger.assets[resolvedKey])
        ? ledger.assets[resolvedKey]
        : undefined;
    if (!prev) {
      throw Object.assign(new Error(`Asset key not found in ledger: ${key}`), { statusCode: 404 });
    }
    const prevStatus = String(prev.status || 'unreviewed');
    const nextStatus =
      prevStatus === 'edit' || prevStatus === 'redo' || prevStatus === 'unreviewed'
        ? 're-review'
        : prevStatus;
    if (prev.agent_fix) {
      const archived = archiveAgentFix(
        prev.previous_agent_fixes as AgentFixMetadata[] | undefined,
        prev.agent_fix as AgentFixMetadata
      );
      if (archived) prev.previous_agent_fixes = archived;
    }
    prev.status = nextStatus;
    prev.agent_fix = agentFix;
    prev.updated_at = now;
    ledger.assets[resolvedKey] = prev;
    updated = { section: 'assets', key: resolvedKey, status: nextStatus, agent_fix: agentFix };
    for (const item of cache.items) {
      if (item.key === resolvedKey) {
        item.status = nextStatus as ReviewStatus;
        item.updated_at = now;
      }
    }
  } else if ((LEDGER_SIMPLE_SECTIONS as readonly string[]).includes(rawSec)) {
    const sec = rawSec as LedgerSimpleSection;
    let resolvedKey = assertSafeObjectKey(key, `${sec} key`);
    let prev =
      hasOwn(ledger[sec], resolvedKey) && isPlainRecord(ledger[sec][resolvedKey])
        ? ledger[sec][resolvedKey]
        : undefined;
    if (!prev && sec === 'data_reviews') {
      resolvedKey = assertSafeObjectKey(resolveProactiveDataReviewKey(ctx, key), `${sec} key`);
      prev =
        hasOwn(ledger[sec], resolvedKey) && isPlainRecord(ledger[sec][resolvedKey])
          ? ledger[sec][resolvedKey]
          : undefined;
    }
    if (!prev) {
      if (sec === 'level_entity_reviews') {
        const parts = resolvedKey.split('::').map((p) => p.trim());
        if (parts.length < 2 || parts.some((p) => !p)) {
          throw Object.assign(
            new Error(
              `Invalid level_entity_reviews key '${key}'. Use '<sceneOrLevelId>::<kind>::<id>' (or '<sceneId>::<id>'), or log a level-scoped general_notes delivery with scope="level" and levelId.`
            ),
            { statusCode: 400 }
          );
        }
      }
      const cleanNote = typeof payload.note === 'string' ? payload.note.trim() : '';
      ledger[sec][resolvedKey] = {
        status: 're-review',
        source: 'agent',
        tags: [],
        note: cleanNote,
        agent_fix: agentFix,
        updated_at: now,
      };
      updated = {
        section: sec,
        key: resolvedKey,
        created: true,
        source: 'agent',
        status: 're-review',
        agent_fix: agentFix,
      };
    } else {
      const nextStatus: ReviewStatus =
        prev.status === 'edit' || prev.status === 'redo' || prev.status === 'unreviewed'
          ? 're-review'
          : prev.status;
      const archived = prev.agent_fix
        ? archiveAgentFix(prev.previous_agent_fixes, prev.agent_fix)
        : prev.previous_agent_fixes;
      ledger[sec][resolvedKey] = {
        ...prev,
        status: nextStatus,
        ...(archived?.length ? { previous_agent_fixes: archived } : {}),
        agent_fix: agentFix,
        updated_at: now,
      };
      updated = { section: sec, key: resolvedKey, status: nextStatus, agent_fix: agentFix };
    }
  } else if (rawSec === 'custom_reviews' || rawSec === 'custom') {
    const tabId = String(payload.tabId || '').trim();
    if (!tabId || !VALID_CUSTOM_TAB_RE.test(tabId)) {
      throw Object.assign(new Error('Missing or invalid tabId for custom_reviews'), { statusCode: 400 });
    }
    assertSafeObjectKey(key, 'custom_reviews key');
    const prev =
      hasOwn(ledger.custom_reviews, tabId) &&
      isPlainRecord(ledger.custom_reviews[tabId]) &&
      hasOwn(ledger.custom_reviews[tabId], key) &&
      isPlainRecord(ledger.custom_reviews[tabId][key])
        ? ledger.custom_reviews[tabId][key]
        : undefined;
    if (!prev) {
      const tabExistsOnDisk = fs.existsSync(path.join(ctx.gameDir, '.mise-maker', 'tabs', `${tabId}.tsx`));
      const tabExistsInLedger = hasOwn(ledger.custom_reviews, tabId) && isPlainRecord(ledger.custom_reviews[tabId]);
      if (!tabExistsOnDisk && !tabExistsInLedger) {
        throw Object.assign(new Error(`Custom tab '${tabId}' not found under .mise-maker/tabs/.`), {
          statusCode: 404,
        });
      }
      if (!ledger.custom_reviews[tabId]) {
        ledger.custom_reviews[tabId] = {};
      }
      const cleanNote = typeof payload.note === 'string' ? payload.note.trim() : '';
      ledger.custom_reviews[tabId][key] = {
        status: 're-review',
        source: 'agent',
        tags: [],
        note: cleanNote,
        agent_fix: agentFix,
        updated_at: now,
      };
      updated = {
        section: 'custom_reviews',
        tabId,
        key,
        created: true,
        source: 'agent',
        status: 're-review',
        agent_fix: agentFix,
      };
    } else {
      const nextStatus: ReviewStatus =
        prev.status === 'edit' || prev.status === 'redo' || prev.status === 'unreviewed'
          ? 're-review'
          : prev.status;
      const archived = prev.agent_fix
        ? archiveAgentFix(prev.previous_agent_fixes, prev.agent_fix)
        : prev.previous_agent_fixes;
      ledger.custom_reviews[tabId][key] = {
        ...prev,
        status: nextStatus,
        ...(archived?.length ? { previous_agent_fixes: archived } : {}),
        agent_fix: agentFix,
        updated_at: now,
      };
      updated = { section: 'custom_reviews', tabId, key, status: nextStatus, agent_fix: agentFix };
    }
  } else if (rawSec === 'capture_reviews' || rawSec === 'captures' || rawSec === 'capture_annotation') {
    assertSafeObjectKey(key, 'capture_reviews key');
    const entry =
      hasOwn(ledger.capture_reviews, key) && isPlainRecord(ledger.capture_reviews[key])
        ? ledger.capture_reviews[key]
        : undefined;
    if (!entry) {
      throw Object.assign(new Error(`Capture review not found: ${key}`), { statusCode: 404 });
    }
    if (payload.annotationId) {
      const ann = (entry.annotations || []).find((a) => a.id === payload.annotationId);
      if (!ann) {
        throw Object.assign(
          new Error(`Annotation '${payload.annotationId}' not found on capture '${key}'`),
          { statusCode: 404 }
        );
      }
      if (ann.agent_fix) {
        const archived = archiveAgentFix(ann.previous_agent_fixes, ann.agent_fix);
        if (archived) ann.previous_agent_fixes = archived;
      }
      ann.agent_fix = agentFix;
      ann.updated_at = now;
      entry.updated_at = now;
      updated = {
        section: 'capture_reviews',
        key,
        annotationId: ann.id,
        status: ann.status,
        agent_fix: agentFix,
      };
    } else {
      const nextStatus: ReviewStatus =
        entry.status === 'edit' || entry.status === 'redo' || entry.status === 'unreviewed'
          ? 're-review'
          : entry.status;
      if (entry.agent_fix) {
        const archived = archiveAgentFix(entry.previous_agent_fixes, entry.agent_fix);
        if (archived) entry.previous_agent_fixes = archived;
      }
      entry.status = nextStatus;
      entry.agent_fix = agentFix;
      entry.updated_at = now;
      updated = { section: 'capture_reviews', key, status: nextStatus, agent_fix: agentFix };
    }
  } else if (rawSec === 'general_notes' || rawSec === 'general' || rawSec === 'general_feedback') {
    if (!key || key === 'new') {
      const noteText =
        String(payload.note || '').trim() ||
        (summary.length > 120 ? `${summary.slice(0, 119)}…` : summary);
      const category =
        typeof payload.category === 'string' && payload.category.trim()
          ? payload.category.trim().slice(0, 48)
          : 'Gameplay';
      const scope: GeneralNoteScope =
        payload.scope && VALID_GENERAL_SCOPES.has(payload.scope) ? payload.scope : 'game';
      const levelId =
        scope === 'level' && typeof payload.levelId === 'string' && payload.levelId.trim()
          ? payload.levelId.trim()
          : undefined;
      const createdId = `gnote_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const createdNote: GeneralFeedbackNote = {
        id: createdId,
        scope,
        source: 'agent',
        ...(levelId ? { level_id: levelId } : {}),
        category,
        note: noteText,
        status: 're-review',
        created_at: now,
        agent_fix: agentFix,
        ...(payload.resolvedCommit ? { commit: payload.resolvedCommit } : {}),
        updated_at: now,
      };
      const list = Array.isArray(ledger.general_notes) ? [...ledger.general_notes] : [];
      list.unshift(createdNote);
      ledger.general_notes = list;
      const granularityHint = detectBundledDeliveryHint(noteText, summary);
      updated = {
        section: 'general_notes',
        key: createdId,
        created: true,
        source: 'agent',
        status: createdNote.status,
        agent_fix: agentFix,
        ...(granularityHint ? { granularity_hint: granularityHint } : {}),
      };
    } else {
      const note = (ledger.general_notes || []).find((n) => n.id === key);
      if (!note) {
        throw Object.assign(new Error(`General feedback note not found: ${key}`), { statusCode: 404 });
      }
      if (note.agent_fix) {
        const archived = archiveAgentFix(note.previous_agent_fixes, note.agent_fix);
        if (archived) note.previous_agent_fixes = archived;
      }
      note.status = 're-review';
      note.agent_fix = agentFix;
      if (payload.resolvedCommit) {
        note.commit = payload.resolvedCommit;
      }
      note.updated_at = now;
      updated = { section: 'general_notes', key, status: note.status, agent_fix: agentFix };
    }
  } else if (rawSec === 'level_pins') {
    const pin = (ledger.level_pins || []).find((p) => p.id === key);
    if (!pin) {
      throw Object.assign(new Error(`Level pin not found: ${key}`), { statusCode: 404 });
    }
    if (pin.agent_fix) {
      const archived = archiveAgentFix(pin.previous_agent_fixes, pin.agent_fix);
      if (archived) pin.previous_agent_fixes = archived;
    }
    pin.agent_fix = agentFix;
    pin.updated_at = now;
    updated = { section: 'level_pins', key, status: pin.status, agent_fix: agentFix };
  } else {
    throw Object.assign(new Error(`Unsupported review section: ${rawSec}`), { statusCode: 400 });
  }

  const saved = writeLedgerAtomic(ctx.ledgerPath, ledger);
  cache.ledger = saved;
  if (cleanVerificationCapture && !verificationCaptureExists) {
    updated.verification_capture_warning = `Capture '${cleanVerificationCapture}' was not found on disk under ${ctx.config.capturesDir}; verify the filename.`;
  }
  return { ledger: saved, updated };
}

export interface ProposeAssetOptionsPayload {
  targetRel: string;
  summary: string;
  group?: string | null;
  options: Array<{
    candidateRel: string;
    label?: string;
    note?: string;
    source?: string;
    provenance?: Partial<ProvenanceEntry>;
  }>;
}

function normalizeAssetTargetRel(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^assets\//, '');
  if (
    !cleaned ||
    cleaned.includes('\0') ||
    cleaned.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
  ) {
    throw Object.assign(new Error(`Invalid targetRel path: '${raw}'`), { statusCode: 400 });
  }
  return cleaned;
}

/**
 * Registers 1–12 staged candidate options for an existing or brand-new canonical asset slot.
 * Transitions open/new items to `re-review` and NEVER sets `approved` (Human Quality Gate).
 */
export async function proposeAssetOptions(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: ProposeAssetOptionsPayload
): Promise<{
  ledger: ReviewLedger;
  item: AssetItem | null;
  key: string;
  targetRel: string;
  isNewAsset: boolean;
  optionCount: number;
  proposal: AssetProposal;
}> {
  if (!ctx.stagingDir) {
    throw Object.assign(new Error('Staging directory (stagingDir) is not configured in studio.config.json'), {
      statusCode: 400,
    });
  }
  const targetRel = normalizeAssetTargetRel(payload.targetRel);
  const summary = String(payload.summary || '').trim();
  if (!summary) {
    throw Object.assign(new Error('Missing proposal summary'), { statusCode: 400 });
  }
  if (!Array.isArray(payload.options) || payload.options.length === 0) {
    throw Object.assign(new Error('Provide at least 1 option in options[]'), { statusCode: 400 });
  }
  if (payload.options.length > 12) {
    throw Object.assign(new Error('At most 12 options can be proposed at once'), { statusCode: 400 });
  }

  const normalizedOptions: AssetProposalOption[] = [];
  const seenRels = new Set<string>();
  let inferredModality = classifyModality(path.extname(targetRel).toLowerCase());

  for (const rawOpt of payload.options) {
    const candidateRel = String(rawOpt?.candidateRel || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/^assets\/_staging\//, '');
    if (!candidateRel) {
      throw Object.assign(new Error('Each option must specify a non-empty candidateRel'), { statusCode: 400 });
    }
    if (seenRels.has(candidateRel)) continue;

    // Validate candidate exists strictly inside assets/_staging/
    const resolvedCand = resolveSafeFile(ctx, 'staging', candidateRel);
    const candModality = classifyModality(path.extname(resolvedCand).toLowerCase());
    if (!candModality) {
      throw Object.assign(
        new Error(`Unsupported asset extension for staged candidate '${candidateRel}'`),
        { statusCode: 400 }
      );
    }
    if (!inferredModality) inferredModality = candModality;
    seenRels.add(candidateRel);

    const label =
      typeof rawOpt.label === 'string' && rawOpt.label.trim()
        ? rawOpt.label.trim()
        : path.basename(candidateRel, path.extname(candidateRel));
    const note = typeof rawOpt.note === 'string' && rawOpt.note.trim() ? rawOpt.note.trim() : undefined;
    const source = typeof rawOpt.source === 'string' && rawOpt.source.trim() ? rawOpt.source.trim() : undefined;

    let provenance: ProvenanceEntry | undefined;
    if (rawOpt.provenance && typeof rawOpt.provenance === 'object') {
      const p = rawOpt.provenance;
      provenance = {
        source_type: String(p.source_type || 'other'),
        license: String(p.license || 'Unspecified'),
        author: String(p.author || 'Unknown'),
        pack_name: String(p.pack_name || ''),
        source_url: String(p.source_url || ''),
        attribution_required: Boolean(p.attribution_required),
        ...(p.finish_mode ? { finish_mode: String(p.finish_mode) } : {}),
      };
    }

    normalizedOptions.push({
      candidateRel,
      label,
      ...(note ? { note } : {}),
      ...(source ? { source } : {}),
      ...(provenance ? { provenance } : {}),
    });
  }

  if (normalizedOptions.length === 0) {
    throw Object.assign(new Error('No valid options remained after validation'), { statusCode: 400 });
  }

  const now = new Date().toISOString();
  const key = assertSafeObjectKey(`assets/${targetRel}`, 'asset key');
  const targetAbsPath = resolveContainedPath(ctx.assetsDir, targetRel, {
    label: 'asset target',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  const isNewAsset = !fs.existsSync(targetAbsPath);

  const proposal: AssetProposal = {
    summary,
    proposed_at: now,
    options: normalizedOptions,
  };
  const agentFix: AgentFixMetadata = {
    summary,
    addressed_at: now,
  };

  await withKeyedLock(canonicalPath(ctx.ledgerPath), () => {
    const ledger = readLedgerSync(ctx.ledgerPath);
    const prev = (hasOwn(ledger.assets, key) && isPlainRecord(ledger.assets[key])
      ? ledger.assets[key]
      : {
          sha256: '',
          modality: inferredModality || 'visual',
          status: 're-review',
          tags: [],
          note: '',
          target_tier: '',
          winner_candidate: null,
          previous_notes: [],
        }) as Record<string, unknown>;

    const prevStatus = String(prev.status || 'unreviewed');
    const prevNote = typeof prev.note === 'string' ? prev.note : '';
    const prevTags = Array.isArray(prev.tags) ? (prev.tags as string[]) : [];
    const prevNotes = Array.isArray(prev.previous_notes)
      ? ([...(prev.previous_notes as Array<Record<string, unknown>>)])
      : [];

    // Archive prior agent-directed critique when transitioning edit/redo -> re-review
    if ((prevStatus === 'edit' || prevStatus === 'redo') && (prevNote.trim() || prevTags.length > 0)) {
      prevNotes.push({
        status: prevStatus,
        tags: [...prevTags],
        note: prevNote,
        target_tier: typeof prev.target_tier === 'string' ? prev.target_tier : '',
        updated_at: typeof prev.updated_at === 'string' ? prev.updated_at : now,
      });
      prev.note = '';
    }

    prev.modality = prev.modality || inferredModality || 'visual';
    prev.status = 're-review';
    prev.proposal = proposal;
    prev.agent_fix = agentFix;
    if (payload.group !== undefined) {
      const nextGroup = normalizeAssetGroup(payload.group);
      if (nextGroup) prev.group = nextGroup;
      else delete prev.group;
    }
    prev.previous_notes = prevNotes.slice(-MAX_PREVIOUS_NOTES);
    prev.updated_at = now;
    ledger.assets[key] = prev;

    writeLedgerAtomic(ctx.ledgerPath, ledger);
  });
  const scanned = await rescanAssets(ctx, cache);
  const item = scanned.items.find((i) => i.key === key) || null;
  return {
    ledger: scanned.ledger,
    item,
    key,
    targetRel,
    isNewAsset,
    optionCount: normalizedOptions.length,
    proposal,
  };
}

export interface PromoteAssetOptionPayload {
  key?: string;
  candidateRel: string;
  targetRel: string;
  /** Human-only studio UI option; agents calling promote-seed always pass false. */
  approve?: boolean;
  /** Remove staged candidate files belonging to this asset after promoting. */
  cleanupUnchosen?: boolean;
}

/**
 * Promotes a winning staged candidate from `assets/_staging/` into canonical `assets/`,
 * optionally merges option provenance into `assets/provenance.json`, cleans up staging copies,
 * clears the active proposal, and rescans assets.
 */
export async function promoteAssetOption(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: PromoteAssetOptionPayload
): Promise<{
  ledger: ReviewLedger;
  items: AssetItem[];
  key: string;
  targetRel: string;
  candidateRel: string;
  approved: boolean;
  cleanedFiles: string[];
  provenanceUpdated: boolean;
}> {
  const candidateRel = String(payload.candidateRel || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^assets\/_staging\//, '');
  if (!candidateRel) {
    throw Object.assign(new Error('Missing candidateRel'), { statusCode: 400 });
  }
  const targetRel = normalizeAssetTargetRel(payload.targetRel);
  const candPath = resolveSafeFile(ctx, 'staging', candidateRel);

  const targetPath = resolveContainedPath(ctx.assetsDir, targetRel, {
    label: 'asset target',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  const key = assertSafeObjectKey(payload.key?.trim() || `assets/${targetRel}`, 'asset key');
  const preLedger = readLedgerSync(ctx.ledgerPath);
  const prevEntry =
    hasOwn(preLedger.assets, key) && isPlainRecord(preLedger.assets[key])
      ? preLedger.assets[key]
      : undefined;
  const prevProposal = prevEntry?.proposal as AssetProposal | undefined;

  // Collect candidate rels for optional cleanup and find matching option provenance
  const existingItem = cache.items.find((i) => i.key === key || i.rel === targetRel);
  const cleanupRels = new Set<string>([candidateRel]);
  let matchedProvenance: ProvenanceEntry | undefined;

  if (prevProposal?.options) {
    for (const opt of prevProposal.options) {
      cleanupRels.add(opt.candidateRel);
      if (opt.candidateRel === candidateRel && opt.provenance) {
        matchedProvenance = opt.provenance;
      }
    }
  }
  if (existingItem?.candidates) {
    for (const cand of existingItem.candidates) {
      cleanupRels.add(cand.rel);
      if (cand.rel === candidateRel && !matchedProvenance && cand.provenance) {
        matchedProvenance = cand.provenance;
      }
    }
  }

  // Atomically copy winning candidate to canonical assets/
  writeFileAtomic(targetPath, fs.readFileSync(candPath));

  let provenanceUpdated = false;
  if (matchedProvenance) {
    upsertAssetProvenance(ctx, targetRel, matchedProvenance);
    provenanceUpdated = true;
  }

  // Optional staging cleanup (strictly inside assets/_staging/)
  const cleanedFiles: string[] = [];
  if (payload.cleanupUnchosen && ctx.stagingDir) {
    for (const relToClean of cleanupRels) {
      try {
        const safePath = resolveSafeFile(ctx, 'staging', relToClean);
        fs.unlinkSync(safePath);
        cleanedFiles.push(relToClean);
      } catch {
        // Ignore already-deleted or invalid staging entries
      }
    }
  }

  // Update ledger before rescan so rescan picks up the new SHA-256 and target status cleanly
  await withKeyedLock(canonicalPath(ctx.ledgerPath), () => {
    const ledger = readLedgerSync(ctx.ledgerPath);
    const now = new Date().toISOString();
    const modality = classifyModality(path.extname(targetRel).toLowerCase()) || 'visual';
    const entry = (hasOwn(ledger.assets, key) && isPlainRecord(ledger.assets[key])
      ? ledger.assets[key]
      : {
          sha256: '',
          modality,
          status: 're-review',
          tags: [],
          note: '',
          target_tier: '',
          winner_candidate: null,
          previous_notes: [],
        }) as Record<string, unknown>;

    delete entry.proposal;
    entry.winner_candidate = null;
    if (payload.approve) {
      entry.status = 'approved';
      delete entry.agent_fix;
    } else {
      entry.status = 're-review';
    }
    // Clear old sha256 so scanAssetsNode writes the promoted file's fresh digest without re-flipping approved -> re-review
    entry.sha256 = '';
    entry.updated_at = now;
    ledger.assets[key] = entry;
    writeLedgerAtomic(ctx.ledgerPath, ledger);
  });

  const scanned = await rescanAssets(ctx, cache);
  return {
    ledger: scanned.ledger,
    items: scanned.items,
    key,
    targetRel,
    candidateRel,
    approved: Boolean(payload.approve),
    cleanedFiles,
    provenanceUpdated,
  };
}
