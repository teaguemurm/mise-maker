import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type {
  BevySnapshot,
  CaptureGalleryItem,
  CaptureMeta,
  CaptureReproMeta,
  CaptureReviewEntry,
  ReviewLedger,
} from '../src/shared/types.ts';
import { callBevyRemote } from './bevyProxy.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveSafeFile } from './files.ts';
import { type LedgerStateCache, readLedgerSync, removeCaptureReview } from './ledger.ts';

const IMAGE_EXT_RE = /\.(png|jpg|jpeg|webp)$/i;
const MAX_CROP_BYTES = 10 * 1024 * 1024; // 10 MB

function emptyReview(): CaptureReviewEntry {
  return {
    status: 'unreviewed',
    tags: [],
    note: '',
    annotations: [],
    updated_at: '',
  };
}

const MAX_REPRO_INLINE_BYTES = 32 * 1024; // 32 KB inline; larger state spills into <stem>.repro.json

function sanitizeReproMeta(
  raw: unknown,
  capturesDir?: string,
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
    } else if (capturesDir && baseName) {
      const sidecarName = `${baseName}.repro.json`;
      const sidecarPath = path.join(capturesDir, sidecarName);
      const tmpSidecar = `${sidecarPath}.tmp`;
      fs.writeFileSync(tmpSidecar, serialized + '\n', 'utf-8');
      fs.renameSync(tmpSidecar, sidecarPath);
      out.state_file = sidecarName;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function readCompanionMeta(capturesDir: string, imageName: string): CaptureMeta | null {
  const stem = imageName.replace(/\.[^.]+$/, '');
  const metaPath = path.join(capturesDir, `${stem}.meta.json`);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Partial<CaptureMeta>;
    const repro = sanitizeReproMeta(raw.repro);
    if (repro?.state_file && !repro.state) {
      const sidecarPath = path.join(capturesDir, repro.state_file);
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
    return {
      captured_at: typeof raw.captured_at === 'string' ? raw.captured_at : '',
      source:
        raw.source === 'hotkey' || raw.source === 'studio' || raw.source === 'batch'
          ? raw.source
          : 'unknown',
      paused_on_capture: Boolean(raw.paused_on_capture),
      level_id: typeof raw.level_id === 'string' ? raw.level_id : undefined,
      room_id: typeof raw.room_id === 'string' ? raw.room_id : undefined,
      camera: raw.camera,
      viewport: raw.viewport,
      player: raw.player,
      entities: Array.isArray(raw.entities) ? raw.entities : undefined,
      ...(repro ? { repro } : {}),
    };
  } catch {
    return null;
  }
}

export function listRichCaptures(
  ctx: ResolvedStudioContext,
  ledger: ReviewLedger
): CaptureGalleryItem[] {
  if (!fs.existsSync(ctx.capturesDir)) return [];
  const entries = fs.readdirSync(ctx.capturesDir, { withFileTypes: true });
  const items: CaptureGalleryItem[] = [];

  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!IMAGE_EXT_RE.test(ent.name)) continue;
    if (ent.name.startsWith('.')) continue;

    const fullPath = path.join(ctx.capturesDir, ent.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.size <= 0) continue;

    const rel = ent.name;
    const review = ledger.capture_reviews?.[rel] || emptyReview();
    const meta = readCompanionMeta(ctx.capturesDir, ent.name);

    items.push({
      rel,
      name: ent.name.replace(/\.[^.]+$/, ''),
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      meta,
      review,
    });
  }

  // Newest captures first for instant playtest review
  items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
  return items;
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
  // Verify PNG magic header (89 50 4E 47 0D 0A 1A 0A)
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(pngSig)) {
    throw Object.assign(new Error('Invalid PNG signature'), { statusCode: 400 });
  }

  const cropsDir = path.join(ctx.capturesDir, '_crops');
  fs.mkdirSync(cropsDir, { recursive: true });
  const fileName = `${annotationId}.png`;
  const target = path.join(cropsDir, fileName);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, target);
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
    requestWebCapture?: (params: {
      pause: boolean;
      namePrefix: string;
    }) => Promise<{ ok: boolean; rel?: string; meta?: CaptureMeta | null; error?: string } | null>;
  } = {}
): Promise<{ ok: boolean; rel?: string; meta?: CaptureMeta; error?: string }> {
  // 1. Prefer live web/SSE game bridge when connected (Three.js, Phaser, MonoGame SSE, etc.)
  if (opts.requestWebCapture) {
    const webRes = await opts.requestWebCapture({
      pause: Boolean(opts.pause),
      namePrefix: opts.namePrefix || 'playtest',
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

  const baseName = formatTimestampName(opts.namePrefix || 'playtest');
  const capResp = await callBevyRemote(ctx, 'mise/capture_view', { name: baseName });
  if (!capResp.connected || capResp.error) {
    return { ok: false, error: capResp.error || 'Failed to request Bevy screenshot' };
  }

  const resultObj = (capResp.result && typeof capResp.result === 'object'
    ? (capResp.result as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const rel = typeof resultObj.path === 'string' && resultObj.path ? resultObj.path : `${baseName}.png`;
  const snapshot = snapResp.result as BevySnapshot | undefined;
  const viewport =
    resultObj.viewport && typeof resultObj.viewport === 'object'
      ? (resultObj.viewport as { width: number; height: number })
      : undefined;

  const meta: CaptureMeta = {
    captured_at: new Date().toISOString(),
    source: 'studio',
    paused_on_capture: Boolean(opts.pause),
    level_id: snapshot?.level_id,
    camera: snapshot?.camera,
    viewport,
    player: snapshot?.player,
    entities: snapshot?.entities,
  };

  fs.mkdirSync(ctx.capturesDir, { recursive: true });
  const stem = rel.replace(/\.[^.]+$/, '');
  const metaPath = path.join(ctx.capturesDir, `${stem}.meta.json`);
  const tmpMeta = `${metaPath}.tmp`;
  fs.writeFileSync(tmpMeta, JSON.stringify(meta, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpMeta, metaPath);

  const imgPath = path.join(ctx.capturesDir, rel);
  await waitForFileSettled(imgPath, 1800);

  return { ok: true, rel, meta };
}

const MAX_INGEST_BYTES = 15 * 1024 * 1024; // 15 MB

/**
 * Ingests a PNG screenshot + optional metadata from a browser game (e.g. TS + Phaser)
 * over localhost HTTP, writing atomically into <game-dir>/docs/captures/.
 */
export function ingestPlaytestCapture(
  ctx: ResolvedStudioContext,
  payload: {
    pngBase64: string;
    namePrefix?: string;
    meta?: Partial<CaptureMeta>;
  }
): { ok: true; rel: string; meta: CaptureMeta | null } {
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

  fs.mkdirSync(ctx.capturesDir, { recursive: true });
  const baseName = formatTimestampName(payload.namePrefix || 'playtest');
  const rel = `${baseName}.png`;
  const imgPath = path.join(ctx.capturesDir, rel);
  const tmpImg = `${imgPath}.tmp`;
  fs.writeFileSync(tmpImg, buf);
  fs.renameSync(tmpImg, imgPath);

  let savedMeta: CaptureMeta | null = null;
  if (payload.meta && typeof payload.meta === 'object') {
    const rawMeta = payload.meta;
    const repro = sanitizeReproMeta(rawMeta.repro, ctx.capturesDir, baseName);
    savedMeta = {
      captured_at: typeof rawMeta.captured_at === 'string' && rawMeta.captured_at ? rawMeta.captured_at : new Date().toISOString(),
      source:
        rawMeta.source === 'hotkey' || rawMeta.source === 'studio' || rawMeta.source === 'batch'
          ? rawMeta.source
          : 'hotkey',
      paused_on_capture: Boolean(rawMeta.paused_on_capture),
      level_id: typeof rawMeta.level_id === 'string' ? rawMeta.level_id : undefined,
      room_id: typeof rawMeta.room_id === 'string' ? rawMeta.room_id : undefined,
      camera: rawMeta.camera,
      viewport: rawMeta.viewport,
      player: rawMeta.player,
      entities: Array.isArray(rawMeta.entities) ? rawMeta.entities : undefined,
      ...(repro ? { repro } : {}),
    };
    const metaPath = path.join(ctx.capturesDir, `${baseName}.meta.json`);
    const tmpMeta = `${metaPath}.tmp`;
    fs.writeFileSync(tmpMeta, JSON.stringify(savedMeta, null, 2) + '\n', 'utf-8');
    fs.renameSync(tmpMeta, metaPath);
  }

  return { ok: true, rel, meta: savedMeta };
}

export function deleteCaptureBundle(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  rel: string
): ReviewLedger {
  // Ensure rel is a top-level file inside capturesDir (no traversal, not inside _crops/)
  if (!rel || rel.includes('/') || rel.includes('\\')) {
    throw Object.assign(new Error('Invalid capture filename'), { statusCode: 400 });
  }
  const fullImg = resolveSafeFile(ctx, 'capture', rel);

  const ledger = readLedgerSync(ctx.ledgerPath);
  const existing = ledger.capture_reviews?.[rel];
  if (existing?.annotations) {
    for (const ann of existing.annotations) {
      removeCropPngSafe(ctx, ann.crop_image);
    }
  }

  try {
    fs.unlinkSync(fullImg);
  } catch {
    // ignore if already deleted
  }

  const stem = rel.replace(/\.[^.]+$/, '');
  for (const suffix of ['.meta.json', '.repro.json']) {
    const candidate = path.join(ctx.capturesDir, `${stem}${suffix}`);
    if (fs.existsSync(candidate)) {
      try {
        fs.unlinkSync(candidate);
      } catch {
        // ignore
      }
    }
  }

  return removeCaptureReview(ctx, cache, rel);
}

export class CaptureWatcher {
  private ctx: ResolvedStudioContext | null;
  private watcher: fs.FSWatcher | null = null;
  private clients = new Set<http.ServerResponse>();
  private debounceTimers = new Map<string, NodeJS.Timeout>();
  private heartbeat: NodeJS.Timeout;

  constructor(ctx: ResolvedStudioContext | null) {
    this.ctx = ctx;
    if (ctx) {
      fs.mkdirSync(ctx.capturesDir, { recursive: true });
      this.startWatch();
    }
    this.heartbeat = setInterval(() => {
      for (const client of this.clients) {
        try {
          client.write(': keepalive\n\n');
        } catch {
          this.clients.delete(client);
        }
      }
    }, 20000);
  }

  private startWatch(): void {
    if (!this.ctx) return;
    const capturesDir = this.ctx.capturesDir;
    try {
      this.watcher = fs.watch(capturesDir, { persistent: false }, (_event, fileName) => {
        if (!fileName) return;
        const name = String(fileName);
        if (name.startsWith('.') || name.endsWith('.tmp')) return;
        if (!IMAGE_EXT_RE.test(name) && !name.endsWith('.meta.json')) return;

        const prev = this.debounceTimers.get(name);
        if (prev) clearTimeout(prev);

        const timer = setTimeout(() => {
          this.debounceTimers.delete(name);
          const imageRel = name.endsWith('.meta.json')
            ? `${name.slice(0, -'.meta.json'.length)}.png`
            : name;
          const full = path.join(capturesDir, imageRel);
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
            rel: imageRel,
            ts: Date.now(),
          });
        }, 180);

        this.debounceTimers.set(name, timer);
      });
    } catch (err) {
      console.warn(
        '[sidecar] capture directory watcher unavailable:',
        err instanceof Error ? err.message : err
      );
    }
  }

  public broadcast(payload: { type: string; rel?: string; ts: number }): void {
    const msg = `event: capture\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(msg);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  public addClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
    this.clients.add(res);
    req.on('close', () => {
      this.clients.delete(res);
    });
  }

  public rebind(nextCtx: ResolvedStudioContext | null): void {
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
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
    clearInterval(this.heartbeat);
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
    try {
      this.watcher?.close();
    } catch {
      // ignore
    }
    for (const client of this.clients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }
}
