import {
  ALLOWLISTED_ACTION_IDS,
  ALLOWLISTED_STUDIO_ACTIONS,
  MISE_MAKER_VERSION,
  MISE_MAKER_SDK_EXPORTS,
  LEDGER_ALL_SECTIONS,
} from '../src/shared/capabilities.ts';
import {
  computePerfSummary,
  computePhaseBreakdown,
  computeZoneBreakdown,
  derivePerfAlerts,
  diffPerfRuns,
  extractWorstHitches,
} from '../src/shared/perfAnalysis.ts';
import type { SimRunSnapshot } from '../src/shared/types.ts';
import type { McpBackend } from './mcpBackend.ts';
import {
  type McpContentBlock,
  McpProtocolServer,
  type McpResourceContent,
  type McpResourceDefinition,
  type McpToolResult,
} from './mcpProtocol.ts';

function jsonText(obj: unknown): McpToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }],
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

const ALLOWED_LIVE_RPC_PREFIXES = ['mise/', 'bevy/query', 'bevy/get', 'bevy/list'];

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
      'Get the active Mise Maker project, enabled tabs, open review badge counts, git changes, managed game process state, live engine bridge availability, live perf brief, and all discovered per-game custom tabs (.mise-maker/tabs/*.tsx) with their whenToUse hints and MCP readiness.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => jsonText(await backend.getStatus()),
  });

  // 2. mise_switch_project
  server.registerTool({
    name: 'mise_switch_project',
    description:
      'List discovered game projects or switch Mise Maker to a specific game repository path (`gameDir`). Call with no `gameDir` to list known projects.',
    inputSchema: {
      type: 'object',
      properties: {
        gameDir: {
          type: 'string',
          description: 'Absolute path to the game directory containing studio.config.json. Omit to list known projects.',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const gameDir = typeof args.gameDir === 'string' ? args.gameDir.trim() : '';
      if (!gameDir) {
        return jsonText(await backend.listProjects());
      }
      return jsonText(await backend.switchProject(gameDir));
    },
  });

  // 3. review_get_queue
  server.registerTool({
    name: 'review_get_queue',
    description: `Read open items waiting on the coding agent from docs/review_ledger.json (sections: ${LEDGER_ALL_SECTIONS.join(', ')}). Excludes items already marked ready for human sign-off (re-review) by default, reporting those counts separately under awaiting_human_verification. Notes are Feedback for Agent—translate critiques into concrete code/data/asset specifications rather than pasting negative prose into generation prompts.`,
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          description:
            'Optional section filter: all | assets | captures | tuning | design | simulations | narrative | perf | sprites | combat | levels | custom | general (or any raw ledger section key). Default: all.',
        },
        include_re_review: {
          type: 'boolean',
          description:
            'When true, also include items already addressed by an agent and waiting on human verification (re-review). Default: false.',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const section = typeof args.section === 'string' && args.section.trim() ? args.section.trim() : 'all';
      const includeReReview = args.include_re_review === true;
      return jsonText(await backend.getOpenReviewQueue(section, { includeReReview }));
    },
  });

  // 4. review_inspect_capture
  server.registerTool({
    name: 'review_inspect_capture',
    description:
      'Inspect a playtest capture and its region annotations. Returns .meta.json (camera, viewport, world_pos, player, nearby_entities) PLUS inline PNG image blocks for cropped issue cutouts and/or the full capture screenshot so you can see the exact visual issue.',
    inputSchema: {
      type: 'object',
      properties: {
        rel: {
          type: 'string',
          description: 'Relative capture path inside docs/captures/ (e.g. 2026-12-12_21-45/playtest_20261212.png). Omit to list all captures.',
        },
        annotationId: {
          type: 'string',
          description: 'Optional specific annotation ID to inspect.',
        },
        includeFullImage: {
          type: 'boolean',
          description: 'Include the full screenshot as an inline PNG image block (default true if no crops, false when inspecting specific crops unless requested).',
        },
        includeCrops: {
          type: 'boolean',
          description: 'Include cropped issue cutouts (_crops/*.png) as inline PNG image blocks (default true).',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const captures = await backend.listCaptures();
      const rel = typeof args.rel === 'string' ? args.rel.trim() : '';
      const annotationId = typeof args.annotationId === 'string' ? args.annotationId.trim() : '';

      if (!rel && !annotationId) {
        return jsonText({
          count: captures.length,
          captures: captures.map((c) => ({
            rel: c.rel,
            mediaType: c.mediaType || 'image',
            mtimeMs: c.mtimeMs,
            status: c.review.status,
            note: c.review.note,
            openAnnotationCount: (c.review.annotations || []).filter((a) => a.status === 'open').length,
            level_id: c.meta?.level_id || c.meta?.scene,
            room_id: c.meta?.room_id,
            camera: c.meta?.camera,
          })),
        });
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

      const targetAnnotations = annotationId
        ? (found.review.annotations || []).filter((a) => a.id === annotationId)
        : found.review.annotations || [];
      const includeCrops = args.includeCrops !== false;
      const includeFull =
        typeof args.includeFullImage === 'boolean'
          ? args.includeFullImage
          : targetAnnotations.length === 0 || (!annotationId && Boolean(found.review.note?.trim()));

      const blocks: McpContentBlock[] = [
        {
          type: 'text',
          text: JSON.stringify(
            {
              rel: found.rel,
              mediaType: found.mediaType || 'image',
              meta: found.meta,
              review: {
                status: found.review.status,
                tags: found.review.tags,
                note: found.review.note,
                agent_fix: found.review.agent_fix,
              },
              annotations: targetAnnotations,
            },
            null,
            2
          ),
        },
      ];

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
            blocks.push({ type: 'image', data: fullImg.base64, mimeType: 'image/png' });
          }
        }
      }

      if (includeCrops) {
        for (const ann of targetAnnotations.slice(0, 6)) {
          if (!ann.crop_image) continue;
          const cropImg = await backend.readCapturePngBase64('crop', ann.crop_image);
          if (cropImg) {
            blocks.push({
              type: 'text',
              text: `Crop for annotation ${ann.id} (${ann.label}, category=${ann.category}${typeof ann.timestamp_sec === 'number' ? `, timestamp=${ann.timestamp_sec.toFixed(2)}s` : ''}${ann.world_pos ? `, world_pos=(${ann.world_pos.x}, ${ann.world_pos.y})` : ''}):`,
            });
            blocks.push({ type: 'image', data: cropImg.base64, mimeType: 'image/png' });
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
      'Record your fix summary (and optional verification capture ref) on a review ledger item and transition it to `re-review` for human sign-off. Works for assets (including brand-new canonical files written straight to `assets/`, transitioning `unreviewed`/`edit`/`redo` -> `re-review`), captures (omit `annotationId` for whole-screenshot feedback, or pass `annotationId` for a specific crop), general_notes, level_pins, custom_reviews, and all *_reviews sections. Agents can NEVER approve human verdicts—approval stays strictly with the human in Mise Maker.',
    inputSchema: {
      type: 'object',
      required: ['section', 'key', 'summary'],
      properties: {
        section: {
          type: 'string',
          description: `Ledger section: assets | capture_reviews | general_notes | level_pins | custom_reviews | ${LEDGER_ALL_SECTIONS.filter((s) => s.endsWith('_reviews') && s !== 'capture_reviews' && s !== 'custom_reviews').join(' | ')}.`,
        },
        key: {
          type: 'string',
          description: 'Item key (asset key, capture rel, general_notes id, pin id, data file key, perf run key, or custom review key).',
        },
        summary: {
          type: 'string',
          description: 'Concise description of what you fixed and how you verified it.',
        },
        tabId: {
          type: 'string',
          description: 'Required when section is `custom_reviews`.',
        },
        annotationId: {
          type: 'string',
          description: 'Optional annotation ID when section is `capture_reviews`. Omit to mark whole-screenshot feedback addressed; provide to mark a specific cropped region addressed.',
        },
        verificationCapture: {
          type: 'string',
          description: 'Optional relative filename of a post-fix verification capture in docs/captures/.',
        },
        runVerify: {
          type: 'boolean',
          description:
            'Optional. When true, runs the project smoke verification command (`commands.verify` or `commands.linter`) and attaches the pass/fail result so the human sees smoke status before re-verifying.',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const res = await backend.markAddressed({
        section: String(args.section || ''),
        key: String(args.key || ''),
        summary: String(args.summary || ''),
        tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
        annotationId: typeof args.annotationId === 'string' ? args.annotationId : undefined,
        verificationCapture:
          typeof args.verificationCapture === 'string' ? args.verificationCapture : undefined,
      });
      let verifyResult: { ok: boolean; exitCode: number; summary: string } | undefined;
      if (args.runVerify === true) {
        const vr = await backend.runAction('verify', {});
        const summary = (vr.ok ? vr.stdout : vr.stderr || vr.stdout)
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0)
          .slice(-4)
          .join(' | ')
          .slice(0, 240);
        verifyResult = { ok: vr.ok, exitCode: vr.exitCode, summary };
      }
      return jsonText({ ok: true, ...res, ...(verifyResult ? { verify: verifyResult } : {}) });
    },
  });

  // 5b. asset_propose_options
  server.registerTool({
    name: 'asset_propose_options',
    description:
      'Propose 1–12 staged candidate options (previously written under `assets/_staging/`) for an existing asset replacement or a brand-new asset slot. Transitions the asset to `re-review` so the human can compare options side-by-side in the Assets workspace and pick a winner. Agents can NEVER self-approve.',
    inputSchema: {
      type: 'object',
      required: ['targetRel', 'summary', 'options'],
      properties: {
        targetRel: {
          type: 'string',
          description:
            'Canonical target path relative to `assets/` (e.g. `sprites/hero_knight.png`, `sfx/sword_clash.wav`, `models/torch.glb`). Works for both existing assets and brand-new asset slots not yet on disk.',
        },
        summary: {
          type: 'string',
          description: 'Concise overview of what differs across the proposed options.',
        },
        group: {
          type: 'string',
          description: 'Optional logical asset group (e.g. "GunSFX", "Character Models", "Enemies") stored in docs/review_ledger.json.',
        },
        options: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          description: 'Staged candidate options inside `assets/_staging/` to present to the user.',
          items: {
            type: 'object',
            required: ['candidateRel'],
            properties: {
              candidateRel: {
                type: 'string',
                description: 'Relative file path inside `assets/_staging/` (must already exist on disk).',
              },
              label: {
                type: 'string',
                description: 'Short human-readable option title (e.g. "Crimson Cloak").',
              },
              note: {
                type: 'string',
                description: 'Brief rationale explaining what makes this option distinct.',
              },
              source: {
                type: 'string',
                description: 'Optional compact source/seed label (e.g. "AI Fast · seed 4012" or "CC0 Kenney").',
              },
              provenance: {
                type: 'object',
                description:
                  'Optional provenance entry automatically merged into `assets/provenance.json` when the user picks this option.',
                properties: {
                  source_type: { type: 'string' },
                  license: { type: 'string' },
                  author: { type: 'string' },
                  pack_name: { type: 'string' },
                  source_url: { type: 'string' },
                  attribution_required: { type: 'boolean' },
                  finish_mode: { type: 'string' },
                },
              },
            },
            additionalProperties: false,
          },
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
    description:
      'List assets (with dates, git_changed status, and group assignments) or organize assets into virtual groups (e.g. "GunSFX", "Character Models", "Enemies") persisted in docs/review_ledger.json without moving files on disk.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'assign', 'rename', 'ungroup'],
          description:
            '`list` returns groups & filtered/sorted assets; `assign` sets or clears `group` on `keys`; `rename` renames `fromGroup` -> `toGroup`; `ungroup` removes `group` from its assets (never deletes files).',
        },
        keys: {
          type: 'array',
          items: { type: 'string' },
          description: 'For `assign`: asset keys/paths (e.g. `["assets/audio/shot.wav", "audio/reload.wav"]`).',
        },
        group: {
          type: ['string', 'null'],
          description:
            'For `assign` (group name, or null/empty to ungroup), `ungroup` (group to dissolve), or `list` (filter by group name).',
        },
        fromGroup: {
          type: 'string',
          description: 'For `rename`: existing group name.',
        },
        toGroup: {
          type: 'string',
          description: 'For `rename`: new group name.',
        },
        ungroupedOnly: {
          type: 'boolean',
          description: 'For `list`: when true, return only assets without a group.',
        },
        modality: {
          type: 'string',
          enum: ['visual', 'audio', 'model'],
          description: 'For `list`: optional modality filter.',
        },
        status: {
          type: 'string',
          description: 'For `list`: optional status filter (unreviewed, edit, redo, re-review, approved, deferred).',
        },
        gitChangedOnly: {
          type: 'boolean',
          description: 'For `list`: when true, return only assets with uncommitted/untracked git changes.',
        },
        sort: {
          type: 'string',
          enum: ['date_desc', 'date_asc', 'name_asc', 'name_desc', 'type', 'size_desc'],
          description: 'For `list`: sort order (default name_asc).',
        },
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
        return jsonText(res);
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
      'Start, stop, restart, check status, or tail runtime logs (stdout/stderr + forwarded web-game browser errors on stream="browser") for the active game process managed by Mise Maker (`studio.config.json` -> `commands.play`).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['start', 'stop', 'restart', 'status', 'logs'] },
        since: {
          type: 'number',
          description: 'Optional log cursor ID when action is `logs` or `status`.',
        },
        tail: {
          type: 'number',
          description: 'Maximum number of recent log lines to return (default 80).',
        },
        level: {
          type: 'string',
          enum: ['info', 'warn', 'error'],
          description: 'Optional log severity filter when action is `logs` or `status`.',
        },
        stream: {
          type: 'string',
          enum: ['stdout', 'stderr', 'system', 'browser'],
          description: 'Optional log stream filter (use `browser` for forwarded web-game runtime/asset errors).',
        },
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
        args.stream === 'stdout' || args.stream === 'stderr' || args.stream === 'system' || args.stream === 'browser'
          ? args.stream
          : undefined;
      const status = await backend.gameControl(action, since, { level, stream });
      return jsonText({
        ...status,
        logs: status.logs.slice(-tail),
      });
    },
  });

  // 7. capture_snap
  server.registerTool({
    name: 'capture_snap',
    description:
      'Trigger a live verification screenshot + .meta.json capture via the active engine bridge (optionally positioning the camera at a saved pose for Before/After verification) and return the resulting PNG inline.',
    inputSchema: {
      type: 'object',
      properties: {
        pause: { type: 'boolean', description: 'Pause the game on capture (default false).' },
        namePrefix: { type: 'string', description: 'Filename prefix (default "verify").' },
        camera: {
          type: 'object',
          description: 'Optional target camera pose to teleport to before snapping.',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            zoom: { type: 'number' },
            follow_player: { type: 'boolean' },
          },
          required: ['x', 'y'],
          additionalProperties: false,
        },
        includeImage: {
          type: 'boolean',
          description: 'Return the newly captured PNG inline as an MCP image block (default true).',
        },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const camera =
        args.camera && typeof args.camera === 'object'
          ? (args.camera as { x: number; y: number; zoom?: number; follow_player?: boolean })
          : undefined;
      const res = await backend.snapCapture({
        pause: Boolean(args.pause),
        namePrefix: typeof args.namePrefix === 'string' ? args.namePrefix : 'verify',
        camera,
      });
      if (!res.ok) {
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
      }
      const blocks: McpContentBlock[] = [{ type: 'text', text: JSON.stringify(res, null, 2) }];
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
      'Call a safe live runtime RPC method on the running game bridge (e.g. `mise/get_snapshot`, `mise/teleport_camera`, `mise/teleport_player`, `mise/set_debug`, `mise/step_frame`, `mise/get_telemetry`, `mise/reload_data`, `bevy/query`).',
    inputSchema: {
      type: 'object',
      required: ['method'],
      properties: {
        method: { type: 'string', description: 'RPC method name (must start with mise/ or bevy/query|get|list).' },
        params: { description: 'Optional JSON params payload for the RPC method.' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const method = String(args.method || '').trim();
      if (!ALLOWED_LIVE_RPC_PREFIXES.some((p) => method.startsWith(p))) {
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
    description: `Run one of Mise Maker's allowlisted local actions: ${ALLOWLISTED_STUDIO_ACTIONS.map((a) => `${a.id} (${a.label})`).join(', ')}. Never executes arbitrary shell commands.`,
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: [...ALLOWLISTED_ACTION_IDS],
          description: 'Allowlisted studio action ID.',
        },
        params: {
          type: 'object',
          description: 'Optional action-specific parameters (e.g. { label, seeds, suite } for simulate, { label, durationS } for benchmark).',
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
      return {
        isError: !res.ok,
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
      };
    },
  });

  // 10. game_data
  server.registerTool({
    name: 'game_data',
    description:
      'List, read, or write declarative game tuning files under data/ (JSON, RON, TOML, YAML). For Bevy RON projects, structured writes are validated through the game\'s own `data_codec` binary.',
    inputSchema: {
      type: 'object',
      required: ['operation'],
      properties: {
        operation: { type: 'string', enum: ['list', 'read', 'write'] },
        path: { type: 'string', description: 'Relative path inside data/ (required for read and write).' },
        mode: { type: 'string', enum: ['structured', 'raw'], description: 'Write mode (default structured when data is provided).' },
        data: { description: 'Structured JSON payload for write.' },
        rawText: { type: 'string', description: 'Raw text payload for write when mode is raw.' },
        codecKind: { type: 'string', description: 'Optional RON codec kind override (e.g. level, sprite, weapons, enemies).' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const op = String(args.operation || 'list');
      if (op === 'list') return jsonText(await backend.listGameData());
      const rel = String(args.path || '').trim();
      if (!rel) {
        return { isError: true, content: [{ type: 'text', text: 'Missing `path` for game_data operation.' }] };
      }
      if (op === 'read') return jsonText(await backend.readGameData(rel));
      if (op === 'write') {
        const mode = args.mode === 'raw' || (args.data === undefined && typeof args.rawText === 'string')
          ? 'raw'
          : 'structured';
        return jsonText(
          await backend.writeGameData({
            path: rel,
            mode,
            data: args.data,
            rawText: typeof args.rawText === 'string' ? args.rawText : undefined,
            codecKind: typeof args.codecKind === 'string' ? args.codecKind : undefined,
          })
        );
      }
      return { isError: true, content: [{ type: 'text', text: `Unknown operation: ${op}` }] };
    },
  });

  // 11. simulations_inspect
  server.registerTool({
    name: 'simulations_inspect',
    description:
      'Inspect Monte Carlo simulation snapshots under docs/simulations/*.json: list runs, read a specific run, or compute a before/after diff between two runs.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Specific snapshot filename to read.' },
        baselineFile: {
          type: 'string',
          description: 'Optional baseline snapshot filename to diff against `file`.',
        },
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
      'Inspect the Performance tab data: list docs/perf/*.json runs, read a run with computed summary/phases/zones/hitches/alerts, diff two runs (before/after optimization), check live telemetry buffer, inspect static asset/VRAM budgets, or read live game process CPU/RSS.',
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['overview', 'run', 'diff', 'live', 'budgets', 'process'],
          description: 'Which performance view to inspect (default: overview).',
        },
        file: { type: 'string', description: 'Run filename under docs/perf/ (required for view=run or view=diff).' },
        baselineFile: { type: 'string', description: 'Baseline run filename under docs/perf/ (required for view=diff).' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const view = typeof args.view === 'string' ? args.view : 'overview';
      if (view === 'overview') return jsonText(await backend.getPerfOverview());
      if (view === 'live') return jsonText(await backend.getPerfLive());
      if (view === 'budgets') return jsonText(await backend.getPerfBudgets());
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
        return jsonText({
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
        });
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
      'Inspect and evaluate per-game custom tabs (.mise-maker/tabs/*.tsx). Returns tabMeta (including mcp.whenToUse, dataFiles, llmGuidance), esbuild compile errors, browser CustomTabBoundary runtime errors, live custom_reviews[tabId] feedback, an automated mcpReadiness evaluation checklist, and optional computed metrics from _<tab-id>.mcp.ts companions.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'string',
          description: 'Optional custom tab ID to inspect in detail (omit to list and evaluate all custom tabs).',
        },
        includeSummary: {
          type: 'boolean',
          description: 'Execute the optional _<tab-id>.mcp.ts summarize(ctx) companion hook when present (default true when tabId is specified, false when listing all unless requested).',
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
        sdkExports: MISE_MAKER_SDK_EXPORTS,
        tabs: detailed,
      });
    },
  });

  // 14. pipeline_get_rules
  server.registerTool({
    name: 'pipeline_get_rules',
    description:
      'Read pipeline.config.json sourcing rules (including allow_ai_generation, local_library_path, preferred_licenses), visual/audio finishing presets, assets/provenance.json, and docs/local_asset_inventory.json summary so you respect sourcing & Steam disclosure policies.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => jsonText(await backend.getPipelineRules()),
  });

  // Resources (static + dynamic custom tabs + dynamic agent docs)
  server.setResourceHandlers({
    templates: [
      {
        uriTemplate: 'mise-maker://docs/{filename}',
        name: 'Mise Maker Agent Contract Doc',
        description: 'Read any contract guide in mise-maker/docs/agent/*.md.',
        mimeType: 'text/markdown',
      },
      {
        uriTemplate: 'mise-maker://custom-tabs/{tabId}',
        name: 'Per-Game Custom Tab Context',
        description: 'Manifest, tabMeta.mcp guidance, mcpReadiness, open reviews, and optional _<tabId>.mcp.ts computed summary for a custom tab.',
        mimeType: 'application/json',
      },
    ],
    list: async (): Promise<McpResourceDefinition[]> => {
      const resources: McpResourceDefinition[] = [
        {
          uri: 'mise-maker://capabilities',
          name: 'Mise Maker Capabilities',
          description: 'Live single-source capability manifest (tabs, actions, ledger sections, @mise-maker/sdk exports, custom tabs).',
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
          text: JSON.stringify(await backend.getCapabilities(), null, 2),
        };
      }
      if (uri === 'mise-maker://project/config') {
        const [status, rules] = await Promise.all([backend.getStatus(), backend.getPipelineRules()]);
        return {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(
            { studioConfig: status.config, pipelineConfig: rules.pipeline.config },
            null,
            2
          ),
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
        return {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(await backend.getOpenReviewQueue('all'), null, 2),
        };
      }
      if (uri === 'mise-maker://sdk/custom-tabs') {
        const doc = backend.readAgentDoc('CUSTOM_TABS.md');
        const header = `<!-- Live @mise-maker/sdk exports: ${MISE_MAKER_SDK_EXPORTS.join(', ')} -->\n\n`;
        return { uri, mimeType: 'text/markdown', text: header + doc };
      }
      if (uri.startsWith('mise-maker://docs/')) {
        const filename = decodeURIComponent(uri.slice('mise-maker://docs/'.length));
        return {
          uri,
          mimeType: 'text/markdown',
          text: backend.readAgentDoc(filename),
        };
      }
      if (uri.startsWith('mise-maker://custom-tabs/')) {
        const tabId = decodeURIComponent(uri.slice('mise-maker://custom-tabs/'.length));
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
          text: JSON.stringify(
            {
              tab,
              effectiveDataFiles: Array.from(
                new Set([...(tab.mcp?.dataFiles || []), ...(tab.inferredDataFiles || [])])
              ),
              reviews: ledger.custom_reviews?.[tab.id] || {},
              ...(computedSummary ? { computedSummary } : {}),
            },
            null,
            2
          ),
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
                `Process the open Mise Maker review queue (section: \`${section}\`) using the bundled MCP tools:`,
                '',
                '1. Call `mise_status` to confirm the active project and discover any per-game custom tabs.',
                `2. Call \`review_get_queue({ section: "${section}" })\` and read every open item carefully. Remember Feedback-for-Agent semantics: translate critiques into concrete code, data, or positive asset specifications.`,
                '3. For any open `capture_reviews`, call `review_inspect_capture` so you visually inspect the cropped PNGs, full screenshot (when `whole_frame_open` is true), and world/camera/entity metadata. Whole-screenshot feedback and each cropped region are separate tasks—mark each fixed crop with `annotationId`, and mark whole-screenshot feedback by omitting `annotationId`.',
                '4. For any `general_notes`, address each open note independently and mark it addressed with `review_mark_addressed({ section: "general_notes", key: note.id, summary })`.',
                '5. For any `custom_reviews`, call `custom_tabs_inspect` on that tab to read its `tabMeta.mcp.llmGuidance`, linked `dataFiles`, and any `_<tabId>.mcp.ts` computed summary.',
                '6. Before sourcing/generating assets, call `pipeline_get_rules` and strictly obey `pipeline.config.json`. When pitching multiple art/SFX/3D takes (for replacements or brand-new assets), stage candidate files under `assets/_staging/` and call `asset_propose_options` (with optional `group`). When writing a single brand-new canonical file straight to `assets/`, call `review_mark_addressed({ section: "assets", key: "assets/<rel>", summary })` so it moves from `unreviewed` to `re-review` (`To Verify`), and use `asset_groups` to organize assets into logical collections (e.g., `GunSFX`, `Character Models`, `Enemies`).',
                '7. Apply fixes inside the game repo (using `game_data` for RON/JSON validation where appropriate).',
                '8. Verify with `run_studio_action({ action: "linter" })` (and `rescan`, `simulate`, `benchmark`, or `capture_snap` where relevant).',
                '9. Call `review_mark_addressed` on each fixed or newly added canonical item with a concise `summary` (and optional `verificationCapture`). Never attempt to approve human verdicts.',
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
                '',
                `**Purpose:** ${purpose}`,
                '',
                '## Workflow',
                '1. Read `mise-maker://sdk/custom-tabs` and call `game_data({ operation: "list" })` to see the exact `@mise-maker/sdk` exports and game data files.',
                '2. Write `.mise-maker/tabs/<slug>.tsx` importing ONLY from `react` and `@mise-maker/sdk`.',
                '3. Populate `export const tabMeta` with rich MCP metadata so future LLM sessions automatically discover when to use this tab:',
                '   ```ts',
                '   export const tabMeta = {',
                '     id: "<slug>",',
                '     label: "<label>",',
                '     description: "...",',
                '     mcp: {',
                '       whenToUse: "When to consult or update this tab...",',
                '       dataFiles: ["..."],',
                '       reviewKeys: "What review keys mean in custom_reviews[<slug>]",',
                '       suggestedActions: ["linter"],',
                '       llmGuidance: "Domain invariants or balance targets for agents...",',
                '     },',
                '   };',
                '   ```',
                '4. Wire `useCustomReview(tabMeta.id, ctx.ledgerApi)` so human feedback persists into `docs/review_ledger.json`.',
                '5. If the tab computes domain outliers, curves, or health metrics that would help an LLM, also create a lightweight pure-TS companion `.mise-maker/tabs/_<slug>.mcp.ts` exporting `export async function summarize(ctx) { ... }`.',
                '6. Call `custom_tabs_inspect({ tabId: "<slug>", includeSummary: true })` to verify zero compile/runtime errors, `mcpReadiness.ready === true`, and clean companion summary output. Fix any reported errors before finishing.',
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
