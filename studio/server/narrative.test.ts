import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  addNarrativeChoice,
  addNarrativeNode,
  connectNarrativePin,
  deleteNarrativeChoice,
  deleteNarrativeNode,
  duplicateNarrativeNode,
  evaluateCondition,
  extractNarrativeGraph,
  getNarrativeNodeHeight,
  insertNarrativeNodeOnEdge,
  NARRATIVE_NODE_W,
  reconcileNarrativeLayout,
  reorderNarrativeChoice,
  setNarrativeStart,
  updateNarrativeChoice,
  updateNarrativeNode,
} from '../src/shared/narrativeGraph.ts';
import { loadStudioContextForDir } from './config.ts';
import {
  type LedgerStateCache,
  readLedgerSync,
  renameSectionReviewKey,
  updateSectionVerdict,
} from './ledger.ts';
import {
  getNarrativeLayoutDiskPath,
  readNarrativeFileLayout,
  writeNarrativeFileLayout,
} from './narrativeLayout.ts';

describe('Narrative Graph parser, linter, mutators, layout reconciliation, and persistence', () => {
  it('parses branching dialogue, detects broken links/orphans/dead-ends, and evaluates flag conditions', () => {
    const sample = {
      id: 'inn_intro',
      title: 'Inn Intro',
      start: 'greet',
      nodes: [
        {
          id: 'greet',
          speaker: 'Mara',
          text: 'Welcome traveler.',
          choices: [
            { text: 'Ask rumor', next: 'rumor', effects: { knows_rumor: true } },
            { text: 'Secret', next: 'missing_node', condition: 'has_signet' },
          ],
        },
        {
          id: 'rumor',
          speaker: 'Mara',
          text: 'Beware the crypt.',
        },
        {
          id: 'orphan_secret',
          speaker: 'Ghost',
          text: 'Unreachable line.',
          end: true,
        },
      ],
    };

    const g = extractNarrativeGraph('dialogue/inn.json', sample);
    assert.ok(g);
    assert.equal(g.startId, 'greet');
    assert.equal(g.nodes.length, 3);
    assert.ok(g.issues.some((i) => i.kind === 'broken-link' && i.nodeId === 'greet'));
    assert.ok(g.issues.some((i) => i.kind === 'dead-end' && i.nodeId === 'rumor'));
    assert.ok(g.issues.some((i) => i.kind === 'orphan' && i.nodeId === 'orphan_secret'));
    assert.ok(g.issues.some((i) => i.kind === 'external-flag'));

    assert.equal(evaluateCondition('has_signet', {}), false);
    assert.equal(evaluateCondition('has_signet', { has_signet: true }), true);
    assert.equal(evaluateCondition('!has_signet', { has_signet: false }), true);
  });

  it('mutates nodes, choices, pins, and edges non-destructively while preserving aliases and custom fields', () => {
    const aliasDoc = {
      id: 'alias_story',
      entry: 'intro',
      passages: [
        {
          id: 'intro',
          actor: 'Warden',
          line: 'Halt at the gate.',
          portrait: 'portraits/warden_stern.png',
          sfx: 'sfx/gate_creak.ogg',
          options: [
            { label: 'Show crest', target: 'admit', requires: 'has_crest', set: { entered: true } },
            { label: 'Leave', target: 'leave' },
          ],
        },
        {
          id: 'admit',
          actor: 'Warden',
          line: 'Pass through.',
          target: 'leave',
        },
        {
          id: 'leave',
          actor: 'Warden',
          line: 'Move along.',
          terminal: true,
        },
      ],
    };

    // 1. Add node matches detected alias conventions (passages, actor, line)
    const added = addNarrativeNode(aliasDoc, { id: 'secret_room', text: 'Hidden alcove.', end: true });
    const rawAfterAdd = added.nextDoc as { passages: Array<Record<string, unknown>> };
    const newPassage = rawAfterAdd.passages.find((p) => p.id === 'secret_room');
    assert.ok(newPassage);
    assert.equal(newPassage.line, 'Hidden alcove.');
    assert.equal(newPassage.terminal, true);

    // 2. Rename node ID atomically rewrites entry & all choice/passage targets while keeping custom fields
    const renamed = updateNarrativeNode(added.nextDoc, 'admit', { id: 'inner_gate', text: 'Enter the ward.' });
    const afterRename = renamed.nextDoc as {
      entry: string;
      passages: Array<Record<string, unknown>>;
    };
    assert.equal(renamed.renamedFrom, 'admit');
    assert.equal(renamed.nodeId, 'inner_gate');
    const introObj = afterRename.passages.find((p) => p.id === 'intro')!;
    assert.equal(introObj.portrait, 'portraits/warden_stern.png');
    assert.equal(introObj.sfx, 'sfx/gate_creak.ogg');
    const introOpts = introObj.options as Array<Record<string, unknown>>;
    assert.equal(introOpts[0].target, 'inner_gate');

    // 3. Insert node between intro choice #0 and inner_gate
    const inserted = insertNarrativeNodeOnEdge(
      renamed.nextDoc,
      { nodeId: 'intro', choiceIndex: 0 },
      'inner_gate',
      { id: 'inspect_seal', text: 'He examines the wax seal.' }
    );
    const gInserted = extractNarrativeGraph('dialogue/alias.json', inserted.nextDoc)!;
    const introNode = gInserted.nodes.find((n) => n.id === 'intro')!;
    const beatNode = gInserted.nodes.find((n) => n.id === 'inspect_seal')!;
    assert.equal(introNode.choices[0].next, 'inspect_seal');
    assert.equal(beatNode.next, 'inner_gate');

    // 4. Adding a choice to a linear node migrates its previous linear target onto choice #0
    const branched = addNarrativeChoice(inserted.nextDoc, 'inspect_seal');
    const gBranched = extractNarrativeGraph('dialogue/alias.json', branched.nextDoc)!;
    const branchedBeat = gBranched.nodes.find((n) => n.id === 'inspect_seal')!;
    assert.equal(branchedBeat.next, null);
    assert.equal(branchedBeat.choices.length, 1);
    assert.equal(branchedBeat.choices[0].next, 'inner_gate');

    // 5. Add second choice, update, reorder, wire, break, duplicate, setStart, delete
    const withSecond = addNarrativeChoice(branched.nextDoc, 'inspect_seal', {
      text: 'Slip past quietly',
      next: 'secret_room',
    });
    const updatedChoice = updateNarrativeChoice(withSecond.nextDoc, 'inspect_seal', 1, {
      condition: '!alerted',
    });
    const reordered = reorderNarrativeChoice(updatedChoice, 'inspect_seal', 1, 0);
    const gReordered = extractNarrativeGraph('dialogue/alias.json', reordered)!;
    assert.equal(gReordered.nodes.find((n) => n.id === 'inspect_seal')!.choices[0].text, 'Slip past quietly');

    const broken = connectNarrativePin(reordered, { nodeId: 'inspect_seal', choiceIndex: 0 }, null);
    assert.equal(
      extractNarrativeGraph('dialogue/alias.json', broken)!.nodes.find((n) => n.id === 'inspect_seal')!.choices[0].next,
      null
    );

    const duped = duplicateNarrativeNode(broken, 'intro');
    const dupedRaw = (duped.nextDoc as { passages: Array<Record<string, unknown>> }).passages.find(
      (p) => p.id === duped.nodeId
    )!;
    assert.equal(dupedRaw.portrait, 'portraits/warden_stern.png');

    const newStart = setNarrativeStart(duped.nextDoc, 'inspect_seal');
    assert.equal(extractNarrativeGraph('dialogue/alias.json', newStart)!.startId, 'inspect_seal');

    const choiceRemoved = deleteNarrativeChoice(newStart, 'inspect_seal', 0);
    assert.equal(
      extractNarrativeGraph('dialogue/alias.json', choiceRemoved)!.nodes.find((n) => n.id === 'inspect_seal')!.choices
        .length,
      1
    );

    const deleted = deleteNarrativeNode(choiceRemoved, 'secret_room', { clearIncomingRefs: true });
    assert.ok(!extractNarrativeGraph('dialogue/alias.json', deleted)!.nodes.some((n) => n.id === 'secret_room'));
  });

  it('reconciles sidecar layout cleanly after external LLM additions and deletions without overlap', () => {
    const editedByLlm = {
      id: 'inn',
      start: 'greet',
      nodes: [
        {
          id: 'greet',
          speaker: 'Mara',
          text: 'Welcome.',
          choices: [
            { text: 'Ask rumor', next: 'rumor' },
            { text: 'New LLM branch', next: 'llm_branch_1' },
          ],
        },
        { id: 'rumor', speaker: 'Mara', text: 'Watch the crypt.', end: true },
        { id: 'llm_branch_1', speaker: 'Mara', text: 'Added by LLM.', next: 'llm_branch_2' },
        { id: 'llm_branch_2', speaker: 'Mara', text: 'Follow-up added by LLM.', end: true },
      ],
    };

    const g = extractNarrativeGraph('dialogue/inn.json', editedByLlm)!;
    // Prior layout had 'greet', 'rumor', plus a deleted 'old_node'
    const saved = {
      greet: { x: 100, y: 120 },
      rumor: { x: 410, y: 120 },
      old_node: { x: 700, y: 300 },
    };

    const rec = reconcileNarrativeLayout(g, saved);
    // Pinned positions preserved verbatim
    assert.deepEqual(rec.positions.greet, { x: 100, y: 120 });
    assert.deepEqual(rec.positions.rumor, { x: 410, y: 120 });
    // Deleted ID reported as stale and omitted from reconciled positions
    assert.deepEqual(rec.staleIds, ['old_node']);
    assert.equal('old_node' in rec.positions, false);
    // Newly added LLM nodes placed cleanly & tracked in autoPlacedIds
    assert.deepEqual(rec.autoPlacedIds.sort(), ['llm_branch_1', 'llm_branch_2']);
    assert.ok(rec.positions.llm_branch_1.x > rec.positions.greet.x);
    assert.ok(rec.positions.llm_branch_2.x > rec.positions.llm_branch_1.x);

    // Ensure no two cards overlap
    const rects = g.nodes.map((n) => ({
      id: n.id,
      x: rec.positions[n.id].x,
      y: rec.positions[n.id].y,
      w: NARRATIVE_NODE_W,
      h: getNarrativeNodeHeight(n),
    }));
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlaps =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        assert.equal(overlaps, false, `Nodes ${a.id} and ${b.id} must not overlap`);
      }
    }
  });

  it('persists sidecar narrative layout in .mise-maker/narrative-layout.json and prunes stale keys', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-narr-layout-'));
    try {
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'studio.config.json'),
        JSON.stringify({ project: 'narr', title: 'Narr', genre: '2.5d-rpg', dataFormat: 'json' }),
        'utf-8'
      );
      const ctx = loadStudioContextForDir(dir, 4174);

      assert.deepEqual(readNarrativeFileLayout(ctx, 'dialogue/inn.json'), { nodes: {} });

      writeNarrativeFileLayout(ctx, 'dialogue/inn.json', {
        nodes: {
          greet: { x: 80.4, y: 120.6 },
          stale_deleted: { x: 500, y: 200 },
        },
        validNodeIds: ['greet'],
      });

      assert.ok(fs.existsSync(getNarrativeLayoutDiskPath(ctx)));
      const loaded = readNarrativeFileLayout(ctx, 'dialogue/inn.json');
      assert.deepEqual(loaded.nodes, { greet: { x: 80, y: 121 } });
      assert.equal('stale_deleted' in loaded.nodes, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists and renames narrative_reviews keys in review_ledger.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-narr-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'studio.config.json'),
        JSON.stringify({ project: 'narr', title: 'Narr', genre: '2.5d-rpg', dataFormat: 'json' }),
        'utf-8'
      );
      const ctx = loadStudioContextForDir(dir, 4174);
      const cache: LedgerStateCache = {
        ledger: readLedgerSync(ctx.ledgerPath),
        items: [],
        waveformCache: new Map(),
      };
      const saved = updateSectionVerdict(ctx, cache, 'narrative_reviews', {
        key: 'dialogue/inn.json::greet',
        status: 'edit',
        tags: ['tone-off'],
        note: 'Make Mara sound more guarded',
      });
      assert.equal(saved.narrative_reviews['dialogue/inn.json::greet'].status, 'edit');

      const renamed = renameSectionReviewKey(
        ctx,
        cache,
        'narrative_reviews',
        'dialogue/inn.json::greet',
        'dialogue/inn.json::tavern_greeting'
      );
      assert.equal(renamed.narrative_reviews['dialogue/inn.json::greet'], undefined);
      assert.equal(renamed.narrative_reviews['dialogue/inn.json::tavern_greeting'].status, 'edit');
      assert.equal(
        renamed.narrative_reviews['dialogue/inn.json::tavern_greeting'].note,
        'Make Mara sound more guarded'
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports multi-NPC entryNodes (zero false-positive orphans) and requiresFlags/setFlags aliases', () => {
    const doc = {
      id: 'town_hub',
      title: 'Town Hub',
      start: 'mayor_greet',
      entryNodes: ['mayor_greet', 'smith_greet'],
      nodes: [
        {
          id: 'mayor_greet',
          speaker: 'Mayor',
          text: 'Hello!',
          choices: [{ text: 'Accept', next: 'mayor_done', setFlags: ['bounty_accepted'] }],
        },
        { id: 'mayor_done', speaker: 'Mayor', text: 'Good luck!', end: true },
        {
          id: 'smith_greet',
          speaker: 'Smith',
          text: 'Need steel?',
          choices: [{ text: 'Forge', next: 'smith_done', requiresFlags: ['has_ore'], setFlags: ['blade_forged'] }],
        },
        { id: 'smith_done', speaker: 'Smith', text: 'Done!', end: true },
        { id: 'hidden_orphan', speaker: 'Ghost', text: 'Truly unreachable.', end: true },
      ],
    };

    const g = extractNarrativeGraph('dialogue/town_hub.json', doc)!;
    const orphans = g.issues.filter((i) => i.kind === 'orphan').map((i) => i.nodeId);
    assert.deepEqual(orphans, ['hidden_orphan']);
    assert.deepEqual(g.allFlags, ['blade_forged', 'bounty_accepted', 'has_ore']);
    const smithChoice = g.nodes.find((n) => n.id === 'smith_greet')!.choices[0];
    assert.equal(smithChoice.condition, 'has_ore');
    assert.deepEqual(smithChoice.effects, { blade_forged: true });
  });
});
