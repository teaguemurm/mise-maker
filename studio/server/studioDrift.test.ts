import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildStudioSyncPrompt } from '../src/shared/studioDriftPrompt.ts';
import type { AssetItem } from '../src/shared/types.ts';
import { loadStudioContextForDir } from './config.ts';
import { defaultLedger, type LedgerStateCache } from './ledger.ts';
import { detectStudioDrift } from './studioDrift.ts';

function makeTempProject(configOverrides: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-drift-test-'));
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify({
      project: 'drift-test',
      title: 'Drift Test Game',
      assetsDir: 'assets',
      dataDir: 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      tabs: ['home', 'review', 'assets', 'tuning'],
      ...configOverrides,
    }),
    'utf-8'
  );
  return dir;
}

function makeUnreviewedAsset(rel: string): AssetItem {
  return {
    key: `assets/${rel}`,
    rel,
    slot: 'asset',
    modality: 'visual',
    category: rel.split('/')[0] || 'root',
    status: 'unreviewed',
    tags: [],
    note: '',
    target_tier: '',
    group: null,
    winner_candidate: null,
    previous_notes: [],
    updated_at: new Date().toISOString(),
    mtimeMs: Date.now(),
    sha256: 'abc',
    git_changed: false,
    git_status: null,
    ref_count: 0,
    refs: [],
    warnings: [],
    raw_rel: null,
    meta: { size_bytes: 128 },
  };
}

describe('studioDrift detector & prompt generator', () => {
  it('returns 0 drift items for a clean project with no noise or stale rules', () => {
    const dir = makeTempProject();
    try {
      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = {
        ledger: defaultLedger(),
        items: [makeUnreviewedAsset('sprites/hero.png')],
        waveformCache: new Map(),
      };
      const report = detectStudioDrift(ctx, cache);
      assert.equal(report.items.length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects and collapses sibling <prefix>_* noisy unreviewed asset folders', () => {
    const dir = makeTempProject();
    try {
      const items: AssetItem[] = [];
      for (let i = 0; i < 45; i++) items.push(makeUnreviewedAsset(`polygon_city/mesh_${i}.png`));
      for (let i = 0; i < 45; i++) items.push(makeUnreviewedAsset(`polygon_military/mesh_${i}.png`));
      items.push(makeUnreviewedAsset('sprites/hero.png'));

      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = { ledger: defaultLedger(), items, waveformCache: new Map() };
      const report = detectStudioDrift(ctx, cache);

      const noisy = report.items.filter((i) => i.kind === 'noisy-asset-folder');
      assert.equal(noisy.length, 1);
      assert.equal(noisy[0].action?.kind, 'assets_ignore');
      if (noisy[0].action?.kind === 'assets_ignore') {
        assert.equal(noisy[0].action.pattern, 'polygon_*');
        assert.equal(noisy[0].action.fileCount, 90);
      }

      // When ignored via assetsIgnore, finding disappears
      const ignoredCtx = loadStudioContextForDir(dir);
      ignoredCtx.config.assetsIgnore = ['polygon_*'];
      const cleanReport = detectStudioDrift(ignoredCtx, cache);
      assert.equal(cleanReport.items.filter((i) => i.kind === 'noisy-asset-folder').length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects clipped range rules, missing static enums, uncovered data files, and unlogged commits', () => {
    const dir = makeTempProject();
    try {
      fs.mkdirSync(path.join(dir, '.mise-maker'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'data-fields.json'),
        JSON.stringify({
          version: 1,
          files: {
            'weapons.json': {
              'weapons[*].damage': { widget: 'range', min: 1, max: 100 },
              'weapons[*].archetype': { widget: 'enum', options: ['rifle', 'shotgun'] },
            },
          },
        }),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, 'data', 'weapons.json'),
        JSON.stringify({
          weapons: [
            { id: 'rail', damage: 132, archetype: 'sniper' },
            { id: 'm79', damage: 108, archetype: 'launcher' },
          ],
        }),
        'utf-8'
      );
      // Substantial uncovered file (>= 1.5 KB)
      fs.writeFileSync(
        path.join(dir, 'data', 'classes.json'),
        JSON.stringify({ classes: Array.from({ length: 40 }, (_, i) => ({ id: `c_${i}`, label: `Class ${i}` })) }, null, 2),
        'utf-8'
      );
      // Ignored special directory (should NOT trigger uncovered-data-file)
      fs.mkdirSync(path.join(dir, 'data', 'scenes'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'data', 'scenes', 'arena.json'),
        JSON.stringify({ objects: Array.from({ length: 40 }, (_, i) => ({ id: `o_${i}` })) }, null, 2),
        'utf-8'
      );

      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = { ledger: defaultLedger(), items: [], waveformCache: new Map() };
      const report = detectStudioDrift(ctx, cache, {
        hasCustomTabs: true,
        customTabDataFiles: [],
        sinceCheckIn: {
          sinceAt: null,
          usedFallbackWindow: true,
          commitCount: 2,
          uncommittedCount: 0,
          files: [],
          newAssets: [],
          unloggedCommitShas: ['a1b2c3d', 'e4f5g6h'],
        },
      });

      assert.ok(report.items.some((i) => i.kind === 'data-field-range-clip' && i.detail.includes('132')));
      assert.ok(report.items.some((i) => i.kind === 'data-field-enum-missing' && i.detail.includes('sniper')));
      assert.ok(report.items.some((i) => i.kind === 'uncovered-data-file' && i.targetKey === 'classes.json'));
      assert.equal(
        report.items.some((i) => i.kind === 'uncovered-data-file' && i.targetKey?.includes('arena.json')),
        false
      );
      assert.ok(report.items.some((i) => i.kind === 'unlogged-feature-commits'));

      const prompt = buildStudioSyncPrompt({
        projectTitle: 'Drift Test Game',
        drift: report,
        sinceCheckIn: {
          sinceAt: null,
          usedFallbackWindow: true,
          commitCount: 2,
          uncommittedCount: 0,
          files: [],
          newAssets: [],
          unloggedCommitShas: ['a1b2c3d'],
        },
        recentCommits: [
          {
            sha: 'a1b2c3d0000',
            shortSha: 'a1b2c3d',
            author: 'Dev',
            at: new Date().toISOString(),
            subject: 'Add co-op scaling',
            isNew: true,
          },
        ],
      });
      assert.match(prompt, /Drift Test Game/);
      assert.match(prompt, /132/);
      assert.match(prompt, /classes\.json/);
      assert.match(prompt, /a1b2c3d/);
      assert.match(prompt, /parity-audit/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses configured Unity assetsDir/dataDir labels and skips built-in combat/movement data', () => {
    const dir = makeTempProject({
      assetsDir: 'Assets',
      dataDir: 'Assets/StreamingAssets',
    });
    try {
      fs.mkdirSync(path.join(dir, 'Assets', 'StreamingAssets', 'combat'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'Assets', 'StreamingAssets', 'combat', 'weapons.json'),
        JSON.stringify({ weapons: Array.from({ length: 40 }, (_, i) => ({ id: `w_${i}` })) }, null, 2)
      );
      fs.writeFileSync(
        path.join(dir, 'Assets', 'StreamingAssets', 'tires.json'),
        JSON.stringify({ tires: Array.from({ length: 60 }, (_, i) => ({ id: `t_${i}`, compound: 'soft', grip: 1.0 })) }, null, 2)
      );

      const items: AssetItem[] = [];
      for (let i = 0; i < 82; i++) items.push(makeUnreviewedAsset(`Synty_Props/mesh_${i}.png`));

      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = { ledger: defaultLedger(), items, waveformCache: new Map() };
      const report = detectStudioDrift(ctx, cache, { hasCustomTabs: true });

      const noisy = report.items.find((i) => i.kind === 'noisy-asset-folder');
      assert.ok(noisy?.title.startsWith('Assets/Synty_Props/'));
      const tires = report.items.find((i) => i.targetKey === 'tires.json');
      assert.ok(tires?.title.startsWith('Assets/StreamingAssets/tires.json'));
      assert.equal(
        report.items.some((i) => i.targetKey?.includes('combat/weapons.json')),
        false,
        'Built-in combat/ data must not be flagged as uncovered'
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
