import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildDesignAuditPrompt,
  buildStarterGddMarkdown,
  DESIGN_EVALUATION_CAVEAT,
  MDA_FUN_NOTE,
} from '../src/shared/designDefaults.ts';
import { createDefaultProjectRequest } from '../src/shared/projectPresets.ts';
import { loadStudioContextForDir, normalizeTabsList } from './config.ts';
import {
  appendToGddParkingLot,
  getAuditPath,
  readDesignAudit,
  readDesignRubric,
  readGddPayload,
  resetDesignRubric,
  updateAuditSuggestion,
  writeDesignRubricAtomic,
  writeGddAtomic,
} from './designAudit.ts';
import { type LedgerStateCache, readLedgerSync } from './ledger.ts';

function makeTempGame(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-design-audit-test-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify(
      {
        project: 'lantern-loop',
        title: 'Lantern Loop',
        genre: 'strategy-puzzle',
        dataFormat: 'json',
        tabs: ['assets', 'tuning', 'design', 'captures', 'pipeline'],
      },
      null,
      2
    ),
    'utf-8'
  );
  return dir;
}

describe('optional design audit module registration', () => {
  it('stays off by default in project presets and normalizes cleanly when toggled', () => {
    const defaultReq = createDefaultProjectRequest('/tmp/games');
    assert.ok(!defaultReq.tabs.includes('design'), 'design tab must be off by default');
    assert.deepEqual(normalizeTabsList([]), ['assets', 'tuning', 'captures', 'performance', 'pipeline']);
    assert.deepEqual(normalizeTabsList(['design', 'levels']), [
      'assets',
      'tuning',
      'design',
      'levels',
      'captures',
      'performance',
      'pipeline',
    ]);
  });
});

describe('design audit GDD, rubric & parking lot persistence', () => {
  it('loads default universal rubric without writing to disk until saved, and resets cleanly', () => {
    const dir = makeTempGame();
    try {
      const ctx = loadStudioContextForDir(dir);
      const initial = readDesignRubric(ctx);
      assert.equal(initial.existsOnDisk, false);
      assert.equal(initial.rubric.categories.length, 5);

      const customized = writeDesignRubricAtomic(ctx, {
        ...initial.rubric,
        categories: [
          ...initial.rubric.categories,
          {
            id: 'puzzle-clarity',
            name: 'Puzzle Aha Economy',
            description: 'Custom game-specific lens.',
            enabled: true,
            criteria: ['Every puzzle introduces or recombines one clear rule.'],
          },
        ],
      });
      assert.equal(customized.categories.length, 6);

      const reloaded = readDesignRubric(ctx);
      assert.equal(reloaded.existsOnDisk, true);
      assert.equal(reloaded.rubric.categories.length, 6);
      assert.equal(reloaded.rubric.categories[5].id, 'puzzle-clarity');

      const reset = resetDesignRubric(ctx);
      assert.equal(reset.categories.length, 5);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes starter GDD, tracks git commit drift, and appends to Parking Lot idempotently', async () => {
    const dir = makeTempGame();
    try {
      const ctx = loadStudioContextForDir(dir);
      const starter = buildStarterGddMarkdown('Lantern Loop', 'strategy-puzzle');
      assert.match(starter, /never be limited by these 8 labels/i);

      await writeGddAtomic(ctx, starter);

      // Initialize git repo, commit GDD, then add 2 non-doc commits to test drift detection
      execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      execFileSync('git', ['config', 'user.name', 'Test Dev'], { cwd: dir });
      execFileSync('git', ['add', '.'], { cwd: dir });
      execFileSync('git', ['commit', '-m', 'Initial commit with GDD'], { cwd: dir, stdio: 'ignore' });

      fs.writeFileSync(path.join(dir, 'data', 'rules.json'), '{"turnLimit":12}\n', 'utf-8');
      execFileSync('git', ['add', 'data/rules.json'], { cwd: dir });
      execFileSync('git', ['commit', '-m', 'Add rules data'], { cwd: dir, stdio: 'ignore' });

      fs.writeFileSync(path.join(dir, 'data', 'rules.json'), '{"turnLimit":10}\n', 'utf-8');
      execFileSync('git', ['add', 'data/rules.json'], { cwd: dir });
      execFileSync('git', ['commit', '-m', 'Tighten turn limit'], { cwd: dir, stdio: 'ignore' });

      const gdd = await readGddPayload(ctx);
      assert.equal(gdd.exists, true);
      assert.equal(gdd.isGitRepo, true);
      assert.equal(gdd.driftCommits, 2);
      assert.ok(gdd.headings.some((h) => h.includes('Target Feeling')));

      // Idempotent parking lot append
      const first = appendToGddParkingLot(ctx, {
        id: 'sug_weather',
        title: 'Dynamic fog tides',
        detail: 'Save for Milestone 2 after core puzzle loop feels crisp.',
      });
      assert.equal(first.updated, true);
      assert.ok(first.content.includes('**Dynamic fog tides:**'));

      const second = appendToGddParkingLot(ctx, {
        id: 'sug_weather',
        title: 'Dynamic fog tides',
        detail: 'Duplicate attempt',
      });
      assert.equal(second.updated, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('design audit triage, ledger sync & harness-agnostic prompts', () => {
  it('triages suggestions across accept/edit/park/dismiss and keeps review_ledger.json in sync', async () => {
    const dir = makeTempGame();
    try {
      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = {
        ledger: readLedgerSync(ctx.ledgerPath),
        items: [],
        waveformCache: new Map(),
      };

      await writeGddAtomic(ctx, buildStarterGddMarkdown('Lantern Loop', 'strategy-puzzle'));

      // Simulate agent writing docs/design_audit.json
      fs.writeFileSync(
        getAuditPath(ctx),
        JSON.stringify(
          {
            version: 1,
            generated_at: '2026-01-01T12:00:00.000Z',
            summary: 'Core loop is clear; RNG streakiness and frame-1 feedback can be sharpened.',
            gdd_checked: true,
            categories: [
              {
                category_id: 'balance-fairness',
                category_name: 'Difficulty, Balance & Perceived Fairness',
                status: 'opportunity',
                summary: 'Crit and event rolls are raw independent RNG.',
                strengths: ['Clear turn economy'],
                observations: ['src/rng.ts uses Math.random() directly for card draws'],
              },
            ],
            suggestions: [
              {
                id: 'sug_shuffle_bag',
                category_id: 'balance-fairness',
                title: 'Replace raw event RNG with a 6-slot shuffle bag',
                target_feeling: 'Fair tension without unlucky dry spells',
                root_problem: 'Independent 25% rolls frequently miss 4+ turns in a row.',
                proposed_change: 'Add a stateful shuffle bag in src/rng.ts refilling on empty.',
                affected_files: ['src/rng.ts'],
                gdd_update: 'Document shuffle-bag fairness under Systems.',
                priority: 'high',
              },
              {
                id: 'sug_tutorial_banner',
                category_id: 'clarity-momentum',
                title: 'Add explicit control legend overlay',
                target_feeling: 'Immediate clarity',
                root_problem: 'Controls are minimal on screen 1.',
                proposed_change: 'Show persistent control bar.',
                affected_files: ['src/hud.ts'],
                priority: 'low',
              },
            ],
          },
          null,
          2
        ),
        'utf-8'
      );

      const loaded = readDesignAudit(ctx);
      assert.equal(loaded.existsOnDisk, true);
      assert.equal(loaded.audit?.suggestions.length, 2);
      assert.equal(loaded.audit?.suggestions[0].decision, 'pending');

      // Accept with inline edit -> syncs to review_ledger.json design_reviews
      const accepted = await updateAuditSuggestion(ctx, cache, {
        id: 'sug_shuffle_bag',
        decision: 'accepted',
        edited_change: 'Use an 8-slot bag (2 special + 6 normal) in src/rng.ts.',
        developer_note: 'Keep deterministic seed support for replays.',
      });
      assert.equal(accepted.audit.suggestions[0].decision, 'accepted');
      assert.equal(accepted.ledger.design_reviews['sug_shuffle_bag']?.status, 'edit');
      assert.match(
        accepted.ledger.design_reviews['sug_shuffle_bag']?.note || '',
        /8-slot bag.*deterministic seed/
      );

      // Dismiss second suggestion with rationale -> stays out of ledger, enters next Audit Prompt
      const dismissed = await updateAuditSuggestion(ctx, cache, {
        id: 'sug_tutorial_banner',
        decision: 'dismissed',
        developer_note: 'Intentional minimalist HUD — learning by experimentation is a pillar.',
      });
      assert.equal(dismissed.ledger.design_reviews['sug_tutorial_banner'], undefined);

      // Park first suggestion -> removes from ledger and appends to GDD Parking Lot
      const parked = await updateAuditSuggestion(ctx, cache, {
        id: 'sug_shuffle_bag',
        decision: 'parked',
      });
      assert.equal(parked.parkedToGdd, true);
      assert.equal(parked.ledger.design_reviews['sug_shuffle_bag'], undefined);
      assert.ok(parked.gdd.content.includes('Replace raw event RNG with a 6-slot shuffle bag'));

      // Build Audit Prompt -> verify caveat, MDA note, dismissed rationale, and harness-agnostic wording
      const { rubric } = readDesignRubric(ctx);
      const prompt = buildDesignAuditPrompt({
        title: 'Lantern Loop',
        genre: 'strategy-puzzle',
        dataDir: 'data',
        assetsDir: 'assets',
        capturesDir: 'docs/captures',
        gddExists: true,
        driftCommits: 0,
        rubric,
        previousAudit: parked.audit,
      });

      assert.ok(prompt.includes(DESIGN_EVALUATION_CAVEAT));
      assert.match(prompt, /MDA Kinds of Fun are only a starting vocabulary/i);
      assert.match(prompt, /Intentional Design Choices \(Previously Dismissed/);
      assert.match(prompt, /Intentional minimalist HUD/);
      assert.match(prompt, /Already Parked for Later/);
      assert.ok(!/antigravity/i.test(prompt), 'Audit prompt must remain harness-agnostic');
      assert.ok(!/`read_file`/.test(prompt), 'Audit prompt must avoid AGY-specific tool names');
      assert.ok(MDA_FUN_NOTE.includes('never let them limit'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
