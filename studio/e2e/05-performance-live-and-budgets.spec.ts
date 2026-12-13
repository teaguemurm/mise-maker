import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  E2E_API_URL,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Performance Profiler: Live Telemetry, Asset Budgets & Compare', () => {
  test('inspects static asset budgets, ingests live frames via SSE, saves snapshot, and renders Compare diff', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');

    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      await page.goto('/');
      await page.getByTestId('rail-tab-performance').click();
      await expect(page.getByTestId('perf-verdict-banner')).toBeVisible();
      await expect(page.getByTestId('perf-how-it-works')).toBeVisible();

      // 1. Asset Budgets sub-view scans assets/ cleanly
      await page.getByTestId('perf-subtab-budgets').click();
      await expect(page.getByText('Static Asset & Build Budgets')).toBeVisible();

      // 2. Live Playtest sub-view receives live frames via POST /api/perf/ingest + SSE
      await page.getByTestId('perf-subtab-live').click();

      const ingestResp = await fetch(`${E2E_API_URL}/api/perf/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'phaser',
          scene: 'e2e_arena',
          target_fps: 60,
          frames: [
            { t_ms: 0, frame_ms: 11.2, phases: { physics: 3.1, render: 5.4 }, entities: 24, draw_calls: 12 },
            { t_ms: 16.6, frame_ms: 12.4, phases: { physics: 3.4, render: 5.9 }, entities: 26, draw_calls: 13 },
            { t_ms: 33.3, frame_ms: 24.8, phases: { physics: 13.5, render: 6.1 }, entities: 28, draw_calls: 14 },
          ],
        }),
      });
      expect(ingestResp.ok).toBe(true);

      // Save the live buffer to a docs/perf/*.json snapshot
      const saveBtn = page.getByRole('button', { name: /Save Snapshot/i });
      await expect(saveBtn).toBeEnabled({ timeout: 8000 });
      await saveBtn.click();
      await expect(page.getByText(/Saved docs\/perf\//)).toBeVisible();

      // Switch to Compare view and confirm diff renders cleanly
      await page.getByRole('button', { name: /^Compare/i }).first().click();
      await expect(page.getByText(/Compare Baseline/i)).toBeVisible();

      // Cross-check MCP performance_inspect sees the newly saved snapshot
      const perfMcp = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'performance_inspect',
        arguments: { view: 'overview' },
      });
      const overview = JSON.parse(perfMcp.content[0].text) as { runs: Array<{ file: string }> };
      expect(overview.runs.some((r) => r.file.includes('playtest_perf'))).toBe(true);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
