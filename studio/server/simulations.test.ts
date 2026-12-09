import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { deriveSimAlerts, diffSimulationRuns } from '../src/shared/simDiff.ts';
import type { SimRunSnapshot } from '../src/shared/types.ts';
import { loadStudioContextForDir } from './config.ts';
import { type LedgerStateCache, readLedgerSync, updateSectionVerdict } from './ledger.ts';
import { deleteSimulationRun, listSimulationRuns, readSimulationRun } from './simulations.ts';

function makeTempGame(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-sim-test-'));
  fs.mkdirSync(path.join(dir, 'docs', 'simulations'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify({
      project: 'simtest',
      title: 'Sim Test',
      genre: 'strategy-puzzle',
      dataFormat: 'json',
      tabs: ['assets', 'tuning', 'simulations', 'captures', 'pipeline'],
    }),
    'utf-8'
  );
  return dir;
}

describe('Monte Carlo simulations server & diff engine', () => {
  it('lists, reads, diffs, and deletes canonical simulation snapshots safely', () => {
    const dir = makeTempGame();
    try {
      const baseSnap: SimRunSnapshot = {
        version: 1,
        label: 'baseline',
        created_at: '2026-04-01T10:00:00Z',
        seed_count: 20,
        trial_count: 200,
        suites: ['duels'],
        tuning_snapshot: { archer_cost: 50, armor_scale: 1.0 },
        entities_snapshot: { archer: { damage: 10, hp: 40 } },
        entities: [
          { id: 'archer', name: 'Archer', group: 'Ranged', win_rate: 0.78, efficiency: 2.1, samples: 20 },
          { id: 'knight', name: 'Knight', group: 'Melee', win_rate: 0.48, efficiency: 1.4, samples: 20 },
        ],
        scenarios: [
          { id: 'hill', label: 'Hill Hold', suite: 'duels', win_rate: 0.55, timeout_rate: 0.25, outcome_sd: 0.49 },
        ],
        smells: [{ kind: 'timeout', scenario_id: 'hill', seed: 1004, detail: 'Stuck on ridge' }],
      };
      const tunedSnap: SimRunSnapshot = {
        ...baseSnap,
        label: 'nerf_archer',
        created_at: '2026-04-01T11:00:00Z',
        tuning_snapshot: { archer_cost: 65, armor_scale: 1.0 },
        entities_snapshot: { archer: { damage: 8, hp: 40 } },
        entities: [
          { id: 'archer', name: 'Archer', group: 'Ranged', win_rate: 0.54, efficiency: 1.5, samples: 20 },
          { id: 'knight', name: 'Knight', group: 'Melee', win_rate: 0.51, efficiency: 1.45, samples: 20 },
        ],
        smells: [],
      };

      fs.writeFileSync(
        path.join(dir, 'docs', 'simulations', '20260401_1000_baseline.json'),
        JSON.stringify(baseSnap),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, 'docs', 'simulations', '20260401_1100_nerf_archer.json'),
        JSON.stringify(tunedSnap),
        'utf-8'
      );

      const ctx = loadStudioContextForDir(dir, 4174);
      const runs = listSimulationRuns(ctx);
      assert.equal(runs.length, 2);

      const loadedBase = readSimulationRun(ctx, '20260401_1000_baseline.json');
      const loadedTuned = readSimulationRun(ctx, '20260401_1100_nerf_archer.json');

      const baseAlerts = deriveSimAlerts(loadedBase);
      assert.ok(baseAlerts.some((a) => a.area === 'Ranged' && a.severity === 'high'));
      assert.ok(baseAlerts.some((a) => a.area === 'Timeouts'));
      assert.ok(baseAlerts.some((a) => a.area === 'Sim Smells'));

      const diff = diffSimulationRuns(loadedTuned, loadedBase);
      assert.equal(diff.tuningDiff.length, 1);
      assert.equal(diff.tuningDiff[0].key, 'archer_cost');
      assert.equal(diff.entityStatDiff.length, 1);
      assert.equal(diff.entityStatDiff[0].field, 'damage');
      assert.equal(diff.entityMovers[0].id, 'archer');
      assert.ok(Math.abs(diff.entityMovers[0].wrDelta - -0.24) < 1e-6);

      // Path traversal rejected
      assert.throws(() => readSimulationRun(ctx, '../studio.config.json'));

      // Ledger persistence for simulation_reviews
      const cache: LedgerStateCache = {
        ledger: readLedgerSync(ctx.ledgerPath),
        items: [],
        waveformCache: new Map(),
      };
      const saved = updateSectionVerdict(ctx, cache, 'simulation_reviews', {
        key: 'baseline::smell::hill::seed_1004',
        status: 'edit',
        tags: ['ai-smell', 'timeout'],
        note: 'Archer stalls behind crest on seed 1004',
      });
      assert.equal(saved.simulation_reviews['baseline::smell::hill::seed_1004'].status, 'edit');

      deleteSimulationRun(ctx, '20260401_1000_baseline.json');
      assert.equal(listSimulationRuns(ctx).length, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
