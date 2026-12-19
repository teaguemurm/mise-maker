import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Per-Project Review Queues & Active Filters', () => {
  test('shows per-project queue badges, updates background badge live via MCP without hijacking UI, and filters active queue items', async ({
    page,
  }) => {
    const tempA = cloneExampleToTemp('cinder-hop');
    const tempB = cloneExampleToTemp('cinder-hop');

    try {
      const cfgA = JSON.parse(fs.readFileSync(path.join(tempA.gameDir, 'studio.config.json'), 'utf-8')) as Record<string, unknown>;
      cfgA.project = 'e2e-queue-alpha';
      cfgA.title = 'Queue Alpha';
      fs.writeFileSync(path.join(tempA.gameDir, 'studio.config.json'), JSON.stringify(cfgA, null, 2), 'utf-8');

      const cfgB = JSON.parse(fs.readFileSync(path.join(tempB.gameDir, 'studio.config.json'), 'utf-8')) as Record<string, unknown>;
      cfgB.project = 'e2e-queue-beta';
      cfgB.title = 'Queue Beta';
      fs.writeFileSync(path.join(tempB.gameDir, 'studio.config.json'), JSON.stringify(cfgB, null, 2), 'utf-8');

      // Seed Alpha with multiple sections & categories so active filter bar renders
      fs.writeFileSync(
        path.join(tempA.gameDir, 'docs', 'review_ledger.json'),
        JSON.stringify(
          {
            version: 1,
            updated_at: '2026-01-01T00:00:00.000Z',
            general_notes: [
              {
                id: 'alpha-audio-1',
                scope: 'game',
                category: 'Audio',
                note: 'Soften landing chime volume',
                status: 'open',
                created_at: '2026-01-01T00:00:00.000Z',
                updated_at: '2026-01-01T00:00:00.000Z',
              },
              {
                id: 'alpha-visual-1',
                scope: 'game',
                category: 'Visual',
                note: 'Brighten jump dust trail',
                status: 'open',
                created_at: '2026-01-01T00:00:00.000Z',
                updated_at: '2026-01-01T00:00:00.000Z',
              },
            ],
            data_reviews: {
              'movement.json': {
                status: 'edit',
                tags: [],
                note: 'Alpha speed tweak',
                updated_at: '2026-01-01T00:00:00.000Z',
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      // Seed Beta with 1 open item (so it appears in the switcher via recent registry)
      fs.writeFileSync(
        path.join(tempB.gameDir, 'docs', 'review_ledger.json'),
        JSON.stringify(
          {
            version: 1,
            updated_at: '2026-01-01T00:00:00.000Z',
            data_reviews: {
              'movement.json': {
                status: 'edit',
                tags: [],
                note: 'Beta gravity tweak',
                updated_at: '2026-01-01T00:00:00.000Z',
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      // Register Beta then switch active back to Alpha
      await switchSidecarProject(tempB.gameDir);
      await switchSidecarProject(tempA.gameDir);

      const watcher = attachErrorWatchers(page);
      await page.goto('/');
      await page.getByTestId('rail-tab-review').click();
      await expect(page.getByTestId('review-tab-agent')).toHaveAttribute('aria-selected', 'true');

      // Active filter bar appears automatically (Notes + Tuning, Audio + Visual)
      await expect(page.getByTestId('review-active-filter-bar')).toBeVisible();
      await page.getByTestId('review-filter-category-audio').click();
      await expect(page.getByText('Soften landing chime volume')).toBeVisible();
      await expect(page.getByText('Brighten jump dust trail')).toBeHidden();
      await expect(page.getByText('Alpha speed tweak')).toBeHidden();
      await page.getByTestId('review-filter-clear-btn').click();
      await expect(page.getByText('Alpha speed tweak')).toBeVisible();

      // Switcher dot indicates other project (Beta) has pending work
      await expect(page.getByTestId('project-switcher-other-queue-dot')).toBeVisible();

      // Mark Beta item addressed in background via MCP gameDir override -> active UI MUST stay on Alpha
      const markRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          gameDir: tempB.gameDir,
          section: 'data_reviews',
          key: 'movement.json',
          summary: 'Adjusted Beta gravity curve',
        },
      });
      expect(markRes.content[0].text).toContain('e2e-queue-beta');
      await expect(page.getByTestId('project-switcher-trigger')).toContainText('Queue Alpha');

      // Open Project Switcher and confirm Beta's cyan verify badge updated live (1)
      await page.getByTestId('project-switcher-trigger').click();
      await expect(page.getByTestId('switcher-queue-verify-e2e-queue-beta')).toHaveText('1');
      await expect(page.getByTestId('switcher-queue-agent-e2e-queue-alpha')).toHaveText('3');

      // Switch to Beta -> Review & Notes swaps to Beta's queue and shows the ready-to-verify item
      await page.getByTestId('project-switcher-popover').getByText('Queue Beta').click();
      await expect(page.getByTestId('project-switcher-trigger')).toContainText('Queue Beta');
      await expect(page.getByText('Adjusted Beta gravity curve')).toBeVisible();
      await expect(page.getByText('Soften landing chime volume')).toBeHidden();

      watcher.assertClean();
    } finally {
      tempA.cleanup();
      tempB.cleanup();
    }
  });
});
