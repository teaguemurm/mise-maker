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
import { formatCaptureStatus, formatReviewStatus } from '../src/shared/reviewLabels.ts';
import { buildInboxBuckets } from '../src/shared/reviewQueue.ts';
import type { AssetItem, ReviewLedger } from '../src/shared/types.ts';
import { deleteCaptureBundle, ingestPlaytestCapture, listRichCaptures } from './captures.ts';
import { runAllowlistedCommand } from './commands.ts';
import type { ResolvedStudioContext } from './config.ts';
import {
  addLedgerItemReply,
  buildOpenReviewQueue,
  deleteGeneralNote,
  deleteLedgerItemReply,
  detectBundledDeliveryHint,
  dismissLedgerQueueItem,
  markLedgerItemAddressed,
  readLedgerSync,
  rescanAssets,
  restoreCaptureState,
  restoreGeneralNoteState,
  updateAssetVerdict,
  updateCaptureReview,
  updateCustomSectionVerdict,
  updateQueuePreferences,
  updateSectionVerdict,
  upsertCaptureAnnotation,
  upsertGeneralNote,
  upsertLevelPin,
  writeLedgerAtomic,
  type LedgerStateCache,
} from './ledger.ts';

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
  assert.deepEqual(FLAGSHIP_ENGINE_IDS, ['phaser', 'three', 'monogame', 'bevy', 'unity', 'godot', 'custom']);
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
    general_notes: [],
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
      mtimeMs: 0,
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

test('captures support independent whole-frame + multi-crop tasks, exclude _archive/, and fix unreviewed-with-note addressing', () => {
  const env = makeTempCtx();
  try {
    const rel = '2026-12-13_20-24/shot_arena.png';
    const archivedRel = '_archive/2026-12-13_19-28/old_shot.png';

    // 1. Adding crop annotations must NOT mutate whole-screenshot status to 'edit'
    const c1 = upsertCaptureAnnotation(env.ctx, env.cache, {
      rel,
      annotation: { crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, category: 'collision', note: 'Barrel hitbox too low' },
    });
    const c2 = upsertCaptureAnnotation(env.ctx, env.cache, {
      rel,
      annotation: { crop: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, category: 'animation', note: 'Walk cycle slides' },
    });
    assert.equal(c2.ledger.capture_reviews[rel].status, 'unreviewed');

    // 2. Writing a whole-screenshot note promotes status -> edit AND emits 3 independent tasks
    updateCaptureReview(env.ctx, env.cache, { rel, note: 'Overall arena lighting is too dim' });
    assert.equal(env.cache.ledger.capture_reviews[rel].status, 'edit');

    // 3. Seed an archived capture with open feedback (must be excluded from active queues)
    const ledgerWithArchive = readLedgerSync(env.ctx.ledgerPath);
    ledgerWithArchive.capture_reviews[archivedRel] = {
      status: 'unreviewed',
      tags: [],
      note: 'Old pass feedback that was archived',
      annotations: [
        {
          id: 'arch_ann_1',
          label: '#1',
          crop: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 },
          category: 'visual',
          tags: [],
          note: 'Archived crop',
          status: 'open',
          updated_at: new Date().toISOString(),
        },
      ],
      updated_at: new Date().toISOString(),
    };
    writeLedgerAtomic(env.ctx.ledgerPath, ledgerWithArchive);

    const inbox = buildInboxBuckets(readLedgerSync(env.ctx.ledgerPath), []);
    assert.equal(inbox.counts.forAgent, 3, 'Expected 2 crops + 1 whole-screenshot task (archived excluded)');
    assert.equal(inbox.byTab.captures?.total, 3);
    assert.ok(!inbox.forAgent.some((i) => i.key.startsWith('_archive/')));

    const queue = buildOpenReviewQueue(readLedgerSync(env.ctx.ledgerPath), 'captures');
    assert.equal(queue.counts.capture_reviews, 3);
    assert.equal(queue.sections.capture_reviews?.length, 1);
    assert.equal(queue.sections.capture_reviews?.[0].whole_frame_open, true);
    assert.equal(queue.sections.capture_reviews?.[0].open_annotations.length, 2);

    // 4. Address crop #1 and whole-frame note independently; crop #2 remains in Agent Queue
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'capture_reviews',
      key: rel,
      annotationId: c1.annotation.id,
      summary: 'Lowered bullet raycast to hit barrels',
    });
    // Also test legacy unreviewed-with-note transitioning to re-review when addressed
    const l2 = readLedgerSync(env.ctx.ledgerPath);
    l2.capture_reviews[rel].status = 'unreviewed';
    writeLedgerAtomic(env.ctx.ledgerPath, l2);
    const wholeAddressed = markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'capture_reviews',
      key: rel,
      summary: 'Raised ambient fill lighting by 18%',
    });
    assert.equal(wholeAddressed.updated.status, 're-review');

    const inboxAfter = buildInboxBuckets(readLedgerSync(env.ctx.ledgerPath), []);
    assert.equal(inboxAfter.counts.reVerify, 2, 'Crop #1 + whole-screenshot task ready for sign-off');
    assert.equal(inboxAfter.counts.forAgent, 1, 'Crop #2 still queued for agent');

    // 5. Dismiss crop #2 directly from Agent Queue without affecting whole-screenshot entry
    dismissLedgerQueueItem(env.ctx, env.cache, {
      section: 'capture_annotation',
      key: rel,
      annotationId: c2.annotation.id,
    });
    const afterDismissCrop = buildInboxBuckets(readLedgerSync(env.ctx.ledgerPath), []);
    assert.equal(afterDismissCrop.counts.forAgent, 0);
    assert.equal(afterDismissCrop.counts.reVerify, 2);
  } finally {
    env.cleanup();
  }
});

test('general_notes first-class review loop and dismissLedgerQueueItem across sections', () => {
  const env = makeTempCtx();
  try {
    // 1. Create two general feedback notes
    const g1 = upsertGeneralNote(env.ctx, env.cache, {
      scope: 'game',
      category: 'Gameplay',
      note: 'Show extraction progress ring around the circle',
    });
    const g2 = upsertGeneralNote(env.ctx, env.cache, {
      scope: 'game',
      category: 'Game Feel',
      note: 'Add slight hit-stop on shotgun blasts',
    });

    const q1 = buildOpenReviewQueue(readLedgerSync(env.ctx.ledgerPath), 'general');
    assert.equal(q1.counts.general_notes, 2);
    assert.equal(q1.sections.general_notes?.length, 2);

    // 2. Guardrail: agent cannot self-approve a general note
    assert.throws(
      () =>
        markLedgerItemAddressed(env.ctx, env.cache, {
          section: 'general_notes',
          key: g1.note.id,
          summary: 'Done',
          status: 'approved',
        }),
      /Agents cannot approve/
    );

    // 3. Agent marks g1 addressed -> moves to Your Review, g2 stays in Agent Queue
    const addressed = markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'general_notes',
      key: g1.note.id,
      summary: 'Added radial shader fill and countdown timer to extraction zone.',
    });
    assert.equal(addressed.updated.status, 're-review');

    const inbox = buildInboxBuckets(readLedgerSync(env.ctx.ledgerPath), []);
    assert.equal(inbox.counts.reVerify, 1);
    assert.equal(inbox.counts.forAgent, 1);
    assert.equal(inbox.reVerify[0].section, 'general_notes');
    assert.equal(inbox.reVerify[0].taskBadge, 'Gameplay');

    // 4. Human approves g1 -> leaves queue; human dismisses g2 -> deleted
    upsertGeneralNote(env.ctx, env.cache, { id: g1.note.id, status: 'approved' });
    dismissLedgerQueueItem(env.ctx, env.cache, { section: 'general_notes', key: g2.note.id });

    const inboxClean = buildInboxBuckets(readLedgerSync(env.ctx.ledgerPath), []);
    assert.equal(inboxClean.counts.total, 0);

    // 5. Delete helper works cleanly on remaining approved history if requested
    deleteGeneralNote(env.ctx, env.cache, g1.note.id);
    assert.equal(readLedgerSync(env.ctx.ledgerPath).general_notes.length, 0);
  } finally {
    env.cleanup();
  }
});

test('capture triage uses Open/Resolved vocabulary and normalizes open/resolved aliases', () => {
  assert.equal(formatCaptureStatus('unreviewed'), 'Unreviewed');
  assert.equal(formatCaptureStatus('edit'), 'Open');
  assert.equal(formatCaptureStatus('redo'), 'Open');
  assert.equal(formatCaptureStatus('open'), 'Open');
  assert.equal(formatCaptureStatus('re-review'), 'Ready to verify');
  assert.equal(formatCaptureStatus('approved'), 'Resolved');
  assert.equal(formatCaptureStatus('resolved'), 'Resolved');
  assert.equal(formatCaptureStatus('deferred'), 'Unreviewed');
  assert.equal(formatReviewStatus('redo'), 'Replace');

  const env = makeTempCtx();
  try {
    const rel = '2026-12-14_19-39/shot_ui.png';
    updateCaptureReview(env.ctx, env.cache, { rel, status: 'open', note: 'Reload ring has duplicate bar' });
    assert.equal(env.cache.ledger.capture_reviews[rel].status, 'edit');

    const inbox = buildInboxBuckets(readLedgerSync(env.ctx.ledgerPath), []);
    assert.equal(inbox.forAgent.length, 1);
    assert.equal(inbox.forAgent[0].section, 'capture_reviews');
    assert.equal(inbox.forAgent[0].status, 'open');

    updateCaptureReview(env.ctx, env.cache, { rel, status: 'resolved' });
    assert.equal(env.cache.ledger.capture_reviews[rel].status, 'approved');
    const afterResolve = buildInboxBuckets(readLedgerSync(env.ctx.ledgerPath), []);
    assert.equal(afterResolve.counts.total, 0);
  } finally {
    env.cleanup();
  }
});

test('re-opening captures and approving general notes preserves previous_agent_fixes, replies, commits, and Undo restore', () => {
  const env = makeTempCtx();
  try {
    const rel = '2026-12-14_20-00/shot_reopen.png';
    updateCaptureReview(env.ctx, env.cache, { rel, note: 'Remove extra reload bar' });
    const c1 = upsertCaptureAnnotation(env.ctx, env.cache, {
      rel,
      annotation: { crop: { x: 0.3, y: 0.3, w: 0.2, h: 0.2 }, category: 'ui', note: 'Align radial ring' },
    });

    // Agent addresses both whole-frame and crop
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'capture_reviews',
      key: rel,
      summary: 'Removed secondary reload bar.',
    });
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'capture_reviews',
      key: rel,
      annotationId: c1.annotation.id,
      summary: 'Offset radial ring by +6px.',
    });

    const preReopenWhole = structuredClone(readLedgerSync(env.ctx.ledgerPath).capture_reviews[rel]);
    const preReopenCrop = structuredClone(preReopenWhole.annotations[0]);

    // Human re-opens whole-frame and crop -> active agent_fix archived into previous_agent_fixes
    updateCaptureReview(env.ctx, env.cache, { rel, status: 'edit' });
    upsertCaptureAnnotation(env.ctx, env.cache, {
      rel,
      annotation: { ...preReopenCrop, status: 'open' },
      clearAgentFix: true,
    });

    const afterReopen = readLedgerSync(env.ctx.ledgerPath).capture_reviews[rel];
    assert.equal(afterReopen.status, 'edit');
    assert.equal(afterReopen.agent_fix, undefined);
    assert.equal(afterReopen.previous_agent_fixes?.length, 1);
    assert.equal(afterReopen.previous_agent_fixes?.[0].summary, 'Removed secondary reload bar.');
    assert.equal(afterReopen.annotations[0].agent_fix, undefined);
    assert.equal(afterReopen.annotations[0].previous_agent_fixes?.length, 1);
    assert.equal(afterReopen.annotations[0].previous_agent_fixes?.[0].summary, 'Offset radial ring by +6px.');

    // Open review queue surfaces previous_agent_fixes for agent context
    const queue = buildOpenReviewQueue(readLedgerSync(env.ctx.ledgerPath), 'captures');
    assert.equal(queue.sections.capture_reviews?.[0].previous_agent_fixes?.[0].summary, 'Removed secondary reload bar.');

    // Undo restores exact Ready-to-verify state for both whole-frame and crop
    restoreCaptureState(env.ctx, env.cache, {
      rel,
      whole: {
        status: preReopenWhole.status,
        tags: preReopenWhole.tags,
        note: preReopenWhole.note,
        agent_fix: preReopenWhole.agent_fix ?? null,
        previous_agent_fixes: preReopenWhole.previous_agent_fixes || [],
      },
    });
    restoreCaptureState(env.ctx, env.cache, {
      rel,
      annotationId: c1.annotation.id,
      annotation: {
        status: preReopenCrop.status,
        note: preReopenCrop.note,
        tags: preReopenCrop.tags,
        category: preReopenCrop.category,
        agent_fix: preReopenCrop.agent_fix ?? null,
        previous_agent_fixes: preReopenCrop.previous_agent_fixes || [],
      },
    });
    const restored = readLedgerSync(env.ctx.ledgerPath).capture_reviews[rel];
    assert.equal(restored.status, 're-review');
    assert.equal(restored.agent_fix?.summary, 'Removed secondary reload bar.');
    assert.equal(restored.previous_agent_fixes, undefined);
    assert.equal(restored.annotations[0].agent_fix?.summary, 'Offset radial ring by +6px.');

    // General note: approve preserves previous_agent_fixes & commit, replyText re-opens with thread, restore undoes
    const created = upsertGeneralNote(env.ctx, env.cache, {
      scope: 'game',
      category: 'Gameplay',
      note: 'Add solo pause menu',
    });
    const fakeCommit = { sha: '9e4c11a000000000', shortSha: '9e4c11a', subject: 'feat: solo pause menu' };
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'general_notes',
      key: created.note.id,
      summary: 'Added Escape/P solo pause modal.',
      resolvedCommit: fakeCommit,
    });
    const approved = upsertGeneralNote(env.ctx, env.cache, { id: created.note.id, status: 'approved' });
    assert.equal(approved.note.status, 'approved');
    assert.equal(approved.note.previous_agent_fixes?.length, 1);
    assert.equal(approved.note.previous_agent_fixes?.[0].summary, 'Added Escape/P solo pause modal.');
    assert.equal(approved.note.commit?.shortSha, '9e4c11a');
    assert.ok(approved.note.approved_at);

    const snapBeforeReply = structuredClone(approved.note);
    const replied = upsertGeneralNote(env.ctx, env.cache, {
      id: created.note.id,
      replyText: 'Also add sensitivity slider inside pause menu.',
    });
    assert.equal(replied.note.status, 'open');
    assert.equal(replied.note.replies?.length, 1);
    assert.equal(replied.note.replies?.[0].text, 'Also add sensitivity slider inside pause menu.');
    assert.equal(replied.note.previous_agent_fixes?.length, 1);

    const undone = restoreGeneralNoteState(env.ctx, env.cache, {
      id: created.note.id,
      snapshot: snapBeforeReply,
    });
    assert.equal(undone.note.status, 'approved');
    assert.equal(undone.note.replies, undefined);
    assert.equal(undone.note.previous_agent_fixes?.length, 1);

    // Agent delivery note: created directly in re-review with source='agent', preserved across approve & reopen
    const delivery = markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'general_notes',
      note: 'Upgraded Three.js PBR pipeline and rain puddles',
      category: 'Visual',
      summary: 'Added EffectComposer GTAO, selective HDR bloom, and planar Reflector puddles.',
      verificationCapture: rel,
      resolvedCommit: fakeCommit,
    });
    assert.equal(delivery.updated.created, true);
    assert.equal(delivery.updated.source, 'agent');
    assert.equal(delivery.updated.status, 're-review');
    const deliveryId = String(delivery.updated.key);
    const inboxWithDelivery = buildInboxBuckets(readLedgerSync(env.ctx.ledgerPath), []);
    const deliveryInboxItem = inboxWithDelivery.reVerify.find((it) => it.key === deliveryId);
    assert.ok(deliveryInboxItem);
    assert.equal(deliveryInboxItem.sectionLabel, 'Agent Delivery');
    assert.equal(deliveryInboxItem.agentFix?.verification_capture, rel);

    // Reject agent self-approval even on delivery creation
    assert.throws(
      () =>
        markLedgerItemAddressed(env.ctx, env.cache, {
          section: 'general_notes',
          note: 'Try self approve',
          summary: 'nope',
          status: 'approved',
        }),
      /cannot approve/i
    );

    // Approve then re-open delivery: source='agent' & previous_agent_fixes stay intact
    const approvedDelivery = upsertGeneralNote(env.ctx, env.cache, { id: deliveryId, status: 'approved' });
    assert.equal(approvedDelivery.note.source, 'agent');
    assert.equal(approvedDelivery.note.previous_agent_fixes?.[0].verification_capture, rel);
    const reopenedDelivery = upsertGeneralNote(env.ctx, env.cache, {
      id: deliveryId,
      replyText: 'Puddle reflections drop FPS on Medium preset',
    });
    assert.equal(reopenedDelivery.note.source, 'agent');
    assert.equal(reopenedDelivery.note.status, 'open');
    assert.equal(reopenedDelivery.note.previous_agent_fixes?.length, 1);

    // Queue preferences: playtest_after_fixes omitted when false, exposed when true
    assert.equal(buildOpenReviewQueue(readLedgerSync(env.ctx.ledgerPath)).queue_preferences, undefined);
    updateQueuePreferences(env.ctx, env.cache, { playtest_after_fixes: true });
    assert.equal(readLedgerSync(env.ctx.ledgerPath).queue_preferences?.playtest_after_fixes, true);
    assert.equal(
      buildOpenReviewQueue(readLedgerSync(env.ctx.ledgerPath)).queue_preferences?.playtest_after_fixes,
      true
    );
    updateQueuePreferences(env.ctx, env.cache, { playtest_after_fixes: false });
    assert.equal(readLedgerSync(env.ctx.ledgerPath).queue_preferences, undefined);
  } finally {
    env.cleanup();
  }
});

test('proactive domain-native routing, verifyHint persistence, and bundled delivery granularity hints', () => {
  const env = makeTempCtx();
  try {
    // Seed a real data file and custom tab on disk
    fs.writeFileSync(
      path.join(env.ctx.dataDir, 'weapons.json'),
      JSON.stringify({ weapons: [{ id: 'greatsword', damage: 28 }] }, null, 2),
      'utf-8'
    );
    fs.mkdirSync(path.join(env.ctx.gameDir, '.mise-maker', 'tabs'), { recursive: true });
    fs.writeFileSync(
      path.join(env.ctx.gameDir, '.mise-maker', 'tabs', 'deck-curve.tsx'),
      'export default function Tab() { return null; }\n',
      'utf-8'
    );

    // 1. Proactive data_reviews upsert normalizes optional data/ prefix, validates file existence, and preserves source='agent'
    const dataDelivery = markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'data_reviews',
      key: 'data/weapons.json::greatsword',
      summary: 'Increased greatsword base damage from 24 to 28.',
      verifyHint: 'Land a heavy slash on a dummy in Courtyard and confirm 28 damage.',
    });
    assert.equal(dataDelivery.updated.created, true);
    assert.equal(dataDelivery.updated.source, 'agent');
    assert.equal(dataDelivery.updated.key, 'weapons.json::greatsword');
    assert.equal(dataDelivery.updated.status, 're-review');
    const savedDataEntry = readLedgerSync(env.ctx.ledgerPath).data_reviews['weapons.json::greatsword'];
    assert.equal(savedDataEntry.source, 'agent');
    assert.equal(
      savedDataEntry.agent_fix?.verify_hint,
      'Land a heavy slash on a dummy in Courtyard and confirm 28 damage.'
    );

    // Approving then re-opening preserves source='agent' and archives verify_hint
    updateSectionVerdict(env.ctx, env.cache, 'data_reviews', {
      key: 'weapons.json::greatsword',
      status: 'approved',
    });
    const approvedDataEntry = readLedgerSync(env.ctx.ledgerPath).data_reviews['weapons.json::greatsword'];
    assert.equal(approvedDataEntry.source, 'agent');
    assert.equal(
      approvedDataEntry.previous_agent_fixes?.[0]?.verify_hint,
      'Land a heavy slash on a dummy in Courtyard and confirm 28 damage.'
    );

    // Typo safety: nonexistent data file still throws 404
    assert.throws(
      () =>
        markLedgerItemAddressed(env.ctx, env.cache, {
          section: 'data_reviews',
          key: 'nonexistent_typo.json',
          summary: 'Oops typo',
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 404
    );

    // 2. Proactive level_entity_reviews validates '::' structure
    assert.throws(
      () =>
        markLedgerItemAddressed(env.ctx, env.cache, {
          section: 'level_entity_reviews',
          key: 'courtyard_no_separator',
          summary: 'Malformed entity key',
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 400
    );
    const entityDelivery = markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'level_entity_reviews',
      key: 'courtyard::spawn::ambush_1',
      summary: 'Added ambush archer spawn behind north archway.',
      verifyHint: 'Enter north courtyard gate and check archer sightline.',
    });
    assert.equal(entityDelivery.updated.created, true);
    assert.equal(entityDelivery.updated.source, 'agent');

    // 3. Proactive custom_reviews checks tab exists on disk/ledger and preserves source='agent'
    assert.throws(
      () =>
        markLedgerItemAddressed(env.ctx, env.cache, {
          section: 'custom_reviews',
          tabId: 'missing-tab',
          key: 'card_1',
          summary: 'Should fail',
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 404
    );
    const customDelivery = markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'custom_reviews',
      tabId: 'deck-curve',
      key: 'fireball',
      summary: 'Lowered Fireball cost from 4 to 3 mana.',
    });
    assert.equal(customDelivery.updated.created, true);
    assert.equal(customDelivery.updated.source, 'agent');
    updateCustomSectionVerdict(env.ctx, env.cache, 'deck-curve', { key: 'fireball', status: 'approved' });
    assert.equal(readLedgerSync(env.ctx.ledgerPath).custom_reviews['deck-curve'].fireball.source, 'agent');

    // 4. Hard guardrail: agents still cannot approve on proactive upserts
    assert.throws(
      () =>
        markLedgerItemAddressed(env.ctx, env.cache, {
          section: 'data_reviews',
          key: 'weapons.json',
          summary: 'Attempt self-approve',
          status: 'approved',
        }),
      /cannot approve/i
    );

    // 5. Soft granularity hint triggers on bundled multi-item notes, stays quiet on atomic notes
    assert.equal(
      detectBundledDeliveryHint(
        'Hit-stop freeze on melee crit',
        'Added 45ms hit-stop and gold spark burst on 3rd-hit critical strike.'
      ),
      undefined
    );
    assert.ok(
      detectBundledDeliveryHint(
        'Session updates',
        '- Added hit-stop VFX\n- Retuned dodge roll speed\n- Fixed pause menu focus'
      )?.includes('bulleted')
    );
    assert.ok(
      detectBundledDeliveryHint(
        'Balance & art pass',
        'Updated data/weapons.json damage values and replaced assets/sfx/swing.wav with sharper steel clang.'
      )?.includes('data_reviews')
    );
    const bundled = markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'general_notes',
      note: 'Combat + UI + audio pass',
      category: 'Gameplay',
      summary: '1. Added parry window flash\n2. Reworked stamina HUD bar\n3. Fixed slope sliding bug',
    });
    assert.equal(bundled.updated.created, true);
    assert.ok(typeof bundled.updated.granularity_hint === 'string');
  } finally {
    env.cleanup();
  }
});

test('universal threaded replies, reopen with agent_fix archive, delete, and Undo restore across all sections', () => {
  const env = makeTempCtx();
  try {
    // 1. Seed assets, data_reviews, custom_reviews, capture_reviews, capture_annotation, level_pins, general_notes
    fs.writeFileSync(path.join(env.ctx.dataDir, 'enemies.json'), JSON.stringify({ enemies: [] }), 'utf-8');
    fs.mkdirSync(path.join(env.ctx.gameDir, '.mise-maker', 'tabs'), { recursive: true });
    fs.writeFileSync(
      path.join(env.ctx.gameDir, '.mise-maker', 'tabs', 'loot.tsx'),
      'export default function Loot() { return null; }\n',
      'utf-8'
    );
    updateAssetVerdict(env.ctx, env.cache, { key: 'assets/hero.png', status: 'edit', note: 'Brighten cape' });
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'assets',
      key: 'assets/hero.png',
      summary: 'Brightened cape highlights by +15%',
    });

    updateSectionVerdict(env.ctx, env.cache, 'data_reviews', {
      key: 'enemies.json::warden',
      status: 'edit',
      note: 'Slow phase 2 windup',
    });
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'data_reviews',
      key: 'enemies.json::warden',
      summary: 'Raised windup from 0.3s to 0.45s',
    });

    updateCustomSectionVerdict(env.ctx, env.cache, 'loot', {
      key: 'drop_table',
      status: 'edit',
      note: 'Too many potions',
    });
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'custom_reviews',
      tabId: 'loot',
      key: 'drop_table',
      summary: 'Reduced potion weight from 40 to 25',
    });

    const rel = '2026-12-20_12-00/reply_test.png';
    updateCaptureReview(env.ctx, env.cache, { rel, status: 'edit', note: 'Whole frame looks dim' });
    const { annotation } = upsertCaptureAnnotation(env.ctx, env.cache, {
      rel,
      annotation: { crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, category: 'ui', note: 'HUD overlaps' },
    });
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'capture_reviews',
      key: rel,
      summary: 'Boosted ambient exposure',
    });
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'capture_reviews',
      key: rel,
      annotationId: annotation.id,
      summary: 'Shifted HUD 12px down',
    });

    const pinLedger = upsertLevelPin(env.ctx, env.cache, {
      level: 'stage_01',
      room_id: 'courtyard',
      x: 10,
      y: 20,
      note: 'Torch floats',
    });
    const pinId = pinLedger.level_pins[0].id;
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'level_pins',
      key: pinId,
      summary: 'Grounded torch on wall bracket',
    });

    const { note: gnote } = upsertGeneralNote(env.ctx, env.cache, {
      scope: 'game',
      category: 'Audio',
      note: 'Footsteps too loud',
      status: 'open',
    });
    markLedgerItemAddressed(env.ctx, env.cache, {
      section: 'general_notes',
      key: gnote.id,
      summary: 'Lowered footstep bus by -4dB',
    });

    // 2. Reply & Send Back on every section archives agent_fix -> previous_agent_fixes and moves back to open/edit
    const targets = [
      { section: 'assets', key: 'assets/hero.png', expectedStatus: 'edit' },
      { section: 'data_reviews', key: 'enemies.json::warden', expectedStatus: 'edit' },
      { section: 'custom_reviews', key: 'drop_table', customTabId: 'loot', expectedStatus: 'edit' },
      { section: 'capture_reviews', key: rel, expectedStatus: 'edit' },
      { section: 'capture_annotation', key: rel, annotationId: annotation.id, expectedStatus: 'open' },
      { section: 'level_pins', key: pinId, expectedStatus: 'open' },
      { section: 'general_notes', key: gnote.id, expectedStatus: 'open' },
    ];

    for (const t of targets) {
      const res = addLedgerItemReply(env.ctx, env.cache, {
        section: t.section,
        key: t.key,
        ...(t.annotationId ? { annotationId: t.annotationId } : {}),
        ...(t.customTabId ? { customTabId: t.customTabId } : {}),
        text: `Follow-up for ${t.section}`,
        reopen: true,
      });
      assert.equal(res.hadAgentFix, true, `Expected hadAgentFix on ${t.section}`);
      assert.ok(res.reply.id.startsWith('rep_'));

      // Verify Undo restores re-review + pops agent_fix back
      const undone = deleteLedgerItemReply(env.ctx, env.cache, {
        section: t.section,
        key: t.key,
        replyId: res.reply.id,
        ...(t.annotationId ? { annotationId: t.annotationId } : {}),
        ...(t.customTabId ? { customTabId: t.customTabId } : {}),
        restoreReReview: true,
        previousStatus: res.previousStatus,
      });
      assert.equal(undone.removedReply?.id, res.reply.id);

      // Re-apply Reply & Send Back so we can inspect queue + comment-only add/delete
      addLedgerItemReply(env.ctx, env.cache, {
        section: t.section,
        key: t.key,
        ...(t.annotationId ? { annotationId: t.annotationId } : {}),
        ...(t.customTabId ? { customTabId: t.customTabId } : {}),
        text: `Still needs tweak on ${t.section}`,
        reopen: true,
      });
    }

    // 3. Comment-only (reopen: false) preserves status and appears in open queue
    const extraComment = addLedgerItemReply(env.ctx, env.cache, {
      section: 'data_reviews',
      key: 'enemies.json::warden',
      text: 'Maybe try 0.55s instead',
      reopen: false,
    });
    assert.equal(extraComment.previousStatus, 'edit');

    const queue = buildOpenReviewQueue(readLedgerSync(env.ctx.ledgerPath));
    assert.equal(queue.sections.assets?.[0].replies?.[0].text, 'Still needs tweak on assets');
    assert.equal(queue.sections.assets?.[0].previous_agent_fixes?.length, 1);
    assert.equal(queue.sections.data_reviews?.['enemies.json::warden'].replies?.length, 2);
    assert.equal(queue.sections.custom_reviews?.loot?.drop_table.replies?.length, 1);
    assert.equal(queue.sections.capture_reviews?.[0].replies?.length, 1);
    assert.equal(queue.sections.capture_reviews?.[0].open_annotations[0].replies?.length, 1);
    assert.equal(queue.sections.level_pins?.[0].replies?.length, 1);
    assert.equal(queue.sections.general_notes?.[0].replies?.length, 1);

    // 4. Subsequent note/status edit preserves replies[]
    updateSectionVerdict(env.ctx, env.cache, 'data_reviews', {
      key: 'enemies.json::warden',
      note: 'Updated note text',
    });
    assert.equal(
      readLedgerSync(env.ctx.ledgerPath).data_reviews['enemies.json::warden'].replies?.length,
      2
    );

    // 5. Deleting a single comment removes only that comment and leaves the rest intact
    const delOut = deleteLedgerItemReply(env.ctx, env.cache, {
      section: 'data_reviews',
      key: 'enemies.json::warden',
      replyId: extraComment.reply.id,
    });
    assert.equal(delOut.removedReply?.text, 'Maybe try 0.55s instead');
    assert.equal(
      readLedgerSync(env.ctx.ledgerPath).data_reviews['enemies.json::warden'].replies?.length,
      1
    );
  } finally {
    env.cleanup();
  }
});

test('FeedbackIntent implement vs discuss persists sparsely, survives undo/restore, and drives queue discussCount', () => {
  const env = makeTempCtx();
  try {
    // 1. Default general note omits `intent` key entirely
    const implNote = upsertGeneralNote(env.ctx, env.cache, {
      scope: 'game',
      category: 'Gameplay',
      note: 'Increase jump buffer by 20ms',
      intent: 'implement',
    });
    assert.equal('intent' in implNote.note, false);

    // 2. Discuss general note persists `intent: 'discuss'`
    const discussNote = upsertGeneralNote(env.ctx, env.cache, {
      scope: 'game',
      category: 'Gameplay',
      note: 'Should combo recovery allow dodge-cancels?',
      intent: 'discuss',
    });
    assert.equal(discussNote.note.intent, 'discuss');

    // Editing note text without passing intent preserves `discuss`
    const editedDiscuss = upsertGeneralNote(env.ctx, env.cache, {
      id: discussNote.note.id,
      note: 'Should combo recovery allow dodge-cancels or parry-cancels?',
    });
    assert.equal(editedDiscuss.note.intent, 'discuss');

    // 3. Whole-capture & capture annotation discuss intent
    const cap = ingestPlaytestCapture(env.ctx, {
      pngBase64: TINY_PNG_BASE64,
      namePrefix: 'intent_cap',
    });
    const rel = cap.rel;

    updateCaptureReview(env.ctx, env.cache, {
      rel,
      status: 'edit',
      note: 'Lighting feels flat — warm bounce vs stronger rim?',
      intent: 'discuss',
    });
    const { annotation } = upsertCaptureAnnotation(env.ctx, env.cache, {
      rel,
      annotation: {
        crop: { x: 0.1, y: 0.2, w: 0.3, h: 0.3 },
        category: 'ui',
        note: 'Stamina bar placement options?',
        intent: 'discuss',
      },
    });
    assert.equal(annotation.intent, 'discuss');

    // Queue reports discussCount = 3 (1 general note + 1 whole capture + 1 annotation)
    const queue = buildOpenReviewQueue(readLedgerSync(env.ctx.ledgerPath));
    assert.equal(queue.discussCount, 3);
    assert.equal(queue.sections.capture_reviews?.[0].intent, 'discuss');
    assert.equal(queue.sections.capture_reviews?.[0].open_annotations[0].intent, 'discuss');

    // 4. Flipping back to implement clears `intent` sparsely
    const flippedNote = upsertGeneralNote(env.ctx, env.cache, {
      id: discussNote.note.id,
      intent: 'implement',
    });
    assert.equal('intent' in flippedNote.note, false);

    updateCaptureReview(env.ctx, env.cache, { rel, intent: 'implement' });
    const flippedAnn = upsertCaptureAnnotation(env.ctx, env.cache, {
      rel,
      annotation: { id: annotation.id, crop: annotation.crop, intent: 'implement' },
    });
    assert.equal('intent' in flippedAnn.annotation, false);

    const afterClear = buildOpenReviewQueue(readLedgerSync(env.ctx.ledgerPath));
    assert.equal(afterClear.discussCount, undefined);
    assert.equal('intent' in (afterClear.sections.capture_reviews?.[0] || {}), false);

    // 5. restoreCaptureState restores `intent: 'discuss'` on both whole capture and annotation
    restoreCaptureState(env.ctx, env.cache, {
      rel,
      whole: { status: 'edit', note: 'Lighting feels flat', intent: 'discuss' },
    });
    restoreCaptureState(env.ctx, env.cache, {
      rel,
      annotationId: annotation.id,
      annotation: { status: 'open', note: 'Stamina bar placement options?', intent: 'discuss' },
    });
    const restoredLedger = readLedgerSync(env.ctx.ledgerPath);
    assert.equal(restoredLedger.capture_reviews[rel].intent, 'discuss');
    assert.equal(restoredLedger.capture_reviews[rel].annotations[0].intent, 'discuss');

    // Clearing whole-capture back to unreviewed empty note drops `intent`
    updateCaptureReview(env.ctx, env.cache, {
      rel,
      status: 'unreviewed',
      note: '',
      tags: [],
    });
    const clearedWhole = readLedgerSync(env.ctx.ledgerPath).capture_reviews[rel];
    assert.equal('intent' in clearedWhole, false);
  } finally {
    env.cleanup();
  }
});
