import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildMcpToolActivityInput,
  detectSuggestedLabs,
  ProjectActivityStore,
  sectionToTabId,
} from './activity.ts';
import { canonicalPath, expandTilde, pathsEqual, withKeyedLock, writeFileAtomic } from './atomicFs.ts';
import { callBevyRemote } from './bevyProxy.ts';
import { buildBrowserBridgeScript } from './browserBridge.ts';
import { probeToolchainsAsync } from './toolchains.ts';
import { serveStaticUiRequest } from './staticUi.ts';
import { SseClientHub } from './sseWatcher.ts';
import { focusOrOpenGodotEditor } from './godotEditor.ts';
import { scaffoldGodotBridgeForContext } from './godotTemplates.ts';
import { discoverGodotTscnScenes } from './godotTscn.ts';
import { scaffoldUnityScriptsForContext } from './unityTemplates.ts';
import {
  archiveCapture,
  archiveCaptureSession,
  bulkArchiveCaptures,
  bulkDeleteCaptures,
  maybeAutoArchiveCapture,
  moveCapturesToSession,
  CaptureWatcher,
  clearActiveCaptureSession,
  countArchivedSessions,
  deleteCaptureBundle,
  deleteCaptureViewpoint,
  ExternalCaptureFolderWatcher,
  getActiveCaptureSession,
  ingestPlaytestCapture,
  ingestPlaytestMedia,
  listCaptureViewpoints,
  listRichCaptures,
  removeCropPngSafe,
  removeReferencePngSafe,
  saveCropPng,
  saveOverviewPng,
  saveReferencePng,
  snapLiveCapture,
  startCaptureSession,
  summarizeCaptureSessions,
  upsertCaptureViewpoint,
} from './captures.ts';
import {
  buildSinceCheckInSummary,
  classifyFileTarget,
  getChangesSummary,
  getRecentGitCommits,
  isGitWorkingTreeClean,
  resolveAddressedCommit,
  resolveGitCommitRef,
} from './changes.ts';
import { detectStudioDrift } from './studioDrift.ts';
import { runAllowlistedCommand } from './commands.ts';
import { BUILTIN_TABS_META, MISE_MAKER_VERSION } from '../src/shared/capabilities.ts';
import { buildInboxBuckets, countOpenCaptureIssues, isArchivedCaptureRel } from '../src/shared/reviewQueue.ts';
import {
  buildJumpRpcParams,
  encodeVerifyTargetParam,
  resolveEffectiveVerifyTarget,
  resolveJumpDispatchMethod,
  sanitizeLiveCheckpoints,
  validateVerifyTargetInput,
} from '../src/shared/verifyTarget.ts';
import type { LiveCheckpointDescriptor, VerifyTarget } from '../src/shared/types.ts';
import {
  captureBaseline,
  computeBaselineDelta,
} from './decisionBaseline.ts';
import {
  GeminiDecisionsTransport,
  testDecisionConnection,
} from './decisionClient.ts';
import {
  type DecisionOpenItemRef,
  type DecisionTabRef,
} from './decisionPacket.ts';
import {
  getPublicDecisionSettings,
  readStoredDecisionSettings,
  resolveDecisionApiKey,
  updateDecisionSettings,
  type DecisionSettingsPatch,
} from './decisionSettings.ts';
import {
  getPublicVoiceSettings,
  updateVoiceSettings,
  type VoiceSettingsPatch,
} from './voiceSettings.ts';
import { MAX_VOICE_AUDIO_BYTES, transcribeAudioBuffer } from './voiceTranscribe.ts';
import {
  cancelAutoDecisionTriage,
  getDecisionTriageOverviewState,
  isAutoDecisionTriagePending,
  recordDecisionEditActivity,
  runDecisionTriage,
  scheduleAutoDecisionTriage,
} from './decisionTriage.ts';
import type { StudioDiagnosticsSnapshot } from '../src/shared/feedback.ts';
import type { ReviewLedger } from '../src/shared/types.ts';
import {
  DEFAULT_CAPTURE_CONFIG,
  getApiPort,
  loadStudioContextForDir,
  type ResolvedStudioContext,
  STUDIO_ROOT,
  TOOL_ROOT,
  tryLoadStudioContext,
  updateAssetsIgnoreAtomic,
  updateCaptureConfigAtomic,
  updateTabsConfigAtomic,
} from './config.ts';
import {
  clearCustomTabRuntimeError,
  clearCustomTabsCachesForGameDir,
  CustomTabsWatcher,
  getCompiledCustomTabBundle,
  listCustomTabs,
  reportCustomTabRuntimeError,
  runCustomTabMcpSummary,
} from './customTabs.ts';
import { resolveDataFieldContext } from './dataFields.ts';
import { InProcessSidecarBackend } from './mcpBackend.ts';
import { getPinnedMcpGameDir, runWithMcpProjectScope } from './mcpContext.ts';
import { createMiseMcpServer } from './mcpServer.ts';
import {
  DesignDocsWatcher,
  readDesignWorkspacePayload,
  resetDesignRubric,
  updateAuditSuggestion,
  writeDesignRubricAtomic,
  writeGddAtomic,
} from './designAudit.ts';
import { resolveSafeFile, streamFileWithRange } from './files.ts';
import {
  ALLOWED_LIVE_RPC_PREFIXES,
  applyBaselineSecurityHeaders,
  applyLocalhostCors,
  assertJsonContentTypeIfBody,
  isAllowedLiveRpcMethod,
  resolveContainedPath,
  validateLoopbackRequest,
} from './security.ts';
import {
  deleteSimulationRun,
  listSimulationRuns,
  readSimulationRun,
  SimulationsWatcher,
} from './simulations.ts';
import {
  auditAssetBudgets,
  deletePerfRun,
  listPerfRuns,
  LivePerfBuffer,
  PerfWatcher,
  readPerfRun,
  sampleProcessPerf,
} from './perf.ts';
import {
  listAllTuningFiles,
  listDataFiles,
  readSchemaFile,
  readTuningFile,
  writeSchemaFile,
  writeTuningFile,
} from './gameData.ts';
import { GameProcessManager } from './gameProcess.ts';
import {
  readNarrativeFileLayout,
  writeNarrativeFileLayout,
} from './narrativeLayout.ts';
import { classifyModality, matchesAssetIgnore, scanLocalAssetLibrary } from './nodeAssetScanner.ts';
import {
  readPipelinePayload,
  readProvenancePayload,
  writePipelineConfigAtomic,
} from './pipeline.ts';
import { focusOrOpenUnityEditor } from './unityEditor.ts';
import { collectProjectInfo } from './projectInfo.ts';
import {
  attachExistingProject,
  browseFilesystem,
  createNewProject,
  discoverProjects,
  getProjectSetupPrompt,
  inspectExistingProject,
  pickDirectory,
  pickFile,
  recordProjectOpened,
  rememberDefaultLocalLibraryPath,
  removeProjectFromConsole,
  resetBundledDemo,
  setProjectsHideDemos,
} from './projects.ts';
import type {
  AttachProjectRequest,
  CaptureMeta,
  CreateProjectRequest,
  ProjectsListPayload,
  RemoveProjectRequest,
  RemoveProjectResponse,
  ResetDemoRequest,
  ResetDemoResponse,
  StudioConfig,
} from '../src/shared/types.ts';
import {
  AssetReplaceHttpError,
  replaceAssetFile,
  undoReplaceAssetFile,
} from './assetReplace.ts';
import type { ReplaceAssetPayload } from '../src/shared/types.ts';
import {
  addLedgerItemReply,
  batchUpdateAssetStatus,
  buildOpenReviewQueue,
  bulkUpdateCaptureStatus,
  deleteCaptureAnnotation,
  deleteGeneralNote,
  deleteLedgerItemReply,
  deleteLevelPin,
  dismissLedgerQueueItem,
  ensureFreshAssetsCache,
  getSystemCapabilities,
  getWaveform,
  listAssetGroups,
  manageAssetGroups,
  type AddLedgerItemReplyPayload,
  type DeleteLedgerItemReplyPayload,
  type DismissQueueItemPayload,
  type LedgerStateCache,
  type ManageAssetGroupsPayload,
  type PromoteAssetOptionPayload,
  type ProposeAssetOptionsPayload,
  promoteAssetOption,
  proposeAssetOptions,
  type MarkAddressedPayload,
  markLedgerItemAddressed,
  readLedgerSync,
  renameSectionReviewKey,
  rescanAssets,
  restoreCaptureState,
  restoreGeneralNoteState,
  setCaptureOverviewImage,
  updateAssetVerdict,
  updateCaptureReview,
  updateCustomSectionVerdict,
  updateGeneralFeedback,
  updateLevelGeneralFeedback,
  updateQueuePreferences,
  updateSectionVerdict,
  updateToolFeedback,
  upsertCaptureAnnotation,
  upsertGeneralNote,
  upsertLevelPin,
} from './ledger.ts';

const apiPort = getApiPort();
const studioDistDir = path.join(STUDIO_ROOT, 'dist');
const serveStaticUi =
  (process.env.MISE_MAKER_SERVE_STATIC === '1' || process.argv.includes('--serve-static')) &&
  fs.existsSync(path.join(studioDistDir, 'index.html'));
let ctx: ResolvedStudioContext | null = tryLoadStudioContext();
const gameLogSse = new SseClientHub();
const ledgerSse = new SseClientHub();
const sceneSse = new SseClientHub();

function broadcastGameLogUpdate(summary: { errorCount: number; warnCount: number; lastId: number }) {
  const payload = `data: ${JSON.stringify({ type: 'logs_updated', ...summary, ts: Date.now() })}\n\n`;
  gameLogSse.broadcastRaw(payload);
  // Multiplex onto existing /api/ledger/events SSE stream so browsers never hit HTTP/1.1 6-socket limits
  ledgerSse.broadcastRaw(payload);
}
function createGameProcess(nextCtx: ResolvedStudioContext): GameProcessManager {
  return new GameProcessManager(nextCtx, {
    onLogsChanged: (summary) => broadcastGameLogUpdate(summary),
  });
}

let gameProc: GameProcessManager | null = ctx ? createGameProcess(ctx) : null;
const captureWatcher = new CaptureWatcher(ctx);
const externalCaptureWatcher = new ExternalCaptureFolderWatcher(ctx, {
  onIngested: (targetCtx, ingested) => {
    captureWatcher.broadcast({ type: 'added_or_updated', rel: ingested.rel, ts: Date.now() });
    activityStore.record(targetCtx.gameDir, {
      kind: 'capture_added',
      actor: { kind: 'system', name: 'Watch Folder' },
      title: `Auto-imported ${path.basename(ingested.rel)}`,
      detail: ingested.mediaType === 'video' ? 'Video clip from watched folder' : 'Screenshot from watched folder',
      tabId: 'captures',
      targetKey: ingested.rel,
      status: 'ok',
    });
  },
});
const customTabsWatcher = new CustomTabsWatcher(ctx, () => {
  mcpServer.broadcastNotification('notifications/resources/list_changed');
});
const designDocsWatcher = new DesignDocsWatcher(ctx);
const simulationsWatcher = new SimulationsWatcher(ctx);
const perfWatcher = new PerfWatcher(ctx);
const activityStore = new ProjectActivityStore();
const livePerfBuffer = new LivePerfBuffer((payload) => perfWatcher.broadcast(payload));
if (ctx) {
  livePerfBuffer.setActiveProject(ctx.config.project);
}
function createEmptyCache(ledger: ReviewLedger): LedgerStateCache {
  return {
    ledger,
    items: [],
    waveformCache: new Map(),
  };
}
let startupLedger: ReviewLedger;
try {
  startupLedger = ctx ? readLedgerSync(ctx.ledgerPath) : readLedgerSync('');
} catch (err) {
  console.warn(
    '[sidecar] warning: corrupt review_ledger.json on startup; refusing to crash or overwrite:',
    err instanceof Error ? err.message : err
  );
  startupLedger = readLedgerSync('');
}
let cache: LedgerStateCache = createEmptyCache(startupLedger);
const backgroundCaches = new Map<string, LedgerStateCache>();
const MAX_BACKGROUND_CACHES = 16;

function normalizeDirKey(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function resolveValidatedBackgroundProject(rawGameDir: string): {
  ctx: ResolvedStudioContext;
  cache: LedgerStateCache;
} {
  const clean = String(rawGameDir || '').trim();
  if (!clean || clean.includes('\0')) {
    throw Object.assign(new Error('Invalid X-Mise-Game-Dir header'), { statusCode: 400 });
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
  const canon = fs.realpathSync(resolved);
  const bgCtx = loadStudioContextForDir(canon, apiPort);
  const key = normalizeDirKey(bgCtx.gameDir);
  let bgCache = backgroundCaches.get(key);
  if (bgCache) {
    backgroundCaches.delete(key);
    backgroundCaches.set(key, bgCache);
    bgCache.ledger = readLedgerSync(bgCtx.ledgerPath);
  } else {
    bgCache = {
      ledger: readLedgerSync(bgCtx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    backgroundCaches.set(key, bgCache);
    while (backgroundCaches.size > MAX_BACKGROUND_CACHES) {
      const oldest = backgroundCaches.keys().next().value;
      if (oldest === undefined) break;
      backgroundCaches.delete(oldest);
    }
  }
  return { ctx: bgCtx, cache: bgCache };
}

function extractRequestedGameDir(req: http.IncomingMessage, url: URL): string | null {
  const rawHeader = req.headers['x-mise-game-dir'];
  const headerVal = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim() || '';
  if (headerVal) return headerVal;
  const queryVal = url.searchParams.get('gameDir')?.trim() || '';
  return queryVal || null;
}

function isBackgroundSafeRoute(method: string, pathname: string): boolean {
  if (method === 'GET') {
    if (
      pathname === '/api/custom-tabs' ||
      pathname === '/api/ledger' ||
      pathname === '/api/ledger/open-queue' ||
      pathname === '/api/assets/groups' ||
      pathname === '/api/captures' ||
      pathname === '/api/design' ||
      pathname === '/api/simulations' ||
      pathname === '/api/perf' ||
      pathname === '/api/perf/budgets' ||
      pathname === '/api/pipeline' ||
      pathname === '/api/pipeline/provenance' ||
      pathname === '/api/data/all' ||
      pathname === '/api/data/file' ||
      pathname === '/api/changes' ||
      pathname === '/api/project/setup-prompt'
    ) {
      return true;
    }
    if (pathname.startsWith('/api/custom-tabs/') && pathname.endsWith('/mcp-summary')) return true;
    if (pathname.startsWith('/api/files/')) return true;
    if (pathname.startsWith('/api/simulations/') && pathname !== '/api/simulations/events') return true;
    if (
      pathname.startsWith('/api/perf/') &&
      pathname !== '/api/perf/events' &&
      pathname !== '/api/perf/live' &&
      pathname !== '/api/perf/process'
    ) {
      return true;
    }
    return false;
  }
  if (method === 'POST') {
    return (
      pathname === '/api/ledger/agent-addressed' ||
      pathname === '/api/assets/groups' ||
      pathname === '/api/assets/propose-options'
    );
  }
  if (method === 'PUT') {
    return pathname === '/api/data/file';
  }
  return false;
}

const prevQueueTotalByGameDir = new Map<string, number>();

const NON_REVIEW_BROADCAST_REASONS = new Set([
  'project_switched',
  'demo_reset',
  'decision_triage_updated',
  'queue_preferences',
  'assets_changed',
]);

function checkAndCaptureQueueClearedBaseline(reason: string): void {
  if (!ctx || NON_REVIEW_BROADCAST_REASONS.has(reason)) return;
  try {
    const key = path.resolve(ctx.gameDir);
    const inbox = buildInboxBuckets(cache.ledger, cache.items);
    const total = inbox.reVerify.length + inbox.forAgent.length;
    const prev = prevQueueTotalByGameDir.get(key);
    prevQueueTotalByGameDir.set(key, total);
    if (prev !== undefined && prev > 0 && total === 0) {
      captureBaseline(ctx, cache, 'queue_cleared');
    }
  } catch {
    // Non-fatal: never interrupt ledger broadcast
  }
}

function buildDecisionOpenItems(ledger: ReviewLedger, items: LedgerStateCache['items']): DecisionOpenItemRef[] {
  const inbox = buildInboxBuckets(ledger, items);
  return inbox.forAgent.slice(0, 15).map((it) => ({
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
}

function buildDecisionActiveTabs(
  activeCtx: ResolvedStudioContext,
  customTabs?: Array<{ id: string; label: string }> | null
): DecisionTabRef[] {
  const enabled = new Set(activeCtx.config.tabs || []);
  const tabs: DecisionTabRef[] = [];
  for (const meta of BUILTIN_TABS_META) {
    if (meta.tier === 'core' || enabled.has(meta.id)) {
      tabs.push({ id: meta.id, label: meta.label });
    }
  }
  for (const ct of customTabs || []) {
    tabs.push({ id: ct.id, label: ct.label });
  }
  return tabs;
}

async function buildDecisionTriageInputs(
  activeCtx: ResolvedStudioContext,
  activeCache: LedgerStateCache,
  lastSeenAt: string | null,
  recentCommits?: Awaited<ReturnType<typeof getRecentGitCommits>>,
  studioDrift?: ReturnType<typeof detectStudioDrift>,
  customTabs?: Array<{ id: string; label: string }> | null
) {
  const gitAvailable = fs.existsSync(path.join(activeCtx.gameDir, '.git'));
  const fallbackSinceMs = lastSeenAt ? Date.parse(lastSeenAt) : NaN;
  const customTabLabels: Record<string, string> = {};
  for (const ct of customTabs || []) {
    if (ct.id && ct.label) customTabLabels[ct.id] = ct.label;
  }
  const baselineDelta = computeBaselineDelta(activeCtx, activeCache, {
    fallbackSinceMs: Number.isFinite(fallbackSinceMs) ? fallbackSinceMs : null,
    gitAvailable,
    customTabLabels,
  });
  return {
    baselineDelta,
    recentCommits,
    studioDrift,
    openItems: buildDecisionOpenItems(activeCache.ledger, activeCache.items),
    activeTabs: buildDecisionActiveTabs(activeCtx, customTabs),
  };
}

const lastObservedHeadShaByGameDir = new Map<string, string>();

async function collectDecisionTriageInputs(
  activeCtx: ResolvedStudioContext,
  targetCache: LedgerStateCache
) {
  await ensureFreshAssetsCache(activeCtx, targetCache);
  const lastSeenAt = activityStore.getLastSeenAt(activeCtx.gameDir);
  const [changes, recentCommits, customTabsRes] = await Promise.all([
    getChangesSummary(activeCtx, targetCache),
    getRecentGitCommits(activeCtx.gameDir, 25, lastSeenAt, {
      assetsDir: activeCtx.config.assetsDir,
      dataDir: activeCtx.config.dataDir,
      stagingDir: activeCtx.config.stagingDir,
      assetsIgnore: activeCtx.config.assetsIgnore,
    }),
    listCustomTabs(activeCtx).catch(() => null),
  ]);
  const activity = activityStore.list(activeCtx.gameDir, 40);
  const sinceCheckIn = buildSinceCheckInSummary(
    activeCtx,
    targetCache,
    changes,
    recentCommits,
    lastSeenAt,
    activity
  );
  const customTabDataFiles = Array.from(
    new Set(
      (customTabsRes?.tabs || []).flatMap((t) => [
        ...(t.mcp?.dataFiles || []),
        ...(t.inferredDataFiles || []),
      ])
    )
  );
  const studioDrift = detectStudioDrift(activeCtx, targetCache, {
    sinceCheckIn,
    recentCommits,
    activity,
    customTabDataFiles,
    hasCustomTabs: (customTabsRes?.tabs.length || 0) > 0,
  });
  return buildDecisionTriageInputs(
    activeCtx,
    targetCache,
    lastSeenAt,
    recentCommits,
    studioDrift,
    customTabsRes?.tabs.map((t) => ({ id: t.id, label: t.label })) || null
  );
}

function scheduleAutoTriageForActiveProject(
  activeCtx: ResolvedStudioContext,
  targetCache: LedgerStateCache,
  reason: 'agent_finished' | 'idle_settle',
  hints?: { currentFingerprint?: string; latestFileMtimeMs?: number }
): void {
  const s = readStoredDecisionSettings();
  if (s.mode !== 'auto') return;
  if (!resolveDecisionApiKey(process.env, s).apiKey) return;
  scheduleAutoDecisionTriage(
    activeCtx,
    targetCache,
    async () => {
      if (ctx?.gameDir !== activeCtx.gameDir) return null;
      const fresh = await collectDecisionTriageInputs(activeCtx, cache);
      const st = await getDecisionTriageOverviewState(activeCtx, cache, fresh);
      if (!st.stale || !st.apiKeyConfigured || st.baseline.totalChangedFiles === 0) return null;
      return { ...fresh, currentFingerprint: st.currentFingerprint };
    },
    {
      reason,
      ...hints,
      onComplete: () => broadcastLedgerUpdate('decision_triage_updated'),
    }
  );
}

function broadcastLedgerUpdate(reason = 'updated', extra?: Record<string, unknown>) {
  checkAndCaptureQueueClearedBaseline(reason);
  ledgerSse.broadcast({ type: reason, ...(extra || {}), ts: Date.now() });
}
function broadcastProjectQueueUpdated(gameDir: string) {
  ledgerSse.broadcast({ type: 'project_queue_updated', gameDir, ts: Date.now() });
}
function broadcastSceneEvent(event: Record<string, unknown>) {
  sceneSse.broadcast({ ...event, ts: event.ts ?? Date.now() });
}

// Lightweight data/ watcher for external-edit conflict detection in Tuning, Narrative & World/Scene
const recentStudioDataWrites = new Map<string, number>();
let dataDirWatcher: fs.FSWatcher | null = null;
const dataChangeTimers = new Map<string, NodeJS.Timeout>();

function markStudioDataWrite(relPath: string): void {
  const now = Date.now();
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  recentStudioDataWrites.set(norm, now);
  // Prune stale entries older than 10s so map stays bounded
  if (recentStudioDataWrites.size > 64) {
    for (const [k, ts] of recentStudioDataWrites) {
      if (now - ts > 10_000) recentStudioDataWrites.delete(k);
    }
  }
}

function rebindDataDirWatcher(nextCtx: ResolvedStudioContext | null): void {
  recentStudioDataWrites.clear();
  for (const t of dataChangeTimers.values()) clearTimeout(t);
  dataChangeTimers.clear();
  try {
    dataDirWatcher?.close();
  } catch {
    // ignore
  }
  dataDirWatcher = null;
  if (!nextCtx || !fs.existsSync(nextCtx.dataDir)) return;
  const handleChange = (_event: string, fileName: string | Buffer | null) => {
    if (!fileName) return;
    const rel = String(fileName).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.startsWith('.') || rel.endsWith('.tmp') || rel.endsWith('.meta') || /(?:^|\/)_meshes(?:\/|$)/i.test(rel)) {
      return;
    }
    const lastStudioWrite = recentStudioDataWrites.get(rel);
    if (lastStudioWrite && Date.now() - lastStudioWrite < 750) return;
    recordDecisionEditActivity(nextCtx.gameDir);
    const prev = dataChangeTimers.get(rel);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      dataChangeTimers.delete(rel);
      broadcastSceneEvent({ type: 'external_file_changed', path: rel, ts: Date.now() });
      if (nextCtx) {
        const target = classifyFileTarget(`data/${rel}`);
        activityStore.record(nextCtx.gameDir, {
          kind: 'file_changed',
          actor: { kind: 'agent', name: 'File watcher' },
          title: `Modified data/${rel}`,
          detail: target.tabId === 'levels' ? 'Scene file edited on disk' : 'Data file edited on disk',
          tabId: target.tabId || 'tuning',
          targetKey: target.targetKey || rel,
        });
      }
    }, 220);
    timer.unref?.();
    dataChangeTimers.set(rel, timer);
  };
  try {
    dataDirWatcher = fs.watch(nextCtx.dataDir, { persistent: false, recursive: true }, handleChange);
  } catch {
    try {
      dataDirWatcher = fs.watch(nextCtx.dataDir, { persistent: false }, handleChange);
    } catch {
      // ignore watcher unavailability
    }
  }
  dataDirWatcher?.on('error', () => {
    try {
      dataDirWatcher?.close();
    } catch {
      // ignore
    }
    dataDirWatcher = null;
  });
}
rebindDataDirWatcher(ctx);

// Live Godot .tscn watcher so saving a scene inside Godot Editor refreshes World & Scene live
let godotScenesWatcher: fs.FSWatcher | null = null;
const godotTscnChangeTimers = new Map<string, NodeJS.Timeout>();

function rebindGodotScenesWatcher(nextCtx: ResolvedStudioContext | null): void {
  for (const t of godotTscnChangeTimers.values()) clearTimeout(t);
  godotTscnChangeTimers.clear();
  try {
    godotScenesWatcher?.close();
  } catch {
    // ignore
  }
  godotScenesWatcher = null;
  if (!nextCtx) return;
  const isGodot =
    nextCtx.config.engine === 'godot' || fs.existsSync(path.join(nextCtx.gameDir, 'project.godot'));
  if (!isGodot) return;
  const scenesDir = path.join(nextCtx.gameDir, 'scenes');
  const watchRoot = fs.existsSync(scenesDir) ? scenesDir : nextCtx.gameDir;
  const baseRel = watchRoot === scenesDir ? 'scenes/' : '';
  const handleChange = (_event: string, fileName: string | Buffer | null) => {
    if (!fileName) return;
    const rawRel = String(fileName).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rawRel.toLowerCase().endsWith('.tscn') || rawRel.startsWith('.godot/')) return;
    recordDecisionEditActivity(nextCtx.gameDir);
    const rel = `${baseRel}${rawRel}`;
    const prev = godotTscnChangeTimers.get(rel);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      godotTscnChangeTimers.delete(rel);
      broadcastSceneEvent({ type: 'external_file_changed', path: rel, engine: 'godot', ts: Date.now() });
    }, 250);
    timer.unref?.();
    godotTscnChangeTimers.set(rel, timer);
  };
  try {
    godotScenesWatcher = fs.watch(watchRoot, { persistent: false, recursive: true }, handleChange);
  } catch {
    try {
      godotScenesWatcher = fs.watch(watchRoot, { persistent: false }, handleChange);
    } catch {
      // ignore watcher unavailability
    }
  }
  godotScenesWatcher?.on('error', () => {
    try {
      godotScenesWatcher?.close();
    } catch {
      // ignore
    }
    godotScenesWatcher = null;
  });
}
rebindGodotScenesWatcher(ctx);

// Live assets/ watcher so external/agent asset additions and hash changes auto-rescan without manual reload
const recentStudioAssetWrites = new Map<string, number>();
let assetsDirWatcher: fs.FSWatcher | null = null;
let assetsRescanTimer: NodeJS.Timeout | null = null;
const pendingAssetRelChanges = new Set<string>();

function markStudioAssetWrite(relPath?: string): void {
  const now = Date.now();
  const key = relPath
    ? relPath.replace(/\\/g, '/').replace(/^assets\//i, '').replace(/^\/+/, '')
    : '__all__';
  recentStudioAssetWrites.set(key, now);
  if (recentStudioAssetWrites.size > 64) {
    for (const [k, ts] of recentStudioAssetWrites) {
      if (now - ts > 10_000) recentStudioAssetWrites.delete(k);
    }
  }
}

function isRecentStudioAssetWrite(rel: string): boolean {
  const now = Date.now();
  const allTs = recentStudioAssetWrites.get('__all__');
  if (allTs && now - allTs < 900) return true;
  const specific = recentStudioAssetWrites.get(rel);
  return Boolean(specific && now - specific < 900);
}

function rebindAssetsDirWatcher(nextCtx: ResolvedStudioContext | null): void {
  recentStudioAssetWrites.clear();
  pendingAssetRelChanges.clear();
  if (assetsRescanTimer) {
    clearTimeout(assetsRescanTimer);
    assetsRescanTimer = null;
  }
  try {
    assetsDirWatcher?.close();
  } catch {
    // ignore
  }
  assetsDirWatcher = null;
  if (!nextCtx || !fs.existsSync(nextCtx.assetsDir)) return;

  const watchedCtx = nextCtx;
  const handleAssetChange = (_event: string, fileName: string | Buffer | null) => {
    const rel = fileName ? String(fileName).replace(/\\/g, '/').replace(/^\/+/, '') : '';
    if (rel) {
      if (
        rel.startsWith('.') ||
        rel.endsWith('.tmp') ||
        rel.endsWith('.meta') ||
        rel.endsWith('.import') ||
        rel.endsWith('.uid') ||
        /(?:^|\/)(?:_staging|_meshes|\.godot|\.git|node_modules)(?:\/|$)/i.test(rel)
      ) {
        return;
      }
      if (matchesAssetIgnore(rel, watchedCtx.config.assetsIgnore, false)) {
        return;
      }
      // If a known file extension is present, ignore non-asset docs like provenance.json / CREDITS.md
      const ext = path.extname(rel).toLowerCase();
      if (ext && !classifyModality(ext)) {
        return;
      }
      if (isRecentStudioAssetWrite(rel)) return;
      recordDecisionEditActivity(watchedCtx.gameDir);
      pendingAssetRelChanges.add(rel);
    } else if (isRecentStudioAssetWrite('')) {
      return;
    } else {
      recordDecisionEditActivity(watchedCtx.gameDir);
    }

    if (assetsRescanTimer) clearTimeout(assetsRescanTimer);
    assetsRescanTimer = setTimeout(() => {
      assetsRescanTimer = null;
      const touched = Array.from(pendingAssetRelChanges);
      pendingAssetRelChanges.clear();
      if (ctx?.gameDir !== watchedCtx.gameDir) return;
      void rescanAssets(watchedCtx, cache)
        .then((out) => {
          if (ctx?.gameDir !== watchedCtx.gameDir) return;
          broadcastLedgerUpdate('assets_changed', {
            count: touched.length,
            total: out.items.length,
          });
          if (touched.length > 0) {
            const firstRel = touched[0];
            activityStore.record(watchedCtx.gameDir, {
              kind: 'file_changed',
              actor: { kind: 'agent', name: 'File watcher' },
              title:
                touched.length === 1
                  ? `Asset updated: ${firstRel}`
                  : `${touched.length} assets updated on disk`,
              detail:
                touched.length === 1
                  ? 'Auto-rescanned assets/ and refreshed review status'
                  : `${touched.slice(0, 3).join(', ')}${touched.length > 3 ? ` (+${touched.length - 3} more)` : ''}`,
              tabId: 'assets',
              ...(touched.length === 1 ? { targetKey: `assets/${firstRel}` } : {}),
            });
          }
        })
        .catch(() => {
          // ignore transient scan errors during rapid external writes
        });
    }, 500);
    assetsRescanTimer.unref?.();
  };

  try {
    assetsDirWatcher = fs.watch(watchedCtx.assetsDir, { persistent: false, recursive: true }, handleAssetChange);
  } catch {
    try {
      assetsDirWatcher = fs.watch(watchedCtx.assetsDir, { persistent: false }, handleAssetChange);
    } catch {
      // ignore watcher unavailability
    }
  }
  assetsDirWatcher?.on('error', () => {
    try {
      assetsDirWatcher?.close();
    } catch {
      // ignore
    }
    assetsDirWatcher = null;
  });
}
rebindAssetsDirWatcher(ctx);

type WebCaptureWaiterEntry = {
  resolve: (result: { ok: true; rel: string; meta: CaptureMeta | null }) => void;
  cancel: (reason: string) => void;
};
const pendingWebCaptureWaiters: WebCaptureWaiterEntry[] = [];

function clearPendingWebCaptureWaiters(reason: string): void {
  if (pendingWebCaptureWaiters.length === 0) return;
  const waiters = pendingWebCaptureWaiters.splice(0, pendingWebCaptureWaiters.length);
  for (const w of waiters) {
    try {
      w.cancel(reason);
    } catch {
      // ignore waiter errors
    }
  }
}

function notifyWebCaptureIngested(result: { ok: true; rel: string; meta: CaptureMeta | null }) {
  if (pendingWebCaptureWaiters.length === 0) return;
  const waiters = pendingWebCaptureWaiters.splice(0, pendingWebCaptureWaiters.length);
  for (const w of waiters) {
    try {
      w.resolve(result);
    } catch {
      // ignore waiter errors
    }
  }
}

interface PendingLiveCommand {
  type: 'live_command';
  method: string;
  params: Record<string, unknown>;
  ts: number;
}
const pendingLiveCommands: PendingLiveCommand[] = [];
const PENDING_LIVE_CMD_TTL_MS = 8000;

function enqueueLiveCommand(method: string, params: Record<string, unknown>): void {
  const now = Date.now();
  while (pendingLiveCommands.length > 0 && now - pendingLiveCommands[0].ts > PENDING_LIVE_CMD_TTL_MS) {
    pendingLiveCommands.shift();
  }
  pendingLiveCommands.push({ type: 'live_command', method, params, ts: now });
  if (pendingLiveCommands.length > 16) pendingLiveCommands.shift();
}

function drainPendingLiveCommands(): PendingLiveCommand[] {
  const now = Date.now();
  const valid = pendingLiveCommands.filter((c) => now - c.ts <= PENDING_LIVE_CMD_TTL_MS);
  pendingLiveCommands.length = 0;
  return valid;
}

async function requestWebCaptureViaSse(params: {
  pause: boolean;
  namePrefix: string;
  includeUi?: boolean;
}): Promise<{ ok: boolean; rel?: string; meta?: CaptureMeta | null; error?: string } | null> {
  const hasPollingBridge = isSseLiveBridgeActive();
  if (sceneSse.size === 0 && !hasPollingBridge) return null;
  return new Promise((resolve) => {
    let settled = false;
    const entry: WebCaptureWaiterEntry = {
      resolve: (ingested) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: true, rel: ingested.rel, meta: ingested.meta });
      },
      cancel: (reason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: reason });
      },
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const idx = pendingWebCaptureWaiters.indexOf(entry);
      if (idx >= 0) pendingWebCaptureWaiters.splice(idx, 1);
      resolve({
        ok: false,
        error:
          'Timed out waiting for game bridge to upload capture. Ensure your game handles mise/snap_capture or press \\ in the game window.',
      });
    }, 5000);
    timer.unref?.();
    pendingWebCaptureWaiters.push(entry);
    const cmdParams = {
      pause: params.pause,
      namePrefix: params.namePrefix,
      includeUi: params.includeUi !== false,
    };
    enqueueLiveCommand('mise/snap_capture', cmdParams);
    broadcastSceneEvent({
      type: 'live_command',
      method: 'mise/snap_capture',
      params: cmdParams,
    });
  });
}

interface LiveGameBridgeState {
  engine: string;
  level_id: string;
  paused: boolean;
  show_gizmos: boolean;
  god_mode: boolean;
  capabilities: string[];
  checkpoints: LiveCheckpointDescriptor[];
  player?: {
    x: number;
    y: number;
    elevation: number;
    hp: number;
    max_hp: number;
    stamina: number;
    weapon: string;
    state: string;
  };
  camera: {
    x: number;
    y: number;
    zoom: number;
    width?: number;
    height?: number;
    position?: [number, number, number];
    target?: [number, number, number];
    rotation?: [number, number, number];
    fov?: number;
    aspect?: number;
    near?: number;
    far?: number;
  };
  updatedAt: number;
}

const LIVE_BRIDGE_TTL_MS = 12_000;
const PENDING_BOOT_JUMP_TTL_MS = 45_000;
let liveBridgeState: LiveGameBridgeState | null = null;
let pendingBootJump: { target: VerifyTarget; armedAt: number; gameDir: string; uid?: string; meta?: Record<string, unknown> } | null = null;
let lastJumpedReviewUid: string | null = null;

function isSseLiveBridgeActive(): boolean {
  if (!liveBridgeState) return false;
  return Date.now() - liveBridgeState.updatedAt <= LIVE_BRIDGE_TTL_MS;
}

function buildLiveBridgeSnapshot(): Record<string, unknown> | null {
  if (!isSseLiveBridgeActive() || !liveBridgeState) return null;
  return {
    level_id: liveBridgeState.level_id,
    engine: liveBridgeState.engine,
    transport: 'sse',
    capabilities: liveBridgeState.capabilities,
    checkpoints: liveBridgeState.checkpoints,
    camera: liveBridgeState.camera,
    debug: {
      paused: liveBridgeState.paused,
      show_gizmos: liveBridgeState.show_gizmos,
      god_mode: liveBridgeState.god_mode,
    },
    ...(liveBridgeState.player ? { player: liveBridgeState.player } : {}),
    entities: [],
  };
}

async function dispatchLiveRpcUnified(
  activeCtx: ResolvedStudioContext,
  rpcMethod: string,
  params?: unknown
) {
  if (isSseLiveBridgeActive() && liveBridgeState) {
    if (rpcMethod === 'mise/get_snapshot') {
      return {
        connected: true,
        url: `sse://127.0.0.1:${apiPort}/api/scene/events`,
        result: buildLiveBridgeSnapshot(),
      };
    }
    if (rpcMethod === 'mise/get_telemetry' || rpcMethod === 'mise/clear_telemetry') {
      return {
        connected: true,
        url: `sse://127.0.0.1:${apiPort}/api/scene/events`,
        result: { breadcrumbs: [], events: [], room_dwell_secs: {} },
      };
    }
    const requiredCaps: string[] = [];
    if (rpcMethod === 'mise/set_debug' && params && typeof params === 'object') {
      const patch = params as Record<string, unknown>;
      if (typeof patch.paused === 'boolean') requiredCaps.push('pause');
      if (typeof patch.show_gizmos === 'boolean') requiredCaps.push('debug_overlays');
      if (typeof patch.god_mode === 'boolean') requiredCaps.push('god_mode');
    } else if (rpcMethod === 'mise/step_frame') {
      requiredCaps.push('step_frame');
    } else if (rpcMethod === 'mise/refill_vitals') {
      requiredCaps.push('refill_vitals');
    } else if (rpcMethod === 'mise/respawn_enemies') {
      requiredCaps.push('respawn_enemies');
    } else if (rpcMethod === 'mise/reload_data') {
      requiredCaps.push('reload_data');
    } else if (rpcMethod === 'mise/jump_to') {
      requiredCaps.push('jump_to');
    } else if (rpcMethod === 'mise/teleport_player') {
      if (!liveBridgeState.capabilities.includes('teleport_player') && !liveBridgeState.capabilities.includes('jump_to')) {
        requiredCaps.push('teleport_player');
      }
    } else if (
      rpcMethod === 'mise/teleport_camera' &&
      params &&
      typeof params === 'object' &&
      (params as Record<string, unknown>).follow_player === true
    ) {
      requiredCaps.push('follow_player');
    }
    const missingCap = requiredCaps.find((c) => !liveBridgeState!.capabilities.includes(c));
    if (missingCap) {
      return {
        connected: true,
        url: `sse://127.0.0.1:${apiPort}/api/scene/events`,
        error: `Live control '${rpcMethod}' is not bound by the running game (missing capability '${missingCap}').`,
      };
    }
    if (rpcMethod === 'mise/set_debug' && params && typeof params === 'object') {
      const patch = params as Record<string, unknown>;
      if (typeof patch.paused === 'boolean') liveBridgeState.paused = patch.paused;
      if (typeof patch.show_gizmos === 'boolean') liveBridgeState.show_gizmos = patch.show_gizmos;
      if (typeof patch.god_mode === 'boolean') liveBridgeState.god_mode = patch.god_mode;
      liveBridgeState.updatedAt = Date.now();
    }
    // Enqueue for HTTP-polling bridges (e.g. Unity MiseBridge.cs) AND broadcast over SSE for web bridges.
    enqueueLiveCommand(
      rpcMethod,
      params && typeof params === 'object' && !Array.isArray(params)
        ? (params as Record<string, unknown>)
        : {}
    );
    broadcastSceneEvent({
      type: 'live_command',
      method: rpcMethod,
      params: params ?? {},
    });
    return {
      connected: true,
      url: `sse://127.0.0.1:${apiPort}/api/scene/events`,
      result: { ok: true, transport: 'sse', method: rpcMethod, debug: {
        paused: liveBridgeState.paused,
        show_gizmos: liveBridgeState.show_gizmos,
        god_mode: liveBridgeState.god_mode,
      } },
    };
  }
  return callBevyRemote(activeCtx, rpcMethod, params);
}

function appendVerifyTargetUrl(baseUrl: string, target: VerifyTarget): string {
  try {
    const parsed = new URL(baseUrl);
    if (apiPort !== 4174) {
      parsed.searchParams.set('miseApi', `http://127.0.0.1:${apiPort}`);
    }
    parsed.searchParams.set('mise_jump', encodeVerifyTargetParam(target));
    if (target.url_params) {
      for (const [k, v] of Object.entries(target.url_params)) {
        if (k && typeof v === 'string') parsed.searchParams.set(k, v);
      }
    }
    return parsed.toString();
  } catch {
    return baseUrl;
  }
}

async function executeVerifyJump(
  activeCtx: ResolvedStudioContext,
  target: VerifyTarget,
  opts: { autoStart?: boolean; reviewUid?: string; extraMeta?: Record<string, unknown> } = {}
): Promise<Record<string, unknown>> {
  if (opts.reviewUid) {
    lastJumpedReviewUid = opts.reviewUid;
  }
  const extraMeta = {
    ...(opts.reviewUid ? { review_uid: opts.reviewUid } : {}),
    ...(opts.extraMeta || {}),
  };

  if (isSseLiveBridgeActive() && liveBridgeState) {
    const resolvedMethod = resolveJumpDispatchMethod(target, liveBridgeState.capabilities);
    if (!resolvedMethod) {
      return {
        ok: false,
        supported: false,
        mode: 'live',
        reason: 'missing_capability',
        engine: liveBridgeState.engine,
        missingCapability: 'jump_to',
        capabilities: liveBridgeState.capabilities,
      };
    }
    const params = buildJumpRpcParams(resolvedMethod, target, extraMeta);
    const rpcRes = await dispatchLiveRpcUnified(activeCtx, resolvedMethod, params);
    if (rpcRes.error) {
      return {
        ok: false,
        supported: false,
        mode: 'live',
        reason: 'rpc_error',
        error: rpcRes.error,
        method: resolvedMethod,
      };
    }
    return {
      ok: true,
      supported: true,
      mode: 'live',
      method: resolvedMethod,
      target,
      ...(opts.reviewUid ? { reviewUid: opts.reviewUid } : {}),
    };
  }

  // Try Bevy Remote Protocol directly if no SSE bridge is active
  if (activeCtx.config.engine === 'bevy' || activeCtx.config.bevyRemoteUrl) {
    const brpRes = await callBevyRemote(activeCtx, 'mise/jump_to', buildJumpRpcParams('mise/jump_to', target, extraMeta));
    if (brpRes.connected && !brpRes.error) {
      return {
        ok: true,
        supported: true,
        mode: 'live',
        method: 'mise/jump_to',
        target,
        ...(opts.reviewUid ? { reviewUid: opts.reviewUid } : {}),
      };
    }
  }

  if (!opts.autoStart) {
    return {
      ok: false,
      mode: 'offline',
      reason: 'game_not_running',
    };
  }

  const proc = gameProc;
  if (!proc) {
    return {
      ok: false,
      mode: 'offline',
      reason: 'no_active_project',
    };
  }

  pendingBootJump = {
    target,
    armedAt: Date.now(),
    gameDir: activeCtx.gameDir,
    ...(opts.reviewUid ? { uid: opts.reviewUid } : {}),
    ...(Object.keys(extraMeta).length > 0 ? { meta: extraMeta } : {}),
  };
  startCaptureSession(activeCtx);
  captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
  const envPayload = JSON.stringify({ ...target, ...extraMeta });
  const status = await proc.startAndWait(8000, {
    extraEnv: { MISE_VERIFY_TARGET: envPayload },
  });
  const launchUrl = status.url ? appendVerifyTargetUrl(status.url, target) : undefined;
  return {
    ok: true,
    mode: 'launched',
    pendingBootJump: true,
    target,
    status,
    ...(launchUrl ? { launchUrl } : {}),
    ...(opts.reviewUid ? { reviewUid: opts.reviewUid } : {}),
  };
}

let switchLock: Promise<void> = Promise.resolve();

const mcpBackend = new InProcessSidecarBackend({
  getCtx: () => ctx,
  getGameProc: () => gameProc,
  getCache: () => cache,
  getLivePerfBuffer: () => livePerfBuffer,
  switchProject: (targetGameDir) => switchActiveProject(targetGameDir),
  resolveBackgroundProject: (targetGameDir) => resolveValidatedBackgroundProject(targetGameDir),
  broadcastCaptureUpdate: (rel) =>
    captureWatcher.broadcast({ type: 'added_or_updated', rel, ts: Date.now() }),
  broadcastLedgerUpdate: () => {
    broadcastLedgerUpdate('agent_addressed');
    if (ctx) {
      scheduleAutoTriageForActiveProject(ctx, cache, 'agent_finished');
    }
  },
  broadcastProjectQueueUpdated: (targetGameDir) => broadcastProjectQueueUpdated(targetGameDir),
  dispatchLiveRpc: async (rpcMethod, params) => {
    const activeCtx = requireActiveCtx();
    return dispatchLiveRpcUnified(activeCtx, rpcMethod, params);
  },
  requestWebCapture: (params) => requestWebCaptureViaSse(params),
  apiPort,
});
const mcpServer = createMiseMcpServer(mcpBackend);
mcpServer.setActivityListener((event) => {
  if (event.method !== 'tools/call' || !event.toolName) return;
  const argDir = typeof event.toolArgs?.gameDir === 'string' ? event.toolArgs.gameDir.trim() : '';
  const targetDir = argDir || getPinnedMcpGameDir() || ctx?.gameDir || '';
  if (!targetDir) return;
  let recordDir = ctx?.gameDir || '';
  if (!ctx || normalizeDirKey(path.resolve(targetDir)) !== normalizeDirKey(ctx.gameDir)) {
    try {
      const resolved = resolveValidatedBackgroundProject(targetDir);
      recordDir = resolved.ctx.gameDir;
    } catch {
      return;
    }
  }
  if (!recordDir) return;
  const input = buildMcpToolActivityInput({
    toolName: event.toolName,
    args: event.toolArgs,
    actorName: event.client?.name || 'MCP Agent',
    transport: event.transport,
    isError: event.isError,
  });
  if (input) {
    activityStore.record(recordDir, { ...input, at: event.at });
  }
  const isFinishAction =
    event.toolName === 'review_mark_addressed' ||
    (event.toolName === 'run_studio_action' &&
      (event.toolArgs?.action === 'verify' || event.toolArgs?.action === 'linter'));
  if (!isFinishAction) {
    recordDecisionEditActivity(recordDir);
  }
});

if (ctx) {
  try {
    recordProjectOpened(ctx.gameDir);
  } catch {
    // non-fatal if cache dir is unwritable
  }
}

function requireActiveCtx(): ResolvedStudioContext {
  if (!ctx) {
    throw Object.assign(new Error('No active project selected. Create or attach a game project first.'), {
      statusCode: 409,
    });
  }
  return ctx;
}

function resolveCaptureTargetCtx(
  activeCtx: ResolvedStudioContext,
  projectSlug?: string
): { targetCtx: ResolvedStudioContext; isActive: boolean } | null {
  const slug = (projectSlug || '').trim();
  if (!slug || slug === activeCtx.config.project) {
    return { targetCtx: activeCtx, isActive: true };
  }
  const found = discoverProjects(activeCtx.gameDir).projects.find((p) => p.project === slug);
  if (!found) {
    return null;
  }
  try {
    return { targetCtx: loadStudioContextForDir(found.gameDir, apiPort), isActive: false };
  } catch {
    return null;
  }
}

function rebindActiveProject(nextCtx: ResolvedStudioContext | null): void {
  // Read the target ledger FIRST so a corrupt target never leaves ctx/watchers in a split-brain state.
  const nextLedger = nextCtx ? readLedgerSync(nextCtx.ledgerPath) : readLedgerSync('');
  if (ctx) {
    cancelAutoDecisionTriage(ctx.gameDir);
  }
  clearPendingWebCaptureWaiters('Active project changed before capture completed.');
  ctx = nextCtx;
  gameProc = nextCtx ? createGameProcess(nextCtx) : null;
  captureWatcher.rebind(nextCtx);
  externalCaptureWatcher.rebind(nextCtx);
  customTabsWatcher.rebind(nextCtx);
  designDocsWatcher.rebind(nextCtx);
  simulationsWatcher.rebind(nextCtx);
  livePerfBuffer.setActiveProject(nextCtx ? nextCtx.config.project : null);
  livePerfBuffer.clear();
  liveBridgeState = null;
  pendingLiveCommands.length = 0;
  pendingBootJump = null;
  lastJumpedReviewUid = null;
  perfWatcher.rebind(nextCtx);
  rebindDataDirWatcher(nextCtx);
  rebindGodotScenesWatcher(nextCtx);
  rebindAssetsDirWatcher(nextCtx);
  // Allocate a fresh cache object so any in-flight rescanAssets(oldCtx, oldCache) cannot overwrite the new project.
  cache = createEmptyCache(nextLedger);
}

async function switchActiveProject(
  targetGameDir: string
): Promise<{ config: StudioConfig; projects: ProjectsListPayload }> {
  let result!: { config: StudioConfig; projects: ProjectsListPayload };
  const run = async () => {
    const nextCtx = loadStudioContextForDir(targetGameDir, apiPort);
    backgroundCaches.delete(normalizeDirKey(nextCtx.gameDir));
    if (gameProc) await gameProc.stop();
    rebindActiveProject(nextCtx);
    try {
      recordProjectOpened(nextCtx.gameDir);
    } catch {
      // non-fatal
    }
    try {
      await rescanAssets(nextCtx, cache);
    } catch (err) {
      console.warn(
        '[sidecar] project switch asset scan warning:',
        err instanceof Error ? err.message : err
      );
    }
    console.log(
      `[mise-maker sidecar] switched gameDir = ${nextCtx.gameDir} (${nextCtx.config.title} / ${nextCtx.config.genre})`
    );
    broadcastLedgerUpdate('project_switched', {
      project: nextCtx.config.project,
      gameDir: nextCtx.gameDir,
    });
    result = {
      config: nextCtx.config,
      projects: discoverProjects(nextCtx.gameDir),
    };
  };
  const nextOp = switchLock.then(run, run);
  switchLock = nextOp.then(
    () => undefined,
    () => undefined
  );
  await nextOp;
  return result;
}

async function removeProjectSerialized(
  reqBody: RemoveProjectRequest
): Promise<RemoveProjectResponse> {
  let result!: RemoveProjectResponse;
  const run = async () => {
    const requestedDir = String(reqBody.gameDir || '').trim();
    const wasActive = Boolean(ctx && requestedDir && pathsEqual(ctx.gameDir, requestedDir));
    // Stop running game and unbind watchers BEFORE removing config files on disk.
    if (wasActive) {
      if (gameProc) await gameProc.stop();
      rebindActiveProject(null);
    }
    const removed = removeProjectFromConsole(reqBody);
    backgroundCaches.delete(normalizeDirKey(removed.gameDir));
    clearActiveCaptureSession(removed.gameDir);
    clearCustomTabsCachesForGameDir(removed.gameDir);
    if (wasActive) {
      console.log(`[mise-maker sidecar] removed active project = ${removed.gameDir} (returned to launcher mode)`);
      broadcastLedgerUpdate('project_switched', { project: null, gameDir: null });
    } else {
      console.log(`[mise-maker sidecar] removed project = ${removed.gameDir}`);
    }
    result = {
      ok: true,
      removedGameDir: removed.gameDir,
      wasActive,
      deletedFiles: removed.deletedFiles,
      config: ctx?.config ?? null,
      projects: discoverProjects(ctx?.gameDir ?? null),
    };
  };
  const nextOp = switchLock.then(run, run);
  switchLock = nextOp.then(
    () => undefined,
    () => undefined
  );
  await nextOp;
  return result;
}

async function resetDemoSerialized(reqBody: ResetDemoRequest): Promise<ResetDemoResponse> {
  let result!: ResetDemoResponse;
  const run = async () => {
    const targetDir = (reqBody.gameDir || ctx?.gameDir || '').trim();
    if (!targetDir) {
      throw Object.assign(new Error('Missing gameDir for Reset Demo.'), { statusCode: 400 });
    }
    const wasActive = Boolean(ctx && pathsEqual(ctx.gameDir, targetDir));
    if (wasActive && gameProc) {
      await gameProc.stop();
    }
    const reset = resetBundledDemo(targetDir);
    activityStore.clear(reset.gameDir);
    backgroundCaches.delete(normalizeDirKey(reset.gameDir));
    clearActiveCaptureSession(reset.gameDir);
    clearCustomTabsCachesForGameDir(reset.gameDir);
    if (wasActive) {
      const nextCtx = loadStudioContextForDir(reset.gameDir, apiPort);
      rebindActiveProject(nextCtx);
      await rescanAssets(nextCtx, cache);
      broadcastLedgerUpdate('demo_reset');
      broadcastSceneEvent({ type: 'data_saved', file: '*', ts: Date.now() });
      console.log(`[mise-maker sidecar] reset active demo = ${reset.gameDir}`);
    } else {
      console.log(`[mise-maker sidecar] reset demo = ${reset.gameDir}`);
    }
    result = {
      ok: true,
      gameDir: reset.gameDir,
      slug: reset.slug,
      wasActive,
      config: ctx?.config ?? null,
      projects: discoverProjects(ctx?.gameDir ?? null),
    };
  };
  const nextOp = switchLock.then(run, run);
  switchLock = nextOp.then(
    () => undefined,
    () => undefined
  );
  await nextOp;
  return result;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  if (res.headersSent) {
    res.end();
    return;
  }
  const data = JSON.stringify(body);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(data)),
    'Cache-Control': 'no-cache',
  };
  if (status === 413) {
    headers.Connection = 'close';
  }
  res.writeHead(status, headers);
  res.end(data);
}

const DEFAULT_JSON_MAX_BYTES = 2 * 1024 * 1024;

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(new Error('Malformed URL encoding'), { statusCode: 400 });
  }
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = DEFAULT_JSON_MAX_BYTES
): Promise<Record<string, unknown>> {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw Object.assign(
      new Error(`JSON payload exceeds ${Math.max(1, Math.round(maxBytes / (1024 * 1024)))} MB limit`),
      { statusCode: 413 }
    );
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(
        new Error(`JSON payload exceeds ${Math.max(1, Math.round(maxBytes / (1024 * 1024)))} MB limit`),
        { statusCode: 413 }
      );
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf-8').trim();
  if (!text) return {};
  assertJsonContentTypeIfBody(req, Buffer.byteLength(text));
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Object.assign(new Error('Expected JSON object body'), { statusCode: 400 });
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as { statusCode?: number })?.statusCode) throw err;
    throw Object.assign(new Error('Invalid JSON request body'), { statusCode: 400 });
  }
}

async function readRawBody(req: http.IncomingMessage, maxBytes = 100 * 1024 * 1024): Promise<Buffer> {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw Object.assign(new Error(`Payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`), {
      statusCode: 413,
    });
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error(`Payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`), {
        statusCode: 413,
      });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  applyBaselineSecurityHeaders(res);
  const guard = validateLoopbackRequest(req);
  if (!guard.ok) {
    return sendJson(res, guard.statusCode, { error: guard.error });
  }

  let url: URL;
  try {
    url = new URL(req.url || '/', `http://127.0.0.1:${apiPort}`);
  } catch {
    return sendJson(res, 400, { error: 'Invalid request URL' });
  }
  const pathname = url.pathname;
  const method = (req.method || 'GET').toUpperCase();

  try {
    // Bundled MCP Streamable HTTP endpoint (launches automatically with Mise Maker)
    if (pathname === '/mcp') {
      await mcpServer.handleHttpRequest(req, res);
      return;
    }

    // Production static Studio UI (always active, including zero-project launcher mode)
    if (serveStaticUi && pathname !== '/api' && !pathname.startsWith('/api/')) {
      if (serveStaticUiRequest(req, res, pathname, studioDistDir)) {
        return;
      }
      return sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
    }

    // Localhost CORS preflight for browser-game capture, perf, logs & live scene sync
    if (
      method === 'OPTIONS' &&
      (pathname === '/api/captures/ingest' ||
        pathname === '/api/captures/ingest-media' ||
        pathname === '/api/config/capture' ||
        pathname === '/api/bridge/browser.js' ||
        pathname === '/api/perf/ingest' ||
        pathname === '/api/game/logs/ingest' ||
        pathname === '/api/game/live-state' ||
        pathname === '/api/game/verify-jump-next' ||
        pathname === '/api/scene/events' ||
        pathname === '/api/scene/live-transform')
    ) {
      applyLocalhostCors(req, res);
      res.writeHead(204);
      res.end();
      return;
    }

    // Game-agnostic browser capture & popup runtime script (CORS-enabled for localhost web games)
    if (method === 'GET' && pathname === '/api/bridge/browser.js') {
      applyLocalhostCors(req, res);
      const js = buildBrowserBridgeScript();
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(js, 'utf-8'),
      });
      res.end(js);
      return;
    }

    // Live capture settings readable by browser/engine game bridges (hotkeys + includeUi default)
    if (method === 'GET' && pathname === '/api/config/capture') {
      applyLocalhostCors(req, res);
      return sendJson(res, 200, {
        capture: ctx?.config.capture ?? DEFAULT_CAPTURE_CONFIG,
      });
    }

    // Health, System Capabilities, Config & Multi-Project Management (always active, even in zero-project mode)
    if (method === 'GET' && pathname === '/api/health') {
      const rawRunnerPid = Number(process.env.MISE_MAKER_RUNNER_PID);
      const rawUiPort = Number(process.env.VITE_PORT || process.env.STUDIO_UI_PORT);
      const effectiveUiPort = serveStaticUi ? apiPort : rawUiPort;
      return sendJson(res, 200, {
        ok: true,
        active: Boolean(ctx),
        project: ctx?.config.project ?? null,
        gameDir: ctx?.gameDir ?? null,
        ...(serveStaticUi ? { servingStaticUi: true } : {}),
        ...(Number.isInteger(rawRunnerPid) && rawRunnerPid > 0 ? { runnerPid: rawRunnerPid } : {}),
        ...(Number.isInteger(effectiveUiPort) && effectiveUiPort > 0 ? { uiPort: effectiveUiPort } : {}),
      });
    }
    if (method === 'GET' && pathname === '/api/diagnostics') {
      const mcpStats = mcpServer.getConnectionStats(`http://127.0.0.1:${apiPort}/mcp`);
      const gameStatus = gameProc ? gameProc.getStatus(Number.MAX_SAFE_INTEGER) : null;
      let project: StudioDiagnosticsSnapshot['project'] = { active: false };
      if (ctx) {
        const examplesDir = path.join(TOOL_ROOT, 'examples');
        const examplesRoot = fs.existsSync(examplesDir) ? canonicalPath(examplesDir) : null;
        const gameCanon = canonicalPath(ctx.gameDir);
        const isDemo = Boolean(
          examplesRoot && (gameCanon === examplesRoot || gameCanon.startsWith(examplesRoot + path.sep))
        );
        const customTabsCount = await listCustomTabs(ctx)
          .then((r) => r.tabs.length)
          .catch(() => 0);
        project = {
          active: true,
          isDemo,
          demoId: isDemo ? ctx.config.project : null,
          stack: ctx.config.demo?.stack ?? ctx.config.engine ?? null,
          tabsCount: Array.isArray(ctx.config.tabs) ? ctx.config.tabs.length : 0,
          customTabsCount,
        };
      }
      const snapshot: StudioDiagnosticsSnapshot = {
        version: MISE_MAKER_VERSION,
        nodeVersion: process.version,
        platform: os.platform(),
        release: os.release(),
        arch: os.arch(),
        project,
        mcp: {
          connected: Boolean(mcpStats.connected),
          activeSessions: mcpStats.activeSessions ?? 0,
          totalRequests: mcpStats.totalRequests ?? 0,
          lastTransport: mcpStats.lastClient?.transport ?? null,
        },
        gameProcess: {
          state: gameStatus?.state ?? 'stopped',
          recentErrorCount: gameStatus?.errorCount ?? 0,
        },
      };
      return sendJson(res, 200, snapshot);
    }
    if (method === 'POST' && pathname === '/api/system/shutdown') {
      sendJson(res, 200, { ok: true, shuttingDown: true });
      setTimeout(() => {
        void cleanup({ notifyRunner: true });
      }, 25).unref();
      return;
    }
    if (method === 'GET' && pathname === '/api/mcp/status') {
      return sendJson(res, 200, mcpServer.getConnectionStats(`http://127.0.0.1:${apiPort}/mcp`));
    }
    if (method === 'POST' && pathname === '/api/mcp/activity') {
      const body = await readJsonBody(req);
      const rawClient =
        body.client && typeof body.client === 'object' && !Array.isArray(body.client)
          ? (body.client as Record<string, unknown>)
          : null;
      const client =
        rawClient && typeof rawClient.name === 'string' && rawClient.name.trim()
          ? {
              name: rawClient.name.trim().slice(0, 80),
              ...(typeof rawClient.version === 'string' && rawClient.version.trim()
                ? { version: rawClient.version.trim().slice(0, 40) }
                : {}),
              transport: (rawClient.transport === 'http' ? 'http' : 'stdio') as 'http' | 'stdio',
            }
          : undefined;
      const toolName =
        typeof body.toolName === 'string' && body.toolName.trim()
          ? body.toolName.trim().slice(0, 80)
          : undefined;
      const toolArgsSummary =
        typeof body.toolArgsSummary === 'string' && body.toolArgsSummary.trim()
          ? body.toolArgsSummary.trim().slice(0, 200)
          : undefined;
      const isError = Boolean(body.isError);
      const responseBytes =
        typeof body.responseBytes === 'number' && Number.isFinite(body.responseBytes) && body.responseBytes >= 0
          ? Math.min(Math.round(body.responseBytes), 100 * 1024 * 1024)
          : undefined;
      const approxTokens =
        typeof body.approxTokens === 'number' && Number.isFinite(body.approxTokens) && body.approxTokens >= 0
          ? Math.min(Math.round(body.approxTokens), 10_000_000)
          : undefined;
      mcpServer.recordExternalActivity({
        ...(client ? { client } : {}),
        ...(toolName ? { toolName } : {}),
        ...(isError ? { isError: true } : {}),
        ...(responseBytes !== undefined ? { responseBytes } : {}),
        ...(approxTokens !== undefined ? { approxTokens } : {}),
      });
      const bodyGameDir = typeof body.gameDir === 'string' && body.gameDir.trim() ? body.gameDir.trim() : '';
      let activityDir = ctx?.gameDir || '';
      if (bodyGameDir) {
        if (ctx && normalizeDirKey(path.resolve(bodyGameDir)) === normalizeDirKey(ctx.gameDir)) {
          activityDir = ctx.gameDir;
        } else {
          try {
            activityDir = resolveValidatedBackgroundProject(bodyGameDir).ctx.gameDir;
          } catch {
            activityDir = '';
          }
        }
      }
      if (activityDir && toolName) {
        const input = buildMcpToolActivityInput({
          toolName,
          toolArgsSummary,
          actorName: client?.name || mcpServer.getConnectionStats(`http://127.0.0.1:${apiPort}/mcp`).lastClient?.name || 'MCP Agent',
          transport: client?.transport || 'stdio',
          isError,
        });
        if (input) {
          activityStore.record(activityDir, input);
        }
      }
      res.writeHead(204);
      res.end();
      return;
    }
    if (method === 'GET' && pathname === '/api/system/capabilities') {
      const force = url.searchParams.get('refresh') === '1';
      return sendJson(res, 200, getSystemCapabilities(force));
    }
    if (method === 'GET' && pathname === '/api/system/toolchains') {
      const force = url.searchParams.get('refresh') === '1';
      return sendJson(res, 200, await probeToolchainsAsync(force));
    }
    if (method === 'POST' && pathname === '/api/system/pick-directory') {
      const body = await readJsonBody(req);
      const prompt = typeof body.prompt === 'string' ? body.prompt : undefined;
      const defaultPath = typeof body.defaultPath === 'string' ? body.defaultPath : undefined;
      const picked = await pickDirectory({ prompt, defaultPath });
      return sendJson(res, 200, picked);
    }
    if (method === 'POST' && pathname === '/api/system/pick-file') {
      const body = await readJsonBody(req);
      const prompt = typeof body.prompt === 'string' ? body.prompt : undefined;
      const defaultPath = typeof body.defaultPath === 'string' ? body.defaultPath : undefined;
      const extensions = Array.isArray(body.extensions)
        ? body.extensions.filter((e): e is string => typeof e === 'string')
        : undefined;
      const multiple = Boolean(body.multiple);
      const picked = await pickFile({ prompt, defaultPath, extensions, multiple });
      return sendJson(res, 200, picked);
    }
    if (method === 'POST' && pathname === '/api/system/browse-fs') {
      const body = await readJsonBody(req);
      const dirPath = typeof body.path === 'string' ? body.path : undefined;
      const includeFiles = Boolean(body.includeFiles);
      const showHidden = Boolean(body.showHidden);
      const strict = Boolean(body.strict);
      const extensions = Array.isArray(body.extensions)
        ? body.extensions.filter((e): e is string => typeof e === 'string')
        : undefined;
      return sendJson(res, 200, browseFilesystem({ path: dirPath, includeFiles, showHidden, strict, extensions }));
    }
    if (method === 'POST' && pathname === '/api/system/reveal') {
      const revealCtx = ctx;
      if (!revealCtx) return sendJson(res, 409, { error: 'No active project' });
      const body = await readJsonBody(req);
      const slot = String(body.slot || 'asset');
      const slotRoots: Record<string, string> = {
        asset: revealCtx.assetsDir,
        data: revealCtx.dataDir,
        capture: revealCtx.capturesDir,
      };
      const baseDir = slotRoots[slot];
      if (!baseDir) {
        return sendJson(res, 400, { error: `Unknown reveal slot '${slot}'` });
      }
      const rel = String(body.rel || '').replace(/^\/+/, '');
      if (!rel || rel.includes('\0') || rel.includes('..') || rel.includes('\\')) {
        return sendJson(res, 400, { error: 'Invalid file path' });
      }
      const realTarget = resolveContainedPath(baseDir, rel, {
        label: 'reveal target',
        allowRoot: true,
        mustExist: true,
      });
      try {
        const child =
          process.platform === 'darwin'
            ? spawn('open', ['-R', realTarget], { detached: true, stdio: 'ignore' })
            : process.platform === 'win32'
              ? spawn('explorer.exe', [`/select,"${realTarget.replace(/"/g, '')}"`], {
                  detached: true,
                  stdio: 'ignore',
                  windowsVerbatimArguments: true,
                })
              : spawn(
                  'xdg-open',
                  [fs.statSync(realTarget).isDirectory() ? realTarget : path.dirname(realTarget)],
                  { detached: true, stdio: 'ignore' }
                );
        child.on('error', () => {
          // ignore missing opener on headless Linux
        });
        child.unref();
      } catch (err) {
        return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return sendJson(res, 200, { ok: true, path: realTarget });
    }
    const requestedGameDir = extractRequestedGameDir(req, url);
    if (method === 'GET' && pathname === '/api/capabilities') {
      const payload = await runWithMcpProjectScope(requestedGameDir, () => mcpBackend.getCapabilities());
      return sendJson(res, 200, payload);
    }
    // Machine-local Decision Model settings & health check (divorced from game repo)
    if (method === 'GET' && pathname === '/api/decision-triage/settings') {
      return sendJson(res, 200, getPublicDecisionSettings());
    }
    if (method === 'PUT' && pathname === '/api/decision-triage/settings') {
      const body = (await readJsonBody(req)) as DecisionSettingsPatch;
      const updated = updateDecisionSettings(body);
      if (updated.mode !== 'auto') {
        cancelAutoDecisionTriage();
      }
      broadcastLedgerUpdate('decision_triage_updated');
      return sendJson(res, 200, updated);
    }
    if (method === 'POST' && pathname === '/api/decision-triage/test') {
      const body = (await readJsonBody(req).catch(() => ({}))) as { apiKey?: string; model?: string };
      const stored = readStoredDecisionSettings();
      const resolved = resolveDecisionApiKey(process.env, stored);
      const apiKey =
        typeof body.apiKey === 'string' && body.apiKey.trim().length > 0
          ? body.apiKey.trim()
          : resolved.apiKey;
      const model =
        body.model === 'gemini-decision-1' || body.model === 'gemini-decision-2'
          ? body.model
          : stored.model;
      const transport = new GeminiDecisionsTransport({ apiKey });
      const testRes = await testDecisionConnection(transport, model);
      return sendJson(res, testRes.ok ? 200 : 400, testRes);
    }
    // Machine-local Voice Dictation settings & transcription (divorced from game repo)
    if (method === 'GET' && pathname === '/api/voice/settings') {
      const refresh = url.searchParams.get('refresh') === '1';
      return sendJson(res, 200, getPublicVoiceSettings({ forceRefresh: refresh }));
    }
    if (method === 'PUT' && pathname === '/api/voice/settings') {
      const body = (await readJsonBody(req)) as VoiceSettingsPatch;
      const updated = updateVoiceSettings(body);
      return sendJson(res, 200, updated);
    }
    if (method === 'POST' && pathname === '/api/voice/transcribe') {
      const rawBuf = await readRawBody(req, MAX_VOICE_AUDIO_BYTES);
      const mimeType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined;
      const language = typeof req.headers['x-voice-language'] === 'string' ? req.headers['x-voice-language'] : undefined;
      const out = await transcribeAudioBuffer({
        buffer: rawBuf,
        mimeType,
        language,
      });
      return sendJson(res, 200, out);
    }
    if (method === 'GET' && pathname === '/api/config') {
      if (requestedGameDir) {
        const bg = resolveValidatedBackgroundProject(requestedGameDir);
        return sendJson(res, 200, { ...bg.ctx.config, apiPort: bg.ctx.apiPort });
      }
      if (!ctx) {
        return sendJson(res, 200, { active: false, config: null });
      }
      return sendJson(res, 200, { ...ctx.config, apiPort: ctx.apiPort });
    }
    if (method === 'GET' && pathname === '/api/projects') {
      return sendJson(res, 200, discoverProjects(ctx?.gameDir ?? null));
    }
    if (method === 'POST' && pathname === '/api/projects/switch') {
      const body = await readJsonBody(req);
      const target = String(body.gameDir || '').trim();
      if (!target) return sendJson(res, 400, { error: 'Missing gameDir' });
      const switched = await switchActiveProject(target);
      return sendJson(res, 200, switched);
    }
    if (method === 'POST' && pathname === '/api/projects/create') {
      const body = (await readJsonBody(req, 80 * 1024 * 1024)) as unknown as CreateProjectRequest;
      const created = await createNewProject(body, { apiPort });
      return sendJson(res, 201, {
        ...created,
        projects: discoverProjects(ctx?.gameDir ?? null),
      });
    }
    if (method === 'POST' && pathname === '/api/projects/inspect') {
      const body = await readJsonBody(req);
      const target = String(body.gameDir || '').trim();
      if (!target) return sendJson(res, 400, { error: 'Missing gameDir' });
      return sendJson(res, 200, inspectExistingProject(target));
    }
    if (method === 'POST' && pathname === '/api/projects/attach') {
      const body = (await readJsonBody(req)) as unknown as AttachProjectRequest;
      const attached = attachExistingProject(body, { apiPort });
      const switched = await switchActiveProject(attached.gameDir);
      return sendJson(res, 200, {
        ...switched,
        createdFiles: attached.createdFiles,
        integrationPrompt: attached.integrationPrompt,
      });
    }
    if (method === 'POST' && pathname === '/api/projects/remove') {
      const body = (await readJsonBody(req)) as unknown as RemoveProjectRequest;
      const removed = await removeProjectSerialized(body);
      return sendJson(res, 200, removed);
    }
    if (method === 'POST' && pathname === '/api/projects/reset-demo') {
      const body = (await readJsonBody(req)) as unknown as ResetDemoRequest;
      const reset = await resetDemoSerialized(body);
      return sendJson(res, 200, reset);
    }
    if (method === 'PUT' && pathname === '/api/projects/preferences') {
      const body = await readJsonBody(req);
      if (typeof body.hideDemos !== 'boolean') {
        return sendJson(res, 400, { error: 'Expected boolean hideDemos' });
      }
      const hideDemos = setProjectsHideDemos(body.hideDemos);
      return sendJson(res, 200, {
        ok: true,
        hideDemos,
        projects: discoverProjects(ctx?.gameDir ?? null),
      });
    }

    // Ledger / Project-Switch SSE (available even in zero-project Welcome Launcher mode)
    if (method === 'GET' && pathname === '/api/ledger/events') {
      ledgerSse.add(
        req,
        res,
        {
          type: 'connected',
          project: ctx?.config.project ?? null,
          gameDir: ctx?.gameDir ?? null,
          ts: Date.now(),
        },
        { cors: true }
      );
      return;
    }

    // Resolve active vs background-pinned project context (allows concurrent agents via X-Mise-Game-Dir)
    let activeCtx: ResolvedStudioContext;
    let activeCache: LedgerStateCache = cache;
    let isActiveProject = true;
    if (requestedGameDir) {
      const bg = resolveValidatedBackgroundProject(requestedGameDir);
      if (ctx && normalizeDirKey(bg.ctx.gameDir) === normalizeDirKey(ctx.gameDir)) {
        activeCtx = ctx;
        activeCache = cache;
        isActiveProject = true;
      } else {
        if (!isBackgroundSafeRoute(method, pathname)) {
          return sendJson(res, 409, {
            error: `Project '${bg.ctx.config.title}' is pinned in background while active Studio project is '${ctx?.config.title || 'none'}'. Call mise_switch_project({ gameDir: "${bg.ctx.gameDir}" }) before running live controls or UI-scoped mutations.`,
          });
        }
        activeCtx = bg.ctx;
        activeCache = bg.cache;
        isActiveProject = false;
      }
    } else {
      activeCtx = requireActiveCtx();
    }

    if (method === 'PUT' && pathname === '/api/config/capture') {
      const body = await readJsonBody(req);
      const capture = await withKeyedLock(
        canonicalPath(path.join(activeCtx.gameDir, 'studio.config.json')),
        () => updateCaptureConfigAtomic(activeCtx, body)
      );
      if (ctx?.gameDir === activeCtx.gameDir) {
        externalCaptureWatcher.rebind(activeCtx);
        broadcastSceneEvent({
          type: 'capture_config',
          capture,
        });
      }
      return sendJson(res, 200, {
        capture,
        config: activeCtx.config,
        watchStatus: externalCaptureWatcher.getStatus(),
      });
    }
    if (method === 'PUT' && pathname === '/api/config/tabs') {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.tabs)) {
        return sendJson(res, 400, { error: 'Expected tabs array' });
      }
      const tabsInput = body.tabs.filter((t): t is string => typeof t === 'string');
      const tabs = await withKeyedLock(
        canonicalPath(path.join(activeCtx.gameDir, 'studio.config.json')),
        () => updateTabsConfigAtomic(activeCtx, tabsInput)
      );
      return sendJson(res, 200, { tabs, config: activeCtx.config });
    }
    if (method === 'PUT' && pathname === '/api/config/assets-ignore') {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.assetsIgnore)) {
        return sendJson(res, 400, { error: 'Expected assetsIgnore array' });
      }
      const ignoreInput = body.assetsIgnore.filter((p): p is string => typeof p === 'string');
      const assetsIgnore = await withKeyedLock(
        canonicalPath(path.join(activeCtx.gameDir, 'studio.config.json')),
        () => updateAssetsIgnoreAtomic(activeCtx, ignoreInput)
      );
      const targetCache = activeCache;
      if (ctx?.gameDir === activeCtx.gameDir) {
        rebindAssetsDirWatcher(activeCtx);
      }
      const scanned = await rescanAssets(activeCtx, targetCache);
      if (ctx?.gameDir === activeCtx.gameDir) {
        broadcastLedgerUpdate('assets_changed', {
          total: scanned.items.length,
          ignoredCount: scanned.ignoredCount,
        });
      }
      return sendJson(res, 200, {
        assetsIgnore,
        config: activeCtx.config,
        counts: {
          assetsTotal: scanned.items.length,
          ignoredAssets: scanned.ignoredCount,
        },
      });
    }

    // Per-Game Custom Tabs (.mise-maker/tabs/*.tsx)
    if (method === 'GET' && pathname === '/api/custom-tabs') {
      const payload = await listCustomTabs(activeCtx);
      return sendJson(res, 200, payload);
    }
    if (method === 'GET' && pathname === '/api/custom-tabs/events') {
      customTabsWatcher.addClient(req, res);
      return;
    }
    if (method === 'POST' && pathname === '/api/custom-tabs/runtime-error') {
      const body = await readJsonBody(req);
      const tabId = String(body.tabId || '').trim();
      const message = String(body.message || '').trim().slice(0, 4000);
      if (!tabId || !/^[a-z0-9][a-z0-9-_]{0,48}$/.test(tabId)) {
        return sendJson(res, 400, { error: 'Missing or invalid tabId' });
      }
      const recorded = reportCustomTabRuntimeError(activeCtx.gameDir, tabId, message);
      customTabsWatcher.broadcast({ type: 'changed', ts: Date.now() });
      return sendJson(res, 200, { ok: true, tabId, runtimeError: recorded });
    }
    if (method === 'DELETE' && pathname.startsWith('/api/custom-tabs/runtime-error/')) {
      const tabId = safeDecodeURIComponent(pathname.slice('/api/custom-tabs/runtime-error/'.length));
      clearCustomTabRuntimeError(activeCtx.gameDir, tabId);
      customTabsWatcher.broadcast({ type: 'changed', ts: Date.now() });
      return sendJson(res, 200, { ok: true, tabId });
    }
    if (method === 'GET' && pathname.startsWith('/api/custom-tabs/') && pathname.endsWith('/mcp-summary')) {
      const tabId = safeDecodeURIComponent(
        pathname.slice('/api/custom-tabs/'.length, -'/mcp-summary'.length)
      );
      activeCache.ledger = readLedgerSync(activeCtx.ledgerPath);
      const summary = await runCustomTabMcpSummary(activeCtx, tabId, activeCache.ledger);
      return sendJson(res, 200, summary);
    }
    if (method === 'GET' && pathname.startsWith('/api/custom-tabs/')) {
      const tabId = safeDecodeURIComponent(pathname.slice('/api/custom-tabs/'.length));
      const bundle = await getCompiledCustomTabBundle(activeCtx, tabId);
      if (!bundle) {
        return sendJson(res, 404, { error: `Custom tab not found: ${tabId}` });
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(bundle.code)),
        'Cache-Control': 'no-cache',
      });
      res.end(bundle.code);
      return;
    }

    // Allowlisted File Streaming with HTTP Range
    if (method === 'GET' && pathname.startsWith('/api/files/')) {
      const rest = pathname.slice('/api/files/'.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) return sendJson(res, 400, { error: 'Missing slot or path' });
      const slot = safeDecodeURIComponent(rest.slice(0, slash));
      const rel = safeDecodeURIComponent(rest.slice(slash + 1));
      const full = resolveSafeFile(activeCtx, slot, rel);
      return streamFileWithRange(req, res, full);
    }

    // Audio Waveform Peaks
    if (method === 'GET' && pathname === '/api/waveform') {
      const slot = url.searchParams.get('slot') || 'asset';
      const rel = url.searchParams.get('rel') || '';
      const full = resolveSafeFile(activeCtx, slot, rel);
      const wf = await getWaveform(activeCtx, cache, full);
      return sendJson(res, 200, wf);
    }

    // Unified Ledger & Asset Scan
    if (method === 'GET' && pathname === '/api/ledger') {
      await ensureFreshAssetsCache(activeCtx, activeCache);
      return sendJson(res, 200, {
        ledger: activeCache.ledger,
        items: activeCache.items,
        ignoredCount: activeCache.ignoredAssetCount || 0,
      });
    }
    if (method === 'POST' && pathname === '/api/ledger/rescan') {
      const out = await rescanAssets(activeCtx, cache);
      return sendJson(res, 200, out);
    }
    if (method === 'GET' && pathname === '/api/ledger/open-queue') {
      const section = url.searchParams.get('section') || 'all';
      const includeReReview = url.searchParams.get('includeReReview') === '1' || url.searchParams.get('includeReReview') === 'true';
      activeCache.ledger = readLedgerSync(activeCtx.ledgerPath);
      const queue = buildOpenReviewQueue(activeCache.ledger, section, { includeReReview });
      return sendJson(res, 200, {
        ...queue,
        project: {
          project: activeCtx.config.project,
          title: activeCtx.config.title,
          gameDir: activeCtx.gameDir,
        },
      });
    }
    if (method === 'POST' && pathname === '/api/ledger/agent-addressed') {
      const rawBody = (await readJsonBody(req)) as unknown as Record<string, unknown>;
      const targetCache = activeCache;
      const stats = mcpServer.getConnectionStats(`http://127.0.0.1:${apiPort}/mcp`);

      if (Array.isArray(rawBody.items)) {
        const items = rawBody.items as MarkAddressedPayload[];
        if (items.length === 0) {
          return sendJson(res, 400, { error: 'items array must not be empty' });
        }
        if (items.length > 50) {
          return sendJson(res, 400, { error: 'items array exceeds maximum batch size of 50' });
        }
        const resolvedItems = await Promise.all(
          items.map(async (item) => ({
            ...item,
            resolvedCommit:
              item.resolvedCommit || (await resolveAddressedCommit(activeCtx.gameDir, item.commit)),
          }))
        );
        const batchResults = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () => {
          const results: Array<{ updated: Record<string, unknown>; ledger: ReviewLedger }> = [];
          for (const item of resolvedItems) {
            results.push(
              markLedgerItemAddressed(activeCtx, targetCache, {
                ...item,
                ...(item.resolvedCommit ? { resolvedCommit: item.resolvedCommit } : {}),
              })
            );
          }
          return results;
        });
        const latestLedger = batchResults[batchResults.length - 1]?.ledger || targetCache.ledger;
        for (let i = 0; i < batchResults.length; i++) {
          const item = resolvedItems[i];
          const outItem = batchResults[i];
          const updatedKey = String((outItem.updated as Record<string, unknown>)?.key || item.key || '');
          const createdDelivery = Boolean((outItem.updated as Record<string, unknown>)?.created);
          const deliveryHeadline = (item.note || updatedKey || item.summary || 'General update')
            .replace(/\s+/g, ' ')
            .trim();
          const resolvedTabId =
            item.scope === 'level' &&
            (item.section === 'general_notes' || item.section === 'general' || item.section === 'general_feedback')
              ? 'levels'
              : sectionToTabId(item.section, item.tabId);
          activityStore.record(activeCtx.gameDir, {
            kind: 'agent_fix',
            actor: {
              kind: 'agent',
              name: stats.lastClient?.name || 'MCP Agent',
              ...(stats.lastClient?.transport ? { transport: stats.lastClient.transport } : {}),
            },
            title: createdDelivery
              ? `Logged delivery: ${deliveryHeadline.length > 72 ? `${deliveryHeadline.slice(0, 71)}…` : deliveryHeadline}`
              : updatedKey
                ? `Marked ${updatedKey} addressed`
                : 'Marked review item addressed',
            detail: item.summary || 'Ready for human verification',
            tabId: resolvedTabId,
            targetKey: updatedKey || undefined,
            status: 're-review',
            meta: { toolName: 'review_mark_addressed' },
          });
        }
        if (isActiveProject && ctx?.gameDir === activeCtx.gameDir) {
          broadcastLedgerUpdate('agent_addressed');
          scheduleAutoTriageForActiveProject(activeCtx, targetCache, 'agent_finished');
        } else {
          broadcastProjectQueueUpdated(activeCtx.gameDir);
        }
        return sendJson(res, 200, {
          ok: true,
          count: batchResults.length,
          updated: batchResults.map((r) => r.updated),
          ledger: latestLedger,
          project: {
            project: activeCtx.config.project,
            title: activeCtx.config.title,
            gameDir: activeCtx.gameDir,
          },
        });
      }

      const body = rawBody as unknown as MarkAddressedPayload;
      const resolvedCommit =
        body.resolvedCommit || (await resolveAddressedCommit(activeCtx.gameDir, body.commit));
      const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
        markLedgerItemAddressed(activeCtx, targetCache, {
          ...body,
          ...(resolvedCommit ? { resolvedCommit } : {}),
        })
      );
      const updatedKey = String((out.updated as Record<string, unknown>)?.key || body.key || '');
      const createdDelivery = Boolean((out.updated as Record<string, unknown>)?.created);
      const deliveryHeadline = (body.note || updatedKey || body.summary || 'General update')
        .replace(/\s+/g, ' ')
        .trim();
      const resolvedTabId =
        body.scope === 'level' &&
        (body.section === 'general_notes' || body.section === 'general' || body.section === 'general_feedback')
          ? 'levels'
          : sectionToTabId(body.section, body.tabId);
      activityStore.record(activeCtx.gameDir, {
        kind: 'agent_fix',
        actor: {
          kind: 'agent',
          name: stats.lastClient?.name || 'MCP Agent',
          ...(stats.lastClient?.transport ? { transport: stats.lastClient.transport } : {}),
        },
        title: createdDelivery
          ? `Logged delivery: ${deliveryHeadline.length > 72 ? `${deliveryHeadline.slice(0, 71)}…` : deliveryHeadline}`
          : updatedKey
            ? `Marked ${updatedKey} addressed`
            : 'Marked review item addressed',
        detail: body.summary || 'Ready for human verification',
        tabId: resolvedTabId,
        targetKey: updatedKey || undefined,
        status: 're-review',
        meta: { toolName: 'review_mark_addressed' },
      });
      if (isActiveProject && ctx?.gameDir === activeCtx.gameDir) {
        broadcastLedgerUpdate('agent_addressed');
        scheduleAutoTriageForActiveProject(activeCtx, targetCache, 'agent_finished');
      } else {
        broadcastProjectQueueUpdated(activeCtx.gameDir);
      }
      return sendJson(res, 200, {
        ...out,
        project: {
          project: activeCtx.config.project,
          title: activeCtx.config.title,
          gameDir: activeCtx.gameDir,
        },
      });
    }
    if (method === 'POST' && pathname === '/api/ledger/queue-preferences') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const out = updateQueuePreferences(activeCtx, cache, {
        ...(typeof body.playtest_after_fixes === 'boolean'
          ? { playtest_after_fixes: body.playtest_after_fixes }
          : {}),
      });
      broadcastLedgerUpdate('queue_preferences');
      return sendJson(res, 200, out);
    }
    if (method === 'POST' && pathname === '/api/ledger/verdict') {
      const body = await readJsonBody(req);
      const ledger = updateAssetVerdict(activeCtx, cache, body as Parameters<typeof updateAssetVerdict>[2]);
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/assets/batch-status') {
      const body = (await readJsonBody(req)) as { keys?: unknown; status?: unknown };
      const out = batchUpdateAssetStatus(activeCtx, cache, {
        keys: Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === 'string') : [],
        status: String(body.status || '') as Parameters<typeof batchUpdateAssetStatus>[2]['status'],
      });
      broadcastLedgerUpdate('assets_changed', {
        updatedCount: out.updatedKeys.length,
        status: String(body.status || ''),
      });
      if (out.updatedKeys.length > 0) {
        const verb =
          body.status === 're-review'
            ? 'Promoted'
            : body.status === 'approved'
              ? 'Approved'
              : 'Updated';
        const targetLabel =
          body.status === 're-review'
            ? ' to Ready to verify'
            : body.status === 'approved'
              ? ''
              : ` (${String(body.status || '')})`;
        activityStore.record(activeCtx.gameDir, {
          kind: 'file_changed',
          actor: { kind: 'human', name: 'Director' },
          title: `${verb} ${out.updatedKeys.length} ${out.updatedKeys.length === 1 ? 'asset' : 'assets'}${targetLabel}`,
          detail: out.updatedKeys.slice(0, 3).join(', ') + (out.updatedKeys.length > 3 ? ` +${out.updatedKeys.length - 3} more` : ''),
          tabId: 'assets',
          status: body.status === 're-review' ? 're-review' : 'ok',
        });
      }
      return sendJson(res, 200, { ok: true, updatedKeys: out.updatedKeys, ledger: out.ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/animation') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        activeCtx,
        cache,
        'animation_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/combat') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        activeCtx,
        cache,
        'combat_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/data') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        activeCtx,
        cache,
        'data_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/design') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        activeCtx,
        cache,
        'design_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/simulation') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        activeCtx,
        cache,
        'simulation_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/narrative') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        activeCtx,
        cache,
        'narrative_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/narrative/rename') {
      const body = await readJsonBody(req);
      const ledger = renameSectionReviewKey(
        activeCtx,
        cache,
        'narrative_reviews',
        String(body.fromKey || ''),
        String(body.toKey || '')
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/perf') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        activeCtx,
        cache,
        'perf_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/custom') {
      const body = await readJsonBody(req);
      const tabId = String(body.tabId || '');
      const ledger = updateCustomSectionVerdict(
        activeCtx,
        cache,
        tabId,
        body as Parameters<typeof updateCustomSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/pin') {
      const body = await readJsonBody(req);
      const ledger = upsertLevelPin(activeCtx, cache, body as Parameters<typeof upsertLevelPin>[2]);
      return sendJson(res, 200, { ledger });
    }
    if (method === 'DELETE' && pathname.startsWith('/api/ledger/pin/')) {
      const pinId = safeDecodeURIComponent(pathname.slice('/api/ledger/pin/'.length));
      const ledger = deleteLevelPin(activeCtx, cache, pinId);
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/tool-feedback') {
      const body = await readJsonBody(req);
      const ledger = updateToolFeedback(activeCtx, cache, String(body.tool_feedback ?? ''));
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/general-feedback') {
      const body = await readJsonBody(req);
      const ledger = updateGeneralFeedback(activeCtx, cache, String(body.general_feedback ?? ''));
      broadcastLedgerUpdate('general_feedback');
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/general-note') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const payload = { ...body } as Parameters<typeof upsertGeneralNote>[2];
      if (typeof body.commit === 'string' && body.commit.trim()) {
        const resolved = await resolveGitCommitRef(activeCtx.gameDir, body.commit.trim());
        payload.commit = resolved ?? undefined;
      } else if (body.status === 'approved' && body.commit === undefined && typeof body.id === 'string') {
        const existingNote = (readLedgerSync(activeCtx.ledgerPath).general_notes || []).find(
          (n) => n.id === body.id
        );
        if (existingNote && !existingNote.commit) {
          const clean = await isGitWorkingTreeClean(activeCtx.gameDir);
          if (clean) {
            const head = await resolveGitCommitRef(activeCtx.gameDir, 'HEAD');
            const refIso = existingNote.created_at || existingNote.updated_at;
            const headMs = head?.at ? Date.parse(head.at) : NaN;
            const refMs = refIso ? Date.parse(refIso) : NaN;
            if (head && Number.isFinite(headMs) && Number.isFinite(refMs) && headMs > refMs) {
              payload.commit = head;
            }
          }
        }
      }
      const targetCache = activeCache;
      const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
        upsertGeneralNote(activeCtx, targetCache, payload)
      );
      if (ctx?.gameDir === activeCtx.gameDir) {
        broadcastLedgerUpdate('general_note');
      }
      return sendJson(res, 200, out);
    }
    if (method === 'POST' && pathname === '/api/ledger/general-note/restore') {
      const body = (await readJsonBody(req)) as Parameters<typeof restoreGeneralNoteState>[2];
      const out = restoreGeneralNoteState(activeCtx, cache, body);
      broadcastLedgerUpdate('general_note_restored');
      return sendJson(res, 200, out);
    }
    if (method === 'DELETE' && pathname.startsWith('/api/ledger/general-note/')) {
      const noteId = safeDecodeURIComponent(pathname.slice('/api/ledger/general-note/'.length));
      const ledger = deleteGeneralNote(activeCtx, cache, noteId);
      broadcastLedgerUpdate('general_note_deleted');
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/dismiss') {
      const body = (await readJsonBody(req)) as unknown as DismissQueueItemPayload;
      const { ledger, removedCropImage } = dismissLedgerQueueItem(activeCtx, cache, body);
      removeCropPngSafe(activeCtx, removedCropImage);
      broadcastLedgerUpdate('queue_item_dismissed');
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/reply') {
      const body = (await readJsonBody(req)) as unknown as AddLedgerItemReplyPayload;
      const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
        addLedgerItemReply(activeCtx, cache, body)
      );
      broadcastLedgerUpdate(body.reopen ? 'review_reply_reopened' : 'review_reply_added');
      return sendJson(res, 200, { ok: true, ...out });
    }
    if (method === 'POST' && pathname === '/api/ledger/reply/delete') {
      const body = (await readJsonBody(req)) as unknown as DeleteLedgerItemReplyPayload;
      const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
        deleteLedgerItemReply(activeCtx, cache, body)
      );
      broadcastLedgerUpdate(body.restoreReReview ? 'review_reply_undone' : 'review_reply_deleted');
      return sendJson(res, 200, { ok: true, ...out });
    }
    if (method === 'POST' && pathname === '/api/ledger/level-entity') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        activeCtx,
        cache,
        'level_entity_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/level-general') {
      const body = await readJsonBody(req);
      const ledger = updateLevelGeneralFeedback(
        activeCtx,
        cache,
        String(body.levelId || ''),
        String(body.text ?? '')
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/capture') {
      const body = await readJsonBody(req);
      const rawStatus = typeof body.status === 'string' ? body.status : '';
      const isResolvingWhole = rawStatus === 'approved' || rawStatus === 'resolved';
      const rel = String(body.rel || '');
      const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () => {
        const ledger = updateCaptureReview(activeCtx, cache, body as Parameters<typeof updateCaptureReview>[2]);
        if (isResolvingWhole && rel) {
          return maybeAutoArchiveCapture(activeCtx, cache, rel);
        }
        return { ledger, autoArchived: false, rel };
      });
      if (out.autoArchived && ctx?.gameDir === activeCtx.gameDir) {
        captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
      }
      broadcastLedgerUpdate(out.autoArchived ? 'capture_archive' : 'capture_verdict');
      return sendJson(res, 200, out);
    }
    if (method === 'POST' && pathname === '/api/ledger/capture/restore') {
      const body = (await readJsonBody(req)) as Parameters<typeof restoreCaptureState>[2];
      const ledger = restoreCaptureState(activeCtx, cache, body);
      broadcastLedgerUpdate('capture_restored');
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/capture/annotation') {
      const body = await readJsonBody(req, 16 * 1024 * 1024);
      const rel = String(body.rel || '');
      const annIn = (body.annotation || {}) as Record<string, unknown>;
      const cropPngBase64 = typeof body.cropPngBase64 === 'string' ? body.cropPngBase64 : '';
      const overviewPngBase64 = typeof body.overviewPngBase64 === 'string' ? body.overviewPngBase64 : '';
      const clearAgentFix = body.clearAgentFix === true;
      const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () => {
        let result = upsertCaptureAnnotation(activeCtx, cache, {
          rel,
          annotation: annIn as Parameters<typeof upsertCaptureAnnotation>[2]['annotation'],
          clearAgentFix,
        });
        if (cropPngBase64) {
          const cropRel = saveCropPng(activeCtx, result.annotation.id, cropPngBase64);
          result = upsertCaptureAnnotation(activeCtx, cache, {
            rel,
            annotation: { ...result.annotation, crop_image: cropRel },
          });
        }
        if (overviewPngBase64 && rel) {
          try {
            const ovRel = saveOverviewPng(activeCtx, rel, overviewPngBase64);
            result.ledger = setCaptureOverviewImage(activeCtx, cache, rel, ovRel);
          } catch {
            // Non-fatal overview save failure
          }
        }
        if (result.annotation.status === 'resolved' && rel) {
          const arch = maybeAutoArchiveCapture(activeCtx, cache, rel);
          return { ...result, ledger: arch.ledger, autoArchived: arch.autoArchived, rel: arch.rel };
        }
        return { ...result, autoArchived: false, rel };
      });
      if (out.autoArchived && ctx?.gameDir === activeCtx.gameDir) {
        captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
      }
      broadcastLedgerUpdate(out.autoArchived ? 'capture_archive' : 'capture_annotation');
      return sendJson(res, 200, out);
    }
    if (method === 'DELETE' && pathname === '/api/ledger/capture/annotation') {
      const body = await readJsonBody(req);
      const rel = String(body.rel || '');
      const id = String(body.id || '');
      if (!rel || !id) return sendJson(res, 400, { error: 'Missing rel or id' });
      const { ledger, removedCropImage, removedReferenceImages } = deleteCaptureAnnotation(
        activeCtx,
        cache,
        rel,
        id
      );
      removeCropPngSafe(activeCtx, removedCropImage);
      for (const refRel of removedReferenceImages) {
        removeReferencePngSafe(activeCtx, refRel);
      }
      broadcastLedgerUpdate('capture_annotation');
      return sendJson(res, 200, { ledger });
    }

    // Optional Game Design Self-Analysis Suite (docs/GAME_DESIGN.md, design_rubric.json, design_audit.json)
    if (method === 'GET' && pathname === '/api/design') {
      const payload = await readDesignWorkspacePayload(activeCtx, activeCache);
      return sendJson(res, 200, payload);
    }
    if (method === 'GET' && pathname === '/api/design/events') {
      designDocsWatcher.addClient(req, res);
      return;
    }
    if (method === 'PUT' && pathname === '/api/design/gdd') {
      const body = await readJsonBody(req, 10 * 1024 * 1024);
      const gdd = await writeGddAtomic(activeCtx, String(body.content ?? ''));
      designDocsWatcher.broadcast({ type: 'changed', file: 'GAME_DESIGN.md', ts: Date.now() });
      return sendJson(res, 200, { ok: true, gdd });
    }
    if (method === 'PUT' && pathname === '/api/design/rubric') {
      const body = await readJsonBody(req);
      const rubric = writeDesignRubricAtomic(activeCtx, body as Parameters<typeof writeDesignRubricAtomic>[1]);
      designDocsWatcher.broadcast({ type: 'changed', file: 'design_rubric.json', ts: Date.now() });
      return sendJson(res, 200, { ok: true, rubric });
    }
    if (method === 'POST' && pathname === '/api/design/rubric/reset') {
      const rubric = resetDesignRubric(activeCtx);
      designDocsWatcher.broadcast({ type: 'changed', file: 'design_rubric.json', ts: Date.now() });
      return sendJson(res, 200, { ok: true, rubric });
    }
    if (method === 'POST' && pathname === '/api/design/audit/suggestion') {
      const body = await readJsonBody(req);
      const result = await updateAuditSuggestion(activeCtx, cache, {
        id: String(body.id || ''),
        decision: body.decision as Parameters<typeof updateAuditSuggestion>[2]['decision'],
        edited_change: typeof body.edited_change === 'string' ? body.edited_change : undefined,
        developer_note: typeof body.developer_note === 'string' ? body.developer_note : undefined,
      });
      designDocsWatcher.broadcast({ type: 'changed', file: 'design_audit.json', ts: Date.now() });
      return sendJson(res, 200, { ok: true, ...result });
    }

    // Monte Carlo & Simulation Runs (docs/simulations/*.json + SSE watcher)
    if (method === 'GET' && pathname === '/api/simulations') {
      return sendJson(res, 200, {
        runs: listSimulationRuns(activeCtx),
        hasRunner: Boolean(activeCtx.config.commands?.simulate?.length),
      });
    }
    if (method === 'GET' && pathname === '/api/simulations/events') {
      simulationsWatcher.addClient(req, res);
      return;
    }
    if (method === 'GET' && pathname.startsWith('/api/simulations/')) {
      const file = safeDecodeURIComponent(pathname.slice('/api/simulations/'.length));
      const snapshot = readSimulationRun(activeCtx, file);
      return sendJson(res, 200, { file, snapshot });
    }
    if (method === 'DELETE' && pathname.startsWith('/api/simulations/')) {
      const file = safeDecodeURIComponent(pathname.slice('/api/simulations/'.length));
      deleteSimulationRun(activeCtx, file);
      simulationsWatcher.broadcast({ type: 'deleted', file, ts: Date.now() });
      return sendJson(res, 200, { ok: true });
    }

    // Performance Profiler, Live Telemetry Ingest, Asset Budgets & Process Metrics
    if (method === 'GET' && pathname === '/api/perf') {
      return sendJson(res, 200, {
        runs: listPerfRuns(activeCtx),
        hasRunner: Boolean(activeCtx.config.commands?.benchmark?.length),
        live: isActiveProject ? livePerfBuffer.getSummaryBrief() : null,
      });
    }
    if (method === 'GET' && pathname === '/api/perf/events') {
      perfWatcher.addClient(req, res);
      return;
    }
    if (method === 'GET' && pathname === '/api/perf/live') {
      return sendJson(res, 200, livePerfBuffer.getLiveStatus());
    }
    if (method === 'POST' && pathname === '/api/perf/ingest') {
      applyLocalhostCors(req, res);
      const body = await readJsonBody(req);
      const result = livePerfBuffer.ingestBatch(body, {
        expectedProject: activeCtx.config.project,
        isGameRunning: gameProc?.getStatus().state === 'running',
      });
      return sendJson(res, 200, { ok: true, ...result });
    }
    if (method === 'POST' && pathname === '/api/perf/live/save') {
      const body = await readJsonBody(req);
      const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim() : 'live_capture';
      const saved = await livePerfBuffer.freezeToSnapshot(activeCtx, label);
      perfWatcher.broadcast({ type: 'changed', file: saved.file, ts: Date.now() });
      return sendJson(res, 200, { ok: true, ...saved });
    }
    if (method === 'POST' && pathname === '/api/perf/live/clear') {
      livePerfBuffer.clear();
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'GET' && pathname === '/api/perf/budgets') {
      return sendJson(res, 200, auditAssetBudgets(activeCtx));
    }
    if (method === 'GET' && pathname === '/api/perf/process') {
      const sample = await sampleProcessPerf(gameProc ? gameProc.getStatus() : null);
      return sendJson(res, 200, sample);
    }
    if (method === 'GET' && pathname.startsWith('/api/perf/')) {
      const file = safeDecodeURIComponent(pathname.slice('/api/perf/'.length));
      const snapshot = readPerfRun(activeCtx, file);
      return sendJson(res, 200, { file, snapshot });
    }
    if (method === 'DELETE' && pathname.startsWith('/api/perf/')) {
      const file = safeDecodeURIComponent(pathname.slice('/api/perf/'.length));
      deletePerfRun(activeCtx, file);
      perfWatcher.broadcast({ type: 'deleted', file, ts: Date.now() });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/assets/upload') {
      const body = await readJsonBody(req, 70 * 1024 * 1024);
      const rawName = path.basename(String(body.fileName || '').trim());
      const ext = path.extname(rawName).toLowerCase();
      const ALLOWED_EXTS = new Set([
        '.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif',
        '.glb', '.gltf', '.fbx', '.obj',
        '.wav', '.ogg', '.mp3', '.flac', '.m4a',
      ]);
      if (!rawName || !ALLOWED_EXTS.has(ext) || rawName.startsWith('.') || rawName.includes('..')) {
        return sendJson(res, 400, { error: `Unsupported or invalid asset filename: ${rawName || '(empty)'}` });
      }
      const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
      const rawSubdir = typeof body.subdir === 'string' ? body.subdir.trim().replace(/^\/+|\/+$/g, '') : '';
      const defaultSubdir =
        ext === '.glb' || ext === '.gltf' || ext === '.fbx' || ext === '.obj'
          ? 'models'
          : ext === '.wav' || ext === '.ogg' || ext === '.mp3' || ext === '.flac' || ext === '.m4a'
            ? 'audio'
            : 'textures';
      const subdir = rawSubdir || defaultSubdir;
      if (subdir.includes('..') || subdir.includes('\\') || subdir.split('/').some((s) => !s || s.startsWith('.'))) {
        return sendJson(res, 400, { error: 'Invalid asset subdirectory' });
      }
      const rawB64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
      if (!rawB64) return sendJson(res, 400, { error: 'Empty file payload' });
      const buf = Buffer.from(rawB64, 'base64');
      if (buf.length === 0 || buf.length > 50 * 1024 * 1024) {
        return sendJson(res, 400, { error: 'Asset file size out of bounds (max 50 MB)' });
      }
      fs.mkdirSync(activeCtx.assetsDir, { recursive: true });
      const targetDir = resolveContainedPath(activeCtx.assetsDir, subdir, {
        label: 'asset upload directory',
        allowRoot: true,
        rejectSymlinkLeaf: true,
      });
      fs.mkdirSync(targetDir, { recursive: true });
      const verifiedDir = resolveContainedPath(activeCtx.assetsDir, subdir, {
        label: 'asset upload directory',
        allowRoot: true,
        mustExist: true,
        rejectSymlinkLeaf: true,
      });
      const targetPath = resolveContainedPath(activeCtx.assetsDir, path.join(verifiedDir, safeName), {
        label: 'asset upload file',
        allowRoot: false,
        rejectSymlinkLeaf: true,
      });
      markStudioAssetWrite(`${subdir}/${safeName}`);
      writeFileAtomic(targetPath, buf);
      await rescanAssets(activeCtx, cache);
      broadcastLedgerUpdate('asset_upload');
      const rel = `${subdir}/${safeName}`;
      const item = cache.items.find((i) => i.rel === rel) || null;
      return sendJson(res, 200, { ok: true, rel, item });
    }

    if (method === 'POST' && pathname === '/api/assets/replace') {
      try {
        const body = (await readJsonBody(req, 70 * 1024 * 1024)) as unknown as ReplaceAssetPayload;
        markStudioAssetWrite(body.targetRel);
        const out = await replaceAssetFile(activeCtx, cache, body);
        if (out.requiresConfirmation) {
          return sendJson(res, 200, out);
        }
        activityStore.record(activeCtx.gameDir, {
          kind: 'mcp_tool',
          actor: { kind: 'human', name: 'Studio User' },
          title: `Replaced ${out.repoRel} manually`,
          detail: `${body.fileName ? `Source: ${path.basename(String(body.fileName))}` : 'In-place override'}${
            out.convertedFrom ? ` (converted ${out.convertedFrom} → ${path.extname(out.targetRel)})` : ''
          }${out.integrationNote ? ' · queued Integration check' : ''}`,
          tabId: 'assets',
          targetKey: out.key,
          status: out.approved ? 'ok' : 're-review',
        });
        broadcastLedgerUpdate('asset_replaced');
        broadcastSceneEvent({ type: 'asset_replaced', rel: out.targetRel, repoRel: out.repoRel, ts: Date.now() });
        return sendJson(res, 200, out);
      } catch (err) {
        if (err instanceof AssetReplaceHttpError) {
          return sendJson(res, err.statusCode, err.payload);
        }
        throw err;
      }
    }

    if (method === 'POST' && pathname === '/api/assets/undo-replace') {
      try {
        const body = await readJsonBody(req);
        markStudioAssetWrite();
        const out = await undoReplaceAssetFile(activeCtx, cache, {
          backupId: String(body.backupId || ''),
        });
        activityStore.record(activeCtx.gameDir, {
          kind: 'mcp_tool',
          actor: { kind: 'human', name: 'Studio User' },
          title: `Undid manual replace of ${out.repoRel}`,
          detail: out.removedIntegrationNoteId
            ? 'Restored previous asset, provenance, ledger status, and removed queued Integration check'
            : 'Restored previous asset, provenance, and ledger status',
          tabId: 'assets',
          targetKey: out.key,
          status: 'ok',
        });
        broadcastLedgerUpdate('asset_replace_undone');
        broadcastSceneEvent({ type: 'asset_replaced', rel: out.targetRel, repoRel: out.repoRel, ts: Date.now() });
        return sendJson(res, 200, out);
      } catch (err) {
        if (err instanceof AssetReplaceHttpError) {
          return sendJson(res, err.statusCode, err.payload);
        }
        throw err;
      }
    }

    if (method === 'POST' && pathname === '/api/assets/propose-options') {
      const body = (await readJsonBody(req)) as unknown as ProposeAssetOptionsPayload;
      const out = await proposeAssetOptions(activeCtx, activeCache, body);
      const stats = mcpServer.getConnectionStats(`http://127.0.0.1:${apiPort}/mcp`);
      activityStore.record(activeCtx.gameDir, {
        kind: 'agent_fix',
        actor: {
          kind: 'agent',
          name: stats.lastClient?.name || 'MCP Agent',
          ...(stats.lastClient?.transport ? { transport: stats.lastClient.transport } : {}),
        },
        title: `Proposed ${out.optionCount} option${out.optionCount === 1 ? '' : 's'} for ${out.targetRel}`,
        detail: out.proposal.summary,
        tabId: 'assets',
        targetKey: out.key,
        status: 're-review',
        meta: {
          toolName: 'asset_propose_options',
          optionCount: String(out.optionCount),
          isNewAsset: String(out.isNewAsset),
        },
      });
      if (isActiveProject) {
        broadcastLedgerUpdate('asset_options_proposed');
      } else {
        broadcastProjectQueueUpdated(activeCtx.gameDir);
      }
      return sendJson(res, 200, {
        ok: true,
        key: out.key,
        targetRel: out.targetRel,
        isNewAsset: out.isNewAsset,
        optionCount: out.optionCount,
        proposal: out.proposal,
        item: out.item,
      });
    }

    if (method === 'GET' && pathname === '/api/assets/groups') {
      await ensureFreshAssetsCache(activeCtx, activeCache);
      return sendJson(res, 200, listAssetGroups(activeCache.items));
    }

    if (method === 'POST' && pathname === '/api/assets/groups') {
      const body = (await readJsonBody(req)) as unknown as ManageAssetGroupsPayload;
      const out = manageAssetGroups(activeCtx, activeCache, body);
      if (isActiveProject) {
        broadcastLedgerUpdate('asset_groups');
      } else {
        broadcastProjectQueueUpdated(activeCtx.gameDir);
      }
      return sendJson(res, 200, {
        ok: true,
        groups: out.groups,
        ungroupedCount: out.ungroupedCount,
        updatedKeys: out.updatedKeys,
        ledger: out.ledger,
        items: out.items,
      });
    }

    if (method === 'POST' && pathname === '/api/assets/promote-option') {
      const body = (await readJsonBody(req)) as unknown as PromoteAssetOptionPayload;
      markStudioAssetWrite(body.targetRel);
      const out = await promoteAssetOption(activeCtx, cache, body);
      activityStore.record(activeCtx.gameDir, {
        kind: 'mcp_tool',
        actor: { kind: 'human', name: 'Studio User' },
        title: out.approved
          ? `Picked & approved ${out.targetRel}`
          : `Promoted staging option to ${out.targetRel}`,
        detail: `Promoted ${out.candidateRel}${
          out.cleanedFiles.length > 0 ? ` · cleaned ${out.cleanedFiles.length} staged files` : ''
        }`,
        tabId: 'assets',
        targetKey: out.key,
        status: out.approved ? 'ok' : 're-review',
      });
      broadcastLedgerUpdate('asset_option_promoted');
      return sendJson(res, 200, {
        ok: true,
        key: out.key,
        targetRel: out.targetRel,
        candidateRel: out.candidateRel,
        approved: out.approved,
        cleanedFiles: out.cleanedFiles,
        provenanceUpdated: out.provenanceUpdated,
        ledger: out.ledger,
        items: out.items,
      });
    }

    // Playtest Captures Gallery, Live Watcher (SSE), Sessions, Snap, Ingest & Crop Export
    if (method === 'GET' && pathname === '/api/captures') {
      activeCache.ledger = readLedgerSync(activeCtx.ledgerPath);
      const includeArchived = url.searchParams.get('includeArchived') === '1';
      const captures = listRichCaptures(activeCtx, activeCache.ledger, { includeArchived });
      const sessions = summarizeCaptureSessions(activeCtx, captures, { includeArchived });
      return sendJson(res, 200, {
        captures,
        sessions,
        activeSession: getActiveCaptureSession(activeCtx),
        archivedSessionCount: countArchivedSessions(activeCtx),
      });
    }
    if (method === 'POST' && pathname === '/api/captures/session') {
      const body = await readJsonBody(req);
      const label = typeof body.label === 'string' ? body.label : undefined;
      const activeSession = startCaptureSession(activeCtx, label);
      captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
      return sendJson(res, 200, { ok: true, activeSession });
    }
    if (method === 'POST' && pathname === '/api/captures/session/archive') {
      const body = await readJsonBody(req);
      const session = String(body.session || '').trim();
      const archived = body.archived !== false;
      const targetCache = activeCache;
      const ledger = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
        archiveCaptureSession(activeCtx, targetCache, session, archived)
      );
      if (ctx?.gameDir === activeCtx.gameDir) {
        captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
        broadcastLedgerUpdate('capture_session_archive');
      }
      return sendJson(res, 200, { ok: true, ledger });
    }
    if (method === 'POST' && pathname === '/api/captures/archive') {
      const body = await readJsonBody(req);
      const rel = String(body.rel || '').trim();
      const archived = body.archived !== false;
      const force = body.force === true;
      const targetCache = activeCache;
      if (archived && !force && rel && !isArchivedCaptureRel(rel)) {
        const currentLedger = readLedgerSync(activeCtx.ledgerPath);
        const openIssueCount = countOpenCaptureIssues(currentLedger.capture_reviews?.[rel]);
        if (openIssueCount > 0) {
          return sendJson(res, 409, {
            error: `Resolve ${openIssueCount} open issue${openIssueCount === 1 ? '' : 's'} on this capture before archiving.`,
            openIssueCount,
          });
        }
      }
      const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
        archiveCapture(activeCtx, targetCache, rel, archived)
      );
      if (ctx?.gameDir === activeCtx.gameDir) {
        captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
        broadcastLedgerUpdate('capture_archive');
      }
      return sendJson(res, 200, { ok: true, rel: out.rel, ledger: out.ledger });
    }
    if (method === 'GET' && pathname === '/api/captures/events') {
      captureWatcher.addClient(req, res);
      return;
    }
    if (method === 'GET' && pathname === '/api/captures/watch-status') {
      return sendJson(res, 200, externalCaptureWatcher.getStatus());
    }
    if (method === 'POST' && pathname === '/api/captures/watch-import-existing') {
      const body = await readJsonBody(req);
      const limit = typeof body.limit === 'number' ? body.limit : 1;
      const result = externalCaptureWatcher.importRecentExisting(limit);
      return sendJson(res, 200, {
        ok: true,
        ...result,
        watchStatus: externalCaptureWatcher.getStatus(),
      });
    }
    if (method === 'POST' && pathname === '/api/captures/ingest') {
      applyLocalhostCors(req, res);
      const body = await readJsonBody(req, 30 * 1024 * 1024);
      const reqProject =
        typeof body.project === 'string'
          ? body.project
          : String(req.headers['x-mise-project'] || url.searchParams.get('project') || '');
      const resolvedTarget = resolveCaptureTargetCtx(activeCtx, reqProject);
      if (!resolvedTarget) {
        return sendJson(res, 200, { ok: true, ignored: true, reason: 'project_mismatch' });
      }
      const { targetCtx, isActive } = resolvedTarget;
      const ingested = ingestPlaytestCapture(
        targetCtx,
        {
          pngBase64: String(body.pngBase64 || ''),
          namePrefix: typeof body.namePrefix === 'string' ? body.namePrefix : 'playtest',
          session: typeof body.session === 'string' ? body.session : undefined,
          meta:
            body.meta && typeof body.meta === 'object'
              ? (body.meta as Partial<CaptureMeta>)
              : undefined,
        },
        {
          getRecentLogTail: () => (isActive ? gameProc?.getRecentLogTail(12) ?? [] : []),
        }
      );
      if (isActive) {
        captureWatcher.broadcast({ type: 'added_or_updated', rel: ingested.rel, ts: Date.now() });
        notifyWebCaptureIngested(ingested);
      }
      activityStore.record(targetCtx.gameDir, {
        kind: 'capture_added',
        actor: { kind: 'system', name: 'Studio' },
        title: `Captured ${path.basename(ingested.rel)}`,
        detail: ingested.meta?.level_id ? `Level ${ingested.meta.level_id}` : 'Saved to Captures inbox',
        tabId: 'captures',
        targetKey: ingested.rel,
        status: 'ok',
      });
      return sendJson(res, 200, ingested);
    }
    if (method === 'POST' && pathname === '/api/captures/ingest-media') {
      applyLocalhostCors(req, res);
      const rawBuf = await readRawBody(req, 100 * 1024 * 1024);
      const headerFilename = String(req.headers['x-mise-filename'] || url.searchParams.get('filename') || '').trim();
      const headerSession = String(req.headers['x-mise-session'] || url.searchParams.get('session') || '').trim() || undefined;
      const headerProject = String(req.headers['x-mise-project'] || url.searchParams.get('project') || '').trim();
      const headerMetaRaw = String(req.headers['x-mise-meta'] || '').trim();
      let parsedMeta: (Partial<CaptureMeta> & Record<string, unknown>) | undefined;
      if (headerMetaRaw) {
        try {
          const decoded = headerMetaRaw.startsWith('{')
            ? headerMetaRaw
            : decodeURIComponent(headerMetaRaw);
          const obj = JSON.parse(decoded);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            parsedMeta = obj as Partial<CaptureMeta> & Record<string, unknown>;
          }
        } catch {
          // ignore malformed optional meta header
        }
      }
      const resolvedTarget = resolveCaptureTargetCtx(activeCtx, headerProject);
      if (!resolvedTarget) {
        return sendJson(res, 200, { ok: true, ignored: true, reason: 'project_mismatch' });
      }
      const { targetCtx, isActive } = resolvedTarget;
      const ingested = ingestPlaytestMedia(
        targetCtx,
        {
          filename: headerFilename || 'capture.mp4',
          buffer: rawBuf,
          session: headerSession,
          meta: parsedMeta,
        },
        {
          getRecentLogTail: () => (isActive ? gameProc?.getRecentLogTail(12) ?? [] : []),
        }
      );
      if (isActive) {
        captureWatcher.broadcast({ type: 'added_or_updated', rel: ingested.rel, ts: Date.now() });
        notifyWebCaptureIngested(ingested);
      }
      activityStore.record(targetCtx.gameDir, {
        kind: 'capture_added',
        actor: { kind: 'system', name: 'Studio' },
        title: `Imported ${path.basename(ingested.rel)}`,
        detail:
          ingested.mediaType === 'video'
            ? 'Video clip added to Captures'
            : ingested.meta?.level_id || ingested.meta?.scene
              ? `Scene ${ingested.meta.level_id || ingested.meta.scene}`
              : 'Saved to Captures inbox',
        tabId: 'captures',
        targetKey: ingested.rel,
        status: 'ok',
      });
      return sendJson(res, 200, ingested);
    }
    if (method === 'POST' && pathname === '/api/captures/snap') {
      const body = await readJsonBody(req);
      const result = await snapLiveCapture(activeCtx, {
        pause: Boolean(body.pause),
        namePrefix: typeof body.namePrefix === 'string' ? body.namePrefix : 'playtest',
        includeUi: typeof body.includeUi === 'boolean' ? body.includeUi : undefined,
        requestWebCapture: (params) => requestWebCaptureViaSse(params),
        getRecentLogTail: () => gameProc?.getRecentLogTail(12) ?? [],
      } as Parameters<typeof snapLiveCapture>[1]);
      if (result.ok && result.rel) {
        captureWatcher.broadcast({ type: 'added_or_updated', rel: result.rel, ts: Date.now() });
        activityStore.record(activeCtx.gameDir, {
          kind: 'capture_added',
          actor: { kind: 'system', name: 'Studio' },
          title: `Captured ${path.basename(result.rel)}`,
          detail: result.meta?.level_id ? `Level ${result.meta.level_id}` : 'Snapped live frame',
          tabId: 'captures',
          targetKey: result.rel,
          status: 'ok',
        });
      }
      return sendJson(res, result.ok ? 200 : 503, result);
    }
    if (method === 'POST' && pathname === '/api/captures/crop') {
      const body = await readJsonBody(req, 12 * 1024 * 1024);
      const cropRel = saveCropPng(
        activeCtx,
        String(body.annotationId || ''),
        String(body.pngBase64 || '')
      );
      return sendJson(res, 200, { ok: true, cropRel });
    }
    if (method === 'POST' && pathname === '/api/captures/overview') {
      const body = await readJsonBody(req, 12 * 1024 * 1024);
      const rel = String(body.rel || '').trim();
      const pngBase64 = String(body.pngBase64 || '');
      if (!rel || !pngBase64) {
        return sendJson(res, 400, { error: 'Missing rel or pngBase64' });
      }
      const overviewRel = saveOverviewPng(activeCtx, rel, pngBase64);
      const ledger = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
        setCaptureOverviewImage(activeCtx, cache, rel, overviewRel)
      );
      broadcastLedgerUpdate('capture_annotation');
      return sendJson(res, 200, { ok: true, overviewRel, ledger });
    }
    if (method === 'POST' && pathname === '/api/captures/reference') {
      const body = await readJsonBody(req, 12 * 1024 * 1024);
      const rel = String(body.rel || '').trim();
      const annotationId = String(body.annotationId || '').trim();
      const pngBase64 = String(body.pngBase64 || '');
      if (!pngBase64) {
        return sendJson(res, 400, { error: 'Missing pngBase64' });
      }
      const refId = `ref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const refRel = saveReferencePng(activeCtx, refId, pngBase64);
      if (rel && annotationId) {
        const ledger = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () => {
          const cur = readLedgerSync(activeCtx.ledgerPath);
          const ann = (cur.capture_reviews?.[rel]?.annotations || []).find((a) => a.id === annotationId);
          if (!ann) throw Object.assign(new Error(`Annotation not found: ${annotationId}`), { statusCode: 404 });
          const nextRefs = [...(ann.reference_images || []), refRel].slice(0, 4);
          return upsertCaptureAnnotation(activeCtx, cache, {
            rel,
            annotation: { ...ann, reference_images: nextRefs },
          }).ledger;
        });
        broadcastLedgerUpdate('capture_annotation');
        return sendJson(res, 200, { ok: true, refRel, ledger });
      }
      return sendJson(res, 200, { ok: true, refRel });
    }
    if (method === 'DELETE' && pathname === '/api/captures/reference') {
      const body = await readJsonBody(req);
      const rel = String(body.rel || '').trim();
      const annotationId = String(body.annotationId || '').trim();
      const refRel = String(body.refRel || '').trim();
      if (!rel || !annotationId || !refRel) {
        return sendJson(res, 400, { error: 'Missing rel, annotationId, or refRel' });
      }
      const ledger = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () => {
        const cur = readLedgerSync(activeCtx.ledgerPath);
        const ann = (cur.capture_reviews?.[rel]?.annotations || []).find((a) => a.id === annotationId);
        if (!ann) return cur;
        const nextRefs = (ann.reference_images || []).filter((r) => r !== refRel);
        return upsertCaptureAnnotation(activeCtx, cache, {
          rel,
          annotation: { ...ann, reference_images: nextRefs },
        }).ledger;
      });
      removeReferencePngSafe(activeCtx, refRel);
      broadcastLedgerUpdate('capture_annotation');
      return sendJson(res, 200, { ok: true, ledger });
    }
    if (method === 'POST' && pathname === '/api/captures/bulk') {
      const body = await readJsonBody(req);
      const action = String(body.action || '').trim();
      const rels = Array.isArray(body.rels) ? body.rels.filter((r): r is string => typeof r === 'string') : [];
      if (rels.length === 0) {
        return sendJson(res, 400, { error: 'Provide at least one capture rel in rels[]' });
      }
      if (action === 'resolve') {
        const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () => {
          const ledger = bulkUpdateCaptureStatus(activeCtx, cache, rels, 'approved');
          const arch = bulkArchiveCaptures(activeCtx, cache, rels, true, false);
          return { ok: true, ledger: arch.ledger || ledger, moved: arch.moved, skipped: arch.skipped };
        });
        captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
        broadcastLedgerUpdate('capture_bulk_resolve');
        return sendJson(res, 200, out);
      }
      if (action === 'archive' || action === 'restore') {
        const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
          bulkArchiveCaptures(activeCtx, cache, rels, action === 'archive', body.force === true)
        );
        captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
        broadcastLedgerUpdate('capture_bulk_archive');
        return sendJson(res, 200, { ok: true, ...out });
      }
      if (action === 'delete') {
        const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
          bulkDeleteCaptures(activeCtx, cache, rels)
        );
        captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
        broadcastLedgerUpdate('capture_bulk_delete');
        return sendJson(res, 200, { ok: true, ...out });
      }
      if (action === 'move_session') {
        const targetSession = typeof body.session === 'string' && body.session.trim()
          ? body.session.trim()
          : startCaptureSession(activeCtx);
        const out = await withKeyedLock(canonicalPath(activeCtx.ledgerPath), () =>
          moveCapturesToSession(activeCtx, cache, rels, targetSession)
        );
        captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
        broadcastLedgerUpdate('capture_bulk_move');
        return sendJson(res, 200, { ok: true, ...out });
      }
      return sendJson(res, 400, { error: `Unknown bulk capture action '${action}'` });
    }
    if (method === 'GET' && pathname === '/api/captures/viewpoints') {
      return sendJson(res, 200, { viewpoints: listCaptureViewpoints(activeCtx) });
    }
    if (method === 'POST' && pathname === '/api/captures/viewpoints') {
      const body = await readJsonBody(req);
      const out = upsertCaptureViewpoint(activeCtx, body as Parameters<typeof upsertCaptureViewpoint>[1]);
      return sendJson(res, 200, { ok: true, ...out });
    }
    if (method === 'POST' && pathname === '/api/captures/viewpoints/snap') {
      const body = await readJsonBody(req);
      const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
      const allVps = listCaptureViewpoints(activeCtx);
      const targets = requestedId ? allVps.filter((v) => v.id === requestedId || v.name === requestedId) : allVps;
      if (targets.length === 0) {
        return sendJson(res, 404, { error: requestedId ? `Viewpoint not found: ${requestedId}` : 'No golden viewpoints saved' });
      }
      const results: Array<{ id: string; name: string; ok: boolean; rel?: string; error?: string }> = [];
      for (const vp of targets) {
        if (vp.camera) {
          await dispatchLiveRpcUnified(activeCtx, 'mise/teleport_camera', {
            ...vp.camera,
            follow_player: false,
          });
          await new Promise((r) => setTimeout(r, 120));
        }
        const snapped = await snapLiveCapture(activeCtx, {
          pause: false,
          namePrefix: `vp_${vp.id}`,
          includeUi: vp.includeUi,
          requestWebCapture: (params) => requestWebCaptureViaSse(params),
          getRecentLogTail: () => gameProc?.getRecentLogTail(12) ?? [],
        } as Parameters<typeof snapLiveCapture>[1]);
        if (snapped.ok && snapped.rel) {
          captureWatcher.broadcast({ type: 'added_or_updated', rel: snapped.rel, ts: Date.now() });
        }
        results.push({ id: vp.id, name: vp.name, ok: snapped.ok, rel: snapped.rel, error: snapped.error });
      }
      return sendJson(res, results.some((r) => r.ok) ? 200 : 503, { ok: results.every((r) => r.ok), results });
    }
    if (method === 'DELETE' && pathname.startsWith('/api/captures/viewpoints/')) {
      const vpId = safeDecodeURIComponent(pathname.slice('/api/captures/viewpoints/'.length));
      const out = deleteCaptureViewpoint(activeCtx, vpId);
      return sendJson(res, out.deleted ? 200 : 404, { ok: out.deleted, ...out });
    }
    if (method === 'DELETE' && pathname.startsWith('/api/captures/')) {
      const rel = safeDecodeURIComponent(pathname.slice('/api/captures/'.length));
      const ledger = deleteCaptureBundle(activeCtx, cache, rel);
      captureWatcher.broadcast({ type: 'removed', rel, ts: Date.now() });
      broadcastLedgerUpdate('capture_deleted');
      return sendJson(res, 200, { ok: true, ledger });
    }

    // Managed Game Process (Play / Stop / Restart / Live Logs) & Change Tracker
    if (method === 'GET' && pathname === '/api/game/logs/events') {
      gameLogSse.add(
        req,
        res,
        {
          type: 'connected',
          project: activeCtx.config.project,
          ts: Date.now(),
        },
        { cors: true }
      );
      return;
    }
    if (method === 'GET' && pathname === '/api/game/status') {
      const since = Number(url.searchParams.get('since') || 0);
      const rawLevel = url.searchParams.get('level');
      const rawStream = url.searchParams.get('stream');
      const level = rawLevel === 'info' || rawLevel === 'warn' || rawLevel === 'error' ? rawLevel : undefined;
      const stream =
        rawStream === 'stdout' ||
        rawStream === 'stderr' ||
        rawStream === 'system' ||
        rawStream === 'browser' ||
        rawStream === 'unity'
          ? rawStream
          : undefined;
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      return sendJson(res, 200, proc.getStatus(since, { level, stream }));
    }
    if (method === 'POST' && pathname === '/api/game/logs/ingest') {
      applyLocalhostCors(req, res);
      const body = await readJsonBody(req);
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      const projectHeader = String(req.headers['x-mise-project'] || body.project || '').trim();
      if (projectHeader && projectHeader !== activeCtx.config.project) {
        return sendJson(res, 200, {
          ok: true,
          ignored: true,
          reason: 'project_mismatch',
          accepted: 0,
          errorCount: proc.getStatus().errorCount,
        });
      }
      const entries = Array.isArray(body.entries)
        ? body.entries
        : typeof body.message === 'string'
          ? [body]
          : [];
      const result = proc.pushIngestedLogs(entries);
      return sendJson(res, 200, { ok: true, ...result });
    }
    if (method === 'POST' && pathname === '/api/game/start') {
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      startCaptureSession(activeCtx);
      captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
      return sendJson(res, 200, await proc.startAndWait());
    }
    if (method === 'POST' && pathname === '/api/game/stop') {
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      const stopped = await proc.stop();
      liveBridgeState = null;
      pendingLiveCommands.length = 0;
      pendingBootJump = null;
      broadcastSceneEvent({ type: 'live_disconnected', ts: Date.now() });
      return sendJson(res, 200, stopped);
    }
    if (method === 'POST' && pathname === '/api/game/restart') {
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      liveBridgeState = null;
      pendingLiveCommands.length = 0;
      pendingBootJump = null;
      startCaptureSession(activeCtx);
      captureWatcher.broadcast({ type: 'session_changed', ts: Date.now() });
      return sendJson(res, 200, await proc.restart());
    }
    if (method === 'POST' && pathname === '/api/game/clear-logs') {
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      return sendJson(res, 200, proc.clearLogs());
    }
    if (method === 'GET' && pathname === '/api/game/preflight') {
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      const force = url.searchParams.get('refresh') === '1';
      await probeToolchainsAsync(force);
      return sendJson(res, 200, proc.getPreflight(false));
    }
    if (method === 'POST' && pathname === '/api/game/setup') {
      const body = (await readJsonBody(req)) as { mode?: 'deps' | 'runtime-install' | 'custom-setup' };
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      return sendJson(res, 200, await proc.runSetup(body.mode));
    }
    if (method === 'POST' && pathname === '/api/game/install') {
      const proc = gameProc;
      if (!proc) return sendJson(res, 409, { error: 'No active project' });
      return sendJson(res, 200, await proc.installDependencies());
    }
    if (method === 'POST' && pathname === '/api/unity/open-editor') {
      const result = await focusOrOpenUnityEditor(activeCtx.gameDir, {
        liveConnected: isSseLiveBridgeActive(),
      });
      return sendJson(res, 200, result);
    }
    if (method === 'POST' && pathname === '/api/godot/open-editor') {
      const result = await focusOrOpenGodotEditor(activeCtx.gameDir, {
        liveConnected: isSseLiveBridgeActive(),
      });
      return sendJson(res, 200, result);
    }
    if (method === 'GET' && pathname === '/api/godot/scenes') {
      const scenes = discoverGodotTscnScenes(activeCtx);
      return sendJson(res, 200, { scenes });
    }
    if (method === 'GET' && pathname === '/api/changes') {
      const summary = await getChangesSummary(activeCtx, activeCache);
      return sendJson(res, 200, summary);
    }
    if (method === 'GET' && pathname === '/api/project/info') {
      const info = await collectProjectInfo(activeCtx, cache);
      return sendJson(res, 200, info);
    }
    if (method === 'GET' && pathname === '/api/project/setup-prompt') {
      const payload = getProjectSetupPrompt(activeCtx);
      return sendJson(res, 200, payload);
    }
    if (method === 'GET' && pathname === '/api/overview') {
      await ensureFreshAssetsCache(activeCtx, cache);
      const lastSeenAt = activityStore.getLastSeenAt(activeCtx.gameDir);
      const [changes, recentCommits, customTabsRes] = await Promise.all([
        getChangesSummary(activeCtx, cache),
        getRecentGitCommits(activeCtx.gameDir, 25, lastSeenAt, {
          assetsDir: activeCtx.config.assetsDir,
          dataDir: activeCtx.config.dataDir,
          stagingDir: activeCtx.config.stagingDir,
          assetsIgnore: activeCtx.config.assetsIgnore,
        }),
        listCustomTabs(activeCtx).catch(() => null),
      ]);
      const activity = activityStore.list(activeCtx.gameDir, 40);
      const allCaptures = listRichCaptures(activeCtx, cache.ledger, { includeArchived: false });
      const latestCaptures = allCaptures.slice(0, 3).map((cap) => {
        const encoded = cap.rel
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        return {
          rel: cap.rel,
          url: `/api/files/capture/${encoded}?t=${Math.floor(cap.mtimeMs)}`,
          capturedAt: cap.meta?.captured_at || new Date(cap.mtimeMs).toISOString(),
          ...(cap.meta?.level_id ? { levelId: cap.meta.level_id } : {}),
        };
      });
      const assetsApproved = cache.items.filter((i) => i.status === 'approved').length;
      const assetsUnreviewed = cache.items.filter((i) => i.status === 'unreviewed').length;
      const allDataFiles = listAllTuningFiles(activeCtx);
      const sceneFiles = allDataFiles.filter((f) => /^(scenes|levels|maps|boards)\//i.test(f.rel));
      const suggestedLabs = detectSuggestedLabs(activeCtx);
      const sinceCheckIn = buildSinceCheckInSummary(
        activeCtx,
        cache,
        changes,
        recentCommits,
        lastSeenAt,
        activity
      );
      const customTabDataFiles = Array.from(
        new Set(
          (customTabsRes?.tabs || []).flatMap((t) => [
            ...(t.mcp?.dataFiles || []),
            ...(t.inferredDataFiles || []),
          ])
        )
      );
      const studioDrift = detectStudioDrift(activeCtx, cache, {
        sinceCheckIn,
        recentCommits,
        activity,
        customTabDataFiles,
        hasCustomTabs: (customTabsRes?.tabs.length || 0) > 0,
      });
      const triageInputs = await buildDecisionTriageInputs(
        activeCtx,
        cache,
        lastSeenAt,
        recentCommits,
        studioDrift,
        customTabsRes?.tabs.map((t) => ({ id: t.id, label: t.label })) || null
      );
      const decisionTriage = await getDecisionTriageOverviewState(activeCtx, cache, triageInputs);
      const headSha = recentCommits[0]?.sha || '';
      const dirKey = normalizeDirKey(activeCtx.gameDir);
      const prevHead = lastObservedHeadShaByGameDir.get(dirKey);
      if (headSha) lastObservedHeadShaByGameDir.set(dirKey, headSha);
      const headAdvanced = Boolean(prevHead && headSha && prevHead !== headSha);
      if (
        decisionTriage.mode === 'auto' &&
        decisionTriage.stale &&
        decisionTriage.apiKeyConfigured &&
        decisionTriage.baseline.totalChangedFiles > 0
      ) {
        let latestFileMtimeMs = 0;
        for (const grp of decisionTriage.baseline.groups) {
          for (const f of grp.files) {
            if (typeof f.mtimeMs === 'number' && f.mtimeMs > latestFileMtimeMs) {
              latestFileMtimeMs = f.mtimeMs;
            }
          }
        }
        scheduleAutoTriageForActiveProject(
          activeCtx,
          cache,
          headAdvanced ? 'agent_finished' : 'idle_settle',
          {
            currentFingerprint: decisionTriage.currentFingerprint,
            ...(latestFileMtimeMs > 0 ? { latestFileMtimeMs } : {}),
          }
        );
        decisionTriage.autoTriggerPending = isAutoDecisionTriagePending(activeCtx.gameDir);
      }
      return sendJson(res, 200, {
        changes,
        recentCommits,
        activity,
        latestCaptures,
        counts: {
          assetsTotal: cache.items.length,
          assetsApproved,
          assetsUnreviewed,
          ignoredAssets: cache.ignoredAssetCount || 0,
          dataFiles: allDataFiles.length,
          scenes: sceneFiles.length,
          captures: allCaptures.length,
        },
        suggestedLabs,
        sinceCheckIn,
        studioDrift,
        decisionTriage,
        lastSeenAt,
        updatedAt: new Date().toISOString(),
      });
    }
    if (method === 'POST' && pathname === '/api/overview/seen') {
      const lastSeenAt = activityStore.markSeen(activeCtx.gameDir);
      try {
        captureBaseline(activeCtx, cache, 'manual_checkin');
      } catch {
        // Non-fatal
      }
      return sendJson(res, 200, { ok: true, lastSeenAt });
    }
    if (method === 'GET' && pathname === '/api/decision-triage') {
      const triageInputs = await collectDecisionTriageInputs(activeCtx, cache);
      const state = await getDecisionTriageOverviewState(activeCtx, cache, triageInputs);
      return sendJson(res, 200, state);
    }
    if (method === 'POST' && pathname === '/api/decision-triage/run') {
      const body = (await readJsonBody(req).catch(() => ({}))) as { force?: boolean };
      cancelAutoDecisionTriage(activeCtx.gameDir);
      const triageInputs = await collectDecisionTriageInputs(activeCtx, cache);
      try {
        await runDecisionTriage(activeCtx, cache, {
          ...triageInputs,
          force: Boolean(body.force),
        });
      } catch (err) {
        const state = await getDecisionTriageOverviewState(activeCtx, cache, triageInputs);
        broadcastLedgerUpdate('decision_triage_updated');
        return sendJson(res, 400, {
          ...state,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      const state = await getDecisionTriageOverviewState(activeCtx, cache, triageInputs);
      broadcastLedgerUpdate('decision_triage_updated');
      return sendJson(res, 200, state);
    }
    if (method === 'POST' && pathname === '/api/decision-triage/baseline') {
      await ensureFreshAssetsCache(activeCtx, cache);
      cancelAutoDecisionTriage(activeCtx.gameDir);
      const headRef = await resolveGitCommitRef(activeCtx.gameDir).catch(() => null);
      const baseline = captureBaseline(activeCtx, cache, 'manual_checkin', headRef?.sha ?? null);
      broadcastLedgerUpdate('decision_triage_updated');
      return sendJson(res, 200, {
        ok: true,
        baseline: {
          hasBaseline: true,
          capturedAt: baseline.capturedAt,
          reason: baseline.reason,
          headSha: baseline.headSha ?? null,
          fileCount: Object.keys(baseline.files).length,
        },
      });
    }

    // Editable Asset Pipeline Config, Provenance & Local Library Scanner
    if (method === 'GET' && pathname === '/api/pipeline') {
      return sendJson(res, 200, readPipelinePayload(activeCtx));
    }
    if (method === 'PUT' && pathname === '/api/pipeline') {
      const body = await readJsonBody(req);
      const updated = writePipelineConfigAtomic(activeCtx, body);
      const libPath = updated.config.sourcing.local_library_path?.trim();
      if (libPath) {
        try {
          rememberDefaultLocalLibraryPath(libPath);
        } catch {
          // non-fatal
        }
      }
      return sendJson(res, 200, updated);
    }
    if (method === 'POST' && pathname === '/api/pipeline/scan-local-library') {
      const body = await readJsonBody(req);
      const pipelineCfg = readPipelinePayload(activeCtx).config;
      const libraryPath =
        (typeof body.libraryPath === 'string' && body.libraryPath.trim()) ||
        (pipelineCfg.sourcing.local_library_path || '').trim();
      if (!libraryPath) {
        return sendJson(res, 400, { error: 'No local_library_path provided or configured.' });
      }
      const resolvedLib = canonicalPath(expandTilde(libraryPath));
      const parsedLib = path.parse(resolvedLib);
      if (resolvedLib === parsedLib.root || pathsEqual(resolvedLib, os.homedir())) {
        return sendJson(res, 400, {
          error: 'Refusing to scan filesystem root or home directory; pick a dedicated asset library folder.',
        });
      }
      const outPath = resolveContainedPath(activeCtx.gameDir, 'docs/local_asset_inventory.json', {
        label: 'local asset inventory path',
        allowRoot: false,
        rejectSymlinkLeaf: true,
      });
      const inventory = scanLocalAssetLibrary(libraryPath, outPath);
      try {
        rememberDefaultLocalLibraryPath(libraryPath);
      } catch {
        // non-fatal
      }
      return sendJson(res, 200, {
        ok: true,
        inventoryPath: 'docs/local_asset_inventory.json',
        inventory,
      });
    }
    if (method === 'GET' && pathname === '/api/pipeline/provenance') {
      return sendJson(res, 200, readProvenancePayload(activeCtx));
    }

    // Universal Tuning Data Inspector (schema-agnostic JSON / auto-inferred RON / raw text)
    if (method === 'GET' && pathname === '/api/data/all') {
      const files = listAllTuningFiles(activeCtx);
      return sendJson(res, 200, {
        dataDir: activeCtx.config.dataDir,
        files,
      });
    }
    if (method === 'GET' && pathname === '/api/data/field-context') {
      const rel = url.searchParams.get('path') || '';
      const payload = await resolveDataFieldContext(activeCtx, rel, cache.items);
      return sendJson(res, 200, payload);
    }
    if (method === 'GET' && pathname === '/api/data/file') {
      const rel = url.searchParams.get('path') || '';
      if (!rel) return sendJson(res, 400, { error: 'Missing path query parameter' });
      const doc = await readTuningFile(activeCtx, rel);
      return sendJson(res, 200, doc);
    }
    if (method === 'PUT' && pathname === '/api/data/file') {
      const body = await readJsonBody(req, 10 * 1024 * 1024);
      const savedPath = String(body.path || '');
      if (isActiveProject) {
        markStudioDataWrite(savedPath);
      }
      const doc = await writeTuningFile(activeCtx, {
        path: savedPath,
        mode: body.mode === 'structured' ? 'structured' : 'raw',
        data: body.data,
        rawText: typeof body.rawText === 'string' ? body.rawText : undefined,
        codecKind: typeof body.codecKind === 'string' ? body.codecKind : undefined,
      });
      if (isActiveProject) {
        broadcastSceneEvent({ type: 'data_saved', path: savedPath });
        if (liveBridgeState?.engine?.toLowerCase().startsWith('godot')) {
          enqueueLiveCommand('mise/data_saved', { path: savedPath });
        }
      }
      return sendJson(res, 200, doc);
    }

    // Sidecar Narrative Graph Layout (.mise-maker/narrative-layout.json)
    if (method === 'GET' && pathname === '/api/narrative/layout') {
      const rel = url.searchParams.get('path') || '';
      if (!rel) return sendJson(res, 400, { error: 'Missing path query parameter' });
      const layout = readNarrativeFileLayout(activeCtx, rel);
      return sendJson(res, 200, { path: rel, ...layout });
    }
    if (method === 'PUT' && pathname === '/api/narrative/layout') {
      const body = await readJsonBody(req);
      const rel = String(body.path || '');
      const saved = writeNarrativeFileLayout(activeCtx, rel, {
        nodes: (body.nodes && typeof body.nodes === 'object' ? body.nodes : {}) as Record<
          string,
          { x: number; y: number }
        >,
        viewport:
          body.viewport && typeof body.viewport === 'object'
            ? (body.viewport as { panX: number; panY: number; zoom: number })
            : undefined,
        validNodeIds: Array.isArray(body.validNodeIds)
          ? body.validNodeIds.filter((v): v is string => typeof v === 'string')
          : undefined,
      });
      return sendJson(res, 200, { path: rel, ...saved });
    }

    // Live Scene Transform & Save Sync Stream (for browser games & live preview)
    if (method === 'GET' && pathname === '/api/scene/events') {
      sceneSse.add(
        req,
        res,
        {
          type: 'connected',
          project: activeCtx.config.project,
          gameDir: activeCtx.gameDir,
          ts: Date.now(),
        },
        { cors: true }
      );
      return;
    }
    if (method === 'POST' && pathname === '/api/scene/live-transform') {
      applyLocalhostCors(req, res);
      const body = await readJsonBody(req);
      const event = {
        type: 'transform',
        file: String(body.file || ''),
        entityId: String(body.entityId || ''),
        kind: typeof body.kind === 'string' ? body.kind : undefined,
        position: Array.isArray(body.position) ? body.position : undefined,
        rotation: Array.isArray(body.rotation) ? body.rotation : undefined,
        scale: Array.isArray(body.scale) ? body.scale : undefined,
        col: typeof body.col === 'number' ? body.col : undefined,
        row: typeof body.row === 'number' ? body.row : undefined,
        props: body.props && typeof body.props === 'object' ? body.props : undefined,
        ts: Date.now(),
      };
      broadcastSceneEvent(event);
      if (liveBridgeState?.engine?.toLowerCase().startsWith('godot')) {
        // Coalesce pending transform commands per entity so polling heartbeats stay fresh
        for (let i = pendingLiveCommands.length - 1; i >= 0; i--) {
          if (
            pendingLiveCommands[i].method === 'mise/set_transform' &&
            pendingLiveCommands[i].params.entityId === event.entityId
          ) {
            pendingLiveCommands.splice(i, 1);
          }
        }
        enqueueLiveCommand('mise/set_transform', event);
      }
      if (body.forwardToBevy) {
        void callBevyRemote(activeCtx, 'mise/set_transform', event, 1200).catch(() => {});
      }
      return sendJson(res, 200, { ok: true, clients: sceneSse.size });
    }

    // Declarative Game Data (via Rust data_codec — zero TS RON parser!)
    if (method === 'GET' && pathname === '/api/data/levels') {
      const files = listDataFiles(activeCtx, 'levels');
      const levelCaptures = listRichCaptures(activeCtx, cache.ledger);
      if (files.length === 0) {
        return sendJson(res, 200, { levels: [], captures: levelCaptures, missing: true });
      }
      try {
        const levels = await Promise.all(
          files.map(async (rel) => ({ path: rel, data: await readSchemaFile(activeCtx, 'level', rel) }))
        );
        return sendJson(res, 200, { levels, captures: levelCaptures });
      } catch (err) {
        return sendJson(res, 200, {
          levels: [],
          captures: levelCaptures,
          missing: true,
          hint: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (method === 'GET' && pathname === '/api/data/sprites') {
      const files = listDataFiles(activeCtx, 'sprites');
      if (files.length === 0) {
        return sendJson(res, 200, { sprites: [], missing: true });
      }
      try {
        const sprites = await Promise.all(
          files.map(async (rel) => ({ path: rel, data: await readSchemaFile(activeCtx, 'sprite', rel) }))
        );
        return sendJson(res, 200, { sprites });
      } catch (err) {
        return sendJson(res, 200, {
          sprites: [],
          missing: true,
          hint: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (method === 'PUT' && pathname === '/api/data/sprites') {
      const body = await readJsonBody(req);
      const rel = typeof body.path === 'string' ? body.path.trim() : '';
      if (!rel) return sendJson(res, 400, { error: 'Missing path field' });
      markStudioDataWrite(rel);
      await writeSchemaFile(activeCtx, 'sprite', rel, body.data);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'GET' && pathname === '/api/data/combat') {
      const combatFiles = listDataFiles(activeCtx, 'combat');
      const weaponsRel = combatFiles.find((f) => /weapons\.(ron|json)$/i.test(f));
      const enemiesRel = combatFiles.find((f) => /enemies\.(ron|json)$/i.test(f));
      if (!weaponsRel) {
        return sendJson(res, 200, {
          weapons: { weapons: [] },
          enemies: { enemies: [] },
          missing: true,
        });
      }
      try {
        const weapons = await readSchemaFile(activeCtx, 'weapons', weaponsRel);
        const enemies = enemiesRel
          ? await readSchemaFile(activeCtx, 'enemies', enemiesRel)
          : { enemies: [] };
        return sendJson(res, 200, { weapons, enemies });
      } catch (err) {
        return sendJson(res, 200, {
          weapons: { weapons: [] },
          enemies: { enemies: [] },
          missing: true,
          hint: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (method === 'PUT' && pathname === '/api/data/combat/weapons') {
      const body = await readJsonBody(req);
      const ext = activeCtx.config.dataFormat === 'json' ? 'json' : 'ron';
      const rel = `combat/weapons.${ext}`;
      markStudioDataWrite(rel);
      await writeSchemaFile(activeCtx, 'weapons', rel, body);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'PUT' && pathname === '/api/data/combat/enemies') {
      const body = await readJsonBody(req);
      const ext = activeCtx.config.dataFormat === 'json' ? 'json' : 'ron';
      const rel = `combat/enemies.${ext}`;
      markStudioDataWrite(rel);
      await writeSchemaFile(activeCtx, 'enemies', rel, body);
      return sendJson(res, 200, { ok: true });
    }

    // Universal Live Bridge State Heartbeat (works for browser & native games via HTTP + SSE)
    if (method === 'POST' && pathname === '/api/game/live-state') {
      applyLocalhostCors(req, res);
      const body = await readJsonBody(req);
      const expectedProject = activeCtx.config.project;
      const incomingProject = typeof body.project === 'string' && body.project.trim() ? body.project.trim() : null;
      const incomingSceneRaw =
        typeof body.level_id === 'string' && body.level_id.trim()
          ? body.level_id.trim()
          : typeof body.scene === 'string' && body.scene.trim()
            ? body.scene.trim()
            : null;
      if (expectedProject && incomingProject && incomingProject !== expectedProject) {
        return sendJson(res, 200, { ok: true, ignored: true, reason: 'project_mismatch' });
      }
      if (expectedProject && !incomingProject && incomingSceneRaw) {
        const KNOWN_DEMO_SCENES = new Set(['sunstone-keep', 'cinder-hop', 'hexbound', 'lantern-ward', 'ashenvale-chronicles', 'driftline', 'ember-vale']);
        const normScene = incomingSceneRaw.toLowerCase().replace(/_/g, '-');
        const normProj = expectedProject.toLowerCase().replace(/_/g, '-');
        if (KNOWN_DEMO_SCENES.has(normScene) && normScene !== normProj) {
          return sendJson(res, 200, { ok: true, ignored: true, reason: 'foreign_demo_scene' });
        }
      }
      if (body.disconnected === true) {
        liveBridgeState = null;
        pendingLiveCommands.length = 0;
        pendingBootJump = null;
        return sendJson(res, 200, { ok: true, connected: false, commands: [] });
      }
      const prev = liveBridgeState;
      const caps = Array.isArray(body.capabilities)
        ? body.capabilities.filter((c): c is string => typeof c === 'string')
        : prev?.capabilities ?? [];
      const checkpoints =
        body.checkpoints !== undefined
          ? sanitizeLiveCheckpoints(body.checkpoints)
          : prev?.checkpoints ?? [];
      const camRaw =
        body.camera && typeof body.camera === 'object' ? (body.camera as Record<string, unknown>) : null;
      const playerRaw =
        body.player && typeof body.player === 'object' ? (body.player as Record<string, unknown>) : null;
      const posArr = Array.isArray(camRaw?.position) ? camRaw.position : null;
      const pos2dX = posArr && posArr.length === 2 ? Number(posArr[0]) : undefined;
      const pos2dY = posArr && posArr.length === 2 ? Number(posArr[1]) : undefined;
      liveBridgeState = {
        engine: typeof body.engine === 'string' && body.engine.trim() ? body.engine.trim() : prev?.engine || 'game',
        level_id: incomingSceneRaw || prev?.level_id || activeCtx.config.defaultLevel || 'default',
        paused: typeof body.paused === 'boolean' ? body.paused : prev?.paused ?? false,
        show_gizmos: typeof body.show_gizmos === 'boolean' ? body.show_gizmos : prev?.show_gizmos ?? false,
        god_mode: typeof body.god_mode === 'boolean' ? body.god_mode : prev?.god_mode ?? false,
        capabilities: caps,
        checkpoints,
        camera: {
          x: Number(camRaw?.x ?? pos2dX ?? prev?.camera.x ?? 0) || 0,
          y: Number(camRaw?.y ?? pos2dY ?? prev?.camera.y ?? 0) || 0,
          zoom: Number(camRaw?.zoom ?? prev?.camera.zoom ?? 1) || 1,
          ...(typeof camRaw?.width === 'number' && Number.isFinite(camRaw.width) ? { width: camRaw.width } : prev?.camera.width ? { width: prev.camera.width } : {}),
          ...(typeof camRaw?.height === 'number' && Number.isFinite(camRaw.height) ? { height: camRaw.height } : prev?.camera.height ? { height: prev.camera.height } : {}),
          ...(posArr && posArr.length >= 3
            ? { position: [Number(posArr[0]) || 0, Number(posArr[1]) || 0, Number(posArr[2]) || 0] as [number, number, number] }
            : prev?.camera.position && !(posArr && posArr.length === 2)
              ? { position: prev.camera.position }
              : {}),
          ...(Array.isArray(camRaw?.target) && camRaw.target.length >= 3
            ? { target: [Number(camRaw.target[0]) || 0, Number(camRaw.target[1]) || 0, Number(camRaw.target[2]) || 0] as [number, number, number] }
            : prev?.camera.target
              ? { target: prev.camera.target }
              : {}),
          ...(Array.isArray(camRaw?.rotation) && camRaw.rotation.length >= 3
            ? { rotation: [Number(camRaw.rotation[0]) || 0, Number(camRaw.rotation[1]) || 0, Number(camRaw.rotation[2]) || 0] as [number, number, number] }
            : prev?.camera.rotation
              ? { rotation: prev.camera.rotation }
              : {}),
          ...(typeof camRaw?.fov === 'number' && Number.isFinite(camRaw.fov) ? { fov: camRaw.fov } : prev?.camera.fov ? { fov: prev.camera.fov } : {}),
          ...(typeof camRaw?.aspect === 'number' && Number.isFinite(camRaw.aspect) ? { aspect: camRaw.aspect } : prev?.camera.aspect ? { aspect: prev.camera.aspect } : {}),
          ...(typeof camRaw?.near === 'number' && Number.isFinite(camRaw.near) ? { near: camRaw.near } : prev?.camera.near ? { near: prev.camera.near } : {}),
          ...(typeof camRaw?.far === 'number' && Number.isFinite(camRaw.far) ? { far: camRaw.far } : prev?.camera.far ? { far: prev.camera.far } : {}),
        },
        player: playerRaw
          ? {
              x: Number(playerRaw.x ?? 0) || 0,
              y: Number(playerRaw.y ?? 0) || 0,
              elevation: Number(playerRaw.elevation ?? 0) || 0,
              hp: Number(playerRaw.hp ?? 100) || 0,
              max_hp: Number(playerRaw.max_hp ?? 100) || 100,
              stamina: Number(playerRaw.stamina ?? 100) || 0,
              weapon: typeof playerRaw.weapon === 'string' ? playerRaw.weapon : '',
              state: typeof playerRaw.state === 'string' ? playerRaw.state : 'active',
            }
          : prev?.player,
        updatedAt: Date.now(),
      };
      if (body.consumed_boot_jump === true) {
        pendingBootJump = null;
      } else if (pendingBootJump) {
        const expired = Date.now() - pendingBootJump.armedAt > PENDING_BOOT_JUMP_TTL_MS;
        if (expired || !pathsEqual(pendingBootJump.gameDir, activeCtx.gameDir)) {
          if (expired) pendingBootJump = null;
        } else {
          const bootMethod = resolveJumpDispatchMethod(pendingBootJump.target, liveBridgeState.capabilities);
          if (bootMethod) {
            const bootParams = buildJumpRpcParams(bootMethod, pendingBootJump.target, {
              ...(pendingBootJump.uid ? { review_uid: pendingBootJump.uid } : {}),
              ...(pendingBootJump.meta || {}),
            });
            enqueueLiveCommand(bootMethod, bootParams);
            broadcastSceneEvent({
              type: 'live_command',
              method: bootMethod,
              params: bootParams,
            });
            pendingBootJump = null;
          }
        }
      }
      const commands = drainPendingLiveCommands();
      return sendJson(res, 200, {
        ok: true,
        connected: true,
        commands,
        capture: activeCtx.config.capture,
        snapshot: buildLiveBridgeSnapshot(),
      });
    }

    if (method === 'POST' && pathname === '/api/game/verify-jump') {
      const body = await readJsonBody(req);
      let target: VerifyTarget | undefined;
      try {
        target = validateVerifyTargetInput(body.target);
      } catch (err) {
        return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      if (!target) {
        return sendJson(res, 400, { error: 'Missing or empty verify target.' });
      }
      const reviewUid = typeof body.reviewUid === 'string' && body.reviewUid.trim() ? body.reviewUid.trim() : undefined;
      const result = await executeVerifyJump(activeCtx, target, {
        autoStart: body.autoStart === true,
        reviewUid,
      });
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/game/verify-jump-next') {
      applyLocalhostCors(req, res);
      const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
      const { ledger, items } = await ensureFreshAssetsCache(activeCtx, cache);
      const inbox = buildInboxBuckets(ledger, items);
      const captureMetaByRel = new Map<string, CaptureMeta | null>();
      if (inbox.reVerify.some((it) => it.captureRel)) {
        try {
          for (const cap of listRichCaptures(activeCtx, ledger)) {
            captureMetaByRel.set(cap.rel, cap.meta);
          }
        } catch {
          // ignore capture metadata scan errors
        }
      }
      const jumpable = inbox.reVerify
        .map((item) => {
          const capMeta = item.captureRel ? captureMetaByRel.get(item.captureRel) ?? null : null;
          const resolved = resolveEffectiveVerifyTarget(
            { agentFix: item.agentFix, pin: item.pin, annotation: item.annotation },
            capMeta
          );
          return resolved ? { item, resolved } : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      if (jumpable.length === 0) {
        return sendJson(res, 200, { ok: false, reason: 'no_jumpable_items', total: 0 });
      }
      const curUid =
        typeof body.currentUid === 'string' && body.currentUid.trim()
          ? body.currentUid.trim()
          : lastJumpedReviewUid;
      const curIdx = curUid ? jumpable.findIndex((entry) => entry.item.uid === curUid) : -1;
      const nextIdx = curIdx >= 0 ? (curIdx + 1) % jumpable.length : 0;
      const chosen = jumpable[nextIdx];
      const baseTarget = chosen.resolved.target;
      const enrichedTarget: VerifyTarget = {
        ...baseTarget,
        label: baseTarget.label || `[${nextIdx + 1}/${jumpable.length}] ${chosen.item.title}`,
      };
      const jumpRes = await executeVerifyJump(activeCtx, enrichedTarget, {
        autoStart: body.autoStart === true,
        reviewUid: chosen.item.uid,
        extraMeta: {
          review_index: nextIdx + 1,
          review_total: jumpable.length,
          review_title: chosen.item.title,
          ...(chosen.item.agentFix?.verify_hint ? { verify_hint: chosen.item.agentFix.verify_hint } : {}),
        },
      });
      return sendJson(res, 200, {
        ...jumpRes,
        item: {
          uid: chosen.item.uid,
          section: chosen.item.section,
          key: chosen.item.key,
          title: chosen.item.title,
          ...(chosen.item.agentFix?.verify_hint ? { verifyHint: chosen.item.agentFix.verify_hint } : {}),
        },
        origin: chosen.resolved.origin,
        index: nextIdx,
        total: jumpable.length,
      });
    }

    // Godot 4 1-Click Non-Destructive Bridge (`mise_bridge.gd` + `[autoload]` registration)
    if (method === 'POST' && pathname === '/api/godot/scaffold-bridge') {
      const body = await readJsonBody(req);
      const resPayload = scaffoldGodotBridgeForContext(activeCtx, {
        overwrite: Boolean(body.overwrite),
        registerAutoload: body.registerAutoload !== false,
      });
      if (resPayload.created.length > 0) {
        activityStore.record(activeCtx.gameDir, {
          kind: 'file_changed',
          actor: { kind: 'system', name: 'Studio' },
          title: `Scaffolded ${resPayload.created.join(', ')}`,
          detail: 'Godot 4 Mise Maker bridge Autoload added non-destructively',
          tabId: 'captures',
          status: 'ok',
        });
      }
      return sendJson(res, 200, resPayload);
    }

    // Unity 1-Click Non-Destructive Bridge, Tuning Sync, Scene Mirror & Log Stream Scaffolding
    if (method === 'POST' && pathname === '/api/unity/scaffold-bridge') {
      const body = await readJsonBody(req);
      const resPayload = scaffoldUnityScriptsForContext(activeCtx, {
        bridge: body.bridge !== false,
        tuningSync: Boolean(body.tuningSync),
        sceneSync: Boolean(body.sceneSync),
        logStream: body.logStream !== undefined ? Boolean(body.logStream) : body.bridge !== false,
        overwrite: Boolean(body.overwrite),
      });
      if (resPayload.created.length > 0) {
        activityStore.record(activeCtx.gameDir, {
          kind: 'file_changed',
          actor: { kind: 'system', name: 'Studio' },
          title: `Scaffolded ${resPayload.created.join(', ')}`,
          detail: 'Unity Mise Maker bridge scripts added non-destructively',
          tabId: body.sceneSync && body.bridge === false ? 'levels' : 'captures',
          status: 'ok',
        });
      }
      return sendJson(res, 200, resPayload);
    }

    // Live Runtime Bridge (Universal SSE/HTTP + Bevy Remote Protocol fallback)
    if (method === 'GET' && pathname === '/api/bevy/status') {
      if (isSseLiveBridgeActive()) {
        return sendJson(res, 200, {
          connected: true,
          url: `sse://127.0.0.1:${apiPort}/api/scene/events`,
          result: buildLiveBridgeSnapshot(),
        });
      }
      const resp = await callBevyRemote(activeCtx, 'mise/get_snapshot');
      return sendJson(res, 200, resp);
    }
    if (method === 'POST' && pathname === '/api/bevy/rpc') {
      const body = await readJsonBody(req);
      const rpcMethod = String(body.method || '').trim();
      if (!rpcMethod) return sendJson(res, 400, { error: 'Missing RPC method' });
      if (!isAllowedLiveRpcMethod(rpcMethod)) {
        return sendJson(res, 403, {
          error: `Disallowed RPC method '${rpcMethod}'. Allowed prefixes: ${ALLOWED_LIVE_RPC_PREFIXES.join(', ')}.`,
        });
      }
      const resp = await dispatchLiveRpcUnified(activeCtx, rpcMethod, body.params);
      return sendJson(res, 200, resp);
    }

    // Allowlisted Safe Local Actions
    if (method === 'POST' && pathname === '/api/actions/run') {
      const body = await readJsonBody(req);
      const act = String(body.action || '');
      const result = await runAllowlistedCommand(
        activeCtx,
        cache,
        act,
        (body.params as Record<string, unknown>) || {}
      );
      if (act === 'verify' || act === 'linter' || act === 'promote-seed') {
        broadcastLedgerUpdate(act === 'promote-seed' ? 'promote_seed' : 'verify');
        if (act === 'verify' || act === 'linter') {
          scheduleAutoTriageForActiveProject(activeCtx, cache, 'agent_finished');
        }
      }
      if (
        act === 'verify' ||
        act === 'parity-audit' ||
        act === 'linter' ||
        act === 'simulate' ||
        act === 'benchmark' ||
        act === 'rebuild-credits' ||
        act === 'promote-seed' ||
        act === 'capture-views'
      ) {
        const isCheck = act === 'verify' || act === 'parity-audit' || act === 'linter';
        const titles: Record<string, string> = {
          verify: result.ok ? 'Smoke check and parity audit passed' : 'Smoke check failed',
          'parity-audit': result.ok ? 'World and asset parity audit passed' : 'World and asset parity issues found',
          linter: result.ok ? 'Project checks passed' : 'Project checks failed',
          simulate: result.ok ? 'Simulation run finished' : 'Simulation run failed',
          benchmark: result.ok ? 'Performance benchmark finished' : 'Performance benchmark failed',
          'rebuild-credits': result.ok ? 'Rebuilt assets/CREDITS.md' : 'CREDITS.md rebuild failed',
          'promote-seed': result.ok ? 'Promoted staging candidate' : 'Promote staging failed',
          'capture-views': result.ok ? 'Captured batch screenshots' : 'Batch screenshot capture failed',
        };
        const tabsByAct: Record<string, string> = {
          verify: 'levels',
          'parity-audit': 'levels',
          simulate: 'simulations',
          benchmark: 'performance',
          'rebuild-credits': 'assets',
          'promote-seed': 'assets',
          'capture-views': 'captures',
        };
        activityStore.record(activeCtx.gameDir, {
          kind: isCheck ? 'verify_run' : 'mcp_tool',
          actor: { kind: 'system', name: 'Studio' },
          title: titles[act] || `Action ${act}`,
          detail: result.ok
            ? `Exited 0 in ${(result.durationMs / 1000).toFixed(1)}s`
            : `Exited ${result.exitCode}`,
          tabId: tabsByAct[act],
          status: result.ok ? 'ok' : 'error',
        });
      }
      return sendJson(res, 200, result);
    }

    return sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode || 500;
    const message = err instanceof Error ? err.message : String(err);
    const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : undefined;
    if (res.headersSent) {
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }
    return sendJson(res, status, code ? { error: message, code } : { error: message });
  }
});

server.on('error', (err) => {
  console.error('[mise-maker sidecar] HTTP server error:', err instanceof Error ? err.message : err);
  if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
    process.exit(1);
  }
});

process.on('uncaughtException', (err) => {
  console.error('[mise-maker sidecar] Uncaught exception (kept alive):', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[mise-maker sidecar] Unhandled rejection (kept alive):', reason);
});

// Initial background scan so first UI paint is instant when a project is active
if (ctx) {
  rescanAssets(ctx, cache).catch((err) => {
    console.warn('[sidecar] initial asset scan warning:', err instanceof Error ? err.message : err);
  });
}

server.listen(apiPort, '127.0.0.1', () => {
  console.log(`[mise-maker sidecar] listening on http://127.0.0.1:${apiPort}`);
  if (serveStaticUi) {
    console.log(`[mise-maker sidecar] serving production Studio UI from ${studioDistDir}`);
  }
  console.log(`[mise-maker sidecar] MCP Streamable HTTP ready at http://127.0.0.1:${apiPort}/mcp`);
  if (ctx) {
    console.log(`[mise-maker sidecar] gameDir = ${ctx.gameDir} (${ctx.config.title} / ${ctx.config.genre})`);
  } else {
    console.log('[mise-maker sidecar] running in zero-project launcher mode');
  }
});

let cleaningUp = false;
const cleanup = async (opts?: { notifyRunner?: boolean }) => {
  if (cleaningUp) return;
  cleaningUp = true;
  const forceTimer = setTimeout(() => {
    process.exit(0);
  }, 3000);
  forceTimer.unref();

  try {
    mcpServer.close();
  } catch {
    // ignore
  }
  clearPendingWebCaptureWaiters('Sidecar shutting down.');
  captureWatcher.close();
  externalCaptureWatcher.close();
  customTabsWatcher.close();
  designDocsWatcher.close();
  simulationsWatcher.close();
  perfWatcher.close();
  ledgerSse.closeAll();
  sceneSse.closeAll();
  gameLogSse.closeAll();
  rebindDataDirWatcher(null);
  rebindGodotScenesWatcher(null);
  rebindAssetsDirWatcher(null);
  try {
    server.close();
    server.closeAllConnections?.();
  } catch {
    // ignore
  }
  if (gameProc) await gameProc.stop();
  // When triggered via POST /api/system/shutdown under `node --watch`, exiting
  // this worker leaves the `--watch` supervisor and Vite UI alive unless we
  // notify the enclosing dev-runner to tear down both child process groups.
  if (opts?.notifyRunner && process.platform !== 'win32') {
    const runnerPid = Number(process.env.MISE_MAKER_RUNNER_PID);
    if (Number.isInteger(runnerPid) && runnerPid > 0 && runnerPid !== process.pid) {
      try {
        process.kill(runnerPid, 'SIGTERM');
      } catch {
        // runner already exiting or gone
      }
    }
  }
  clearTimeout(forceTimer);
  process.exit(0);
};
process.on('SIGINT', () => void cleanup());
process.on('SIGTERM', () => void cleanup());
if (process.env.MISE_MAKER_DETACHED === '1') {
  process.on('SIGHUP', () => {});
} else {
  process.on('SIGHUP', () => void cleanup());
}
