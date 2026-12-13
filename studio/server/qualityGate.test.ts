import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CORE_DEFAULT_TABS,
  ENGINE_PRESETS,
  FLAGSHIP_ENGINE_IDS,
  GENRE_PRESETS,
  getStackGuideFilename,
} from '../src/shared/projectPresets.ts';
import { buildInboxBuckets } from '../src/shared/reviewQueue.ts';
import type { AssetItem, ReviewLedger } from '../src/shared/types.ts';
import { deleteCaptureBundle, ingestPlaytestCapture, listRichCaptures } from './captures.ts';
import { runAllowlistedCommand } from './commands.ts';
import type { ResolvedStudioContext } from './config.ts';
import { markLedgerItemAddressed, readLedgerSync, rescanAssets, type LedgerStateCache } from './ledger.ts';

// Minimal valid 1x1 PNG
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

function makeTempCtx(extraCommands: Record<string, string[]> = {}): {
  dir: string;
  ctx: ResolvedStudioContext;
  cache: LedgerStateCache;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-qgate-'));
  fs.mkdirSync(path.join(dir, 'assets', 'textures'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', 'textures', 'hero.png'), Buffer.from(TINY_PNG_BASE64, 'base64'));
  const ledgerPath = path.join(dir, 'docs', 'review_ledger.json');
  const ctx: ResolvedStudioContext = {
    gameDir: dir,
    toolRoot: path.resolve(import.meta.dirname, '..', '..'),
    apiPort: 4174,
    assetsDir: path.join(dir, 'assets'),
    dataDir: path.join(dir, 'data'),
    capturesDir: path.join(dir, 'docs', 'captures'),
    ledgerPath,
    stagingDir: path.join(dir, 'assets', '_staging'),
    previewDir: path.join(dir, '.cache', 'previews'),
    rawDir: null,
    config: {
      project: 'qgate-test',
      title: 'QGate Test',
      genre: '2d-platformer',
      defaultLevel: 'stage_01',
      assetsDir: 'assets',
      dataDir: 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      bevyRemoteUrl: 'http://127.0.0.1:15702',
      tabs: [...CORE_DEFAULT_TABS],
      capture: { silentHotkey: 'Backslash', pauseHotkey: 'F10', autoFocusNew: true },
      dataFormat: 'json',
      commands: extraCommands,
      gameDir: dir,
    },
  };
  const cache: LedgerStateCache = {
    ledger: readLedgerSync(ledgerPath),
    items: [],
    waveformCache: new Map(),
  };
  return {
    dir,
    ctx,
    cache,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('GENRE_PRESETS default every new game to the 6 Core Workspaces (including World & Scene)', () => {
  assert.ok(CORE_DEFAULT_TABS.includes('levels'), 'World & Scene (levels) must be a Core Workspace');
  for (const preset of GENRE_PRESETS) {
    assert.deepEqual(
      preset.defaultTabs,
      CORE_DEFAULT_TABS,
      `Preset ${preset.id} should default to Core 6 only`
    );
  }
});

test('FLAGSHIP_ENGINE_IDS cover Web 2D/3D and Native stacks with bestFor hints and existing stack docs', () => {
  const toolRoot = path.resolve(import.meta.dirname, '..', '..');
  assert.deepEqual(FLAGSHIP_ENGINE_IDS, ['phaser', 'three', 'monogame', 'bevy', 'unity', 'custom']);
  for (const id of FLAGSHIP_ENGINE_IDS) {
    const preset = ENGINE_PRESETS[id];
    assert.ok(preset, `Missing ENGINE_PRESETS entry for ${id}`);
    assert.ok(preset.bestFor && preset.bestFor.trim().length > 0, `Expected bestFor hint for ${id}`);
    if (id !== 'custom') {
      const guide = getStackGuideFilename(id);
      assert.ok(guide, `Expected stackDoc for flagship engine ${id}`);
      assert.ok(
        fs.existsSync(path.join(toolRoot, 'docs', 'agent', guide)),
        `Expected docs/agent/${guide} to exist on disk`
      );
    }
  }
});

test('buildInboxBuckets separates Open for Agent vs Ready for Re-Verify across all sections including custom_reviews', () => {
  const ledger: ReviewLedger = {
    version: 1,
    updated_at: '2026-12-11T00:00:00Z',
    tool_feedback: '',
    general_feedback: '',
    assets: {
      'textures/hero.png': {
        status: 're-review',
        note: 'Clean silhouette',
        agent_fix: { summary: 'Tightened outline pixels', addressed_at: '2026-12-11T01:00:00Z' },
      },
    },
    animation_reviews: {},
    level_pins: [
      {
        id: 'pin_1',
        level: 'stage_01',
        room_id: 'courtyard',
        x: 10,
        y: 20,
        elevation: 0,
        status: 'open',
        category: 'layout',
        note: 'Platform too high',
        updated_at: '2026-12-11T00:00:00Z',
      },
    ],
    level_entity_reviews: {},
    level_general_feedback: {},
    combat_reviews: {},
    capture_reviews: {
      'shot_01.png': {
        status: 'edit',
        tags: [],
        note: '',
        updated_at: '2026-12-11T00:00:00Z',
        annotations: [
          {
            id: 'ann_addressed',
            label: '#1',
            crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
            category: 'collision',
            tags: ['clipping'],
            note: 'Feet clip ledge',
            status: 'open',
            updated_at: '2026-12-11T00:00:00Z',
            agent_fix: {
              summary: 'Inset ledge collider by 2px',
              verification_capture: 'shot_02.png',
              addressed_at: '2026-12-11T01:05:00Z',
            },
          },
          {
            id: 'ann_open',
            label: '#2',
            crop: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 },
            category: 'visual',
            tags: [],
            note: 'Torch flickers',
            status: 'open',
            updated_at: '2026-12-11T00:00:00Z',
          },
        ],
      },
    },
    data_reviews: {
      'movement.json': { status: 'edit', tags: [], note: 'Reduce jump gravity', updated_at: '' },
    },
    design_reviews: {},
    simulation_reviews: {},
    narrative_reviews: {},
    perf_reviews: {
      'hitch_frame_42': {
        status: 're-review',
        tags: ['gc-pause'],
        note: 'GC spike',
        updated_at: '',
        agent_fix: { summary: 'Pooled particle arrays', addressed_at: '2026-12-11T01:10:00Z' },
      },
    },
    custom_reviews: {
      'deck-curve': {
        ember_bolt: { status: 'edit', tags: [], note: 'Cost 2 -> 3', updated_at: '' },
        frost_wall: {
          status: 're-review',
          tags: [],
          note: 'HP too high',
          updated_at: '',
          agent_fix: { summary: 'Lowered shield HP from 14 to 10', addressed_at: '2026-12-11T01:12:00Z' },
        },
      },
    },
  };

  const items: AssetItem[] = [
    {
      key: 'textures/hero.png',
      rel: 'textures/hero.png',
      slot: 'asset',
      modality: 'visual',
      category: 'textures',
      status: 're-review',
      tags: [],
      note: 'Clean silhouette',
      target_tier: '',
      winner_candidate: null,
      previous_notes: [],
      updated_at: '',
      sha256: 'abc',
      git_changed: false,
      ref_count: 0,
      refs: [],
      warnings: [],
      raw_rel: null,
      meta: {},
    },
  ];

  const inbox = buildInboxBuckets(ledger, items);
  assert.equal(inbox.counts.reVerify, 4); // asset + ann_addressed + perf + custom frost_wall
  assert.equal(inbox.counts.forAgent, 4); // ann_open + movement.json + custom ember_bolt + pin_1
  assert.equal(inbox.counts.total, 8);
  assert.ok(inbox.reVerify.some((i) => i.section === 'custom_reviews' && i.key === 'frost_wall'));
  assert.ok(inbox.forAgent.some((i) => i.section === 'custom_reviews' && i.key === 'ember_bolt'));
  const addressedAnn = inbox.reVerify.find((i) => i.uid.includes('ann_addressed'));
  assert.equal(addressedAnn?.agentFix?.verification_capture, 'shot_02.png');
});

test('ingestPlaytestCapture persists inline & sidecar repro snapshots and cleans them on delete', () => {
  const env = makeTempCtx();
  try {
    // Small inline repro state
    const small = ingestPlaytestCapture(env.ctx, {
      pngBase64: TINY_PNG_BASE64,
      namePrefix: 'repro_small',
      meta: {
        level_id: 'stage_01',
        repro: {
          seed: 777,
          url_params: { seed: '777', x: '120', y: '84' },
          state: { hp: 80, grounded: true },
        },
      },
    });
    assert.equal(small.meta?.repro?.seed, 777);
    assert.deepEqual(small.meta?.repro?.state, { hp: 80, grounded: true });

    // Large repro state (>32 KB) spills into <stem>.repro.json sidecar and reloads via listRichCaptures
    const bigPayload = { entries: Array.from({ length: 1200 }, (_, i) => ({ id: i, v: 'x'.repeat(30) })) };
    const large = ingestPlaytestCapture(env.ctx, {
      pngBase64: TINY_PNG_BASE64,
      namePrefix: 'repro_large',
      meta: {
        level_id: 'stage_02',
        repro: { seed: 'big-seed', state: bigPayload },
      },
    });
    assert.ok(large.meta?.repro?.state_file?.endsWith('.repro.json'));
    const sidecarPath = path.join(env.ctx.capturesDir, large.session, large.meta!.repro!.state_file!);
    assert.equal(fs.existsSync(sidecarPath), true);

    const listed = listRichCaptures(env.ctx, readLedgerSync(env.ctx.ledgerPath));
    const foundLarge = listed.find((c) => c.rel === large.rel);
    assert.equal(foundLarge?.meta?.repro?.seed, 'big-seed');
    assert.equal((foundLarge?.meta?.repro?.state?.entries as unknown[]).length, 1200);

    // Deleting capture bundle removes sidecar .repro.json too
    deleteCaptureBundle(env.ctx, env.cache, large.rel);
    assert.equal(fs.existsSync(sidecarPath), false);
  } finally {
    env.cleanup();
  }
});

test('pure-Node rescanAssets, verify smoke command stamping, and verificationCapture warning', async () => {
  const env = makeTempCtx({
    verify: ['node', '-e', 'console.log("smoke-ok")'],
  });
  try {
    const scan = await rescanAssets(env.ctx, env.cache);
    assert.equal(scan.scanner, 'node-builtin');
    assert.equal(scan.items.length, 1);

    const vr = await runAllowlistedCommand(env.ctx, env.cache, 'verify', {});
    assert.equal(vr.ok, true);
    assert.match(vr.stdout, /smoke-ok/);

    const ledgerAfter = readLedgerSync(env.ctx.ledgerPath);
    assert.equal(ledgerAfter.last_verify?.ok, true);
    assert.match(ledgerAfter.last_verify?.summary || '', /smoke-ok/);

    // Marking addressed with a non-existent verificationCapture returns a clean warning (not a crash)
    env.cache.ledger.data_reviews['movement.json'] = {
      status: 'edit',
      tags: [],
      note: 'Tweak gravity',
      updated_at: new Date().toISOString(),
    };
    fs.writeFileSync(env.ctx.ledgerPath, JSON.stringify(env.cache.ledger, null, 2));

    const addressed = markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'data_reviews',
      key: 'movement.json',
      summary: 'Adjusted gravity to 1180',
      verificationCapture: 'missing_shot.png',
    });
    assert.equal(addressed.updated.status, 're-review');
    assert.match(String(addressed.updated.verification_capture_warning || ''), /missing_shot\.png/);
  } finally {
    env.cleanup();
  }
});
