import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import {
  countOpenCaptureIssues,
  hasWholeCaptureTask,
  isArchivedCaptureRel,
} from '../src/shared/reviewQueue.ts';
import type {
  BevySnapshot,
  CaptureGalleryItem,
  CaptureGitMeta,
  CaptureLogTailEntry,
  CaptureMeta,
  CaptureReproMeta,
  CaptureReviewEntry,
  CaptureSessionSummary,
  CaptureUiElementHit,
  CaptureViewpoint,
  CaptureWatchStatus,
  ReviewLedger,
} from '../src/shared/types.ts';
import { canonicalPath, expandTilde, writeFileAtomic, writeJsonAtomic } from './atomicFs.ts';
import { callBevyRemote } from './bevyProxy.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveSafeFile } from './files.ts';
import { type LedgerStateCache, readLedgerSync, removeCaptureReview, writeLedgerAtomic } from './ledger.ts';
import { resolveContainedPath } from './security.ts';
import { SseClientHub } from './sseWatcher.ts';

const VIDEO_EXT_RE = /\.(mp4|webm|mov)$/i;
const CAPTURE_MEDIA_EXT_RE = /\.(png|jpg|jpeg|webp|mp4|webm|mov)$/i;
const MAX_CROP_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_MEDIA_INGEST_BYTES = 100 * 1024 * 1024; // 100 MB for video clips & screenshots
const RESERVED_CAPTURE_DIRS = new Set(['_crops', '_archive', '_refs']);
const VIEWPOINTS_FILE_NAME = '_viewpoints.json';
const SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;

export interface CaptureEnrichmentHooks {
  getRecentLogTail?: () => CaptureLogTailEntry[];
  getLiveFps?: () => number | undefined;
}

const gitMetaCache = new Map<string, { ts: number; value: CaptureGitMeta | null }>();
const GIT_META_TTL_MS = 5000;

function readCachedGitMeta(gameDir: string): CaptureGitMeta | null {
  const now = Date.now();
  const cached = gitMetaCache.get(gameDir);
  if (cached && now - cached.ts < GIT_META_TTL_MS) {
    return cached.value;
  }
  let value: CaptureGitMeta | null = null;
  try {
    const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: gameDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1200,
    }).trim();
    if (head) {
      let branch: string | undefined;
      try {
        const rawBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
          cwd: gameDir,
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 1200,
        }).trim();
        if (rawBranch && rawBranch !== 'HEAD') branch = rawBranch;
      } catch {
        // ignore detached HEAD
      }
      let dirty = false;
      try {
        const statusOut = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
          cwd: gameDir,
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 1200,
        }).trim();
        dirty = statusOut.length > 0;
      } catch {
        // ignore
      }
      value = { head, ...(dirty ? { dirty: true } : {}), ...(branch ? { branch } : {}) };
    }
  } catch {
    value = null;
  }
  gitMetaCache.set(gameDir, { ts: now, value });
  return value;
}

export function enrichCaptureMeta(
  ctx: ResolvedStudioContext,
  meta: CaptureMeta | null,
  hooks?: CaptureEnrichmentHooks
): CaptureMeta {
  const base: CaptureMeta = meta ? { ...meta } : { captured_at: new Date().toISOString(), source: 'unknown' };
  if (!base.git) {
    const git = readCachedGitMeta(ctx.gameDir);
    if (git) base.git = git;
  }
  if (!base.logs_tail && hooks?.getRecentLogTail) {
    const tail = hooks.getRecentLogTail();
    if (Array.isArray(tail) && tail.length > 0) {
      base.logs_tail = tail.slice(-12);
    }
  }
  if (typeof base.fps !== 'number' && hooks?.getLiveFps) {
    const fps = hooks.getLiveFps();
    if (typeof fps === 'number' && Number.isFinite(fps) && fps > 0) {
      base.fps = Math.round(fps * 10) / 10;
    }
  }
  return base;
}

export function isVideoCaptureRel(relOrName: string): boolean {
  return VIDEO_EXT_RE.test(relOrName);
}

const activeSessionByGameDir = new Map<string, string>();

function emptyReview(): CaptureReviewEntry {
  return {
    status: 'unreviewed',
    tags: [],
    note: '',
    annotations: [],
    updated_at: '',
  };
}

export function formatSessionId(label?: string, now = new Date()): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const base = [
    now.getFullYear(),
    '-',
    pad(now.getMonth() + 1),
    '-',
    pad(now.getDate()),
    '_',
    pad(now.getHours()),
    '-',
    pad(now.getMinutes()),
  ].join('');
  const cleanLabel = (label || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleanLabel ? `${base}_${cleanLabel}` : base;
}

export function validateSessionId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || !SESSION_ID_RE.test(trimmed) || RESERVED_CAPTURE_DIRS.has(trimmed) || trimmed.includes('..')) {
    throw Object.assign(new Error(`Invalid capture session id '${raw}'`), { statusCode: 400 });
  }
  return trimmed;
}

export function formatSessionLabel(sessionId: string): string {
  // e.g. "2026-12-12_21-45-30_boss-lighting" -> "2026-12-12 21:45:30 · boss-lighting"
  const m = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})(?:-(\d{2}))?(?:_(.+))?$/.exec(sessionId);
  if (m) {
    const time = m[4] ? `${m[2]}:${m[3]}:${m[4]}` : `${m[2]}:${m[3]}`;
    return m[5] ? `${m[1]} ${time} · ${m[5]}` : `${m[1]} ${time}`;
  }
  return sessionId;
}

export function startCaptureSession(ctx: ResolvedStudioContext, label?: string): string {
  let id = formatSessionId(label);
  const existing = activeSessionByGameDir.get(ctx.gameDir);
  if (existing === id && !label) {
    // Same minute — append seconds so each explicit Play / + New Session gets a distinct folder
    const d = new Date();
    const sec = String(d.getSeconds()).padStart(2, '0');
    id = `${id}-${sec}`;
  }
  activeSessionByGameDir.set(ctx.gameDir, id);
  return id;
}

export function getActiveCaptureSession(ctx: ResolvedStudioContext): string {
  const existing = activeSessionByGameDir.get(ctx.gameDir);
  if (existing) return existing;
  // Reuse newest non-archived session folder if one already exists on disk; otherwise create one
  if (fs.existsSync(ctx.capturesDir)) {
    const dirs = fs
      .readdirSync(ctx.capturesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !RESERVED_CAPTURE_DIRS.has(d.name))
      .map((d) => {
        try {
          return { name: d.name, mtimeMs: fs.statSync(path.join(ctx.capturesDir, d.name)).mtimeMs };
        } catch {
          return { name: d.name, mtimeMs: 0 };
        }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    if (dirs.length > 0) {
      activeSessionByGameDir.set(ctx.gameDir, dirs[0].name);
      return dirs[0].name;
    }
  }
  const fresh = formatSessionId();
  activeSessionByGameDir.set(ctx.gameDir, fresh);
  return fresh;
}

export function clearActiveCaptureSession(gameDir: string): void {
  activeSessionByGameDir.delete(gameDir);
}

const MAX_REPRO_INLINE_BYTES = 32 * 1024; // 32 KB inline; larger state spills into <stem>.repro.json

function sanitizeReproMeta(
  raw: unknown,
  targetDir?: string,
  baseName?: string
): CaptureReproMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: CaptureReproMeta = {};
  if (typeof obj.seed === 'string' || typeof obj.seed === 'number') {
    out.seed = obj.seed;
  }
  if (obj.url_params && typeof obj.url_params === 'object' && !Array.isArray(obj.url_params)) {
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.url_params as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        params[k] = String(v);
      }
    }
    if (Object.keys(params).length > 0) out.url_params = params;
  }
  if (typeof obj.replay_cmd === 'string' && obj.replay_cmd.trim()) {
    out.replay_cmd = obj.replay_cmd.trim().slice(0, 400);
  }
  if (typeof obj.state_file === 'string' && /^[a-zA-Z0-9._-]+$/.test(obj.state_file.trim())) {
    out.state_file = obj.state_file.trim();
  }
  if (obj.state && typeof obj.state === 'object' && !Array.isArray(obj.state)) {
    const serialized = JSON.stringify(obj.state, null, 2);
    if (serialized.length <= MAX_REPRO_INLINE_BYTES) {
      out.state = obj.state as Record<string, unknown>;
    } else if (targetDir && baseName) {
      const sidecarName = `${baseName}.repro.json`;
      const sidecarPath = path.join(targetDir, sidecarName);
      writeFileAtomic(sidecarPath, serialized + '\n');
      out.state_file = sidecarName;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const KNOWN_META_KEYS = new Set([
  'captured_at',
  'source',
  'engine',
  'paused_on_capture',
  'level_id',
  'room_id',
  'scene',
  'duration_sec',
  'fps',
  'camera',
  'viewport',
  'player',
  'entities',
  'markers',
  'git',
  'logs_tail',
  'ui_elements',
  'extra',
  'repro',
]);

function sanitizeUiElements(raw: unknown): CaptureUiElementHit[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CaptureUiElementHit[] = [];
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const selector = typeof obj.selector === 'string' ? obj.selector.trim().slice(0, 120) : '';
    const tag = typeof obj.tag === 'string' ? obj.tag.trim().toLowerCase().slice(0, 24) : '';
    const rectObj =
      obj.rect && typeof obj.rect === 'object' && !Array.isArray(obj.rect)
        ? (obj.rect as Record<string, unknown>)
        : null;
    if (!selector || !tag || !rectObj) continue;
    const x = Number(rectObj.x);
    const y = Number(rectObj.y);
    const w = Number(rectObj.w);
    const h = Number(rectObj.h);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    const clamp = (n: number) => Math.max(0, Math.min(1, Math.round(n * 10000) / 10000));
    out.push({
      selector,
      tag,
      rect: { x: clamp(x), y: clamp(y), w: clamp(w), h: clamp(h) },
      ...(typeof obj.text === 'string' && obj.text.trim() ? { text: obj.text.trim().slice(0, 64) } : {}),
      ...(typeof obj.zIndex === 'string' && obj.zIndex.trim() ? { zIndex: obj.zIndex.trim().slice(0, 20) } : {}),
      ...(typeof obj.fontSize === 'string' && obj.fontSize.trim() ? { fontSize: obj.fontSize.trim().slice(0, 20) } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeGitMeta(raw: unknown): CaptureGitMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const head = typeof obj.head === 'string' ? obj.head.trim().slice(0, 40) : '';
  if (!head) return undefined;
  return {
    head,
    ...(obj.dirty === true ? { dirty: true } : {}),
    ...(typeof obj.branch === 'string' && obj.branch.trim() ? { branch: obj.branch.trim().slice(0, 80) } : {}),
  };
}

function sanitizeLogsTail(raw: unknown): CaptureLogTailEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CaptureLogTailEntry[] = [];
  for (const item of raw.slice(-16)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 320) : '';
    if (!text) continue;
    const level: CaptureLogTailEntry['level'] =
      obj.level === 'error' || obj.level === 'warn' ? obj.level : 'info';
    out.push({
      ...(typeof obj.ts === 'string' && obj.ts ? { ts: obj.ts } : {}),
      level,
      ...(typeof obj.stream === 'string' && obj.stream ? { stream: obj.stream } : {}),
      text,
    });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeCaptureMeta(
  rawIn: Partial<CaptureMeta> & Record<string, unknown>,
  opts: {
    defaultSource?: CaptureMeta['source'];
    targetDir?: string;
    baseName?: string;
    loadReproSidecarDir?: string;
  } = {}
): CaptureMeta {
  const repro = sanitizeReproMeta(rawIn.repro, opts.targetDir, opts.baseName);
  if (repro?.state_file && !repro.state && opts.loadReproSidecarDir) {
    const sidecarPath = path.join(opts.loadReproSidecarDir, repro.state_file);
    if (fs.existsSync(sidecarPath)) {
      try {
        const parsedSidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf-8'));
        if (parsedSidecar && typeof parsedSidecar === 'object' && !Array.isArray(parsedSidecar)) {
          repro.state = parsedSidecar as Record<string, unknown>;
        }
      } catch {
        // ignore malformed sidecar
      }
    }
  }

  const extraObj: Record<string, unknown> = {};
  if (rawIn.extra && typeof rawIn.extra === 'object' && !Array.isArray(rawIn.extra)) {
    Object.assign(extraObj, rawIn.extra as Record<string, unknown>);
  }
  for (const [k, v] of Object.entries(rawIn)) {
    if (!KNOWN_META_KEYS.has(k) && v !== undefined) {
      extraObj[k] = v;
    }
  }

  const validSource =
    rawIn.source === 'hotkey' ||
    rawIn.source === 'studio' ||
    rawIn.source === 'batch' ||
    rawIn.source === 'import' ||
    rawIn.source === 'watch_folder'
      ? rawIn.source
      : opts.defaultSource || 'unknown';

  const markers = Array.isArray(rawIn.markers)
    ? rawIn.markers
        .filter(
          (m): m is { t_sec: number; label: string; kind?: string } =>
            Boolean(m) &&
            typeof m === 'object' &&
            typeof m.t_sec === 'number' &&
            typeof m.label === 'string'
        )
        .map((m) => ({
          t_sec: Number(m.t_sec),
          label: String(m.label),
          ...(typeof m.kind === 'string' ? { kind: m.kind } : {}),
        }))
    : undefined;

  return {
    captured_at:
      typeof rawIn.captured_at === 'string' && rawIn.captured_at
        ? rawIn.captured_at
        : opts.defaultSource
          ? new Date().toISOString()
          : '',
    source: validSource,
    ...(typeof rawIn.engine === 'string' && rawIn.engine.trim() ? { engine: rawIn.engine.trim() } : {}),
    paused_on_capture: Boolean(rawIn.paused_on_capture),
    ...(typeof rawIn.level_id === 'string' && rawIn.level_id ? { level_id: rawIn.level_id } : {}),
    ...(typeof rawIn.room_id === 'string' && rawIn.room_id ? { room_id: rawIn.room_id } : {}),
    ...(typeof rawIn.scene === 'string' && rawIn.scene ? { scene: rawIn.scene } : {}),
    ...(typeof rawIn.duration_sec === 'number' && Number.isFinite(rawIn.duration_sec)
      ? { duration_sec: rawIn.duration_sec }
      : {}),
    ...(typeof rawIn.fps === 'number' && Number.isFinite(rawIn.fps) ? { fps: rawIn.fps } : {}),
    ...(rawIn.camera && typeof rawIn.camera === 'object' ? { camera: rawIn.camera } : {}),
    ...(rawIn.viewport && typeof rawIn.viewport === 'object' ? { viewport: rawIn.viewport } : {}),
    ...(rawIn.player && typeof rawIn.player === 'object' ? { player: rawIn.player } : {}),
    ...(Array.isArray(rawIn.entities) ? { entities: rawIn.entities } : {}),
    ...(markers && markers.length > 0 ? { markers } : {}),
    ...(sanitizeGitMeta(rawIn.git) ? { git: sanitizeGitMeta(rawIn.git) } : {}),
    ...(sanitizeLogsTail(rawIn.logs_tail) ? { logs_tail: sanitizeLogsTail(rawIn.logs_tail) } : {}),
    ...(sanitizeUiElements(rawIn.ui_elements) ? { ui_elements: sanitizeUiElements(rawIn.ui_elements) } : {}),
    ...(Object.keys(extraObj).length > 0 ? { extra: extraObj } : {}),
    ...(repro ? { repro } : {}),
  };
}

function readCompanionMeta(sessionDir: string, mediaName: string): CaptureMeta | null {
  const stem = mediaName.replace(/\.[^.]+$/, '');
  const metaPath = path.join(sessionDir, `${stem}.meta.json`);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Partial<CaptureMeta> & Record<string, unknown>;
    return normalizeCaptureMeta(raw, { loadReproSidecarDir: sessionDir });
  } catch {
    return null;
  }
}

function scanSessionFolder(
  sessionDir: string,
  sessionId: string,
  relPrefix: string,
  archived: boolean,
  ledger: ReviewLedger,
  items: CaptureGalleryItem[]
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sessionDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!CAPTURE_MEDIA_EXT_RE.test(ent.name)) continue;
    if (ent.name.startsWith('.')) continue;

    const fullPath = path.join(sessionDir, ent.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.size <= 0) continue;

    const rel = `${relPrefix}/${ent.name}`;
    const review = ledger.capture_reviews?.[rel] || emptyReview();
    const meta = readCompanionMeta(sessionDir, ent.name);

    items.push({
      rel,
      name: ent.name.replace(/\.[^.]+$/, ''),
      session: sessionId,
      mediaType: VIDEO_EXT_RE.test(ent.name) ? 'video' : 'image',
      archived,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      meta,
      review,
    });
  }
}

export function listRichCaptures(
  ctx: ResolvedStudioContext,
  ledger: ReviewLedger,
  opts: { includeArchived?: boolean } = {}
): CaptureGalleryItem[] {
  if (!fs.existsSync(ctx.capturesDir)) return [];
  const entries = fs.readdirSync(ctx.capturesDir, { withFileTypes: true });
  const items: CaptureGalleryItem[] = [];

  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (ent.name.startsWith('.') || RESERVED_CAPTURE_DIRS.has(ent.name)) continue;
    scanSessionFolder(
      path.join(ctx.capturesDir, ent.name),
      ent.name,
      ent.name,
      false,
      ledger,
      items
    );
  }

  if (opts.includeArchived) {
    const archiveDir = path.join(ctx.capturesDir, '_archive');
    if (fs.existsSync(archiveDir)) {
      const archivedDirs = fs.readdirSync(archiveDir, { withFileTypes: true });
      for (const ent of archivedDirs) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        scanSessionFolder(
          path.join(archiveDir, ent.name),
          ent.name,
          `_archive/${ent.name}`,
          true,
          ledger,
          items
        );
      }
    }
  }

  // Newest captures first for instant playtest review
  items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
  return items;
}

export function summarizeCaptureSessions(
  ctx: ResolvedStudioContext,
  items: CaptureGalleryItem[],
  opts: { includeArchived?: boolean } = {}
): CaptureSessionSummary[] {
  const activeId = activeSessionByGameDir.get(ctx.gameDir) || null;
  const map = new Map<string, CaptureSessionSummary>();

  for (const item of items) {
    const key = `${item.archived ? 'arch:' : ''}${item.session}`;
    const openAnns = (item.review.annotations || []).filter((a) => a.status === 'open').length;
    const wholeTask = hasWholeCaptureTask(item.review) ? 1 : 0;
    const itemTaskCount = openAnns + wholeTask;
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
      existing.openCount += itemTaskCount;
      if (item.mtimeMs > existing.latestMtimeMs) existing.latestMtimeMs = item.mtimeMs;
    } else {
      map.set(key, {
        id: item.session,
        label: formatSessionLabel(item.session),
        count: 1,
        openCount: itemTaskCount,
        latestMtimeMs: item.mtimeMs,
        archived: Boolean(item.archived),
        active: !item.archived && activeId === item.session,
      });
    }
  }

  // Also include an explicitly started empty active session so the user sees it immediately
  if (activeId && !map.has(activeId)) {
    map.set(activeId, {
      id: activeId,
      label: formatSessionLabel(activeId),
      count: 0,
      openCount: 0,
      latestMtimeMs: Date.now(),
      archived: false,
      active: true,
    });
  }

  // Include archived count/sessions on disk even if includeArchived is false? Only when requested.
  if (opts.includeArchived) {
    const archiveDir = path.join(ctx.capturesDir, '_archive');
    if (fs.existsSync(archiveDir)) {
      for (const ent of fs.readdirSync(archiveDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const key = `arch:${ent.name}`;
        if (!map.has(key)) {
          map.set(key, {
            id: ent.name,
            label: formatSessionLabel(ent.name),
            count: 0,
            openCount: 0,
            latestMtimeMs: 0,
            archived: true,
            active: false,
          });
        }
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.archived !== b.archived) return a.archived ? 1 : -1;
    if (a.active !== b.active) return a.active ? -1 : 1;
    return b.latestMtimeMs - a.latestMtimeMs || b.id.localeCompare(a.id);
  });
}

export function countArchivedSessions(ctx: ResolvedStudioContext): number {
  const archiveDir = path.join(ctx.capturesDir, '_archive');
  if (!fs.existsSync(archiveDir)) return 0;
  try {
    return fs
      .readdirSync(archiveDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.')).length;
  } catch {
    return 0;
  }
}

export function saveCropPng(
  ctx: ResolvedStudioContext,
  annotationId: string,
  pngBase64: string
): string {
  if (!annotationId || !/^[a-zA-Z0-9_-]{1,80}$/.test(annotationId)) {
    throw Object.assign(new Error('Invalid annotationId'), { statusCode: 400 });
  }
  const stripped = pngBase64.replace(/^data:image\/png;base64,/, '').trim();
  if (!stripped) {
    throw Object.assign(new Error('Empty PNG payload'), { statusCode: 400 });
  }
  const buf = Buffer.from(stripped, 'base64');
  if (buf.length === 0 || buf.length > MAX_CROP_BYTES) {
    throw Object.assign(new Error('Crop PNG payload out of bounds'), { statusCode: 400 });
  }
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(pngSig)) {
    throw Object.assign(new Error('Invalid PNG signature'), { statusCode: 400 });
  }

  const fileName = `${annotationId}.png`;
  const target = resolveContainedPath(ctx.capturesDir, path.join('_crops', fileName), {
    label: 'capture crop',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFileAtomic(target, buf);
  return `_crops/${fileName}`;
}

export function removeCropPngSafe(ctx: ResolvedStudioContext, cropRel?: string): void {
  if (!cropRel || !cropRel.startsWith('_crops/')) return;
  try {
    const full = resolveSafeFile(ctx, 'capture', cropRel);
    fs.unlinkSync(full);
  } catch {
    // Already removed or missing
  }
}

export function saveOverviewPng(
  ctx: ResolvedStudioContext,
  captureRel: string,
  pngBase64: string
): string {
  const hash = crypto.createHash('sha1').update(captureRel).digest('hex').slice(0, 12);
  return saveCropPng(ctx, `ov_${hash}`, pngBase64);
}

export function saveReferencePng(
  ctx: ResolvedStudioContext,
  refId: string,
  dataUrlOrBase64: string
): string {
  if (!refId || !/^[a-zA-Z0-9_-]{1,80}$/.test(refId)) {
    throw Object.assign(new Error('Invalid reference image id'), { statusCode: 400 });
  }
  const stripped = dataUrlOrBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  if (!stripped) {
    throw Object.assign(new Error('Empty reference image payload'), { statusCode: 400 });
  }
  const buf = Buffer.from(stripped, 'base64');
  if (buf.length === 0 || buf.length > MAX_CROP_BYTES) {
    throw Object.assign(new Error('Reference image payload out of bounds'), { statusCode: 400 });
  }
  let ext = '';
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length >= 8 && buf.subarray(0, 8).equals(pngSig)) {
    ext = '.png';
  } else if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    ext = '.jpg';
  } else if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    ext = '.webp';
  } else {
    throw Object.assign(new Error('Unsupported reference image signature (expected PNG, JPG, or WebP)'), {
      statusCode: 400,
    });
  }
  const fileName = `${refId}${ext}`;
  const target = resolveContainedPath(ctx.capturesDir, path.join('_refs', fileName), {
    label: 'capture reference image',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFileAtomic(target, buf);
  return `_refs/${fileName}`;
}

export function removeReferencePngSafe(ctx: ResolvedStudioContext, refRel?: string): void {
  if (!refRel || !refRel.startsWith('_refs/')) return;
  try {
    const full = resolveSafeFile(ctx, 'capture', refRel);
    fs.unlinkSync(full);
  } catch {
    // Already removed or missing
  }
}

function formatTimestampName(prefix = 'playtest'): string {
  const d = new Date();
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const stamp = [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
    '_',
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds()),
    '_',
    pad(d.getMilliseconds(), 3),
  ].join('');
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_') || 'playtest';
  return `${safePrefix}_${stamp}`;
}

async function waitForFileSettled(filePath: string, timeoutMs = 1800): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let lastSize = -1;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      try {
        const size = fs.statSync(filePath).size;
        if (size > 0 && size === lastSize) {
          return true;
        }
        lastSize = size;
      } catch {
        // retry
      }
    }
    await new Promise((r) => setTimeout(r, 90));
  }
  return fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
}

export async function snapLiveCapture(
  ctx: ResolvedStudioContext,
  opts: {
    pause?: boolean;
    namePrefix?: string;
    session?: string;
    includeUi?: boolean;
    requestWebCapture?: (params: {
      pause: boolean;
      namePrefix: string;
      includeUi: boolean;
    }) => Promise<{ ok: boolean; rel?: string; meta?: CaptureMeta | null; error?: string } | null>;
  } = {}
): Promise<{ ok: boolean; rel?: string; meta?: CaptureMeta; error?: string }> {
  const includeUi =
    typeof opts.includeUi === 'boolean'
      ? opts.includeUi
      : ctx.config.capture?.includeUi !== false;
  // 1. Prefer live web/SSE game bridge when connected (Three.js, Phaser, MonoGame SSE, etc.)
  if (opts.requestWebCapture) {
    const webRes = await opts.requestWebCapture({
      pause: Boolean(opts.pause),
      namePrefix: opts.namePrefix || 'playtest',
      includeUi,
    });
    if (webRes) {
      return {
        ok: webRes.ok,
        rel: webRes.rel,
        meta: webRes.meta ?? undefined,
        error: webRes.error,
      };
    }
  }

  // 2. Fall back to Bevy Remote Protocol (BRP)
  const snapResp = await callBevyRemote(ctx, 'mise/get_snapshot');
  if (!snapResp.connected) {
    return { ok: false, error: snapResp.error || 'Live game bridge is not connected' };
  }

  if (opts.pause) {
    await callBevyRemote(ctx, 'mise/set_debug', { paused: true });
  }

  const sessionId = opts.session ? validateSessionId(opts.session) : getActiveCaptureSession(ctx);
  const sessionDir = path.join(ctx.capturesDir, sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });

  const baseName = formatTimestampName(opts.namePrefix || 'playtest');
  const capResp = await callBevyRemote(ctx, 'mise/capture_view', { name: baseName });
  if (!capResp.connected || capResp.error) {
    return { ok: false, error: capResp.error || 'Failed to request Bevy screenshot' };
  }

  const resultObj = (capResp.result && typeof capResp.result === 'object'
    ? (capResp.result as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const rawRel = typeof resultObj.path === 'string' && resultObj.path ? resultObj.path : `${baseName}.png`;
  const rawImgPath = resolveContainedPath(ctx.capturesDir, rawRel, {
    label: 'Bevy capture output',
    allowRoot: false,
  });
  await waitForFileSettled(rawImgPath, 1800);
  if (!fs.existsSync(rawImgPath)) {
    return { ok: false, error: `Timed out waiting for Bevy screenshot file (${rawRel}).` };
  }

  // Move BRP screenshot into the active session folder if it landed in root capturesDir
  const fileName = path.basename(rawRel);
  const rel = `${sessionId}/${fileName}`;
  const finalImgPath = resolveContainedPath(ctx.capturesDir, rel, {
    label: 'capture screenshot',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  if (fs.existsSync(rawImgPath) && path.resolve(rawImgPath) !== path.resolve(finalImgPath)) {
    fs.mkdirSync(path.dirname(finalImgPath), { recursive: true });
    fs.renameSync(rawImgPath, finalImgPath);
  }

  const snapshot = snapResp.result as BevySnapshot | undefined;
  const viewport =
    resultObj.viewport && typeof resultObj.viewport === 'object'
      ? (resultObj.viewport as { width: number; height: number })
      : undefined;

  const opts_with_hooks = opts as typeof opts & CaptureEnrichmentHooks;
  const meta: CaptureMeta = enrichCaptureMeta(
    ctx,
    {
      captured_at: new Date().toISOString(),
      source: 'studio',
      paused_on_capture: Boolean(opts.pause),
      level_id: snapshot?.level_id,
      camera: snapshot?.camera,
      viewport,
      player: snapshot?.player,
      entities: snapshot?.entities,
    },
    opts_with_hooks
  );

  const stem = fileName.replace(/\.[^.]+$/, '');
  const metaPath = path.join(sessionDir, `${stem}.meta.json`);
  writeJsonAtomic(metaPath, meta);

  return { ok: true, rel, meta };
}

const MAX_INGEST_BYTES = 15 * 1024 * 1024; // 15 MB

/**
 * Ingests a PNG screenshot + optional metadata from a browser game (e.g. TS + Phaser / Three.js)
 * over localhost HTTP, writing atomically into <game-dir>/docs/captures/<session>/.
 */
export function ingestPlaytestCapture(
  ctx: ResolvedStudioContext,
  payload: {
    pngBase64: string;
    namePrefix?: string;
    session?: string;
    meta?: Partial<CaptureMeta>;
  },
  hooks?: CaptureEnrichmentHooks
): { ok: true; rel: string; session: string; meta: CaptureMeta | null } {
  const rawBase64 = typeof payload.pngBase64 === 'string' ? payload.pngBase64 : '';
  const stripped = rawBase64.replace(/^data:image\/png;base64,/, '').trim();
  if (!stripped) {
    throw Object.assign(new Error('Empty PNG payload'), { statusCode: 400 });
  }
  const buf = Buffer.from(stripped, 'base64');
  if (buf.length === 0 || buf.length > MAX_INGEST_BYTES) {
    throw Object.assign(new Error('Capture PNG payload out of bounds'), { statusCode: 400 });
  }
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(pngSig)) {
    throw Object.assign(new Error('Invalid PNG signature'), { statusCode: 400 });
  }

  const sessionId = payload.session ? validateSessionId(payload.session) : getActiveCaptureSession(ctx);
  const sessionDir = resolveContainedPath(ctx.capturesDir, sessionId, {
    label: 'capture session',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  fs.mkdirSync(sessionDir, { recursive: true });

  const baseName = formatTimestampName(payload.namePrefix || 'playtest');
  const fileName = `${baseName}.png`;
  const rel = `${sessionId}/${fileName}`;
  const imgPath = resolveContainedPath(ctx.capturesDir, rel, {
    label: 'capture image',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  writeFileAtomic(imgPath, buf);

  const normalized =
    payload.meta && typeof payload.meta === 'object'
      ? normalizeCaptureMeta(payload.meta as Partial<CaptureMeta> & Record<string, unknown>, {
          defaultSource: 'hotkey',
          targetDir: sessionDir,
          baseName,
        })
      : { captured_at: new Date().toISOString(), source: 'hotkey' as const };
  const savedMeta: CaptureMeta = enrichCaptureMeta(ctx, normalized, hooks);
  const metaPath = resolveContainedPath(ctx.capturesDir, `${sessionId}/${baseName}.meta.json`, {
    label: 'capture metadata',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  writeJsonAtomic(metaPath, savedMeta);

  return { ok: true, rel, session: sessionId, meta: savedMeta };
}

/**
 * Ingests an image (.png/.jpg/.webp) or video (.mp4/.webm/.mov) capture directly from binary bytes
 * (used by drag-and-drop import, Unity Recorder / OBS uploads, or browser MediaRecorder).
 */
export function ingestPlaytestMedia(
  ctx: ResolvedStudioContext,
  payload: {
    filename: string;
    buffer: Buffer;
    session?: string;
    meta?: Partial<CaptureMeta> & Record<string, unknown>;
  },
  hooks?: CaptureEnrichmentHooks
): { ok: true; rel: string; session: string; mediaType: 'image' | 'video'; meta: CaptureMeta | null } {
  const rawName = path.basename(String(payload.filename || '').trim());
  const ext = path.extname(rawName).toLowerCase();
  if (!CAPTURE_MEDIA_EXT_RE.test(ext)) {
    throw Object.assign(
      new Error(`Unsupported capture format '${ext || '(none)'}'. Supported: .png, .jpg, .webp, .mp4, .webm, .mov`),
      { statusCode: 400 }
    );
  }
  const buf = payload.buffer;
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_MEDIA_INGEST_BYTES) {
    throw Object.assign(new Error('Capture media payload is empty or exceeds 100 MB limit'), { statusCode: 400 });
  }
  if (ext === '.png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buf.length < 8 || !buf.subarray(0, 8).equals(pngSig)) {
      throw Object.assign(new Error('Invalid PNG signature'), { statusCode: 400 });
    }
  }

  const sessionId = payload.session ? validateSessionId(payload.session) : getActiveCaptureSession(ctx);
  const sessionDir = resolveContainedPath(ctx.capturesDir, sessionId, {
    label: 'capture session',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  fs.mkdirSync(sessionDir, { recursive: true });

  const stemRaw = rawName.slice(0, rawName.length - ext.length).replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  const baseName = stemRaw ? `${stemRaw.slice(0, 48)}_${Date.now().toString(36)}` : formatTimestampName('clip');
  const fileName = `${baseName}${ext}`;
  const rel = `${sessionId}/${fileName}`;
  const mediaPath = resolveContainedPath(ctx.capturesDir, rel, {
    label: 'capture media',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  writeFileAtomic(mediaPath, buf);

  const mediaType: 'image' | 'video' = VIDEO_EXT_RE.test(ext) ? 'video' : 'image';
  const normalizedMedia =
    payload.meta && typeof payload.meta === 'object'
      ? normalizeCaptureMeta(payload.meta, {
          defaultSource: 'import',
          targetDir: sessionDir,
          baseName,
        })
      : { captured_at: new Date().toISOString(), source: 'import' as const };
  const savedMeta: CaptureMeta = enrichCaptureMeta(ctx, normalizedMedia, hooks);
  const metaPath = resolveContainedPath(ctx.capturesDir, `${sessionId}/${baseName}.meta.json`, {
    label: 'capture metadata',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  writeJsonAtomic(metaPath, savedMeta);

  return { ok: true, rel, session: sessionId, mediaType, meta: savedMeta };
}

function parseCaptureRel(rel: string): {
  sessionId: string;
  sessionDirRel: string;
  fileName: string;
  archived: boolean;
} {
  if (!rel || rel.includes('\\') || rel.includes('..') || rel.startsWith('/')) {
    throw Object.assign(new Error('Invalid capture filename'), { statusCode: 400 });
  }
  const parts = rel.split('/');
  if (parts.length === 2) {
    const [sessionId, fileName] = parts;
    validateSessionId(sessionId);
    if (!fileName || !CAPTURE_MEDIA_EXT_RE.test(fileName) || fileName.startsWith('.')) {
      throw Object.assign(new Error('Invalid capture filename'), { statusCode: 400 });
    }
    return { sessionId, sessionDirRel: sessionId, fileName, archived: false };
  }
  if (parts.length === 3 && parts[0] === '_archive') {
    const [, sessionId, fileName] = parts;
    validateSessionId(sessionId);
    if (!fileName || !CAPTURE_MEDIA_EXT_RE.test(fileName) || fileName.startsWith('.')) {
      throw Object.assign(new Error('Invalid capture filename'), { statusCode: 400 });
    }
    return { sessionId, sessionDirRel: `_archive/${sessionId}`, fileName, archived: true };
  }
  throw Object.assign(new Error('Invalid capture path (expected <session>/<file>.png|.mp4|.webm)'), { statusCode: 400 });
}

export function deleteCaptureBundle(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rel: string
): ReviewLedger {
  const { sessionDirRel, fileName } = parseCaptureRel(rel);
  const fullImg = resolveSafeFile(ctx, 'capture', rel);

  const ledger = readLedgerSync(ctx.ledgerPath);
  const existing = ledger.capture_reviews?.[rel];
  if (existing?.overview_image) {
    removeCropPngSafe(ctx, existing.overview_image);
  }
  if (existing?.annotations) {
    for (const ann of existing.annotations) {
      removeCropPngSafe(ctx, ann.crop_image);
      for (const refRel of ann.reference_images || []) {
        removeReferencePngSafe(ctx, refRel);
      }
    }
  }

  try {
    fs.unlinkSync(fullImg);
  } catch {
    // ignore if already deleted
  }

  const sessionDirAbs = path.join(ctx.capturesDir, sessionDirRel);
  const stem = fileName.replace(/\.[^.]+$/, '');
  for (const suffix of ['.meta.json', '.repro.json']) {
    const candidate = path.join(sessionDirAbs, `${stem}${suffix}`);
    if (fs.existsSync(candidate)) {
      try {
        fs.unlinkSync(candidate);
      } catch {
        // ignore
      }
    }
  }

  // Prune empty session folder if no files remain
  try {
    if (fs.existsSync(sessionDirAbs) && fs.readdirSync(sessionDirAbs).length === 0) {
      fs.rmdirSync(sessionDirAbs);
    }
  } catch {
    // ignore
  }

  return removeCaptureReview(ctx, cache, rel);
}

function pruneEmptyDir(dirAbs: string): void {
  try {
    if (fs.existsSync(dirAbs) && fs.readdirSync(dirAbs).length === 0) {
      fs.rmdirSync(dirAbs);
    }
  } catch {
    // ignore
  }
}

export function archiveCapture(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  relRaw: string,
  archived: boolean
): { ledger: ReviewLedger; rel: string } {
  const parsed = parseCaptureRel(relRaw);
  const srcPath = resolveSafeFile(ctx, 'capture', relRaw);
  if (parsed.archived === archived) {
    const ledger = readLedgerSync(ctx.ledgerPath);
    cache.ledger = ledger;
    return { ledger, rel: relRaw };
  }

  const dstSessionDirRel = archived ? `_archive/${parsed.sessionId}` : parsed.sessionId;
  const dstRel = `${dstSessionDirRel}/${parsed.fileName}`;
  const srcDirAbs = resolveContainedPath(ctx.capturesDir, parsed.sessionDirRel, {
    label: 'capture source session',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  const dstDirAbs = resolveContainedPath(ctx.capturesDir, dstSessionDirRel, {
    label: 'capture destination session',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  const dstPath = resolveContainedPath(ctx.capturesDir, dstRel, {
    label: 'capture destination',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });

  if (fs.existsSync(dstPath)) {
    throw Object.assign(new Error(`Target capture already exists: ${dstRel}`), { statusCode: 409 });
  }

  fs.mkdirSync(dstDirAbs, { recursive: true });
  fs.renameSync(srcPath, dstPath);

  const stem = parsed.fileName.replace(/\.[^.]+$/, '');
  for (const suffix of ['.meta.json', '.repro.json']) {
    const srcSidecar = path.join(srcDirAbs, `${stem}${suffix}`);
    if (fs.existsSync(srcSidecar)) {
      const dstSidecar = path.join(dstDirAbs, `${stem}${suffix}`);
      if (!fs.existsSync(dstSidecar)) {
        fs.renameSync(srcSidecar, dstSidecar);
      }
    }
  }

  pruneEmptyDir(srcDirAbs);

  const ledger = readLedgerSync(ctx.ledgerPath);
  if (ledger.capture_reviews?.[relRaw]) {
    const entry = ledger.capture_reviews[relRaw];
    const nextReviews: Record<string, CaptureReviewEntry> = { ...ledger.capture_reviews };
    delete nextReviews[relRaw];
    nextReviews[dstRel] = entry;
    ledger.capture_reviews = nextReviews;
    writeLedgerAtomic(ctx.ledgerPath, ledger);
  }
  cache.ledger = ledger;
  return { ledger, rel: dstRel };
}

/**
 * Automatically archives a capture into `_archive/` once all open issues on it
 * (whole-capture feedback + every crop annotation) have been resolved.
 * Skips gracefully when already archived, when open issues still remain, or
 * when the capture file does not exist on disk (e.g. headless ledger-only fixtures).
 */
export function maybeAutoArchiveCapture(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  relRaw: string
): { ledger: ReviewLedger; autoArchived: boolean; rel: string } {
  const ledger = readLedgerSync(ctx.ledgerPath);
  cache.ledger = ledger;
  if (!relRaw || isArchivedCaptureRel(relRaw)) {
    return { ledger, autoArchived: false, rel: relRaw };
  }
  const entry = ledger.capture_reviews?.[relRaw];
  if (countOpenCaptureIssues(entry) > 0) {
    return { ledger, autoArchived: false, rel: relRaw };
  }
  try {
    const srcPath = resolveSafeFile(ctx, 'capture', relRaw);
    if (!fs.existsSync(srcPath)) {
      return { ledger, autoArchived: false, rel: relRaw };
    }
  } catch {
    return { ledger, autoArchived: false, rel: relRaw };
  }
  try {
    const archived = archiveCapture(ctx, cache, relRaw, true);
    return { ledger: archived.ledger, autoArchived: true, rel: archived.rel };
  } catch {
    return { ledger, autoArchived: false, rel: relRaw };
  }
}

export function archiveCaptureSession(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  sessionIdRaw: string,
  archived: boolean
): ReviewLedger {
  const sessionId = validateSessionId(sessionIdRaw);
  const activeDir = resolveContainedPath(ctx.capturesDir, sessionId, {
    label: 'capture session',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  const archivedDir = resolveContainedPath(ctx.capturesDir, `_archive/${sessionId}`, {
    label: 'archived capture session',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });

  const srcDir = archived ? activeDir : archivedDir;
  const dstDir = archived ? archivedDir : activeDir;
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    throw Object.assign(new Error(`Capture session not found: ${sessionId}`), { statusCode: 404 });
  }

  if (fs.existsSync(dstDir)) {
    const entries = fs.readdirSync(srcDir);
    for (const name of entries) {
      if (fs.existsSync(path.join(dstDir, name))) {
        throw Object.assign(new Error(`Target capture already exists in ${sessionId}: ${name}`), { statusCode: 409 });
      }
    }
    for (const name of entries) {
      fs.renameSync(path.join(srcDir, name), path.join(dstDir, name));
    }
    pruneEmptyDir(srcDir);
  } else {
    fs.mkdirSync(path.dirname(dstDir), { recursive: true });
    fs.renameSync(srcDir, dstDir);
  }

  if (archived && activeSessionByGameDir.get(ctx.gameDir) === sessionId) {
    activeSessionByGameDir.delete(ctx.gameDir);
  }

  // Remap capture_reviews keys in ledger so annotations & verdicts stay attached
  const ledger = readLedgerSync(ctx.ledgerPath);
  const fromPrefix = archived ? `${sessionId}/` : `_archive/${sessionId}/`;
  const toPrefix = archived ? `_archive/${sessionId}/` : `${sessionId}/`;
  let touched = false;
  if (ledger.capture_reviews) {
    const nextReviews: Record<string, CaptureReviewEntry> = {};
    for (const [k, v] of Object.entries(ledger.capture_reviews)) {
      if (k.startsWith(fromPrefix)) {
        nextReviews[`${toPrefix}${k.slice(fromPrefix.length)}`] = v;
        touched = true;
      } else {
        nextReviews[k] = v;
      }
    }
    if (touched) {
      ledger.capture_reviews = nextReviews;
      writeLedgerAtomic(ctx.ledgerPath, ledger);
      cache.ledger = ledger;
    }
  }

  return ledger;
}

export class CaptureWatcher {
  private ctx: ResolvedStudioContext | null;
  private watcher: fs.FSWatcher | null = null;
  private subdirWatchers = new Map<string, fs.FSWatcher>();
  private readonly sse = new SseClientHub(20_000);
  private debounceTimers = new Map<string, NodeJS.Timeout>();

  constructor(ctx: ResolvedStudioContext | null) {
    this.ctx = ctx;
    if (ctx) {
      fs.mkdirSync(ctx.capturesDir, { recursive: true });
      this.startWatch();
    }
  }

  private closeSubdirWatchers(): void {
    for (const w of this.subdirWatchers.values()) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.subdirWatchers.clear();
  }

  private startWatch(): void {
    if (!this.ctx) return;
    const capturesDir = this.ctx.capturesDir;
    const handleEvent = (_event: string, fileName: string | Buffer | null) => {
      if (!fileName) return;
      const relRaw = String(fileName).replace(/\\/g, '/').replace(/^\/+/, '');
      if (!relRaw || relRaw.startsWith('.') || relRaw.startsWith('_crops/') || relRaw.startsWith('_refs/') || relRaw === VIEWPOINTS_FILE_NAME || relRaw.endsWith('.tmp')) return;
      if (!relRaw.includes('/')) return; // strictly session-folder captures
      if (!CAPTURE_MEDIA_EXT_RE.test(relRaw) && !relRaw.endsWith('.meta.json')) return;

      const prev = this.debounceTimers.get(relRaw);
      if (prev) clearTimeout(prev);

      const timer = setTimeout(() => {
        this.debounceTimers.delete(relRaw);
        let mediaRel = relRaw;
        if (relRaw.endsWith('.meta.json')) {
          const stemRel = relRaw.slice(0, -'.meta.json'.length);
          const candidateExts = ['.png', '.mp4', '.webm', '.mov', '.jpg', '.jpeg', '.webp'];
          const foundExt = candidateExts.find((ext) => fs.existsSync(path.join(capturesDir, `${stemRel}${ext}`)));
          mediaRel = `${stemRel}${foundExt || '.png'}`;
        }
        const full = path.join(capturesDir, mediaRel);
        const exists = fs.existsSync(full);
        if (exists) {
          try {
            if (fs.statSync(full).size <= 0) return;
          } catch {
            return;
          }
        }
        this.broadcast({
          type: exists ? 'added_or_updated' : 'removed',
          rel: mediaRel,
          ts: Date.now(),
        });
      }, 180);

      this.debounceTimers.set(relRaw, timer);
      timer.unref?.();
    };

    try {
      this.watcher = fs.watch(capturesDir, { persistent: false, recursive: true }, handleEvent);
    } catch {
      // Linux / non-recursive fallback: watch root for new session folders and watch each session subfolder directly.
      const attachSubdirWatcher = (dirName: string) => {
        if (!dirName || dirName.startsWith('.') || dirName === '_crops' || dirName === '_refs' || this.subdirWatchers.has(dirName)) return;
        const subAbs = path.join(capturesDir, dirName);
        try {
          if (!fs.statSync(subAbs).isDirectory()) return;
          const sw = fs.watch(subAbs, { persistent: false }, (evt, childFile) => {
            if (!childFile) return;
            handleEvent(evt, `${dirName}/${String(childFile)}`);
          });
          sw.on('error', () => {
            try {
              sw.close();
            } catch {
              // ignore
            }
            this.subdirWatchers.delete(dirName);
          });
          this.subdirWatchers.set(dirName, sw);
        } catch {
          // ignore unreadable or removed subdir
        }
      };

      try {
        for (const ent of fs.readdirSync(capturesDir, { withFileTypes: true })) {
          if (ent.isDirectory()) attachSubdirWatcher(ent.name);
        }
        this.watcher = fs.watch(capturesDir, { persistent: false }, (_evt, entryName) => {
          if (!entryName) return;
          const dirName = String(entryName);
          const subAbs = path.join(capturesDir, dirName);
          if (!fs.existsSync(subAbs)) {
            const existing = this.subdirWatchers.get(dirName);
            if (existing) {
              try {
                existing.close();
              } catch {
                // ignore
              }
              this.subdirWatchers.delete(dirName);
            }
            return;
          }
          attachSubdirWatcher(dirName);
        });
      } catch (err) {
        console.warn(
          '[sidecar] capture directory watcher unavailable:',
          err instanceof Error ? err.message : err
        );
      }
    }
    this.watcher?.on('error', () => {
      try {
        this.watcher?.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    });
  }

  public broadcast(payload: { type: string; rel?: string; ts: number }): void {
    this.sse.broadcastRaw(`event: capture\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  public addClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.sse.add(req, res, `event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
  }

  public rebind(nextCtx: ResolvedStudioContext | null): void {
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
    this.closeSubdirWatchers();
    try {
      this.watcher?.close();
    } catch {
      // ignore
    }
    this.watcher = null;
    this.ctx = nextCtx;
    if (nextCtx) {
      fs.mkdirSync(nextCtx.capturesDir, { recursive: true });
      this.startWatch();
      this.broadcast({ type: 'project_switched', ts: Date.now() });
    }
  }

  public close(): void {
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
    this.closeSubdirWatchers();
    try {
      this.watcher?.close();
    } catch {
      // ignore
    }
    this.sse.closeAll();
  }
}

export interface ExternalCaptureWatcherOptions {
  /** Delay (ms) between consecutive file-size stability checks (default 600ms). */
  stabilityMs?: number;
  /** Interval (ms) for lightweight fallback directory scan catching atomic renames (default 2000ms). */
  pollIntervalMs?: number;
  /** Max time (ms) to wait for a growing recording file to stabilize (default 60s). */
  maxWaitMs?: number;
  onIngested?: (
    ctx: ResolvedStudioContext,
    ingested: { ok: true; rel: string; session: string; mediaType: 'image' | 'video'; meta: CaptureMeta | null }
  ) => void;
}

const TEMP_WATCH_SUFFIX_RE = /\.(tmp|part|crdownload|download|partial)$/i;

function expandWatchPath(rawDir: string, gameDir: string): string {
  const trimmed = rawDir.trim();
  if (!trimmed || trimmed.includes('\0')) return '';
  const expanded = expandTilde(trimmed);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(gameDir, expanded);
}

/**
 * Watches an external user-configured recording folder (e.g. OBS, Unity Recorder, macOS Screen Recording)
 * and automatically ingests newly finished video/image clips into the active Mise Maker capture session.
 * Existing files present when watching begins are snapshotted and skipped to prevent accidental bulk imports.
 */
export class ExternalCaptureFolderWatcher {
  private ctx: ResolvedStudioContext | null = null;
  private watcher: fs.FSWatcher | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private knownFiles = new Set<string>();
  private pendingTimers = new Map<string, NodeJS.Timeout>();
  private activeReads = 0;
  private readQueue: Array<() => void> = [];
  private resolvedDir = '';
  private watchDirRaw = '';
  private active = false;
  private ingestedCount = 0;
  private lastIngestedRel: string | null = null;
  private lastIngestedAt: string | null = null;
  private lastError: string | null = null;
  private readonly stabilityMs: number;
  private readonly pollIntervalMs: number;
  private readonly maxWaitMs: number;
  private readonly onIngested?: ExternalCaptureWatcherOptions['onIngested'];

  constructor(ctx: ResolvedStudioContext | null, opts: ExternalCaptureWatcherOptions = {}) {
    this.stabilityMs = opts.stabilityMs ?? 600;
    this.pollIntervalMs = opts.pollIntervalMs ?? 2000;
    this.maxWaitMs = opts.maxWaitMs ?? 60_000;
    this.onIngested = opts.onIngested;
    this.rebind(ctx);
  }

  private clearHandles(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const t of this.pendingTimers.values()) clearTimeout(t);
    this.pendingTimers.clear();
    this.readQueue.length = 0;
    try {
      this.watcher?.close();
    } catch {
      // ignore
    }
    this.watcher = null;
    this.active = false;
  }

  private listTopLevelMedia(dir: string): Array<{ name: string; fullPath: string; mtimeMs: number; size: number }> {
    if (!dir || !fs.existsSync(dir)) return [];
    const out: Array<{ name: string; fullPath: string; mtimeMs: number; size: number }> = [];
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        if (ent.name.startsWith('.') || TEMP_WATCH_SUFFIX_RE.test(ent.name)) continue;
        if (!CAPTURE_MEDIA_EXT_RE.test(ent.name)) continue;
        const fullPath = path.join(dir, ent.name);
        try {
          const st = fs.statSync(fullPath);
          if (st.size > 0 && st.size <= MAX_MEDIA_INGEST_BYTES) {
            out.push({ name: ent.name, fullPath, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // ignore transient stat error
        }
      }
    } catch {
      // ignore unreadable dir
    }
    return out;
  }

  public rebind(nextCtx: ResolvedStudioContext | null): void {
    this.clearHandles();
    this.ctx = nextCtx;
    this.knownFiles.clear();
    this.ingestedCount = 0;
    this.lastIngestedRel = null;
    this.lastIngestedAt = null;
    this.lastError = null;
    this.watchDirRaw = (nextCtx?.config.capture?.watchDir || '').trim();
    this.resolvedDir = nextCtx && this.watchDirRaw ? expandWatchPath(this.watchDirRaw, nextCtx.gameDir) : '';

    if (!nextCtx || !this.resolvedDir) return;

    // Prevent self-ingestion loop if user pointed watchDir inside docs/captures (canonicalized)
    const normCap = canonicalPath(nextCtx.capturesDir);
    const normWatch = canonicalPath(this.resolvedDir);
    if (normWatch === normCap || normWatch.startsWith(`${normCap}${path.sep}`)) {
      this.lastError = 'Watch folder cannot be inside docs/captures/ (would loop).';
      return;
    }

    if (!fs.existsSync(this.resolvedDir)) {
      this.lastError = `Folder not found: ${this.watchDirRaw}`;
      return;
    }

    // Snapshot pre-existing files so we only auto-import newly recorded clips
    try {
      for (const ent of fs.readdirSync(this.resolvedDir, { withFileTypes: true })) {
        if (ent.isFile()) this.knownFiles.add(ent.name);
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return;
    }

    const onFileSeen = (fileName: string) => {
      if (!fileName || fileName.startsWith('.') || TEMP_WATCH_SUFFIX_RE.test(fileName)) return;
      if (!CAPTURE_MEDIA_EXT_RE.test(fileName)) return;
      if (this.knownFiles.has(fileName) || this.pendingTimers.has(fileName)) return;
      this.scheduleStabilityCheck(fileName, -1, Date.now());
    };

    try {
      this.watcher = fs.watch(this.resolvedDir, { persistent: false }, (_event, rawName) => {
        if (!rawName) return;
        const base = path.basename(String(rawName));
        onFileSeen(base);
      });
      this.watcher.on('error', (err) => {
        this.lastError = err instanceof Error ? err.message : 'Folder watcher interrupted';
        try {
          this.watcher?.close();
        } catch {
          // ignore
        }
        this.watcher = null;
      });
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Folder watcher unavailable';
    }

    this.pollTimer = setInterval(() => {
      if (!this.resolvedDir || !fs.existsSync(this.resolvedDir)) return;
      try {
        const present = new Set<string>();
        for (const ent of fs.readdirSync(this.resolvedDir, { withFileTypes: true })) {
          if (ent.isFile()) {
            present.add(ent.name);
            onFileSeen(ent.name);
          }
        }
        // Prune deleted filenames so knownFiles stays bounded and reused names can re-ingest cleanly.
        if (this.knownFiles.size > present.size) {
          for (const seen of Array.from(this.knownFiles)) {
            if (!present.has(seen)) this.knownFiles.delete(seen);
          }
        }
      } catch {
        // ignore transient errors
      }
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
    this.active = true;
  }

  private scheduleStabilityCheck(fileName: string, prevSize: number, startedAt: number): void {
    const prevTimer = this.pendingTimers.get(fileName);
    if (prevTimer) clearTimeout(prevTimer);

    const timer = setTimeout(() => {
      this.pendingTimers.delete(fileName);
      if (!this.ctx || !this.resolvedDir) return;
      const fullPath = path.join(this.resolvedDir, fileName);
      if (!fs.existsSync(fullPath)) return;

      let st: fs.Stats;
      try {
        st = fs.statSync(fullPath);
      } catch {
        return;
      }

      if (st.size > MAX_MEDIA_INGEST_BYTES) {
        this.knownFiles.add(fileName);
        this.lastError = `Skipped ${fileName} (exceeds 100 MB limit).`;
        return;
      }

      if (st.size === 0 || st.size !== prevSize) {
        if (Date.now() - startedAt >= this.maxWaitMs) {
          this.knownFiles.add(fileName);
          this.lastError = `Timed out waiting for ${fileName} to finish writing.`;
          return;
        }
        this.scheduleStabilityCheck(fileName, st.size, startedAt);
        return;
      }

      // Size stabilized across two consecutive checks -> read asynchronously with bounded concurrency (max 2)
      this.knownFiles.add(fileName);
      const targetCtx = this.ctx;
      const watchDirLabel = this.watchDirRaw;
      const runRead = () => {
        if (this.ctx !== targetCtx) {
          this.drainReadQueue();
          return;
        }
        this.activeReads += 1;
        void fs.promises
          .readFile(fullPath)
          .then((buffer) => {
            if (this.ctx !== targetCtx) return;
            const ingested = ingestPlaytestMedia(targetCtx, {
              filename: fileName,
              buffer,
              meta: {
                source: 'watch_folder',
                notes: `Auto-imported from ${watchDirLabel}`,
              },
            });
            this.ingestedCount += 1;
            this.lastIngestedRel = ingested.rel;
            this.lastIngestedAt = new Date().toISOString();
            this.lastError = null;
            this.onIngested?.(targetCtx, ingested);
          })
          .catch((err) => {
            this.lastError = `Could not import ${fileName}: ${err instanceof Error ? err.message : String(err)}`;
          })
          .finally(() => {
            this.activeReads = Math.max(0, this.activeReads - 1);
            this.drainReadQueue();
          });
      };
      if (this.activeReads < 2) {
        runRead();
      } else {
        this.readQueue.push(runRead);
      }
    }, this.stabilityMs);

    timer.unref?.();
    this.pendingTimers.set(fileName, timer);
  }

  private drainReadQueue(): void {
    while (this.activeReads < 2 && this.readQueue.length > 0) {
      const next = this.readQueue.shift();
      next?.();
    }
  }

  public importRecentExisting(limit = 1): { imported: string[]; skipped: number } {
    if (!this.ctx || !this.resolvedDir || !fs.existsSync(this.resolvedDir)) {
      return { imported: [], skipped: 0 };
    }
    const maxCount = Math.max(1, Math.min(10, Math.round(limit)));
    const all = this.listTopLevelMedia(this.resolvedDir).sort((a, b) => b.mtimeMs - a.mtimeMs);
    const picked = all.slice(0, maxCount);
    const imported: string[] = [];
    let skipped = 0;

    for (const item of picked) {
      try {
        const buffer = fs.readFileSync(item.fullPath);
        const ingested = ingestPlaytestMedia(this.ctx, {
          filename: item.name,
          buffer,
          meta: {
            source: 'watch_folder',
            notes: `Imported from ${this.watchDirRaw}`,
          },
        });
        this.knownFiles.add(item.name);
        this.ingestedCount += 1;
        this.lastIngestedRel = ingested.rel;
        this.lastIngestedAt = new Date().toISOString();
        this.lastError = null;
        imported.push(ingested.rel);
        this.onIngested?.(this.ctx, ingested);
      } catch {
        skipped += 1;
      }
    }
    return { imported, skipped };
  }

  public getStatus(): CaptureWatchStatus {
    const exists = Boolean(this.resolvedDir && fs.existsSync(this.resolvedDir));
    const existingMediaCount = exists ? this.listTopLevelMedia(this.resolvedDir).length : 0;
    return {
      configured: Boolean(this.watchDirRaw),
      active: this.active && exists,
      watchDir: this.watchDirRaw,
      resolvedDir: this.resolvedDir,
      exists,
      ingestedCount: this.ingestedCount,
      lastIngestedRel: this.lastIngestedRel,
      lastIngestedAt: this.lastIngestedAt,
      lastError: this.lastError,
      existingMediaCount,
    };
  }

  public close(): void {
    this.clearHandles();
  }
}

/**
 * Bulk archive / restore captures atomically in one ledger pass.
 */
export function bulkArchiveCaptures(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rels: string[],
  archived: boolean,
  force = false
): { ledger: ReviewLedger; moved: Array<{ from: string; to: string }>; skipped: Array<{ rel: string; reason: string }> } {
  const moved: Array<{ from: string; to: string }> = [];
  const skipped: Array<{ rel: string; reason: string }> = [];
  let ledger = readLedgerSync(ctx.ledgerPath);
  for (const rel of Array.from(new Set(rels.map((r) => r.trim()).filter(Boolean)))) {
    if (archived && !force && !isArchivedCaptureRel(rel)) {
      const openCount = countOpenCaptureIssues(ledger.capture_reviews?.[rel]);
      if (openCount > 0) {
        skipped.push({ rel, reason: `${openCount} open issue${openCount === 1 ? '' : 's'}` });
        continue;
      }
    }
    try {
      const out = archiveCapture(ctx, cache, rel, archived);
      ledger = out.ledger;
      moved.push({ from: rel, to: out.rel });
    } catch (err) {
      skipped.push({ rel, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { ledger, moved, skipped };
}

/**
 * Bulk delete captures (media, sidecars, crops, overview, references) atomically.
 */
export function bulkDeleteCaptures(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rels: string[]
): { ledger: ReviewLedger; deleted: string[]; skipped: Array<{ rel: string; reason: string }> } {
  const deleted: string[] = [];
  const skipped: Array<{ rel: string; reason: string }> = [];
  let ledger = readLedgerSync(ctx.ledgerPath);
  for (const rel of Array.from(new Set(rels.map((r) => r.trim()).filter(Boolean)))) {
    try {
      ledger = deleteCaptureBundle(ctx, cache, rel);
      deleted.push(rel);
    } catch (err) {
      skipped.push({ rel, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { ledger, deleted, skipped };
}

/**
 * Moves multiple captures (+ companion .meta.json / .repro.json sidecars) to another session folder,
 * remapping ledger review entries atomically.
 */
export function moveCapturesToSession(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rels: string[],
  targetSessionRaw: string
): { ledger: ReviewLedger; moved: Array<{ from: string; to: string }>; session: string } {
  const targetSession = validateSessionId(targetSessionRaw);
  const dstDirAbs = resolveContainedPath(ctx.capturesDir, targetSession, {
    label: 'capture destination session',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  fs.mkdirSync(dstDirAbs, { recursive: true });

  const ledger = readLedgerSync(ctx.ledgerPath);
  const nextReviews: Record<string, CaptureReviewEntry> = { ...(ledger.capture_reviews || {}) };
  const moved: Array<{ from: string; to: string }> = [];
  let ledgerTouched = false;

  for (const rel of Array.from(new Set(rels.map((r) => r.trim()).filter(Boolean)))) {
    const parsed = parseCaptureRel(rel);
    if (!parsed.archived && parsed.sessionId === targetSession) continue;
    const srcPath = resolveSafeFile(ctx, 'capture', rel);
    const dstRel = `${targetSession}/${parsed.fileName}`;
    const dstPath = resolveContainedPath(ctx.capturesDir, dstRel, {
      label: 'capture destination',
      allowRoot: false,
      rejectSymlinkLeaf: true,
    });
    if (fs.existsSync(dstPath)) continue;

    fs.renameSync(srcPath, dstPath);
    const srcDirAbs = resolveContainedPath(ctx.capturesDir, parsed.sessionDirRel, {
      label: 'capture source session',
      allowRoot: false,
      rejectSymlinkLeaf: true,
    });
    const stem = parsed.fileName.replace(/\.[^.]+$/, '');
    for (const suffix of ['.meta.json', '.repro.json']) {
      const srcSidecar = path.join(srcDirAbs, `${stem}${suffix}`);
      if (fs.existsSync(srcSidecar)) {
        const dstSidecar = path.join(dstDirAbs, `${stem}${suffix}`);
        if (!fs.existsSync(dstSidecar)) fs.renameSync(srcSidecar, dstSidecar);
      }
    }
    pruneEmptyDir(srcDirAbs);
    if (nextReviews[rel]) {
      nextReviews[dstRel] = nextReviews[rel];
      delete nextReviews[rel];
      ledgerTouched = true;
    }
    moved.push({ from: rel, to: dstRel });
  }

  if (moved.length > 0) {
    const remap = new Map(moved.map((m) => [m.from, m.to]));
    const remapFix = (fix?: { verification_capture?: string }) => {
      if (fix?.verification_capture && remap.has(fix.verification_capture)) {
        fix.verification_capture = remap.get(fix.verification_capture);
        ledgerTouched = true;
      }
    };
    for (const entry of Object.values(nextReviews)) {
      remapFix(entry.agent_fix);
      for (const prev of entry.previous_agent_fixes || []) remapFix(prev);
      for (const ann of entry.annotations || []) {
        remapFix(ann.agent_fix);
        for (const prev of ann.previous_agent_fixes || []) remapFix(prev);
      }
    }
    const vps = listCaptureViewpoints(ctx);
    let vpTouched = false;
    for (const vp of vps) {
      if (vp.captureRel && remap.has(vp.captureRel)) {
        vp.captureRel = remap.get(vp.captureRel);
        vpTouched = true;
      }
    }
    if (vpTouched) {
      writeJsonAtomic(getViewpointsPath(ctx), { version: 1, viewpoints: vps });
    }
  }

  if (ledgerTouched) {
    ledger.capture_reviews = nextReviews;
    writeLedgerAtomic(ctx.ledgerPath, ledger);
  }
  cache.ledger = ledger;
  return { ledger, moved, session: targetSession };
}

function getViewpointsPath(ctx: ResolvedStudioContext): string {
  return path.join(ctx.capturesDir, VIEWPOINTS_FILE_NAME);
}

/**
 * Lists project-local Golden Viewpoints stored in `docs/captures/_viewpoints.json`.
 */
export function listCaptureViewpoints(ctx: ResolvedStudioContext): CaptureViewpoint[] {
  const filePath = getViewpointsPath(ctx);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.viewpoints) ? parsed.viewpoints : [];
    return list.filter(
      (v: unknown): v is CaptureViewpoint =>
        Boolean(v) &&
        typeof v === 'object' &&
        typeof (v as CaptureViewpoint).id === 'string' &&
        typeof (v as CaptureViewpoint).name === 'string'
    );
  } catch {
    return [];
  }
}

export function upsertCaptureViewpoint(
  ctx: ResolvedStudioContext,
  input: Partial<CaptureViewpoint> & { name: string }
): { viewpoint: CaptureViewpoint; viewpoints: CaptureViewpoint[] } {
  const cleanName = String(input.name || '').trim().slice(0, 80);
  if (!cleanName) {
    throw Object.assign(new Error('Viewpoint name is required'), { statusCode: 400 });
  }
  const existing = listCaptureViewpoints(ctx);
  const slugId =
    input.id && /^[a-zA-Z0-9_-]{1,64}$/.test(input.id.trim())
      ? input.id.trim()
      : cleanName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48) || `vp_${Date.now().toString(36)}`;
  const idx = existing.findIndex((v) => v.id === slugId);
  const prev = idx >= 0 ? existing[idx] : null;
  const vp: CaptureViewpoint = {
    id: slugId,
    name: cleanName,
    ...(input.captureRel !== undefined ? { captureRel: input.captureRel || undefined } : prev?.captureRel ? { captureRel: prev.captureRel } : {}),
    ...(input.level_id !== undefined ? { level_id: input.level_id || undefined } : prev?.level_id ? { level_id: prev.level_id } : {}),
    ...(input.scene !== undefined ? { scene: input.scene || undefined } : prev?.scene ? { scene: prev.scene } : {}),
    ...(input.camera !== undefined ? { camera: input.camera } : prev?.camera ? { camera: prev.camera } : {}),
    ...(input.repro !== undefined ? { repro: input.repro } : prev?.repro ? { repro: prev.repro } : {}),
    ...(typeof input.includeUi === 'boolean'
      ? { includeUi: input.includeUi }
      : typeof prev?.includeUi === 'boolean'
        ? { includeUi: prev.includeUi }
        : {}),
    created_at: prev?.created_at || new Date().toISOString(),
  };
  const next = [...existing];
  if (idx >= 0) next[idx] = vp;
  else next.push(vp);
  fs.mkdirSync(ctx.capturesDir, { recursive: true });
  writeJsonAtomic(getViewpointsPath(ctx), { version: 1, viewpoints: next });
  return { viewpoint: vp, viewpoints: next };
}

export function deleteCaptureViewpoint(
  ctx: ResolvedStudioContext,
  id: string
): { deleted: boolean; viewpoints: CaptureViewpoint[] } {
  const existing = listCaptureViewpoints(ctx);
  const next = existing.filter((v) => v.id !== id);
  const deleted = next.length !== existing.length;
  if (deleted) {
    fs.mkdirSync(ctx.capturesDir, { recursive: true });
    writeJsonAtomic(getViewpointsPath(ctx), { version: 1, viewpoints: next });
  }
  return { deleted, viewpoints: next };
}
