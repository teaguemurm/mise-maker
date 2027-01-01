import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { STUDIO_ROOT, TOOL_ROOT } from './config.ts';
import { HttpProxyMcpBackend } from './mcpBackend.ts';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to bind ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(800) });
      if (resp.ok) return;
    } catch {
      // retry until up
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for sidecar health at ${baseUrl}`);
}

function openSseWatcher(url: string): {
  events: string[];
  waitForEvent: (substring: string, timeoutMs?: number) => Promise<void>;
  close: () => void;
} {
  const events: string[] = [];
  let buf = '';
  const req = http.get(url, { headers: { Accept: 'text/event-stream' } }, (res) => {
    res.on('data', (chunk) => {
      buf += String(chunk);
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        events.push(frame);
      }
    });
  });
  req.on('error', () => {
    // ignore aborts on close
  });
  return {
    events,
    async waitForEvent(substring: string, timeoutMs = 6000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (events.some((e) => e.includes(substring))) return;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error(`Timed out waiting for SSE event matching "${substring}". Received: ${events.join(' | ')}`);
    },
    close() {
      req.destroy();
    },
  };
}

async function killChildCleanly(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
  });
  child.kill('SIGTERM');
  await Promise.race([exited, new Promise((r) => setTimeout(r, 2500))]);
  if (child.exitCode === null) {
    child.kill('SIGKILL');
  }
}

test('Tier 1 E2E: spawned sidecar + SSE + Streamable HTTP /mcp + stdio mcp.ts + managed game process', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-maker-e2e-tier1-'));
  const cacheDir = path.join(tmpRoot, 'cache');
  const hexDir = path.join(tmpRoot, 'hexbound');
  const hopDir = path.join(tmpRoot, 'cinder-hop');
  fs.mkdirSync(cacheDir, { recursive: true });
  const skipDirs = new Set([
    'node_modules',
    'dist',
    'bin',
    'obj',
    'Obj',
    'Library',
    'Temp',
    'Logs',
    'UserSettings',
    '.utmp',
    'target',
    '.vite',
  ]);
  const copyClean = (srcDir: string, dstDir: string) => {
    fs.cpSync(srcDir, dstDir, {
      recursive: true,
      filter: (p) => {
        const rel = path.relative(srcDir, p);
        return !rel || !rel.split(path.sep).some((seg) => skipDirs.has(seg));
      },
    });
    const nm = path.join(srcDir, 'node_modules');
    if (fs.existsSync(nm)) {
      fs.symlinkSync(
        nm,
        path.join(dstDir, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir'
      );
    }
  };
  copyClean(path.join(TOOL_ROOT, 'examples', 'hexbound'), hexDir);
  copyClean(path.join(TOOL_ROOT, 'examples', 'cinder-hop'), hopDir);

  const apiPort = await getFreePort();
  const gamePort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${apiPort}`;

  // Configure temp cinder-hop play command to bind an ephemeral port
  const hopCfgPath = path.join(hopDir, 'studio.config.json');
  const hopCfg = JSON.parse(fs.readFileSync(hopCfgPath, 'utf-8')) as Record<string, unknown>;
  hopCfg.commands = {
    ...(hopCfg.commands as Record<string, unknown>),
    play: ['npm', 'run', 'dev', '--', '--port', String(gamePort)],
  };
  fs.writeFileSync(hopCfgPath, JSON.stringify(hopCfg, null, 2) + '\n', 'utf-8');

  let sidecar: ChildProcess | null = null;
  let mcpStdio: ChildProcess | null = null;
  let sseCustom: ReturnType<typeof openSseWatcher> | null = null;
  let sseCaptures: ReturnType<typeof openSseWatcher> | null = null;
  let ssePerf: ReturnType<typeof openSseWatcher> | null = null;

  try {
    sidecar = spawn(process.execPath, ['--experimental-strip-types', 'server/index.ts'], {
      cwd: STUDIO_ROOT,
      env: {
        ...process.env,
        STUDIO_API_PORT: String(apiPort),
        MISE_MAKER_CACHE: cacheDir,
        MISE_MAKER_LAUNCHER_MODE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await waitForHealth(baseUrl);

    // 1. Verify clean zero-project launcher boot & initial idle MCP status
    const health0 = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
      ok: boolean;
      active: boolean;
    };
    assert.equal(health0.ok, true);
    assert.equal(health0.active, false);

    const mcpStatus0 = (await (await fetch(`${baseUrl}/api/mcp/status`)).json()) as {
      ready: boolean;
      connected: boolean;
      everConnected: boolean;
      endpoint: string;
    };
    assert.equal(mcpStatus0.ready, true);
    assert.equal(mcpStatus0.connected, false);
    assert.equal(mcpStatus0.everConnected, false);
    assert.equal(mcpStatus0.endpoint, `${baseUrl}/mcp`);

    // 2. Switch to Hexbound, verify capabilities + Streamable HTTP /mcp + custom tab SSE
    const swHex = await fetch(`${baseUrl}/api/projects/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameDir: hexDir }),
    });
    assert.equal(swHex.status, 200);

    const caps = (await (await fetch(`${baseUrl}/api/capabilities`)).json()) as {
      active: boolean;
      project: { project: string };
      customTabs: Array<{ id: string }>;
    };
    assert.equal(caps.active, true);
    assert.equal(caps.project.project, 'hexbound');
    assert.ok(caps.customTabs.some((t) => t.id === 'deck-curve'));

    // Streamable HTTP /mcp initialize + custom_tabs_inspect
    const mcpInit = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'e2e', version: '1.0' } },
      }),
    });
    assert.equal(mcpInit.status, 200);
    const sid = mcpInit.headers.get('mcp-session-id') || '';
    assert.ok(sid.length > 0);

    const mcpStatus1 = (await (await fetch(`${baseUrl}/api/mcp/status`)).json()) as {
      connected: boolean;
      everConnected: boolean;
      activeSessions: number;
      lastClient: { name: string; version?: string; transport: string } | null;
    };
    assert.equal(mcpStatus1.connected, true);
    assert.equal(mcpStatus1.everConnected, true);
    assert.equal(mcpStatus1.activeSessions, 1);
    assert.equal(mcpStatus1.lastClient?.name, 'e2e');

    sseCustom = openSseWatcher(`${baseUrl}/api/custom-tabs/events`);
    await sseCustom.waitForEvent('connected');

    // Break deck-curve.tsx on disk, observe SSE changed + MCP compileError, then restore
    const deckPath = path.join(hexDir, '.mise-maker', 'tabs', 'deck-curve.tsx');
    const origDeck = fs.readFileSync(deckPath, 'utf-8');
    fs.writeFileSync(deckPath, 'export const tabMeta = { id: "deck-curve" }; export default function X( { return <div/>; }', 'utf-8');
    await sseCustom.waitForEvent('"changed"');

    const brokenInspect = (await (
      await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'custom_tabs_inspect', arguments: { tabId: 'deck-curve' } },
        }),
      })
    ).json()) as { result: { content: Array<{ text: string }> } };
    const brokenParsed = JSON.parse(brokenInspect.result.content[0].text);
    assert.ok(brokenParsed.tab.compileError, 'expected esbuild compileError via /mcp');

    fs.writeFileSync(deckPath, origDeck, 'utf-8');
    sseCustom.close();
    sseCustom = null;

    // 3. Switch to Cinder Hop, verify live Capture + Perf SSE ingest
    const swHop = await fetch(`${baseUrl}/api/projects/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameDir: hopDir }),
    });
    assert.equal(swHop.status, 200);

    sseCaptures = openSseWatcher(`${baseUrl}/api/captures/events`);
    ssePerf = openSseWatcher(`${baseUrl}/api/perf/events`);
    const sseScene = openSseWatcher(`${baseUrl}/api/scene/events`);
    await Promise.all([
      sseCaptures.waitForEvent('connected'),
      ssePerf.waitForEvent('connected'),
      sseScene.waitForEvent('connected'),
    ]);

    const liveTransformResp = (await (
      await fetch(`${baseUrl}/api/scene/live-transform`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file: 'levels/stage_01.json',
          entityId: 'ash_knight_1',
          kind: 'enemy',
          col: 12,
          row: 10,
        }),
      })
    ).json()) as { ok: boolean; clients: number };
    assert.equal(liveTransformResp.ok, true);
    assert.ok(liveTransformResp.clients >= 1);
    await sseScene.waitForEvent('ash_knight_1');
    sseScene.close();

    const ingestCap = (await (
      await fetch(`${baseUrl}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pngBase64: TINY_PNG_BASE64,
          namePrefix: 'e2e_shot',
          meta: {
            source: 'hotkey',
            level_id: 'stage_01',
            camera: { x: 120, y: 64, zoom: 2 },
            viewport: { width: 640, height: 360 },
          },
        }),
      })
    ).json()) as { ok: boolean; rel: string };
    assert.equal(ingestCap.ok, true);
    await sseCaptures.waitForEvent(ingestCap.rel);

    // Add an annotation + crop PNG so MCP stdio can inspect it inline
    const annResp = (await (
      await fetch(`${baseUrl}/api/ledger/capture/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: ingestCap.rel,
          cropPngBase64: TINY_PNG_BASE64,
          annotation: {
            id: 'e2e_ann_1',
            label: '#1',
            crop: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 },
            category: 'hitbox',
            tags: ['ledge'],
            note: 'Tighten ledge hitbox by 2px',
            world_pos: { x: 132, y: 70 },
          },
        }),
      })
    ).json()) as { annotation: { id: string; crop_image: string } };
    assert.equal(annResp.annotation.id, 'e2e_ann_1');

    // Ingest live perf frames and verify SSE frame update
    const ingestPerf = await fetch(`${baseUrl}/api/perf/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        engine: 'phaser',
        scene: 'stage_01',
        target_fps: 60,
        frames: [
          { t_ms: 0, frame_ms: 14.2, phases: { physics: 4.1, render: 6.8 }, entities: 18 },
          { t_ms: 16.6, frame_ms: 28.5, phases: { physics: 16.2, render: 7.1 }, entities: 19 },
        ],
      }),
    });
    assert.equal(ingestPerf.status, 200);
    await ssePerf.waitForEvent('"type":"live"');
    sseCaptures.close();
    sseCaptures = null;
    ssePerf.close();
    ssePerf = null;

    // 4. Spawn real stdio studio/server/mcp.ts proxying to our ephemeral sidecar
    mcpStdio = spawn(
      process.execPath,
      ['--experimental-strip-types', 'server/mcp.ts', '--api-url', baseUrl],
      { cwd: STUDIO_ROOT, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    const stdioMsgs: Array<Record<string, unknown>> = [];
    let outBuf = '';
    mcpStdio.stdout!.on('data', (chunk) => {
      outBuf += String(chunk);
      let idx: number;
      while ((idx = outBuf.indexOf('\n')) !== -1) {
        const line = outBuf.slice(0, idx).trim();
        outBuf = outBuf.slice(idx + 1);
        if (line) stdioMsgs.push(JSON.parse(line));
      }
    });

    const rpc = async (msg: Record<string, unknown>) => {
      const targetId = msg.id;
      mcpStdio!.stdin!.write(`${JSON.stringify(msg)}\n`);
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        const hit = stdioMsgs.find((m) => m.id === targetId);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for stdio MCP response to ${String(msg.method)}`);
    };

    const initStdio = (await rpc({
      jsonrpc: '2.0',
      id: 10,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    })) as { result: { serverInfo: { name: string } } };
    assert.equal(initStdio.result.serverInfo.name, 'mise-maker-mcp');

    const capInspect = (await rpc({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'review_inspect_capture',
        arguments: { rel: ingestCap.rel, annotationId: 'e2e_ann_1', includeCrops: true, includeFullImage: false },
      },
    })) as { result: { content: Array<{ type: string; data?: string; mimeType?: string }> } };
    const cropImg = capInspect.result.content.find((b) => b.type === 'image');
    assert.ok(cropImg, 'expected inline crop PNG over real stdio MCP proxy');
    assert.equal(cropImg.data, TINY_PNG_BASE64);

    const markResp = (await rpc({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'review_mark_addressed',
        arguments: {
          section: 'capture_reviews',
          key: ingestCap.rel,
          annotationId: 'e2e_ann_1',
          summary: 'Adjusted ledge collider inset by 2px.',
        },
      },
    })) as { result: { content: Array<{ text: string }> } };
    const markJson = JSON.parse(markResp.result.content[0].text);
    assert.equal(markJson.ok, true);
    assert.equal(markJson.updated.agent_fix.summary, 'Adjusted ledge collider inset by 2px.');

    // 5. Managed Game Process start -> HTTP reachability -> logs -> stop
    const started = (await (
      await fetch(`${baseUrl}/api/game/start`, { method: 'POST' })
    ).json()) as { state: string; logs: Array<{ text: string }> };
    assert.equal(started.state, 'running');

    const gameHttp = await fetch(`http://127.0.0.1:${gamePort}/`, { signal: AbortSignal.timeout(3000) });
    assert.equal(gameHttp.status, 200);
    const html = await gameHttp.text();
    assert.ok(html.includes('Cinder Hop'), 'expected live Cinder Hop HTML from managed game process');

    // Ingest forwarded browser runtime errors (with duplicate collapsing) and read via stdio MCP game_control
    const ingestLogs = await fetch(`${baseUrl}/api/game/logs/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entries: [
          { level: 'error', source: 'onerror', message: 'Uncaught ReferenceError: hero is not defined' },
          { level: 'error', source: 'onerror', message: 'Uncaught ReferenceError: hero is not defined' },
          { level: 'warn', source: 'gltf', message: 'Missing optional texture' },
        ],
      }),
    });
    assert.equal(ingestLogs.status, 200);
    const ingestLogsJson = (await ingestLogs.json()) as { ok: boolean; accepted: number; errorCount: number };
    assert.equal(ingestLogsJson.ok, true);
    assert.equal(ingestLogsJson.accepted, 3);
    assert.ok(ingestLogsJson.errorCount >= 1);

    const browserLogsResp = (await rpc({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'game_control',
        arguments: { action: 'logs', stream: 'browser', level: 'error' },
      },
    })) as { result: { content: Array<{ text: string }> } };
    const browserLogsJson = JSON.parse(browserLogsResp.result.content[0].text) as {
      errorCount: number;
      logs: string[];
    };
    assert.equal(browserLogsJson.logs.length, 1, 'consecutive identical browser errors should collapse into one line');
    assert.ok(browserLogsJson.logs[0].includes('error/browser'), `expected error/browser in '${browserLogsJson.logs[0]}'`);
    assert.ok(browserLogsJson.logs[0].includes('hero is not defined'));
    assert.ok(browserLogsJson.logs[0].includes('(×2)'));

    // Ingest Unity logs on dedicated stream="unity" (with project scoping & burst collapsing)
    const ignoredUnityLogs = await fetch(`${baseUrl}/api/game/logs/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mise-Project': 'other-unity-game' },
      body: JSON.stringify({
        entries: [{ stream: 'unity', level: 'error', source: 'unity-editor', message: 'Should be ignored' }],
      }),
    });
    const ignoredJson = (await ignoredUnityLogs.json()) as { ok: boolean; ignored?: boolean; accepted: number };
    assert.equal(ignoredJson.ok, true);
    assert.equal(ignoredJson.ignored, true);
    assert.equal(ignoredJson.accepted, 0);

    const unityLogsIngest = await fetch(`${baseUrl}/api/game/logs/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mise-Project': 'cinder-hop' },
      body: JSON.stringify({
        entries: [
          {
            stream: 'unity',
            level: 'error',
            source: 'unity-editor',
            message: 'QuaternionToEuler: Input quaternion was not normalized',
            stack: 'UnityEngine.GUIUtility:ProcessEvent (int,intptr,bool&)',
            count: 6,
          },
          {
            stream: 'unity',
            level: 'warn',
            source: 'unity-compiler',
            message: 'Assets/Scripts/Car.cs(12,5): CS0219 unused variable',
          },
        ],
      }),
    });
    assert.equal(unityLogsIngest.status, 200);
    const unityIngestJson = (await unityLogsIngest.json()) as { ok: boolean; accepted: number; warnCount: number };
    assert.equal(unityIngestJson.ok, true);
    assert.equal(unityIngestJson.accepted, 2);
    assert.ok(unityIngestJson.warnCount >= 1);

    const unityLogsResp = (await rpc({
      jsonrpc: '2.0',
      id: 131,
      method: 'tools/call',
      params: {
        name: 'game_control',
        arguments: { action: 'logs', stream: 'unity' },
      },
    })) as { result: { content: Array<{ text: string }> } };
    const unityLogsJson = JSON.parse(unityLogsResp.result.content[0].text) as { logs: string[] };
    assert.equal(unityLogsJson.logs.length, 2);
    assert.ok(unityLogsJson.logs[0].includes('error/unity [unity:editor] QuaternionToEuler'));
    assert.ok(unityLogsJson.logs[0].includes('(×6)'));
    assert.ok(unityLogsJson.logs[1].includes('warn/unity [unity:compiler]'));

    // Live-state heartbeat without capabilities defaults to [] and rejects unbound RPC commands
    const unboundState = (await (
      await fetch(`${baseUrl}/api/game/live-state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'phaser', level_id: 'starter' }),
      })
    ).json()) as { ok: boolean; snapshot: { capabilities: string[] } };
    assert.equal(unboundState.ok, true);
    assert.deepEqual(unboundState.snapshot.capabilities, []);

    const rejectedRpc = (await (
      await fetch(`${baseUrl}/api/bevy/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'mise/set_debug', params: { paused: true } }),
      })
    ).json()) as { connected: boolean; error?: string };
    assert.equal(rejectedRpc.connected, true);
    assert.match(rejectedRpc.error || '', /missing capability 'pause'/);

    // 6. Unity-style polling heartbeat -> remote Snap Now -> capture ingest round-trip & scaffold endpoint
    const unityHeartbeat1 = (await (
      await fetch(`${baseUrl}/api/game/live-state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'Unity 6000.0',
          level_id: 'Boss_Cathedral',
          capabilities: ['snap_capture'],
        }),
      })
    ).json()) as { ok: boolean; connected: boolean; commands: Array<{ method: string }> };
    assert.equal(unityHeartbeat1.ok, true);
    assert.equal(unityHeartbeat1.connected, true);
    assert.deepEqual(unityHeartbeat1.commands, []);

    const snapPromise = fetch(`${baseUrl}/api/captures/snap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'unity_remote_snap' }),
    }).then((r) => r.json() as Promise<{ ok: boolean; rel?: string; error?: string }>);

    // Poll heartbeat until the queued mise/snap_capture command is drained
    let polledCommands: Array<{ method: string; params?: Record<string, unknown> }> = [];
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 40));
      const hb = (await (
        await fetch(`${baseUrl}/api/game/live-state`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            engine: 'Unity 6000.0',
            level_id: 'Boss_Cathedral',
            capabilities: ['snap_capture'],
          }),
        })
      ).json()) as { commands: Array<{ method: string; params?: Record<string, unknown> }> };
      if (hb.commands.length > 0) {
        polledCommands = hb.commands;
        break;
      }
    }
    assert.ok(
      polledCommands.some((c) => c.method === 'mise/snap_capture'),
      'expected Unity heartbeat to receive queued mise/snap_capture command'
    );

    // Simulate Unity answering with a zero-hitch raw binary PNG upload to /api/captures/ingest-media
    const unityPngBuf = Buffer.from(TINY_PNG_BASE64, 'base64');
    const unityUpload = await fetch(`${baseUrl}/api/captures/ingest-media`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        'X-Mise-Filename': 'unity_remote_snap.png',
        'X-Mise-Project': 'cinder-hop',
        'X-Mise-Meta': encodeURIComponent(JSON.stringify({ source: 'studio', level_id: 'Boss_Cathedral' })),
      },
      body: unityPngBuf,
    });
    assert.equal(unityUpload.status, 200);

    const snapResult = await snapPromise;
    assert.equal(snapResult.ok, true, `expected remote snap to resolve cleanly, got: ${JSON.stringify(snapResult)}`);
    assert.ok(snapResult.rel?.includes('unity_remote_snap'));

    // Watch folder status endpoint reports unconfigured cleanly by default
    const watchSt = (await (await fetch(`${baseUrl}/api/captures/watch-status`)).json()) as {
      configured: boolean;
      active: boolean;
    };
    assert.equal(watchSt.configured, false);
    assert.equal(watchSt.active, false);

    // Scaffold Unity bridge endpoint is non-destructive across repeated calls
    const scaffold1 = (await (
      await fetch(`${baseUrl}/api/unity/scaffold-bridge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bridge: true, tuningSync: true }),
      })
    ).json()) as { ok: boolean; created: string[]; skipped: string[] };
    assert.equal(scaffold1.ok, true);
    assert.deepEqual(scaffold1.created, [
      'Assets/MiseMaker/MiseBridge.cs',
      'Assets/MiseMaker/Editor/MiseTuningSync.cs',
      'Assets/MiseMaker/Editor/MiseLogStream.cs',
    ]);

    const scaffold2 = (await (
      await fetch(`${baseUrl}/api/unity/scaffold-bridge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bridge: true, tuningSync: true }),
      })
    ).json()) as { ok: boolean; created: string[]; skipped: string[] };
    assert.equal(scaffold2.ok, true);
    assert.deepEqual(scaffold2.created, []);
    assert.deepEqual(scaffold2.skipped, [
      'Assets/MiseMaker/MiseBridge.cs',
      'Assets/MiseMaker/Editor/MiseTuningSync.cs',
      'Assets/MiseMaker/Editor/MiseLogStream.cs',
    ]);

    const stopped = (await (
      await fetch(`${baseUrl}/api/game/stop`, { method: 'POST' })
    ).json()) as { state: string };
    assert.equal(stopped.state, 'stopped');

    const statusAfterStop = (await (
      await fetch(`${baseUrl}/api/bevy/status`)
    ).json()) as { connected: boolean };
    assert.equal(statusAfterStop.connected, false, 'POST /api/game/stop must clear liveBridgeState immediately');

    // Live assets/ watcher + assetsIgnore: drop new asset & vendor pack on disk without calling /api/ledger/rescan
    const liveDropPath = path.join(hopDir, 'assets', 'sprites', 'live_watcher_drop.png');
    const vendorDropPath = path.join(hopDir, 'assets', 'polygon_vendor_raw', 'crate.png');
    fs.mkdirSync(path.dirname(liveDropPath), { recursive: true });
    fs.mkdirSync(path.dirname(vendorDropPath), { recursive: true });
    const pngBytes1 = Buffer.from(TINY_PNG_BASE64, 'base64');
    fs.writeFileSync(liveDropPath, pngBytes1);
    fs.writeFileSync(vendorDropPath, pngBytes1);

    const delayMs = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let sawLiveDrop = false;
    for (let i = 0; i < 30; i++) {
      await delayMs(150);
      const led = (await (await fetch(`${baseUrl}/api/ledger`)).json()) as {
        items: Array<{ key: string; status: string }>;
      };
      if (led.items.some((it) => it.key === 'assets/sprites/live_watcher_drop.png')) {
        sawLiveDrop = true;
        break;
      }
    }
    assert.equal(sawLiveDrop, true, 'expected live assets/ watcher to detect newly added asset without manual rescan');

    // Approve the new asset, modify its bytes externally, and verify it auto-transitions to re-review
    const approveResp = await fetch(`${baseUrl}/api/ledger/verdict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'assets/sprites/live_watcher_drop.png', status: 'approved' }),
    });
    assert.equal(approveResp.status, 200);
    fs.writeFileSync(liveDropPath, Buffer.concat([pngBytes1, Buffer.from([0x00, 0x01, 0x02])]));

    let flippedToReReview = false;
    for (let i = 0; i < 30; i++) {
      await delayMs(150);
      const led = (await (await fetch(`${baseUrl}/api/ledger`)).json()) as {
        items: Array<{ key: string; status: string }>;
      };
      const found = led.items.find((it) => it.key === 'assets/sprites/live_watcher_drop.png');
      if (found?.status === 're-review') {
        flippedToReReview = true;
        break;
      }
    }
    assert.equal(flippedToReReview, true, 'expected modified approved asset to auto-flip to re-review via live watcher');

    // Configure assetsIgnore via PUT /api/config/assets-ignore -> excludes vendor pack and reports ignoredAssets
    const ignoreResp = await fetch(`${baseUrl}/api/config/assets-ignore`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetsIgnore: ['polygon_*'] }),
    });
    assert.equal(ignoreResp.status, 200);
    const ignoreJson = (await ignoreResp.json()) as {
      assetsIgnore: string[];
      counts: { ignoredAssets: number };
    };
    assert.deepEqual(ignoreJson.assetsIgnore, ['polygon_*']);
    assert.ok(ignoreJson.counts.ignoredAssets >= 1, 'expected ignoredAssets >= 1');

    const ledAfterIgnore = (await (await fetch(`${baseUrl}/api/ledger`)).json()) as {
      items: Array<{ key: string }>;
    };
    assert.equal(
      ledAfterIgnore.items.some((it) => it.key === 'assets/polygon_vendor_raw/crate.png'),
      false,
      'ignored vendor pack file must be excluded from active asset items'
    );
  } finally {
    sseCustom?.close();
    sseCaptures?.close();
    ssePerf?.close();
    await killChildCleanly(mcpStdio);
    await killChildCleanly(sidecar);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Tier 1 E2E: concurrent stdio-proxy agents target separate project queues without hijacking active UI', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-maker-multi-agent-e2e-'));
  const cacheDir = path.join(tmpRoot, 'cache');
  const dirA = path.join(tmpRoot, 'alpha-game');
  const dirB = path.join(tmpRoot, 'beta-game');
  fs.mkdirSync(cacheDir, { recursive: true });
  const copyClean = (srcDir: string, dstDir: string) => {
    fs.cpSync(srcDir, dstDir, {
      recursive: true,
      filter: (p) => !/node_modules|\/dist\/|\.git\//.test(p),
    });
  };
  copyClean(path.join(TOOL_ROOT, 'examples', 'cinder-hop'), dirA);
  copyClean(path.join(TOOL_ROOT, 'examples', 'cinder-hop'), dirB);

  const rewriteCfg = (dir: string, slug: string, title: string) => {
    const p = path.join(dir, 'studio.config.json');
    const cfg = JSON.parse(fs.readFileSync(p, 'utf-8')) as Record<string, unknown>;
    cfg.project = slug;
    cfg.title = title;
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf-8');
  };
  rewriteCfg(dirA, 'alpha-game', 'Alpha Game');
  rewriteCfg(dirB, 'beta-game', 'Beta Game');

  fs.writeFileSync(
    path.join(dirA, 'docs', 'review_ledger.json'),
    JSON.stringify({
      version: 1,
      updated_at: '2026-01-01T00:00:00.000Z',
      data_reviews: { 'movement.json': { status: 'edit', tags: [], note: 'Alpha tweak', updated_at: '2026-01-01T00:00:00.000Z' } },
    }),
    'utf-8'
  );
  fs.writeFileSync(
    path.join(dirB, 'docs', 'review_ledger.json'),
    JSON.stringify({
      version: 1,
      updated_at: '2026-01-01T00:00:00.000Z',
      data_reviews: { 'movement.json': { status: 'edit', tags: [], note: 'Beta tweak', updated_at: '2026-01-01T00:00:00.000Z' } },
    }),
    'utf-8'
  );

  const apiPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  let sidecar: ChildProcess | null = null;
  let sseLedger: ReturnType<typeof openSseWatcher> | null = null;
  try {
    sidecar = spawn(
      process.execPath,
      ['--experimental-strip-types', 'server/index.ts', '--game-dir', dirA],
      {
        cwd: STUDIO_ROOT,
        env: { ...process.env, STUDIO_API_PORT: String(apiPort), MISE_MAKER_CACHE: cacheDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    await waitForHealth(baseUrl);
    sseLedger = openSseWatcher(`${baseUrl}/api/ledger/events`);
    await sseLedger.waitForEvent('"type":"connected"');

    const agentA = new HttpProxyMcpBackend({ apiUrl: baseUrl, gameDir: dirA });
    const agentB = new HttpProxyMcpBackend({ apiUrl: baseUrl, gameDir: dirB });

    const [qA, qB] = await Promise.all([agentA.getOpenReviewQueue(), agentB.getOpenReviewQueue()]);
    assert.equal(qA.project?.project, 'alpha-game');
    assert.equal(qB.project?.project, 'beta-game');
    assert.equal(qA.sections.data_reviews?.['movement.json']?.note, 'Alpha tweak');
    assert.equal(qB.sections.data_reviews?.['movement.json']?.note, 'Beta tweak');

    // Marking Beta addressed must emit project_queue_updated (NOT switch active project away from Alpha)
    await agentB.markAddressed({
      section: 'data_reviews',
      key: 'movement.json',
      summary: 'Fixed Beta jump tuning',
    });
    await sseLedger.waitForEvent('"type":"project_queue_updated"');

    const healthAfter = (await (await fetch(`${baseUrl}/api/health`)).json()) as { project: string };
    assert.equal(healthAfter.project, 'alpha-game');

    // Alpha stays edit; Beta is now re-review
    const qAAfter = await agentA.getOpenReviewQueue('all', { includeReReview: true });
    const qBAfter = await agentB.getOpenReviewQueue('all', { includeReReview: true });
    assert.equal(qAAfter.sections.data_reviews?.['movement.json']?.status, 'edit');
    assert.equal(qBAfter.sections.data_reviews?.['movement.json']?.status, 're-review');

    // Background agent live control fails closed with 409
    await assert.rejects(() => agentB.gameControl('stop'), /mise_switch_project/i);
  } finally {
    sseLedger?.close();
    await killChildCleanly(sidecar);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Tier 1 E2E: verify-jump, verify-jump-next, checkpoints, and MCP verifyTarget round-trip', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-maker-verify-jump-e2e-'));
  const cacheDir = path.join(tmpRoot, 'cache');
  const gameDir = path.join(tmpRoot, 'ember-copy');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.cpSync(path.join(TOOL_ROOT, 'examples', 'ember-vale'), gameDir, {
    recursive: true,
    filter: (p) => !/\.godot\/|\.git\//.test(p),
  });

  const apiPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  let sidecar: ChildProcess | null = null;
  try {
    sidecar = spawn(
      process.execPath,
      ['--experimental-strip-types', 'server/index.ts', '--game-dir', gameDir],
      {
        cwd: STUDIO_ROOT,
        env: { ...process.env, STUDIO_API_PORT: String(apiPort), MISE_MAKER_CACHE: cacheDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    await waitForHealth(baseUrl);

    const agent = new HttpProxyMcpBackend({ apiUrl: baseUrl, gameDir });
    // Mark two items with verifyTarget via agent backend
    await agent.markAddressed({
      section: 'general_notes',
      note: 'Check shrine glow',
      summary: 'Updated shrine omni light energy',
      verifyHint: 'Inspect shrine lighting',
      verifyTarget: { scene: 'main', checkpoint: 'shrine_ignited', label: 'Shrine Ignited' },
    });
    await agent.markAddressed({
      section: 'general_notes',
      note: 'Check knight patrol',
      summary: 'Adjusted patrol span',
      verifyHint: 'Watch knight turn around',
      verifyTarget: { scene: 'main', checkpoint: 'knight_patrol', label: 'Knight Patrol' },
    });

    const queue = await agent.getOpenReviewQueue('all', { includeReReview: true });
    const gNotes = queue.sections.general_notes || [];
    assert.equal(gNotes.length, 2);
    const shrineNote = gNotes.find((n) => n.note === 'Check shrine glow');
    const knightNote = gNotes.find((n) => n.note === 'Check knight patrol');
    assert.equal(shrineNote?.agent_fix?.verify_target?.checkpoint, 'shrine_ignited');
    assert.equal(knightNote?.agent_fix?.verify_target?.checkpoint, 'knight_patrol');

    // Honest missing_capability when game connects without jump_to
    const noCapHb = await fetch(`${baseUrl}/api/game/live-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: 'ember-vale',
        engine: 'godot',
        level_id: 'main',
        capabilities: ['snap_capture', 'pause'],
      }),
    });
    assert.equal(noCapHb.status, 200);
    const missingRes = (await (
      await fetch(`${baseUrl}/api/game/verify-jump`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: { scene: 'main', checkpoint: 'shrine_ignited' } }),
      })
    ).json()) as { ok: boolean; reason?: string; missingCapability?: string };
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.reason, 'missing_capability');
    assert.equal(missingRes.missingCapability, 'jump_to');

    // Connected with jump_to + checkpoints
    await fetch(`${baseUrl}/api/game/live-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: 'ember-vale',
        engine: 'godot',
        level_id: 'main',
        capabilities: ['snap_capture', 'pause', 'jump_to'],
        checkpoints: [
          { id: 'shrine_ignited', label: 'Shrine Ignited', scene: 'main' },
          { id: 'knight_patrol', label: 'Knight Patrol', scene: 'main' },
        ],
      }),
    });

    // MCP mise_status surfaces liveBridge.checkpoints
    const mcpRes = (await (
      await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'mise_status', arguments: {} },
        }),
      })
    ).text());
    assert.ok(mcpRes.includes('shrine_ignited'));
    assert.ok(mcpRes.includes('jump_to'));

    // verify-jump-next cycles 0 -> 1 -> 0
    const j1 = (await (
      await fetch(`${baseUrl}/api/game/verify-jump-next`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoStart: false }),
      })
    ).json()) as { ok: boolean; mode?: string; index?: number; total?: number };
    assert.equal(j1.ok, true);
    assert.equal(j1.mode, 'live');
    assert.equal(j1.index, 0);
    assert.equal(j1.total, 2);

    // Heartbeat drains the queued mise/jump_to command
    const hbPoll = (await (
      await fetch(`${baseUrl}/api/game/live-state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: 'ember-vale',
          engine: 'godot',
          level_id: 'main',
          capabilities: ['snap_capture', 'pause', 'jump_to'],
        }),
      })
    ).json()) as { commands?: Array<{ method: string; params: Record<string, unknown> }> };
    const jumpCmd = hbPoll.commands?.find((c) => c.method === 'mise/jump_to');
    assert.ok(jumpCmd, 'Expected mise/jump_to command in heartbeat response');
    assert.ok(
      jumpCmd.params.checkpoint === 'shrine_ignited' || jumpCmd.params.checkpoint === 'knight_patrol',
      `Unexpected checkpoint: ${String(jumpCmd.params.checkpoint)}`
    );

    const j2 = (await (
      await fetch(`${baseUrl}/api/game/verify-jump-next`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoStart: false }),
      })
    ).json()) as { ok: boolean; index?: number; total?: number };
    assert.equal(j2.ok, true);
    assert.equal(j2.index, 1);
    assert.equal(j2.total, 2);

    const j3 = (await (
      await fetch(`${baseUrl}/api/game/verify-jump-next`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoStart: false }),
      })
    ).json()) as { ok: boolean; index?: number; total?: number };
    assert.equal(j3.ok, true);
    assert.equal(j3.index, 0);
  } finally {
    await killChildCleanly(sidecar);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
