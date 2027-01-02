import {
  ALLOWLISTED_ACTION_IDS,
  ALLOWLISTED_STUDIO_ACTIONS,
  MISE_MAKER_SDK_EXPORTS,
  MISE_MAKER_VERSION,
} from '../src/shared/capabilities.ts';
import {
  computePerfSummary,
  computePhaseBreakdown,
  computeZoneBreakdown,
  derivePerfAlerts,
  diffPerfRuns,
  extractWorstHitches,
} from '../src/shared/perfAnalysis.ts';
import { hasWholeCaptureTask } from '../src/shared/reviewQueue.ts';
import type { SimRunSnapshot } from '../src/shared/types.ts';
import { PLAYTEST_AFTER_FIXES_GUIDANCE } from './ledger.ts';
import type { McpBackend } from './mcpBackend.ts';
import {
  type McpContentBlock,
  McpProtocolServer,
  type McpResourceContent,
  type McpResourceDefinition,
  type McpToolResult,
} from './mcpProtocol.ts';
import {
  applyJsonPatches,
  capList,
  capTextTail,
  compactJson,
  type DataPatchOp,
  extractMarkdownSection,
  indexMarkdownSections,
  nonZeroCounts,
  pruneShallow,
  selectPath,
} from './mcpShape.ts';
import { ALLOWED_LIVE_RPC_PREFIXES, isAllowedLiveRpcMethod } from './security.ts';

const DISCUSS_INTENT_GUIDANCE =
  'Items with intent:"discuss" are for sparring BEFORE editing—investigate relevant files/state, propose 2-3 concrete options with tradeoffs in chat, and leave them open (do NOT edit files or call review_mark_addressed) until the human chooses a direction. Implement and verify default (intent:"implement") items normally.';

function imageMimeForRel(rel: string): string {
  const lower = rel.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

function jsonText(obj: unknown): McpToolResult {
  return {
    content: [{ type: 'text', text: compactJson(obj) }],
  };
}

function diffSimulationRuns(current: SimRunSnapshot, baseline: SimRunSnapshot) {
  const baseKpiMap = new Map((baseline.kpis || []).map((k) => [k.id, k]));
  const kpiDeltas = (current.kpis || []).map((k) => {
    const prev = baseKpiMap.get(k.id);
    return {
      id: k.id,
      label: k.label,
      unit: k.unit,
      current: k.value,
      baseline: prev?.value ?? null,
      delta: prev ? Math.round((k.value - prev.value) * 10000) / 10000 : null,
      higher_is_better: k.higher_is_better,
    };
  });

  const baseEntMap = new Map((baseline.entities || []).map((e) => [e.id, e]));
  const entityDeltas = (current.entities || [])
    .map((e) => {
      const prev = baseEntMap.get(e.id);
      if (!prev) return null;
      const winDelta =
        e.win_rate !== undefined && prev.win_rate !== undefined
          ? Math.round((e.win_rate - prev.win_rate) * 10000) / 10000
          : null;
      const effDelta =
        e.efficiency !== undefined && prev.efficiency !== undefined
          ? Math.round((e.efficiency - prev.efficiency) * 10000) / 10000
          : null;
      return {
        id: e.id,
        name: e.name,
        win_rate: e.win_rate,
        baseline_win_rate: prev.win_rate,
        win_rate_delta: winDelta,
        efficiency_delta: effDelta,
      };
    })
    .filter(Boolean);

  return {
    current: { label: current.label, created_at: current.created_at, seed_count: current.seed_count },
    baseline: { label: baseline.label, created_at: baseline.created_at, seed_count: baseline.seed_count },
    kpiDeltas,
    entityDeltas,
    alertCountDelta: (current.alerts?.length || 0) - (baseline.alerts?.length || 0),
    smellCountDelta: (current.smells?.length || 0) - (baseline.smells?.length || 0),
  };
}

function summarizeDiffStat(diffStat: string): string | undefined {
  const lines = (diffStat || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return undefined;
  return lines[lines.length - 1];
}

export const MCP_TOOL_NAMES = [
  'mise_status',
  'mise_switch_project',
  'review_get_queue',
  'review_inspect_capture',
  'review_mark_addressed',
  'asset_propose_options',
  'asset_groups',
  'game_control',
  'capture_snap',
  'game_live_rpc',
  'run_studio_action',
  'game_data',
  'simulations_inspect',
  'performance_inspect',
  'custom_tabs_inspect',
  'pipeline_get_rules',
] as const;

export function createMiseMcpServer(backend: McpBackend): McpProtocolServer {
  const server = new McpProtocolServer({
    name: 'mise-maker-mcp',
    version: MISE_MAKER_VERSION,
  });

  // 1. mise_status
  server.registerTool({
    name: 'mise_status',
    description:
      'Active project summary: tabs, open review counts, bounded git changes, game process state, live perf brief, and per-game custom tabs with MCP readiness.',
    inputSchema: {
      type: 'object',
      properties: {
        verbose: {
          type: 'boolean',
          description: 'Return full studio.config.json, all zero counts, and full git diff stat (default false).',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const status = await backend.getStatus();
      if (args.verbose === true) return jsonText(status);
      if (!status.active || !status.config) {
        return jsonText(
          pruneShallow({
            mode: status.mode,
            active: false,
            hint: status.hint,
          })
        );
      }

      const cfg = status.config;
      const commands = Object.entries(cfg.commands || {})
        .filter(([, cmd]) => Array.isArray(cmd) && cmd.length > 0)
        .map(([k]) => k);

      const open = status.changes
        ? nonZeroCounts(status.changes.ledgerCounts as unknown as Record<string, number | boolean>)
        : {};

      let changesOut: Record<string, unknown> | undefined;
      if (status.changes) {
        if (status.changes.isGitRepo) {
          const capped = capList(status.changes.files, 25);
          const diffSummary = summarizeDiffStat(status.changes.diffStat);
          changesOut = pruneShallow(
            {
              branch: status.changes.branch,
              files: capped.items.map((f) => `${f.status} ${f.path}`),
              ...(capped.truncated ? { filesTotal: capped.total } : {}),
              ...(diffSummary ? { diffSummary } : {}),
            },
            new Set(['branch'])
          );
        } else {
          changesOut = { isGitRepo: false };
        }
      }

      const proc = status.gameProcess
        ? pruneShallow({
            state: status.gameProcess.state,
            pid: status.gameProcess.pid,
            url: status.gameProcess.url,
            exitCode: status.gameProcess.exitCode,
            errorCount: status.gameProcess.errorCount || undefined,
            recentLogCount: status.gameProcess.recentLogCount || undefined,
          })
        : undefined;

      const customTabs = status.customTabs.map((t) =>
        pruneShallow(
          {
            id: t.id,
            label: t.label,
            whenToUse: t.whenToUse,
            openReviewCount: t.openReviewCount || undefined,
            hasMcpCompanion: t.hasMcpCompanion || undefined,
            hasError: t.hasError || undefined,
            mcpReady: t.mcpReady,
          },
          new Set(['id', 'label', 'mcpReady'])
        )
      );

      const studioDriftOut =
        status.studioDrift && status.studioDrift.items.length > 0
          ? status.studioDrift.items.map((d) =>
              pruneShallow({
                kind: d.kind,
                title: d.title,
                detail: d.detail,
                ...(d.action?.kind === 'assets_ignore' ? { pattern: d.action.pattern } : {}),
              })
            )
          : undefined;
      const sinceCheckInOut =
        status.sinceCheckIn &&
        (status.sinceCheckIn.commitCount > 0 ||
          status.sinceCheckIn.uncommittedCount > 0 ||
          status.sinceCheckIn.newAssets.length > 0 ||
          status.sinceCheckIn.unloggedCommitShas.length > 0)
          ? nonZeroCounts({
              commitCount: status.sinceCheckIn.commitCount,
              uncommittedCount: status.sinceCheckIn.uncommittedCount,
              newAssetCount: status.sinceCheckIn.newAssets.length,
              unloggedCommitCount: status.sinceCheckIn.unloggedCommitShas.length,
            })
          : undefined;

      const triageResult =
        status.decisionTriage && status.decisionTriage.mode !== 'off'
          ? status.decisionTriage.result
          : null;
      const changeTriageOut =
        triageResult && (triageResult.scope.level >= 1 || triageResult.noteMatches.length > 0)
          ? pruneShallow({
              scopeLevel: triageResult.scope.level,
              scopeLabel: triageResult.scope.label,
              primaryFocus: triageResult.primaryFocus.tabId || triageResult.primaryFocus.key,
              ...(status.decisionTriage?.stale ? { stale: true } : {}),
              ...(triageResult.signals.needsPlaytestCapture.triggered ? { needsPlaytestCapture: true } : {}),
              ...(triageResult.signals.needsStudioSync.triggered ? { needsStudioSync: true } : {}),
              ...(triageResult.noteMatches.length > 0
                ? {
                    unloggedOpenMatches: triageResult.noteMatches.slice(0, 8).map((m) =>
                      pruneShallow({
                        section: m.section === 'capture_annotation' ? 'capture_reviews' : m.section,
                        key: m.key,
                        ...(m.annotationId ? { annotationId: m.annotationId } : {}),
                        ...(m.customTabId ? { tabId: m.customTabId } : {}),
                        prob: m.matchProb,
                      })
                    ),
                  }
                : {}),
            })
          : undefined;

      return jsonText(
        pruneShallow(
          {
            active: true,
            ...(status.mode !== 'in-process' ? { mode: status.mode } : {}),
            project: pruneShallow({
              project: cfg.project,
              title: cfg.title,
              engine: cfg.engine,
              genre: cfg.genre,
              dataFormat: cfg.dataFormat,
              gameDir: cfg.gameDir,
              tabs: cfg.tabs,
            }),
            commands,
            open,
            changes: changesOut,
            ...(sinceCheckInOut && Object.keys(sinceCheckInOut).length > 0 ? { sinceCheckIn: sinceCheckInOut } : {}),
            ...(studioDriftOut ? { studioDrift: studioDriftOut } : {}),
            ...(changeTriageOut ? { changeTriage: changeTriageOut } : {}),
            gameProcess: proc,
            ...(cfg.engine === 'bevy' || status.bevyOnline ? { bevyOnline: status.bevyOnline } : {}),
            ...(status.liveBridge?.connected ? { liveBridge: status.liveBridge } : {}),
            ...(status.livePerf && status.livePerf.frame_count > 0 ? { livePerf: status.livePerf } : {}),
            ...(status.playtestAfterFixes ? { playtestAfterFixes: true } : {}),
            customTabs,
            hint: status.hint,
            omitted: { fullConfigAndGitDiff: 'verbose:true' },
          },
          new Set(['active', 'project', 'open'])
        )
      );
    },
  });

  // 2. mise_switch_project
  server.registerTool({
    name: 'mise_switch_project',
    description:
      'List known game projects (omit `gameDir`) or switch Mise Maker to a project directory (`gameDir`).',
    inputSchema: {
      type: 'object',
      properties: {
        gameDir: {
          type: 'string',
          description: 'Absolute path to a game directory with studio.config.json. Omit to list projects.',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const gameDir = typeof args.gameDir === 'string' ? args.gameDir.trim() : '';
      if (!gameDir) {
        const listed = await backend.listProjects();
        return jsonText({
          activeGameDir: listed.activeGameDir,
          count: listed.projects.length,
          projects: listed.projects.map((p) =>
            pruneShallow(
              {
                title: p.title,
                gameDir: p.gameDir,
                genre: p.genre,
                dataFormat: p.dataFormat,
                active: p.active || undefined,
                isExample: p.isExample || undefined,
                ...(p.queue && p.queue.total > 0
                  ? {
                      queue: pruneShallow({
                        open: p.queue.forAgent || undefined,
                        toVerify: p.queue.reVerify || undefined,
                      }),
                    }
                  : {}),
              },
              new Set(['title', 'gameDir'])
            )
          ),
        });
      }
      const switched = await backend.switchProject(gameDir);
      return jsonText({
        ok: true,
        activeDir: switched.config.gameDir,
        project: pruneShallow({
          project: switched.config.project,
          title: switched.config.title,
          engine: switched.config.engine,
          dataFormat: switched.config.dataFormat,
        }),
        projectCount: switched.projects.projects.length,
      });
    },
  });

  // 3. review_get_queue
  server.registerTool({
    name: 'review_get_queue',
    description:
      'Open human review items from docs/review_ledger.json (excludes `re-review` by default). Notes are Feedback for Agent.',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description: 'all | assets | captures | tuning | design | simulations | narrative | perf | sprites | combat | levels | custom | general',
        },
        include_re_review: { type: 'boolean', description: 'Include `re-review` items (default false).' },
        gameDir: { type: 'string', description: 'Optional project dir.' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const section = typeof args.section === 'string' && args.section.trim() ? args.section.trim() : 'all';
      const includeReReview = args.include_re_review === true;
      const gameDir = typeof args.gameDir === 'string' && args.gameDir.trim() ? args.gameDir.trim() : undefined;
      const res = await backend.getOpenReviewQueue(section, { includeReReview, gameDir });
      return jsonText({
        feedbackSemantics:
          'Notes are Feedback for Agent—translate critiques into concrete code/data/positive asset specs; never approve human verdicts.',
        ...(res.project ? { project: res.project } : {}),
        updatedAt: res.updatedAt,
        totalOpenCount: res.totalOpenCount,
        counts: nonZeroCounts(res.counts),
        awaiting_human_verification: {
          total: res.awaiting_human_verification.total,
          counts: nonZeroCounts(res.awaiting_human_verification.counts),
        },
        ...(res.queue_preferences?.playtest_after_fixes === true
          ? {
              playtestAfterFixes: true,
              playtestGuidance: PLAYTEST_AFTER_FIXES_GUIDANCE,
            }
          : {}),
        ...(res.discussCount && res.discussCount > 0
          ? {
              discussCount: res.discussCount,
              discussGuidance: DISCUSS_INTENT_GUIDANCE,
            }
          : {}),
        sections: res.sections,
      });
    },
  });

  // 4. review_inspect_capture
  server.registerTool({
    name: 'review_inspect_capture',
    description: 'List open captures or inspect one (.meta.json + inline PNGs).',
    inputSchema: {
      type: 'object',
      properties: {
        rel: { type: 'string' },
        annotationId: { type: 'string' },
        includeOverview: { type: 'boolean' },
        includeFullImage: { type: 'boolean' },
        includeCrops: { type: 'boolean' },
        includeResolved: { type: 'boolean' },
        all: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const captures = await backend.listCaptures();
      const rel = typeof args.rel === 'string' ? args.rel.trim() : '';
      const annotationId = typeof args.annotationId === 'string' ? args.annotationId.trim() : '';

      if (!rel && !annotationId) {
        const showAll = args.all === true;
        const mapped = captures.map((c) => {
          const openAnnotationCount = (c.review.annotations || []).filter((a) => a.status === 'open').length;
          const wholeOpen = hasWholeCaptureTask(c.review);
          return {
            open: openAnnotationCount > 0 || wholeOpen,
            entry: pruneShallow(
              {
                rel: c.rel,
                mediaType: c.mediaType && c.mediaType !== 'image' ? c.mediaType : undefined,
                status: c.review.status,
                note: c.review.note,
                openAnnotationCount: openAnnotationCount || undefined,
                level_id: c.meta?.level_id || c.meta?.scene,
                room_id: c.meta?.room_id,
                camera: c.meta?.camera,
              },
              new Set(['rel', 'status'])
            ),
          };
        });
        const filtered = showAll ? mapped : mapped.filter((m) => m.open);
        const hiddenCount = mapped.length - filtered.length;
        return jsonText(
          pruneShallow(
            {
              count: filtered.length,
              totalCaptures: captures.length,
              captures: filtered.map((m) => m.entry),
              ...(hiddenCount > 0 ? { omitted: { resolvedCaptures: 'all:true' } } : {}),
            },
            new Set(['count', 'totalCaptures', 'captures'])
          )
        );
      }

      const found = rel
        ? captures.find((c) => c.rel === rel || c.name === rel)
        : captures.find((c) => (c.review.annotations || []).some((a) => a.id === annotationId));

      if (!found) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Capture not found (${rel || annotationId}).` }],
        };
      }

      const allAnnotations = found.review.annotations || [];
      const includeResolved = args.includeResolved === true;
      const targetAnnotations = annotationId
        ? allAnnotations.filter((a) => a.id === annotationId)
        : includeResolved
          ? allAnnotations
          : allAnnotations.filter((a) => a.status === 'open');
      const resolvedHidden =
        !annotationId && !includeResolved
          ? allAnnotations.length - targetAnnotations.length
          : 0;

      const includeCrops = args.includeCrops !== false;
      const hasOverview = Boolean(found.review.overview_image);
      const includeOverview =
        typeof args.includeOverview === 'boolean'
          ? args.includeOverview && hasOverview
          : hasOverview && !annotationId && args.includeFullImage !== true;
      const includeFull =
        typeof args.includeFullImage === 'boolean'
          ? args.includeFullImage
          : !includeOverview && (targetAnnotations.length === 0 || (!annotationId && Boolean(found.review.note?.trim())));

      const blocks: McpContentBlock[] = [
        {
          type: 'text',
          text: compactJson(
            pruneShallow(
              {
                rel: found.rel,
                mediaType: found.mediaType || 'image',
                meta: found.meta,
                review: pruneShallow(
                  {
                    status: found.review.status,
                    tags: found.review.tags,
                    note: found.review.note,
                    ...(found.review.intent === 'discuss' ? { intent: 'discuss' } : {}),
                    ...(found.review.overview_image ? { overview_image: found.review.overview_image } : {}),
                    agent_fix: found.review.agent_fix,
                    ...(found.review.previous_agent_fixes?.length
                      ? { previous_agent_fixes: found.review.previous_agent_fixes }
                      : {}),
                    ...(found.review.replies?.length ? { replies: found.review.replies } : {}),
                  },
                  new Set(['status'])
                ),
                annotations: targetAnnotations,
                ...(resolvedHidden > 0
                  ? {
                      resolvedAnnotationCount: resolvedHidden,
                      omitted: { resolvedAnnotations: 'includeResolved:true' },
                    }
                  : {}),
              },
              new Set(['rel', 'mediaType', 'review', 'annotations'])
            )
          ),
        },
      ];

      if (includeOverview && found.review.overview_image) {
        const ovImg = await backend.readCapturePngBase64('crop', found.review.overview_image);
        if (ovImg) {
          blocks.push({
            type: 'text',
            text: `Annotated overview (${found.rel} — numbered shapes & notes baked in):`,
          });
          blocks.push({ type: 'image', data: ovImg.base64, mimeType: 'image/png' });
        }
      }

      if (includeFull) {
        if (found.mediaType === 'video') {
          blocks.push({
            type: 'text',
            text: `Video capture file: docs/captures/${found.rel}. Inspect timestamped cropped PNG frames below (if annotated).`,
          });
        } else {
          const fullImg = await backend.readCapturePngBase64('full', found.rel);
          if (fullImg) {
            blocks.push({ type: 'text', text: `Full capture image (${found.rel}):` });
            blocks.push({ type: 'image', data: fullImg.base64, mimeType: imageMimeForRel(found.rel) });
          }
        }
      }

      if (includeCrops) {
        for (const ann of targetAnnotations.slice(0, 6)) {
          if (ann.crop_image) {
            const cropImg = await backend.readCapturePngBase64('crop', ann.crop_image);
            if (cropImg) {
              const shapePart = ann.shape?.kind && ann.shape.kind !== 'rect' ? `, shape=${ann.shape.kind}` : '';
              const worldPart = ann.world_pos_3d
                ? `, world_3d=(${ann.world_pos_3d.join(', ')})`
                : ann.world_pos
                  ? `, world_pos=(${ann.world_pos.x}, ${ann.world_pos.y})`
                  : '';
              const uiPart = ann.ui_hits?.length ? `, ui_hits=[${ann.ui_hits.join('; ')}]` : '';
              const tsPart = typeof ann.timestamp_sec === 'number' ? `, timestamp=${ann.timestamp_sec.toFixed(2)}s` : '';
              blocks.push({
                type: 'text',
                text: `Crop for annotation ${ann.id} (${ann.label}, category=${ann.category}${shapePart}${tsPart}${worldPart}${uiPart}):`,
              });
              blocks.push({ type: 'image', data: cropImg.base64, mimeType: imageMimeForRel(ann.crop_image) });
            }
          }
          for (const refRel of (ann.reference_images || []).slice(0, 2)) {
            const refImg = await backend.readCapturePngBase64('ref', refRel);
            if (refImg) {
              blocks.push({
                type: 'text',
                text: `Reference image for ${ann.label} (${refRel}):`,
              });
              blocks.push({ type: 'image', data: refImg.base64, mimeType: imageMimeForRel(refRel) });
            }
          }
        }
      }

      return { content: blocks };
    },
  });

  // 5. review_mark_addressed
  server.registerTool({
    name: 'review_mark_addressed',
    description:
      'Mark item(s) addressed (`re-review`) or log chat-driven deliveries. For multi-part external work, batch `items[]` (max 25)—1 atomic item per verifiable change (route edits to `assets`/`data_reviews`/`level_entity_reviews`/`custom_reviews`; split code/VFX/UI into separate `general_notes` omitting `key`). Never approves.',
    inputSchema: {
      type: 'object',
      properties: {
        section: { type: 'string', description: 'assets | capture_reviews | general_notes | level_pins | custom_reviews | *_reviews.' },
        key: { type: 'string', description: 'Item key/rel/id (omit to create general_notes delivery).' },
        summary: { type: 'string', description: 'Concise fix/delivery summary.' },
        verifyHint: { type: 'string', description: 'Short "How to verify" cue for the human.' },
        verifyTarget: {
          type: 'object',
          description:
            'Optional structured jump target for one-click "Jump in Game" / "Play & Jump": { scene?, checkpoint?, label?, position?: [x,y] | [x,y,z], camera?, state?, url_params?, rpc?: { method: "mise/...", params? } }.',
        },
        note: { type: 'string', description: 'Short headline for new general_notes.' },
        category: { type: 'string', description: 'Category for new general_notes.' },
        scope: { type: 'string', enum: ['game', 'level', 'studio'], description: 'Scope for new general_notes.' },
        levelId: { type: 'string', description: 'Scene/level ID when scope="level".' },
        tabId: { type: 'string', description: 'For custom_reviews.' },
        annotationId: { type: 'string', description: 'Crop ID for capture_reviews.' },
        verificationCapture: { type: 'string', description: 'Optional post-fix capture rel.' },
        commit: { type: 'string', description: 'Optional git commit SHA.' },
        gameDir: { type: 'string', description: 'Optional project dir.' },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 25,
          description: 'Batch `[{ section, key?, note?, category?, scope?, levelId?, summary, verifyHint?, verifyTarget?, tabId?, annotationId?, verificationCapture?, commit? }]`.',
          items: { type: 'object' },
        },
        runVerify: { type: 'boolean', description: 'Run verify once after batch/item.' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const hasBatch = Array.isArray(args.items);
      const hasSingle = Boolean(args.section || args.key || args.summary || args.note);
      const gameDirOverride =
        typeof args.gameDir === 'string' && args.gameDir.trim() ? args.gameDir.trim() : undefined;

      const runSmokeVerify = async () => {
        if (args.runVerify !== true) return undefined;
        const vr = await (gameDirOverride
          ? Promise.reject(
              new Error(
                '`runVerify: true` cannot be combined with a per-call `gameDir` override. Switch the active Studio project via `mise_switch_project` before running `verify`.'
              )
            )
          : backend.runAction('verify', {}));
        const summary = (vr.ok ? vr.stdout : vr.stderr || vr.stdout)
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0)
          .slice(-4)
          .join(' | ')
          .slice(0, 240);
        return { ok: vr.ok, exitCode: vr.exitCode, summary };
      };

      if (hasBatch) {
        if (hasSingle) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'Pass either batch `items[]` or single-item (`section`, `key`, `summary`), not both.',
              },
            ],
          };
        }
        const batch = args.items as Array<Record<string, unknown>>;
        if (batch.length === 0 || batch.length > 25) {
          return {
            isError: true,
            content: [{ type: 'text', text: '`items` must contain between 1 and 25 entries.' }],
          };
        }

        const updated: Array<{ section: string; key: string; status: string; created?: boolean }> = [];
        const failed: Array<{ section: string; key: string; error: string }> = [];
        let granularityHint: string | undefined;
        let batchProject: { project: string; title: string; gameDir: string } | undefined;

        for (const raw of batch) {
          const section = String(raw?.section || '');
          const key = typeof raw?.key === 'string' ? raw.key : '';
          const summary = String(raw?.summary || '');
          const rawScope =
            raw?.scope === 'game' || raw?.scope === 'level' || raw?.scope === 'studio'
              ? raw.scope
              : undefined;
          try {
            const res = await backend.markAddressed({
              section,
              ...(key ? { key } : {}),
              summary,
              verifyHint: typeof raw?.verifyHint === 'string' ? raw.verifyHint : undefined,
              ...(raw?.verifyTarget !== undefined ? { verifyTarget: raw.verifyTarget as import('../src/shared/types.ts').VerifyTarget } : {}),
              note: typeof raw?.note === 'string' ? raw.note : undefined,
              category: typeof raw?.category === 'string' ? raw.category : undefined,
              scope: rawScope,
              levelId: typeof raw?.levelId === 'string' ? raw.levelId : undefined,
              tabId: typeof raw?.tabId === 'string' ? raw.tabId : undefined,
              annotationId: typeof raw?.annotationId === 'string' ? raw.annotationId : undefined,
              verificationCapture:
                typeof raw?.verificationCapture === 'string' ? raw.verificationCapture : undefined,
              commit: typeof raw?.commit === 'string' ? raw.commit : undefined,
              ...(gameDirOverride ? { gameDir: gameDirOverride } : {}),
            });
            if (!batchProject && res.project) batchProject = res.project;
            const updatedObj = res.updated as Record<string, unknown>;
            if (!granularityHint && typeof updatedObj?.granularity_hint === 'string') {
              granularityHint = updatedObj.granularity_hint;
            }
            updated.push({
              section,
              key: String(updatedObj?.key || key),
              status: String(updatedObj?.status || 're-review'),
              ...(updatedObj?.created === true ? { created: true } : {}),
            });
          } catch (err) {
            failed.push({
              section,
              key,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        const verifyResult = await runSmokeVerify();
        return {
          ...(failed.length > 0 && updated.length === 0 ? { isError: true } : {}),
          content: [
            {
              type: 'text',
              text: compactJson({
                ok: failed.length === 0,
                ...(batchProject ? { project: batchProject } : {}),
                updated,
                ...(failed.length > 0 ? { failed } : {}),
                ...(granularityHint ? { granularity_hint: granularityHint } : {}),
                ...(verifyResult ? { verify: verifyResult } : {}),
              }),
            },
          ],
        };
      }

      const singleSection = String(args.section || '').trim();
      const singleKey = typeof args.key === 'string' ? args.key.trim() : '';
      const isGeneralCreate =
        !singleKey &&
        (singleSection === 'general_notes' ||
          singleSection === 'general' ||
          singleSection === 'general_feedback');
      if (!singleSection || (!singleKey && !isGeneralCreate) || !args.summary) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Provide `section`, `key` (or omit `key` with `section: "general_notes"`), and `summary` (or a batch `items[]` array).',
            },
          ],
        };
      }

      const singleScope =
        args.scope === 'game' || args.scope === 'level' || args.scope === 'studio'
          ? args.scope
          : undefined;
      const res = await backend.markAddressed({
        section: singleSection,
        ...(singleKey ? { key: singleKey } : {}),
        summary: String(args.summary || ''),
        verifyHint: typeof args.verifyHint === 'string' ? args.verifyHint : undefined,
        ...(args.verifyTarget !== undefined ? { verifyTarget: args.verifyTarget as import('../src/shared/types.ts').VerifyTarget } : {}),
        note: typeof args.note === 'string' ? args.note : undefined,
        category: typeof args.category === 'string' ? args.category : undefined,
        scope: singleScope,
        levelId: typeof args.levelId === 'string' ? args.levelId : undefined,
        tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
        annotationId: typeof args.annotationId === 'string' ? args.annotationId : undefined,
        verificationCapture:
          typeof args.verificationCapture === 'string' ? args.verificationCapture : undefined,
        commit: typeof args.commit === 'string' ? args.commit : undefined,
        ...(gameDirOverride ? { gameDir: gameDirOverride } : {}),
      });
      const verifyResult = await runSmokeVerify();
      return jsonText({ ok: true, ...res, ...(verifyResult ? { verify: verifyResult } : {}) });
    },
  });

  // 5b. asset_propose_options
  server.registerTool({
    name: 'asset_propose_options',
    description:
      'Propose 1–12 staged candidates (`assets/_staging/`) for an existing or new asset slot (`re-review`). Never approves human verdicts.',
    inputSchema: {
      type: 'object',
      required: ['targetRel', 'summary', 'options'],
      properties: {
        targetRel: { type: 'string', description: 'Target path relative to `assets/`.' },
        summary: { type: 'string', description: 'Overview of how options differ.' },
        group: { type: 'string', description: 'Optional virtual asset group.' },
        options: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          description:
            'Items: `{ candidateRel, label?, note?, source?, provenance?: { source_type, license, author, pack_name, source_url, attribution_required, finish_mode } }`.',
          items: { type: 'object', required: ['candidateRel'] },
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const options = Array.isArray(args.options)
        ? (args.options as Array<{
            candidateRel: string;
            label?: string;
            note?: string;
            source?: string;
            provenance?: Record<string, unknown>;
          }>)
        : [];
      const res = await backend.proposeAssetOptions({
        targetRel: String(args.targetRel || ''),
        summary: String(args.summary || ''),
        ...(typeof args.group === 'string' ? { group: args.group } : {}),
        options,
      });
      return jsonText({ ok: true, ...res });
    },
  });

  // 5c. asset_groups
  server.registerTool({
    name: 'asset_groups',
    description: 'List/filter assets or organize virtual groups in docs/review_ledger.json (never moves files).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'assign', 'rename', 'ungroup'] },
        keys: { type: 'array', items: { type: 'string' }, description: 'Asset keys for `assign`.' },
        group: { type: ['string', 'null'], description: 'Group name (`list` filter, `assign`, or `ungroup`).' },
        fromGroup: { type: 'string', description: 'Source group (`rename`).' },
        toGroup: { type: 'string', description: 'Target group (`rename`).' },
        ungroupedOnly: { type: 'boolean' },
        modality: { type: 'string', enum: ['visual', 'audio', 'model'] },
        status: { type: 'string', description: 'unreviewed|edit|redo|re-review|approved|deferred.' },
        gitChangedOnly: { type: 'boolean' },
        sort: { type: 'string', enum: ['date_desc', 'date_asc', 'name_asc', 'name_desc', 'type', 'size_desc'] },
        limit: { type: 'number', description: 'Max assets returned (default 100, max 500).' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const action = String(args.action || 'list');
      if (action === 'list') {
        const res = await backend.listAssetsAndGroups({
          ...(typeof args.group === 'string' && args.group.trim() ? { group: args.group.trim() } : {}),
          ...(args.ungroupedOnly === true ? { ungroupedOnly: true } : {}),
          ...(args.modality === 'visual' || args.modality === 'audio' || args.modality === 'model'
            ? { modality: args.modality }
            : {}),
          ...(typeof args.status === 'string' && args.status.trim() ? { status: args.status.trim() } : {}),
          ...(args.gitChangedOnly === true ? { gitChangedOnly: true } : {}),
          ...(typeof args.sort === 'string'
            ? {
                sort: args.sort as 'date_desc' | 'date_asc' | 'name_asc' | 'name_desc' | 'type' | 'size_desc',
              }
            : {}),
        });
        const limit =
          typeof args.limit === 'number' && args.limit > 0
            ? Math.min(500, Math.round(args.limit))
            : 100;
        const capped = capList(res.assets, limit);
        const slimAssets = capped.items.map((a) =>
          pruneShallow(
            {
              key: a.key,
              rel: a.rel,
              modality: a.modality,
              status: a.status,
              group: a.group,
              updated_at: a.updated_at,
              size_bytes: a.size_bytes,
              git_changed: a.git_changed || undefined,
              git_status: a.git_status,
              tags: a.tags,
              note: a.note,
            },
            new Set(['key', 'rel', 'modality', 'status', 'size_bytes'])
          )
        );
        return jsonText({
          totalCount: res.totalCount,
          matchedCount: res.matchedCount,
          ungroupedCount: res.ungroupedCount,
          groups: res.groups,
          assets: slimAssets,
          ...(capped.truncated
            ? {
                truncated: true,
                omitted: { moreAssets: 'limit:<n> or filter by group/modality/status' },
              }
            : {}),
        });
      }
      if (action === 'assign') {
        const keys = Array.isArray(args.keys) ? args.keys.map((k) => String(k)) : [];
        const group = args.group === null ? null : typeof args.group === 'string' ? args.group : null;
        const res = await backend.manageAssetGroups({ action: 'assign', keys, group });
        return jsonText({ ok: true, ...res });
      }
      if (action === 'rename') {
        const res = await backend.manageAssetGroups({
          action: 'rename',
          fromGroup: String(args.fromGroup || ''),
          toGroup: String(args.toGroup || ''),
        });
        return jsonText({ ok: true, ...res });
      }
      if (action === 'ungroup') {
        const res = await backend.manageAssetGroups({
          action: 'ungroup',
          group: String(args.group || ''),
        });
        return jsonText({ ok: true, ...res });
      }
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown asset_groups action: ${action}` }],
      };
    },
  });

  // 6. game_control
  server.registerTool({
    name: 'game_control',
    description:
      'Start/stop/restart/status/tail logs (stdout/stderr/browser/unity) for the managed game process.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['start', 'stop', 'restart', 'status', 'logs'] },
        since: { type: 'number', description: 'Log cursor ID.' },
        tail: { type: 'number', description: 'Max lines (default 80, max 500).' },
        level: { type: 'string', enum: ['info', 'warn', 'error'] },
        stream: { type: 'string', enum: ['stdout', 'stderr', 'system', 'browser', 'unity', 'godot'] },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const action = String(args.action || 'status') as 'start' | 'stop' | 'restart' | 'status' | 'logs';
      const since = typeof args.since === 'number' ? args.since : 0;
      const tail = typeof args.tail === 'number' && args.tail > 0 ? Math.min(500, Math.round(args.tail)) : 80;
      const level =
        args.level === 'info' || args.level === 'warn' || args.level === 'error' ? args.level : undefined;
      const stream =
        args.stream === 'stdout' ||
        args.stream === 'stderr' ||
        args.stream === 'system' ||
        args.stream === 'browser' ||
        args.stream === 'unity' ||
        args.stream === 'godot'
          ? args.stream
          : undefined;
      const status = await backend.gameControl(action, since, { level, stream });
      const slicedLogs = status.logs.slice(-tail);
      const lastLogId = status.logs.length > 0 ? status.logs[status.logs.length - 1].id : since;
      const compactLogs = slicedLogs.map(
        (l) => `#${l.id} ${l.ts} ${l.level}/${l.stream} ${l.text}`
      );
      return jsonText(
        pruneShallow(
          {
            state: status.state,
            pid: status.pid,
            command: status.command,
            url: status.url,
            startedAt: status.startedAt,
            exitCode: status.exitCode,
            errorCount: status.errorCount,
            ...(status.needsInstall ? { needsInstall: true } : {}),
            lastLogId,
            logs: compactLogs,
          },
          new Set(['state', 'errorCount', 'lastLogId'])
        )
      );
    },
  });

  // 7. capture_snap
  server.registerTool({
    name: 'capture_snap',
    description:
      'Snap live screenshot + .meta.json via bridge (optional camera/viewpoint).',
    inputSchema: {
      type: 'object',
      properties: {
        pause: { type: 'boolean' },
        namePrefix: { type: 'string' },
        viewpoint: { type: 'string', description: 'Golden viewpoint ID.' },
        camera: {
          type: 'object',
          description: '2D {x,y,zoom} or 3D {position,target,fov}.',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            zoom: { type: 'number' },
            follow_player: { type: 'boolean' },
            position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            target: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
            fov: { type: 'number' },
          },
          additionalProperties: false,
        },
        includeUi: { type: 'boolean' },
        includeImage: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const rawCam =
        args.camera && typeof args.camera === 'object' ? (args.camera as Record<string, unknown>) : null;
      let camera:
        | {
            x?: number;
            y?: number;
            zoom?: number;
            follow_player?: boolean;
            position?: [number, number, number];
            target?: [number, number, number];
            fov?: number;
          }
        | undefined;
      if (rawCam) {
        if (Array.isArray(rawCam.position) && rawCam.position.length >= 3) {
          const pos: [number, number, number] = [
            Number(rawCam.position[0]),
            Number(rawCam.position[1]),
            Number(rawCam.position[2]),
          ];
          if (!pos.every(Number.isFinite)) {
            return { isError: true, content: [{ type: 'text', text: 'Invalid 3D camera position.' }] };
          }
          let target: [number, number, number] | undefined;
          if (Array.isArray(rawCam.target) && rawCam.target.length >= 3) {
            const t: [number, number, number] = [
              Number(rawCam.target[0]),
              Number(rawCam.target[1]),
              Number(rawCam.target[2]),
            ];
            if (!t.every(Number.isFinite)) {
              return { isError: true, content: [{ type: 'text', text: 'Invalid 3D camera target.' }] };
            }
            target = t;
          }
          const fov = rawCam.fov !== undefined ? Number(rawCam.fov) : undefined;
          camera = {
            position: pos,
            ...(target ? { target } : {}),
            ...(fov !== undefined && Number.isFinite(fov) ? { fov } : {}),
            ...(typeof rawCam.follow_player === 'boolean' ? { follow_player: rawCam.follow_player } : {}),
          };
        } else {
          const x = Number(rawCam.x);
          const y = Number(rawCam.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return {
              isError: true,
              content: [{ type: 'text', text: 'Invalid camera coordinates: x and y (or 3D position) must be finite numbers.' }],
            };
          }
          const zoom = rawCam.zoom !== undefined ? Number(rawCam.zoom) : undefined;
          if (zoom !== undefined && !Number.isFinite(zoom)) {
            return {
              isError: true,
              content: [{ type: 'text', text: 'Invalid camera zoom: must be a finite number.' }],
            };
          }
          camera = {
            x,
            y,
            ...(zoom !== undefined ? { zoom } : {}),
            ...(typeof rawCam.follow_player === 'boolean' ? { follow_player: rawCam.follow_player } : {}),
          };
        }
      }
      const res = await backend.snapCapture({
        pause: Boolean(args.pause),
        namePrefix: typeof args.namePrefix === 'string' ? args.namePrefix : 'verify',
        ...(typeof args.viewpoint === 'string' && args.viewpoint.trim() ? { viewpoint: args.viewpoint.trim() } : {}),
        ...(typeof args.includeUi === 'boolean' ? { includeUi: args.includeUi } : {}),
        camera,
      });
      if (!res.ok) {
        return { isError: true, content: [{ type: 'text', text: compactJson(res) }] };
      }
      const blocks: McpContentBlock[] = [{ type: 'text', text: compactJson(res) }];
      if (args.includeImage !== false && res.rel) {
        const img = await backend.readCapturePngBase64('full', res.rel);
        if (img) {
          blocks.push({ type: 'image', data: img.base64, mimeType: 'image/png' });
        }
      }
      return { content: blocks };
    },
  });

  // 8. game_live_rpc
  server.registerTool({
    name: 'game_live_rpc',
    description:
      'Call a safe live runtime RPC on the running game bridge (`mise/*`, `bevy/query`, `bevy/get`, `bevy/list`).',
    inputSchema: {
      type: 'object',
      required: ['method'],
      properties: {
        method: { type: 'string', description: 'RPC method starting with mise/ or bevy/query|get|list.' },
        params: { description: 'Optional JSON params payload.' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const method = String(args.method || '').trim();
      if (!isAllowedLiveRpcMethod(method)) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Disallowed RPC method '${method}'. Allowed prefixes: ${ALLOWED_LIVE_RPC_PREFIXES.join(', ')}.`,
            },
          ],
        };
      }
      return jsonText(await backend.liveRpc(method, args.params));
    },
  });

  // 9. run_studio_action
  server.registerTool({
    name: 'run_studio_action',
    description: `Run an allowlisted local action (${ALLOWLISTED_STUDIO_ACTIONS.map((a) => a.id).join(', ')}).`,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: [...ALLOWLISTED_ACTION_IDS],
        },
        params: {
          type: 'object',
          description: 'Action params (`{ label, seeds, suite }` / `{ label, durationS }`).',
        },
        fullOutput: {
          type: 'boolean',
          description: 'Uncapped stdout/stderr + extra metadata (default false).',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const action = String(args.action || '').trim();
      const params =
        args.params && typeof args.params === 'object' && !Array.isArray(args.params)
          ? (args.params as Record<string, unknown>)
          : {};
      const res = await backend.runAction(action, params);
      if (args.fullOutput === true) {
        return {
          isError: !res.ok,
          content: [{ type: 'text', text: compactJson(res) }],
        };
      }

      const outCap = capTextTail(res.stdout || '');
      const errCap = capTextTail(res.stderr || '');
      const extraCopy =
        res.extra && typeof res.extra === 'object'
          ? { ...(res.extra as Record<string, unknown>) }
          : undefined;
      let droppedParity = false;
      if (extraCopy && 'parity' in extraCopy && (action === 'verify' || action === 'parity-audit')) {
        delete extraCopy.parity;
        droppedParity = true;
      }
      const truncated = outCap.truncated || errCap.truncated || droppedParity;
      const shaped = pruneShallow(
        {
          action: res.action,
          ok: res.ok,
          exitCode: res.exitCode,
          durationMs: res.durationMs,
          stdout: outCap.text,
          stderr: errCap.text,
          extra: extraCopy && Object.keys(extraCopy).length > 0 ? extraCopy : undefined,
          ...(truncated
            ? {
                omitted: {
                  ...(outCap.truncated || errCap.truncated
                    ? { fullLogs: 'fullOutput:true' }
                    : {}),
                  ...(droppedParity ? { structuredParity: 'fullOutput:true' } : {}),
                },
              }
            : {}),
        },
        new Set(['action', 'ok', 'exitCode', 'durationMs'])
      );
      return {
        isError: !res.ok,
        content: [{ type: 'text', text: compactJson(shaped) }],
      };
    },
  });

  // 10. game_data
  server.registerTool({
    name: 'game_data',
    description: 'List, read, patch, or write declarative data/ files (JSON, RON via data_codec, TOML, YAML). Prefer `patch` for targeted edits.',
    inputSchema: {
      type: 'object',
      required: ['operation'],
      properties: {
        operation: { type: 'string', enum: ['list', 'read', 'write', 'patch'] },
        path: { type: 'string', description: 'Path relative to data/.' },
        format: { type: 'string', enum: ['structured', 'raw'], description: 'Read format (default structured).' },
        select: { type: 'string', description: 'Dot/bracket subtree path (e.g. `enemies[0].hp`).' },
        ops: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description: 'For `patch`: `[{ path, value } | { path, delete: true }]`.',
          items: { type: 'object' },
        },
        mode: { type: 'string', enum: ['structured', 'raw'] },
        data: { description: 'Structured JSON payload (`write`).' },
        rawText: { type: 'string', description: 'Raw text payload (`write`).' },
        codecKind: { type: 'string', description: 'Optional RON codec kind.' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const op = String(args.operation || 'list');
      if (op === 'list') {
        const listed = await backend.listGameData();
        return jsonText({
          dataDir: listed.dataDir,
          files: listed.files.map((f) => ({ rel: f.rel, sizeBytes: f.sizeBytes })),
        });
      }
      const rel = String(args.path || '').trim();
      if (!rel) {
        return { isError: true, content: [{ type: 'text', text: 'Missing `path` for game_data operation.' }] };
      }

      if (op === 'read') {
        const doc = await backend.readGameData(rel);
        const wantRaw = args.format === 'raw' || doc.mode === 'raw';
        const selectExpr = typeof args.select === 'string' && args.select.trim() ? args.select.trim() : '';

        if (wantRaw) {
          if (selectExpr) {
            return {
              isError: true,
              content: [{ type: 'text', text: `Cannot use \`select\` on raw-mode file '${rel}'.` }],
            };
          }
          return jsonText(
            pruneShallow(
              {
                rel: doc.rel,
                format: doc.format,
                mode: doc.mode,
                warning: doc.warning,
                rawText: doc.rawText,
              },
              new Set(['rel', 'format', 'mode', 'rawText'])
            )
          );
        }

        let body: unknown = doc.data;
        if (selectExpr) {
          const picked = selectPath(doc.data, selectExpr);
          if (!picked.found) {
            return {
              isError: true,
              content: [{ type: 'text', text: `Path '${selectExpr}' not found in '${rel}'.` }],
            };
          }
          body = picked.value;
        }

        // Build envelope with shallow pruning, then attach `data` untouched so nested empty values survive
        const env = pruneShallow(
          {
            rel: doc.rel,
            format: doc.format,
            mode: doc.mode,
            codecKind: doc.codecKind,
            warning: doc.warning,
            ...(selectExpr ? { select: selectExpr } : {}),
          },
          new Set(['rel', 'format', 'mode'])
        );
        return jsonText({
          ...env,
          data: body,
          ...(doc.rawText !== undefined
            ? {
                omitted: {
                  rawText: "format:'raw'",
                  ...(selectExpr ? { fullDocument: 'omit select' } : {}),
                },
              }
            : selectExpr
              ? { omitted: { fullDocument: 'omit select' } }
              : {}),
        });
      }

      if (op === 'patch') {
        const ops = Array.isArray(args.ops) ? (args.ops as DataPatchOp[]) : [];
        if (ops.length === 0) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'Missing non-empty `ops[]` for game_data patch.' }],
          };
        }
        const doc = await backend.readGameData(rel);
        if (doc.mode !== 'structured') {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Cannot patch '${rel}' because it opened in raw mode (${doc.warning || doc.format}). Use operation="write" with mode="raw".`,
              },
            ],
          };
        }
        const patched = applyJsonPatches(doc.data, ops);
        const written = await backend.writeGameData({
          path: rel,
          mode: 'structured',
          data: patched,
          codecKind: typeof args.codecKind === 'string' ? args.codecKind : doc.codecKind,
        });
        const bytes = Buffer.byteLength(
          written.rawText ?? JSON.stringify(written.data ?? patched),
          'utf8'
        );
        return jsonText(
          pruneShallow(
            {
              ok: true,
              rel: written.rel,
              applied: ops.length,
              format: written.format,
              mode: written.mode,
              codecKind: written.codecKind,
              bytes,
              warning: written.warning,
            },
            new Set(['ok', 'rel', 'applied', 'format', 'mode', 'bytes'])
          )
        );
      }

      if (op === 'write') {
        const mode =
          args.mode === 'raw' || (args.data === undefined && typeof args.rawText === 'string')
            ? 'raw'
            : 'structured';
        const written = await backend.writeGameData({
          path: rel,
          mode,
          data: args.data,
          rawText: typeof args.rawText === 'string' ? args.rawText : undefined,
          codecKind: typeof args.codecKind === 'string' ? args.codecKind : undefined,
        });
        const bytes = Buffer.byteLength(
          written.rawText ?? JSON.stringify(written.data ?? ''),
          'utf8'
        );
        return jsonText(
          pruneShallow(
            {
              ok: true,
              rel: written.rel,
              format: written.format,
              mode: written.mode,
              codecKind: written.codecKind,
              bytes,
              warning: written.warning,
            },
            new Set(['ok', 'rel', 'format', 'mode', 'bytes'])
          )
        );
      }
      return { isError: true, content: [{ type: 'text', text: `Unknown operation: ${op}` }] };
    },
  });

  // 11. simulations_inspect
  server.registerTool({
    name: 'simulations_inspect',
    description:
      'Inspect Monte Carlo simulation snapshots under docs/simulations/*.json: list runs, read one run, or diff two runs.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Snapshot filename to read.' },
        baselineFile: { type: 'string', description: 'Baseline filename to diff against `file`.' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const file = typeof args.file === 'string' ? args.file.trim() : '';
      const baselineFile = typeof args.baselineFile === 'string' ? args.baselineFile.trim() : '';
      if (!file) {
        return jsonText(await backend.listSimulations());
      }
      const cur = await backend.readSimulation(file);
      if (baselineFile) {
        const base = await backend.readSimulation(baselineFile);
        return jsonText({
          file: cur.file,
          baselineFile: base.file,
          diff: diffSimulationRuns(cur.snapshot, base.snapshot),
        });
      }
      return jsonText(cur);
    },
  });

  // 12. performance_inspect
  server.registerTool({
    name: 'performance_inspect',
    description:
      'Inspect perf runs (docs/perf/*.json), diffs, live buffer, asset/VRAM budgets, or process CPU/RSS.',
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['overview', 'run', 'diff', 'live', 'budgets', 'process'],
          description: 'View (default overview).',
        },
        file: { type: 'string', description: 'Run filename (run/diff).' },
        baselineFile: { type: 'string', description: 'Baseline filename (diff).' },
        includeOk: {
          type: 'boolean',
          description: 'budgets: include ok assets (default false).',
        },
        limit: {
          type: 'number',
          description: 'budgets: max rows (default 50, max 500).',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const view = typeof args.view === 'string' ? args.view : 'overview';
      if (view === 'overview') return jsonText(await backend.getPerfOverview());
      if (view === 'live') return jsonText(await backend.getPerfLive());
      if (view === 'budgets') {
        const report = await backend.getPerfBudgets();
        const includeOk = args.includeOk === true;
        const limit =
          typeof args.limit === 'number' && args.limit > 0
            ? Math.min(500, Math.round(args.limit))
            : 50;

        const severityRank = (s: string) => (s === 'critical' ? 0 : s === 'warn' ? 1 : 2);
        const sortAssets = <T extends { severity: string; vram_bytes?: number; disk_bytes?: number }>(list: T[]) =>
          [...list].sort(
            (a, b) =>
              severityRank(a.severity) - severityRank(b.severity) ||
              (b.vram_bytes || b.disk_bytes || 0) - (a.vram_bytes || a.disk_bytes || 0)
          );

        const shapeItem = (it: (typeof report.items)[number]) =>
          pruneShallow(it as unknown as Record<string, unknown>, new Set(['rel', 'modality', 'severity', 'disk_bytes']));

        if (includeOk) {
          const sorted = sortAssets(report.items);
          const capped = capList(sorted, typeof args.limit === 'number' ? limit : sorted.length);
          return jsonText({
            generated_at: report.generated_at,
            totals: report.totals,
            build_outputs: report.build_outputs,
            items: capped.items.map(shapeItem),
            ...(capped.truncated ? { truncated: true, omitted: { moreItems: 'limit:<n>' } } : {}),
          });
        }

        const flaggedAll = sortAssets(report.items.filter((i) => i.severity !== 'ok'));
        const okCount = report.items.length - flaggedAll.length;
        const capped = capList(flaggedAll, limit);
        const omitted: Record<string, string> = {};
        if (okCount > 0) omitted.okAssets = 'includeOk:true';
        if (capped.truncated) omitted.moreFlagged = `limit:<n> (showing ${capped.items.length} of ${capped.total})`;

        return jsonText({
          generated_at: report.generated_at,
          totals: report.totals,
          ...(report.build_outputs.length > 0 ? { build_outputs: report.build_outputs } : {}),
          flagged: capped.items.map(shapeItem),
          flaggedTotal: flaggedAll.length,
          okCount,
          ...(Object.keys(omitted).length > 0 ? { omitted } : {}),
        });
      }
      if (view === 'process') return jsonText(await backend.getPerfProcess());

      const file = typeof args.file === 'string' ? args.file.trim() : '';
      if (!file) {
        return { isError: true, content: [{ type: 'text', text: `Missing \`file\` for performance_inspect view=${view}.` }] };
      }
      const cur = await backend.readPerfRun(file);
      if (view === 'run') {
        const summary = computePerfSummary(cur.snapshot);
        const phases = computePhaseBreakdown(cur.snapshot);
        const zones = computeZoneBreakdown(cur.snapshot);
        const worstHitches = extractWorstHitches(cur.snapshot, 12);
        const alerts = derivePerfAlerts(cur.snapshot);
        return jsonText(
          pruneShallow(
            {
              file: cur.file,
              label: cur.snapshot.label,
              created_at: cur.snapshot.created_at,
              source: cur.snapshot.source,
              engine: cur.snapshot.engine,
              scene: cur.snapshot.scene,
              git: cur.snapshot.git,
              summary,
              phases,
              zones,
              worstHitches,
              alerts,
            },
            new Set(['file', 'label', 'summary', 'phases', 'alerts'])
          )
        );
      }
      if (view === 'diff') {
        const baselineFile = typeof args.baselineFile === 'string' ? args.baselineFile.trim() : '';
        if (!baselineFile) {
          return { isError: true, content: [{ type: 'text', text: 'Missing `baselineFile` for performance_inspect view=diff.' }] };
        }
        const base = await backend.readPerfRun(baselineFile);
        return jsonText({
          file: cur.file,
          baselineFile: base.file,
          diff: diffPerfRuns(cur.snapshot, base.snapshot),
        });
      }
      return { isError: true, content: [{ type: 'text', text: `Unknown performance view: ${view}` }] };
    },
  });

  // 13. custom_tabs_inspect
  server.registerTool({
    name: 'custom_tabs_inspect',
    description:
      'Inspect .mise-maker/tabs/*.tsx: tabMeta.mcp, errors, custom_reviews, mcpReadiness, and _<tabId>.mcp.ts summaries.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'string',
          description: 'Tab ID (omit to list all).',
        },
        includeSummary: {
          type: 'boolean',
          description: 'Run _<tabId>.mcp.ts summarize (default true with tabId).',
        },
        includeSdkExports: {
          type: 'boolean',
          description: 'Include @mise-maker/sdk exports in list mode (default false).',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const tabId = typeof args.tabId === 'string' ? args.tabId.trim() : '';
      const { tabsDir, tabs, ledger } = await backend.listCustomTabs();

      if (tabId) {
        const tab = tabs.find((t) => t.id === tabId);
        if (!tab) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Custom tab '${tabId}' not found in ${tabsDir}. Available: ${tabs.map((t) => t.id).join(', ') || '(none)'}.`,
              },
            ],
          };
        }
        const includeSummary = args.includeSummary !== false;
        const computedSummary =
          includeSummary && tab.hasMcpCompanion ? await backend.runCustomTabSummary(tab.id) : null;
        return jsonText({
          tabsDir,
          tab,
          effectiveDataFiles: Array.from(
            new Set([...(tab.mcp?.dataFiles || []), ...(tab.inferredDataFiles || [])])
          ),
          reviews: ledger.custom_reviews?.[tab.id] || {},
          ...(computedSummary ? { computedSummary } : {}),
        });
      }

      const includeSummary = args.includeSummary === true;
      const includeSdkExports = args.includeSdkExports === true;
      const detailed = await Promise.all(
        tabs.map(async (tab) => {
          const reviews = ledger.custom_reviews?.[tab.id] || {};
          const openReviewCount = Object.values(reviews).filter(
            (r) =>
              r.status === 'edit' ||
              r.status === 'redo' ||
              r.status === 're-review' ||
              (r.note?.trim() && r.status !== 'approved' && r.status !== 'deferred')
          ).length;
          const computedSummary =
            includeSummary && tab.hasMcpCompanion ? await backend.runCustomTabSummary(tab.id) : undefined;
          return {
            ...tab,
            effectiveDataFiles: Array.from(
              new Set([...(tab.mcp?.dataFiles || []), ...(tab.inferredDataFiles || [])])
            ),
            openReviewCount,
            ...(computedSummary ? { computedSummary } : {}),
          };
        })
      );

      return jsonText({
        tabsDir,
        count: detailed.length,
        ...(includeSdkExports
          ? { sdkExports: MISE_MAKER_SDK_EXPORTS }
          : { omitted: { sdkExports: "includeSdkExports:true or resource 'mise-maker://sdk/custom-tabs'" } }),
        tabs: detailed,
      });
    },
  });

  // 14. pipeline_get_rules
  server.registerTool({
    name: 'pipeline_get_rules',
    description:
      'Read pipeline.config.json sourcing rules, presets, provenance, and local inventory (default `summary`).',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          enum: ['summary', 'visual', 'audio', 'tiers', 'provenance', 'full'],
          description: 'Slice (default summary).',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const section = typeof args.section === 'string' ? args.section : 'summary';
      const full = await backend.getPipelineRules();
      if (section === 'full') return jsonText(full);

      const cfg = full.pipeline.config;
      if (section === 'visual') {
        return jsonText({
          visual: cfg.visual,
          availableLoras: full.pipeline.availableLoras,
          availablePalettes: full.pipeline.availablePalettes,
        });
      }
      if (section === 'audio') {
        return jsonText({ audio: cfg.audio });
      }
      if (section === 'tiers') {
        return jsonText({ target_tiers: cfg.target_tiers });
      }
      if (section === 'provenance') {
        return jsonText({
          provenance: full.provenance,
          localInventorySummary: full.localInventorySummary,
        });
      }

      // Default compact `summary` — keeps all sourcing guardrails, licenses & attribution requirements
      const provAssets = full.provenance.assets || {};
      const byLicense: Record<string, number> = {};
      const attributionRequired: string[] = [];
      for (const [assetKey, entry] of Object.entries(provAssets)) {
        const lic = entry.license || 'Unspecified';
        byLicense[lic] = (byLicense[lic] || 0) + 1;
        if (entry.attribution_required) attributionRequired.push(assetKey);
      }

      const enabledTierList = (tiers: Array<{ value: string; label: string; enabled: boolean }>) =>
        tiers.filter((t) => t.enabled).map((t) => `${t.value}=${t.label}`);

      return jsonText({
        sourcing: cfg.sourcing,
        visual: pruneShallow(
          {
            default_tier: cfg.visual.default_tier,
            local_model: cfg.visual.local_model,
            style_prefix: cfg.visual.style_prefix,
            style_suffix: cfg.visual.style_suffix,
            palette: cfg.visual.palette,
          },
          new Set(['default_tier'])
        ),
        audio: {
          default_tier: cfg.audio.default_tier,
          candidates: cfg.audio.candidates,
          preset_names: Object.keys(cfg.audio.presets || {}),
        },
        enabled_tiers: {
          visual: enabledTierList(cfg.target_tiers?.visual || []),
          audio: enabledTierList(cfg.target_tiers?.audio || []),
          model: enabledTierList(cfg.target_tiers?.model || []),
        },
        provenance: {
          tracked: Object.keys(provAssets).length,
          by_license: byLicense,
          attribution_required: attributionRequired,
        },
        inventory: pruneShallow(
          {
            exists: full.localInventorySummary.exists,
            totalFiles: full.localInventorySummary.totalFiles,
            counts: full.localInventorySummary.counts,
          },
          new Set(['exists'])
        ),
        omitted: {
          visualDetails: "section:'visual'",
          audioPresets: "section:'audio'",
          allTiers: "section:'tiers'",
          provenanceAssets: "section:'provenance'",
          creditsMarkdown: "section:'full'",
        },
      });
    },
  });

  // Resources (static + dynamic custom tabs + dynamic agent docs + section slicing)
  server.setResourceHandlers({
    templates: [
      {
        uriTemplate: 'mise-maker://docs/{filename}',
        name: 'Mise Maker Agent Contract Doc',
        description: 'Read any contract guide in mise-maker/docs/agent/*.md.',
        mimeType: 'text/markdown',
      },
      {
        uriTemplate: 'mise-maker://docs/{filename}#{section}',
        name: 'Mise Maker Agent Contract Doc Section',
        description: 'Read a single heading section from docs/agent/*.md (discover slugs via mise-maker://docs/index).',
        mimeType: 'text/markdown',
      },
      {
        uriTemplate: 'mise-maker://custom-tabs/{tabId}',
        name: 'Per-Game Custom Tab Context',
        description:
          'Manifest, tabMeta.mcp guidance, mcpReadiness, open reviews, and optional _<tabId>.mcp.ts computed summary for a custom tab.',
        mimeType: 'application/json',
      },
    ],
    list: async (): Promise<McpResourceDefinition[]> => {
      const resources: McpResourceDefinition[] = [
        {
          uri: 'mise-maker://capabilities',
          name: 'Mise Maker Capabilities',
          description:
            'Live single-source capability manifest (tabs, actions, ledger sections, @mise-maker/sdk exports, custom tabs).',
          mimeType: 'application/json',
        },
        {
          uri: 'mise-maker://project/config',
          name: 'Active Project Config & Pipeline',
          description: 'Active studio.config.json and pipeline.config.json for the current game.',
          mimeType: 'application/json',
        },
        {
          uri: 'mise-maker://project/gdd',
          name: 'Game Design Document (GAME_DESIGN.md)',
          description: 'Living docs/GAME_DESIGN.md anchor for the active game.',
          mimeType: 'text/markdown',
        },
        {
          uri: 'mise-maker://review/open',
          name: 'Open Review Queue',
          description: 'All open review items across docs/review_ledger.json.',
          mimeType: 'application/json',
        },
        {
          uri: 'mise-maker://sdk/custom-tabs',
          name: 'Custom Tabs Authoring Kit & Live @mise-maker/sdk Exports',
          description: 'docs/agent/CUSTOM_TABS.md paired with the exact live @mise-maker/sdk export list.',
          mimeType: 'text/markdown',
        },
        {
          uri: 'mise-maker://docs/index',
          name: 'Agent Contract Docs Section Index',
          description:
            'Compact table of contents (headings, slugs, approx token counts) for every docs/agent/*.md guide so you can read just one #section.',
          mimeType: 'application/json',
        },
      ];

      // Auto-register every docs/agent/*.md file so new docs are always discoverable
      for (const docFile of backend.listAgentDocs()) {
        resources.push({
          uri: `mise-maker://docs/${docFile}`,
          name: `Agent Doc: ${docFile}`,
          description: `Mise Maker contract guide (${docFile}).`,
          mimeType: 'text/markdown',
        });
      }

      // Dynamically register every active project's .mise-maker/tabs/*.tsx custom tab
      try {
        const { tabs } = await backend.listCustomTabs();
        for (const tab of tabs) {
          resources.push({
            uri: `mise-maker://custom-tabs/${tab.id}`,
            name: `Custom Tab: ${tab.label}`,
            description: tab.mcp?.whenToUse
              ? `${tab.description} When to use: ${tab.mcp.whenToUse}`
              : tab.description,
            mimeType: 'application/json',
          });
        }
      } catch {
        // Launcher mode or no active project — skip per-game custom tab resources
      }

      return resources;
    },
    read: async (uri: string): Promise<McpResourceContent> => {
      if (uri === 'mise-maker://capabilities') {
        return {
          uri,
          mimeType: 'application/json',
          text: compactJson(await backend.getCapabilities()),
        };
      }
      if (uri === 'mise-maker://project/config') {
        const [status, rules] = await Promise.all([backend.getStatus(), backend.getPipelineRules()]);
        return {
          uri,
          mimeType: 'application/json',
          text: compactJson({ studioConfig: status.config, pipelineConfig: rules.pipeline.config }),
        };
      }
      if (uri === 'mise-maker://project/gdd') {
        const design = await backend.getDesignWorkspace();
        return {
          uri,
          mimeType: 'text/markdown',
          text: design.gdd.exists ? design.gdd.content : '# docs/GAME_DESIGN.md not created yet.\n',
        };
      }
      if (uri === 'mise-maker://review/open') {
        const res = await backend.getOpenReviewQueue('all');
        return {
          uri,
          mimeType: 'application/json',
          text: compactJson({
            ...res,
            counts: nonZeroCounts(res.counts),
            awaiting_human_verification: {
              total: res.awaiting_human_verification.total,
              counts: nonZeroCounts(res.awaiting_human_verification.counts),
            },
          }),
        };
      }
      if (uri === 'mise-maker://sdk/custom-tabs') {
        const doc = backend.readAgentDoc('CUSTOM_TABS.md');
        const header = `<!-- Live @mise-maker/sdk exports: ${MISE_MAKER_SDK_EXPORTS.join(', ')} -->\n\n`;
        return { uri, mimeType: 'text/markdown', text: header + doc };
      }
      if (uri === 'mise-maker://docs/index') {
        const index = backend.listAgentDocs().map((file) => {
          const content = backend.readAgentDoc(file);
          return {
            file,
            approxTokens: Math.max(1, Math.ceil(content.length / 4)),
            sections: indexMarkdownSections(content),
          };
        });
        return {
          uri,
          mimeType: 'application/json',
          text: compactJson(index),
        };
      }
      if (uri.startsWith('mise-maker://docs/')) {
        const rawRest = uri.slice('mise-maker://docs/'.length);
        const hashIdx = rawRest.indexOf('#');
        let filename: string;
        let slug: string;
        try {
          filename = decodeURIComponent(hashIdx >= 0 ? rawRest.slice(0, hashIdx) : rawRest);
          slug = hashIdx >= 0 ? decodeURIComponent(rawRest.slice(hashIdx + 1)) : '';
        } catch {
          throw Object.assign(new Error(`Malformed URI encoding in ${uri}`), { code: -32602 });
        }
        const doc = backend.readAgentDoc(filename);
        if (slug) {
          const slice = extractMarkdownSection(doc, slug);
          if (!slice) {
            const available = indexMarkdownSections(doc)
              .map((s) => s.slug)
              .join(', ');
            throw Object.assign(
              new Error(`Section '#${slug}' not found in ${filename}. Available: ${available || '(none)'}`),
              { code: -32002 }
            );
          }
          return { uri, mimeType: 'text/markdown', text: slice };
        }
        return {
          uri,
          mimeType: 'text/markdown',
          text: doc,
        };
      }
      if (uri.startsWith('mise-maker://custom-tabs/')) {
        let tabId: string;
        try {
          tabId = decodeURIComponent(uri.slice('mise-maker://custom-tabs/'.length));
        } catch {
          throw Object.assign(new Error(`Invalid custom tab resource URI encoding: ${uri}`), { code: -32602 });
        }
        const { tabs, ledger } = await backend.listCustomTabs();
        const tab = tabs.find((t) => t.id === tabId);
        if (!tab) {
          throw Object.assign(new Error(`Custom tab resource not found: ${tabId}`), { code: -32002 });
        }
        const computedSummary = tab.hasMcpCompanion
          ? await backend.runCustomTabSummary(tab.id)
          : undefined;
        return {
          uri,
          mimeType: 'application/json',
          text: compactJson({
            tab,
            effectiveDataFiles: Array.from(
              new Set([...(tab.mcp?.dataFiles || []), ...(tab.inferredDataFiles || [])])
            ),
            reviews: ledger.custom_reviews?.[tab.id] || {},
            ...(computedSummary ? { computedSummary } : {}),
          }),
        };
      }
      throw Object.assign(new Error(`Unknown Mise Maker MCP resource: ${uri}`), { code: -32002 });
    },
  });

  // Prompts (1-command workflows replacing manual copy-paste)
  server.registerPrompt({
    name: 'process_review_queue',
    description:
      'Process all open human review items across Mise Maker (assets, captures, tuning, performance, simulations, design, and custom tabs) via MCP.',
    arguments: [
      {
        name: 'section',
        description: 'Optional section filter (default: all).',
        required: false,
      },
    ],
    handler: async (args) => {
      const section = args.section?.trim() || 'all';
      return {
        description: `Process open Mise Maker review queue (${section})`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Process the open Mise Maker review queue (section: \`${section}\`) via MCP:`,
                '1. Call `mise_status` and `review_get_queue({ section: "' + section + '" })`. Treat notes as Feedback for Agent—translate critiques into concrete code, data, or positive asset specs.',
                'For items with `intent: "discuss"`, do NOT edit files or call `review_mark_addressed` yet—investigate relevant context and propose 2-3 concrete options with tradeoffs in chat first.',
                '2. For open `capture_reviews`, call `review_inspect_capture` (open crops + metadata). Whole-frame feedback and each crop (`annotationId`) are separate items.',
                '3. For `custom_reviews`, call `custom_tabs_inspect({ tabId })` to read `tabMeta.mcp.llmGuidance`, `dataFiles`, and any `_<tabId>.mcp.ts` summary.',
                '4. Before sourcing/generating assets, call `pipeline_get_rules` and follow `pipeline.config.json`. Stage multi-option takes in `assets/_staging/` + `asset_propose_options`, or write canonical files to `assets/` and mark them addressed (`re-review`).',
                '5. Apply fixes (prefer `game_data({ operation: "patch", ... })` for targeted data edits) and verify (`run_studio_action({ action: "verify" })` or `linter`/`capture_snap`).',
                '6. Batch all resolved items into a single `review_mark_addressed({ items: [...], runVerify: true })` call. Never approve human verdicts.',
              ].join('\n'),
            },
          },
        ],
      };
    },
  });

  server.registerPrompt({
    name: 'author_custom_tab',
    description:
      'Create or upgrade a per-game custom tab in .mise-maker/tabs/<slug>.tsx with full MCP discoverability (tabMeta.mcp + optional _<slug>.mcp.ts summary hook) and self-healing verification.',
    arguments: [
      { name: 'label', description: 'Human tab label (e.g. "Deck Curve").', required: true },
      { name: 'purpose', description: 'What the tab should visualize, edit, and review.', required: true },
    ],
    handler: async (args) => {
      const label = args.label?.trim() || 'Custom Lab';
      const purpose = args.purpose?.trim() || 'Inspect and tune core game data with live review ledger feedback.';
      return {
        description: `Author custom Mise Maker tab: ${label}`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Create a per-game custom Mise Maker tab named **${label}**.`,
                `**Purpose:** ${purpose}`,
                '',
                '1. Read `mise-maker://docs/CUSTOM_TABS.md#2-mise-makersdk-api`, `#5-mcp-discoverability`, and ONE matching recipe (`#recipe-a`, `#recipe-b`, or `#recipe-c`; check `mise-maker://docs/index` for slugs), plus `game_data({ operation: "list" })`.',
                '2. Write `.mise-maker/tabs/<slug>.tsx` importing ONLY from `react` and `@mise-maker/sdk`.',
                '3. Populate `export const tabMeta` with `id`, `label`, `description`, and `mcp: { whenToUse, dataFiles, reviewKeys, suggestedActions, llmGuidance }`, and wire `useCustomReview(tabMeta.id, ctx.ledgerApi)`.',
                '4. If computed domain metrics/outliers help LLMs, add `.mise-maker/tabs/_<slug>.mcp.ts` exporting `export async function summarize(ctx)`.',
                '5. Verify zero compile/runtime errors and `mcpReadiness.ready === true` via `custom_tabs_inspect({ tabId: "<slug>", includeSummary: true })`.',
              ].join('\n'),
            },
          },
        ],
      };
    },
  });

  server.registerPrompt({
    name: 'run_design_audit',
    description:
      'Sync docs/GAME_DESIGN.md and produce quest-log-sized, evidence-backed design audit suggestions in docs/design_audit.json.',
    handler: async () => ({
      description: 'Run structured Mise Maker Design Audit',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              'Run a structured Design Audit for the active project:',
              '1. Read `mise-maker://docs/DESIGN_AUDIT.md`, `mise-maker://project/gdd`, and call `mise_status` + `game_data({ operation: "list" })`.',
              '2. Inspect the current codebase, `data/`, `assets/`, and recent captures via `review_inspect_capture`.',
              '3. Respect any previously dismissed suggestions in `docs/design_audit.json`—do not re-suggest intentional design choices.',
              '4. Update `docs/design_audit.json` with concrete, quest-log-sized (~1–4 hour) suggestions tied to real files.',
            ].join('\n'),
          },
        },
      ],
    }),
  });

  server.registerPrompt({
    name: 'triage_performance',
    description:
      'Profile and optimize frame times, hitch spikes, and asset/VRAM budgets using Mise Maker Performance tab and MCP.',
    handler: async () => ({
      description: 'Triage game performance and asset budgets',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              'Triage performance for the active game via MCP:',
              '1. Call `performance_inspect({ view: "overview" })`, `performance_inspect({ view: "budgets" })`, and `review_get_queue({ section: "perf" })`.',
              '2. Inspect the latest run via `performance_inspect({ view: "run", file: "<latest>" })` (or check `view: "live"` if the game is running).',
              '3. Identify the top phase/zone/hitch/asset-budget offenders, apply targeted optimizations in the game repo, and re-run `run_studio_action({ action: "benchmark", params: { label: "after_opt" } })`.',
              '4. Verify measurable gains with `performance_inspect({ view: "diff", file: "<after>", baselineFile: "<before>" })` and call `review_mark_addressed` on any resolved `perf_reviews` items.',
            ].join('\n'),
          },
        },
      ],
    }),
  });

  return server;
}
