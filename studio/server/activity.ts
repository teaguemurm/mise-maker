import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivityActorKind,
  ProjectActivityEvent,
  ProjectActivityKind,
  SuggestedLabHint,
} from '../src/shared/types.ts';
import { writeJsonAtomic } from './atomicFs.ts';
import { getAssetCacheRoot, type ResolvedStudioContext } from './config.ts';

const MAX_EVENTS_PER_PROJECT = 80;
const FILE_COALESCE_WINDOW_MS = 10_000;
const DUPLICATE_COALESCE_WINDOW_MS = 2_000;

interface PersistedActivityFile {
  version: 1;
  lastSeenAt: string | null;
  events: ProjectActivityEvent[];
}

function canonicalPathSafe(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function projectActivityFilePath(gameDir: string, cacheRoot?: string): string {
  const root = cacheRoot || getAssetCacheRoot();
  const hash = crypto.createHash('sha256').update(canonicalPathSafe(gameDir)).digest('hex').slice(0, 16);
  return path.join(root, 'activity', `${hash}.json`);
}

function isNoisyLegacyFileEvent(ev: ProjectActivityEvent): boolean {
  if (ev.kind !== 'file_changed') return false;
  const target = `${ev.targetKey || ''} ${ev.title || ''}`.replace(/\\/g, '/').toLowerCase();
  return /\.meta(?:\s|$)/.test(target) || /(?:^|\/|\s)_meshes(?:\/|$)/.test(target);
}

function readPersistedFile(filePath: string): PersistedActivityFile {
  try {
    if (!fs.existsSync(filePath)) {
      return { version: 1, lastSeenAt: null, events: [] };
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<PersistedActivityFile>;
    const events = Array.isArray(raw.events)
      ? raw.events.filter((ev): ev is ProjectActivityEvent => Boolean(ev) && !isNoisyLegacyFileEvent(ev))
      : [];
    const lastSeenAt = typeof raw.lastSeenAt === 'string' && raw.lastSeenAt.trim() ? raw.lastSeenAt : null;
    return { version: 1, lastSeenAt, events };
  } catch (err) {
    console.warn(
      `[activity] failed to parse ${filePath}; preserving existing file on disk:`,
      err instanceof Error ? err.message : err
    );
    return { version: 1, lastSeenAt: null, events: [] };
  }
}

function writePersistedFileAtomic(filePath: string, data: PersistedActivityFile): void {
  try {
    writeJsonAtomic(filePath, data, { dirMode: 0o700 });
  } catch {
    // Non-fatal: never break studio APIs if cache dir is unwritable
  }
}

export interface RecordActivityInput {
  kind: ProjectActivityKind;
  actor: {
    kind: ActivityActorKind;
    name: string;
    transport?: 'http' | 'stdio';
  };
  title: string;
  detail?: string;
  tabId?: string;
  targetKey?: string;
  status?: 'ok' | 'warn' | 'error' | 're-review';
  meta?: Record<string, string>;
  at?: string;
}

interface SeedActivityEntry {
  id?: string;
  at?: string;
  relativeMinutesAgo?: number;
  kind: ProjectActivityKind;
  actor: {
    kind: ActivityActorKind;
    name: string;
    transport?: 'http' | 'stdio';
  };
  title: string;
  detail?: string;
  tabId?: string;
  targetKey?: string;
  status?: 'ok' | 'warn' | 'error' | 're-review';
  meta?: Record<string, string>;
}

function loadSeedActivityEvents(gameDir: string): ProjectActivityEvent[] {
  const seedPath = path.join(gameDir, '.mise-maker', 'seed-activity.json');
  try {
    if (!fs.existsSync(seedPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(seedPath, 'utf-8')) as
      | SeedActivityEntry[]
      | { events?: SeedActivityEntry[] };
    const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.events) ? parsed.events : [];
    const nowMs = Date.now();
    const events: ProjectActivityEvent[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i];
      if (!entry || typeof entry.title !== 'string' || !entry.kind || !entry.actor?.name) continue;
      const offsetMin =
        typeof entry.relativeMinutesAgo === 'number' && Number.isFinite(entry.relativeMinutesAgo)
          ? Math.max(0, entry.relativeMinutesAgo)
          : (i + 1) * 15;
      const at =
        typeof entry.at === 'string' && entry.at.trim()
          ? entry.at.trim()
          : new Date(nowMs - offsetMin * 60_000).toISOString();
      events.push({
        id:
          typeof entry.id === 'string' && entry.id.trim()
            ? entry.id.trim()
            : `act_seed_${i}_${crypto.createHash('sha1').update(`${entry.kind}:${entry.title}:${i}`).digest('hex').slice(0, 6)}`,
        at,
        kind: entry.kind,
        actor: {
          kind: entry.actor.kind === 'human' ? 'human' : 'agent',
          name: entry.actor.name,
          ...(entry.actor.transport ? { transport: entry.actor.transport } : {}),
        },
        title: entry.title,
        ...(entry.detail ? { detail: entry.detail } : {}),
        ...(entry.tabId ? { tabId: entry.tabId } : {}),
        ...(entry.targetKey ? { targetKey: entry.targetKey } : {}),
        ...(entry.status ? { status: entry.status } : {}),
        ...(entry.meta ? { meta: entry.meta } : {}),
      });
    }
    return events.slice(0, MAX_EVENTS_PER_PROJECT);
  } catch {
    return [];
  }
}

function readOrSeedState(filePath: string, gameDir: string): PersistedActivityFile {
  if (fs.existsSync(filePath)) {
    return readPersistedFile(filePath);
  }
  const seeded = loadSeedActivityEvents(gameDir);
  if (seeded.length === 0) {
    return { version: 1, lastSeenAt: null, events: [] };
  }
  const state: PersistedActivityFile = { version: 1, lastSeenAt: null, events: seeded };
  writePersistedFileAtomic(filePath, state);
  return state;
}

export class ProjectActivityStore {
  private readonly cacheRoot?: string;

  constructor(options?: { cacheRoot?: string }) {
    this.cacheRoot = options?.cacheRoot;
  }

  record(gameDir: string, input: RecordActivityInput): ProjectActivityEvent {
    const filePath = projectActivityFilePath(gameDir, this.cacheRoot);
    const state = readOrSeedState(filePath, gameDir);
    const nowIso = input.at || new Date().toISOString();
    const nowMs = Date.parse(nowIso) || Date.now();

    const event: ProjectActivityEvent = {
      id: `act_${nowMs.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      at: nowIso,
      kind: input.kind,
      actor: {
        kind: input.actor.kind,
        name: input.actor.name || (input.actor.kind === 'agent' ? 'Coding Agent' : 'Studio'),
        ...(input.actor.transport ? { transport: input.actor.transport } : {}),
      },
      title: input.title,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.tabId ? { tabId: input.tabId } : {}),
      ...(input.targetKey ? { targetKey: input.targetKey } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.meta ? { meta: input.meta } : {}),
    };

    const head = state.events[0];
    if (head) {
      const headMs = Date.parse(head.at) || 0;
      const delta = Math.abs(nowMs - headMs);
      // Coalesce bursty file-watcher events on the same file
      if (
        input.kind === 'file_changed' &&
        head.kind === 'file_changed' &&
        head.targetKey &&
        head.targetKey === event.targetKey &&
        delta <= FILE_COALESCE_WINDOW_MS
      ) {
        state.events[0] = { ...event, id: head.id };
        writePersistedFileAtomic(filePath, state);
        return state.events[0];
      }
      // Coalesce near-identical events (e.g. stdio HTTP proxy + activity ping)
      if (
        head.kind === event.kind &&
        head.title === event.title &&
        (head.targetKey || '') === (event.targetKey || '') &&
        delta <= DUPLICATE_COALESCE_WINDOW_MS
      ) {
        state.events[0] = { ...head, ...event, id: head.id };
        writePersistedFileAtomic(filePath, state);
        return state.events[0];
      }
    }

    state.events.unshift(event);
    if (state.events.length > MAX_EVENTS_PER_PROJECT) {
      state.events = state.events.slice(0, MAX_EVENTS_PER_PROJECT);
    }
    writePersistedFileAtomic(filePath, state);
    return event;
  }

  list(gameDir: string, limit = 40): ProjectActivityEvent[] {
    const filePath = projectActivityFilePath(gameDir, this.cacheRoot);
    const state = readOrSeedState(filePath, gameDir);
    return state.events.slice(0, Math.max(1, limit));
  }

  clear(gameDir: string): void {
    const filePath = projectActivityFilePath(gameDir, this.cacheRoot);
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // ignore cache cleanup error
    }
  }

  getLastSeenAt(gameDir: string): string | null {
    const filePath = projectActivityFilePath(gameDir, this.cacheRoot);
    return readPersistedFile(filePath).lastSeenAt;
  }

  markSeen(gameDir: string, at?: string): string {
    const filePath = projectActivityFilePath(gameDir, this.cacheRoot);
    const state = readOrSeedState(filePath, gameDir);
    const ts = at || new Date().toISOString();
    state.lastSeenAt = ts;
    writePersistedFileAtomic(filePath, state);
    return ts;
  }
}

export function sectionToTabId(section: string, customTabId?: string): string | undefined {
  switch (section) {
    case 'assets':
      return 'assets';
    case 'data_reviews':
      return 'tuning';
    case 'level_pins':
    case 'level_entity_reviews':
    case 'level_general_feedback':
      return 'levels';
    case 'capture_reviews':
    case 'capture_annotation':
      return 'captures';
    case 'animation_reviews':
      return 'sprites';
    case 'combat_reviews':
      return 'combat';
    case 'design_reviews':
      return 'design';
    case 'simulation_reviews':
      return 'simulations';
    case 'narrative_reviews':
      return 'narrative';
    case 'perf_reviews':
      return 'performance';
    case 'general_notes':
    case 'general':
    case 'general_feedback':
      return 'review';
    case 'custom_reviews':
      return customTabId || undefined;
    default:
      return undefined;
  }
}

function truncateText(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

export function summarizeMcpToolArgs(toolName: string, args: Record<string, unknown>): string | undefined {
  if (toolName === 'asset_propose_options') {
    const targetRel = typeof args.targetRel === 'string' ? args.targetRel : '';
    return targetRel ? truncateText(targetRel) : undefined;
  }
  if (toolName === 'review_mark_addressed') {
    if (Array.isArray(args.items) && args.items.length > 0) {
      const labels = (args.items as Array<Record<string, unknown>>)
        .slice(0, 4)
        .map((it) => {
          const k = typeof it?.key === 'string' ? it.key.trim() : '';
          const n = typeof it?.note === 'string' ? it.note.trim() : '';
          const s = typeof it?.summary === 'string' ? it.summary.trim() : '';
          return n || k || s || String(it?.section || 'item');
        })
        .filter(Boolean);
      const extra = args.items.length > 4 ? ` +${args.items.length - 4} more` : '';
      return truncateText(`${args.items.length} items: ${labels.join(', ')}${extra}`);
    }
    const key = typeof args.key === 'string' ? args.key : '';
    const note = typeof args.note === 'string' ? args.note : '';
    const summary = typeof args.summary === 'string' ? args.summary : '';
    if (key && summary) return truncateText(`${key} — ${summary}`);
    return truncateText(note || summary || key) || undefined;
  }
  if (toolName === 'run_studio_action') {
    return typeof args.action === 'string' ? args.action : undefined;
  }
  if (toolName === 'game_control') {
    return typeof args.action === 'string' ? args.action : undefined;
  }
  if (toolName === 'game_data') {
    const action = typeof args.operation === 'string' ? args.operation : typeof args.action === 'string' ? args.action : '';
    const rel = typeof args.path === 'string' ? args.path : typeof args.rel === 'string' ? args.rel : '';
    return [action, rel].filter(Boolean).join(' ') || undefined;
  }
  if (toolName === 'review_inspect_capture') {
    return typeof args.rel === 'string' ? args.rel : undefined;
  }
  if (toolName === 'capture_snap') {
    return typeof args.namePrefix === 'string' ? args.namePrefix : undefined;
  }
  if (toolName === 'game_live_rpc') {
    return typeof args.method === 'string' ? args.method : undefined;
  }
  return undefined;
}

const SKIPPED_NOISY_MCP_TOOLS = new Set([
  'mise_status',
  'pipeline_get_rules',
  'custom_tabs_inspect',
]);

export function buildMcpToolActivityInput(params: {
  toolName: string;
  args?: Record<string, unknown>;
  toolArgsSummary?: string;
  actorName: string;
  transport?: 'http' | 'stdio';
  isError?: boolean;
}): RecordActivityInput | null {
  const { toolName, args = {}, toolArgsSummary, actorName, transport, isError } = params;
  if (SKIPPED_NOISY_MCP_TOOLS.has(toolName)) return null;

  const actor = {
    kind: 'agent' as const,
    name: actorName || 'MCP Agent',
    ...(transport ? { transport } : {}),
  };

  if (toolName === 'asset_propose_options') {
    const targetRel = typeof args.targetRel === 'string' ? args.targetRel : toolArgsSummary;
    const summary = typeof args.summary === 'string' ? args.summary : '';
    return {
      kind: 'agent_fix',
      actor,
      title: targetRel ? `Proposed options for ${targetRel}` : 'Proposed staged asset options',
      detail: truncateText(summary || 'Ready for human comparison in Assets'),
      tabId: 'assets',
      targetKey: targetRel || undefined,
      status: isError ? 'error' : 're-review',
      meta: { toolName },
    };
  }

  if (toolName === 'review_mark_addressed') {
    if (Array.isArray(args.items) && args.items.length > 0) {
      const batch = args.items as Array<Record<string, unknown>>;
      const labels = batch
        .slice(0, 4)
        .map((it) => {
          const k = typeof it?.key === 'string' ? it.key.trim() : '';
          const n = typeof it?.note === 'string' ? it.note.trim() : '';
          const s = typeof it?.summary === 'string' ? it.summary.trim() : '';
          return n || k || s || String(it?.section || 'item');
        })
        .filter(Boolean);
      const extra = batch.length > 4 ? ` (+${batch.length - 4} more)` : '';
      return {
        kind: 'agent_fix',
        actor,
        title: `Logged ${batch.length} ${batch.length === 1 ? 'item' : 'items'} for verification`,
        detail: truncateText(
          labels.length > 0 ? `${labels.join(' · ')}${extra}` : toolArgsSummary || 'Ready for human verification'
        ),
        tabId: 'review',
        status: isError ? 'error' : 're-review',
        meta: { toolName },
      };
    }
    const section = typeof args.section === 'string' ? args.section : '';
    const key = typeof args.key === 'string' ? args.key : '';
    const note = typeof args.note === 'string' ? args.note : '';
    const summary = typeof args.summary === 'string' ? args.summary : '';
    const customTab =
      typeof args.tabId === 'string'
        ? args.tabId
        : typeof args.customTabId === 'string'
          ? args.customTabId
          : undefined;
    const isLevelGeneral =
      args.scope === 'level' &&
      (section === 'general_notes' || section === 'general' || section === 'general_feedback');
    const tabId = isLevelGeneral ? 'levels' : sectionToTabId(section, customTab);
    const isNewDelivery =
      !key && (section === 'general_notes' || section === 'general' || section === 'general_feedback');
    return {
      kind: 'agent_fix',
      actor,
      title: isNewDelivery
        ? `Logged delivery: ${truncateText(note || summary || 'General update', 72)}`
        : key
          ? `Marked ${key} addressed`
          : 'Marked review item addressed',
      detail: truncateText(summary || toolArgsSummary || 'Ready for human verification'),
      tabId,
      targetKey: key || (isLevelGeneral && typeof args.levelId === 'string' ? args.levelId : undefined),
      status: isError ? 'error' : 're-review',
      meta: { toolName },
    };
  }

  if (toolName === 'run_studio_action') {
    const action = typeof args.action === 'string' ? args.action : toolArgsSummary || 'action';
    const isCheck = action === 'verify' || action === 'parity-audit' || action === 'linter';
    const actionTitles: Record<string, string> = {
      verify: 'Ran smoke check and parity audit',
      'parity-audit': 'Ran world and asset parity audit',
      linter: 'Ran project linter and tests',
      simulate: 'Ran simulation suite',
      benchmark: 'Ran performance benchmark',
      rescan: 'Rescanned project assets',
      'capture-views': 'Captured batch screenshots',
      'rebuild-credits': 'Rebuilt assets/CREDITS.md',
      'promote-seed': 'Promoted staging asset',
    };
    const actionTabs: Record<string, string> = {
      verify: 'levels',
      'parity-audit': 'levels',
      simulate: 'simulations',
      benchmark: 'performance',
      rescan: 'assets',
      'capture-views': 'captures',
      'rebuild-credits': 'assets',
      'promote-seed': 'assets',
    };
    return {
      kind: isCheck ? 'verify_run' : 'mcp_tool',
      actor,
      title: actionTitles[action] || `Ran studio action (${action})`,
      detail: isError ? 'Action reported an error' : `Executed ${action} via MCP`,
      tabId: actionTabs[action],
      status: isError ? 'error' : 'ok',
      meta: { toolName, action },
    };
  }

  if (toolName === 'capture_snap') {
    return {
      kind: 'capture_added',
      actor,
      title: 'Captured live game screenshot',
      detail: toolArgsSummary ? `Prefix: ${toolArgsSummary}` : 'Saved to Captures inbox',
      tabId: 'captures',
      status: isError ? 'error' : 'ok',
      meta: { toolName },
    };
  }

  if (toolName === 'game_data') {
    const action = typeof args.operation === 'string' ? args.operation : typeof args.action === 'string' ? args.action : '';
    const rel = typeof args.path === 'string' ? args.path : typeof args.rel === 'string' ? args.rel : '';
    if (action === 'list' || action === 'read') return null;
    return {
      kind: 'file_changed',
      actor,
      title: rel ? `Updated data/${rel}` : 'Updated game data file',
      detail: toolArgsSummary || 'Saved via MCP game_data',
      tabId: 'tuning',
      targetKey: rel || undefined,
      status: isError ? 'error' : 'ok',
      meta: { toolName },
    };
  }

  if (toolName === 'game_control') {
    const action = typeof args.action === 'string' ? args.action : toolArgsSummary || '';
    if (action === 'status' || action === 'logs') return null;
    return {
      kind: 'mcp_tool',
      actor,
      title: action ? `Game process: ${action}` : 'Controlled game process',
      detail: 'Triggered via MCP game_control',
      status: isError ? 'error' : 'ok',
      meta: { toolName },
    };
  }

  if (toolName === 'review_get_queue') {
    return {
      kind: 'mcp_tool',
      actor,
      title: 'Read open review queue',
      detail: 'Checked pending human feedback',
      meta: { toolName },
    };
  }

  if (toolName === 'review_inspect_capture') {
    const rel = typeof args.rel === 'string' ? args.rel : toolArgsSummary;
    return {
      kind: 'mcp_tool',
      actor,
      title: rel ? `Inspected capture ${rel}` : 'Inspected playtest capture',
      detail: 'Reviewed screenshot crop and metadata',
      tabId: 'captures',
      targetKey: rel || undefined,
      meta: { toolName },
    };
  }

  if (toolName === 'game_live_rpc') {
    const rpcMethod = typeof args.method === 'string' ? args.method : toolArgsSummary;
    return {
      kind: 'mcp_tool',
      actor,
      title: rpcMethod ? `Sent live RPC ${rpcMethod}` : 'Sent live game command',
      detail: 'Live engine bridge',
      tabId: 'levels',
      meta: { toolName },
    };
  }

  if (toolName === 'simulations_inspect' || toolName === 'performance_inspect') {
    return {
      kind: 'mcp_tool',
      actor,
      title: toolName === 'simulations_inspect' ? 'Inspected simulation runs' : 'Inspected performance telemetry',
      tabId: toolName === 'simulations_inspect' ? 'simulations' : 'performance',
      meta: { toolName },
    };
  }

  return null;
}

function hasAnyMatchingFile(dirPath: string, exts: string[]): string | null {
  try {
    if (!fs.existsSync(dirPath)) return null;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isFile() && exts.some((ext) => ent.name.toLowerCase().endsWith(ext))) {
        return ent.name;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function detectSuggestedLabs(ctx: ResolvedStudioContext): SuggestedLabHint[] {
  const enabled = new Set(ctx.config.tabs || []);
  const hints: SuggestedLabHint[] = [];
  const dataExts = ['.json', '.ron', '.toml', '.yaml', '.yml'];

  if (!enabled.has('narrative')) {
    for (const sub of ['dialogue', 'narrative', 'quests']) {
      const found = hasAnyMatchingFile(path.join(ctx.dataDir, sub), ['.json']);
      if (found) {
        hints.push({
          tabId: 'narrative',
          label: 'Narrative Graph',
          reason: `Found data/${sub}/${found}`,
        });
        break;
      }
    }
  }

  if (!enabled.has('sprites')) {
    const found = hasAnyMatchingFile(path.join(ctx.dataDir, 'sprites'), dataExts);
    if (found) {
      hints.push({
        tabId: 'sprites',
        label: '2D Sprite Lab',
        reason: `Found data/sprites/${found}`,
      });
    }
  }

  if (!enabled.has('combat')) {
    const combatFound = hasAnyMatchingFile(path.join(ctx.dataDir, 'combat'), dataExts);
    const movementFound = dataExts
      .map((ext) => `movement${ext}`)
      .find((name) => fs.existsSync(path.join(ctx.dataDir, name)));
    if (combatFound || movementFound) {
      hints.push({
        tabId: 'combat',
        label: 'Action & Feel Lab',
        reason: combatFound ? `Found data/combat/${combatFound}` : `Found data/${movementFound}`,
      });
    }
  }

  if (!enabled.has('simulations')) {
    const found = hasAnyMatchingFile(path.join(ctx.gameDir, 'docs', 'simulations'), ['.json']);
    const hasSimulateCmd =
      Array.isArray(ctx.config.commands?.simulate) && ctx.config.commands.simulate.length > 0;
    if (found || hasSimulateCmd) {
      hints.push({
        tabId: 'simulations',
        label: 'Simulations',
        reason: found ? `Found docs/simulations/${found}` : 'Found commands.simulate in studio.config.json',
      });
    }
  }

  if (!enabled.has('design')) {
    const gddPath = path.join(ctx.gameDir, 'docs', 'GAME_DESIGN.md');
    const auditPath = path.join(ctx.gameDir, 'docs', 'design_audit.json');
    if (fs.existsSync(gddPath) || fs.existsSync(auditPath)) {
      hints.push({
        tabId: 'design',
        label: 'Design Audit',
        reason: fs.existsSync(gddPath) ? 'Found docs/GAME_DESIGN.md' : 'Found docs/design_audit.json',
      });
    }
  }

  return hints;
}
