import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildStarterGddMarkdown,
  createDefaultDesignRubric,
  DEFAULT_DESIGN_ATTRIBUTION,
} from '../src/shared/designDefaults.ts';
import type {
  DesignAuditCategoryReport,
  DesignAuditCategoryStatus,
  DesignAuditDecision,
  DesignAuditPriority,
  DesignAuditReport,
  DesignAuditSuggestion,
  DesignGddPayload,
  DesignRubric,
  DesignRubricCategory,
  DesignWorkspacePayload,
  ReviewLedger,
} from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { listAllTuningFiles, listCaptures } from './gameData.ts';
import {
  deleteSectionVerdict,
  type LedgerStateCache,
  updateSectionVerdict,
} from './ledger.ts';

const execFileAsync = promisify(execFile);

const VALID_CATEGORY_STATUS = new Set<DesignAuditCategoryStatus>([
  'strong',
  'attention',
  'opportunity',
  'not_applicable',
]);
const VALID_DECISIONS = new Set<DesignAuditDecision>([
  'pending',
  'accepted',
  'parked',
  'dismissed',
]);
const VALID_PRIORITIES = new Set<DesignAuditPriority>(['high', 'medium', 'low']);

export function getDocsDir(ctx: ResolvedStudioContext): string {
  return path.join(ctx.gameDir, 'docs');
}

export function getGddPath(ctx: ResolvedStudioContext): string {
  return path.join(getDocsDir(ctx), 'GAME_DESIGN.md');
}

export function getRubricPath(ctx: ResolvedStudioContext): string {
  return path.join(getDocsDir(ctx), 'design_rubric.json');
}

export function getAuditPath(ctx: ResolvedStudioContext): string {
  return path.join(getDocsDir(ctx), 'design_audit.json');
}

function writeTextAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, content, 'utf-8');
  fs.renameSync(tmp, filePath);
}

function extractMarkdownHeadings(content: string): string[] {
  const headings: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^(#{1,3})\s+(.+?)\s*$/);
    if (m?.[2]) {
      headings.push(m[2].replace(/\s+#+$/, '').trim());
    }
  }
  return headings;
}

async function computeGddDrift(
  ctx: ResolvedStudioContext,
  gddExists: boolean
): Promise<{ isGitRepo: boolean; driftCommits: number | null }> {
  try {
    await execFileAsync('git', ['-C', ctx.gameDir, 'rev-parse', '--is-inside-work-tree'], {
      timeout: 2500,
    });
  } catch {
    return { isGitRepo: false, driftCommits: null };
  }

  if (!gddExists) {
    return { isGitRepo: true, driftCommits: null };
  }

  try {
    const lastHashOut = await execFileAsync(
      'git',
      ['-C', ctx.gameDir, 'log', '-n', '1', '--format=%H', '--', 'docs/GAME_DESIGN.md'],
      { timeout: 2500 }
    );
    const lastHash = lastHashOut.stdout.trim();
    if (!lastHash) {
      // File exists on disk but hasn't been committed yet
      return { isGitRepo: true, driftCommits: 0 };
    }
    const countOut = await execFileAsync(
      'git',
      ['-C', ctx.gameDir, 'rev-list', '--count', `${lastHash}..HEAD`, '--', '.', ':!docs'],
      { timeout: 2500 }
    );
    const count = Number.parseInt(countOut.stdout.trim(), 10);
    return { isGitRepo: true, driftCommits: Number.isFinite(count) ? count : 0 };
  } catch {
    return { isGitRepo: true, driftCommits: null };
  }
}

export async function readGddPayload(ctx: ResolvedStudioContext): Promise<DesignGddPayload> {
  const filePath = getGddPath(ctx);
  const exists = fs.existsSync(filePath);
  let content = '';
  let mtimeMs: number | null = null;
  if (exists) {
    try {
      content = fs.readFileSync(filePath, 'utf-8');
      mtimeMs = fs.statSync(filePath).mtimeMs;
    } catch {
      content = '';
    }
  }
  const { isGitRepo, driftCommits } = await computeGddDrift(ctx, exists);
  return {
    exists,
    path: 'docs/GAME_DESIGN.md',
    content,
    mtimeMs,
    headings: extractMarkdownHeadings(content),
    driftCommits,
    isGitRepo,
  };
}

export async function writeGddAtomic(
  ctx: ResolvedStudioContext,
  content: string
): Promise<DesignGddPayload> {
  const normalized = content.endsWith('\n') ? content : `${content}\n`;
  writeTextAtomic(getGddPath(ctx), normalized);
  return readGddPayload(ctx);
}

export function appendToGddParkingLot(
  ctx: ResolvedStudioContext,
  entry: { id: string; title: string; detail?: string }
): { updated: boolean; content: string } {
  const gddPath = getGddPath(ctx);
  let content = fs.existsSync(gddPath)
    ? fs.readFileSync(gddPath, 'utf-8')
    : buildStarterGddMarkdown(ctx.config.title, ctx.config.genre);

  const marker = `<!-- parked:${entry.id} -->`;
  if (content.includes(marker)) {
    return { updated: false, content };
  }

  const cleanDetail = (entry.detail || '').replace(/\s+/g, ' ').trim();
  const bullet = cleanDetail
    ? `- **${entry.title.trim()}:** ${cleanDetail} ${marker}`
    : `- **${entry.title.trim()}** ${marker}`;

  const headingRe = /^##\s+Parking Lot.*$/m;
  const match = content.match(headingRe);
  if (match && match.index !== undefined) {
    const afterHeadingIdx = match.index + match[0].length;
    const rest = content.slice(afterHeadingIdx);
    const nextHeading = rest.search(/\n##\s+/);
    if (nextHeading >= 0) {
      const insertAt = afterHeadingIdx + nextHeading;
      const before = content.slice(0, insertAt).replace(/\s*$/, '');
      const after = content.slice(insertAt);
      content = `${before}\n${bullet}\n${after}`;
    } else {
      content = `${content.replace(/\s*$/, '')}\n${bullet}\n`;
    }
  } else {
    content = `${content.replace(/\s*$/, '')}\n\n## Parking Lot (Shelved Ideas)\n${bullet}\n`;
  }

  writeTextAtomic(gddPath, content);
  return { updated: true, content };
}

function slugifyCategoryId(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `category-${fallbackIndex + 1}`;
}

function normalizeRubric(raw: Partial<DesignRubric> | null | undefined): DesignRubric {
  const defaults = createDefaultDesignRubric();
  if (!raw || !Array.isArray(raw.categories) || raw.categories.length === 0) {
    return defaults;
  }

  const seenIds = new Set<string>();
  const categories: DesignRubricCategory[] = [];
  raw.categories.forEach((cat, idx) => {
    if (!cat || typeof cat !== 'object') return;
    const name = typeof cat.name === 'string' && cat.name.trim() ? cat.name.trim() : `Category ${idx + 1}`;
    let id = slugifyCategoryId(typeof cat.id === 'string' && cat.id.trim() ? cat.id : name, idx);
    while (seenIds.has(id)) {
      id = `${id}-${idx + 1}`;
    }
    seenIds.add(id);
    const criteria = Array.isArray(cat.criteria)
      ? cat.criteria.map((c) => String(c || '').trim()).filter(Boolean)
      : [];
    categories.push({
      id,
      name,
      description: typeof cat.description === 'string' ? cat.description.trim() : '',
      enabled: cat.enabled !== false,
      criteria,
      builtIn: Boolean(cat.builtIn),
    });
  });

  if (categories.length === 0) {
    return defaults;
  }

  return {
    version: typeof raw.version === 'number' ? raw.version : 1,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : '',
    attribution:
      typeof raw.attribution === 'string' && raw.attribution.trim()
        ? raw.attribution.trim()
        : DEFAULT_DESIGN_ATTRIBUTION,
    categories,
  };
}

export function readDesignRubric(ctx: ResolvedStudioContext): {
  rubric: DesignRubric;
  existsOnDisk: boolean;
} {
  const filePath = getRubricPath(ctx);
  if (!fs.existsSync(filePath)) {
    return { rubric: createDefaultDesignRubric(), existsOnDisk: false };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<DesignRubric>;
    return { rubric: normalizeRubric(parsed), existsOnDisk: true };
  } catch {
    return { rubric: createDefaultDesignRubric(), existsOnDisk: true };
  }
}

export function writeDesignRubricAtomic(
  ctx: ResolvedStudioContext,
  input: Partial<DesignRubric>
): DesignRubric {
  const normalized = normalizeRubric(input);
  const next: DesignRubric = {
    ...normalized,
    version: 1,
    updated_at: new Date().toISOString(),
  };
  writeTextAtomic(getRubricPath(ctx), JSON.stringify(next, null, 2) + '\n');
  return next;
}

export function resetDesignRubric(ctx: ResolvedStudioContext): DesignRubric {
  const defaults = createDefaultDesignRubric();
  return writeDesignRubricAtomic(ctx, defaults);
}

function normalizeAuditReport(raw: Record<string, unknown> | null | undefined): DesignAuditReport | null {
  if (!raw || typeof raw !== 'object') return null;

  const rawCategories = Array.isArray(raw.categories) ? raw.categories : [];
  const categories: DesignAuditCategoryReport[] = rawCategories
    .filter((c): c is Partial<DesignAuditCategoryReport> => Boolean(c && typeof c === 'object'))
    .map((c, idx) => {
      const status = VALID_CATEGORY_STATUS.has(c.status as DesignAuditCategoryStatus)
        ? (c.status as DesignAuditCategoryStatus)
        : 'opportunity';
      const categoryId =
        typeof c.category_id === 'string' && c.category_id.trim()
          ? c.category_id.trim()
          : `category-${idx + 1}`;
      return {
        category_id: categoryId,
        category_name:
          typeof c.category_name === 'string' && c.category_name.trim()
            ? c.category_name.trim()
            : categoryId,
        status,
        summary: typeof c.summary === 'string' ? c.summary.trim() : '',
        strengths: Array.isArray(c.strengths)
          ? c.strengths.map((s) => String(s || '').trim()).filter(Boolean)
          : [],
        observations: Array.isArray(c.observations)
          ? c.observations.map((o) => String(o || '').trim()).filter(Boolean)
          : [],
      };
    });

  const seenSugIds = new Set<string>();
  const rawSuggestions = Array.isArray(raw.suggestions) ? raw.suggestions : [];
  const suggestions: DesignAuditSuggestion[] = rawSuggestions
    .filter((s): s is Partial<DesignAuditSuggestion> => Boolean(s && typeof s === 'object'))
    .map((s, idx) => {
          let id =
            typeof s.id === 'string' && s.id.trim()
              ? s.id.trim().replace(/[^a-zA-Z0-9_-]+/g, '_')
              : `sug_${idx + 1}`;
          while (seenSugIds.has(id)) {
            id = `${id}_${idx + 1}`;
          }
          seenSugIds.add(id);
          const priority = VALID_PRIORITIES.has(s.priority as DesignAuditPriority)
            ? (s.priority as DesignAuditPriority)
            : 'medium';
          const decision = VALID_DECISIONS.has(s.decision as DesignAuditDecision)
            ? (s.decision as DesignAuditDecision)
            : 'pending';
          return {
            id,
            category_id:
              typeof s.category_id === 'string' && s.category_id.trim()
                ? s.category_id.trim()
                : categories[0]?.category_id || 'general',
            title:
              typeof s.title === 'string' && s.title.trim()
                ? s.title.trim()
                : `Suggestion ${idx + 1}`,
            target_feeling: typeof s.target_feeling === 'string' ? s.target_feeling.trim() : '',
            root_problem: typeof s.root_problem === 'string' ? s.root_problem.trim() : '',
            proposed_change: typeof s.proposed_change === 'string' ? s.proposed_change.trim() : '',
            affected_files: Array.isArray(s.affected_files)
              ? s.affected_files.map((f) => String(f || '').trim()).filter(Boolean)
              : [],
            gdd_update: typeof s.gdd_update === 'string' ? s.gdd_update.trim() : '',
            priority,
            decision,
            edited_change: typeof s.edited_change === 'string' ? s.edited_change : undefined,
            developer_note: typeof s.developer_note === 'string' ? s.developer_note : undefined,
        updated_at: typeof s.updated_at === 'string' ? s.updated_at : undefined,
      };
    });

  return {
    version: typeof raw.version === 'number' ? raw.version : 1,
    generated_at:
      typeof raw.generated_at === 'string' && raw.generated_at.trim()
        ? raw.generated_at.trim()
        : new Date().toISOString(),
    summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
    gdd_checked: Boolean(raw.gdd_checked),
    categories,
    suggestions,
  };
}

export function readDesignAudit(ctx: ResolvedStudioContext): {
  audit: DesignAuditReport | null;
  existsOnDisk: boolean;
} {
  const filePath = getAuditPath(ctx);
  if (!fs.existsSync(filePath)) {
    return { audit: null, existsOnDisk: false };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    return { audit: normalizeAuditReport(parsed), existsOnDisk: true };
  } catch {
    return { audit: null, existsOnDisk: true };
  }
}

function formatAcceptedSuggestionForLedger(sug: DesignAuditSuggestion): string {
  const changeText = (sug.edited_change?.trim() || sug.proposed_change || '').trim();
  const parts: string[] = [`${sug.title}: ${changeText}`];
  if (sug.target_feeling.trim()) {
    parts.push(`Target feeling: ${sug.target_feeling.trim()}`);
  }
  if (sug.affected_files.length > 0) {
    parts.push(`Files: ${sug.affected_files.join(', ')}`);
  }
  if (sug.gdd_update?.trim()) {
    parts.push(`GDD update: ${sug.gdd_update.trim()}`);
  }
  if (sug.developer_note?.trim()) {
    parts.push(`Developer note: ${sug.developer_note.trim()}`);
  }
  return parts.join(' | ');
}

export async function updateAuditSuggestion(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  payload: {
    id: string;
    decision?: DesignAuditDecision;
    edited_change?: string;
    developer_note?: string;
  }
): Promise<{
  audit: DesignAuditReport;
  ledger: ReviewLedger;
  gdd: DesignGddPayload;
  parkedToGdd: boolean;
}> {
  if (!payload.id) {
    throw Object.assign(new Error('Missing suggestion id'), { statusCode: 400 });
  }
  if (payload.decision && !VALID_DECISIONS.has(payload.decision)) {
    throw Object.assign(new Error(`Invalid decision: ${payload.decision}`), { statusCode: 400 });
  }

  const { audit } = readDesignAudit(ctx);
  if (!audit) {
    throw Object.assign(new Error('No docs/design_audit.json report found yet.'), { statusCode: 404 });
  }

  const idx = audit.suggestions.findIndex((s) => s.id === payload.id);
  if (idx < 0) {
    throw Object.assign(new Error(`Suggestion not found: ${payload.id}`), { statusCode: 404 });
  }

  const now = new Date().toISOString();
  const prev = audit.suggestions[idx];
  const nextSug: DesignAuditSuggestion = {
    ...prev,
    decision: payload.decision ?? prev.decision,
    edited_change: payload.edited_change !== undefined ? payload.edited_change : prev.edited_change,
    developer_note:
      payload.developer_note !== undefined ? payload.developer_note : prev.developer_note,
    updated_at: now,
  };
  audit.suggestions[idx] = nextSug;
  writeTextAtomic(getAuditPath(ctx), JSON.stringify(audit, null, 2) + '\n');

  let ledger: ReviewLedger;
  let parkedToGdd = false;

  if (nextSug.decision === 'accepted') {
    const tags = [nextSug.category_id, nextSug.priority].filter(Boolean);
    ledger = updateSectionVerdict(ctx, cache, 'design_reviews', {
      key: nextSug.id,
      status: 'edit',
      tags,
      note: formatAcceptedSuggestionForLedger(nextSug),
    });
  } else {
    ledger = deleteSectionVerdict(ctx, cache, 'design_reviews', nextSug.id);
    if (nextSug.decision === 'parked') {
      const detail = nextSug.edited_change?.trim() || nextSug.proposed_change;
      const appended = appendToGddParkingLot(ctx, {
        id: nextSug.id,
        title: nextSug.title,
        detail,
      });
      parkedToGdd = appended.updated;
    }
  }

  const gdd = await readGddPayload(ctx);
  return { audit, ledger, gdd, parkedToGdd };
}

export async function readDesignWorkspacePayload(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): Promise<DesignWorkspacePayload> {
  const gdd = await readGddPayload(ctx);
  const { rubric, existsOnDisk: rubricExistsOnDisk } = readDesignRubric(ctx);
  const { audit, existsOnDisk: auditExistsOnDisk } = readDesignAudit(ctx);
  const dataFileCount = listAllTuningFiles(ctx).length;
  const captureCount = listCaptures(ctx).length;
  const assetCount = cache.items.length;

  return {
    gdd,
    rubric,
    rubricExistsOnDisk,
    audit,
    auditExistsOnDisk,
    stats: {
      assetCount,
      captureCount,
      dataFileCount,
    },
  };
}

const WATCHED_DOCS = new Set(['GAME_DESIGN.md', 'design_rubric.json', 'design_audit.json']);

export class DesignDocsWatcher {
  private ctx: ResolvedStudioContext | null;
  private clients = new Set<http.ServerResponse>();
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(ctx: ResolvedStudioContext | null) {
    this.ctx = ctx;
    this.startWatching();
    this.heartbeatTimer = setInterval(() => {
      for (const res of this.clients) {
        try {
          res.write(': ping\n\n');
        } catch {
          this.clients.delete(res);
        }
      }
    }, 25000);
    this.heartbeatTimer.unref?.();
  }

  rebind(nextCtx: ResolvedStudioContext | null): void {
    this.ctx = nextCtx;
    this.stopWatching();
    if (nextCtx) {
      this.startWatching();
      this.broadcast({ type: 'rebound', ts: Date.now() });
    }
  }

  addClient(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);
    this.clients.add(res);
    req.on('close', () => {
      this.clients.delete(res);
    });
  }

  broadcast(payload: Record<string, unknown>): void {
    const line = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(line);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  private startWatching(): void {
    if (!this.ctx) return;
    const docsDir = getDocsDir(this.ctx);
    try {
      fs.mkdirSync(docsDir, { recursive: true });
      this.watcher = fs.watch(docsDir, (_eventType, filename) => {
        if (!filename) return;
        const name = String(filename);
        if (!WATCHED_DOCS.has(name)) return;
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.broadcast({ type: 'changed', file: name, ts: Date.now() });
        }, 180);
      });
      this.watcher.on('error', () => {
        // non-fatal on rapid dir changes
      });
    } catch {
      this.watcher = null;
    }
  }

  private stopWatching(): void {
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

  close(): void {
    this.stopWatching();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }
}
