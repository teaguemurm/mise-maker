import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Custom Tabs: Live ESM Hot-Reload & MCP Self-Healing Loop', () => {
  test('hot-reloads compile errors, runtime boundary errors, and recovery while syncing MCP custom_tabs_inspect', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('hexbound');
    const deckPath = path.join(temp.gameDir, '.mise-maker', 'tabs', 'deck-curve.tsx');
    const originalSource = fs.readFileSync(deckPath, 'utf-8');

    try {
      await switchSidecarProject(temp.gameDir);
      // Allow intentional error logs when we trigger a deliberate runtime throw in CustomTabBoundary
      const watcher = attachErrorWatchers(page, {
        allowConsolePatterns: [/Intentional E2E runtime boom/, /The above error occurred/],
      });

      await page.goto('/');
      await page.getByTestId('rail-tab-deck-curve').click();
      await expect(page.getByText('Hexbound Cost Curve & Efficiency Outliers')).toBeVisible();

      // 1. Check MCP Settings badge shows MCP Ready + MCP Summary
      await page.getByTestId('rail-tab-pipeline').click();
      await expect(page.getByText(/MCP Ready \(100%\)/)).toBeVisible();
      await expect(page.getByText('MCP Summary')).toBeVisible();
      await page.getByTestId('rail-tab-deck-curve').click();

      // 2. Inject a compile error on disk -> browser hot-reloads into CustomTabErrorCard without reload
      fs.writeFileSync(
        deckPath,
        `export const tabMeta = { id: 'deck-curve', label: 'Deck Curve', description: 'Broken' };
export default function Broken( { return <div>; }`,
        'utf-8'
      );
      await expect(page.getByText('Custom Tab Compile Error')).toBeVisible({ timeout: 8000 });

      const compileErrMcp = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'custom_tabs_inspect',
        arguments: { tabId: 'deck-curve' },
      });
      const compileErrParsed = JSON.parse(compileErrMcp.content[0].text) as {
        tab: { compileError?: string; mcpReadiness: { ready: boolean } };
      };
      expect(compileErrParsed.tab.compileError).toBeTruthy();
      expect(compileErrParsed.tab.mcpReadiness.ready).toBe(false);

      // 3. Inject a valid-JSX runtime crash -> CustomTabBoundary reports it to sidecar -> MCP sees runtimeError
      fs.writeFileSync(
        deckPath,
        `import React from 'react';
export const tabMeta = { id: 'deck-curve', label: 'Deck Curve', description: 'Crash test' };
export default function CrashTab() { throw new Error('Intentional E2E runtime boom'); }`,
        'utf-8'
      );
      await expect(page.getByText('Custom Tab Runtime Error')).toBeVisible({ timeout: 8000 });

      await expect
        .poll(async () => {
          const r = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
            name: 'custom_tabs_inspect',
            arguments: { tabId: 'deck-curve' },
          });
          const p = JSON.parse(r.content[0].text) as { tab: { runtimeError?: { message: string } | null } };
          return p.tab.runtimeError?.message || '';
        })
        .toContain('Intentional E2E runtime boom');

      // Rail shows quiet Signal Red dot & Project Home surfaces calm error callout
      await expect(page.getByTestId('rail-error-dot-deck-curve')).toBeVisible({ timeout: 8000 });
      await page.getByTestId('rail-tab-home').click();
      await expect(page.getByTestId('home-custom-tab-error-deck-curve')).toBeVisible({ timeout: 8000 });
      await expect(page.getByTestId('home-custom-tab-error-deck-curve')).toContainText('Intentional E2E runtime boom');
      await page.getByTestId('rail-tab-deck-curve').click();

      // 3b. Verify 1-arg useCustomReview(tabId) resolves ledgerApi automatically via CustomTabLedgerContext
      fs.writeFileSync(
        deckPath,
        `import React from 'react';
import { useCustomReview } from '@mise-maker/sdk';
export const tabMeta = { id: 'deck-curve', label: 'Deck Curve', description: 'Context test' };
export default function OneArgTab() {
  const { getReview } = useCustomReview('deck-curve');
  return <div data-testid="one-arg-review-ok">One-arg status: {getReview('test').status}</div>;
}`,
        'utf-8'
      );
      await expect(page.getByTestId('one-arg-review-ok')).toContainText('One-arg status: unreviewed', {
        timeout: 8000,
      });
      await expect(page.getByTestId('rail-error-dot-deck-curve')).toHaveCount(0);

      // 4. Restore valid deck-curve.tsx -> live hot-reload recovers + MCP summary passes
      fs.writeFileSync(deckPath, originalSource, 'utf-8');
      await expect(page.getByText('Hexbound Cost Curve & Efficiency Outliers')).toBeVisible({
        timeout: 8000,
      });

      const healedMcp = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'custom_tabs_inspect',
        arguments: { tabId: 'deck-curve', includeSummary: true },
      });
      const healed = JSON.parse(healedMcp.content[0].text) as {
        tab: { compileError?: string; runtimeError?: unknown; mcpReadiness: { ready: boolean } };
        computedSummary: { available: boolean; summary: { cardCount: number } };
      };
      expect(healed.tab.compileError).toBeUndefined();
      expect(healed.tab.runtimeError).toBeNull();
      expect(healed.tab.mcpReadiness.ready).toBe(true);
      expect(healed.computedSummary.available).toBe(true);
      expect(healed.computedSummary.summary.cardCount).toBeGreaterThan(0);

      expect(watcher.failedApiCalls).toEqual([]);
    } finally {
      temp.cleanup();
    }
  });
});
