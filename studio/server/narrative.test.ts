import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { evaluateCondition, extractNarrativeGraph } from '../src/shared/narrativeGraph.ts';
import { loadStudioContextForDir } from './config.ts';
import { type LedgerStateCache, readLedgerSync, updateSectionVerdict } from './ledger.ts';

describe('Narrative Graph parser, linter, and ledger reviews', () => {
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

  it('persists narrative_reviews in review_ledger.json', () => {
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
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
