import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadStudioContextForDir, type ResolvedStudioContext } from './config.ts';
import { parseCliArgs } from './cli.ts';
import { captureBaseline, computeBaselineDelta, readBaseline } from './decisionBaseline.ts';
import {
  DecisionClientError,
  GeminiDecisionsTransport,
  testDecisionConnection,
  type DecisionApiRequest,
  type DecisionApiResponse,
  type DecisionTransport,
} from './decisionClient.ts';
import { readLedgerSync, rescanAssets } from './ledger.ts';
import { listCustomTabs } from './customTabs.ts';
import { BUILTIN_TABS_META } from '../src/shared/capabilities.ts';
import { buildInboxBuckets } from '../src/shared/reviewQueue.ts';
import { detectStudioDrift } from './studioDrift.ts';
import { classifyFileTarget, buildSinceCheckInSummary, getChangesSummary, getRecentGitCommits } from './changes.ts';
import { buildChangeDecisionPacket, RUBRIC_VERSION } from './decisionPacket.ts';
import {
  getDecisionSettingsPath,
  getPublicDecisionSettings,
  maskApiKey,
  resolveDecisionApiKey,
  updateDecisionSettings,
} from './decisionSettings.ts';
import {
  cancelAutoDecisionTriage,
  getDecisionTriageOverviewState,
  isAutoDecisionTriagePending,
  recordDecisionEditActivity,
  runDecisionTriage,
  scheduleAutoDecisionTriage,
} from './decisionTriage.ts';
import { defaultLedger, markLedgerItemAddressed, type LedgerStateCache } from './ledger.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeCtx(gameDir: string): ResolvedStudioContext {
  const assetsDir = path.join(gameDir, 'assets');
  const dataDir = path.join(gameDir, 'data');
  const capturesDir = path.join(gameDir, 'docs', 'captures');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(capturesDir, { recursive: true });
  fs.writeFileSync(
    path.join(gameDir, 'studio.config.json'),
    JSON.stringify(
      {
        title: 'Test Game',
        genre: 'action',
        assetsDir: 'assets',
        assetsIgnore: ['raw_pack_*'],
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['home', 'review', 'assets', 'tuning', 'levels', 'captures', 'pipeline'],
      },
      null,
      2
    )
  );
  return loadStudioContextForDir(gameDir, 4174);
}

function makeEmptyCache(): LedgerStateCache {
  return {
    ledger: defaultLedger(),
    items: [],
    waveformCache: new Map(),
    ignoredAssetCount: 0,
  };
}

test('decisionSettings: persists machine-local settings with 0600, masks keys, honors env precedence, leaves game repo untouched', () => {
  const cacheDir = makeTempDir('mise-dec-cache-');
  const gameDir = makeTempDir('mise-dec-game-');
  const prevCache = process.env.MISE_MAKER_CACHE;
  process.env.MISE_MAKER_CACHE = cacheDir;
  try {
    makeFakeCtx(gameDir);
    const repoCfgBefore = fs.readFileSync(path.join(gameDir, 'studio.config.json'), 'utf-8');

    const initial = getPublicDecisionSettings({});
    assert.equal(initial.mode, 'off');
    assert.equal(initial.model, 'gemini-decision-2');
    assert.equal(initial.apiKeySource, 'none');
    assert.equal(initial.settingsPath, path.join(cacheDir, 'decision-settings.json'));

    const saved = updateDecisionSettings(
      {
        mode: 'manual',
        model: 'gemini-decision-2',
        thresholds: { spotlight: 0.75, fold: 0.55, scopeWarn: 2.1, matchNote: 0.7 },
        apiKey: 'AIzaTestLocalKey123456',
      },
      {}
    );
    assert.equal(saved.mode, 'manual');
    assert.equal(saved.apiKeySource, 'local');
    assert.equal(saved.apiKeyMasked, maskApiKey('AIzaTestLocalKey123456'));
    assert.equal(saved.thresholds.spotlight, 0.75);

    if (process.platform !== 'win32') {
      const mode = fs.statSync(getDecisionSettingsPath()).mode & 0o777;
      assert.equal(mode, 0o600, 'Expected decision-settings.json to have 0600 permissions');
    }

    // Env GEMINI_API_KEY overrides local BYOK key
    const resolvedEnv = resolveDecisionApiKey({ GEMINI_API_KEY: 'AIzaEnvOverrideKey9999' });
    assert.equal(resolvedEnv.source, 'env');
    assert.equal(resolvedEnv.apiKey, 'AIzaEnvOverrideKey9999');

    // Clearing local key works
    const cleared = updateDecisionSettings({ apiKey: null }, {});
    assert.equal(cleared.apiKeySource, 'none');
    assert.equal(cleared.apiKeyMasked, undefined);

    // Game repo studio.config.json is 100% untouched
    const repoCfgAfter = fs.readFileSync(path.join(gameDir, 'studio.config.json'), 'utf-8');
    assert.equal(repoCfgAfter, repoCfgBefore);
  } finally {
    if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
    else process.env.MISE_MAKER_CACHE = prevCache;
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test('decisionBaseline: tracks added/modified/deleted files without any .git folder and respects assetsIgnore', () => {
  const cacheDir = makeTempDir('mise-base-cache-');
  const gameDir = makeTempDir('mise-base-game-');
  const prevCache = process.env.MISE_MAKER_CACHE;
  process.env.MISE_MAKER_CACHE = cacheDir;
  try {
    const ctx = makeFakeCtx(gameDir);
    const cache = makeEmptyCache();
    fs.mkdirSync(path.join(gameDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'assets', 'raw_pack_junk'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'data', 'enemies.json'), '{"hp":10}');
    fs.writeFileSync(path.join(gameDir, 'src', 'player.ts'), 'export const speed = 1;\n');
    fs.writeFileSync(path.join(gameDir, 'assets', 'hero.png'), Buffer.from('png-a'));
    fs.writeFileSync(path.join(gameDir, 'assets', 'raw_pack_junk', 'ignored.png'), Buffer.from('skip'));

    assert.equal(fs.existsSync(path.join(gameDir, '.git')), false);

    // Before baseline: fallback window picks up recently written files
    const fallback = computeBaselineDelta(ctx, cache, {
      baseline: null,
      fallbackSinceMs: Date.now() - 60_000,
    });
    assert.equal(fallback.hasBaseline, false);
    assert.equal(fallback.reason, 'fallback_window');
    assert.ok(fallback.totalChangedFiles >= 3);
    assert.equal(
      fallback.groups.flatMap((g) => g.files).some((f) => f.path.includes('raw_pack_junk')),
      false
    );

    // Capture baseline
    const base = captureBaseline(ctx, cache, 'queue_cleared');
    assert.equal(readBaseline(gameDir)?.reason, 'queue_cleared');
    const cleanDelta = computeBaselineDelta(ctx, cache, { baseline: base });
    assert.equal(cleanDelta.hasBaseline, true);
    assert.equal(cleanDelta.totalChangedFiles, 0);

    // Mutate: modify data, delete src, add asset (plus ignored asset)
    fs.writeFileSync(path.join(gameDir, 'data', 'enemies.json'), '{"hp":25,"parryMs":180}');
    fs.unlinkSync(path.join(gameDir, 'src', 'player.ts'));
    fs.writeFileSync(path.join(gameDir, 'assets', 'boss.wav'), Buffer.from('wav-bytes'));
    fs.writeFileSync(path.join(gameDir, 'assets', 'raw_pack_junk', 'ignored2.png'), Buffer.from('skip2'));

    const delta = computeBaselineDelta(ctx, cache, { baseline: base });
    assert.equal(delta.totalChangedFiles, 3);
    const byPath = new Map(delta.groups.flatMap((g) => g.files).map((f) => [f.path, f.status]));
    assert.equal(byPath.get('data/enemies.json'), 'modified');
    assert.equal(byPath.get('src/player.ts'), 'deleted');
    assert.equal(byPath.get('assets/boss.wav'), 'added');
    assert.equal(byPath.has('assets/raw_pack_junk/ignored2.png'), false);
  } finally {
    if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
    else process.env.MISE_MAKER_CACHE = prevCache;
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test('GeminiDecisionsTransport: sends POST v1beta/decisions with x-goog-api-key and parses calibrated answers + errors', async () => {
  const seen: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const transport = new GeminiDecisionsTransport({
    apiKey: 'test-key-xyz',
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(url),
        headers: (init?.headers || {}) as Record<string, string>,
        body: JSON.parse(String(init?.body || '{}')) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({
          answers: {
            batch_scope: {
              type: 'score',
              score: 2.65,
              legend: { '0': 'Tiny', '1': 'Slice', '2': 'Multi', '3': 'Sweep' },
              probabilities: { '0': 0.0, '1': 0.02, '2': 0.31, '3': 0.67 },
              confidence: 0.89,
            },
            player_visible_change: { type: 'noul', noul: 0.96, confidence: 0.96 },
          },
          usage: {
            total_input_tokens: 1500,
            total_output_tokens: 0,
            total_tokens: 1500,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });

  const res = await transport.evaluate({
    model: 'gemini-decision-2',
    input: 'Test packet',
    questions: {
      batch_scope: { type: 'score', instructions: 'rate', criteria: ['0', '1', '2', '3'] },
      player_visible_change: { type: 'noul', instructions: 'visible?' },
    },
  });

  assert.equal(seen[0].url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
  assert.equal(seen[0].headers['x-goog-api-key'], 'test-key-xyz');
  assert.equal(seen[0].body.model, 'gemini-decision-2');
  assert.equal(res.usage.inputTokens, 1500);
  assert.equal(res.usage.outputTokens, 0);
  assert.ok(Math.abs(res.usage.estimatedUsd - 0.00015) < 1e-8);
  assert.equal(res.answers.batch_scope.type, 'score');

  const noKey = new GeminiDecisionsTransport({ apiKey: null });
  await assert.rejects(
    () =>
      noKey.evaluate({
        model: 'gemini-decision-2',
        input: 'x',
        questions: { q: { type: 'noul', instructions: 'y?' } },
      }),
    (err: unknown) => err instanceof DecisionClientError && err.code === 'missing_api_key'
  );
});

test('runDecisionTriage: ranks & folds conservatively, runs single-pass per-item open-note matching + checklist, and hits disk cache', async () => {
  const cacheDir = makeTempDir('mise-triage-cache-');
  const gameDir = makeTempDir('mise-triage-game-');
  const prevCache = process.env.MISE_MAKER_CACHE;
  process.env.MISE_MAKER_CACHE = cacheDir;
  try {
    const ctx = makeFakeCtx(gameDir);
    const cache = makeEmptyCache();
    fs.mkdirSync(path.join(gameDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'data', 'scenes'), { recursive: true });
    const base = captureBaseline(ctx, cache, 'manual_checkin');

    fs.writeFileSync(path.join(gameDir, 'data', 'scenes', 'alley.json'), '{"name":"Alley"}');
    fs.writeFileSync(path.join(gameDir, 'src', 'utils.ts'), 'export const helper = () => 1;\n');

    const delta = computeBaselineDelta(ctx, cache, { baseline: base });
    const requests: DecisionApiRequest[] = [];
    const mockTransport: DecisionTransport = {
      async evaluate(req: DecisionApiRequest): Promise<DecisionApiResponse> {
        requests.push(req);
        return {
          answers: {
            batch_scope: {
              type: 'score',
              score: 2.7,
              legend: { '0': 'Tiny', '1': 'Slice', '2': 'Multi', '3': 'Sweep' },
              probabilities: { '0': 0, '1': 0.01, '2': 0.28, '3': 0.71 },
              confidence: 0.91,
            },
            player_visible_change: { type: 'noul', noul: 0.95, confidence: 0.95 },
            needs_playtest_capture: { type: 'noul', noul: 0.88, confidence: 0.88 },
            needs_studio_sync: { type: 'noul', noul: 0.3, confidence: 0.7 },
            primary_focus: {
              type: 'choice',
              choice: 'levels',
              probabilities: { levels: 0.82, gameplay_code: 0.14, plumbing: 0.04 },
              confidence: 0.82,
            },
            group_G0_display: {
              type: 'choice',
              choice: 'spotlight',
              probabilities: { spotlight: 0.91, standard: 0.08, fold_plumbing: 0.01 },
              confidence: 0.91,
            },
            group_G1_display: {
              type: 'choice',
              choice: 'fold_plumbing',
              probabilities: { spotlight: 0.04, standard: 0.12, fold_plumbing: 0.84 },
              confidence: 0.84,
            },
            open_item_O0_addressed: { type: 'noul', noul: 0.89, confidence: 0.89 },
            open_item_O1_addressed: { type: 'noul', noul: 0.76, confidence: 0.8 },
          },
          usage: { inputTokens: 1400, outputTokens: 0, totalTokens: 1400, estimatedUsd: 0.00014 },
          latencyMs: 120,
        };
      },
    };

    const inputs = {
      baselineDelta: delta,
      openItems: [
        {
          uid: 'general_notes:note_1',
          section: 'general_notes',
          key: 'note_1',
          title: 'Alley lighting too dark',
          tabId: 'review',
          note: 'Fix alley scene lighting',
          latestReply: 'Please brighten the exit sign',
        },
        {
          uid: 'capture_annotation:shot.png::ann_1',
          section: 'capture_annotation',
          key: 'shot.png',
          title: 'Crop A: Alley contrast',
          tabId: 'captures',
          note: 'Check shadows',
          annotationId: 'ann_1',
        },
      ],
      activeTabs: [
        { id: 'levels', label: 'World & Scene' },
        { id: 'assets', label: 'Assets' },
      ],
      transport: mockTransport,
    };

    assert.equal(RUBRIC_VERSION, 'v2');
    const pkt = await buildChangeDecisionPacket(ctx, cache, { ...inputs, model: 'gemini-decision-2' });
    assert.ok(pkt.input.includes('[G0]'));
    assert.ok(pkt.input.includes('[O0]'));
    assert.ok(pkt.input.includes('latest reply: "Please brighten the exit sign"'));

    const res1 = await runDecisionTriage(ctx, cache, inputs);
    assert.equal(requests.length, 1, 'Expected single-pass batched call with per-open-item noul questions');
    assert.equal(res1.scope.level, 3);
    assert.equal(res1.scope.label, 'Sweeping overhaul');
    assert.equal(res1.primaryFocus.tabId, 'levels');
    assert.equal(res1.groupVerdicts[0].display, 'spotlight');
    assert.equal(res1.groupVerdicts[1].display, 'fold_plumbing');
    assert.equal(res1.noteMatches.length, 2);
    assert.equal(res1.noteMatches[0].itemUid, 'general_notes:note_1');
    assert.equal(res1.noteMatches[1].annotationId, 'ann_1');
    assert.ok((res1.checklist || []).length >= 2);
    assert.equal(res1.checklist?.[0].kind, 'reconcile');
    assert.equal(res1.usage.inputTokens, 1400);
    assert.equal(res1.usage.outputTokens, 0);

    // Second call with identical state hits cache without calling transport
    const res2 = await runDecisionTriage(ctx, cache, inputs);
    assert.equal(requests.length, 1);
    assert.equal(res2.fromCache, true);

    const overviewState = await getDecisionTriageOverviewState(ctx, cache, inputs);
    assert.equal(overviewState.stale, false);
    assert.equal(overviewState.result?.scope.label, 'Sweeping overhaul');
  } finally {
    if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
    else process.env.MISE_MAKER_CACHE = prevCache;
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test('decision pipeline fixes: root .cs, Unity .asset tuning, committed diff vs baseline.headSha, and rev-list commit window', async () => {
  const cacheDir = makeTempDir('mise-fixes-cache-');
  const gameDir = makeTempDir('mise-fixes-game-');
  const prevCache = process.env.MISE_MAKER_CACHE;
  process.env.MISE_MAKER_CACHE = cacheDir;
  try {
    // 1. Unity .asset classification under Assets/Data/
    const assetCls = classifyFileTarget('Assets/Data/VehicleHandlingConfig.asset');
    assert.equal(assetCls.bucket, 'data');
    assert.equal(assetCls.tabId, 'tuning');
    const sceneCls = classifyFileTarget('Assets/Scenes/MainTrack.unity');
    assert.equal(sceneCls.bucket, 'data');
    assert.equal(sceneCls.tabId, 'levels');

    // 2. Root-level .cs file & Unity Assets/Data + committed diff + rev-list
    const ctx = makeFakeCtx(gameDir);
    const cache = makeEmptyCache();
    fs.mkdirSync(path.join(gameDir, 'Assets', 'Data'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'Program.cs'), 'class Program { static int Speed = 10; }\n');
    fs.writeFileSync(path.join(gameDir, 'Assets', 'Data', 'Handling.asset'), 'maxSpeed: 20\n');

    execFileSync('git', ['init'], { cwd: gameDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gameDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gameDir, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: gameDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'initial'], { cwd: gameDir, stdio: 'ignore' });

    const base = captureBaseline(ctx, cache, 'manual_checkin');
    assert.ok(base.headSha && /^[0-9a-f]{7,40}$/i.test(base.headSha), 'Expected auto-resolved headSha');

    // Mutate and COMMIT cleanly (so plain `git diff` is empty!) + add an untracked text file
    fs.writeFileSync(path.join(gameDir, 'Program.cs'), 'class Program { static int Speed = 42; /* boosted */ }\n');
    fs.writeFileSync(path.join(gameDir, 'Assets', 'Data', 'Handling.asset'), 'maxSpeed: 55\nacceleration: 18\n');
    execFileSync('git', ['add', '.'], { cwd: gameDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'boost speed and handling'], { cwd: gameDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(gameDir, 'data', 'new_tuning.json'), '{"boostMultiplier": 1.8}');

    const delta = computeBaselineDelta(ctx, cache, { baseline: base, gitAvailable: true });
    const changedPaths = delta.groups.flatMap((g) => g.files).map((f) => f.path);
    assert.ok(changedPaths.includes('Program.cs'), 'Root-level Program.cs must be detected');
    assert.ok(changedPaths.includes('Assets/Data/Handling.asset'), 'Unity .asset must be detected');
    assert.ok(changedPaths.includes('data/new_tuning.json'));

    const recentCommits = await getRecentGitCommits(gameDir, 10, null, {
      assetsDir: 'assets',
      dataDir: 'data',
    });
    const pkt = await buildChangeDecisionPacket(ctx, cache, {
      baselineDelta: delta,
      recentCommits,
      openItems: [],
      activeTabs: [
        { id: 'tuning', label: 'Tuning' },
        { id: 'levels', label: 'World & Scene' },
      ],
      model: 'gemini-decision-2',
    });

    assert.ok(pkt.commits.some((c) => c.subject === 'boost speed and handling'), 'Commit must be kept via rev-list');
    assert.equal(
      pkt.commits.some((c) => c.subject === 'initial'),
      false,
      'Pre-baseline commit must be excluded via rev-list'
    );
    assert.ok(pkt.input.includes('static int Speed = 42'), 'Committed diff vs baseline.headSha must appear');
    assert.ok(pkt.input.includes('maxSpeed: 55'), 'Unity .asset diff must appear');
    assert.ok(pkt.input.includes('boostMultiplier'), 'Untracked added text file preview must appear');
  } finally {
    if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
    else process.env.MISE_MAKER_CACHE = prevCache;
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test('markLedgerItemAddressed accepts capture_annotation section alias', () => {
  const gameDir = makeTempDir('mise-ann-alias-');
  try {
    const ctx = makeFakeCtx(gameDir);
    const cache = makeEmptyCache();
    cache.ledger = defaultLedger();
    cache.ledger.capture_reviews['shot.png'] = {
      status: 'edit',
      tags: [],
      note: 'Check HUD',
      annotations: [
        {
          id: 'ann_1',
          label: 'A',
          crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
          category: 'UI / HUD',
          tags: [],
          note: 'Fix bar',
          status: 'open',
          updated_at: new Date().toISOString(),
        },
      ],
      updated_at: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(ctx.ledgerPath), { recursive: true });
    fs.writeFileSync(ctx.ledgerPath, JSON.stringify(cache.ledger, null, 2));

    const out = markLedgerItemAddressed(ctx, cache, {
      section: 'capture_annotation',
      key: 'shot.png',
      annotationId: 'ann_1',
      summary: 'Adjusted HUD bar alignment',
    });
    assert.equal(out.updated.section, 'capture_reviews');
    assert.equal(out.updated.annotationId, 'ann_1');
  } finally {
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test('cli: parses mise-maker triage flags', () => {
  const parsed = parseCliArgs(['triage', '--game-dir', '/tmp/my-game', '--replay', '10', '--json']);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.command, 'triage');
  assert.equal(parsed.replay, 10);
  assert.equal(parsed.json, true);
  assert.equal(parsed.explicitGameDir, path.resolve('/tmp/my-game'));

  const badReplay = parseCliArgs(['triage', '--replay', '0']);
  assert.ok(badReplay.error);
});

test('decisionBaseline: resolves real custom tab labels when provided and falls back to title-cased slug', () => {
  const cacheDir = makeTempDir('mise-custom-lbl-cache-');
  const gameDir = makeTempDir('mise-custom-lbl-game-');
  const prevCache = process.env.MISE_MAKER_CACHE;
  process.env.MISE_MAKER_CACHE = cacheDir;
  try {
    const ctx = makeFakeCtx(gameDir);
    const cache = makeEmptyCache();
    fs.mkdirSync(path.join(gameDir, '.mise-maker', 'tabs'), { recursive: true });
    const base = captureBaseline(ctx, cache, 'manual_checkin');
    fs.writeFileSync(path.join(gameDir, '.mise-maker', 'tabs', 'class-trees.tsx'), 'export default () => null;\n');
    fs.writeFileSync(path.join(gameDir, '.mise-maker', 'tabs', 'loot-roll.tsx'), 'export default () => null;\n');

    const delta = computeBaselineDelta(ctx, cache, {
      baseline: base,
      customTabLabels: { 'class-trees': 'Class Skill Trees' },
    });
    const labels = delta.groups.map((g) => g.label).sort();
    assert.deepEqual(labels, ['Class Skill Trees', 'Loot Roll']);
  } finally {
    if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
    else process.env.MISE_MAKER_CACHE = prevCache;
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test(
  'LIVE (opt-in MISE_LIVE_DECISION_TEST=1): Gemini Decision 2 probe + Dumpster Divers triage & cache hit',
  { skip: process.env.MISE_LIVE_DECISION_TEST !== '1' },
  async () => {
    const resolvedKey = resolveDecisionApiKey();
    assert.ok(resolvedKey.apiKey, 'Expected GEMINI_API_KEY or local BYOK key to be configured');
    const transport = new GeminiDecisionsTransport({ apiKey: resolvedKey.apiKey });

    const probe = await testDecisionConnection(transport, 'gemini-decision-2');
    assert.equal(probe.ok, true, probe.error);
    assert.equal(probe.usage?.outputTokens, 0);
    assert.ok((probe.sampleProb ?? 0) > 0.7, `Expected sampleProb > 0.7, got ${probe.sampleProb}`);

    const ddDir =
      process.env.MISE_LIVE_GAME_DIR ||
      path.join(os.homedir(), 'Documents', 'Programming', 'dumpster-divers');
    if (!fs.existsSync(path.join(ddDir, 'studio.config.json'))) return;

    const ddCtx = loadStudioContextForDir(ddDir, 4174);
    const ddCache: LedgerStateCache = {
      ledger: readLedgerSync(ddCtx.ledgerPath),
      items: [],
      waveformCache: new Map(),
      ignoredAssetCount: 0,
    };
    await rescanAssets(ddCtx, ddCache);
    const [changes, recentCommits, customTabsRes] = await Promise.all([
      getChangesSummary(ddCtx, ddCache),
      getRecentGitCommits(ddDir, 25, null, {
        assetsDir: ddCtx.config.assetsDir,
        dataDir: ddCtx.config.dataDir,
        stagingDir: ddCtx.config.stagingDir,
        assetsIgnore: ddCtx.config.assetsIgnore,
      }),
      listCustomTabs(ddCtx).catch(() => null),
    ]);
    const customTabLabels: Record<string, string> = {};
    const activeTabs = BUILTIN_TABS_META.filter(
      (m) => m.tier === 'core' || (ddCtx.config.tabs || []).includes(m.id)
    ).map((m) => ({ id: m.id, label: m.label }));
    for (const ct of customTabsRes?.tabs || []) {
      customTabLabels[ct.id] = ct.label;
      activeTabs.push({ id: ct.id, label: ct.label });
    }
    const since = buildSinceCheckInSummary(ddCtx, ddCache, changes, recentCommits, null, []);
    const studioDrift = detectStudioDrift(ddCtx, ddCache, {
      sinceCheckIn: since,
      recentCommits,
      hasCustomTabs: (customTabsRes?.tabs.length || 0) > 0,
    });
    const baselineDelta = computeBaselineDelta(ddCtx, ddCache, {
      gitAvailable: true,
      customTabLabels,
    });
    const openItems = buildInboxBuckets(ddCache.ledger, ddCache.items)
      .forAgent.slice(0, 15)
      .map((it) => ({
        uid: it.uid,
        section: it.section,
        key: it.key,
        title: it.title,
        tabId: it.tabId,
        note: it.note || '',
      }));

    const first = await runDecisionTriage(ddCtx, ddCache, {
      baselineDelta,
      recentCommits,
      studioDrift,
      openItems,
      activeTabs,
      transport,
      force: true,
    });
    assert.ok(first.scope.score > 1.5, `Expected scope.score > 1.5, got ${first.scope.score}`);
    assert.ok(
      first.signals.playerVisible.prob > 0.8,
      `Expected playerVisible > 0.8, got ${first.signals.playerVisible.prob}`
    );
    assert.equal(first.usage.outputTokens, 0);
    assert.equal(
      first.groupVerdicts.some((g) => g.label === 'Custom Tabs'),
      false,
      'Expected distinct real custom tab labels instead of generic "Custom Tabs"'
    );

    const second = await runDecisionTriage(ddCtx, ddCache, {
      baselineDelta,
      recentCommits,
      studioDrift,
      openItems,
      activeTabs,
      transport,
    });
    assert.equal(second.fromCache, true);
  }
);

test('scheduleAutoDecisionTriage: defers during active edits, coalesces agent_finished, and cancels cleanly when mode leaves auto', async () => {
  const cacheDir = makeTempDir('mise-dec-auto-cache-');
  const gameDir = makeTempDir('mise-dec-auto-game-');
  const prevCache = process.env.MISE_MAKER_CACHE;
  process.env.MISE_MAKER_CACHE = cacheDir;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let calls = 0;
  const mockTransport: DecisionTransport = {
    async evaluate(req: DecisionApiRequest): Promise<DecisionApiResponse> {
      calls += 1;
      const answers: DecisionApiResponse['answers'] = {};
      for (const id of Object.keys(req.questions)) {
        const q = req.questions[id];
        if (q.type === 'score') {
          answers[id] = {
            type: 'score',
            score: 1.0,
            confidence: 0.9,
            probabilities: { '0': 0.1, '1': 0.8, '2': 0.1, '3': 0 },
            legend: { '0': 'Tiny', '1': 'Focused', '2': 'Multi-system', '3': 'Overhaul' },
          };
        } else if (q.type === 'noul') {
          answers[id] = { type: 'noul', noul: 0.8, confidence: 0.8 };
        } else {
          const firstKey = Object.keys(q.criteria)[0] || 'standard';
          answers[id] = { type: 'choice', choice: firstKey, confidence: 0.9, probabilities: { [firstKey]: 0.9 } };
        }
      }
      return {
        answers,
        usage: { inputTokens: 100, outputTokens: 0, totalTokens: 100, estimatedUsd: 0.00001 },
        latencyMs: 5,
      };
    },
  };

  try {
    const ctx = makeFakeCtx(gameDir);
    const cache = makeEmptyCache();
    fs.writeFileSync(path.join(gameDir, 'data', 'hero.json'), JSON.stringify({ hp: 10 }));
    captureBaseline(ctx, cache, 'manual_checkin');
    fs.writeFileSync(path.join(gameDir, 'data', 'hero.json'), JSON.stringify({ hp: 20 }));

    updateDecisionSettings({ mode: 'auto', apiKey: 'AIzaAutoTestKey1234' }, {});

    const baselineDelta = computeBaselineDelta(ctx, cache, { gitAvailable: false });
    let fpSeq = 0;
    const resolveFor = (fpTag: string) => async () => ({
      baselineDelta,
      openItems: [],
      activeTabs: [{ id: 'tuning', label: 'Tuning' }],
      currentFingerprint: `${fpTag}-${fpSeq}`,
    });

    // 1. Active edits defer idle_settle: repeated recordDecisionEditActivity cancels pending timer
    const armed1 = scheduleAutoDecisionTriage(ctx, cache, resolveFor('idle'), {
      reason: 'idle_settle',
      idleSettleMs: 120,
      transport: mockTransport,
      env: {},
    });
    assert.equal(armed1, true);
    assert.equal(isAutoDecisionTriagePending(gameDir), true);

    await sleep(60);
    recordDecisionEditActivity(gameDir);
    assert.equal(isAutoDecisionTriagePending(gameDir), false);
    await sleep(100);
    assert.equal(calls, 0, 'Active editing must cancel and prevent mid-edit auto-triage calls');

    // Re-arm once editing stops; should fire after quiet settle window
    const armed2 = scheduleAutoDecisionTriage(ctx, cache, resolveFor('idle-done'), {
      reason: 'idle_settle',
      idleSettleMs: 120,
      transport: mockTransport,
      env: {},
    });
    assert.equal(armed2, true);
    await sleep(220);
    assert.equal(calls, 1, 'Auto-triage should fire once after edits settle');

    // 2. Rapid agent_finished signals coalesce into a single call
    fs.writeFileSync(path.join(gameDir, 'data', 'hero.json'), JSON.stringify({ hp: 30 }));
    const baselineDelta2 = computeBaselineDelta(ctx, cache, { gitAvailable: false });
    fpSeq += 1;
    const resolveFinish = async () => ({
      baselineDelta: baselineDelta2,
      openItems: [],
      activeTabs: [{ id: 'tuning', label: 'Tuning' }],
      currentFingerprint: `finish-${fpSeq}`,
    });
    scheduleAutoDecisionTriage(ctx, cache, resolveFinish, {
      reason: 'agent_finished',
      finishCoalesceMs: 80,
      transport: mockTransport,
      env: {},
    });
    scheduleAutoDecisionTriage(ctx, cache, resolveFinish, {
      reason: 'agent_finished',
      finishCoalesceMs: 80,
      transport: mockTransport,
      env: {},
    });
    await sleep(180);
    assert.equal(calls, 2, 'Rapid agent_finished signals should coalesce into one evaluation');

    // 3. Switching mode to manual cancels pending auto-triage
    fpSeq += 1;
    scheduleAutoDecisionTriage(ctx, cache, resolveFor('cancelled'), {
      reason: 'agent_finished',
      finishCoalesceMs: 80,
      transport: mockTransport,
      env: {},
    });
    assert.equal(isAutoDecisionTriagePending(gameDir), true);
    updateDecisionSettings({ mode: 'manual' }, {});
    cancelAutoDecisionTriage(gameDir);
    assert.equal(isAutoDecisionTriagePending(gameDir), false);
    await sleep(150);
    assert.equal(calls, 2, 'Cancelled / manual mode must not fire decision model');
  } finally {
    cancelAutoDecisionTriage(gameDir);
    if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
    else process.env.MISE_MAKER_CACHE = prevCache;
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});
