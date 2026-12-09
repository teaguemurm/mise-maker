import http from 'node:http';
import { callBevyRemote } from './bevyProxy.ts';
import {
  CaptureWatcher,
  deleteCaptureBundle,
  listRichCaptures,
  removeCropPngSafe,
  saveCropPng,
  snapLiveCapture,
} from './captures.ts';
import { getChangesSummary } from './changes.ts';
import { runAllowlistedCommand } from './commands.ts';
import {
  loadStudioContext,
  loadStudioContextForDir,
  updateCaptureConfigAtomic,
  updateTabsConfigAtomic,
} from './config.ts';
import { resolveSafeFile, streamFileWithRange } from './files.ts';
import {
  listAllTuningFiles,
  listCaptures,
  listDataFiles,
  readSchemaFile,
  readTuningFile,
  writeSchemaFile,
  writeTuningFile,
} from './gameData.ts';
import { GameProcessManager } from './gameProcess.ts';
import {
  readPipelinePayload,
  readProvenancePayload,
  writePipelineConfigAtomic,
} from './pipeline.ts';
import {
  attachExistingProject,
  createNewProject,
  discoverProjects,
  inspectExistingProject,
  recordProjectOpened,
} from './projects.ts';
import type {
  AttachProjectRequest,
  CreateProjectRequest,
  ProjectsListPayload,
  StudioConfig,
} from '../src/shared/types.ts';
import {
  deleteCaptureAnnotation,
  deleteLevelPin,
  getWaveform,
  type LedgerStateCache,
  readLedgerSync,
  rescanAssets,
  updateAssetVerdict,
  updateCaptureReview,
  updateGeneralFeedback,
  updateLevelGeneralFeedback,
  updateSectionVerdict,
  updateToolFeedback,
  upsertCaptureAnnotation,
  upsertLevelPin,
} from './ledger.ts';

let ctx = loadStudioContext();
let gameProc = new GameProcessManager(ctx);
const captureWatcher = new CaptureWatcher(ctx);
const cache: LedgerStateCache = {
  ledger: readLedgerSync(ctx.ledgerPath),
  items: [],
  waveformCache: new Map(),
};
let switchLock: Promise<void> = Promise.resolve();

try {
  recordProjectOpened(ctx.gameDir);
} catch {
  // non-fatal if cache dir is unwritable
}

async function switchActiveProject(
  targetGameDir: string
): Promise<{ config: StudioConfig; projects: ProjectsListPayload }> {
  let result!: { config: StudioConfig; projects: ProjectsListPayload };
  const run = async () => {
    const nextCtx = loadStudioContextForDir(targetGameDir, ctx.apiPort);
    await gameProc.stop();
    ctx = nextCtx;
    gameProc = new GameProcessManager(nextCtx);
    captureWatcher.rebind(nextCtx);
    cache.ledger = readLedgerSync(nextCtx.ledgerPath);
    cache.items = [];
    cache.waveformCache.clear();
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
      `[director-console sidecar] switched gameDir = ${nextCtx.gameDir} (${nextCtx.config.title} / ${nextCtx.config.genre})`
    );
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

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(data)),
    'Cache-Control': 'no-cache',
  });
  res.end(data);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf-8').trim();
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${ctx.apiPort}`);
  const pathname = url.pathname;
  const method = (req.method || 'GET').toUpperCase();

  try {
    // Health, Config & Multi-Project Management
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, project: ctx.config.project, gameDir: ctx.gameDir });
    }
    if (method === 'GET' && pathname === '/api/config') {
      return sendJson(res, 200, ctx.config);
    }
    if (method === 'PUT' && pathname === '/api/config/capture') {
      const body = await readJsonBody(req);
      const capture = updateCaptureConfigAtomic(ctx, body);
      return sendJson(res, 200, { capture, config: ctx.config });
    }
    if (method === 'PUT' && pathname === '/api/config/tabs') {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.tabs)) {
        return sendJson(res, 400, { error: 'Expected tabs array' });
      }
      const tabs = updateTabsConfigAtomic(
        ctx,
        body.tabs.filter((t): t is string => typeof t === 'string')
      );
      return sendJson(res, 200, { tabs, config: ctx.config });
    }
    if (method === 'GET' && pathname === '/api/projects') {
      return sendJson(res, 200, discoverProjects(ctx.gameDir));
    }
    if (method === 'POST' && pathname === '/api/projects/switch') {
      const body = await readJsonBody(req);
      const target = String(body.gameDir || '').trim();
      if (!target) return sendJson(res, 400, { error: 'Missing gameDir' });
      const switched = await switchActiveProject(target);
      return sendJson(res, 200, switched);
    }
    if (method === 'POST' && pathname === '/api/projects/create') {
      const body = (await readJsonBody(req)) as unknown as CreateProjectRequest;
      const created = await createNewProject(body);
      return sendJson(res, 201, {
        ...created,
        projects: discoverProjects(ctx.gameDir),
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
      const attached = attachExistingProject(body);
      const switched = await switchActiveProject(attached.gameDir);
      return sendJson(res, 200, {
        ...switched,
        createdFiles: attached.createdFiles,
      });
    }

    // Allowlisted File Streaming with HTTP Range
    if (method === 'GET' && pathname.startsWith('/api/files/')) {
      const rest = pathname.slice('/api/files/'.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) return sendJson(res, 400, { error: 'Missing slot or path' });
      const slot = decodeURIComponent(rest.slice(0, slash));
      const rel = decodeURIComponent(rest.slice(slash + 1));
      const full = resolveSafeFile(ctx, slot, rel);
      return streamFileWithRange(req, res, full);
    }

    // Audio Waveform Peaks
    if (method === 'GET' && pathname === '/api/waveform') {
      const slot = url.searchParams.get('slot') || 'asset';
      const rel = url.searchParams.get('rel') || '';
      const full = resolveSafeFile(ctx, slot, rel);
      const wf = await getWaveform(ctx, cache, full);
      return sendJson(res, 200, wf);
    }

    // Unified Ledger & Asset Scan
    if (method === 'GET' && pathname === '/api/ledger') {
      if (cache.items.length === 0) {
        await rescanAssets(ctx, cache);
      } else {
        cache.ledger = readLedgerSync(ctx.ledgerPath);
      }
      return sendJson(res, 200, { ledger: cache.ledger, items: cache.items });
    }
    if (method === 'POST' && pathname === '/api/ledger/rescan') {
      const out = await rescanAssets(ctx, cache);
      return sendJson(res, 200, out);
    }
    if (method === 'POST' && pathname === '/api/ledger/verdict') {
      const body = await readJsonBody(req);
      const ledger = updateAssetVerdict(ctx, cache, body as Parameters<typeof updateAssetVerdict>[2]);
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/animation') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        ctx,
        cache,
        'animation_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/combat') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        ctx,
        cache,
        'combat_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/data') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        ctx,
        cache,
        'data_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/pin') {
      const body = await readJsonBody(req);
      const ledger = upsertLevelPin(ctx, cache, body as Parameters<typeof upsertLevelPin>[2]);
      return sendJson(res, 200, { ledger });
    }
    if (method === 'DELETE' && pathname.startsWith('/api/ledger/pin/')) {
      const pinId = decodeURIComponent(pathname.slice('/api/ledger/pin/'.length));
      const ledger = deleteLevelPin(ctx, cache, pinId);
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/tool-feedback') {
      const body = await readJsonBody(req);
      const ledger = updateToolFeedback(ctx, cache, String(body.tool_feedback ?? ''));
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/general-feedback') {
      const body = await readJsonBody(req);
      const ledger = updateGeneralFeedback(ctx, cache, String(body.general_feedback ?? ''));
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/level-entity') {
      const body = await readJsonBody(req);
      const ledger = updateSectionVerdict(
        ctx,
        cache,
        'level_entity_reviews',
        body as Parameters<typeof updateSectionVerdict>[3]
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/level-general') {
      const body = await readJsonBody(req);
      const ledger = updateLevelGeneralFeedback(
        ctx,
        cache,
        String(body.levelId || ''),
        String(body.text ?? '')
      );
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/capture') {
      const body = await readJsonBody(req);
      const ledger = updateCaptureReview(ctx, cache, body as Parameters<typeof updateCaptureReview>[2]);
      return sendJson(res, 200, { ledger });
    }
    if (method === 'POST' && pathname === '/api/ledger/capture/annotation') {
      const body = await readJsonBody(req);
      const rel = String(body.rel || '');
      const annIn = (body.annotation || {}) as Record<string, unknown>;
      const cropPngBase64 = typeof body.cropPngBase64 === 'string' ? body.cropPngBase64 : '';
      const result = upsertCaptureAnnotation(ctx, cache, {
        rel,
        annotation: annIn as Parameters<typeof upsertCaptureAnnotation>[2]['annotation'],
      });
      if (cropPngBase64) {
        const cropRel = saveCropPng(ctx, result.annotation.id, cropPngBase64);
        const savedWithCrop = upsertCaptureAnnotation(ctx, cache, {
          rel,
          annotation: { ...result.annotation, crop_image: cropRel },
        });
        return sendJson(res, 200, savedWithCrop);
      }
      return sendJson(res, 200, result);
    }
    if (method === 'DELETE' && pathname === '/api/ledger/capture/annotation') {
      const body = await readJsonBody(req);
      const rel = String(body.rel || '');
      const id = String(body.id || '');
      if (!rel || !id) return sendJson(res, 400, { error: 'Missing rel or id' });
      const { ledger, removedCropImage } = deleteCaptureAnnotation(ctx, cache, rel, id);
      removeCropPngSafe(ctx, removedCropImage);
      return sendJson(res, 200, { ledger });
    }

    // Playtest Captures Gallery, Live Watcher (SSE), Snap & Crop Export
    if (method === 'GET' && pathname === '/api/captures') {
      cache.ledger = readLedgerSync(ctx.ledgerPath);
      return sendJson(res, 200, { captures: listRichCaptures(ctx, cache.ledger) });
    }
    if (method === 'GET' && pathname === '/api/captures/events') {
      captureWatcher.addClient(req, res);
      return;
    }
    if (method === 'POST' && pathname === '/api/captures/snap') {
      const body = await readJsonBody(req);
      const result = await snapLiveCapture(ctx, {
        pause: Boolean(body.pause),
        namePrefix: typeof body.namePrefix === 'string' ? body.namePrefix : 'playtest',
      });
      if (result.ok && result.rel) {
        captureWatcher.broadcast({ type: 'added_or_updated', rel: result.rel, ts: Date.now() });
      }
      return sendJson(res, result.ok ? 200 : 503, result);
    }
    if (method === 'POST' && pathname === '/api/captures/crop') {
      const body = await readJsonBody(req);
      const cropRel = saveCropPng(
        ctx,
        String(body.annotationId || ''),
        String(body.pngBase64 || '')
      );
      return sendJson(res, 200, { ok: true, cropRel });
    }
    if (method === 'DELETE' && pathname.startsWith('/api/captures/')) {
      const rel = decodeURIComponent(pathname.slice('/api/captures/'.length));
      const ledger = deleteCaptureBundle(ctx, cache, rel);
      captureWatcher.broadcast({ type: 'removed', rel, ts: Date.now() });
      return sendJson(res, 200, { ok: true, ledger });
    }

    // Managed Game Process (Play / Stop / Restart / Live Logs) & Change Tracker
    if (method === 'GET' && pathname === '/api/game/status') {
      const since = Number(url.searchParams.get('since') || 0);
      return sendJson(res, 200, gameProc.getStatus(since));
    }
    if (method === 'POST' && pathname === '/api/game/start') {
      return sendJson(res, 200, gameProc.start());
    }
    if (method === 'POST' && pathname === '/api/game/stop') {
      return sendJson(res, 200, await gameProc.stop());
    }
    if (method === 'POST' && pathname === '/api/game/restart') {
      return sendJson(res, 200, await gameProc.restart());
    }
    if (method === 'POST' && pathname === '/api/game/clear-logs') {
      return sendJson(res, 200, gameProc.clearLogs());
    }
    if (method === 'GET' && pathname === '/api/changes') {
      const summary = await getChangesSummary(ctx, cache);
      return sendJson(res, 200, summary);
    }

    // Editable Asset Pipeline Config & Provenance
    if (method === 'GET' && pathname === '/api/pipeline') {
      return sendJson(res, 200, readPipelinePayload(ctx));
    }
    if (method === 'PUT' && pathname === '/api/pipeline') {
      const body = await readJsonBody(req);
      const updated = writePipelineConfigAtomic(ctx, body);
      return sendJson(res, 200, updated);
    }
    if (method === 'GET' && pathname === '/api/pipeline/provenance') {
      return sendJson(res, 200, readProvenancePayload(ctx));
    }

    // Universal Tuning Data Inspector (schema-agnostic JSON / auto-inferred RON / raw text)
    if (method === 'GET' && pathname === '/api/data/all') {
      const files = listAllTuningFiles(ctx);
      return sendJson(res, 200, {
        dataDir: ctx.config.dataDir,
        files,
      });
    }
    if (method === 'GET' && pathname === '/api/data/file') {
      const rel = url.searchParams.get('path') || '';
      if (!rel) return sendJson(res, 400, { error: 'Missing path query parameter' });
      const doc = await readTuningFile(ctx, rel);
      return sendJson(res, 200, doc);
    }
    if (method === 'PUT' && pathname === '/api/data/file') {
      const body = await readJsonBody(req);
      const doc = await writeTuningFile(ctx, {
        path: String(body.path || ''),
        mode: body.mode === 'structured' ? 'structured' : 'raw',
        data: body.data,
        rawText: typeof body.rawText === 'string' ? body.rawText : undefined,
        codecKind: typeof body.codecKind === 'string' ? body.codecKind : undefined,
      });
      return sendJson(res, 200, doc);
    }

    // Declarative Game Data (via Rust data_codec — zero TS RON parser!)
    if (method === 'GET' && pathname === '/api/data/levels') {
      const files = listDataFiles(ctx, 'levels');
      if (files.length === 0) {
        return sendJson(res, 200, { levels: [], captures: listCaptures(ctx), missing: true });
      }
      try {
        const levels = await Promise.all(
          files.map(async (rel) => ({ path: rel, data: await readSchemaFile(ctx, 'level', rel) }))
        );
        return sendJson(res, 200, { levels, captures: listCaptures(ctx) });
      } catch (err) {
        return sendJson(res, 200, {
          levels: [],
          captures: listCaptures(ctx),
          missing: true,
          hint: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (method === 'GET' && pathname === '/api/data/sprites') {
      const files = listDataFiles(ctx, 'sprites');
      if (files.length === 0) {
        return sendJson(res, 200, { sprites: [], missing: true });
      }
      try {
        const sprites = await Promise.all(
          files.map(async (rel) => ({ path: rel, data: await readSchemaFile(ctx, 'sprite', rel) }))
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
      await writeSchemaFile(ctx, 'sprite', String(body.path), body.data);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'GET' && pathname === '/api/data/combat') {
      const combatFiles = listDataFiles(ctx, 'combat');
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
        const weapons = await readSchemaFile(ctx, 'weapons', weaponsRel);
        const enemies = enemiesRel
          ? await readSchemaFile(ctx, 'enemies', enemiesRel)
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
      const ext = ctx.config.dataFormat === 'json' ? 'json' : 'ron';
      await writeSchemaFile(ctx, 'weapons', `combat/weapons.${ext}`, body);
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'PUT' && pathname === '/api/data/combat/enemies') {
      const body = await readJsonBody(req);
      const ext = ctx.config.dataFormat === 'json' ? 'json' : 'ron';
      await writeSchemaFile(ctx, 'enemies', `combat/enemies.${ext}`, body);
      return sendJson(res, 200, { ok: true });
    }

    // Live Bevy Remote Protocol (BRP) Proxy
    if (method === 'GET' && pathname === '/api/bevy/status') {
      const resp = await callBevyRemote(ctx, 'director/get_snapshot');
      return sendJson(res, 200, resp);
    }
    if (method === 'POST' && pathname === '/api/bevy/rpc') {
      const body = await readJsonBody(req);
      const rpcMethod = String(body.method || '');
      if (!rpcMethod) return sendJson(res, 400, { error: 'Missing RPC method' });
      const resp = await callBevyRemote(ctx, rpcMethod, body.params);
      return sendJson(res, 200, resp);
    }

    // Allowlisted Safe Local Actions
    if (method === 'POST' && pathname === '/api/actions/run') {
      const body = await readJsonBody(req);
      const result = await runAllowlistedCommand(
        ctx,
        cache,
        String(body.action || ''),
        (body.params as Record<string, unknown>) || {}
      );
      return sendJson(res, 200, result);
    }

    return sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode || 500;
    const message = err instanceof Error ? err.message : String(err);
    return sendJson(res, status, { error: message });
  }
});

// Initial background scan so first UI paint is instant
rescanAssets(ctx, cache).catch((err) => {
  console.warn('[sidecar] initial asset scan warning:', err instanceof Error ? err.message : err);
});

server.listen(ctx.apiPort, '127.0.0.1', () => {
  console.log(`[director-console sidecar] listening on http://127.0.0.1:${ctx.apiPort}`);
  console.log(`[director-console sidecar] gameDir = ${ctx.gameDir} (${ctx.config.title} / ${ctx.config.genre})`);
});

const cleanup = async () => {
  captureWatcher.close();
  await gameProc.stop();
  process.exit(0);
};
process.on('SIGINT', () => void cleanup());
process.on('SIGTERM', () => void cleanup());
