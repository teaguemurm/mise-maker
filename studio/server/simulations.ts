import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { deriveSimAlerts } from '../src/shared/simDiff.ts';
import type { SimRunSnapshot, SimRunSummary } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveContainedPath } from './security.ts';

const SAFE_SIM_FILE_RE = /^[a-zA-Z0-9._-]+\.json$/;

export function getSimulationsDir(ctx: ResolvedStudioContext): string {
  return path.join(ctx.gameDir, 'docs', 'simulations');
}

function resolveSafeSimFile(ctx: ResolvedStudioContext, fileName: string): string {
  const base = path.basename(fileName);
  if (!SAFE_SIM_FILE_RE.test(base) || base !== fileName) {
    throw Object.assign(new Error(`Invalid simulation filename: ${fileName}`), { statusCode: 400 });
  }
  const dir = resolveContainedPath(ctx.gameDir, path.join('docs', 'simulations'), {
    label: 'simulations directory',
    allowRoot: false,
    statusCode: 403,
  });
  return resolveContainedPath(dir, base, {
    label: 'simulation filename',
    allowRoot: false,
    rejectSymlinkLeaf: true,
    statusCode: 403,
  });
}

function normalizeSnapshot(raw: unknown, fallbackLabel: string): SimRunSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Simulation snapshot must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : fallbackLabel;
  const created_at =
    typeof obj.created_at === 'string' && obj.created_at.trim()
      ? obj.created_at.trim()
      : new Date().toISOString();

  return {
    version: typeof obj.version === 'number' ? obj.version : 1,
    label,
    created_at,
    git: obj.git && typeof obj.git === 'object' ? (obj.git as SimRunSnapshot['git']) : undefined,
    seed_count: typeof obj.seed_count === 'number' ? obj.seed_count : undefined,
    trial_count: typeof obj.trial_count === 'number' ? obj.trial_count : undefined,
    suites: Array.isArray(obj.suites) ? obj.suites.map(String) : undefined,
    elapsed_s: typeof obj.elapsed_s === 'number' ? obj.elapsed_s : undefined,
    tuning_snapshot:
      obj.tuning_snapshot && typeof obj.tuning_snapshot === 'object' && !Array.isArray(obj.tuning_snapshot)
        ? (obj.tuning_snapshot as SimRunSnapshot['tuning_snapshot'])
        : undefined,
    entities_snapshot:
      obj.entities_snapshot && typeof obj.entities_snapshot === 'object' && !Array.isArray(obj.entities_snapshot)
        ? (obj.entities_snapshot as SimRunSnapshot['entities_snapshot'])
        : undefined,
    kpis: Array.isArray(obj.kpis) ? (obj.kpis as SimRunSnapshot['kpis']) : undefined,
    alerts: Array.isArray(obj.alerts) ? (obj.alerts as SimRunSnapshot['alerts']) : undefined,
    entities: Array.isArray(obj.entities) ? (obj.entities as SimRunSnapshot['entities']) : undefined,
    matrices: Array.isArray(obj.matrices) ? (obj.matrices as SimRunSnapshot['matrices']) : undefined,
    scenarios: Array.isArray(obj.scenarios) ? (obj.scenarios as SimRunSnapshot['scenarios']) : undefined,
    distributions: Array.isArray(obj.distributions)
      ? (obj.distributions as SimRunSnapshot['distributions'])
      : undefined,
    drivers: Array.isArray(obj.drivers) ? (obj.drivers as SimRunSnapshot['drivers']) : undefined,
    smells: Array.isArray(obj.smells) ? (obj.smells as SimRunSnapshot['smells']) : undefined,
  };
}

export function listSimulationRuns(ctx: ResolvedStudioContext): SimRunSummary[] {
  const dir = getSimulationsDir(ctx);
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const runs: SimRunSummary[] = [];

  for (const ent of entries) {
    if (!ent.isFile() || !SAFE_SIM_FILE_RE.test(ent.name) || ent.name === 'manifest.json') continue;
    const full = path.join(dir, ent.name);
    try {
      const stat = fs.statSync(full);
      const parsed = normalizeSnapshot(JSON.parse(fs.readFileSync(full, 'utf-8')), ent.name.replace(/\.json$/i, ''));
      const alerts = deriveSimAlerts(parsed);
      const inferredTrials =
        parsed.trial_count ??
        (parsed.scenarios || []).reduce((acc, s) => acc + (s.samples || 0), 0);
      const suites =
        parsed.suites && parsed.suites.length > 0
          ? parsed.suites
          : Array.from(new Set((parsed.scenarios || []).map((s) => s.suite).filter((v): v is string => Boolean(v))));
      runs.push({
        file: ent.name,
        label: parsed.label,
        created_at: parsed.created_at,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        git: parsed.git,
        seed_count: parsed.seed_count ?? 0,
        trial_count: inferredTrials,
        suites,
        elapsed_s: parsed.elapsed_s ?? 0,
        alert_count: alerts.length,
        smell_count: (parsed.smells || []).length,
      });
    } catch {
      // skip malformed or half-written JSON
    }
  }

  runs.sort((a, b) => b.mtimeMs - a.mtimeMs || b.file.localeCompare(a.file));
  return runs;
}

export function readSimulationRun(ctx: ResolvedStudioContext, fileName: string): SimRunSnapshot {
  const full = resolveSafeSimFile(ctx, fileName);
  if (!fs.existsSync(full)) {
    throw Object.assign(new Error(`Simulation snapshot not found: ${fileName}`), { statusCode: 404 });
  }
  const raw = JSON.parse(fs.readFileSync(full, 'utf-8'));
  return normalizeSnapshot(raw, fileName.replace(/\.json$/i, ''));
}

export function deleteSimulationRun(ctx: ResolvedStudioContext, fileName: string): void {
  const full = resolveSafeSimFile(ctx, fileName);
  if (fs.existsSync(full)) {
    fs.unlinkSync(full);
  }
}

export class SimulationsWatcher {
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
    const dir = getSimulationsDir(this.ctx);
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
    if (!this.watcher && this.ctx && fs.existsSync(getSimulationsDir(this.ctx))) {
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
