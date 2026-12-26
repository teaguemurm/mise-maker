import fs from 'node:fs';
import path from 'node:path';
import type {
  DecisionAnswer,
  DecisionChecklistStep,
  DecisionCommitVerdict,
  DecisionGroupVerdict,
  DecisionNoteMatch,
  DecisionTriageOverviewState,
  DecisionTriageResult,
  DecisionTriageThresholds,
  OverviewCommitSummary,
  StudioDriftReport,
} from '../src/shared/types.ts';
import { writeJsonAtomic } from './atomicFs.ts';
import { getDecisionCacheDir, projectHash } from './decisionBaseline.ts';
import {
  GeminiDecisionsTransport,
  type DecisionApiResponse,
  type DecisionQuestion,
  type DecisionTransport,
} from './decisionClient.ts';
import {
  buildChangeDecisionPacket,
  RUBRIC_VERSION,
  type ChangeDecisionPacket,
  type DecisionOpenItemRef,
  type DecisionTabRef,
} from './decisionPacket.ts';
import { readStoredDecisionSettings, resolveDecisionApiKey } from './decisionSettings.ts';
import type { ResolvedStudioContext } from './config.ts';
import type { LedgerStateCache } from './ledger.ts';
import type { DecisionBaselineSummary } from '../src/shared/types.ts';

const MAX_CACHED_RESULTS = 10;
export const AUTO_FINISH_COALESCE_MS = 2500;
export const AUTO_IDLE_SETTLE_MS = 30_000;

interface DiskDecisionCache {
  version: 1;
  latestFingerprint: string | null;
  entries: DecisionTriageResult[];
  lastError?: { at: string; message: string } | null;
}

const SCOPE_LABELS: Record<0 | 1 | 2 | 3, DecisionTriageResult['scope']['label']> = {
  0: 'Tiny',
  1: 'Focused slice',
  2: 'Multi-system batch',
  3: 'Sweeping overhaul',
};

const SCOPE_CRITERIA = [
  'Tiny / housekeeping: docs, formatting, comments, or minor plumbing with minimal risk.',
  'Focused slice: a single cohesive feature, asset update, or tuning pass easy to verify in one step.',
  'Multi-system batch: touches multiple gameplay, visual, or data systems and should be checkpointed soon.',
  'Sweeping overhaul: broad unverified changes across many systems with high regression risk; split or verify immediately.',
];

const DISPLAY_CRITERIA: Record<'spotlight' | 'standard' | 'fold_plumbing', string> = {
  spotlight:
    'Direct player-facing changes: gameplay mechanics, combat/enemy/player code or tuning, scenes/levels/maps, shaders/lighting/VFX, UI/HUD, or playable visual/audio/3D assets.',
  standard:
    'Supporting non-trivial changes: config/schema updates, custom Studio tabs, mixed code+plumbing, or secondary refactors with indirect player impact.',
  fold_plumbing:
    'Pure internal housekeeping: comments, formatting, README/docs, CI, tests, lockfiles, gitignore, or tooling scripts with zero player-visible impact.',
};

const inflightByGameDir = new Map<string, Promise<DecisionTriageResult>>();
const autoTimerByGameDir = new Map<string, NodeJS.Timeout>();
const lastAutoFingerprintByGameDir = new Map<string, string>();
const lastEditActivityByGameDir = new Map<string, number>();

function canonicalGameDirKey(gameDir: string): string {
  try {
    return fs.realpathSync(gameDir);
  } catch {
    return path.resolve(gameDir);
  }
}

export function recordDecisionEditActivity(gameDir: string, nowMs = Date.now()): void {
  const key = canonicalGameDirKey(gameDir);
  lastEditActivityByGameDir.set(key, nowMs);
  const existing = autoTimerByGameDir.get(key);
  if (existing) {
    clearTimeout(existing);
    autoTimerByGameDir.delete(key);
  }
}

export function cancelAutoDecisionTriage(gameDir?: string): void {
  if (gameDir) {
    const key = canonicalGameDirKey(gameDir);
    const existing = autoTimerByGameDir.get(key);
    if (existing) {
      clearTimeout(existing);
      autoTimerByGameDir.delete(key);
    }
    return;
  }
  for (const timer of autoTimerByGameDir.values()) {
    clearTimeout(timer);
  }
  autoTimerByGameDir.clear();
}

export function isAutoDecisionTriagePending(gameDir: string): boolean {
  return autoTimerByGameDir.has(canonicalGameDirKey(gameDir));
}

export function getDecisionCachePath(gameDir: string): string {
  return path.join(getDecisionCacheDir(), `${projectHash(gameDir)}.cache.json`);
}

function readDiskCache(gameDir: string): DiskDecisionCache {
  const filePath = getDecisionCachePath(gameDir);
  try {
    if (!fs.existsSync(filePath)) {
      return { version: 1, latestFingerprint: null, entries: [], lastError: null };
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<DiskDecisionCache>;
    return {
      version: 1,
      latestFingerprint: typeof raw.latestFingerprint === 'string' ? raw.latestFingerprint : null,
      entries: Array.isArray(raw.entries) ? raw.entries : [],
      lastError: raw.lastError ?? null,
    };
  } catch {
    return { version: 1, latestFingerprint: null, entries: [], lastError: null };
  }
}

function writeDiskCache(gameDir: string, cache: DiskDecisionCache): void {
  writeJsonAtomic(getDecisionCachePath(gameDir), cache, { dirMode: 0o700 });
}

function saveResultToCache(gameDir: string, result: DecisionTriageResult): void {
  const cache = readDiskCache(gameDir);
  const filtered = cache.entries.filter((e) => e.fingerprint !== result.fingerprint);
  filtered.unshift(result);
  writeDiskCache(gameDir, {
    version: 1,
    latestFingerprint: result.fingerprint,
    entries: filtered.slice(0, MAX_CACHED_RESULTS),
    lastError: null,
  });
}

function saveErrorToCache(gameDir: string, message: string): void {
  const cache = readDiskCache(gameDir);
  writeDiskCache(gameDir, {
    ...cache,
    lastError: { at: new Date().toISOString(), message },
  });
}

export function buildTriageQuestions(
  packet: ChangeDecisionPacket
): Record<string, DecisionQuestion> {
  const focusCriteria: Record<string, string> = {};
  for (const tab of packet.activeTabs) {
    if (tab.id === 'home' || tab.id === 'pipeline' || tab.id === 'review') continue;
    focusCriteria[tab.id] = `${tab.label} workspace changes.`;
  }
  focusCriteria.gameplay_code = 'Core gameplay/simulation source code changes requiring playtesting.';
  focusCriteria.plumbing = 'Internal refactoring, tooling, tests, or housekeeping only.';

  const questions: Record<string, DecisionQuestion> = {
    batch_scope: {
      type: 'score',
      instructions:
        'Rate the blast radius and verification risk of this batch of changes since the last baseline.',
      criteria: SCOPE_CRITERIA,
    },
    player_visible_change: {
      type: 'noul',
      instructions:
        'Do these changes include player-visible gameplay, visual, audio, UI, or level changes that a human developer should inspect or playtest?',
      criteria: {
        true_description: 'Affects what the player sees, hears, controls, or experiences in game.',
        false_description: 'Strictly internal code structure, docs, build config, or test files.',
      },
    },
    needs_playtest_capture: {
      type: 'noul',
      instructions:
        'Did these changes affect visuals, shaders, UI/HUD, camera, lighting, animations, or level layout such that a verification playtest or screenshot is warranted?',
      criteria: {
        true_description: 'Visual, layout, UI, shader, lighting, camera, or animation change.',
        false_description: 'Non-visual tuning, audio-only, docs, or internal plumbing.',
      },
    },
    needs_studio_sync: {
      type: 'noul',
      instructions:
        'Did these changes introduce new data files, schema fields, playable assets, or gameplay systems that may not yet be surfaced in Mise Maker bindings or tabs?',
      criteria: {
        true_description: 'New data schemas, large asset drops, or new systems absent from current drift/bindings.',
        false_description: 'Tweaks inside existing files or internal refactors already covered.',
      },
    },
    primary_focus: {
      type: 'choice',
      instructions:
        'Which single workspace or area should the developer inspect first based on these changes?',
      criteria: focusCriteria,
    },
  };

  for (const grp of packet.groups) {
    questions[`group_${grp.slotId}_display`] = {
      type: 'choice',
      instructions: `How prominently should workspace group [${grp.slotId}] (${grp.label}, ${grp.files.length} files) be displayed in the Change Report?`,
      criteria: DISPLAY_CRITERIA,
    };
  }

  for (const commit of packet.commits) {
    questions[`commit_${commit.slotId}_display`] = {
      type: 'choice',
      instructions: `How prominently should commit [${commit.slotId}] (${commit.shortSha}: "${commit.subject}") be displayed in the Change Report?`,
      criteria: DISPLAY_CRITERIA,
    };
  }

  for (const it of packet.openItems.slice(0, 15)) {
    questions[`open_item_${it.slotId}_addressed`] = {
      type: 'noul',
      instructions: `Does the batch of code, data, asset, or commit changes above directly address or resolve open review item [${it.slotId}] (${it.section}: ${it.title})? Answer yes only if the actual modified files, diff excerpts, or commit messages clearly implement or fix what this review item (and any latest reply) asks for.`,
      criteria: {
        true_description: 'Modified files, diffs, or commits clearly implement or fix this specific open review item.',
        false_description: 'Unrelated, or only tangentially touches the same project without addressing this specific item.',
      },
    };
  }

  return questions;
}

function round3(val: number): number {
  return Math.round(val * 1000) / 1000;
}

function matchSourceForOpenItem(
  packet: ChangeDecisionPacket,
  item: DecisionOpenItemRef,
  groupVerdicts: DecisionGroupVerdict[]
): { sourceKind: 'group' | 'commit' | 'batch'; sourceId: string; sourceLabel: string } {
  const keyLower = item.key.toLowerCase();
  // Prefer a group whose files reference the item key or match its workspace tab
  const byPath = packet.groups.find((g) =>
    g.files.some((f) => f.path.toLowerCase().includes(keyLower) || keyLower.includes(f.path.toLowerCase()))
  );
  if (byPath) {
    return { sourceKind: 'group', sourceId: byPath.key, sourceLabel: byPath.label };
  }
  const byTab = packet.groups.find((g) => g.tabId && g.tabId === item.tabId);
  if (byTab) {
    return { sourceKind: 'group', sourceId: byTab.key, sourceLabel: byTab.label };
  }
  const topSpotlight = groupVerdicts.find((g) => g.display === 'spotlight');
  if (topSpotlight) {
    return { sourceKind: 'group', sourceId: topSpotlight.key, sourceLabel: topSpotlight.label };
  }
  if (packet.groups.length > 0) {
    return { sourceKind: 'group', sourceId: packet.groups[0].key, sourceLabel: packet.groups[0].label };
  }
  if (packet.commits.length > 0) {
    const c = packet.commits[0];
    return { sourceKind: 'commit', sourceId: c.sha, sourceLabel: `${c.shortSha} "${c.subject}"` };
  }
  return { sourceKind: 'batch', sourceId: 'batch', sourceLabel: 'Current change batch' };
}

function synthesizeChecklist(parts: {
  packet: ChangeDecisionPacket;
  primaryFocus: { key: string; label: string; tabId?: string };
  groupVerdicts: DecisionGroupVerdict[];
  noteMatches: DecisionNoteMatch[];
  needsPlaytestCapture: { prob: number; triggered: boolean };
  needsStudioSync: { prob: number; triggered: boolean };
}): DecisionChecklistStep[] {
  const steps: DecisionChecklistStep[] = [];
  if (parts.noteMatches.length > 0) {
    steps.push({
      id: 'reconcile',
      kind: 'reconcile',
      label: 'Move likely-fixed items to Your Review',
      detail: `${parts.noteMatches.length} open ${parts.noteMatches.length === 1 ? 'item matches' : 'items match'} this batch`,
      count: parts.noteMatches.length,
      prob: parts.noteMatches[0].matchProb,
    });
  }
  const focusTabId = parts.primaryFocus.tabId;
  const hasNavFocus = Boolean(focusTabId && focusTabId !== 'gameplay_code' && focusTabId !== 'plumbing');
  if (hasNavFocus && focusTabId) {
    const focusGroup = parts.packet.groups.find((g) => g.tabId === focusTabId);
    steps.push({
      id: `focus-${focusTabId}`,
      kind: 'workspace',
      label: `Inspect ${parts.primaryFocus.label}`,
      ...(focusGroup ? { detail: `${focusGroup.files.length} changed`, paths: focusGroup.files.map((f) => f.path) } : {}),
      tabId: focusTabId,
    });
  }
  const secondarySpot = parts.groupVerdicts.find(
    (g) => g.display === 'spotlight' && g.tabId && g.tabId !== focusTabId
  );
  if (secondarySpot && secondarySpot.tabId && steps.length < 4) {
    const secGroup = parts.packet.groups.find((g) => g.key === secondarySpot.key);
    steps.push({
      id: `spot-${secondarySpot.tabId}`,
      kind: 'workspace',
      label: `Review ${secondarySpot.label}`,
      ...(secGroup ? { detail: `${secGroup.files.length} changed`, paths: secGroup.files.map((f) => f.path) } : {}),
      tabId: secondarySpot.tabId,
    });
  }
  if (parts.needsPlaytestCapture.triggered && steps.length < 4) {
    steps.push({
      id: 'playtest',
      kind: 'playtest',
      label: 'Playtest & snap verification frame',
      prob: round3(parts.needsPlaytestCapture.prob),
      tabId: 'captures',
    });
  }
  if (parts.needsStudioSync.triggered && steps.length < 4) {
    steps.push({
      id: 'sync',
      kind: 'sync',
      label: 'Sync Studio tabs & data fields',
      prob: round3(parts.needsStudioSync.prob),
    });
  }
  return steps.slice(0, 4);
}

function scoreToLevel(score: number): 0 | 1 | 2 | 3 {
  if (score < 0.5) return 0;
  if (score < 1.5) return 1;
  if (score < 2.5) return 2;
  return 3;
}

function classifyDisplay(
  ans: DecisionAnswer | undefined,
  thresholds: DecisionTriageThresholds
): { display: 'spotlight' | 'standard' | 'fold_plumbing'; confidence: number; probabilities: Record<string, number> } {
  if (!ans || ans.type !== 'choice') {
    return { display: 'standard', confidence: 0, probabilities: {} };
  }
  if (ans.choice === 'spotlight' && ans.confidence >= thresholds.spotlight) {
    return { display: 'spotlight', confidence: ans.confidence, probabilities: ans.probabilities };
  }
  if (ans.choice === 'fold_plumbing' && ans.confidence >= thresholds.fold) {
    return { display: 'fold_plumbing', confidence: ans.confidence, probabilities: ans.probabilities };
  }
  return { display: 'standard', confidence: ans.confidence, probabilities: ans.probabilities };
}

export function interpretDecisionAnswers(
  packet: ChangeDecisionPacket,
  response: DecisionApiResponse,
  thresholds: DecisionTriageThresholds,
  noteMatches: DecisionNoteMatch[] = [],
  extraUsage?: DecisionApiResponse['usage'],
  extraLatencyMs = 0
): DecisionTriageResult {
  const answers = response.answers;
  const scopeAns = answers.batch_scope;
  const scopeScore = scopeAns?.type === 'score' ? Math.round(scopeAns.score * 100) / 100 : 1;
  const scopeLevel = scoreToLevel(scopeScore);
  const scopeConfidence = scopeAns?.type === 'score' ? scopeAns.confidence : 0;
  const scopeProbs = scopeAns?.type === 'score' ? scopeAns.probabilities : {};

  const noulProb = (id: string): number => {
    const a = answers[id];
    return a?.type === 'noul' ? a.noul : 0;
  };

  const playerVisibleProb = noulProb('player_visible_change');
  const needsCaptureProb = noulProb('needs_playtest_capture');
  const needsSyncProb = noulProb('needs_studio_sync');

  const focusAns = answers.primary_focus;
  const focusKey = focusAns?.type === 'choice' ? focusAns.choice : 'gameplay_code';
  const matchingTab = packet.activeTabs.find((t) => t.id === focusKey);
  const focusLabel = matchingTab
    ? matchingTab.label
    : focusKey === 'plumbing'
      ? 'Housekeeping'
      : 'Gameplay code';

  const groupVerdicts: DecisionGroupVerdict[] = packet.groups.map((g) => {
    const d = classifyDisplay(answers[`group_${g.slotId}_display`], thresholds);
    return {
      groupId: g.slotId,
      key: g.key,
      label: g.label,
      ...(g.tabId ? { tabId: g.tabId } : {}),
      display: d.display,
      confidence: d.confidence,
      probabilities: d.probabilities,
      fileCount: g.files.length,
    };
  });

  const displayRank: Record<DecisionGroupVerdict['display'], number> = {
    spotlight: 0,
    standard: 1,
    fold_plumbing: 2,
  };
  groupVerdicts.sort((a, b) => displayRank[a.display] - displayRank[b.display] || b.confidence - a.confidence);

  const commitVerdicts: DecisionCommitVerdict[] = packet.commits.map((c) => {
    const d = classifyDisplay(answers[`commit_${c.slotId}_display`], thresholds);
    const matchAns = answers[`match_open_commit_${c.slotId}`];
    return {
      sha: c.sha,
      shortSha: c.shortSha,
      subject: c.subject,
      display: d.display,
      confidence: d.confidence,
      probabilities: d.probabilities,
      ...(matchAns?.type === 'noul' ? { matchesOpenProb: matchAns.noul } : {}),
    };
  });
  commitVerdicts.sort((a, b) => displayRank[a.display] - displayRank[b.display] || b.confidence - a.confidence);

  const derivedNoteMatches: DecisionNoteMatch[] = [];
  if (noteMatches.length > 0) {
    derivedNoteMatches.push(...noteMatches);
  } else {
    for (const it of packet.openItems.slice(0, 15)) {
      const ans = answers[`open_item_${it.slotId}_addressed`];
      if (!ans || ans.type !== 'noul' || ans.noul < thresholds.matchNote) continue;
      const src = matchSourceForOpenItem(packet, it, groupVerdicts);
      derivedNoteMatches.push({
        sourceKind: src.sourceKind,
        sourceId: src.sourceId,
        sourceLabel: src.sourceLabel,
        itemUid: it.uid,
        section: it.section,
        key: it.key,
        title: it.title,
        tabId: it.tabId,
        ...(it.annotationId ? { annotationId: it.annotationId } : {}),
        ...(it.customTabId ? { customTabId: it.customTabId } : {}),
        matchProb: round3(ans.noul),
        confidence: round3(ans.confidence),
      });
    }
    derivedNoteMatches.sort((a, b) => b.matchProb - a.matchProb);
  }

  const signals = {
    playerVisible: { prob: playerVisibleProb, triggered: playerVisibleProb >= 0.6 },
    needsPlaytestCapture: { prob: needsCaptureProb, triggered: needsCaptureProb >= 0.6 },
    needsStudioSync: { prob: needsSyncProb, triggered: needsSyncProb >= 0.6 },
  };
  const primaryFocus = {
    key: focusKey,
    label: focusLabel,
    ...(matchingTab ? { tabId: matchingTab.id } : {}),
    confidence: focusAns?.type === 'choice' ? focusAns.confidence : 0,
    probabilities: focusAns?.type === 'choice' ? focusAns.probabilities : {},
  };
  const checklist = synthesizeChecklist({
    packet,
    primaryFocus,
    groupVerdicts,
    noteMatches: derivedNoteMatches,
    needsPlaytestCapture: signals.needsPlaytestCapture,
    needsStudioSync: signals.needsStudioSync,
  });

  const inputTokens = response.usage.inputTokens + (extraUsage?.inputTokens || 0);
  const outputTokens = response.usage.outputTokens + (extraUsage?.outputTokens || 0);
  const totalTokens = response.usage.totalTokens + (extraUsage?.totalTokens || 0);
  const estimatedUsd = response.usage.estimatedUsd + (extraUsage?.estimatedUsd || 0);

  return {
    fingerprint: packet.fingerprint,
    evaluatedAt: new Date().toISOString(),
    model: packet.model,
    rubricVersion: RUBRIC_VERSION,
    baselineCapturedAt: packet.baseline.capturedAt,
    baselineReason: packet.baseline.reason,
    scope: {
      score: scopeScore,
      level: scopeLevel,
      label: SCOPE_LABELS[scopeLevel],
      confidence: scopeConfidence,
      probabilities: scopeProbs,
    },
    signals,
    primaryFocus,
    groupVerdicts,
    commitVerdicts,
    noteMatches: derivedNoteMatches,
    checklist,
    rawAnswers: answers,
    usage: { inputTokens, outputTokens, totalTokens, estimatedUsd },
    latencyMs: response.latencyMs + extraLatencyMs,
  };
}

export async function runDecisionTriage(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  inputs: {
    baselineDelta: DecisionBaselineSummary;
    recentCommits?: OverviewCommitSummary[];
    studioDrift?: StudioDriftReport;
    openItems: DecisionOpenItemRef[];
    activeTabs: DecisionTabRef[];
    force?: boolean;
    transport?: DecisionTransport;
    env?: NodeJS.ProcessEnv;
  }
): Promise<DecisionTriageResult> {
  const settings = readStoredDecisionSettings();
  const model = settings.model;
  const thresholds = settings.thresholds;

  const packet = await buildChangeDecisionPacket(ctx, cache, {
    baselineDelta: inputs.baselineDelta,
    recentCommits: inputs.recentCommits,
    studioDrift: inputs.studioDrift,
    openItems: inputs.openItems,
    activeTabs: inputs.activeTabs,
    model,
  });

  if (!inputs.force) {
    const disk = readDiskCache(ctx.gameDir);
    const hit = disk.entries.find((e) => e.fingerprint === packet.fingerprint);
    if (hit) {
      return { ...hit, fromCache: true };
    }
  }

  const inflightKey = canonicalGameDirKey(ctx.gameDir);
  const existing = inflightByGameDir.get(inflightKey);
  if (existing && !inputs.force) {
    return existing;
  }

  const exec = (async () => {
    const transport =
      inputs.transport ??
      new GeminiDecisionsTransport({
        apiKey: resolveDecisionApiKey(inputs.env ?? process.env, settings).apiKey,
      });

    try {
      const questions = buildTriageQuestions(packet);
      const response = await transport.evaluate({
        model,
        input: packet.input,
        questions,
      });

      const result = interpretDecisionAnswers(packet, response, thresholds);
      saveResultToCache(ctx.gameDir, result);
      return result;
    } catch (err) {
      saveErrorToCache(ctx.gameDir, err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      inflightByGameDir.delete(inflightKey);
    }
  })();

  inflightByGameDir.set(inflightKey, exec);
  return exec;
}

export async function getDecisionTriageOverviewState(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  inputs: {
    baselineDelta: DecisionBaselineSummary;
    recentCommits?: OverviewCommitSummary[];
    studioDrift?: StudioDriftReport;
    openItems: DecisionOpenItemRef[];
    activeTabs: DecisionTabRef[];
    env?: NodeJS.ProcessEnv;
  }
): Promise<DecisionTriageOverviewState> {
  const settings = readStoredDecisionSettings();
  const resolvedKey = resolveDecisionApiKey(inputs.env ?? process.env, settings);
  const packet = await buildChangeDecisionPacket(ctx, cache, {
    baselineDelta: inputs.baselineDelta,
    recentCommits: inputs.recentCommits,
    studioDrift: inputs.studioDrift,
    openItems: inputs.openItems,
    activeTabs: inputs.activeTabs,
    model: settings.model,
    includeExcerpts: false,
  });

  const disk = readDiskCache(ctx.gameDir);
  const exactHit = disk.entries.find((e) => e.fingerprint === packet.fingerprint) || null;
  const fallbackLatest =
    disk.latestFingerprint
      ? disk.entries.find((e) => e.fingerprint === disk.latestFingerprint) || disk.entries[0] || null
      : disk.entries[0] || null;
  const result = exactHit || fallbackLatest;
  const stale = !exactHit && inputs.baselineDelta.totalChangedFiles > 0;
  const running = inflightByGameDir.has(canonicalGameDirKey(ctx.gameDir));

  return {
    mode: settings.mode,
    provider: settings.provider,
    model: settings.model,
    apiKeyConfigured: Boolean(resolvedKey.apiKey),
    apiKeySource: resolvedKey.source,
    running,
    autoTriggerPending: isAutoDecisionTriagePending(ctx.gameDir),
    stale,
    currentFingerprint: packet.fingerprint,
    baseline: inputs.baselineDelta,
    result: result ? { ...result, fromCache: true } : null,
    error: disk.lastError?.message || null,
  };
}

export interface AutoTriageResolvedInputs {
  baselineDelta: DecisionBaselineSummary;
  recentCommits?: OverviewCommitSummary[];
  studioDrift?: StudioDriftReport;
  openItems: DecisionOpenItemRef[];
  activeTabs: DecisionTabRef[];
  currentFingerprint: string;
}

export interface ScheduleAutoTriageOptions {
  reason: 'agent_finished' | 'idle_settle';
  currentFingerprint?: string;
  latestFileMtimeMs?: number;
  finishCoalesceMs?: number;
  idleSettleMs?: number;
  transport?: DecisionTransport;
  env?: NodeJS.ProcessEnv;
  onComplete?: () => void;
}

export function scheduleAutoDecisionTriage(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  resolveInputs: () => Promise<AutoTriageResolvedInputs | null>,
  options: ScheduleAutoTriageOptions
): boolean {
  const settings = readStoredDecisionSettings();
  if (settings.mode !== 'auto') return false;

  const key = canonicalGameDirKey(ctx.gameDir);
  if (inflightByGameDir.has(key)) return false;
  if (options.currentFingerprint && lastAutoFingerprintByGameDir.get(key) === options.currentFingerprint) {
    return false;
  }

  const existingTimer = autoTimerByGameDir.get(key);
  if (existingTimer) {
    clearTimeout(existingTimer);
    autoTimerByGameDir.delete(key);
  }

  const finishMs = options.finishCoalesceMs ?? AUTO_FINISH_COALESCE_MS;
  const settleMs = options.idleSettleMs ?? AUTO_IDLE_SETTLE_MS;
  const minDelayMs = Math.min(1000, settleMs);

  let delayMs = finishMs;
  if (options.reason === 'idle_settle') {
    const lastEdit = Math.max(lastEditActivityByGameDir.get(key) ?? 0, options.latestFileMtimeMs ?? 0);
    if (lastEdit > 0) {
      const remaining = settleMs - Math.max(0, Date.now() - lastEdit);
      delayMs = Math.max(minDelayMs, Math.min(settleMs, remaining));
    } else {
      delayMs = settleMs;
    }
  }

  const arm = (waitMs: number) => {
    const timer = setTimeout(() => {
      autoTimerByGameDir.delete(key);
      if (readStoredDecisionSettings().mode !== 'auto') return;

      if (options.reason === 'idle_settle') {
        const lastAct = lastEditActivityByGameDir.get(key) ?? 0;
        const quietFor = Date.now() - lastAct;
        if (lastAct > 0 && quietFor < settleMs) {
          arm(Math.max(minDelayMs, settleMs - quietFor));
          return;
        }
      }

      void resolveInputs()
        .then((fresh) => {
          if (!fresh || fresh.baselineDelta.totalChangedFiles === 0) return;
          if (readStoredDecisionSettings().mode !== 'auto') return;
          if (lastAutoFingerprintByGameDir.get(key) === fresh.currentFingerprint) return;
          lastAutoFingerprintByGameDir.set(key, fresh.currentFingerprint);
          return runDecisionTriage(ctx, cache, {
            ...fresh,
            transport: options.transport,
            env: options.env,
          })
            .then(() => options.onComplete?.())
            .catch(() => options.onComplete?.());
        })
        .catch(() => options.onComplete?.());
    }, waitMs);
    timer.unref?.();
    autoTimerByGameDir.set(key, timer);
  };

  arm(delayMs);
  return true;
}
