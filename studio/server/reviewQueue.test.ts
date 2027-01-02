import assert from 'node:assert/strict';
import test from 'node:test';
import { buildInboxBuckets, buildResolvedReviews } from '../src/shared/reviewQueue.ts';
import type { AssetItem, ReviewLedger } from '../src/shared/types.ts';

function emptyLedger(): ReviewLedger {
  return {
    version: 1,
    updated_at: '2026-12-18T09:00:00.000Z',
    tool_feedback: '',
    general_feedback: '',
    general_notes: [],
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
}

function makeAsset(overrides: Partial<AssetItem> & { key: string }): AssetItem {
  return {
    key: overrides.key,
    rel: overrides.rel ?? overrides.key,
    slot: overrides.slot ?? overrides.key,
    modality: overrides.modality ?? 'visual',
    category: overrides.category ?? 'textures',
    status: overrides.status ?? 'unreviewed',
    tags: overrides.tags ?? [],
    note: overrides.note ?? '',
    target_tier: overrides.target_tier ?? '',
    winner_candidate: overrides.winner_candidate ?? null,
    previous_notes: overrides.previous_notes ?? [],
    updated_at: overrides.updated_at ?? '2026-12-18T09:00:00.000Z',
    mtimeMs: overrides.mtimeMs ?? 0,
    sha256: overrides.sha256 ?? 'abc',
    git_changed: overrides.git_changed ?? false,
    ref_count: overrides.ref_count ?? 1,
    refs: overrides.refs ?? [],
    warnings: overrides.warnings ?? [],
    raw_rel: overrides.raw_rel ?? null,
    meta: overrides.meta ?? {},
  };
}

test('buildResolvedReviews excludes untouched bulk-approved assets and stays disjoint from active buckets', () => {
  const ledger = emptyLedger();
  ledger.assets = {
    'textures/stock_01.png': { status: 'approved', note: '', updated_at: '2026-12-18T08:00:00.000Z' },
    'textures/hero.png': {
      status: 'approved',
      note: 'Boost rim highlight',
      updated_at: '2026-12-18T09:30:00.000Z',
      previous_agent_fixes: [
        {
          summary: 'Added +18% rim highlight.',
          addressed_at: '2026-12-18T09:20:00.000Z',
        },
      ],
    },
    'audio/open.ogg': { status: 'redo', note: 'Too harsh', updated_at: '2026-12-18T09:40:00.000Z' },
  };
  const items: AssetItem[] = [
    makeAsset({ key: 'textures/stock_01.png', status: 'approved', note: '' }),
    makeAsset({
      key: 'textures/hero.png',
      status: 'approved',
      note: 'Boost rim highlight',
      updated_at: '2026-12-18T09:30:00.000Z',
    }),
    makeAsset({ key: 'audio/open.ogg', modality: 'audio', status: 'redo', note: 'Too harsh' }),
  ];

  const inbox = buildInboxBuckets(ledger, items);
  const resolved = buildResolvedReviews(ledger, items);

  assert.equal(inbox.forAgent.length, 1);
  assert.equal(inbox.forAgent[0].key, 'audio/open.ogg');

  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].key, 'textures/hero.png');
  assert.equal(resolved[0].archiveGroup, 'other');
  assert.equal(resolved[0].agentSummary, 'Added +18% rim highlight.');
});

test('buildResolvedReviews aggregates notes, agent deliveries, resolved captures (including archived), pins, and simple sections newest-first', () => {
  const ledger = emptyLedger();
  ledger.general_notes = [
    {
      id: 'gn_open',
      scope: 'game',
      category: 'Gameplay',
      note: 'Still open note',
      status: 'open',
      updated_at: '2026-12-18T10:00:00.000Z',
    },
    {
      id: 'gn_agent_done',
      scope: 'game',
      source: 'agent',
      category: 'Visual',
      note: 'Upgraded bloom pass',
      status: 'approved',
      approved_at: '2026-12-18T09:50:00.000Z',
      updated_at: '2026-12-18T09:50:00.000Z',
      previous_agent_fixes: [
        {
          summary: 'Added HDR selective bloom.',
          addressed_at: '2026-12-18T09:45:00.000Z',
          verification_capture: '2026-12-18_09-45/bloom.png',
        },
      ],
    },
  ];
  ledger.capture_reviews = {
    '_archive/2026-12-18_09-00/hud_01.png': {
      status: 'approved',
      tags: [],
      note: 'Whole HUD alignment fixed',
      updated_at: '2026-12-18T09:55:00.000Z',
      annotations: [
        {
          id: 'ann_1',
          label: '#1',
          crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
          crop_image: '_crops/ann_1.png',
          category: 'UI / HUD',
          tags: [],
          note: 'Stamina bar overlaps reticle',
          status: 'resolved',
          updated_at: '2026-12-18T09:58:00.000Z',
          previous_agent_fixes: [
            { summary: 'Moved stamina bar 14px down.', addressed_at: '2026-12-18T09:56:00.000Z' },
          ],
        },
      ],
    },
  };
  ledger.level_pins = [
    {
      id: 'pin_resolved',
      level: 'stage_01',
      room_id: 'alley_north',
      x: 100,
      y: 200,
      elevation: 0,
      status: 'resolved',
      category: 'navigation',
      note: 'Bot gets stuck behind dumpster',
      updated_at: '2026-12-18T09:10:00.000Z',
    },
  ];
  ledger.data_reviews = {
    'data/weapons.json': {
      status: 'approved',
      source: 'agent',
      tags: [],
      note: 'Shotgun spread tuned',
      updated_at: '2026-12-18T09:20:00.000Z',
      previous_agent_fixes: [
        {
          summary: 'Tightened shotgun pellet spread from 18deg to 12deg.',
          verify_hint: 'Fire shotgun at target dummy from 6m.',
          addressed_at: '2026-12-18T09:18:00.000Z',
        },
      ],
    },
    'data/clean.json': {
      status: 'approved',
      tags: [],
      note: '',
      updated_at: '2026-12-18T09:25:00.000Z',
    },
  };

  const resolved = buildResolvedReviews(ledger, []);
  const ids = resolved.map((r) => r.uid);

  assert.deepEqual(ids, [
    'resolved:capture_ann:_archive/2026-12-18_09-00/hud_01.png:ann_1',
    'resolved:capture:_archive/2026-12-18_09-00/hud_01.png',
    'resolved:general_notes:gn_agent_done',
    'resolved:data_reviews:data/weapons.json',
    'resolved:pin:pin_resolved',
  ]);
  assert.equal(resolved[0].archivedCapture, true);
  assert.equal(resolved[0].issueThumbRel, '_crops/ann_1.png');
  assert.equal(resolved[2].origin, 'agent');
  assert.equal(resolved[2].verificationCapture, '2026-12-18_09-45/bloom.png');
  assert.equal(resolved[3].origin, 'agent');
  assert.equal(resolved[3].verifyHint, 'Fire shotgun at target dummy from 6m.');
});

test('buildInboxBuckets and buildResolvedReviews propagate replies[] and previousAgentFixes across sections', () => {
  const ledger = emptyLedger();
  ledger.data_reviews = {
    'weapons.json::bow': {
      status: 'edit',
      tags: [],
      note: 'Slow draw time',
      updated_at: '2026-12-20T10:00:00.000Z',
      previous_agent_fixes: [
        { summary: 'Adjusted draw time to 0.5s', addressed_at: '2026-12-20T09:50:00.000Z' },
      ],
      replies: [
        { id: 'rep_1', author: 'human', text: 'Still too snappy, try 0.65s', at: '2026-12-20T09:55:00.000Z' },
      ],
    },
  };
  ledger.assets = {
    'assets/hero.png': {
      status: 're-review',
      tags: [],
      note: 'Warm up palette',
      updated_at: '2026-12-20T10:05:00.000Z',
      agent_fix: { summary: 'Shifted hue warmer', addressed_at: '2026-12-20T10:04:00.000Z' },
      previous_agent_fixes: [
        { summary: 'First warm pass', addressed_at: '2026-12-20T09:40:00.000Z' },
      ],
      replies: [
        { id: 'rep_2', author: 'human', text: 'Needs even warmer rim light', at: '2026-12-20T09:45:00.000Z' },
      ],
    },
    'assets/done.png': {
      status: 'approved',
      tags: [],
      note: '',
      updated_at: '2026-12-20T10:10:00.000Z',
      replies: [
        { id: 'rep_3', author: 'human', text: 'Final polish comment', at: '2026-12-20T10:09:00.000Z' },
      ],
    },
  };

  const items: AssetItem[] = [
    {
      key: 'assets/hero.png',
      rel: 'hero.png',
      slot: 'asset',
      modality: 'visual',
      category: 'sprites',
      status: 're-review',
      tags: [],
      note: 'Warm up palette',
      target_tier: '',
      winner_candidate: null,
      previous_notes: [],
      updated_at: '2026-12-20T10:05:00.000Z',
      mtimeMs: 0,
      sha256: 'abc',
      git_changed: false,
      ref_count: 0,
      refs: [],
      warnings: [],
      raw_rel: null,
      meta: {},
    },
    {
      key: 'assets/done.png',
      rel: 'done.png',
      slot: 'asset',
      modality: 'visual',
      category: 'sprites',
      status: 'approved',
      tags: [],
      note: '',
      target_tier: '',
      winner_candidate: null,
      previous_notes: [],
      updated_at: '2026-12-20T10:10:00.000Z',
      mtimeMs: 0,
      sha256: 'def',
      git_changed: false,
      ref_count: 0,
      refs: [],
      warnings: [],
      raw_rel: null,
      meta: {},
    },
  ];

  const inbox = buildInboxBuckets(ledger, items);
  const bow = inbox.forAgent.find((i) => i.key === 'weapons.json::bow');
  assert.ok(bow);
  assert.equal(bow.previousAgentFixes?.length, 1);
  assert.equal(bow.replies?.[0].text, 'Still too snappy, try 0.65s');

  const hero = inbox.reVerify.find((i) => i.key === 'assets/hero.png');
  assert.ok(hero);
  assert.equal(hero.previousAgentFixes?.length, 1);
  assert.equal(hero.replies?.[0].text, 'Needs even warmer rim light');

  const resolved = buildResolvedReviews(ledger, items);
  const doneAsset = resolved.find((r) => r.uid === 'resolved:assets:assets/done.png');
  assert.ok(doneAsset);
  assert.equal(doneAsset.replies?.[0].text, 'Final polish comment');
});

test('buildInboxBuckets and buildResolvedReviews propagate intent: discuss sparsely', () => {
  const ledger = emptyLedger();
  ledger.general_notes = [
    {
      id: 'gn_discuss_open',
      scope: 'game',
      category: 'Gameplay',
      note: 'Discuss dash cooldown feel',
      intent: 'discuss',
      status: 'open',
      updated_at: '2026-12-21T10:00:00.000Z',
    },
    {
      id: 'gn_impl_open',
      scope: 'game',
      category: 'Bug',
      note: 'Fix wall clip',
      status: 'open',
      updated_at: '2026-12-21T10:01:00.000Z',
    },
    {
      id: 'gn_discuss_done',
      scope: 'game',
      category: 'Visual',
      note: 'Discuss fog ramp',
      intent: 'discuss',
      status: 'approved',
      approved_at: '2026-12-21T11:00:00.000Z',
      updated_at: '2026-12-21T11:00:00.000Z',
    },
  ];
  ledger.capture_reviews = {
    'session_1/shot.png': {
      status: 'edit',
      tags: [],
      note: 'Whole frame lighting discussion',
      intent: 'discuss',
      updated_at: '2026-12-21T10:05:00.000Z',
      annotations: [
        {
          id: 'ann_discuss',
          label: '#1',
          crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
          category: 'ui',
          tags: [],
          note: 'Discuss minimap corner',
          intent: 'discuss',
          status: 'open',
          updated_at: '2026-12-21T10:06:00.000Z',
        },
        {
          id: 'ann_resolved_discuss',
          label: '#2',
          crop: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 },
          category: 'visual',
          tags: [],
          note: 'Resolved crop discussion',
          intent: 'discuss',
          status: 'resolved',
          updated_at: '2026-12-21T10:07:00.000Z',
        },
      ],
    },
  };

  const inbox = buildInboxBuckets(ledger, []);
  const gOpen = inbox.forAgent.find((i) => i.uid === 'general_notes:gn_discuss_open');
  const gImpl = inbox.forAgent.find((i) => i.uid === 'general_notes:gn_impl_open');
  const capWhole = inbox.forAgent.find((i) => i.uid === 'capture:session_1/shot.png');
  const capAnn = inbox.forAgent.find((i) => i.uid === 'capture_ann:session_1/shot.png:ann_discuss');
  assert.equal(gOpen?.intent, 'discuss');
  assert.equal('intent' in (gImpl || {}), false);
  assert.equal(capWhole?.intent, 'discuss');
  assert.equal(capAnn?.intent, 'discuss');

  const resolved = buildResolvedReviews(ledger, []);
  const resNote = resolved.find((r) => r.uid === 'resolved:general_notes:gn_discuss_done');
  const resAnn = resolved.find((r) => r.uid === 'resolved:capture_ann:session_1/shot.png:ann_resolved_discuss');
  assert.equal(resNote?.intent, 'discuss');
  assert.equal(resAnn?.intent, 'discuss');
});
