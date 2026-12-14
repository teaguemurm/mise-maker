import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildAttachGuideMd, buildNewProjectAgentsMd } from './agentDocs.ts';
import { loadStudioContextForDir, TOOL_ROOT } from './config.ts';
import { buildOpenReviewQueue, type LedgerStateCache, readLedgerSync } from './ledger.ts';
import { InProcessSidecarBackend } from './mcpBackend.ts';
import { createMiseMcpServer } from './mcpServer.ts';
import { LivePerfBuffer } from './perf.ts';
import { discoverProjects } from './projects.ts';

const approxTokens = (s: string) => Math.ceil(s.length / 4);

const BUDGETS = {
  toolsList: 2800,
  miseStatus: 360,
  pipelineSummary: 900,
  perfBudgets: 450,
  agentsMd: 850,
  attachGuideMd: 650,
};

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
  return { server: createMiseMcpServer(backend), ctx, cache };
}

async function callToolText(
  mcp: ReturnType<typeof createMiseMcpServer>,
  name: string,
  args: Record<string, unknown> = {}
): Promise<string> {
  const resp = await mcp.handleMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    'http'
  );
  assert.ok(resp && !resp.error, `MCP tool ${name} failed: ${JSON.stringify(resp?.error)}`);
  const content = ((resp.result as { content?: Array<{ type: string; text?: string }> })?.content || []);
  return content
    .filter((b) => b.type === 'text')
    .map((b) => b.text || '')
    .join('\n');
}

test('token budget: tools/list and generated agent docs stay within ceilings', async () => {
  const hopDir = path.join(TOOL_ROOT, 'examples', 'cinder-hop');
  const { server: mcp } = makeInProcessMcp(hopDir);
  try {
    const toolsResp = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'http');
    const toolsJson = JSON.stringify((toolsResp?.result as { tools: unknown[] }).tools);
    const toolsTok = approxTokens(toolsJson);
    assert.ok(
      toolsTok <= BUDGETS.toolsList,
      `tools/list token budget exceeded: ${toolsTok} > ${BUDS_STR(BUDGETS.toolsList)}`
    );

    const agentsMd = buildNewProjectAgentsMd({
      title: 'Test Game',
      genre: '2d-platformer',
      engine: 'phaser',
      dataFormat: 'json',
      assetsDir: 'assets',
      dataDir: 'data',
      toolRoot: TOOL_ROOT,
    });
    assert.ok(
      approxTokens(agentsMd) <= BUDGETS.agentsMd,
      `Generated AGENTS.md exceeded budget: ${approxTokens(agentsMd)} > ${BUDGETS.agentsMd}`
    );

    const attachMd = buildAttachGuideMd({
      title: 'Test Game',
      genre: '2d-platformer',
      engine: 'phaser',
      dataFormat: 'json',
      assetsDir: 'assets',
      dataDir: 'data',
      toolRoot: TOOL_ROOT,
    });
    assert.ok(
      approxTokens(attachMd) <= BUDGETS.attachGuideMd,
      `Generated docs/MISE_MAKER.md exceeded budget: ${approxTokens(attachMd)} > ${BUDGETS.attachGuideMd}`
    );
  } finally {
    mcp.close();
  }
});

function BUDS_STR(n: number) {
  return String(n);
}

test('token budget & quality guards across all bundled demos', async () => {
  const examplesRoot = path.join(TOOL_ROOT, 'examples');
  const demos = fs
    .readdirSync(examplesRoot)
    .filter((d) => fs.existsSync(path.join(examplesRoot, d, 'studio.config.json')))
    .sort();
  assert.ok(demos.length >= 5, `Expected at least 5 bundled demos, found ${demos.length}`);

  for (const demo of demos) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `mm-budget-${demo}-`));
    try {
      fs.cpSync(path.join(examplesRoot, demo), tmp, {
        recursive: true,
        filter: (p) => !/node_modules|\/target\/|\/bin\/|\/obj\/|\.git\//.test(p),
      });
      const { server: mcp, ctx } = makeInProcessMcp(tmp);
      try {
        // 1. mise_status compact & bounded
        const statusText = await callToolText(mcp, 'mise_status');
        const statusTok = approxTokens(statusText);
        assert.ok(
          statusTok <= BUDGETS.miseStatus,
          `[${demo}] mise_status exceeded budget: ${statusTok} > ${BUDGETS.miseStatus}`
        );
        const statusObj = JSON.parse(statusText);
        assert.equal(statusObj.active, true);
        assert.equal(statusObj.project.project, demo);
        assert.ok(statusObj.omitted?.fullConfigAndGitDiff, `[${demo}] mise_status should include omitted hint`);

        // 2. pipeline_get_rules summary stays compact AND retains sourcing guardrails
        const pipeText = await callToolText(mcp, 'pipeline_get_rules');
        const pipeTok = approxTokens(pipeText);
        assert.ok(
          pipeTok <= BUDGETS.pipelineSummary,
          `[${demo}] pipeline_get_rules summary exceeded budget: ${pipeTok} > ${BUDGETS.pipelineSummary}`
        );
        const pipeObj = JSON.parse(pipeText);
        assert.equal(typeof pipeObj.sourcing.allow_ai_generation, 'boolean');
        assert.equal(typeof pipeObj.sourcing.allow_open_source, 'boolean');
        assert.equal(typeof pipeObj.sourcing.allow_local_library, 'boolean');
        assert.ok(Array.isArray(pipeObj.sourcing.preferred_licenses), `[${demo}] missing preferred_licenses`);
        assert.ok(pipeObj.omitted?.audioPresets, `[${demo}] pipeline_get_rules should include omitted hints`);

        // 3. performance_inspect budgets omits ok items by default
        const budgetText = await callToolText(mcp, 'performance_inspect', { view: 'budgets' });
        const budgetObj = JSON.parse(budgetText);
        assert.ok(Array.isArray(budgetObj.flagged));
        assert.equal(typeof budgetObj.okCount, 'number');
        if (budgetObj.flagged.length <= 2) {
          assert.ok(
            approxTokens(budgetText) <= BUDGETS.perfBudgets,
            `[${demo}] perf budgets exceeded budget: ${approxTokens(budgetText)} > ${BUDGETS.perfBudgets}`
          );
        }
        if (budgetObj.okCount > 0) {
          assert.ok(budgetObj.omitted?.okAssets, `[${demo}] perf budgets should hint includeOk:true`);
        }

        // 4. review_get_queue preserves every open item from buildOpenReviewQueue
        const expectedQueue = buildOpenReviewQueue(readLedgerSync(ctx.ledgerPath), 'all');
        const queueText = await callToolText(mcp, 'review_get_queue');
        const queueObj = JSON.parse(queueText);
        assert.equal(queueObj.totalOpenCount, expectedQueue.totalOpenCount);
        assert.deepEqual(queueObj.sections, JSON.parse(JSON.stringify(expectedQueue.sections)));
        for (const v of Object.values(queueObj.counts as Record<string, number>)) {
          assert.notEqual(v, 0, `[${demo}] review_get_queue counts should omit zero values`);
        }

        // 5. game_data read has no rawText duplication for structured files
        const listObj = JSON.parse(await callToolText(mcp, 'game_data', { operation: 'list' }));
        const firstJson = (listObj.files as Array<{ rel: string }>).find((f) => f.rel.endsWith('.json'));
        if (firstJson) {
          const readText = await callToolText(mcp, 'game_data', { operation: 'read', path: firstJson.rel });
          const readObj = JSON.parse(readText);
          assert.equal('rawText' in readObj, false, `[${demo}] structured game_data read must omit rawText`);
          assert.ok(readObj.omitted?.rawText, `[${demo}] game_data read should hint format:'raw'`);
          const dataOnlyTok = approxTokens(JSON.stringify(readObj.data));
          const maxExpected = Math.ceil(dataOnlyTok * 1.15) + 45;
          assert.ok(
            approxTokens(readText) <= maxExpected,
            `[${demo}] game_data read(${firstJson.rel}) overhead too high: ${approxTokens(readText)} > ${maxExpected}`
          );
        }
      } finally {
        mcp.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});
