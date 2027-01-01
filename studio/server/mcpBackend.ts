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
  CaptureViewpoint,
  ChangesSummary,
  CommandResult,
  CustomTabManifest,
  DecisionTriageOverviewState,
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
  SinceCheckInSummary,
  StudioConfig,
  StudioDriftReport,
  TuningFileDocument,
  TuningFileSummary,
} from '../src/shared/types.ts';
import { ProjectActivityStore } from './activity.ts';
import { canonicalPath, withKeyedLock } from './atomicFs.ts';
import { type BrpProxyResponse, callBevyRemote } from './bevyProxy.ts';
import { listCaptureViewpoints, listRichCaptures, snapLiveCapture } from './captures.ts';
import {
  buildSinceCheckInSummary,
  getChangesSummary,
  getRecentGitCommits,
  resolveAddressedCommit,
} from './changes.ts';
import { detectStudioDrift } from './studioDrift.ts';
import { runAllowlistedCommand } from './commands.ts';
import {
  loadStudioContextForDir,
  type ResolvedStudioContext,
  TOOL_ROOT,
} from './config.ts';
import { listCustomTabs, runCustomTabMcpSummary } from './customTabs.ts';
import { computeBaselineDelta } from './decisionBaseline.ts';
import { readStoredDecisionSettings } from './decisionSettings.ts';
import { getDecisionTriageOverviewState } from './decisionTriage.ts';
import { buildInboxBuckets } from '../src/shared/reviewQueue.ts';
import { readDesignWorkspacePayload } from './designAudit.ts';
import { resolveSafeFile } from './files.ts';
import { listAllTuningFiles, readTuningFile, writeTuningFile } from './gameData.ts';
import type { GameProcessManager } from './gameProcess.ts';
import { getPinnedMcpGameDir } from './mcpContext.ts';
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
  sinceCheckIn?: SinceCheckInSummary | null;
  studioDrift?: StudioDriftReport | null;
  decisionTriage?: DecisionTriageOverviewState | null;
  gameProcess: Omit<GameProcessStatus, 'logs'> & { recentLogCount: number } | null;
  bevyOnline: boolean;
  liveBridge?: {
    connected: boolean;
    engine?: string;
    level_id?: string;
    capabilities: string[];
    checkpoints: Array<{ id: string; label: string; scene?: string; description?: string }>;
  } | null;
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
  getOpenReviewQueue(
    section?: string,
    opts?: { includeReReview?: boolean; gameDir?: string }
  ): Promise<OpenReviewQueueResult>;
  listCaptures(): Promise<CaptureGalleryItem[]>;
  listViewpoints(): Promise<CaptureViewpoint[]>;
  readCapturePngBase64(kind: 'full' | 'crop' | 'ref', rel: string): Promise<{ base64: string; absPath: string } | null>;
  markAddressed(
    payload: MarkAddressedPayload & { gameDir?: string }
  ): Promise<{ updated: Record<string, unknown>; project?: { project: string; title: string; gameDir: string } }>;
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
    viewpoint?: string;
    camera?: {
      x?: number;
      y?: number;
      zoom?: number;
      follow_player?: boolean;
      position?: [number, number, number];
      target?: [number, number, number];
      fov?: number;
    };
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

function canonicalizeExistingDir(dirInput: string): string {
  const clean = String(dirInput || '').trim();
  if (!clean || clean.includes('\0')) {
    throw Object.assign(new Error('Invalid gameDir'), { statusCode: 400 });
  }
  const resolved = path.resolve(clean);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw Object.assign(new Error(`Project directory not found: ${resolved}`), { statusCode: 404 });
  }
  if (!stat.isDirectory()) {
    throw Object.assign(new Error(`Project path is not a directory: ${resolved}`), { statusCode: 400 });
  }
  return fs.realpathSync(resolved);
}

function sameDir(a: string, b: string): boolean {
  if (process.platform === 'win32') return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

function projectMeta(ctx: ResolvedStudioContext): { project: string; title: string; gameDir: string } {
  return {
    project: ctx.config.project,
    title: ctx.config.title,
    gameDir: ctx.gameDir,
  };
}

export interface InProcessSidecarHandles {
  getCtx: () => ResolvedStudioContext | null;
  getGameProc: () => GameProcessManager | null;
  getCache: () => LedgerStateCache;
  getLivePerfBuffer: () => LivePerfBuffer;
  switchProject: (gameDir: string) => Promise<{ config: StudioConfig; projects: ProjectsListPayload }>;
  resolveBackgroundProject?: (gameDir: string) => { ctx: ResolvedStudioContext; cache: LedgerStateCache };
  broadcastCaptureUpdate: (rel: string) => void;
  broadcastLedgerUpdate?: () => void;
  broadcastProjectQueueUpdated?: (gameDir: string) => void;
  dispatchLiveRpc?: (method: string, params?: unknown) => Promise<BrpProxyResponse>;
  requestWebCapture?: (params: {
    pause: boolean;
    namePrefix: string;
    includeUi?: boolean;
  }) => Promise<{ ok: boolean; rel?: string; meta?: CaptureMeta | null; error?: string } | null>;
  apiPort: number;
}

const MAX_FALLBACK_BG_CACHES = 16;

export class InProcessSidecarBackend implements McpBackend {
  private readonly h: InProcessSidecarHandles;
  private readonly bgCaches = new Map<string, LedgerStateCache>();

  constructor(handles: InProcessSidecarHandles) {
    this.h = handles;
  }

  getToolRoot(): string {
    return this.h.getCtx()?.toolRoot || TOOL_ROOT;
  }

  private getOrCreateFallbackBgCache(targetCtx: ResolvedStudioContext): LedgerStateCache {
    const key = process.platform === 'win32' ? targetCtx.gameDir.toLowerCase() : targetCtx.gameDir;
    const existing = this.bgCaches.get(key);
    if (existing) {
      this.bgCaches.delete(key);
      this.bgCaches.set(key, existing);
      existing.ledger = readLedgerSync(targetCtx.ledgerPath);
      return existing;
    }
    const created: LedgerStateCache = {
      ledger: readLedgerSync(targetCtx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    this.bgCaches.set(key, created);
    while (this.bgCaches.size > MAX_FALLBACK_BG_CACHES) {
      const oldest = this.bgCaches.keys().next().value;
      if (oldest === undefined) break;
      this.bgCaches.delete(oldest);
    }
    return created;
  }

  private resolveTarget(overrideGameDir?: string): {
    ctx: ResolvedStudioContext;
    cache: LedgerStateCache;
    isActive: boolean;
  } {
    const activeCtx = this.h.getCtx();
    const requested = (overrideGameDir ?? getPinnedMcpGameDir() ?? '').trim();
    if (!requested) {
      if (!activeCtx) {
        throw new Error(
          'No active game project selected in Mise Maker. Call `mise_switch_project` with a gameDir or select a project in the Studio UI.'
        );
      }
      return { ctx: activeCtx, cache: this.h.getCache(), isActive: true };
    }
    const canon = canonicalizeExistingDir(requested);
    if (activeCtx && sameDir(canon, activeCtx.gameDir)) {
      return { ctx: activeCtx, cache: this.h.getCache(), isActive: true };
    }
    if (this.h.resolveBackgroundProject) {
      const resolved = this.h.resolveBackgroundProject(canon);
      return { ctx: resolved.ctx, cache: resolved.cache, isActive: false };
    }
    const bgCtx = loadStudioContextForDir(canon, this.h.apiPort);
    const bgCache = this.getOrCreateFallbackBgCache(bgCtx);
    return { ctx: bgCtx, cache: bgCache, isActive: false };
  }

  private requireActiveTarget(feature: string): ResolvedStudioContext {
    const target = this.resolveTarget();
    if (!target.isActive) {
      const activeTitle = this.h.getCtx()?.config.title || 'none';
      throw Object.assign(
        new Error(
          `\`${feature}\` targets the active Studio project (${activeTitle}), not background-pinned project ${target.ctx.config.title}. Call \`mise_switch_project({ gameDir: "${target.ctx.gameDir}" })\` first.`
        ),
        { statusCode: 409 }
      );
    }
    return target.ctx;
  }

  async getCapabilities(): Promise<CapabilitiesPayload> {
    const requested = getPinnedMcpGameDir();
    let targetCtx: ResolvedStudioContext | null = null;
    if (requested) {
      targetCtx = this.resolveTarget(requested).ctx;
    } else {
      targetCtx = this.h.getCtx();
    }
    const customTabs = targetCtx ? (await listCustomTabs(targetCtx)).tabs : [];
    return {
      version: MISE_MAKER_VERSION,
      toolRoot: targetCtx?.toolRoot || TOOL_ROOT,
      active: Boolean(targetCtx),
      project: targetCtx
        ? {
            project: targetCtx.config.project,
            title: targetCtx.config.title,
            genre: targetCtx.config.genre,
            gameDir: targetCtx.gameDir,
            dataFormat: targetCtx.config.dataFormat,
            tabs: targetCtx.config.tabs,
          }
        : null,
      builtinTabs: BUILTIN_TABS_META,
      allowlistedActions: ALLOWLISTED_STUDIO_ACTIONS,
      ledgerSections: LEDGER_ALL_SECTIONS,
      sdkExports: MISE_MAKER_SDK_EXPORTS,
      agentDocs: listAgentDocsOnDisk(targetCtx?.toolRoot || TOOL_ROOT),
      customTabs,
    };
  }

  async getStatus(): Promise<MiseStatusPayload> {
    const activeCtx = this.h.getCtx();
    const pinned = getPinnedMcpGameDir();
    if (!activeCtx && !pinned) {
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

    const { ctx, cache, isActive } = this.resolveTarget();
    await ensureFreshAssetsCache(ctx, cache);
    const activityStore = new ProjectActivityStore();
    const lastSeenAt = activityStore.getLastSeenAt(ctx.gameDir);
    const shouldProbeLive = isActive && (Boolean(this.h.dispatchLiveRpc) || ctx.config.engine === 'bevy' || Boolean(ctx.config.bevyRemoteUrl));
    const [changes, recentCommits, customRes, bevyResp] = await Promise.all([
      getChangesSummary(ctx, cache),
      getRecentGitCommits(ctx.gameDir, 15, lastSeenAt, {
        assetsDir: ctx.config.assetsDir,
        dataDir: ctx.config.dataDir,
        stagingDir: ctx.config.stagingDir,
        assetsIgnore: ctx.config.assetsIgnore,
      }),
      listCustomTabs(ctx),
      shouldProbeLive
        ? (this.h.dispatchLiveRpc
            ? this.h.dispatchLiveRpc('mise/get_snapshot')
            : callBevyRemote(ctx, 'mise/get_snapshot')
          ).catch((): BrpProxyResponse => ({ connected: false, url: ctx.config.bevyRemoteUrl }))
        : Promise.resolve<BrpProxyResponse>({ connected: false, url: '' }),
    ]);
    const activity = activityStore.list(ctx.gameDir, 40);
    const sinceCheckIn = buildSinceCheckInSummary(
      ctx,
      cache,
      changes,
      recentCommits,
      lastSeenAt,
      activity
    );
    const customTabDataFiles = Array.from(
      new Set(
        (customRes.tabs || []).flatMap((t) => [
          ...(t.mcp?.dataFiles || []),
          ...(t.inferredDataFiles || []),
        ])
      )
    );
    const studioDrift = detectStudioDrift(ctx, cache, {
      sinceCheckIn,
      recentCommits,
      activity,
      customTabDataFiles,
      hasCustomTabs: customRes.tabs.length > 0,
    });

    let decisionTriage: DecisionTriageOverviewState | null = null;
    try {
      if (readStoredDecisionSettings().mode !== 'off') {
        const customTabLabels: Record<string, string> = {};
        const enabledTabs = new Set(ctx.config.tabs || []);
        const activeTabs = [
          ...BUILTIN_TABS_META.filter((m) => m.tier === 'core' || enabledTabs.has(m.id)).map((m) => ({
            id: m.id,
            label: m.label,
          })),
          ...(customRes.tabs || []).map((t) => {
            customTabLabels[t.id] = t.label;
            return { id: t.id, label: t.label };
          }),
        ];
        const baselineDelta = computeBaselineDelta(ctx, cache, {
          gitAvailable: changes.isGitRepo,
          fallbackSinceMs: lastSeenAt ? Date.parse(lastSeenAt) : undefined,
          customTabLabels,
        });
        const openItems = buildInboxBuckets(cache.ledger, cache.items)
          .forAgent.slice(0, 15)
          .map((it) => ({
            uid: it.uid,
            section: it.section,
            key: it.section === 'capture_annotation' ? (it.captureRel || it.key) : it.key,
            title: it.title,
            tabId: it.tabId,
            note: it.note || '',
            ...(it.annotation?.id ? { annotationId: it.annotation.id } : {}),
            ...(it.customTabId ? { customTabId: it.customTabId } : {}),
            ...(it.replies?.length ? { latestReply: it.replies[it.replies.length - 1].text } : {}),
          }));
        decisionTriage = await getDecisionTriageOverviewState(ctx, cache, {
          baselineDelta,
          recentCommits,
          studioDrift,
          openItems,
          activeTabs,
        });
      }
    } catch {
      decisionTriage = null;
    }

    const proc = isActive ? this.h.getGameProc()?.getStatus() || null : null;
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
      sinceCheckIn,
      studioDrift,
      ...(decisionTriage ? { decisionTriage } : {}),
      gameProcess,
      bevyOnline: isActive ? Boolean(bevyResp.connected && !bevyResp.error) : false,
      ...(isActive && bevyResp.connected && !bevyResp.error && bevyResp.result && typeof bevyResp.result === 'object'
        ? (() => {
            const snap = bevyResp.result as Record<string, unknown>;
            const caps = Array.isArray(snap.capabilities)
              ? snap.capabilities.filter((c): c is string => typeof c === 'string')
              : [];
            const checkpoints = Array.isArray(snap.checkpoints)
              ? (snap.checkpoints as Array<{ id: string; label: string; scene?: string; description?: string }>)
              : [];
            return {
              liveBridge: {
                connected: true,
                ...(typeof snap.engine === 'string' ? { engine: snap.engine } : {}),
                ...(typeof snap.level_id === 'string' ? { level_id: snap.level_id } : {}),
                capabilities: caps,
                checkpoints,
              },
            };
          })()
        : {}),
      livePerf: isActive ? this.h.getLivePerfBuffer().getSummaryBrief() : null,
      ...(cache.ledger.queue_preferences?.playtest_after_fixes === true ? { playtestAfterFixes: true } : {}),
      customTabs: summarizeCustomTabsForStatus(customRes.tabs, cache.ledger),
      ...(!isActive
        ? {
            hint: `Pinned to background project (${ctx.config.title}). Live game controls require switching active project via \`mise_switch_project\`.`,
          }
        : {}),
    };
  }

  async listProjects(): Promise<ProjectsListPayload> {
    return discoverProjects(this.h.getCtx()?.gameDir ?? null);
  }

  async switchProject(gameDir: string) {
    return this.h.switchProject(gameDir);
  }

  async getOpenReviewQueue(
    section = 'all',
    opts: { includeReReview?: boolean; gameDir?: string } = {}
  ): Promise<OpenReviewQueueResult> {
    const { ctx, cache } = this.resolveTarget(opts.gameDir);
    cache.ledger = readLedgerSync(ctx.ledgerPath);
    const queue = buildOpenReviewQueue(cache.ledger, section, { includeReReview: opts.includeReReview });
    return { ...queue, project: projectMeta(ctx) };
  }

  async listCaptures(): Promise<CaptureGalleryItem[]> {
    const { ctx, cache } = this.resolveTarget();
    const ledger = readLedgerSync(ctx.ledgerPath);
    cache.ledger = ledger;
    return listRichCaptures(ctx, ledger);
  }

  async listViewpoints(): Promise<CaptureViewpoint[]> {
    const { ctx } = this.resolveTarget();
    return listCaptureViewpoints(ctx);
  }

  async readCapturePngBase64(
    kind: 'full' | 'crop' | 'ref',
    rel: string
  ): Promise<{ base64: string; absPath: string } | null> {
    const { ctx } = this.resolveTarget();
    const cleanRel =
      kind === 'crop' && !rel.startsWith('_crops/') && !rel.includes('/')
        ? `_crops/${rel}`
        : kind === 'ref' && !rel.startsWith('_refs/') && !rel.includes('/')
          ? `_refs/${rel}`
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

  async markAddressed(payload: MarkAddressedPayload & { gameDir?: string }) {
    const { gameDir, ...ledgerPayload } = payload;
    const { ctx, cache, isActive } = this.resolveTarget(gameDir);
    const resolvedCommit =
      ledgerPayload.resolvedCommit || (await resolveAddressedCommit(ctx.gameDir, ledgerPayload.commit));
    const { updated } = await withKeyedLock(canonicalPath(ctx.ledgerPath), () =>
      markLedgerItemAddressed(ctx, cache, {
        ...ledgerPayload,
        ...(resolvedCommit ? { resolvedCommit } : {}),
      })
    );
    if (isActive && this.h.getCtx()?.gameDir === ctx.gameDir) {
      this.h.broadcastLedgerUpdate?.();
    } else if (!isActive) {
      this.h.broadcastProjectQueueUpdated?.(ctx.gameDir);
    }
    return { updated, project: projectMeta(ctx) };
  }

  async proposeAssetOptions(payload: ProposeAssetOptionsPayload) {
    const { ctx, cache, isActive } = this.resolveTarget();
    const out = await proposeAssetOptions(ctx, cache, payload);
    if (isActive) {
      this.h.broadcastLedgerUpdate?.();
    } else {
      this.h.broadcastProjectQueueUpdated?.(ctx.gameDir);
    }
    return {
      key: out.key,
      targetRel: out.targetRel,
      isNewAsset: out.isNewAsset,
      optionCount: out.optionCount,
      proposal: out.proposal,
    };
  }

  async listAssetsAndGroups(filters?: ListAssetsFilters): Promise<ListAssetsAndGroupsResult> {
    const { ctx, cache } = this.resolveTarget();
    await ensureFreshAssetsCache(ctx, cache);
    return filterAndSortAssetItems(cache.items, filters);
  }

  async manageAssetGroups(payload: ManageAssetGroupsPayload) {
    const { ctx, cache, isActive } = this.resolveTarget();
    const out = manageAssetGroups(ctx, cache, payload);
    if (isActive) {
      this.h.broadcastLedgerUpdate?.();
    } else {
      this.h.broadcastProjectQueueUpdated?.(ctx.gameDir);
    }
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
    this.requireActiveTarget('game_control');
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
    viewpoint?: string;
    camera?: {
      x?: number;
      y?: number;
      zoom?: number;
      follow_player?: boolean;
      position?: [number, number, number];
      target?: [number, number, number];
      fov?: number;
    };
  }) {
    const ctx = this.requireActiveTarget('capture_snap');
    let resolvedCamera = opts.camera;
    let resolvedIncludeUi = opts.includeUi;
    let resolvedPrefix = opts.namePrefix || 'verify';
    if (opts.viewpoint) {
      const vp = listCaptureViewpoints(ctx).find(
        (v) => v.id === opts.viewpoint || v.name === opts.viewpoint
      );
      if (!vp) {
        return { ok: false, error: `Golden viewpoint not found: ${opts.viewpoint}` };
      }
      if (!resolvedCamera && vp.camera) {
        resolvedCamera = vp.camera;
      }
      if (resolvedIncludeUi === undefined && typeof vp.includeUi === 'boolean') {
        resolvedIncludeUi = vp.includeUi;
      }
      resolvedPrefix = opts.namePrefix || `vp_${vp.id}`;
    }
    if (resolvedCamera) {
      const tele = await this.liveRpc('mise/teleport_camera', {
        ...resolvedCamera,
        follow_player: resolvedCamera.follow_player ?? false,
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
      namePrefix: resolvedPrefix,
      includeUi: typeof resolvedIncludeUi === 'boolean' ? resolvedIncludeUi : undefined,
      requestWebCapture: this.h.requestWebCapture,
      getRecentLogTail: () => this.h.getGameProc()?.getRecentLogTail(12) ?? [],
    } as Parameters<typeof snapLiveCapture>[1]);
    if (result.ok && result.rel) {
      this.h.broadcastCaptureUpdate(result.rel);
    }
    return result;
  }

  async liveRpc(method: string, params?: unknown) {
    const ctx = this.requireActiveTarget('game_live_rpc');
    if (this.h.dispatchLiveRpc) {
      return this.h.dispatchLiveRpc(method, params);
    }
    return callBevyRemote(ctx, method, params);
  }

  async runAction(action: string, params: Record<string, unknown> = {}): Promise<CommandResult> {
    const ctx = this.requireActiveTarget('run_studio_action');
    const res = await runAllowlistedCommand(ctx, this.h.getCache(), action, params);
    if (
      (action === 'verify' || action === 'linter' || action === 'rescan' || action === 'promote-seed') &&
      this.h.getCtx()?.gameDir === ctx.gameDir
    ) {
      this.h.broadcastLedgerUpdate?.();
    }
    return res;
  }

  async listGameData() {
    const { ctx } = this.resolveTarget();
    return { dataDir: ctx.config.dataDir, files: listAllTuningFiles(ctx) };
  }

  async readGameData(rel: string) {
    const { ctx } = this.resolveTarget();
    return readTuningFile(ctx, rel);
  }

  async writeGameData(payload: {
    path: string;
    mode: 'structured' | 'raw';
    data?: unknown;
    rawText?: string;
    codecKind?: string;
  }) {
    const { ctx } = this.resolveTarget();
    const lockKey = canonicalPath(path.resolve(ctx.dataDir, payload.path));
    return withKeyedLock(lockKey, () => writeTuningFile(ctx, payload));
  }

  async listSimulations() {
    const { ctx } = this.resolveTarget();
    return {
      runs: listSimulationRuns(ctx),
      hasRunner: Boolean(ctx.config.commands?.simulate?.length),
    };
  }

  async readSimulation(file: string) {
    const { ctx } = this.resolveTarget();
    return { file, snapshot: readSimulationRun(ctx, file) };
  }

  async getPerfOverview() {
    const { ctx, isActive } = this.resolveTarget();
    return {
      runs: listPerfRuns(ctx),
      hasRunner: Boolean(ctx.config.commands?.benchmark?.length),
      live: isActive ? this.h.getLivePerfBuffer().getSummaryBrief() : null,
    };
  }

  async getPerfLive() {
    const { isActive } = this.resolveTarget();
    if (!isActive) return null;
    return this.h.getLivePerfBuffer().getLiveStatus();
  }

  async getPerfBudgets() {
    const { ctx } = this.resolveTarget();
    return auditAssetBudgets(ctx);
  }

  async getPerfProcess() {
    const { isActive } = this.resolveTarget();
    if (!isActive) return null;
    return sampleProcessPerf(this.h.getGameProc()?.getStatus() || null);
  }

  async readPerfRun(file: string) {
    const { ctx } = this.resolveTarget();
    return { file, snapshot: readPerfRun(ctx, file) };
  }

  async listCustomTabs() {
    const { ctx } = this.resolveTarget();
    const res = await listCustomTabs(ctx);
    const ledger = readLedgerSync(ctx.ledgerPath);
    return { ...res, ledger };
  }

  async runCustomTabSummary(tabId: string) {
    const { ctx } = this.resolveTarget();
    const ledger = readLedgerSync(ctx.ledgerPath);
    return runCustomTabMcpSummary(ctx, tabId, ledger);
  }

  async getPipelineRules() {
    const { ctx } = this.resolveTarget();
    return {
      pipeline: readPipelinePayload(ctx),
      provenance: readProvenancePayload(ctx),
      localInventorySummary: readLocalInventorySummary(ctx.gameDir),
    };
  }

  async getDesignWorkspace() {
    const { ctx, cache } = this.resolveTarget();
    return readDesignWorkspacePayload(ctx, cache);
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
 * browser UI updates live via SSE) without hijacking the active Studio UI project,
 * sending `X-Mise-Game-Dir` for pinned/per-call scoping. Automatically falls back
 * to direct disk inspection when `--game-dir` is set and the sidecar is offline.
 */
export class HttpProxyMcpBackend implements McpBackend {
  private readonly apiUrl: string;
  private preferredGameDir: string | null;

  constructor(opts: { apiUrl?: string; gameDir?: string | null } = {}) {
    this.apiUrl = (opts.apiUrl || process.env.MISE_API_URL || 'http://127.0.0.1:4174').replace(/\/+$/, '');
    this.preferredGameDir = opts.gameDir ? path.resolve(opts.gameDir) : null;
  }

  getToolRoot(): string {
    return TOOL_ROOT;
  }

  private resolveHeaderGameDir(endpoint: string, gameDirOverride?: string): string | null {
    const override = gameDirOverride?.trim();
    if (override) return path.resolve(override);
    if (
      endpoint === '/api/health' ||
      endpoint === '/api/projects' ||
      endpoint === '/api/projects/switch'
    ) {
      return null;
    }
    return this.preferredGameDir;
  }

  private async fetchSidecar<T>(
    endpoint: string,
    init?: RequestInit,
    timeoutMs = 15_000,
    gameDirOverride?: string
  ): Promise<{ online: true; status: number; data: T } | { online: false }> {
    const targetGameDir = this.resolveHeaderGameDir(endpoint, gameDirOverride);
    try {
      const resp = await fetch(`${this.apiUrl}${endpoint}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          ...(targetGameDir ? { 'X-Mise-Game-Dir': targetGameDir } : {}),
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
    return health.online;
  }

  private getOfflineCtx(gameDirOverride?: string): ResolvedStudioContext {
    const rawTarget = gameDirOverride?.trim() ? path.resolve(gameDirOverride.trim()) : this.preferredGameDir;
    if (!rawTarget) {
      throw new Error(
        `Mise Maker sidecar is offline (${this.apiUrl}) and no --game-dir / STUDIO_GAME_DIR was provided. Start Mise Maker with \`npm start\` or pass --game-dir <path> for read-only disk fallback.`
      );
    }
    return loadStudioContextForDir(rawTarget);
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
        const [changesRes, overviewRes, procRes, bevyRes, perfRes, customRes, ledgerRes] = await Promise.all([
          this.fetchSidecar<ChangesSummary>('/api/changes').catch(() => ({ online: false as const })),
          this.fetchSidecar<{
            sinceCheckIn?: SinceCheckInSummary;
            studioDrift?: StudioDriftReport;
            decisionTriage?: DecisionTriageOverviewState | null;
          }>('/api/overview').catch(() => ({ online: false as const })),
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
          ...(overviewRes.online && overviewRes.data.sinceCheckIn
            ? { sinceCheckIn: overviewRes.data.sinceCheckIn }
            : {}),
          ...(overviewRes.online && overviewRes.data.studioDrift
            ? { studioDrift: overviewRes.data.studioDrift }
            : {}),
          ...(overviewRes.online && overviewRes.data.decisionTriage
            ? { decisionTriage: overviewRes.data.decisionTriage }
            : {}),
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
    const activityStore = new ProjectActivityStore();
    const lastSeenAt = activityStore.getLastSeenAt(ctx.gameDir);
    const [changes, recentCommits, customRes] = await Promise.all([
      getChangesSummary(ctx, cache),
      getRecentGitCommits(ctx.gameDir, 15, lastSeenAt, {
        assetsDir: ctx.config.assetsDir,
        dataDir: ctx.config.dataDir,
        stagingDir: ctx.config.stagingDir,
        assetsIgnore: ctx.config.assetsIgnore,
      }),
      listCustomTabs(ctx),
    ]);
    const sinceCheckIn = buildSinceCheckInSummary(ctx, cache, changes, recentCommits, lastSeenAt);
    const customTabDataFiles = Array.from(
      new Set(
        (customRes.tabs || []).flatMap((t) => [
          ...(t.mcp?.dataFiles || []),
          ...(t.inferredDataFiles || []),
        ])
      )
    );
    const studioDrift = detectStudioDrift(ctx, cache, {
      sinceCheckIn,
      recentCommits,
      customTabDataFiles,
      hasCustomTabs: customRes.tabs.length > 0,
    });
    let decisionTriage: DecisionTriageOverviewState | null = null;
    try {
      if (readStoredDecisionSettings().mode !== 'off') {
        const customTabLabels: Record<string, string> = {};
        const enabledTabs = new Set(ctx.config.tabs || []);
        const activeTabs = [
          ...BUILTIN_TABS_META.filter((m) => m.tier === 'core' || enabledTabs.has(m.id)).map((m) => ({
            id: m.id,
            label: m.label,
          })),
          ...(customRes.tabs || []).map((t) => {
            customTabLabels[t.id] = t.label;
            return { id: t.id, label: t.label };
          }),
        ];
        const baselineDelta = computeBaselineDelta(ctx, cache, {
          gitAvailable: changes.isGitRepo,
          fallbackSinceMs: lastSeenAt ? Date.parse(lastSeenAt) : undefined,
          customTabLabels,
        });
        const openItems = buildInboxBuckets(cache.ledger, cache.items)
          .forAgent.slice(0, 15)
          .map((it) => ({
            uid: it.uid,
            section: it.section,
            key: it.section === 'capture_annotation' ? (it.captureRel || it.key) : it.key,
            title: it.title,
            tabId: it.tabId,
            note: it.note || '',
            ...(it.annotation?.id ? { annotationId: it.annotation.id } : {}),
            ...(it.customTabId ? { customTabId: it.customTabId } : {}),
            ...(it.replies?.length ? { latestReply: it.replies[it.replies.length - 1].text } : {}),
          }));
        decisionTriage = await getDecisionTriageOverviewState(ctx, cache, {
          baselineDelta,
          recentCommits,
          studioDrift,
          openItems,
          activeTabs,
        });
      }
    } catch {
      decisionTriage = null;
    }
    return {
      mode: 'offline-disk',
      sidecarUrl: this.apiUrl,
      active: true,
      config: ctx.config,
      changes,
      sinceCheckIn,
      studioDrift,
      ...(decisionTriage ? { decisionTriage } : {}),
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

  getCurrentGameDir(): string | null {
    return this.preferredGameDir;
  }

  async switchProject(gameDir: string) {
    const targetDir = path.resolve(gameDir);
    const res = await this.fetchSidecar<{ config: StudioConfig; projects: ProjectsListPayload }>(
      '/api/projects/switch',
      { method: 'POST', body: JSON.stringify({ gameDir: targetDir }) }
    );
    if (res.online) {
      this.preferredGameDir = targetDir;
      return res.data;
    }
    const ctx = loadStudioContextForDir(targetDir);
    this.preferredGameDir = targetDir;
    return { config: ctx.config, projects: discoverProjects(ctx.gameDir) };
  }

  async getOpenReviewQueue(
    section = 'all',
    opts: { includeReReview?: boolean; gameDir?: string } = {}
  ): Promise<OpenReviewQueueResult> {
    const overrideDir = opts.gameDir?.trim() ? path.resolve(opts.gameDir.trim()) : undefined;
    if (await this.ensureProjectSynced()) {
      const inc = opts.includeReReview ? '&includeReReview=1' : '';
      const res = await this.fetchSidecar<OpenReviewQueueResult>(
        `/api/ledger/open-queue?section=${encodeURIComponent(section)}${inc}`,
        undefined,
        15_000,
        overrideDir
      );
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx(overrideDir);
    const queue = buildOpenReviewQueue(readLedgerSync(ctx.ledgerPath), section, {
      includeReReview: opts.includeReReview,
    });
    return { ...queue, project: projectMeta(ctx) };
  }

  async listCaptures(): Promise<CaptureGalleryItem[]> {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ captures: CaptureGalleryItem[] }>('/api/captures');
      if (res.online) return res.data.captures;
    }
    const ctx = this.getOfflineCtx();
    return listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath));
  }

  async listViewpoints(): Promise<CaptureViewpoint[]> {
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{ viewpoints: CaptureViewpoint[] }>('/api/captures/viewpoints');
      if (res.online) return res.data.viewpoints;
    }
    return listCaptureViewpoints(this.getOfflineCtx());
  }

  async readCapturePngBase64(kind: 'full' | 'crop' | 'ref', rel: string) {
    const cleanRel =
      kind === 'crop' && !rel.startsWith('_crops/') && !rel.includes('/')
        ? `_crops/${rel}`
        : kind === 'ref' && !rel.startsWith('_refs/') && !rel.includes('/')
          ? `_refs/${rel}`
          : rel;
    if (await this.ensureProjectSynced()) {
      try {
        const resp = await fetch(
          `${this.apiUrl}/api/files/capture/${cleanRel.split('/').map(encodeURIComponent).join('/')}`,
          {
            headers: this.preferredGameDir ? { 'X-Mise-Game-Dir': this.preferredGameDir } : undefined,
            signal: AbortSignal.timeout(10000),
          }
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

  async markAddressed(payload: MarkAddressedPayload & { gameDir?: string }) {
    const { gameDir, ...ledgerPayload } = payload;
    const overrideDir = gameDir?.trim() ? path.resolve(gameDir.trim()) : undefined;
    if (await this.ensureProjectSynced()) {
      const res = await this.fetchSidecar<{
        updated: Record<string, unknown>;
        project?: { project: string; title: string; gameDir: string };
      }>(
        '/api/ledger/agent-addressed',
        { method: 'POST', body: JSON.stringify(ledgerPayload) },
        15_000,
        overrideDir
      );
      if (res.online) return res.data;
    }
    const ctx = this.getOfflineCtx(overrideDir);
    const resolvedCommit =
      ledgerPayload.resolvedCommit || (await resolveAddressedCommit(ctx.gameDir, ledgerPayload.commit));
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    const { updated } = markLedgerItemAddressed(ctx, cache, {
      ...ledgerPayload,
      ...(resolvedCommit ? { resolvedCommit } : {}),
    });
    return { updated, project: projectMeta(ctx) };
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
    viewpoint?: string;
    camera?: {
      x?: number;
      y?: number;
      zoom?: number;
      follow_player?: boolean;
      position?: [number, number, number];
      target?: [number, number, number];
      fov?: number;
    };
  }) {
    if (!(await this.ensureProjectSynced())) {
      this.requireSidecarOnlineError('capture_snap');
    }
    if (opts.viewpoint && !opts.camera) {
      const res = await this.fetchSidecar<{ ok: boolean; results?: Array<{ ok: boolean; rel?: string; error?: string }> }>(
        '/api/captures/viewpoints/snap',
        { method: 'POST', body: JSON.stringify({ id: opts.viewpoint }) }
      );
      if (res.online) {
        const first = res.data.results?.[0];
        return first ? { ok: first.ok, rel: first.rel, error: first.error } : { ok: false, error: 'Viewpoint not found' };
      }
      this.requireSidecarOnlineError('capture_snap');
    }
    if (opts.camera) {
      const tele = await this.liveRpc('mise/teleport_camera', {
        ...opts.camera,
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
