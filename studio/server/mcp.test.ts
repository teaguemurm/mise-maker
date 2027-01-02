import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { writeAttachProjectAgentDocs, writeNewProjectAgentDocs } from './agentDocs.ts';
import { loadStudioContextForDir, TOOL_ROOT } from './config.ts';
import { clearAllCustomTabRuntimeErrors, reportCustomTabRuntimeError } from './customTabs.ts';
import {
  type LedgerStateCache,
  markLedgerItemAddressed,
  readLedgerSync,
  writeLedgerAtomic,
} from './ledger.ts';
import { HttpProxyMcpBackend, InProcessSidecarBackend } from './mcpBackend.ts';
import { estimateMcpResultMetrics } from './mcpProtocol.ts';
import { createMiseMcpServer, MCP_TOOL_NAMES } from './mcpServer.ts';
import { LivePerfBuffer } from './perf.ts';
import { discoverProjects } from './projects.ts';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

function makeInProcessMcp(gameDir: string) {
  let ctx = loadStudioContextForDir(gameDir, 4174);
  const cache: LedgerStateCache = {
    ledger: readLedgerSync(ctx.ledgerPath),
    items: [],
    waveformCache: new Map(),
  };
  const livePerf = new LivePerfBuffer();
  const backend = new InProcessSidecarBackend({
    getCtx: () => ctx,
    getGameProc: () => null,
    getCache: () => cache,
    getLivePerfBuffer: () => livePerf,
    switchProject: async (nextDir) => {
      ctx = loadStudioContextForDir(nextDir, 4174);
      cache.ledger = readLedgerSync(ctx.ledgerPath);
      return { config: ctx.config, projects: discoverProjects(ctx.gameDir) };
    },
    broadcastCaptureUpdate: () => {},
    apiPort: 4174,
  });
  return { server: createMiseMcpServer(backend), backend, getCtx: () => ctx, cache };
}

test('MCP Streamable HTTP handles initialize, tools/list, resources/list, and Hexbound custom tab summary', async () => {
  const hexboundDir = path.join(TOOL_ROOT, 'examples', 'hexbound');
  const { server: mcp } = makeInProcessMcp(hexboundDir);

  const httpServer = http.createServer((req, res) => {
    void mcp.handleHttpRequest(req, res);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === 'object');
  const url = `http://127.0.0.1:${addr.port}/mcp`;

  try {
    // Initialize
    const initResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } },
      }),
    });
    assert.equal(initResp.status, 200);
    const sessionId = initResp.headers.get('mcp-session-id');
    assert.ok(sessionId, 'expected Mcp-Session-Id header');
    const initJson = (await initResp.json()) as { result: { serverInfo: { name: string } } };
    assert.equal(initJson.result.serverInfo.name, 'mise-maker-mcp');

    // tools/list
    const toolsResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    const toolsJson = (await toolsResp.json()) as { result: { tools: Array<{ name: string }> } };
    const names = toolsJson.result.tools.map((t) => t.name);
    for (const expected of MCP_TOOL_NAMES) {
      assert.ok(names.includes(expected), `missing tool ${expected}`);
    }

    // mise_status surfaces deck-curve custom tab + MCP readiness
    const statusResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'mise_status', arguments: {} },
      }),
    });
    const statusJson = (await statusResp.json()) as {
      result: { content: Array<{ type: string; text: string }> };
    };
    const status = JSON.parse(statusJson.result.content[0].text);
    assert.equal(status.project.project, 'hexbound');
    assert.equal(status.omitted.fullConfigAndGitDiff, 'verbose:true');
    const deckTab = status.customTabs.find((t: { id: string }) => t.id === 'deck-curve');
    assert.ok(deckTab, 'expected deck-curve custom tab in mise_status');
    assert.equal(deckTab.mcpReady, true);
    assert.equal(deckTab.hasMcpCompanion, true);
    assert.ok(deckTab.whenToUse.includes('card'));

    // mise_status verbose:true returns full legacy config payload
    const verboseStatusResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 31,
        method: 'tools/call',
        params: { name: 'mise_status', arguments: { verbose: true } },
      }),
    });
    const verboseStatusJson = (await verboseStatusResp.json()) as {
      result: { content: Array<{ type: string; text: string }> };
    };
    const verboseStatus = JSON.parse(verboseStatusJson.result.content[0].text);
    assert.equal(verboseStatus.config.project, 'hexbound');

    // custom_tabs_inspect executes _deck-curve.mcp.ts computed summary
    const inspectResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'custom_tabs_inspect', arguments: { tabId: 'deck-curve', includeSummary: true } },
      }),
    });
    const inspectJson = (await inspectResp.json()) as {
      result: { content: Array<{ type: string; text: string }> };
    };
    const inspected = JSON.parse(inspectJson.result.content[0].text);
    assert.equal(inspected.tab.mcpReadiness.ready, true);
    assert.equal(inspected.computedSummary.available, true);
    assert.equal(inspected.computedSummary.error, undefined);
    assert.ok(inspected.computedSummary.summary.cardCount > 0);
    assert.ok(typeof inspected.computedSummary.summary.meanEfficiency === 'number');

    // resources/list & resources/read for dynamic custom tab resource
    const resListResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'resources/list' }),
    });
    const resListJson = (await resListResp.json()) as {
      result: { resources: Array<{ uri: string }> };
    };
    const uris = resListJson.result.resources.map((r) => r.uri);
    assert.ok(uris.includes('mise-maker://capabilities'));
    assert.ok(uris.includes('mise-maker://sdk/custom-tabs'));
    assert.ok(uris.includes('mise-maker://docs/index'));
    assert.ok(uris.includes('mise-maker://docs/MCP.md'));
    assert.ok(uris.includes('mise-maker://docs/PERFORMANCE.md'));
    assert.ok(uris.includes('mise-maker://custom-tabs/deck-curve'));

    // docs/index and #section slicing
    const idxResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 51,
        method: 'resources/read',
        params: { uri: 'mise-maker://docs/index' },
      }),
    });
    const idxJson = (await idxResp.json()) as { result: { contents: Array<{ text: string }> } };
    const docIndex = JSON.parse(idxJson.result.contents[0].text) as Array<{ file: string; sections: Array<{ slug: string }> }>;
    const ctEntry = docIndex.find((d) => d.file === 'CUSTOM_TABS.md');
    assert.ok(ctEntry && ctEntry.sections.length >= 4, 'expected indexed sections for CUSTOM_TABS.md');

    const secResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 52,
        method: 'resources/read',
        params: { uri: 'mise-maker://docs/CUSTOM_TABS.md#recipe-a' },
      }),
    });
    const secJson = (await secResp.json()) as { result: { contents: Array<{ text: string }> } };
    const secText = secJson.result.contents[0].text;
    assert.ok(secText.includes('Recipe A'), 'expected Recipe A heading in section slice');
    assert.ok(!secText.includes('Recipe B'), 'section slice should stop before Recipe B');

    const resReadResp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'resources/read',
        params: { uri: 'mise-maker://custom-tabs/deck-curve' },
      }),
    });
    const resReadJson = (await resReadResp.json()) as {
      result: { contents: Array<{ text: string }> };
    };
    const tabRes = JSON.parse(resReadJson.result.contents[0].text);
    assert.equal(tabRes.tab.id, 'deck-curve');
    assert.ok(tabRes.computedSummary.summary.cardCount > 0);
  } finally {
    mcp.close();
    httpServer.close();
  }
});

test('MCP stdio loop, inline capture crop images, performance_inspect, runtime errors, and human approval guardrail', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-mcp-test-'));
  try {
    // Copy cinder-hop fixture into temp dir so we can mutate ledger & tabs safely
    const srcFixture = path.join(TOOL_ROOT, 'examples', 'cinder-hop');
    fs.cpSync(srcFixture, tmpDir, {
      recursive: true,
      filter: (src) => !src.includes(`${path.sep}node_modules`) && !src.includes(`${path.sep}dist`),
    });

    // Seed a capture inside a session folder + crop PNG + open review annotation
    const capDir = path.join(tmpDir, 'docs', 'captures');
    const sessionDir = path.join(capDir, '2026-01-01_12-00');
    const cropDir = path.join(capDir, '_crops');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.mkdirSync(cropDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, 'shot_01.png'), Buffer.from(TINY_PNG_BASE64, 'base64'));
    fs.writeFileSync(
      path.join(sessionDir, 'boss_clip.mp4'),
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
    );
    fs.writeFileSync(path.join(cropDir, 'cann_1.png'), Buffer.from(TINY_PNG_BASE64, 'base64'));
    fs.writeFileSync(path.join(cropDir, 'vcann_1.png'), Buffer.from(TINY_PNG_BASE64, 'base64'));
    fs.writeFileSync(
      path.join(sessionDir, 'shot_01.meta.json'),
      JSON.stringify({
        captured_at: '2026-01-01T00:00:00.000Z',
        source: 'hotkey',
        level_id: 'stage_01',
        camera: { x: 100, y: 50, zoom: 2 },
        viewport: { width: 1280, height: 720 },
      })
    );

    const ledgerPath = path.join(tmpDir, 'docs', 'review_ledger.json');
    const ledger = readLedgerSync(ledgerPath);
    ledger.data_reviews['movement.json'] = {
      status: 'edit',
      tags: ['jump-feel'],
      note: 'Increase coyote time slightly.',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    ledger.capture_reviews['2026-01-01_12-00/shot_01.png'] = {
      status: 'edit',
      tags: ['hitbox'],
      note: 'Check spike alignment',
      updated_at: '2026-01-01T00:00:00.000Z',
      annotations: [
        {
          id: 'cann_1',
          label: '#1',
          crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
          crop_image: '_crops/cann_1.png',
          category: 'hitbox',
          tags: ['clipping'],
          note: 'Player foot clips ledge',
          status: 'open',
          world_pos: { x: 144, y: 88 },
          nearby_entities: ['player'],
          updated_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    ledger.capture_reviews['2026-01-01_12-00/boss_clip.mp4'] = {
      status: 'edit',
      tags: ['animation'],
      note: 'Hitbox window feels early',
      updated_at: '2026-01-01T00:00:00.000Z',
      annotations: [
        {
          id: 'vcann_1',
          label: '#1',
          crop: { x: 0.25, y: 0.25, w: 0.3, h: 0.3 },
          crop_image: '_crops/vcann_1.png',
          timestamp_sec: 4.15,
          category: 'collision',
          tags: ['hitbox'],
          note: 'Sword connects before swing frame',
          status: 'open',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    writeLedgerAtomic(ledgerPath, ledger);

    // Seed a custom tab missing mcp.whenToUse and report a runtime error
    const customDir = path.join(tmpDir, '.mise-maker', 'tabs');
    fs.mkdirSync(customDir, { recursive: true });
    fs.writeFileSync(
      path.join(customDir, 'quick-view.tsx'),
      `import React from 'react';
import { useGameData } from '@mise-maker/sdk';
export const tabMeta = { id: 'quick-view', label: 'Quick View', description: 'Inspect movement' };
export default function QuickView() { useGameData('movement.json'); return <div>hi</div>; }`
    );
    reportCustomTabRuntimeError(tmpDir, 'quick-view', 'TypeError: Cannot read properties of null');

    const { server: mcp, getCtx, cache } = makeInProcessMcp(tmpDir);

    // Test stdio round-trip with PassThrough streams
    const input = new PassThrough();
    const output = new PassThrough();
    const responses: Array<Record<string, unknown>> = [];
    let buf = '';
    output.on('data', (chunk) => {
      buf += String(chunk);
      let idx: number;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) responses.push(JSON.parse(line));
      }
    });
    mcp.startStdioLoop(input, output);

    const sendRpc = async (msg: Record<string, unknown>) => {
      const before = responses.length;
      input.write(`${JSON.stringify(msg)}\n`);
      for (let i = 0; i < 60; i++) {
        if (responses.length > before) return responses[responses.length - 1];
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for stdio MCP response for ${msg.method}`);
    };

    // 1. review_inspect_capture returns inline PNG image block for crop
    const capResp = (await sendRpc({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'review_inspect_capture',
        arguments: { rel: '2026-01-01_12-00/shot_01.png', annotationId: 'cann_1', includeCrops: true, includeFullImage: false },
      },
    })) as { result: { content: Array<{ type: string; data?: string; mimeType?: string; text?: string }> } };
    const imgBlock = capResp.result.content.find((b) => b.type === 'image');
    assert.ok(imgBlock, 'expected inline PNG image block for crop');
    assert.equal(imgBlock.mimeType, 'image/png');
    assert.equal(imgBlock.data, TINY_PNG_BASE64);

    // 1b. review_inspect_capture handles video captures gracefully (returns mediaType='video', timestamp_sec, and inline PNG crop)
    const vidCapResp = (await sendRpc({
      jsonrpc: '2.0',
      id: 101,
      method: 'tools/call',
      params: {
        name: 'review_inspect_capture',
        arguments: { rel: '2026-01-01_12-00/boss_clip.mp4', includeCrops: true, includeFullImage: true },
      },
    })) as { result: { content: Array<{ type: string; data?: string; mimeType?: string; text?: string }> } };
    const vidMetaJson = JSON.parse(vidCapResp.result.content[0].text || '{}');
    assert.equal(vidMetaJson.mediaType, 'video');
    assert.equal(vidMetaJson.annotations[0]?.timestamp_sec, 4.15);
    assert.ok(
      vidCapResp.result.content.some((b) => b.type === 'text' && (b.text || '').includes('timestamp=4.15s')),
      'expected video crop text label with timestamp'
    );
    const vidCropBlock = vidCapResp.result.content.find((b) => b.type === 'image');
    assert.ok(vidCropBlock && vidCropBlock.mimeType === 'image/png', 'expected inline PNG crop for video annotation');

    // 2. performance_inspect reads cinder-hop docs/perf runs & budgets
    const perfOverview = (await sendRpc({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'performance_inspect', arguments: { view: 'overview' } },
    })) as { result: { content: Array<{ text: string }> } };
    const perfData = JSON.parse(perfOverview.result.content[0].text);
    assert.ok(Array.isArray(perfData.runs) && perfData.runs.length > 0, 'expected perf runs in cinder-hop');

    const perfRunResp = (await sendRpc({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'performance_inspect', arguments: { view: 'run', file: perfData.runs[0].file } },
    })) as { result: { content: Array<{ text: string }> } };
    const perfRun = JSON.parse(perfRunResp.result.content[0].text);
    assert.ok(perfRun.summary.frame_count > 0);
    assert.ok(Array.isArray(perfRun.phases));

    // 3. custom_tabs_inspect reports runtimeError + inferredDataFiles + mcpReadiness suggestions
    const ctResp = (await sendRpc({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'custom_tabs_inspect', arguments: { tabId: 'quick-view' } },
    })) as { result: { content: Array<{ text: string }> } };
    const ctData = JSON.parse(ctResp.result.content[0].text);
    assert.equal(ctData.tab.runtimeError.message, 'TypeError: Cannot read properties of null');
    assert.deepEqual(ctData.tab.inferredDataFiles, ['movement.json']);
    assert.equal(ctData.tab.mcpReadiness.ready, false);
    assert.ok(ctData.tab.mcpReadiness.suggestions.some((s: string) => s.includes('whenToUse')));

    // 4. review_mark_addressed transitions edit -> re-review and records agent_fix
    const addrResp = (await sendRpc({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: {
        name: 'review_mark_addressed',
        arguments: {
          section: 'data_reviews',
          key: 'movement.json',
          summary: 'Increased coyote_ms from 90 to 120 and verified jump arc.',
          verificationCapture: '2026-01-01_12-00/shot_01.png',
        },
      },
    })) as { result: { content: Array<{ text: string }> } };
    const addrData = JSON.parse(addrResp.result.content[0].text);
    assert.equal(addrData.ok, true);
    assert.equal(addrData.updated.status, 're-review');
    assert.equal(addrData.updated.agent_fix.verification_capture, '2026-01-01_12-00/shot_01.png');

    // 4b. review_get_queue excludes re-review by default and reports awaiting_human_verification
    const queueDefaultResp = (await sendRpc({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'review_get_queue', arguments: { section: 'data_reviews' } },
    })) as { result: { content: Array<{ text: string }> } };
    const queueDefault = JSON.parse(queueDefaultResp.result.content[0].text);
    assert.equal(
      (queueDefault.sections?.data_reviews?.['movement.json'] ?? null),
      null,
      're-review item must be excluded from default Agent Queue'
    );
    assert.ok(
      (queueDefault.awaiting_human_verification?.total ?? 0) >= 1,
      'awaiting_human_verification should count re-review items'
    );

    const queueWithReReviewResp = (await sendRpc({
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: { name: 'review_get_queue', arguments: { section: 'data_reviews', include_re_review: true } },
    })) as { result: { content: Array<{ text: string }> } };
    const queueWithReReview = JSON.parse(queueWithReReviewResp.result.content[0].text);
    assert.equal(
      queueWithReReview.sections?.data_reviews?.['movement.json']?.status,
      're-review',
      'include_re_review: true should include re-review items'
    );

    // 5. Human-approval guardrail: direct attempt to pass status='approved' throws 403
    assert.throws(
      () =>
        markLedgerItemAddressed(getCtx(), cache, {
          section: 'data_reviews',
          key: 'movement.json',
          summary: 'Trying to approve',
          status: 'approved',
        }),
      /Agents cannot approve/
    );

    // 6. Offline disk fallback works when sidecar port is closed
    const offlineBackend = new HttpProxyMcpBackend({
      apiUrl: 'http://127.0.0.1:1',
      gameDir: tmpDir,
    });
    const offlineStatus = await offlineBackend.getStatus();
    assert.equal(offlineStatus.mode, 'offline-disk');
    assert.equal(offlineStatus.config?.project, 'cinder-hop');
    await assert.rejects(() => offlineBackend.gameControl('status'), /sidecar is offline/i);

    input.end();
    mcp.close();
  } finally {
    clearAllCustomTabRuntimeErrors(tmpDir);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('new and attached project agent docs include MCP workflow and tabMeta.mcp evaluation rules', () => {
  const newDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-docs-new-'));
  const attachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-docs-attach-'));
  try {
    writeNewProjectAgentDocs(newDir, {
      title: 'Starfall',
      genre: '2d-platformer',
      engine: 'phaser',
      dataFormat: 'json',
      assetsDir: 'assets',
      dataDir: 'data',
      toolRoot: TOOL_ROOT,
    });
    const agentsMd = fs.readFileSync(path.join(newDir, 'AGENTS.md'), 'utf-8');
    const customReadme = fs.readFileSync(path.join(newDir, '.mise-maker', 'README.md'), 'utf-8');
    assert.ok(agentsMd.includes('http://127.0.0.1:4174/mcp'));
    assert.ok(agentsMd.includes('tabMeta.mcp'));
    assert.ok(agentsMd.includes('custom_tabs_inspect'));
    assert.ok(agentsMd.includes('mise-maker://docs/WORKFLOW.md'));
    assert.ok(agentsMd.includes('mise-maker://docs/MCP.md'));
    assert.ok(agentsMd.includes('mise-maker://docs/PERFORMANCE.md'));
    assert.ok(agentsMd.includes('mise-maker://docs/STACK_PHASER.md'));
    assert.ok(agentsMd.includes('mise-maker://sdk/custom-tabs'));
    assert.ok(customReadme.includes('mise-maker://sdk/custom-tabs'));
    assert.ok(customReadme.includes('tabMeta.mcp'));
    assert.ok(customReadme.includes('summarize(ctx)'));
    assert.ok(!agentsMd.includes(TOOL_ROOT), 'Generated AGENTS.md must not leak local toolRoot path');
    assert.ok(!customReadme.includes(TOOL_ROOT), 'Generated .mise-maker/README.md must not leak local toolRoot path');

    writeAttachProjectAgentDocs(attachDir, {
      title: 'Legacy Quest',
      genre: '2.5d-rpg',
      engine: 'bevy',
      dataFormat: 'ron',
      assetsDir: 'assets',
      dataDir: 'data',
      toolRoot: TOOL_ROOT,
    });
    const attachDoc = fs.readFileSync(path.join(attachDir, 'docs', 'MISE_MAKER.md'), 'utf-8');
    assert.ok(attachDoc.includes('http://127.0.0.1:4174/mcp'));
    assert.ok(attachDoc.includes('tabMeta.mcp'));
    assert.ok(attachDoc.includes('custom_tabs_inspect'));
    assert.ok(attachDoc.includes('mise-maker://docs/MCP.md'));
    assert.ok(attachDoc.includes('mise-maker://docs/STACK_BEVY.md'));
    assert.ok(!attachDoc.includes(TOOL_ROOT), 'Generated docs/MISE_MAKER.md must not leak local toolRoot path');
  } finally {
    fs.rmSync(newDir, { recursive: true, force: true });
    fs.rmSync(attachDir, { recursive: true, force: true });
  }
});

test('McpProtocolServer tracks live connection status, clientInfo, tool calls, and external stdio activity', async () => {
  const hexboundDir = path.join(TOOL_ROOT, 'examples', 'hexbound');
  const { server: mcp } = makeInProcessMcp(hexboundDir);
  const endpoint = 'http://127.0.0.1:4174/mcp';

  const before = mcp.getConnectionStats(endpoint);
  assert.equal(before.ready, true);
  assert.equal(before.endpoint, endpoint);
  assert.equal(before.connected, false);
  assert.equal(before.everConnected, false);
  assert.equal(before.totalRequests, 0);
  assert.equal(before.lastClient, null);
  assert.equal(before.lastToolCall, null);

  await mcp.handleMessage(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'claude-code', version: '2.1.0' } },
    },
    'http'
  );

  const afterInit = mcp.getConnectionStats(endpoint);
  assert.equal(afterInit.connected, true);
  assert.equal(afterInit.everConnected, true);
  assert.equal(afterInit.totalRequests, 1);
  assert.deepEqual(afterInit.lastClient, {
    name: 'claude-code',
    version: '2.1.0',
    transport: 'http',
  });

  await mcp.handleMessage(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'mise_status', arguments: {} },
    },
    'http'
  );

  const afterTool = mcp.getConnectionStats(endpoint);
  assert.equal(afterTool.totalRequests, 2);
  assert.equal(afterTool.lastToolCall?.name, 'mise_status');
  assert.ok(afterTool.telemetry);
  assert.equal(afterTool.telemetry.toolCalls, 1);
  assert.equal(afterTool.telemetry.toolErrors, 0);
  assert.ok(afterTool.telemetry.approxResponseTokens > 0);
  assert.ok(afterTool.telemetry.responseBytes > 0);
  assert.equal(afterTool.telemetry.topTools[0]?.name, 'mise_status');
  assert.equal(afterTool.telemetry.topTools[0]?.calls, 1);

  mcp.recordExternalActivity({
    client: { name: 'cursor', version: '1.0', transport: 'stdio' },
    toolName: 'review_get_queue',
    responseBytes: 1200,
    approxTokens: 300,
  });
  mcp.recordExternalActivity({
    client: { name: 'cursor', version: '1.0', transport: 'stdio' },
    toolName: 'review_get_queue',
    responseBytes: 800,
    approxTokens: 200,
  });
  const afterStdio = mcp.getConnectionStats(endpoint);
  assert.equal(afterStdio.totalRequests, 4);
  assert.deepEqual(afterStdio.lastClient, {
    name: 'cursor',
    version: '1.0',
    transport: 'stdio',
  });
  assert.equal(afterStdio.lastToolCall?.name, 'review_get_queue');
  assert.ok(afterStdio.telemetry);
  assert.equal(afterStdio.telemetry.toolCalls, 3);
  assert.equal(afterStdio.telemetry.topTools[0]?.name, 'review_get_queue');
  assert.equal(afterStdio.telemetry.topTools[0]?.calls, 2);
  assert.equal(afterStdio.telemetry.topTools[0]?.approxTokens, 500);
  assert.equal(afterStdio.telemetry.topTools[1]?.name, 'mise_status');

  // Verify inline image blocks use flat vision-tile estimate instead of inflating base64 bytes by /4
  const hugeBase64 = 'A'.repeat(40_000);
  const imgMetrics = estimateMcpResultMetrics({
    content: [
      { type: 'text', text: 'hello world' },
      { type: 'image', data: hugeBase64, mimeType: 'image/png' },
    ],
  });
  assert.ok(imgMetrics.responseBytes >= 40_000);
  assert.equal(imgMetrics.approxTokens, Math.ceil(11 / 4) + 258);
});

test('MCP asset_propose_options stages options for existing & new assets and exposes proposal_options in review_get_queue', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-mcp-options-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets', 'sprites'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'assets', '_staging', 'sprites'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'studio.config.json'),
      JSON.stringify({
        project: 'mcp-options-test',
        title: 'MCP Options Test',
        genre: '2d-action',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        stagingDir: 'assets/_staging',
        tabs: ['assets', 'tuning'],
        dataFormat: 'json',
      }),
      'utf-8'
    );
    const tinyPng = Buffer.from(TINY_PNG_BASE64, 'base64');
    fs.writeFileSync(path.join(dir, 'assets', 'sprites', 'hero.png'), tinyPng);
    fs.writeFileSync(path.join(dir, 'assets', '_staging', 'sprites', 'hero_opt1.png'), tinyPng);
    fs.writeFileSync(path.join(dir, 'assets', '_staging', 'sprites', 'hero_opt2.png'), tinyPng);

    const { server: mcp, cache } = makeInProcessMcp(dir);

    // Propose 2 options via MCP tool
    const resp = (await mcp.handleMessage(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'asset_propose_options',
          arguments: {
            targetRel: 'sprites/hero.png',
            summary: 'Two lighting passes for hero sprite',
            options: [
              { candidateRel: 'sprites/hero_opt1.png', label: 'Warm Torchlight', note: 'Warmer gold trim' },
              { candidateRel: 'sprites/hero_opt2.png', label: 'Moonlit Slate', note: 'Cooler silhouette' },
            ],
          },
        },
      },
      'http'
    )) as { result: { content: Array<{ text: string }> } };

    const parsed = JSON.parse(resp.result.content[0].text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.optionCount, 2);
    assert.equal(parsed.key, 'assets/sprites/hero.png');

    // Ledger item must be re-review (never approved)
    const ledgerAfter = readLedgerSync(path.join(dir, 'docs', 'review_ledger.json'));
    assert.equal(ledgerAfter.assets['assets/sprites/hero.png']?.status, 're-review');

    // Simulate human clicking "None of these — Request another round" (redo + comparative note)
    ledgerAfter.assets['assets/sprites/hero.png'].status = 'redo';
    ledgerAfter.assets['assets/sprites/hero.png'].note = 'Combine Option 1 trim with Option 2 silhouette';
    writeLedgerAtomic(path.join(dir, 'docs', 'review_ledger.json'), ledgerAfter);
    cache.ledger = readLedgerSync(path.join(dir, 'docs', 'review_ledger.json'));

    // review_get_queue must expose proposal_options so the agent understands "Option 1" / "Option 2"
    const queueResp = (await mcp.handleMessage(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'review_get_queue', arguments: { section: 'assets' } },
      },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const queue = JSON.parse(queueResp.result.content[0].text);
    assert.equal(queue.sections.assets.length, 1);
    assert.equal(queue.sections.assets[0].proposal_options.length, 2);
    assert.equal(queue.sections.assets[0].proposal_options[0].label, 'Warm Torchlight');

    // Offline HttpProxyMcpBackend fallback also supports proposeAssetOptions for a brand-new asset slot
    const offlineBackend = new HttpProxyMcpBackend({
      apiUrl: 'http://127.0.0.1:1',
      gameDir: dir,
    });
    const offlineOut = await offlineBackend.proposeAssetOptions({
      targetRel: 'sprites/boss_new.png',
      summary: 'New boss sprite options',
      options: [{ candidateRel: 'sprites/hero_opt1.png', label: 'Boss Take 1' }],
    });
    assert.equal(offlineOut.isNewAsset, true);
    assert.equal(offlineOut.optionCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP asset_groups organizes assets, sorts by date, and review_mark_addressed auto-scans brand-new canonical files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-mcp-groups-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets', 'audio'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'assets', 'sprites'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'studio.config.json'),
      JSON.stringify({
        project: 'mcp-groups-test',
        title: 'MCP Groups Test',
        genre: '2d-action',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['assets', 'tuning'],
        dataFormat: 'json',
      }),
      'utf-8'
    );
    const tinyPng = Buffer.from(TINY_PNG_BASE64, 'base64');
    const oldWav = path.join(dir, 'assets', 'audio', 'old_step.wav');
    const heroPng = path.join(dir, 'assets', 'sprites', 'hero.png');
    fs.writeFileSync(oldWav, Buffer.from('RIFF....WAVE'));
    fs.writeFileSync(heroPng, tinyPng);
    const tOld = new Date(Date.now() - 120_000);
    fs.utimesSync(oldWav, tOld, tOld);

    const { server: mcp } = makeInProcessMcp(dir);

    // 1. Write a brand-new canonical asset straight to assets/ AFTER server init (no manual rescan)
    const gunWav = path.join(dir, 'assets', 'audio', 'rifle_shot.wav');
    fs.writeFileSync(gunWav, Buffer.from('RIFF....WAVE'));

    // 2. Assign group via asset_groups (auto-scans new file) and mark addressed -> transitions unreviewed to re-review
    const assignResp = (await mcp.handleMessage(
      {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'asset_groups',
          arguments: {
            action: 'assign',
            keys: ['assets/audio/rifle_shot.wav', 'audio/old_step.wav'],
            group: 'GunSFX',
          },
        },
      },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const assignParsed = JSON.parse(assignResp.result.content[0].text);
    assert.equal(assignParsed.ok, true);
    assert.equal(assignParsed.groups[0].name, 'GunSFX');
    assert.equal(assignParsed.groups[0].count, 2);

    const addrResp = (await mcp.handleMessage(
      {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'review_mark_addressed',
          arguments: {
            section: 'assets',
            key: 'assets/audio/rifle_shot.wav',
            summary: 'Added punchy rifle shot foley.',
          },
        },
      },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const addrParsed = JSON.parse(addrResp.result.content[0].text);
    assert.equal(addrParsed.updated.status, 're-review');

    // 3. List sorted by date_desc and verify rifle_shot.wav is first
    const listResp = (await mcp.handleMessage(
      {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: {
          name: 'asset_groups',
          arguments: { action: 'list', group: 'GunSFX', sort: 'date_desc' },
        },
      },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const listed = JSON.parse(listResp.result.content[0].text);
    assert.equal(listed.matchedCount, 2);
    assert.equal(listed.assets[0].key, 'assets/audio/rifle_shot.wav');
    assert.equal(listed.assets[0].status, 're-review');
    assert.equal(listed.assets[1].key, 'assets/audio/old_step.wav');

    // 4. Rename group via MCP and verify offline HttpProxyMcpBackend fallback
    const renameResp = (await mcp.handleMessage(
      {
        jsonrpc: '2.0',
        id: 23,
        method: 'tools/call',
        params: {
          name: 'asset_groups',
          arguments: { action: 'rename', fromGroup: 'GunSFX', toGroup: 'Weapon SFX' },
        },
      },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const renamed = JSON.parse(renameResp.result.content[0].text);
    assert.equal(renamed.groups[0].name, 'Weapon SFX');

    const offlineBackend = new HttpProxyMcpBackend({
      apiUrl: 'http://127.0.0.1:1',
      gameDir: dir,
    });
    const offlineListed = await offlineBackend.listAssetsAndGroups({ group: 'Weapon SFX' });
    assert.equal(offlineListed.matchedCount, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('MCP token-efficient shaping: game_data select/patch, open-only capture crops, batch mark_addressed, and opt-in recovery', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-shape-test-'));
  try {
    fs.cpSync(path.join(TOOL_ROOT, 'examples', 'cinder-hop'), tmpDir, {
      recursive: true,
      filter: (p) => !/node_modules|\/dist\/|\.git\//.test(p),
    });

    // Write a test data file containing intentional empty values (must survive read untouched)
    fs.writeFileSync(
      path.join(tmpDir, 'data', 'tuning_test.json'),
      JSON.stringify(
        {
          enemies: [
            { id: 'slime', hp: 20, note: '', tags: [], bossRef: null },
            { id: 'bat', hp: 15, note: 'fast', tags: ['flying'], bossRef: null },
          ],
          meta: { version: 1, unused: true },
        },
        null,
        2
      ) + '\n',
      'utf-8'
    );
    fs.writeFileSync(path.join(tmpDir, 'data', 'notes.toml'), 'title = "raw"\n', 'utf-8');

    // Seed a capture with 1 open annotation and 1 resolved annotation
    const capDir = path.join(tmpDir, 'docs', 'captures');
    const sessDir = path.join(capDir, '2026-01-02_10-00');
    const cropDir = path.join(capDir, '_crops');
    fs.mkdirSync(sessDir, { recursive: true });
    fs.mkdirSync(cropDir, { recursive: true });
    fs.writeFileSync(path.join(sessDir, 'frame.png'), Buffer.from(TINY_PNG_BASE64, 'base64'));
    fs.writeFileSync(path.join(cropDir, 'open_1.png'), Buffer.from(TINY_PNG_BASE64, 'base64'));
    fs.writeFileSync(path.join(cropDir, 'done_2.png'), Buffer.from(TINY_PNG_BASE64, 'base64'));

    const ledgerPath = path.join(tmpDir, 'docs', 'review_ledger.json');
    const ledger = readLedgerSync(ledgerPath);
    ledger.data_reviews['movement.json'] = {
      status: 'edit',
      tags: ['feel'],
      note: 'Slightly snappier acceleration.',
      updated_at: '2026-01-02T00:00:00.000Z',
    };
    ledger.data_reviews['tuning_test.json'] = {
      status: 'edit',
      tags: ['balance'],
      note: 'Buff slime HP to 30.',
      updated_at: '2026-01-02T00:00:00.000Z',
    };
    ledger.capture_reviews['2026-01-02_10-00/frame.png'] = {
      status: 'edit',
      tags: [],
      note: '',
      updated_at: '2026-01-02T00:00:00.000Z',
      annotations: [
        {
          id: 'open_1',
          label: '#1',
          crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
          crop_image: '_crops/open_1.png',
          category: 'visual',
          tags: [],
          note: 'Open issue',
          status: 'open',
          updated_at: '2026-01-02T00:00:00.000Z',
        },
        {
          id: 'done_2',
          label: '#2',
          crop: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 },
          crop_image: '_crops/done_2.png',
          category: 'visual',
          tags: [],
          note: 'Already fixed',
          status: 'resolved',
          updated_at: '2026-01-02T00:00:00.000Z',
        },
      ],
    };
    writeLedgerAtomic(ledgerPath, ledger);

    const { server: mcp } = makeInProcessMcp(tmpDir);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const resp = await mcp.handleMessage(
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        'http'
      );
      return resp?.result as {
        isError?: boolean;
        content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
      };
    };

    try {
      // 1. game_data read omits rawText, preserves nested empty values, supports format:'raw' and select
      const rDefault = JSON.parse((await call('game_data', { operation: 'read', path: 'tuning_test.json' })).content[0].text || '{}');
      assert.equal('rawText' in rDefault, false);
      assert.equal(rDefault.data.enemies[0].note, '');
      assert.deepEqual(rDefault.data.enemies[0].tags, []);
      assert.equal(rDefault.data.enemies[0].bossRef, null);
      assert.equal(rDefault.omitted.rawText, "format:'raw'");

      const rRaw = JSON.parse((await call('game_data', { operation: 'read', path: 'tuning_test.json', format: 'raw' })).content[0].text || '{}');
      assert.equal(typeof rRaw.rawText, 'string');
      assert.equal('data' in rRaw, false);

      const rSelect = JSON.parse((await call('game_data', { operation: 'read', path: 'tuning_test.json', select: 'enemies[0].hp' })).content[0].text || '{}');
      assert.equal(rSelect.data, 20);
      assert.equal(rSelect.select, 'enemies[0].hp');

      // 2. game_data patch updates in place, rejects prototype pollution and raw-mode files
      const pRes = JSON.parse(
        (
          await call('game_data', {
            operation: 'patch',
            path: 'tuning_test.json',
            ops: [
              { path: 'enemies[0].hp', value: 30 },
              { path: 'meta.unused', delete: true },
            ],
          })
        ).content[0].text || '{}'
      );
      assert.equal(pRes.ok, true);
      assert.equal(pRes.applied, 2);
      const afterPatch = JSON.parse(fs.readFileSync(path.join(tmpDir, 'data', 'tuning_test.json'), 'utf-8'));
      assert.equal(afterPatch.enemies[0].hp, 30);
      assert.equal('unused' in afterPatch.meta, false);

      const protoErr = await call('game_data', {
        operation: 'patch',
        path: 'tuning_test.json',
        ops: [{ path: '__proto__.polluted', value: true }],
      });
      assert.equal(protoErr.isError, true);

      const rawPatchErr = await call('game_data', {
        operation: 'patch',
        path: 'notes.toml',
        ops: [{ path: 'title', value: 'x' }],
      });
      assert.equal(rawPatchErr.isError, true);

      // 3. review_inspect_capture defaults to open annotations/crops only, includeResolved:true restores resolved
      const capOpen = await call('review_inspect_capture', { rel: '2026-01-02_10-00/frame.png' });
      const capOpenMeta = JSON.parse(capOpen.content[0].text || '{}');
      assert.equal(capOpenMeta.annotations.length, 1);
      assert.equal(capOpenMeta.annotations[0].id, 'open_1');
      assert.equal(capOpenMeta.resolvedAnnotationCount, 1);
      assert.equal(capOpenMeta.omitted.resolvedAnnotations, 'includeResolved:true');
      assert.equal(capOpen.content.filter((b) => b.type === 'image').length, 1);

      const capAll = await call('review_inspect_capture', {
        rel: '2026-01-02_10-00/frame.png',
        includeResolved: true,
      });
      const capAllMeta = JSON.parse(capAll.content[0].text || '{}');
      assert.equal(capAllMeta.annotations.length, 2);
      assert.equal(capAll.content.filter((b) => b.type === 'image').length, 2);

      // 4. custom_tabs_inspect omits sdkExports by default, includeSdkExports:true restores it
      const ctDefault = JSON.parse((await call('custom_tabs_inspect', {})).content[0].text || '{}');
      assert.equal('sdkExports' in ctDefault, false);
      assert.ok(ctDefault.omitted?.sdkExports);
      const ctFull = JSON.parse((await call('custom_tabs_inspect', { includeSdkExports: true })).content[0].text || '{}');
      assert.ok(Array.isArray(ctFull.sdkExports) && ctFull.sdkExports.length > 0);

      // 5. pipeline_get_rules sections
      const pipeSummary = JSON.parse((await call('pipeline_get_rules', {})).content[0].text || '{}');
      assert.ok(Array.isArray(pipeSummary.audio.preset_names));
      assert.equal('presets' in pipeSummary.audio, false);
      const pipeAudio = JSON.parse((await call('pipeline_get_rules', { section: 'audio' })).content[0].text || '{}');
      assert.ok(pipeAudio.audio.presets && typeof pipeAudio.audio.presets === 'object');

      // 6. batch review_mark_addressed marks multiple items AND logs a new agent delivery note
      const batchRes = JSON.parse(
        (
          await call('review_mark_addressed', {
            items: [
              { section: 'data_reviews', key: 'movement.json', summary: 'Tuned acceleration.' },
              { section: 'data_reviews', key: 'tuning_test.json', summary: 'Buffed slime HP to 30.' },
              { section: 'capture_reviews', key: '2026-01-02_10-00/frame.png', annotationId: 'open_1', summary: 'Fixed visual bug.' },
              {
                section: 'general_notes',
                note: 'Upgraded combat explosion VFX',
                category: 'Visual',
                summary: 'Added instanced sparks and HDR fireball shockwaves.',
                verificationCapture: '2026-01-02_10-00/frame.png',
              },
            ],
          })
        ).content[0].text || '{}'
      );
      assert.equal(batchRes.ok, true);
      assert.equal(batchRes.updated.length, 4);
      assert.equal(batchRes.failed, undefined);
      const deliveryUpdate = batchRes.updated.find(
        (u: { section: string; key: string }) => u.section === 'general_notes'
      );
      assert.ok(deliveryUpdate && deliveryUpdate.key.startsWith('gnote_'));

      // Single-call agent delivery creation without key (with scope, levelId, verifyHint, and soft granularity_hint)
      const singleDelivery = JSON.parse(
        (
          await call('review_mark_addressed', {
            section: 'general_notes',
            note: 'Refactored pathfinding cache',
            category: 'Gameplay',
            scope: 'level',
            levelId: 'courtyard',
            summary: 'Eliminated per-frame nav grid allocations.',
            verifyHint: 'Run 60s around Courtyard and watch frame graph for GC spikes.',
          })
        ).content[0].text || '{}'
      );
      assert.equal(singleDelivery.ok, true);
      assert.equal(singleDelivery.updated.created, true);
      assert.equal(singleDelivery.updated.source, 'agent');
      assert.equal(singleDelivery.updated.status, 're-review');
      assert.equal(singleDelivery.updated.granularity_hint, undefined);
      assert.equal(
        singleDelivery.updated.agent_fix.verify_hint,
        'Run 60s around Courtyard and watch frame graph for GC spikes.'
      );
      const savedLevelNote = readLedgerSync(path.join(tmpDir, 'docs', 'review_ledger.json')).general_notes.find(
        (n) => n.id === singleDelivery.updated.key
      );
      assert.equal(savedLevelNote?.scope, 'level');
      assert.equal(savedLevelNote?.level_id, 'courtyard');

      // Batch proactive domain-native routing + soft granularity_hint on bundled note
      const proactiveBatch = JSON.parse(
        (
          await call('review_mark_addressed', {
            items: [
              {
                section: 'data_reviews',
                key: 'tuning_test.json::slime',
                summary: 'Tuned slime HP to 32.',
                verifyHint: 'Confirm slime takes 4 light hits.',
              },
              {
                section: 'level_entity_reviews',
                key: 'courtyard::spawn::slime_1',
                summary: 'Moved slime spawn 3m east.',
              },
              {
                section: 'general_notes',
                note: 'Mega bundled update',
                category: 'Gameplay',
                summary: '- Reworked jump arc\n- Added crit sparks\n- Fixed pause audio',
              },
            ],
          })
        ).content[0].text || '{}'
      );
      assert.equal(proactiveBatch.ok, true);
      assert.equal(proactiveBatch.updated.length, 3);
      assert.equal(proactiveBatch.updated[0].created, true);
      assert.equal(proactiveBatch.updated[1].created, true);
      assert.ok(typeof proactiveBatch.granularity_hint === 'string');

      // Queue preferences: playtestAfterFixes surfaced in mise_status & review_get_queue only when enabled
      const statusOff = JSON.parse((await call('mise_status', {})).content[0].text || '{}');
      assert.equal('playtestAfterFixes' in statusOff, false);
      const qOff = JSON.parse((await call('review_get_queue', {})).content[0].text || '{}');
      assert.equal('playtestAfterFixes' in qOff, false);

      const ledgerPath = path.join(tmpDir, 'docs', 'review_ledger.json');
      const ledgerOn = readLedgerSync(ledgerPath);
      ledgerOn.queue_preferences = { playtest_after_fixes: true };
      fs.writeFileSync(ledgerPath, JSON.stringify(ledgerOn, null, 2), 'utf-8');
      const statusOn = JSON.parse((await call('mise_status', {})).content[0].text || '{}');
      assert.equal(statusOn.playtestAfterFixes, true);
      const qOn = JSON.parse((await call('review_get_queue', {})).content[0].text || '{}');
      assert.equal(qOn.playtestAfterFixes, true);
      assert.ok(typeof qOn.playtestGuidance === 'string' && qOn.playtestGuidance.includes('running build'));

      // Reject mixing single + batch args
      const mixErr = await call('review_mark_addressed', {
        section: 'data_reviews',
        key: 'movement.json',
        summary: 'x',
        items: [{ section: 'data_reviews', key: 'movement.json', summary: 'x' }],
      });
      assert.equal(mixErr.isError, true);
    } finally {
      mcp.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('multi-project queue scoping: per-call gameDir, HTTP session pinning, and live-tool guard', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-multi-proj-mcp-'));
  const dirA = path.join(root, 'game-a');
  const dirB = path.join(root, 'game-b');
  try {
    fs.cpSync(path.join(TOOL_ROOT, 'examples', 'cinder-hop'), dirA, {
      recursive: true,
      filter: (p) => !/node_modules|\/dist\/|\.git\//.test(p),
    });
    fs.cpSync(path.join(TOOL_ROOT, 'examples', 'cinder-hop'), dirB, {
      recursive: true,
      filter: (p) => !/node_modules|\/dist\/|\.git\//.test(p),
    });

    const cfgA = JSON.parse(fs.readFileSync(path.join(dirA, 'studio.config.json'), 'utf-8')) as Record<string, unknown>;
    cfgA.project = 'game-a';
    cfgA.title = 'Game Alpha';
    fs.writeFileSync(path.join(dirA, 'studio.config.json'), JSON.stringify(cfgA, null, 2), 'utf-8');

    const cfgB = JSON.parse(fs.readFileSync(path.join(dirB, 'studio.config.json'), 'utf-8')) as Record<string, unknown>;
    cfgB.project = 'game-b';
    cfgB.title = 'Game Beta';
    fs.writeFileSync(path.join(dirB, 'studio.config.json'), JSON.stringify(cfgB, null, 2), 'utf-8');

    const ledgerA = readLedgerSync(path.join(dirA, 'docs', 'review_ledger.json'));
    ledgerA.data_reviews['movement.json'] = {
      status: 'edit',
      tags: [],
      note: 'Alpha jump tweak',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    fs.writeFileSync(path.join(dirA, 'docs', 'review_ledger.json'), JSON.stringify(ledgerA, null, 2), 'utf-8');

    const ledgerB = readLedgerSync(path.join(dirB, 'docs', 'review_ledger.json'));
    ledgerB.data_reviews['movement.json'] = {
      status: 'edit',
      tags: [],
      note: 'Beta jump tweak',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    fs.writeFileSync(path.join(dirB, 'docs', 'review_ledger.json'), JSON.stringify(ledgerB, null, 2), 'utf-8');

    let activeCtx = loadStudioContextForDir(dirA, 4174);
    const activeCache: LedgerStateCache = {
      ledger: readLedgerSync(activeCtx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    const bgEvents: string[] = [];
    const livePerf = new LivePerfBuffer();
    const backend = new InProcessSidecarBackend({
      getCtx: () => activeCtx,
      getGameProc: () => null,
      getCache: () => activeCache,
      getLivePerfBuffer: () => livePerf,
      switchProject: async (nextDir) => {
        activeCtx = loadStudioContextForDir(nextDir, 4174);
        activeCache.ledger = readLedgerSync(activeCtx.ledgerPath);
        return { config: activeCtx.config, projects: discoverProjects(activeCtx.gameDir) };
      },
      broadcastCaptureUpdate: () => {},
      broadcastProjectQueueUpdated: (g) => bgEvents.push(g),
      apiPort: 4174,
    });
    const mcp = createMiseMcpServer(backend);
    try {
      const callTool = async (name: string, args: Record<string, unknown> = {}) => {
        const resp = await mcp.handleMessage(
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
          'http'
        );
        return resp?.result as { isError?: boolean; content: Array<{ type: string; text?: string }> };
      };

      // Per-call gameDir override reads & marks Game B while Game A remains active
      const qB = JSON.parse((await callTool('review_get_queue', { gameDir: dirB })).content[0].text || '{}');
      assert.equal(qB.project.project, 'game-b');
      assert.equal(qB.sections.data_reviews['movement.json'].note, 'Beta jump tweak');
      assert.equal(activeCtx.config.project, 'game-a');

      const markB = JSON.parse(
        (
          await callTool('review_mark_addressed', {
            gameDir: dirB,
            section: 'data_reviews',
            key: 'movement.json',
            summary: 'Updated Beta jump curve',
          })
        ).content[0].text || '{}'
      );
      assert.equal(markB.ok, true);
      assert.equal(markB.project.project, 'game-b');
      assert.equal(bgEvents.length, 1);
      assert.equal(activeCtx.config.project, 'game-a');

      // Game A's item is completely untouched
      const qA = JSON.parse((await callTool('review_get_queue', {})).content[0].text || '{}');
      assert.equal(qA.project.project, 'game-a');
      assert.equal(qA.sections.data_reviews['movement.json'].status, 'edit');

      // Reject runVerify: true combined with per-call gameDir override
      const verifyErr = await callTool('review_mark_addressed', {
        gameDir: dirB,
        section: 'general_notes',
        note: 'Test',
        summary: 'Test summary',
        runVerify: true,
      });
      assert.equal(verifyErr.isError, true);

      // HTTP session pinning via /mcp?gameDir=<dirB> keeps live tools blocked without hijacking Game A
      const httpServer = http.createServer(async (req, res) => {
        await mcp.handleHttpRequest(req, res);
      });
      await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
      try {
        const addr = httpServer.address();
        assert.ok(addr && typeof addr !== 'string');
        const mcpUrl = `http://127.0.0.1:${addr.port}/mcp?gameDir=${encodeURIComponent(dirB)}`;

        const initResp = await fetch(mcpUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-03-26', clientInfo: { name: 'pin-test', version: '1.0' } },
          }),
        });
        assert.equal(initResp.status, 200);
        const sid = initResp.headers.get('mcp-session-id') || '';
        assert.ok(sid.length > 0);

        const baseMcpUrl = `http://127.0.0.1:${addr.port}/mcp`;
        const pinnedQResp = await fetch(baseMcpUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'review_get_queue', arguments: { include_re_review: true } },
          }),
        });
        const pinnedQJson = (await pinnedQResp.json()) as {
          result: { content: Array<{ text: string }> };
        };
        const pinnedQueue = JSON.parse(pinnedQJson.result.content[0].text);
        assert.equal(pinnedQueue.project.project, 'game-b');
        assert.equal(pinnedQueue.sections.data_reviews['movement.json'].status, 're-review');
        assert.equal(activeCtx.config.project, 'game-a');

        // Live control tool refuses on background-pinned session
        const liveErrResp = await fetch(baseMcpUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'game_control', arguments: { action: 'stop' } },
          }),
        });
        const liveErrJson = (await liveErrResp.json()) as {
          result: { isError?: boolean; content: Array<{ text: string }> };
        };
        assert.equal(liveErrJson.result.isError, true);
        assert.match(liveErrJson.result.content[0].text, /mise_switch_project/);
      } finally {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    } finally {
      mcp.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('batchUpdateAssetStatus updates multiple assets atomically and mise_status emits studioDrift only when non-empty', async () => {
  const { batchUpdateAssetStatus, defaultLedger } = await import('./ledger.ts');
  const { scanAssetsNode } = await import('./nodeAssetScanner.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-drift-mcp-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets', 'audio'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.mise-maker'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'studio.config.json'),
      JSON.stringify({
        project: 'drift-mcp-test',
        title: 'Drift MCP Test',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['home', 'assets', 'tuning'],
      }),
      'utf-8'
    );
    fs.writeFileSync(path.join(dir, 'assets', 'audio', 'a.wav'), Buffer.from('RIFF....WAVE'));
    fs.writeFileSync(path.join(dir, 'assets', 'audio', 'b.wav'), Buffer.from('RIFF....WAVE'));
    const ctx = loadStudioContextForDir(dir);
    const cache: LedgerStateCache = { ledger: defaultLedger(), items: [], waveformCache: new Map() };
    const scanned = scanAssetsNode(ctx);
    cache.ledger = scanned.ledger;
    cache.items = scanned.items;

    const batchRes = batchUpdateAssetStatus(ctx, cache, {
      keys: ['assets/audio/a.wav', 'assets/audio/b.wav'],
      status: 're-review',
    });
    assert.equal(batchRes.updatedKeys.length, 2);
    assert.equal(batchRes.ledger.assets['assets/audio/a.wav'].status, 're-review');
    assert.equal(batchRes.ledger.assets['assets/audio/b.wav'].status, 're-review');

    // Validation rejects empty keys
    assert.throws(
      () => batchUpdateAssetStatus(ctx, cache, { keys: [], status: 're-review' }),
      /non-empty keys/
    );

    const { server: mcp } = makeInProcessMcp(dir);
    // Clean project: studioDrift omitted from compact mise_status
    const cleanResp = (await mcp.handleMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mise_status', arguments: {} } },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const cleanStatus = JSON.parse(cleanResp.result.content[0].text) as Record<string, unknown>;
    assert.equal(cleanStatus.studioDrift, undefined);

    // Introduce clipped range rule -> studioDrift appears in mise_status
    fs.writeFileSync(
      path.join(dir, '.mise-maker', 'data-fields.json'),
      JSON.stringify({ version: 1, files: { 'weapons.json': { damage: { widget: 'range', min: 1, max: 50 } } } }),
      'utf-8'
    );
    fs.writeFileSync(path.join(dir, 'data', 'weapons.json'), JSON.stringify({ damage: 95 }), 'utf-8');
    const driftResp = (await mcp.handleMessage(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mise_status', arguments: {} } },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const driftStatus = JSON.parse(driftResp.result.content[0].text) as {
      studioDrift?: Array<{ kind: string; detail: string }>;
    };
    assert.ok(Array.isArray(driftStatus.studioDrift) && driftStatus.studioDrift.length > 0);
    assert.equal(driftStatus.studioDrift![0].kind, 'data-field-range-clip');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP review_get_queue and review_inspect_capture expose threaded replies[] across sections', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-mcp-replies-'));
  try {
    fs.mkdirSync(path.join(dir, 'docs', 'captures', '2026-12-20_10-00'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'studio.config.json'),
      JSON.stringify({ project: 'reply-mcp-test', dataFormat: 'json' }),
      'utf-8'
    );
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const rel = '2026-12-20_10-00/shot.png';
    fs.writeFileSync(path.join(dir, 'docs', 'captures', rel), pngBytes);
    fs.writeFileSync(
      path.join(dir, 'docs', 'review_ledger.json'),
      JSON.stringify({
        version: 1,
        updated_at: '2026-12-20T10:00:00.000Z',
        tool_feedback: '',
        general_feedback: '',
        general_notes: [],
        assets: {},
        animation_reviews: {},
        level_pins: [],
        level_entity_reviews: {},
        level_general_feedback: {},
        combat_reviews: {},
        capture_reviews: {
          [rel]: {
            status: 'edit',
            tags: [],
            note: 'Too dark',
            annotations: [],
            replies: [{ id: 'rep_cap', author: 'human', text: 'Especially bottom-left corner', at: '2026-12-20T10:01:00.000Z' }],
            updated_at: '2026-12-20T10:01:00.000Z',
          },
        },
        data_reviews: {
          'weapons.json::dagger': {
            status: 'edit',
            tags: [],
            note: 'Lower cost',
            replies: [{ id: 'rep_data', author: 'human', text: 'Try 120 gold', at: '2026-12-20T10:02:00.000Z' }],
            updated_at: '2026-12-20T10:02:00.000Z',
          },
        },
        design_reviews: {},
        simulation_reviews: {},
        narrative_reviews: {},
        perf_reviews: {},
        custom_reviews: {},
      }),
      'utf-8'
    );

    const { server: mcp } = makeInProcessMcp(dir);
    const queueResp = (await mcp.handleMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review_get_queue', arguments: {} } },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const queueJson = JSON.parse(queueResp.result.content[0].text) as {
      sections: {
        capture_reviews?: Array<{ replies?: Array<{ text: string }> }>;
        data_reviews?: Record<string, { replies?: Array<{ text: string }> }>;
      };
    };
    assert.equal(queueJson.sections.capture_reviews?.[0].replies?.[0].text, 'Especially bottom-left corner');
    assert.equal(queueJson.sections.data_reviews?.['weapons.json::dagger'].replies?.[0].text, 'Try 120 gold');

    const capResp = (await mcp.handleMessage(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'review_inspect_capture', arguments: { rel, includeFullImage: false, includeCrops: false } },
      },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const capJson = JSON.parse(capResp.result.content[0].text) as {
      review: { replies?: Array<{ text: string }> };
    };
    assert.equal(capJson.review.replies?.[0].text, 'Especially bottom-left corner');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mise_status includes compact changeTriage only when mode!=off and scope>=1 or matches exist', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-mcp-triage-cache-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-mcp-triage-game-'));
  const prevCache = process.env.MISE_MAKER_CACHE;
  process.env.MISE_MAKER_CACHE = cacheDir;
  try {
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'studio.config.json'),
      JSON.stringify({
        project: 'triage-test',
        title: 'Triage Test',
        engine: 'phaser',
        genre: 'action',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['home', 'review', 'assets', 'tuning', 'levels', 'captures', 'pipeline'],
      })
    );

    const { getDecisionCachePath } = await import('./decisionTriage.ts');
    const { updateDecisionSettings } = await import('./decisionSettings.ts');
    const { server: mcp } = makeInProcessMcp(dir);

    // Mode off -> omitted
    updateDecisionSettings({ mode: 'off' });
    const offRes = (await mcp.handleMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mise_status', arguments: {} } },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const offStatus = JSON.parse(offRes.result.content[0].text);
    assert.equal(offStatus.changeTriage, undefined);

    // Seed L2 cached result & enable manual mode
    updateDecisionSettings({ mode: 'manual' });
    const cacheFile = getDecisionCachePath(dir);
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({
        version: 1,
        latestFingerprint: 'fp-1',
        entries: [
          {
            fingerprint: 'fp-1',
            evaluatedAt: new Date().toISOString(),
            model: 'gemini-decision-2',
            rubricVersion: 'v2',
            baselineCapturedAt: null,
            baselineReason: 'fallback_window',
            scope: { score: 2.1, level: 2, label: 'Multi-system batch', confidence: 0.9, probabilities: {} },
            signals: {
              playerVisible: { prob: 0.92, triggered: true },
              needsPlaytestCapture: { prob: 0.85, triggered: true },
              needsStudioSync: { prob: 0.2, triggered: false },
            },
            primaryFocus: { key: 'levels', label: 'World & Scene', tabId: 'levels', confidence: 0.8, probabilities: {} },
            groupVerdicts: [],
            commitVerdicts: [],
            noteMatches: [
              {
                sourceKind: 'group',
                sourceId: 'levels',
                sourceLabel: 'World & Scene',
                itemUid: 'general_notes:n1',
                section: 'general_notes',
                key: 'n1',
                title: 'Fix spawn',
                tabId: 'review',
                matchProb: 0.91,
                confidence: 0.91,
              },
            ],
            rawAnswers: {},
            usage: { inputTokens: 1000, outputTokens: 0, totalTokens: 1000, estimatedUsd: 0.0001 },
            latencyMs: 250,
          },
        ],
      })
    );

    const onRes = (await mcp.handleMessage(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mise_status', arguments: {} } },
      'http'
    )) as { result: { content: Array<{ text: string }> } };
    const onStatus = JSON.parse(onRes.result.content[0].text);
    assert.equal(onStatus.changeTriage?.scopeLevel, 2);
    assert.equal(onStatus.changeTriage?.primaryFocus, 'levels');
    assert.equal(onStatus.changeTriage?.needsPlaytestCapture, true);
    assert.equal(onStatus.changeTriage?.unloggedOpenMatches?.length, 1);
    assert.equal(onStatus.changeTriage?.unloggedOpenMatches?.[0].key, 'n1');
  } finally {
    if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
    else process.env.MISE_MAKER_CACHE = prevCache;
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP review_inspect_capture returns annotated overview, baked crop, reference image, and enriched meta', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-mcp-cap-enh-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'captures', '2026-12-28_14-00'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'captures', '_crops'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs', 'captures', '_refs'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'studio.config.json'),
      JSON.stringify({
        project: 'mcp-cap-enh',
        title: 'MCP Cap Enh',
        genre: '3d-action',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['captures'],
        dataFormat: 'json',
      }),
      'utf-8'
    );
    const tinyPng = Buffer.from(TINY_PNG_BASE64, 'base64');
    const rel = '2026-12-28_14-00/shot.png';
    fs.writeFileSync(path.join(dir, 'docs', 'captures', rel), tinyPng);
    fs.writeFileSync(path.join(dir, 'docs', 'captures', '_crops', 'ov_test.png'), tinyPng);
    fs.writeFileSync(path.join(dir, 'docs', 'captures', '_crops', 'c1.png'), tinyPng);
    fs.writeFileSync(path.join(dir, 'docs', 'captures', '_refs', 'r1.png'), tinyPng);
    fs.writeFileSync(
      path.join(dir, 'docs', 'captures', '2026-12-28_14-00', 'shot.meta.json'),
      JSON.stringify({
        captured_at: '2026-12-28T14:00:00Z',
        source: 'hotkey',
        git: { head: 'abc1234', dirty: true },
        logs_tail: [{ level: 'warn', text: 'bias too low' }],
      }),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(dir, 'docs', 'review_ledger.json'),
      JSON.stringify({
        version: 1,
        updated_at: '2026-12-28T14:00:00Z',
        assets: {},
        capture_reviews: {
          [rel]: {
            status: 'edit',
            tags: [],
            note: '',
            overview_image: '_crops/ov_test.png',
            annotations: [
              {
                id: 'c1',
                label: '#1',
                crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
                shape: { kind: 'arrow', x1: 0.12, y1: 0.2, x2: 0.25, y2: 0.15 },
                crop_image: '_crops/c1.png',
                reference_images: ['_refs/r1.png'],
                category: 'ui',
                tags: [],
                note: 'Shift stamina bar',
                status: 'open',
                world_pos_3d: [12, 1, -4],
                ui_hits: ['#hud-stamina (168x16)'],
                updated_at: '2026-12-28T14:00:00Z',
              },
            ],
            updated_at: '2026-12-28T14:00:00Z',
          },
        },
        general_notes: [],
        level_pins: [],
        data_reviews: {},
        design_reviews: {},
        simulation_reviews: {},
        narrative_reviews: {},
        perf_reviews: {},
        custom_reviews: {},
      }),
      'utf-8'
    );

    const { server: mcp } = makeInProcessMcp(dir);
    const resp = (await mcp.handleMessage(
      {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: { name: 'review_inspect_capture', arguments: { rel } },
      },
      'http'
    )) as { result: { content: Array<{ type: string; text?: string; data?: string }> } };

    const texts = resp.result.content.filter((b) => b.type === 'text').map((b) => b.text || '');
    const images = resp.result.content.filter((b) => b.type === 'image');
    // 1 overview PNG + 1 crop PNG + 1 reference PNG = 3 inline image blocks
    assert.equal(images.length, 3);
    assert.ok(texts.some((t) => t.includes('Annotated overview')));
    assert.ok(texts.some((t) => t.includes('shape=arrow')));
    assert.ok(texts.some((t) => t.includes('ui_hits=[#hud-stamina (168x16)]')));
    assert.ok(texts.some((t) => t.includes('Reference image for #1')));
    const payload = JSON.parse(texts[0]);
    assert.equal(payload.meta?.git?.head, 'abc1234');
    assert.equal(payload.meta?.logs_tail?.[0]?.text, 'bias too low');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP review_get_queue emits discussCount/discussGuidance only when discuss items exist and review_inspect_capture exposes intent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-mcp-discuss-'));
  try {
    fs.mkdirSync(path.join(dir, 'docs', 'captures', 's1'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'studio.config.json'),
      JSON.stringify({
        project: 'discuss-test',
        title: 'Discuss Test',
        genre: '2d-platformer',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['home', 'review', 'captures'],
      }),
      'utf-8'
    );
    const rel = 's1/frame.png';
    fs.writeFileSync(
      path.join(dir, 'docs', 'captures', rel),
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=', 'base64')
    );

    const writeLedger = (ledger: Record<string, unknown>) => {
      fs.writeFileSync(path.join(dir, 'docs', 'review_ledger.json'), JSON.stringify(ledger), 'utf-8');
    };

    const baseLedger = {
      version: 1,
      updated_at: '2026-12-21T10:00:00.000Z',
      tool_feedback: '',
      general_feedback: '',
      general_notes: [
        {
          id: 'gn_impl',
          scope: 'game',
          category: 'Gameplay',
          note: 'Make jump snappier',
          status: 'open',
          updated_at: '2026-12-21T10:00:00.000Z',
        },
      ],
      assets: {},
      animation_reviews: {},
      level_pins: [],
      level_entity_reviews: {},
      level_general_feedback: {},
      combat_reviews: {},
      capture_reviews: {},
      data_reviews: {},
      design_reviews: {},
      simulation_reviews: {},
      narrative_reviews: {},
      perf_reviews: {},
      custom_reviews: {},
    };

    // Without discuss items -> zero overhead
    writeLedger(baseLedger);
    const { server: mcp } = makeInProcessMcp(dir);
    try {
      const q1Resp = (await mcp.handleMessage(
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review_get_queue', arguments: {} } },
        'http'
      )) as { result: { content: Array<{ text: string }> } };
      const q1 = JSON.parse(q1Resp.result.content[0].text) as Record<string, unknown>;
      assert.equal('discussCount' in q1, false);
      assert.equal('discussGuidance' in q1, false);

      // With discuss note, whole-capture, and annotation -> discussCount=3 + discussGuidance
      writeLedger({
        ...baseLedger,
        general_notes: [
          ...baseLedger.general_notes,
          {
            id: 'gn_disc',
            scope: 'game',
            category: 'Gameplay',
            note: 'Should dash reset on parry?',
            intent: 'discuss',
            status: 'open',
            updated_at: '2026-12-21T10:01:00.000Z',
          },
        ],
        capture_reviews: {
          [rel]: {
            status: 'edit',
            tags: [],
            note: 'Compare lighting moods',
            intent: 'discuss',
            updated_at: '2026-12-21T10:02:00.000Z',
            annotations: [
              {
                id: 'ann_d1',
                label: '#1',
                crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
                category: 'ui',
                tags: [],
                note: 'HUD placement options?',
                intent: 'discuss',
                status: 'open',
                updated_at: '2026-12-21T10:02:00.000Z',
              },
            ],
          },
        },
      });

      const q2Resp = (await mcp.handleMessage(
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'review_get_queue', arguments: {} } },
        'http'
      )) as { result: { content: Array<{ text: string }> } };
      const q2 = JSON.parse(q2Resp.result.content[0].text) as {
        discussCount?: number;
        discussGuidance?: string;
        sections: {
          general_notes?: Array<{ id: string; intent?: string }>;
          capture_reviews?: Array<{ intent?: string; open_annotations: Array<{ intent?: string }> }>;
        };
      };
      assert.equal(q2.discussCount, 3);
      assert.ok(q2.discussGuidance?.includes('intent:"discuss"'));
      assert.equal(q2.sections.general_notes?.find((n) => n.id === 'gn_disc')?.intent, 'discuss');
      assert.equal(q2.sections.capture_reviews?.[0].intent, 'discuss');
      assert.equal(q2.sections.capture_reviews?.[0].open_annotations[0].intent, 'discuss');

      const capResp = (await mcp.handleMessage(
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'review_inspect_capture', arguments: { rel, includeFullImage: false, includeCrops: false } },
        },
        'http'
      )) as { result: { content: Array<{ text: string }> } };
      const cap = JSON.parse(capResp.result.content[0].text) as {
        review: { intent?: string };
        annotations: Array<{ intent?: string }>;
      };
      assert.equal(cap.review.intent, 'discuss');
      assert.equal(cap.annotations[0].intent, 'discuss');
    } finally {
      mcp.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
