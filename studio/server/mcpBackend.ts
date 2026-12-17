import fs from 'node:fs';
import path from 'node:path';
import {
  ALLOWLISTED_STUDIO_ACTIONS,
  BUILTIN_TABS_META,
  MISE_MAKER_VERSION,
  MISE_MAKER_SDK_EXPORTS,
  LEDGER_ALL_SECTIONS,
} from '../src/shared/capabilities.ts';
import type {
  AssetBudgetReport,
  AssetItem,
  AssetModality,
  CaptureGalleryItem,
  CaptureMeta,
  ChangesSummary,
  CommandResult,
  CustomTabManifest,
  DesignWorkspacePayload,
  GameLogLine,
  GameProcessStatus,
  LivePerfBrief,
  LivePerfStatus,
  LocalLibraryInventory,
  PerfRunSnapshot,
  PerfRunSummary,
  PipelineApiPayload,
  ProcessPerfSample,
  ProjectsListPayload,
  ProvenancePayload,
  ReviewLedger,
  SimRunSnapshot,
  SimRunSummary,
  StudioConfig,
  TuningFileDocument,
  TuningFileSummary,
} from '../src/shared/types.ts';
import { type BrpProxyResponse, callBevyRemote } from './bevyProxy.ts';
import { listRichCaptures, snapLiveCapture } from './captures.ts';
import { getChangesSummary, resolveAddressedCommit } from './changes.ts';
import { runAllowlistedCommand } from './commands.ts';
import {
  loadStudioContextForDir,
  type ResolvedStudioContext,
  TOOL_ROOT,
} from './config.ts';
import { listCustomTabs, runCustomTabMcpSummary } from './customTabs.ts';
import { readDesignWorkspacePayload } from './designAudit.ts';
import { resolveSafeFile } from './files.ts';
import { listAllTuningFiles, readTuningFile, writeTuningFile } from './gameData.ts';
import type { GameProcessManager } from './gameProcess.ts';
import {
  type AssetGroupSummaryItem,
  buildOpenReviewQueue,
  ensureFreshAssetsCache,
  listAssetGroups,
  type LedgerStateCache,
  type ManageAssetGroupsPayload,
  manageAssetGroups,
  type MarkAddressedPayload,
  markLedgerItemAddressed,
  type OpenReviewQueueResult,
  type ProposeAssetOptionsPayload,
  proposeAssetOptions,
  readLedgerSync,
} from './ledger.ts';
import { scanAssetsNode } from './nodeAssetScanner.ts';
import {
  auditAssetBudgets,
  listPerfRuns,
  type LivePerfBuffer,
  readPerfRun,
  sampleProcessPerf,
} from './perf.ts';
import { readPipelinePayload, readProvenancePayload } from './pipeline.ts';
import { discoverProjects } from './projects.ts';
import { listSimulationRuns, readSimulationRun } from './simulations.ts';

export interface ListAssetsFilters {
  group?: string;
  ungroupedOnly?: boolean;
  modality?: AssetModality;
  status?: string;
  gitChangedOnly?: boolean;
  sort?: 'date_desc' | 'date_asc' | 'name_asc' | 'name_desc' | 'type' | 'size_desc';
}

export interface ListAssetsAndGroupsResult {
  totalCount: number;
  matchedCount: number;
  ungroupedCount: number;
  groups: AssetGroupSummaryItem[];
  assets: Array<{
    key: string;
    rel: string;
    modality: AssetModality;
    status: string;
    group: string | null;
    mtimeMs: number;
    updated_at: string;
    size_bytes: number;
    git_changed: boolean;
    git_status: string | null;
    tags: string[];
    note: string;
  }>;
}

function filterAndSortAssetItems(items: AssetItem[], filters: ListAssetsFilters = {}): ListAssetsAndGroupsResult {
  const { groups, ungroupedCount } = listAssetGroups(items);
  const groupFilter = filters.group?.trim().toLowerCase();
  const filtered = items.filter((it) => {
    if (filters.ungroupedOnly && it.group) return false;
    if (groupFilter && (it.group || '').toLowerCase() !== groupFilter) return false;
    if (filters.modality && it.modality !== filters.modality) return false;
    if (filters.status && it.status !== filters.status) return false;
    if (filters.gitChangedOnly && !it.git_changed) return false;
    return true;
  });

  const sort = filters.sort || 'name_asc';
  filtered.sort((a, b) => {
    let cmp = 0;
    if (sort === 'date_desc') cmp = b.mtimeMs - a.mtimeMs;
    else if (sort === 'date_asc') cmp = a.mtimeMs - b.mtimeMs;
    else if (sort === 'name_desc') cmp = b.key.localeCompare(a.key);
    else if (sort === 'type') cmp = a.modality.localeCompare(b.modality) || a.key.localeCompare(b.key);
    else if (sort === 'size_desc') cmp = Number(b.meta?.size_bytes || 0) - Number(a.meta?.size_bytes || 0);
    else cmp = a.key.localeCompare(b.key);
    return cmp !== 0 ? cmp : a.key.localeCompare(b.key);
  });

  return {
    totalCount: items.length,
    matchedCount: filtered.length,
    ungroupedCount,
    groups,
    assets: filtered.map((it) => ({
      key: it.key,
      rel: it.rel,
      modality: it.modality,
      status: it.status,
      group: it.group ?? null,
      mtimeMs: it.mtimeMs,
      updated_at: it.updated_at,
      size_bytes: Number(it.meta?.size_bytes || 0),
      git_changed: it.git_changed,
      git_status: it.git_status ?? null,
      tags: it.tags,
      note: it.note,
    })),
  };
}

export interface CapabilitiesPayload {
  version: string;
  toolRoot: string;
  active: boolean;
  project: {
    project: string;
    title: string;
    genre: string;
    gameDir: string;
    dataFormat: 'ron' | 'json';
    tabs: string[];
  } | null;
  builtinTabs: typeof BUILTIN_TABS_META;
  allowlistedActions: typeof ALLOWLISTED_STUDIO_ACTIONS;
  ledgerSections: typeof LEDGER_ALL_SECTIONS;
  sdkExports: typeof MISE_MAKER_SDK_EXPORTS;
  agentDocs: string[];
  customTabs: CustomTabManifest[];
}

export interface MiseStatusPayload {
  mode: 'in-process' | 'sidecar-proxy' | 'offline-disk';
  sidecarUrl?: string;
  active: boolean;
  config: StudioConfig | null;
  changes: ChangesSummary | null;
  gameProcess: Omit<GameProcessStatus, 'logs'> & { recentLogCount: number } | null;
  bevyOnline: boolean;
  livePerf: LivePerfBrief | null;
  playtestAfterFixes?: boolean;
  customTabs: Array<{
    id: string;
    label: string;
    description: string;
    file: string;
    whenToUse?: string;
    dataFiles: string[];
    openReviewCount: number;
    hasMcpCompanion: boolean;
    hasError: boolean;
    mcpReady: boolean;
  }>;
  hint?: string;
}

export interface McpBackend {
  getToolRoot(): string;
  getStatus(): Promise<MiseStatusPayload>;
  getCapabilities(): Promise<CapabilitiesPayload>;
  listProjects(): Promise<ProjectsListPayload>;
  switchProject(gameDir: string): Promise<{ config: StudioConfig; projects: ProjectsListPayload }>;
  getOpenReviewQueue(section?: string, opts?: { includeReReview?: boolean }): Promise<OpenReviewQueueResult>;
  listCaptures(): Promise<CaptureGalleryItem[]>;
  readCapturePngBase64(kind: 'full' | 'crop', rel: string): Promise<{ base64: string; absPath: string } | null>;
  markAddressed(payload: MarkAddressedPayload): Promise<{ updated: Record<string, unknown> }>;
  proposeAssetOptions(payload: ProposeAssetOptionsPayload): Promise<{
    key: string;
    targetRel: string;
    isNewAsset: boolean;
    optionCount: number;
    proposal: unknown;
  }>;
  listAssetsAndGroups(filters?: ListAssetsFilters): Promise<ListAssetsAndGroupsResult>;
  manageAssetGroups(payload: ManageAssetGroupsPayload): Promise<{
    groups: AssetGroupSummaryItem[];
    ungroupedCount: number;
    updatedKeys: string[];
  }>;
  gameControl(
    action: 'start' | 'stop' | 'restart' | 'status' | 'logs',
    since?: number,
    filters?: { level?: GameLogLine['level']; stream?: GameLogLine['stream'] }
  ): Promise<GameProcessStatus>;
  snapCapture(opts: {
    pause?: boolean;
    namePrefix?: string;
    includeUi?: boolean;
    camera?: { x: number; y: number; zoom?: number; follow_player?: boolean };
  }): Promise<{ ok: boolean; rel?: string; error?: string; meta?: unknown }>;
  liveRpc(method: string, params?: unknown): Promise<BrpProxyResponse>;
  runAction(action: string, params?: Record<string, unknown>): Promise<CommandResult>;
  listGameData(): Promise<{ dataDir: string; files: TuningFileSummary[] }>;
  readGameData(rel: string): Promise<TuningFileDocument>;
  writeGameData(payload: {
    path: string;
    mode: 'structured' | 'raw';
    data?: unknown;
    rawText?: string;
    codecKind?: string;
  }): Promise<TuningFileDocument>;
  listSimulations(): Promise<{ runs: SimRunSummary[]; hasRunner: boolean }>;
  readSimulation(file: string): Promise<{ file: string; snapshot: SimRunSnapshot }>;
  getPerfOverview(): Promise<{ runs: PerfRunSummary[]; hasRunner: boolean; live: LivePerfBrief | null }>;
  getPerfLive(): Promise<LivePerfStatus | null>;
  getPerfBudgets(): Promise<AssetBudgetReport>;
  getPerfProcess(): Promise<ProcessPerfSample | null>;
  readPerfRun(file: string): Promise<{ file: string; snapshot: PerfRunSnapshot }>;
  listCustomTabs(): Promise<{ tabsDir: string; tabs: CustomTabManifest[]; ledger: ReviewLedger }>;
  runCustomTabSummary(tabId: string): Promise<{
    available: boolean;
    companionFile?: string;
    summary?: unknown;
    error?: string;
  }>;
  getPipelineRules(): Promise<{
    pipeline: PipelineApiPayload;
    provenance: ProvenancePayload;
    localInventorySummary: {
      exists: boolean;
      path: string;
      totalFiles?: number;
      counts?: LocalLibraryInventory['counts'];
      sampleItems?: LocalLibraryInventory['items'];
    };
  }>;
  getDesignWorkspace(): Promise<DesignWorkspacePayload>;
  listAgentDocs(): string[];
  readAgentDoc(filename: string): string;
}

export function listAgentDocsOnDisk(toolRoot: string = TOOL_ROOT): string[] {
  const dir = path.join(toolRoot, 'docs', 'agent');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort((a, b) => a.localeCompare(b));
}

export function readAgentDocOnDisk(filename: string, toolRoot: string = TOOL_ROOT): string {
  const clean = path.basename(filename);
  if (!clean.endsWith('.md') || clean !== filename) {
    throw new Error(`Invalid agent doc filename: ${filename}`);
  }
  const full = path.join(toolRoot, 'docs', 'agent', clean);
  if (!fs.existsSync(full)) {
    throw new Error(`Agent doc not found: ${clean}`);
  }
  return fs.readFileSync(full, 'utf-8');
}

function readLocalInventorySummary(gameDir: string) {
  const invPath = path.join(gameDir, 'docs', 'local_asset_inventory.json');
  if (!fs.existsSync(invPath)) {
    return { exists: false, path: 'docs/local_asset_inventory.json' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(invPath, 'utf-8')) as LocalLibraryInventory;
    return {
      exists: true,
      path: 'docs/local_asset_inventory.json',
      totalFiles: parsed.totalFiles,
      counts: parsed.counts,
      sampleItems: (parsed.items || []).slice(0, 40),
    };
  } catch {
    return { exists: true, path: 'docs/local_asset_inventory.json' };
  }
}

function summarizeCustomTabsForStatus(
  tabs: CustomTabManifest[],
  ledger: ReviewLedger
): MiseStatusPayload['customTabs'] {
  return tabs.map((t) => {
    const reviews = ledger.custom_reviews?.[t.id] || {};
    let openReviewCount = 0;
    for (const entry of Object.values(reviews)) {
      if (
        entry.status === 'edit' ||
        entry.status === 'redo' ||
        entry.status === 're-review' ||
        (entry.note?.trim() && entry.status !== 'approved' && entry.status !== 'deferred')
      ) {
        openReviewCount++;
      }
    }
    const dataFiles = Array.from(
      new Set([...(t.mcp?.dataFiles || []), ...(t.inferredDataFiles || [])])
    );
    return {
      id: t.id,
      label: t.label,
      description: t.description,
      file: t.file,
      ...(t.mcp?.whenToUse ? { whenToUse: t.mcp.whenToUse } : {}),
      dataFiles,
      openReviewCount,
      hasMcpCompanion: Boolean(t.hasMcpCompanion),
      hasError: Boolean(t.compileError || t.runtimeError),
      mcpReady: Boolean(t.mcpReadiness?.ready),
    };
  });
}

export interface InProcessSidecarHandles {
  getCtx: () => ResolvedStudioContext | null;
  getGameProc: () => GameProcessManager | null;
  getCache: () => LedgerStateCache;
  getLivePerfBuffer: () => LivePerfBuffer;
  switchProject: (gameDir: string) => Promise<{ config: StudioConfig; projects: ProjectsListPayload }>;
  broadcastCaptureUpdate: (rel: string) => void;
  broadcastLedgerUpdate?: () => void;
  dispatchLiveRpc?: (method: string, params?: unknown) => Promise<BrpProxyResponse>;
  requestWebCapture?: (params: {
    pause: boolean;
    namePrefix: string;
    includeUi?: boolean;
  }) => Promise<{ ok: boolean; rel?: string; meta?: CaptureMeta | null; error?: string } | null>;
  apiPort: number;
}

export class InProcessSidecarBackend implements McpBackend {
  private readonly h: InProcessSidecarHandles;

  constructor(handles: InProcessSidecarHandles) {
    this.h = handles;
  }

  getToolRoot(): string {
    return this.h.getCtx()?.toolRoot || TOOL_ROOT;
  }

  private requireCtx(): ResolvedStudioContext {
    const ctx = this.h.getCtx();
    if (!ctx) {
      throw new Error(
        'No active game project selected in Mise Maker. Call `mise_switch_project` with a gameDir or select a project in the Studio UI.'
      );
    }
    return ctx;
  }

  async getCapabilities(): Promise<CapabilitiesPayload> {
    const ctx = this.h.getCtx();
    const customTabs = ctx ? (await listCustomTabs(ctx)).tabs : [];
    return {
      version: MISE_MAKER_VERSION,
      toolRoot: this.getToolRoot(),
      active: Boolean(ctx),
      project: ctx
        ? {
            project: ctx.config.project,
            title: ctx.config.title,
            genre: ctx.config.genre,
            gameDir: ctx.gameDir,
            dataFormat: ctx.config.dataFormat,
            tabs: ctx.config.tabs,
          }
        : null,
      builtinTabs: BUILTIN_TABS_META,
      allowlistedActions: ALLOWLISTED_STUDIO_ACTIONS,
      ledgerSections: LEDGER_ALL_SECTIONS,
      sdkExports: MISE_MAKER_SDK_EXPORTS,
      agentDocs: listAgentDocsOnDisk(this.getToolRoot()),
      customTabs,
    };
  }

  async getStatus(): Promise<MiseStatusPayload> {
    const ctx = this.h.getCtx();
    if (!ctx) {
      return {
        mode: 'in-process',
        sidecarUrl: `http://127.0.0.1:${this.h.apiPort}`,
        active: false,
        config: null,
        changes: null,
        gameProcess: null,
        bevyOnline: false,
        livePerf: null,
        customTabs: [],
        hint: 'Mise Maker is in launcher mode. Call `mise_switch_project` to activate a project.',
      };
    }

    const cache = this.h.getCache();
    await ensureFreshAssetsCache(ctx, cache);
    const shouldProbeBevy = ctx.config.engine === 'bevy' || Boolean(ctx.config.bevyRemoteUrl);
    const [changes, customRes, bevyResp] = await Promise.all([
      getChangesSummary(ctx, cache),
      listCustomTabs(ctx),
      shouldProbeBevy
        ? callBevyRemote(ctx, 'mise/get_snapshot').catch(
            (): BrpProxyResponse => ({ connected: false, url: ctx.config.bevyRemoteUrl })
          )
        : Promise.resolve<BrpProxyResponse>({ connected: false, url: '' }),
    ]);

    const proc = this.h.getGameProc()?.getStatus() || null;
    const gameProcess = proc
      ? {
          state: proc.state,
          pid: proc.pid,
          command: proc.command,
          url: proc.url,
          startedAt: proc.startedAt,
          exitCode: proc.exitCode,
          errorCount: proc.errorCount,
          recentLogCount: proc.logs.length,
        }
      : null;

    return {
      mode: 'in-process',
      sidecarUrl: `http://127.0.0.1:${this.h.apiPort}`,
      active: true,
      config: ctx.config,
      changes,
      gameProcess,
      bevyOnline: Boolean(bevyResp.connected && !bevyResp.error),
      livePerf: this.h.getLivePerfBuffer().getSummaryBrief(),
      ...(cache.ledger.queue_preferences?.playtest_after_fixes === true ? { playtestAfterFixes: true } : {}),
      customTabs: summarizeCustomTabsForStatus(customRes.tabs, cache.ledger),
    };
  }

  async listProjects(): Promise<ProjectsListPayload> {
    return discoverProjects(this.h.getCtx()?.gameDir ?? null);
  }

  async switchProject(gameDir: string) {
    return this.h.switchProject(gameDir);
  }

  async getOpenReviewQueue(section = 'all', opts: { includeReReview?: boolean } = {}): Promise<OpenReviewQueueResult> {
    const ctx = this.requireCtx();
    const cache = this.h.getCache();
    await ensureFreshAssetsCache(ctx, cache);
    return buildOpenReviewQueue(cache.ledger, section, opts);
  }

  async listCaptures(): Promise<CaptureGalleryItem[]> {
    const ctx = this.requireCtx();
    const ledger = readLedgerSync(ctx.ledgerPath);
    this.h.getCache().ledger = ledger;
    return listRichCaptures(ctx, ledger);
  }

  async readCapturePngBase64(
    kind: 'full' | 'crop',
    rel: string
  ): Promise<{ base64: string; absPath: string } | null> {
    const ctx = this.requireCtx();
    const cleanRel =
      kind === 'crop' && !rel.startsWith('_crops/') && !rel.includes('/')
        ? `_crops/${rel}`
        : rel;
    try {
      const full = resolveSafeFile(ctx, 'capture', cleanRel);
      if (!fs.existsSync(full)) return null;
      const buf = fs.readFileSync(full);
      return { base64: buf.toString('base64'), absPath: full };
    } catch {
      return null;
    }
  }

  async markAddressed(payload: MarkAddressedPayload) {
    const ctx = this.requireCtx();
    const resolvedCommit =
      payload.resolvedCommit || (await resolveAddressedCommit(ctx.gameDir, payload.commit));
    const { updated } = markLedgerItemAddressed(ctx, this.h.getCache(), {
      ...payload,
      ...(resolvedCommit ? { resolvedCommit } : {}),
    });
    this.h.broadcastLedgerUpdate?.();
    return { updated };
  }

  async proposeAssetOptions(payload: ProposeAssetOptionsPayload) {
    const ctx = this.requireCtx();
    const out = await proposeAssetOptions(ctx, this.h.getCache(), payload);
    this.h.broadcastLedgerUpdate?.();
    return {
      key: out.key,
      targetRel: out.targetRel,
      isNewAsset: out.isNewAsset,
      optionCount: out.optionCount,
      proposal: out.proposal,
    };
  }

  async listAssetsAndGroups(filters?: ListAssetsFilters): Promise<ListAssetsAndGroupsResult> {
    const ctx = this.requireCtx();
    const cache = this.h.getCache();
    await ensureFreshAssetsCache(ctx, cache);
    return filterAndSortAssetItems(cache.items, filters);
  }

  async manageAssetGroups(payload: ManageAssetGroupsPayload) {
    const ctx = this.requireCtx();
    const out = manageAssetGroups(ctx, this.h.getCache(), payload);
    this.h.broadcastLedgerUpdate?.();
    return {
      groups: out.groups,
      ungroupedCount: out.ungroupedCount,
      updatedKeys: out.updatedKeys,
    };
  }

  async gameControl(
    action: 'start' | 'stop' | 'restart' | 'status' | 'logs',
    since = 0,
    filters?: { level?: GameLogLine['level']; stream?: GameLogLine['stream'] }
  ): Promise<GameProcessStatus> {
    this.requireCtx();
    const proc = this.h.getGameProc();
    if (!proc) throw new Error('Game process manager unavailable');
    if (action === 'start') return proc.startAndWait();
    if (action === 'stop') return proc.stop();
    if (action === 'restart') return proc.restart();
    return proc.getStatus(since, filters);
  }

  async snapCapture(opts: {
    pause?: boolean;
    namePrefix?: string;
    includeUi?: boolean;
    camera?: { x: number; y: number; zoom?: number; follow_player?: boolean };
  }) {
    const ctx = this.requireCtx();
    if (opts.camera) {
      const tele = await this.liveRpc('mise/teleport_camera', {
        x: opts.camera.x,
        y: opts.camera.y,
        ...(opts.camera.zoom !== undefined ? { zoom: opts.camera.zoom } : {}),
        follow_player: opts.camera.follow_player ?? false,
      });
      if (!tele.connected || tele.error) {
        return {
          ok: false,
          error: `Failed to position live camera before capture: ${tele.error || 'Live bridge offline'}`,
        };
      }
    }
    const result = await snapLiveCapture(ctx, {
      pause: Boolean(opts.pause),
      namePrefix: opts.namePrefix || 'verify',
      includeUi: typeof opts.includeUi === 'boolean' ? opts.includeUi : undefined,
      requestWebCapture: this.h.requestWebCapture,
    });
    if (result.ok && result.rel) {
      this.h.broadcastCaptureUpdate(result.rel);
    }
    return result;
  }

  async liveRpc(method: string, params?: unknown) {
    if (this.h.dispatchLiveRpc) {
      return this.h.dispatchLiveRpc(method, params);
    }
    const ctx = this.requireCtx();
    return callBevyRemote(ctx, method, params);
  }

  async runAction(action: string, params: Record<string, unknown> = {}): Promise<CommandResult> {
    const ctx = this.requireCtx();
    const res = await runAllowlistedCommand(ctx, this.h.getCache(), action, params);
    if (action === 'verify' || action === 'linter' || action === 'rescan' || action === 'promote-seed') {
      this.h.broadcastLedgerUpdate?.();
    }
    return res;
  }

  async listGameData() {
    const ctx = this.requireCtx();
    return { dataDir: ctx.config.dataDir, files: listAllTuningFiles(ctx) };
  }

  async readGameData(rel: string) {
    const ctx = this.requireCtx();
    return readTuningFile(ctx, rel);
  }

  async writeGameData(payload: {
    path: string;
    mode: 'structured' | 'raw';
    data?: unknown;
    rawText?: string;
    codecKind?: string;
  }) {
    const ctx = this.requireCtx();
    return writeTuningFile(ctx, payload);
  }

  async listSimulations() {
    const ctx = this.requireCtx();
    return {
      runs: listSimulationRuns(ctx),
      hasRunner: Boolean(ctx.config.commands?.simulate?.length),
    };
  }

  async readSimulation(file: string) {
    const ctx = this.requireCtx();
    return { file, snapshot: readSimulationRun(ctx, file) };
  }

  async getPerfOverview() {
    const ctx = this.requireCtx();
    return {
      runs: listPerfRuns(ctx),
      hasRunner: Boolean(ctx.config.commands?.benchmark?.length),
      live: this.h.getLivePerfBuffer().getSummaryBrief(),
    };
  }

  async getPerfLive() {
    this.requireCtx();
    return this.h.getLivePerfBuffer().getLiveStatus();
  }

  async getPerfBudgets() {
    const ctx = this.requireCtx();
    return auditAssetBudgets(ctx);
  }

  async getPerfProcess() {
    this.requireCtx();
    return sampleProcessPerf(this.h.getGameProc()?.getStatus() || null);
  }

  async readPerfRun(file: string) {
    const ctx = this.requireCtx();
    return { file, snapshot: readPerfRun(ctx, file) };
  }

  async listCustomTabs() {
    const ctx = this.requireCtx();
    const res = await listCustomTabs(ctx);
    const ledger = readLedgerSync(ctx.ledgerPath);
    return { ...res, ledger };
  }

  async runCustomTabSummary(tabId: string) {
    const ctx = this.requireCtx();
    const ledger = readLedgerSync(ctx.ledgerPath);
    return runCustomTabMcpSummary(ctx, tabId, ledger);
  }

  async getPipelineRules() {
    const ctx = this.requireCtx();
    return {
      pipeline: readPipelinePayload(ctx),
      provenance: readProvenancePayload(ctx),
      localInventorySummary: readLocalInventorySummary(ctx.gameDir),
    };
  }

  async getDesignWorkspace() {
    const ctx = this.requireCtx();
    return readDesignWorkspacePayload(ctx, this.h.getCache());
  }

  listAgentDocs(): string[] {
    return listAgentDocsOnDisk(this.getToolRoot());
  }

  readAgentDoc(filename: string): string {
    return readAgentDocOnDisk(filename, this.getToolRoot());
  }
}

/**
 * Stdio CLI backend: proxies requests to the running sidecar HTTP API (so the
 * browser UI updates live via SSE), and automatically falls back to direct
 * read-only disk inspection when `--game-dir` is set and the sidecar is offline.
 */
export class HttpProxyMcpBackend implements McpBackend {
  private readonly apiUrl: string;
  private preferredGameDir: string | null;
  private syncedGameDir = false;

  constructor(opts: { apiUrl?: string; gameDir?: string | null } = {}) {
    this.apiUrl = (opts.apiUrl || process.env.MISE_API_URL || 'http://127.0.0.1:4174').replace(/\/+$/, '');
    this.preferredGameDir = opts.gameDir ? path.resolve(opts.gameDir) : null;
  }

  getToolRoot(): string {
    return TOOL_ROOT;
  }

  private async fetchSidecar<T>(
    endpoint: string,
    init?: RequestInit,
    timeoutMs = 15_000
  ): Promise<{ online: true; status: number; data: T } | { online: false }> {
    try {
      const resp = await fetch(`${this.apiUrl}${endpoint}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(init?.headers || {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await resp.text();
      let data: unknown = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { raw: text };
        }
      }
      if (!resp.ok) {
        const msg =
          typeof (data as { error?: unknown })?.error === 'string'
            ? (data as { error: string }).error
            : `Sidecar HTTP ${resp.status}: ${text || resp.statusText}`;
        throw Object.assign(new Error(msg), { statusCode: resp.status });
      }
      return { online: true, status: resp.status, data: data as T };
    } catch (err) {
      if ((err as { statusCode?: number })?.statusCode) {
        throw err;
      }
      // Distinguish slow-request timeouts from connection refusal so we never falsely treat
      // an in-progress sidecar mutation as "offline" and execute a duplicate write on disk.
      const errName = (err as { name?: string })?.name;
      if (errName === 'TimeoutError' || errName === 'AbortError') {
        throw Object.assign(
          new Error(`Mise Maker sidecar request ${endpoint} timed out after ${Math.round(timeoutMs / 1000)}s.`),
          { statusCode: 504 }
        );
      }
      return { online: false };
    }
  }

  private async ensureProjectSynced(): Promise<boolean> {
    const health = await this.fetchSidecar<{ ok: boolean; active: boolean; gameDir: string | null }>(
      '/api/health',
      undefined,
      4_000
    );
    if (!health.online) return false;
    if (this.preferredGameDir && !this.syncedGameDir) {
      if (health.data.gameDir === this.preferredGameDir) {
        this.syncedGameDir = true;
      } else {
        try {
          await this.fetchSidecar('/api/projects/switch', {
            method: 'POST',
            body: JSON.stringify({ gameDir: this.preferredGameDir }),
          });
          this.syncedGameDir = true;
        } catch {
          // Non-fatal if preferred dir lacks studio.config.json yet
        }
      }
    }
    return true;
  }

  private getOfflineCtx(): ResolvedStudioContext {
    if (!this.preferredGameDir) {
      throw new Error(
        `Mise Maker sidecar is offline (${this.apiUrl}) and no --game-dir / STUDIO_GAME_DIR was provided. Start Mise Maker with \`npm start\` or pass --game-dir <path> for read-only disk fallback.`
      );
    }
    return loadStudioContextForDir(this.preferredGameDir);
  }

  private requireSidecarOnlineError(feature: string): never {
    throw new Error(
      `Mise Maker sidecar is offline (${this.apiUrl}). \`${feature}\` requires the live sidecar—start Mise Maker with \`npm start\` first.`
    );
  }

  async getCapabilities(): Promise<CapabilitiesPayload> {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<CapabilitiesPayload>('/api/capabilities');
      if (res.online) return res.data;
    }
    let ctx: ResolvedStudioContext | null = null;
    try {
      ctx = this.preferredGameDir ? loadStudioContextForDir(this.preferredGameDir) : null;
    } catch {
      ctx = null;
    }
    const customTabs = ctx ? (await listCustomTabs(ctx)).tabs : [];
    return {
      version: MISE_MAKER_VERSION,
      toolRoot: TOOL_ROOT,
      active: Boolean(ctx),
      project: ctx
        ? {
            project: ctx.config.project,
            title: ctx.config.title,
            genre: ctx.config.genre,
            gameDir: ctx.gameDir,
            dataFormat: ctx.config.dataFormat,
            tabs: ctx.config.tabs,
          }
        : null,
      builtinTabs: BUILTIN_TABS_META,
      allowlistedActions: ALLOWLISTED_STUDIO_ACTIONS,
      ledgerSections: LEDGER_ALL_SECTIONS,
      sdkExports: MISE_MAKER_SDK_EXPORTS,
      agentDocs: listAgentDocsOnDisk(TOOL_ROOT),
      customTabs,
    };
  }

  async getStatus(): Promise<MiseStatusPayload> {
    if (await this.ensureProjectSynced()) {
      const cfgRes = await this.fetchSidecar<StudioConfig | { active: false; config: null }>('/api/config');
      if (cfgRes.online) {
        if ('active' in cfgRes.data && cfgRes.data.active === false) {
          return {
            mode: 'sidecar-proxy',
            sidecarUrl: this.apiUrl,
            active: false,
            config: null,
            changes: null,
            gameProcess: null,
            bevyOnline: false,
            livePerf: null,
            customTabs: [],
            hint: 'Mise Maker is running in launcher mode. Call `mise_switch_project` to activate a project.',
          };
        }
        const config = cfgRes.data as StudioConfig;
        const [changesRes, procRes, bevyRes, perfRes, customRes, ledgerRes] = await Promise.all([
          this.fetchSidecar<ChangesSummary>('/api/changes').catch(() => ({ online: false as const })),
          this.fetchSidecar<GameProcessStatus>('/api/game/status').catch(() => ({ online: false as const })),
          this.fetchSidecar<BrpProxyResponse>('/api/bevy/status').catch(() => ({ online: false as const })),
          this.fetchSidecar<{ live: LivePerfBrief | null }>('/api/perf').catch(() => ({ online: false as const })),
          this.fetchSidecar<{ tabs: CustomTabManifest[] }>('/api/custom-tabs').catch(() => ({ online: false as const })),
          this.fetchSidecar<{ ledger: ReviewLedger }>('/api/ledger').catch(() => ({ online: false as const })),
        ]);
        const proc = procRes.online ? procRes.data : null;
        return {
          mode: 'sidecar-proxy',
          sidecarUrl: this.apiUrl,
          active: true,
          config,
          changes: changesRes.online ? changesRes.data : null,
          gameProcess: proc
            ? {
                state: proc.state,
                pid: proc.pid,
                command: proc.command,
                url: proc.url,
                startedAt: proc.startedAt,
                exitCode: proc.exitCode,
                errorCount: proc.errorCount,
                recentLogCount: proc.logs.length,
              }
            : null,
          bevyOnline: bevyRes.online ? Boolean(bevyRes.data.connected && !bevyRes.data.error) : false,
          livePerf: perfRes.online ? perfRes.data.live : null,
          ...(ledgerRes.online && ledgerRes.data.ledger?.queue_preferences?.playtest_after_fixes === true
            ? { playtestAfterFixes: true }
            : {}),
          customTabs:
            customRes.online && ledgerRes.online
              ? summarizeCustomTabsForStatus(customRes.data.tabs, ledgerRes.data.ledger)
              : [],
        };
      }
    }

    const ctx = this.getOfflineCtx();
    const ledger = readLedgerSync(ctx.ledgerPath);
    const cache: LedgerStateCache = { ledger, items: [], waveformCache: new Map() };
    const [changes, customRes] = await Promise.all([getChangesSummary(ctx, cache), listCustomTabs(ctx)]);
    return {
      mode: 'offline-disk',
      sidecarUrl: this.apiUrl,
      active: true,
      config: ctx.config,
      changes,
      gameProcess: null,
      bevyOnline: false,
      livePerf: null,
      ...(ledger.queue_preferences?.playtest_after_fixes === true ? { playtestAfterFixes: true } : {}),
      customTabs: summarizeCustomTabsForStatus(customRes.tabs, ledger),
      hint: `Sidecar (${this.apiUrl}) is offline; running in read-only disk fallback mode. Start Mise Maker with \`npm start\` for live captures, game process control, and SSE UI sync.`,
    };
  }

  async listProjects(): Promise<ProjectsListPayload> {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<ProjectsListPayload>('/api/projects');
      if (res.online) return res.data;
    }
    return discoverProjects(this.preferredGameDir);
  }

  async switchProject(gameDir: string) {
    const targetDir = path.resolve(gameDir);
    const res = await this.fetchSidecar<{ config: StudioConfig; projects: ProjectsListPayload }>(
      '/api/projects/switch',
      { method: 'POST', body: JSON.stringify({ gameDir: targetDir }) }
    );
    if (res.online) {
      this.preferredGameDir = targetDir;
      this.syncedGameDir = true;
      return res.data;
    }
    const ctx = loadStudioContextForDir(targetDir);
    this.preferredGameDir = targetDir;
    return { config: ctx.config, projects: discoverProjects(ctx.gameDir) };
  }

  async getOpenReviewQueue(section = 'all', opts: { includeReReview?: boolean } = {}): Promise<OpenReviewQueueResult> {
    if (await this.ensureProjectSynced()) {
      const inc = opts.includeReReview ? '&includeReReview=1' : '';
      const res = await this.fetchSidecar<OpenReviewQueueResult>(
        `/api/ledger/open-queue?section=${encodeURIComponent(section)}${inc}`
      );
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return buildOpenReviewQueue(readLedgerSync(ctx.ledgerPath), section, opts);
  }

  async listCaptures(): Promise<CaptureGalleryItem[]> {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ captures: CaptureGalleryItem[] }>('/api/captures');
      if (res.online) return res.data.captures;
    }
    const ctx = this.getOfflineCtx();
    return listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath));
  }

  async readCapturePngBase64(kind: 'full' | 'crop', rel: string) {
    const cleanRel =
      kind === 'crop' && !rel.startsWith('_crops/') && !rel.includes('/')
        ? `_crops/${rel}`
        : rel;
    if (await this.ensureProjectSynced()) {
      try {
        const resp = await fetch(
          `${this.apiUrl}/api/files/capture/${cleanRel.split('/').map(encodeURIComponent).join('/')}`,
          { signal: AbortSignal.timeout(10000) }
        );
        if (resp.ok) {
          const buf = Buffer.from(await resp.arrayBuffer());
          return { base64: buf.toString('base64'), absPath: cleanRel };
        }
        if (resp.status === 404 || resp.status === 403 || resp.status === 400) {
          return null;
        }
      } catch {
        // fall through to offline disk only on transport error
      }
    }
    const ctx = this.getOfflineCtx();
    try {
      const full = resolveSafeFile(ctx, 'capture', cleanRel);
      if (!fs.existsSync(full)) return null;
      return { base64: fs.readFileSync(full).toString('base64'), absPath: full };
    } catch {
      return null;
    }
  }

  async markAddressed(payload: MarkAddressedPayload) {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ updated: Record<string, unknown> }>(
        '/api/ledger/agent-addressed',
        { method: 'POST', body: JSON.stringify(payload) }
      );
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    const resolvedCommit =
      payload.resolvedCommit || (await resolveAddressedCommit(ctx.gameDir, payload.commit));
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    const { updated } = markLedgerItemAddressed(ctx, cache, {
      ...payload,
      ...(resolvedCommit ? { resolvedCommit } : {}),
    });
    return { updated };
  }

  async proposeAssetOptions(payload: ProposeAssetOptionsPayload) {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{
        key: string;
        targetRel: string;
        isNewAsset: boolean;
        optionCount: number;
        proposal: unknown;
      }>('/api/assets/propose-options', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    const out = await proposeAssetOptions(ctx, cache, payload);
    return {
      key: out.key,
      targetRel: out.targetRel,
      isNewAsset: out.isNewAsset,
      optionCount: out.optionCount,
      proposal: out.proposal,
    };
  }

  async listAssetsAndGroups(filters?: ListAssetsFilters): Promise<ListAssetsAndGroupsResult> {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ ledger: ReviewLedger; items: AssetItem[] }>('/api/ledger');
      if (res.online) {
        return filterAndSortAssetItems(res.data.items || [], filters);
      }
    }
    const ctx = this.getOfflineCtx();
    const scanned = scanAssetsNode(ctx);
    return filterAndSortAssetItems(scanned.items, filters);
  }

  async manageAssetGroups(payload: ManageAssetGroupsPayload) {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{
        groups: AssetGroupSummaryItem[];
        ungroupedCount: number;
        updatedKeys: string[];
      }>('/api/assets/groups', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    const out = manageAssetGroups(ctx, cache, payload);
    return {
      groups: out.groups,
      ungroupedCount: out.ungroupedCount,
      updatedKeys: out.updatedKeys,
    };
  }

  async gameControl(
    action: 'start' | 'stop' | 'restart' | 'status' | 'logs',
    since = 0,
    filters?: { level?: GameLogLine['level']; stream?: GameLogLine['stream'] }
  ) {
    if (!(await this.ensureProjectSynced())) {
      this.requireSidecarOnlineError('game_control');
    }
    if (action === 'status' || action === 'logs') {
      const qs = new URLSearchParams({ since: String(since) });
      if (filters?.level) qs.set('level', filters.level);
      if (filters?.stream) qs.set('stream', filters.stream);
      const res = await this.fetchSidecar<GameProcessStatus>(`/api/game/status?${qs.toString()}`);
      if (res.online) return res.data;
      this.requireSidecarOnlineError('game_control');
    }
    const actionTimeoutMs = action === 'start' || action === 'restart' ? 120_000 : 30_000;
    const res = await this.fetchSidecar<GameProcessStatus>(
      `/api/game/${action}`,
      { method: 'POST' },
      actionTimeoutMs
    );
    if (res.online) return res.data;
    this.requireSidecarOnlineError('game_control');
  }

  async snapCapture(opts: {
    pause?: boolean;
    namePrefix?: string;
    includeUi?: boolean;
    camera?: { x: number; y: number; zoom?: number; follow_player?: boolean };
  }) {
    if (!(await this.ensureProjectSynced())) {
      this.requireSidecarOnlineError('capture_snap');
    }
    if (opts.camera) {
      const tele = await this.liveRpc('mise/teleport_camera', {
        x: opts.camera.x,
        y: opts.camera.y,
        ...(opts.camera.zoom !== undefined ? { zoom: opts.camera.zoom } : {}),
        follow_player: opts.camera.follow_player ?? false,
      });
      if (!tele.connected || tele.error) {
        return {
          ok: false,
          error: `Failed to position live camera before capture: ${tele.error || 'Live bridge offline'}`,
        };
      }
    }
    const res = await this.fetchSidecar<{ ok: boolean; rel?: string; error?: string; meta?: unknown }>(
      '/api/captures/snap',
      {
        method: 'POST',
        body: JSON.stringify({
          pause: Boolean(opts.pause),
          namePrefix: opts.namePrefix || 'verify',
          ...(typeof opts.includeUi === 'boolean' ? { includeUi: opts.includeUi } : {}),
        }),
      }
    );
    if (res.online) return res.data;
    this.requireSidecarOnlineError('capture_snap');
  }

  async liveRpc(method: string, params?: unknown) {
    if (!(await this.ensureProjectSynced())) {
      this.requireSidecarOnlineError('game_live_rpc');
    }
    const res = await this.fetchSidecar<BrpProxyResponse>(
      '/api/bevy/rpc',
      { method: 'POST', body: JSON.stringify({ method, params }) }
    );
    if (res.online) return res.data;
    this.requireSidecarOnlineError('game_live_rpc');
  }

  async runAction(action: string, params: Record<string, unknown> = {}) {
    if (!(await this.ensureProjectSynced())) {
      this.requireSidecarOnlineError('run_studio_action');
    }
    const res = await this.fetchSidecar<CommandResult>(
      '/api/actions/run',
      {
        method: 'POST',
        body: JSON.stringify({ action, params }),
      },
      5 * 60 * 1000
    );
    if (res.online) return res.data;
    this.requireSidecarOnlineError('run_studio_action');
  }

  async listGameData() {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ dataDir: string; files: TuningFileSummary[] }>('/api/data/all');
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return { dataDir: ctx.config.dataDir, files: listAllTuningFiles(ctx) };
  }

  async readGameData(rel: string) {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<TuningFileDocument>(
        `/api/data/file?path=${encodeURIComponent(rel)}`
      );
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return readTuningFile(ctx, rel);
  }

  async writeGameData(payload: {
    path: string;
    mode: 'structured' | 'raw';
    data?: unknown;
    rawText?: string;
    codecKind?: string;
  }) {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<TuningFileDocument>('/api/data/file', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return writeTuningFile(ctx, payload);
  }

  async listSimulations() {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ runs: SimRunSummary[]; hasRunner: boolean }>('/api/simulations');
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return {
      runs: listSimulationRuns(ctx),
      hasRunner: Boolean(ctx.config.commands?.simulate?.length),
    };
  }

  async readSimulation(file: string) {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ file: string; snapshot: SimRunSnapshot }>(
        `/api/simulations/${encodeURIComponent(file)}`
      );
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return { file, snapshot: readSimulationRun(ctx, file) };
  }

  async getPerfOverview() {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{
        runs: PerfRunSummary[];
        hasRunner: boolean;
        live: LivePerfBrief | null;
      }>('/api/perf');
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return {
      runs: listPerfRuns(ctx),
      hasRunner: Boolean(ctx.config.commands?.benchmark?.length),
      live: null,
    };
  }

  async getPerfLive() {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<LivePerfStatus>('/api/perf/live');
      if (res.online) return res.data;
    }
    return null;
  }

  async getPerfBudgets() {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<AssetBudgetReport>('/api/perf/budgets');
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return auditAssetBudgets(ctx);
  }

  async getPerfProcess() {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<ProcessPerfSample>('/api/perf/process');
      if (res.online) return res.data;
    }
    return null;
  }

  async readPerfRun(file: string) {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ file: string; snapshot: PerfRunSnapshot }>(
        `/api/perf/${encodeURIComponent(file)}`
      );
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return { file, snapshot: readPerfRun(ctx, file) };
  }

  async listCustomTabs() {
    if (await this.ensureProjectSynced()) {
      const [tabsRes, ledgerRes] = await Promise.all([
        this.fetchSidecar<{ tabsDir: string; tabs: CustomTabManifest[] }>('/api/custom-tabs'),
        this.fetchSidecar<{ ledger: ReviewLedger }>('/api/ledger'),
      ]);
      if (tabsRes.online && ledgerRes.online) {
        return { ...tabsRes.data, ledger: ledgerRes.data.ledger };
      }
    }
    const ctx = this.getOfflineCtx();
    const res = await listCustomTabs(ctx);
    return { ...res, ledger: readLedgerSync(ctx.ledgerPath) };
  }

  async runCustomTabSummary(tabId: string) {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{
        available: boolean;
        companionFile?: string;
        summary?: unknown;
        error?: string;
      }>(`/api/custom-tabs/${encodeURIComponent(tabId)}/mcp-summary`);
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    return runCustomTabMcpSummary(ctx, tabId, readLedgerSync(ctx.ledgerPath));
  }

  async getPipelineRules() {
    if (await this.ensureProjectSynced()) {
      const [pipeRes, provRes, cfgRes] = await Promise.all([
        this.fetchSidecar<PipelineApiPayload>('/api/pipeline'),
        this.fetchSidecar<ProvenancePayload>('/api/pipeline/provenance'),
        this.fetchSidecar<StudioConfig>('/api/config'),
      ]);
      if (pipeRes.online && provRes.online) {
        const gameDir = cfgRes.online ? cfgRes.data.gameDir : this.preferredGameDir;
        return {
          pipeline: pipeRes.data,
          provenance: provRes.data,
          localInventorySummary: gameDir
            ? readLocalInventorySummary(gameDir)
            : { exists: false, path: 'docs/local_asset_inventory.json' },
        };
      }
    }
    const ctx = this.getOfflineCtx();
    return {
      pipeline: readPipelinePayload(ctx),
      provenance: readProvenancePayload(ctx),
      localInventorySummary: readLocalInventorySummary(ctx.gameDir),
    };
  }

  async getDesignWorkspace() {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<DesignWorkspacePayload>('/api/design');
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx();
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    return readDesignWorkspacePayload(ctx, cache);
  }

  listAgentDocs(): string[] {
    return listAgentDocsOnDisk(TOOL_ROOT);
  }

  readAgentDoc(filename: string): string {
    return readAgentDocOnDisk(filename, TOOL_ROOT);
  }
}
