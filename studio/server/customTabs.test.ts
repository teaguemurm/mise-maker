import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadStudioContextForDir } from './config.ts';
import { getCompiledCustomTabBundle, listCustomTabs } from './customTabs.ts';
import { type LedgerStateCache, readLedgerSync, updateCustomSectionVerdict } from './ledger.ts';

function makeTempGame(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-customtabs-test-'));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.mise-maker', 'tabs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify(
      {
        project: 'custom-tabs-test',
        title: 'Custom Tabs Test',
        genre: 'strategy-puzzle',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['assets', 'tuning', 'deck-balancer', 'captures', 'pipeline'],
        dataFormat: 'json',
      },
      null,
      2
    ),
    'utf-8'
  );
  return dir;
}

describe('per-game custom tabs compiler & custom review ledger', () => {
  it('compiles .mise-maker/tabs/*.tsx with @mise-maker/sdk shim and bundles _helper.ts cleanly', async () => {
    const dir = makeTempGame();
    try {
      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'tabs', '_math.ts'),
        'export function powerRatio(power: number, cost: number) { return cost > 0 ? power / cost : power; }\n',
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'tabs', 'deck-balancer.tsx'),
        [
          "import React, { useState } from 'react';",
          "import { SplitInspector, VerdictPanel, useCustomReview, useGameData } from '@mise-maker/sdk';",
          "import { powerRatio } from './_math';",
          '',
          'export const tabMeta = {',
          "  id: 'deck-balancer',",
          "  label: 'Deck Balancer',",
          "  description: 'Balance card power curves.',",
          '};',
          '',
          'export default function DeckBalancerTab(ctx: any) {',
          '  const [count, setCount] = useState(1);',
          "  const { data } = useGameData('cards.json');",
          '  const { getReview, setVerdict } = useCustomReview(tabMeta.id, ctx.ledgerApi);',
          '  const ratio = powerRatio(count * 5, 2);',
          '  return (',
          '    <SplitInspector',
          '      left={<button onClick={() => setCount(count + 1)}>Ratio: {ratio}</button>}',
          '      center={<div>{JSON.stringify(data)}</div>}',
          '      right={<VerdictPanel title="Card" modality="tuning" status={getReview("c1").status} tags={[]} note="" onChange={(p) => setVerdict("c1", p)} />}',
          '    />',
          '  );',
          '}',
        ].join('\n'),
        'utf-8'
      );

      const ctx = loadStudioContextForDir(dir);
      const listed = await listCustomTabs(ctx);
      // Helper file _math.ts must NOT appear as a tab
      assert.equal(listed.tabs.length, 1);
      assert.equal(listed.tabs[0].id, 'deck-balancer');
      assert.equal(listed.tabs[0].label, 'Deck Balancer');
      assert.equal(listed.tabs[0].description, 'Balance card power curves.');
      assert.equal(listed.tabs[0].compileError, undefined);

      const bundle = await getCompiledCustomTabBundle(ctx, 'deck-balancer.js');
      assert.ok(bundle);
      assert.match(bundle.code, /window\.__MISE_MAKER_SDK__/);
      assert.match(bundle.code, /powerRatio/);
      assert.match(bundle.code, /Deck Balancer/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('captures compile errors per tab without breaking valid sibling tabs', async () => {
    const dir = makeTempGame();
    try {
      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'tabs', 'good-tab.tsx'),
        [
          "import React from 'react';",
          "export const tabMeta = { id: 'good-tab', label: 'Good Tab', description: 'Works' };",
          'export default function GoodTab() { return <div>OK</div>; }',
        ].join('\n'),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'tabs', 'broken-tab.tsx'),
        'export const tabMeta = { id: "broken-tab", label: "Broken Tab" };\nexport default function Broken( { return <div>; }\n',
        'utf-8'
      );

      const ctx = loadStudioContextForDir(dir);
      const listed = await listCustomTabs(ctx);
      assert.equal(listed.tabs.length, 2);
      const good = listed.tabs.find((t) => t.id === 'good-tab');
      const broken = listed.tabs.find((t) => t.id === 'broken-tab');
      assert.ok(good && !good.compileError);
      assert.ok(broken && typeof broken.compileError === 'string' && broken.compileError.length > 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists custom_reviews[tabId][key] atomically in docs/review_ledger.json', () => {
    const dir = makeTempGame();
    try {
      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = {
        ledger: readLedgerSync(ctx.ledgerPath),
        items: [],
        waveformCache: new Map(),
      };
      const saved = updateCustomSectionVerdict(ctx, cache, 'deck-balancer', {
        key: 'fireball',
        status: 'edit',
        tags: ['overpowered'],
        note: 'Reduce damage from 14 to 10.',
      });
      assert.equal(saved.custom_reviews['deck-balancer'].fireball.status, 'edit');
      assert.deepEqual(saved.custom_reviews['deck-balancer'].fireball.tags, ['overpowered']);

      const reloaded = readLedgerSync(ctx.ledgerPath);
      assert.equal(reloaded.custom_reviews['deck-balancer'].fireball.note, 'Reduce damage from 14 to 10.');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
