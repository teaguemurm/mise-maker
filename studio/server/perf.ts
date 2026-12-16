import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  computePerfSummary,
  computePhaseBreakdown,
  derivePerfAlerts,
} from '../src/shared/perfAnalysis.ts';
import type {
  AssetBudgetItem,
  AssetBudgetReport,
  AssetBudgetSeverity,
  GameProcessStatus,
  LivePerfBrief,
  LivePerfStatus,
  PerfFrameSample,
  PerfRunSnapshot,
  PerfRunSummary,
  ProcessPerfSample,
} from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { classifyModality, readImageDimensions } from './nodeAssetScanner.ts';
import { resolveContainedPath } from './security.ts';

const execFileAsync = promisify(execFile);

const SAFE_PERF_FILE_RE = /^[a-zA-Z0-9._-]+\.json$/;
const SKIP_ASSET_DIRS = new Set(['.git', 'node_modules', 'target', '_staging', '.godot', 'dist', '__pycache__']);
const MAX_LIVE_FRAMES = 1800;

export function getPerfDir(ctx: ResolvedStudioContext): string {
  return path.join(ctx.gameDir, 'docs', 'perf');
}

function resolveSafePerfFile(ctx: ResolvedStudioContext, fileName: string): string {
  const base = path.basename(fileName);
  if (!SAFE_PERF_FILE_RE.test(base) || base !== fileName) {
    throw Object.assign(new Error(`Invalid performance snapshot filename: ${fileName}`), { statusCode: 400 });
  }
  const dir = resolveContainedPath(ctx.gameDir, path.join('docs', 'perf'), {
    label: 'performance directory',
    allowRoot: false,
    statusCode: 403,
  });
  return resolveContainedPath(dir, base, {
    label: 'performance snapshot',
    allowRoot: false,
    rejectSymlinkLeaf: true,
    statusCode: 403,
  });
}

function sanitizeFrameSample(raw: unknown, fallbackIndex: number): PerfFrameSample | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const frameMs = Number(obj.frame_ms ?? obj.frameMs);
  if (!Number.isFinite(frameMs) || frameMs < 0 || frameMs > 60000) return null;

  const tMsRaw = Number(obj.t_ms ?? obj.tMs ?? obj.t);
  const t_ms = Number.isFinite(tMsRaw) && tMsRaw >= 0 ? tMsRaw : fallbackIndex * 16.67;

  let phases: Record<string, number> | undefined;
  if (obj.phases && typeof obj.phases === 'object' && !Array.isArray(obj.phases)) {
    const cleanPhases: Record<string, number> = {};
    let count = 0;
    for (const [k, v] of Object.entries(obj.phases as Record<string, unknown>)) {
      if (count >= 32) break;
      const num = Number(v);
      const name = String(k).trim().slice(0, 64);
      if (name && Number.isFinite(num) && num >= 0 && num <= 60000) {
        cleanPhases[name] = Math.round(num * 1000) / 1000;
        count++;
      }
    }
    if (count > 0) phases = cleanPhases;
  }

  const numOpt = (v: unknown): number | undefined => {
    const n = Number(v);
    return typeof v === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const strOpt = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const s = v.trim().slice(0, 80);
    return s || undefined;
  };

  let events: string[] | undefined;
  if (Array.isArray(obj.events)) {
    const clean = obj.events
      .map((e) => String(e).trim().slice(0, 64))
      .filter(Boolean)
      .slice(0, 12);
    if (clean.length > 0) events = clean;
  }

  return {
    t_ms: Math.round(t_ms * 100) / 100,
    frame_ms: Math.round(frameMs * 1000) / 1000,
    ...(phases ? { phases } : {}),
    ...(numOpt(obj.entities) !== undefined ? { entities: numOpt(obj.entities) } : {}),
    ...(numOpt(obj.draw_calls ?? obj.drawCalls) !== undefined ? { draw_calls: numOpt(obj.draw_calls ?? obj.drawCalls) } : {}),
    ...(numOpt(obj.particles) !== undefined ? { particles: numOpt(obj.particles) } : {}),
    ...(numOpt(obj.triangles) !== undefined ? { triangles: numOpt(obj.triangles) } : {}),
    ...(numOpt(obj.mem_mb) !== undefined ? { mem_mb: numOpt(obj.mem_mb) } : {}),
    ...(strOpt(obj.scene) ? { scene: strOpt(obj.scene) } : {}),
    ...(strOpt(obj.room_id) ? { room_id: strOpt(obj.room_id) } : {}),
    ...(events ? { events } : {}),
  };
}

function normalizePerfSnapshot(
  raw: unknown,
  fallbackLabel: string,
  fallbackCreatedAt?: string
): PerfRunSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Performance snapshot must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : fallbackLabel;
  const created_at =
    typeof obj.created_at === 'string' && obj.created_at.trim()
      ? obj.created_at.trim()
      : fallbackCreatedAt || new Date().toISOString();
  const source =
    obj.source === 'benchmark' || obj.source === 'live' || obj.source === 'manual'
      ? obj.source
      : 'manual';

  let frames: PerfFrameSample[] | undefined;
  if (Array.isArray(obj.frames)) {
    frames = [];
    for (let i = 0; i < obj.frames.length; i++) {
      const f = sanitizeFrameSample(obj.frames[i], i);
      if (f) frames.push(f);
    }
  }

  return {
    version: typeof obj.version === 'number' ? obj.version : 1,
    label,
    created_at,
    source,
    target_fps: typeof obj.target_fps === 'number' && obj.target_fps > 0 ? obj.target_fps : 60,
    hitch_threshold_ms:
      typeof obj.hitch_threshold_ms === 'number' && obj.hitch_threshold_ms > 0
        ? obj.hitch_threshold_ms
        : undefined,
    engine: typeof obj.engine === 'string' && obj.engine.trim() ? obj.engine.trim() : undefined,
    scene: typeof obj.scene === 'string' && obj.scene.trim() ? obj.scene.trim() : undefined,
    git: obj.git && typeof obj.git === 'object' ? (obj.git as PerfRunSnapshot['git']) : undefined,
    hardware:
      obj.hardware && typeof obj.hardware === 'object'
        ? (obj.hardware as PerfRunSnapshot['hardware'])
        : undefined,
    duration_s: typeof obj.duration_s === 'number' ? obj.duration_s : undefined,
    summary:
      obj.summary && typeof obj.summary === 'object' && !Array.isArray(obj.summary)
        ? (obj.summary as PerfRunSnapshot['summary'])
        : undefined,
    frames,
    phases: Array.isArray(obj.phases) ? (obj.phases as PerfRunSnapshot['phases']) : undefined,
    zones: Array.isArray(obj.zones) ? (obj.zones as PerfRunSnapshot['zones']) : undefined,
    kpis: Array.isArray(obj.kpis) ? (obj.kpis as PerfRunSnapshot['kpis']) : undefined,
    notes: typeof obj.notes === 'string' ? obj.notes : undefined,
  };
}

export function listPerfRuns(ctx: ResolvedStudioContext): PerfRunSummary[] {
  const dir = getPerfDir(ctx);
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const runs: PerfRunSummary[] = [];

  for (const ent of entries) {
    if (!ent.isFile() || !SAFE_PERF_FILE_RE.test(ent.name) || ent.name === 'manifest.json') continue;
    const full = path.join(dir, ent.name);
    try {
      const stat = fs.statSync(full);
      const parsed = normalizePerfSnapshot(
        JSON.parse(fs.readFileSync(full, 'utf-8')),
        ent.name.replace(/\.json$/i, ''),
        new Date(stat.mtimeMs).toISOString()
      );
      const summary = computePerfSummary(parsed);
      const phases = computePhaseBreakdown(parsed);
      const alerts = derivePerfAlerts(parsed);
      runs.push({
        file: ent.name,
        label: parsed.label,
        created_at: parsed.created_at,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        source: parsed.source || 'manual',
        engine: parsed.engine,
        scene: parsed.scene,
        git: parsed.git,
        target_fps: summary.target_fps,
        frame_count: summary.frame_count,
        duration_s: summary.duration_s,
        avg_ms: summary.avg_ms,
        p95_ms: summary.p95_ms,
        p99_ms: summary.p99_ms,
        one_pct_low_fps: summary.one_pct_low_fps,
        hitch_count: summary.hitch_count,
        alert_count: alerts.length,
        top_phase: phases[0]?.name,
      });
    } catch {
      // skip malformed or partially written snapshot
    }
  }

  runs.sort((a, b) => {
    const aCreated = Date.parse(a.created_at);
    const bCreated = Date.parse(b.created_at);
    const aTs = Number.isFinite(aCreated) ? aCreated : a.mtimeMs;
    const bTs = Number.isFinite(bCreated) ? bCreated : b.mtimeMs;
    return bTs - aTs || b.mtimeMs - a.mtimeMs || b.file.localeCompare(a.file);
  });
  return runs;
}

export function readPerfRun(ctx: ResolvedStudioContext, fileName: string): PerfRunSnapshot {
  const full = resolveSafePerfFile(ctx, fileName);
  if (!fs.existsSync(full)) {
    throw Object.assign(new Error(`Performance snapshot not found: ${fileName}`), { statusCode: 404 });
  }
  const raw = JSON.parse(fs.readFileSync(full, 'utf-8'));
  return normalizePerfSnapshot(raw, fileName.replace(/\.json$/i, ''));
}

export function deletePerfRun(ctx: ResolvedStudioContext, fileName: string): void {
  const full = resolveSafePerfFile(ctx, fileName);
  if (fs.existsSync(full)) {
    fs.unlinkSync(full);
  }
}

async function readGitInfoSafe(gameDir: string): Promise<PerfRunSnapshot['git'] | undefined> {
  try {
    const [shaRes, branchRes, statusRes] = await Promise.all([
      execFileAsync('git', ['-C', gameDir, 'rev-parse', '--short', 'HEAD'], { timeout: 1500 }),
      execFileAsync('git', ['-C', gameDir, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 1500 }),
      execFileAsync('git', ['-C', gameDir, 'status', '--porcelain'], { timeout: 1500 }),
    ]);
    return {
      sha: shaRes.stdout.trim() || undefined,
      branch: branchRes.stdout.trim() || undefined,
      dirty: statusRes.stdout.trim().length > 0,
    };
  } catch {
    return undefined;
  }
}

export function savePerfRunAtomic(
  ctx: ResolvedStudioContext,
  snapshot: PerfRunSnapshot,
  labelOverride?: string
): { file: string; snapshot: PerfRunSnapshot } {
  const dir = getPerfDir(ctx);
  fs.mkdirSync(dir, { recursive: true });
  const rawLabel = (labelOverride || snapshot.label || 'snapshot')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'snapshot';
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '_');
  const file = `${stamp}_${rawLabel}.json`;
  const full = resolveSafePerfFile(ctx, file);
  const next: PerfRunSnapshot = {
    ...snapshot,
    version: snapshot.version || 1,
    label: labelOverride?.trim() || snapshot.label || rawLabel,
    created_at: snapshot.created_at || new Date().toISOString(),
  };
  const tmp = `${full}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, full);
  return { file, snapshot: next };
}

export class PerfWatcher {
  private ctx: ResolvedStudioContext | null;
  private watcher: fs.FSWatcher | null = null;
  private clients = new Set<http.ServerResponse>();
  private debounceTimer: NodeJS.Timeout | null = null;

  constructor(ctx: ResolvedStudioContext | null) {
    this.ctx = ctx;
    if (ctx) this.start();
  }

  rebind(nextCtx: ResolvedStudioContext | null): void {
    this.stopWatcher();
    this.ctx = nextCtx;
    if (nextCtx) {
      this.start();
      this.broadcast({ type: 'project-switched', ts: Date.now() });
    }
  }

  private start(): void {
    if (!this.ctx) return;
    const dir = getPerfDir(this.ctx);
    if (!fs.existsSync(dir)) return;
    try {
      this.watcher = fs.watch(dir, (_evt, filename) => {
        if (filename && !String(filename).endsWith('.json')) return;
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.broadcast({ type: 'changed', file: filename ? String(filename) : '', ts: Date.now() });
        }, 160);
      });
      this.watcher.on('error', () => {
        this.stopWatcher();
      });
    } catch {
      // non-fatal
    }
  }

  private stopWatcher(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
  }

  addClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!this.watcher && this.ctx && fs.existsSync(getPerfDir(this.ctx))) {
      this.start();
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);
    this.clients.add(res);
    const keepalive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        // ignore
      }
    }, 25000);
    req.on('close', () => {
      clearInterval(keepalive);
      this.clients.delete(res);
    });
  }

  broadcast(payload: Record<string, unknown>): void {
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(data);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  close(): void {
    this.stopWatcher();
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

export class LivePerfBuffer {
  private frames: PerfFrameSample[] = [];
  private activeProject: string | null = null;
  private lastIngestAt: string | null = null;
  private engine: string | undefined;
  private scene: string | undefined;
  private targetFps = 60;
  private hardware: PerfRunSnapshot['hardware'] | undefined;
  private lastBroadcastMs = 0;
  private onNotify?: (payload: Record<string, unknown>) => void;

  constructor(onNotify?: (payload: Record<string, unknown>) => void) {
    this.onNotify = onNotify;
  }

  setActiveProject(project: string | null): void {
    const next = project ? project.trim() : null;
    if (next !== this.activeProject) {
      this.activeProject = next;
      this.clear();
    }
  }

  getActiveProject(): string | null {
    return this.activeProject;
  }

  clear(): void {
    this.frames = [];
    this.lastIngestAt = null;
    this.engine = undefined;
    this.scene = undefined;
    this.targetFps = 60;
    this.hardware = undefined;
    this.onNotify?.({ type: 'live', frame_count: 0, ts: Date.now() });
  }

  ingestBatch(
    body: Record<string, unknown>,
    opts?: { expectedProject?: string | null; isGameRunning?: boolean }
  ): { accepted: number; dropped: number; total_buffered: number; ignored?: boolean; reason?: string } {
    const expectedProject = opts?.expectedProject !== undefined ? opts.expectedProject : this.activeProject;
    const incomingProject = typeof body.project === 'string' && body.project.trim() ? body.project.trim() : null;
    if (expectedProject && incomingProject && incomingProject !== expectedProject) {
      return {
        accepted: 0,
        dropped: 0,
        total_buffered: this.frames.length,
        ignored: true,
        reason: 'project_mismatch',
      };
    }

    const incomingEngine = typeof body.engine === 'string' && body.engine.trim() ? body.engine.trim().slice(0, 64) : undefined;
    const incomingScene = typeof body.scene === 'string' && body.scene.trim() ? body.scene.trim().slice(0, 80) : undefined;

    // Guard against stray background demo tabs (e.g. sunstone_keep / cinder_hop) posting when another project is active
    if (expectedProject && !incomingProject && incomingScene) {
      const normalizedScene = incomingScene.toLowerCase().replace(/_/g, '-');
      const normalizedProj = expectedProject.toLowerCase().replace(/_/g, '-');
      const KNOWN_DEMO_SCENES = new Set(['sunstone-keep', 'cinder-hop', 'hexbound', 'lantern-ward', 'ashenvale-chronicles']);
      if (KNOWN_DEMO_SCENES.has(normalizedScene) && normalizedScene !== normalizedProj) {
        return {
          accepted: 0,
          dropped: 0,
          total_buffered: this.frames.length,
          ignored: true,
          reason: 'foreign_demo_scene',
        };
      }
    }

    // If a new engine or scene starts streaming into an existing buffer, drop stale frames from the prior stream
    if (
      this.frames.length > 0 &&
      ((incomingEngine && this.engine && incomingEngine !== this.engine) ||
        (incomingScene && this.scene && incomingScene !== this.scene))
    ) {
      this.frames = [];
    }

    if (incomingEngine) {
      this.engine = incomingEngine;
    }
    if (incomingScene) {
      this.scene = incomingScene;
    }
    if (typeof body.target_fps === 'number' && Number.isFinite(body.target_fps) && body.target_fps > 0) {
      this.targetFps = Math.round(body.target_fps);
    }
    if (body.hardware && typeof body.hardware === 'object' && !Array.isArray(body.hardware)) {
      this.hardware = body.hardware as PerfRunSnapshot['hardware'];
    }

    const rawList = Array.isArray(body.frames)
      ? body.frames
      : typeof (body.frame_ms ?? body.frameMs) === 'number'
        ? [body]
        : [];

    let accepted = 0;
    let dropped = 0;
    for (const raw of rawList) {
      if (accepted >= 600) break;
      const sample = sanitizeFrameSample(raw, this.frames.length);
      if (!sample) {
        dropped++;
        continue;
      }
      if (!sample.scene && this.scene) sample.scene = this.scene;
      this.frames.push(sample);
      accepted++;
    }

    if (this.frames.length > MAX_LIVE_FRAMES) {
      this.frames.splice(0, this.frames.length - MAX_LIVE_FRAMES);
    }

    if (accepted > 0) {
      this.lastIngestAt = new Date().toISOString();
      const now = Date.now();
      if (now - this.lastBroadcastMs >= 350) {
        this.lastBroadcastMs = now;
        this.onNotify?.({ type: 'live', frame_count: this.frames.length, ts: now });
      }
    }

    return { accepted, dropped, total_buffered: this.frames.length };
  }

  private asSnapshot(label = 'live'): PerfRunSnapshot {
    return {
      version: 1,
      label,
      created_at: this.lastIngestAt || new Date().toISOString(),
      source: 'live',
      target_fps: this.targetFps,
      engine: this.engine,
      scene: this.scene,
      hardware: this.hardware,
      frames: this.frames,
    };
  }

  getSummaryBrief(): LivePerfBrief {
    if (this.frames.length === 0) {
      return {
        frame_count: 0,
        last_ingest_at: this.lastIngestAt,
        engine: this.engine,
        scene: this.scene,
        target_fps: this.targetFps,
        avg_ms: 0,
        p95_ms: 0,
        hitch_count: 0,
      };
    }
    const summary = computePerfSummary(this.asSnapshot());
    return {
      frame_count: this.frames.length,
      last_ingest_at: this.lastIngestAt,
      engine: this.engine,
      scene: this.scene,
      target_fps: this.targetFps,
      avg_ms: summary.avg_ms,
      p95_ms: summary.p95_ms,
      hitch_count: summary.hitch_count,
    };
  }

  getLiveStatus(): LivePerfStatus {
    if (this.frames.length === 0) {
      return {
        frame_count: 0,
        last_ingest_at: this.lastIngestAt,
        engine: this.engine,
        scene: this.scene,
        target_fps: this.targetFps,
        summary: null,
        recent_frames: [],
        phases: [],
      };
    }
    const snap = this.asSnapshot();
    return {
      frame_count: this.frames.length,
      last_ingest_at: this.lastIngestAt,
      engine: this.engine,
      scene: this.scene,
      target_fps: this.targetFps,
      summary: computePerfSummary(snap),
      recent_frames: this.frames.slice(-300),
      phases: computePhaseBreakdown(snap),
    };
  }

  async freezeToSnapshot(
    ctx: ResolvedStudioContext,
    label = 'live_capture'
  ): Promise<{ file: string; snapshot: PerfRunSnapshot }> {
    if (this.frames.length === 0) {
      throw Object.assign(new Error('No live performance frames buffered yet.'), { statusCode: 400 });
    }
    const git = await readGitInfoSafe(ctx.gameDir);
    const snap = this.asSnapshot(label);
    snap.created_at = new Date().toISOString();
    if (git) snap.git = git;
    return savePerfRunAtomic(ctx, snap, label);
  }
}

// =============================================================================
// Zero-Setup Static Asset & Build Budget Audit
// =============================================================================

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export interface GltfGeometryStats {
  meshCount: number;
  nodeCount: number;
  triangleCount: number;
  embeddedImages: number;
  skinCount: number;
  animations: string[];
}

function parseGltfJsonStats(gltf: Record<string, unknown>): GltfGeometryStats {
  const meshes = Array.isArray(gltf.meshes) ? (gltf.meshes as Array<Record<string, unknown>>) : [];
  const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const accessors = Array.isArray(gltf.accessors) ? (gltf.accessors as Array<Record<string, unknown>>) : [];
  const images = Array.isArray(gltf.images) ? gltf.images : [];
  const skins = Array.isArray(gltf.skins) ? gltf.skins : [];
  const rawAnims = Array.isArray(gltf.animations) ? (gltf.animations as Array<Record<string, unknown>>) : [];
  const animSet = new Set<string>();
  for (let i = 0; i < rawAnims.length; i++) {
    const animName = rawAnims[i]?.name;
    const rawName = typeof animName === 'string' ? animName.trim() : '';
    animSet.add(rawName || `Animation_${i}`);
  }
  const animations = Array.from(animSet).sort((a, b) => a.localeCompare(b));

  let triangles = 0;
  for (const mesh of meshes) {
    const prims = Array.isArray(mesh.primitives) ? (mesh.primitives as Array<Record<string, unknown>>) : [];
    for (const prim of prims) {
      const mode = typeof prim.mode === 'number' ? prim.mode : 4; // 4 = TRIANGLES
      let count = 0;
      if (typeof prim.indices === 'number' && accessors[prim.indices]) {
        count = Number(accessors[prim.indices].count) || 0;
      } else if (prim.attributes && typeof prim.attributes === 'object') {
        const posIdx = (prim.attributes as Record<string, unknown>).POSITION;
        if (typeof posIdx === 'number' && accessors[posIdx]) {
          count = Number(accessors[posIdx].count) || 0;
        }
      }
      if (count > 0) {
        if (mode === 4) triangles += Math.floor(count / 3);
        else if (mode === 5 || mode === 6) triangles += Math.max(0, count - 2);
      }
    }
  }
  return {
    meshCount: meshes.length,
    nodeCount: nodes.length,
    triangleCount: triangles,
    embeddedImages: images.length,
    skinCount: skins.length,
    animations,
  };
}

export function readGltfStats(filePath: string): GltfGeometryStats | null {
  try {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.gltf') {
      const text = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(text) as Record<string, unknown>;
      return parseGltfJsonStats(parsed);
    }
    if (ext === '.glb') {
      const fd = fs.openSync(filePath, 'r');
      try {
        const header = Buffer.alloc(20);
        const n = fs.readSync(fd, header, 0, 20, 0);
        if (n < 20) return null;
        // GLB magic: 'glTF' (0x46546C67)
        if (header.toString('ascii', 0, 4) !== 'glTF') return null;
        const chunkLen = header.readUInt32LE(12);
        const chunkType = header.readUInt32LE(16);
        // JSON chunk type: 0x4E4F534A ('JSON')
        if (chunkType !== 0x4e4f534a || chunkLen <= 0 || chunkLen > 10 * 1024 * 1024) return null;
        const jsonBuf = Buffer.alloc(chunkLen);
        const readJson = fs.readSync(fd, jsonBuf, 0, chunkLen, 20);
        if (readJson < chunkLen) return null;
        const parsed = JSON.parse(jsonBuf.toString('utf-8')) as Record<string, unknown>;
        return parseGltfJsonStats(parsed);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return null;
  }
  return null;
}

function walkAssetFiles(rootDir: string, maxFiles = 5000): string[] {
  const results: string[] = [];
  if (!fs.existsSync(rootDir)) return results;
  const walk = (cur: string, depth: number) => {
    if (depth > 8 || results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) return;
      if (ent.name.startsWith('.')) continue;
      if (ent.isDirectory()) {
        if (SKIP_ASSET_DIRS.has(ent.name)) continue;
        walk(path.join(cur, ent.name), depth + 1);
      } else if (ent.isFile()) {
        results.push(path.join(cur, ent.name));
      }
    }
  };
  walk(rootDir, 0);
  results.sort();
  return results;
}

function sumDirectoryBytes(dirPath: string, maxDepth = 5, maxFiles = 2000): { bytes: number; files: number; jsBytes: number; wasmBytes: number } {
  let bytes = 0;
  let files = 0;
  let jsBytes = 0;
  let wasmBytes = 0;
  if (!fs.existsSync(dirPath)) return { bytes, files, jsBytes, wasmBytes };
  const walk = (cur: string, depth: number) => {
    if (depth > maxDepth || files >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (files >= maxFiles) return;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(full);
          bytes += st.size;
          files++;
          const lower = ent.name.toLowerCase();
          if (lower.endsWith('.js') || lower.endsWith('.mjs')) jsBytes += st.size;
          if (lower.endsWith('.wasm')) wasmBytes += st.size;
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dirPath, 0);
  return { bytes, files, jsBytes, wasmBytes };
}

function elevateSeverity(cur: AssetBudgetSeverity, next: AssetBudgetSeverity): AssetBudgetSeverity {
  if (cur === 'critical' || next === 'critical') return 'critical';
  if (cur === 'warn' || next === 'warn') return 'warn';
  return 'ok';
}

export function auditAssetBudgets(ctx: ResolvedStudioContext): AssetBudgetReport {
  const files = walkAssetFiles(ctx.assetsDir);
  const items: AssetBudgetItem[] = [];

  let diskBytes = 0;
  let vramBytes = 0;
  let audioBytes = 0;
  let modelBytes = 0;
  let visualCount = 0;
  let audioCount = 0;
  let modelCount = 0;
  let warnCount = 0;
  let criticalCount = 0;

  for (const fullPath of files) {
    const ext = path.extname(fullPath).toLowerCase();
    const modality = classifyModality(ext);
    if (!modality) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    const rel = path.relative(ctx.assetsDir, fullPath).replace(/\\/g, '/');
    const key = `assets/${rel}`;
    const relParts = rel.split('/');
    const category = relParts.length > 1 ? relParts[0] : modality;
    const warnings: string[] = [];
    let severity: AssetBudgetSeverity = 'ok';

    diskBytes += stat.size;
    const item: AssetBudgetItem = {
      key,
      rel,
      modality,
      category,
      ext: ext.slice(1),
      disk_bytes: stat.size,
      severity: 'ok',
      warnings,
    };

    if (modality === 'visual') {
      visualCount++;
      const dims = readImageDimensions(fullPath);
      if (dims) {
        item.width = dims.width;
        item.height = dims.height;
        item.is_pot = isPowerOfTwo(dims.width) && isPowerOfTwo(dims.height);
        // Uncompressed RGBA8 + 33% mipmap chain estimate
        const estVram = Math.round(dims.width * dims.height * 4 * 1.333);
        item.vram_bytes = estVram;
        vramBytes += estVram;

        const maxDim = Math.max(dims.width, dims.height);
        if (maxDim > 2048 || estVram > 16 * 1024 * 1024) {
          severity = elevateSeverity(severity, 'critical');
          warnings.push(`Oversized texture (${dims.width}×${dims.height}, ~${(estVram / (1024 * 1024)).toFixed(1)} MB VRAM)`);
        } else if (maxDim > 1024) {
          severity = elevateSeverity(severity, 'warn');
          warnings.push(`Large texture (${dims.width}×${dims.height})`);
        }
        if (maxDim >= 512 && !item.is_pot) {
          severity = elevateSeverity(severity, 'warn');
          warnings.push(`Non-power-of-two large texture (${dims.width}×${dims.height})`);
        }
      }
      if (stat.size > 4 * 1024 * 1024) {
        severity = elevateSeverity(severity, 'critical');
        warnings.push(`Heavy image on disk (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
      } else if (stat.size > 2 * 1024 * 1024) {
        severity = elevateSeverity(severity, 'warn');
        warnings.push(`Large image on disk (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
      }
    } else if (modality === 'audio') {
      audioCount++;
      audioBytes += stat.size;
      const isUncompressed = ext === '.wav' || ext === '.flac';
      if (isUncompressed && stat.size > 8 * 1024 * 1024) {
        severity = elevateSeverity(severity, 'critical');
        warnings.push(`Uncompressed ${ext.toUpperCase()} (${(stat.size / (1024 * 1024)).toFixed(1)} MB) — convert to .ogg/.mp3`);
      } else if (isUncompressed && stat.size > 2 * 1024 * 1024) {
        severity = elevateSeverity(severity, 'warn');
        warnings.push(`Large uncompressed ${ext.toUpperCase()} (${(stat.size / (1024 * 1024)).toFixed(1)} MB) — consider .ogg`);
      } else if (stat.size > 10 * 1024 * 1024) {
        severity = elevateSeverity(severity, 'warn');
        warnings.push(`Large audio file (${(stat.size / (1024 * 1024)).toFixed(1)} MB) — ensure streaming decode`);
      }
    } else if (modality === 'model') {
      modelCount++;
      modelBytes += stat.size;
      const stats = readGltfStats(fullPath);
      if (stats) {
        item.mesh_count = stats.meshCount;
        item.triangle_count = stats.triangleCount;
        item.embedded_images = stats.embeddedImages;
        if (stats.triangleCount > 150000) {
          severity = elevateSeverity(severity, 'critical');
          warnings.push(`Very high poly count (${stats.triangleCount.toLocaleString()} tris)`);
        } else if (stats.triangleCount > 50000) {
          severity = elevateSeverity(severity, 'warn');
          warnings.push(`High poly count (${stats.triangleCount.toLocaleString()} tris)`);
        }
      }
      if (stat.size > 15 * 1024 * 1024) {
        severity = elevateSeverity(severity, 'critical');
        warnings.push(`Heavy 3D model (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
      } else if (stat.size > 5 * 1024 * 1024) {
        severity = elevateSeverity(severity, 'warn');
        warnings.push(`Large 3D model (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
      }
    }

    item.severity = severity;
    if (severity === 'critical') criticalCount++;
    else if (severity === 'warn') warnCount++;
    items.push(item);
  }

  // Sort: critical first, then warn, then largest VRAM / disk footprint
  const sevRank: Record<AssetBudgetSeverity, number> = { critical: 0, warn: 1, ok: 2 };
  items.sort(
    (a, b) =>
      sevRank[a.severity] - sevRank[b.severity] ||
      (b.vram_bytes ?? b.disk_bytes) - (a.vram_bytes ?? a.disk_bytes)
  );

  const buildOutputs: AssetBudgetReport['build_outputs'] = [];
  const distDir = path.join(ctx.gameDir, 'dist');
  if (fs.existsSync(distDir) && fs.statSync(distDir).isDirectory()) {
    const d = sumDirectoryBytes(distDir);
    if (d.bytes > 0) {
      const parts: string[] = [`${d.files} files`];
      if (d.jsBytes > 0) parts.push(`JS ${(d.jsBytes / 1024).toFixed(0)} KB`);
      if (d.wasmBytes > 0) parts.push(`WASM ${(d.wasmBytes / 1024).toFixed(0)} KB`);
      buildOutputs.push({
        label: 'Web Bundle (dist/)',
        path: 'dist',
        bytes: d.bytes,
        detail: parts.join(' · '),
      });
    }
  }
  const releaseDir = path.join(ctx.gameDir, 'target', 'release');
  if (fs.existsSync(releaseDir) && fs.statSync(releaseDir).isDirectory()) {
    try {
      const ents = fs.readdirSync(releaseDir, { withFileTypes: true });
      for (const ent of ents) {
        if (!ent.isFile() || ent.name.includes('.')) continue;
        const full = path.join(releaseDir, ent.name);
        const st = fs.statSync(full);
        if ((st.mode & 0o111) !== 0 && st.size > 100 * 1024) {
          buildOutputs.push({
            label: `Release Binary (${ent.name})`,
            path: `target/release/${ent.name}`,
            bytes: st.size,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    generated_at: new Date().toISOString(),
    totals: {
      count: items.length,
      visual_count: visualCount,
      audio_count: audioCount,
      model_count: modelCount,
      disk_bytes: diskBytes,
      vram_bytes: vramBytes,
      audio_bytes: audioBytes,
      model_bytes: modelBytes,
      warn_count: warnCount,
      critical_count: criticalCount,
    },
    build_outputs: buildOutputs,
    items,
  };
}

// =============================================================================
// Managed Game Process RSS & CPU Sampler (POSIX macOS / Linux)
// =============================================================================

export async function sampleProcessPerf(
  procStatus: GameProcessStatus | null
): Promise<ProcessPerfSample> {
  const ts = Date.now();
  const pid = procStatus?.pid ?? null;
  const running = Boolean(
    pid && (procStatus?.state === 'running' || procStatus?.state === 'starting')
  );
  const url = procStatus?.url ?? null;
  const isWebProcess = Boolean(url);

  if (!running || !pid || process.platform === 'win32') {
    return {
      available: process.platform !== 'win32',
      running,
      pid,
      url,
      isWebProcess,
      rss_mb: null,
      cpu_pct: null,
      process_count: 0,
      ts,
    };
  }

  try {
    const { stdout } = await execFileAsync('ps', ['-axo', 'pgid=,rss=,%cpu='], {
      timeout: 1200,
      maxBuffer: 2 * 1024 * 1024,
    });
    let rssKb = 0;
    let cpuPct = 0;
    let count = 0;
    for (const line of stdout.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const pgid = Number(parts[0]);
      if (pgid !== pid) continue;
      const rss = Number(parts[1]);
      const cpu = Number(parts[2]);
      if (Number.isFinite(rss)) rssKb += rss;
      if (Number.isFinite(cpu)) cpuPct += cpu;
      count++;
    }
    return {
      available: true,
      running: count > 0,
      pid,
      url,
      isWebProcess,
      rss_mb: count > 0 ? Math.round((rssKb / 1024) * 10) / 10 : null,
      cpu_pct: count > 0 ? Math.round(cpuPct * 10) / 10 : null,
      process_count: count,
      ts,
    };
  } catch {
    return {
      available: false,
      running,
      pid,
      url,
      isWebProcess,
      rss_mb: null,
      cpu_pct: null,
      process_count: 0,
      ts,
    };
  }
}
