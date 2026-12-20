import fs from 'node:fs';
import path from 'node:path';
import type {
  DecisionAnswer,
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
const AUTO_DEBOUNCE_MS = 2500;
const MAX_MATCH_FOLLOWUPS = 3;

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
    'Major player-visible gameplay, visual, audio, level, UI, or core-loop change that deserves top attention.',
  standard: 'Routine playable change, minor tweak, or asset addition worth seeing without dominating.',
  fold_plumbing:
    'Internal refactor, formatting, tests, dependency bump, config churn, or pure housekeeping.',
};

const inflightByGameDir = new Map<string, Promise<DecisionTriageResult>>();
const autoTimerByGameDir = new Map<string, NodeJS.Timeout>();
const lastAutoFingerprintByGameDir = new Map<string, string>();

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
  writeJsonAtomic(getDecisionCachePath(gameDir), cache);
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

  if (packet.openItems.length > 0) {
    const candidateSources: Array<{ kind: 'group' | 'commit'; slotId: string; desc: string }> = [
      ...packet.commits.slice(0, 4).map((c) => ({
        kind: 'commit' as const,
        slotId: c.slotId,
        desc: `commit [${c.slotId}] "${c.subject}"`,
      })),
      ...packet.groups.slice(0, 4).map((g) => ({
        kind: 'group' as const,
        slotId: g.slotId,
        desc: `workspace group [${g.slotId}] (${g.label})`,
      })),
    ].slice(0, 6);

    for (const src of candidateSources) {
      questions[`match_open_${src.kind}_${src.slotId}`] = {
        type: 'noul',
        instructions: `Does ${src.desc} likely address one of the listed OPEN REVIEW QUEUE ITEMS?`,
        criteria: {
          true_description: 'Clearly touches the same asset, level, bug, or system named in an open item.',
          false_description: 'Unrelated to all listed open review queue items.',
        },
      };
    }
  }

  return questions;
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
    signals: {
      playerVisible: { prob: playerVisibleProb, triggered: playerVisibleProb >= 0.6 },
      needsPlaytestCapture: { prob: needsCaptureProb, triggered: needsCaptureProb >= 0.6 },
      needsStudioSync: { prob: needsSyncProb, triggered: needsSyncProb >= 0.6 },
    },
    primaryFocus: {
      key: focusKey,
      label: focusLabel,
      ...(matchingTab ? { tabId: matchingTab.id } : {}),
      confidence: focusAns?.type === 'choice' ? focusAns.confidence : 0,
      probabilities: focusAns?.type === 'choice' ? focusAns.probabilities : {},
    },
    groupVerdicts,
    commitVerdicts,
    noteMatches,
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

  const inflightKey = path.resolve(ctx.gameDir);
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

      // Optional targeted follow-up for open-note matching only when flagged
      const flaggedSources: Array<{
        kind: 'group' | 'commit';
        slotId: string;
        sourceId: string;
        sourceLabel: string;
        matchProb: number;
      }> = [];

      if (packet.openItems.length > 0) {
        for (const [qId, ans] of Object.entries(response.answers)) {
          if (ans.type !== 'noul' || ans.noul < thresholds.matchNote) continue;
          const m = qId.match(/^match_open_(group|commit)_([GC]\d+)$/);
          if (!m) continue;
          const kind = m[1] as 'group' | 'commit';
          const slotId = m[2];
          if (kind === 'commit') {
            const c = packet.commits.find((x) => x.slotId === slotId);
            if (c) {
              flaggedSources.push({
                kind,
                slotId,
                sourceId: c.sha,
                sourceLabel: `${c.shortSha} "${c.subject}"`,
                matchProb: ans.noul,
              });
            }
          } else {
            const g = packet.groups.find((x) => x.slotId === slotId);
            if (g) {
              flaggedSources.push({
                kind,
                slotId,
                sourceId: g.key,
                sourceLabel: g.label,
                matchProb: ans.noul,
              });
            }
          }
        }
      }

      flaggedSources.sort((a, b) => b.matchProb - a.matchProb);
      const topFlagged = flaggedSources.slice(0, MAX_MATCH_FOLLOWUPS);
      const noteMatches: DecisionNoteMatch[] = [];
      let extraUsage: DecisionApiResponse['usage'] | undefined;
      let extraLatencyMs = 0;

      if (topFlagged.length > 0 && packet.openItems.length > 0) {
        const criteria: Record<string, string> = {};
        for (const it of packet.openItems) {
          criteria[it.slotId] = `${it.title} (${it.section})`;
        }
        criteria.unmatched = 'None of the listed open review items match this change.';

        const followUpQuestions: Record<string, DecisionQuestion> = {};
        for (const src of topFlagged) {
          followUpQuestions[`target_${src.kind}_${src.slotId}`] = {
            type: 'choice',
            instructions: `Which single open review item was most likely addressed by ${src.sourceLabel}?`,
            criteria,
          };
        }

        const followUpRes = await transport.evaluate({
          model,
          input: packet.input,
          questions: followUpQuestions,
        });
        extraUsage = followUpRes.usage;
        extraLatencyMs = followUpRes.latencyMs;

        for (const src of topFlagged) {
          const ans = followUpRes.answers[`target_${src.kind}_${src.slotId}`];
          if (!ans || ans.type !== 'choice' || ans.choice === 'unmatched') continue;
          if (ans.confidence < thresholds.matchNote) continue;
          const target = packet.openItems.find((it) => it.slotId === ans.choice);
          if (!target) continue;
          noteMatches.push({
            sourceKind: src.kind,
            sourceId: src.sourceId,
            sourceLabel: src.sourceLabel,
            itemUid: target.uid,
            section: target.section,
            key: target.key,
            title: target.title,
            tabId: target.tabId,
            matchProb: src.matchProb,
            confidence: ans.confidence,
          });
        }
      }

      const result = interpretDecisionAnswers(
        packet,
        response,
        thresholds,
        noteMatches,
        extraUsage,
        extraLatencyMs
      );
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
  const running = inflightByGameDir.has(path.resolve(ctx.gameDir));

  return {
    mode: settings.mode,
    provider: settings.provider,
    model: settings.model,
    apiKeyConfigured: Boolean(resolvedKey.apiKey),
    apiKeySource: resolvedKey.source,
    running,
    stale,
    currentFingerprint: packet.fingerprint,
    baseline: inputs.baselineDelta,
    result: result ? { ...result, fromCache: true } : null,
    error: disk.lastError?.message || null,
  };
}

export function scheduleAutoDecisionTriage(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  inputs: {
    baselineDelta: DecisionBaselineSummary;
    recentCommits?: OverviewCommitSummary[];
    studioDrift?: StudioDriftReport;
    openItems: DecisionOpenItemRef[];
    activeTabs: DecisionTabRef[];
    currentFingerprint: string;
  },
  onComplete: () => void
): void {
  const key = path.resolve(ctx.gameDir);
  if (inflightByGameDir.has(key)) return;
  if (lastAutoFingerprintByGameDir.get(key) === inputs.currentFingerprint) return;

  const existingTimer = autoTimerByGameDir.get(key);
  if (existingTimer) clearTimeout(existingTimer);

  const timer = setTimeout(() => {
    autoTimerByGameDir.delete(key);
    lastAutoFingerprintByGameDir.set(key, inputs.currentFingerprint);
    void runDecisionTriage(ctx, cache, inputs)
      .then(() => onComplete())
      .catch(() => onComplete());
  }, AUTO_DEBOUNCE_MS);
  timer.unref?.();
  autoTimerByGameDir.set(key, timer);
}
