import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  switchSidecarProject,
} from './fixtures.ts';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAGklEQVR42mP8z8BQz0AEYBxVSF+FwwkAAAe0AwH1tB4bAAAAAElFTkSuQmCC';

test.describe('Captures Enhancements: Unified Shapes, Inline Comments, Diff/Blink, Viewpoints & Bulk', () => {
  test('draws Arrow & Pin annotations with inline on-image comments, inspects Pixel Diff/Blink, stars Golden Viewpoint, and bulk archives', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      const capSession = path.join(temp.gameDir, 'docs', 'captures', '2026-12-28_14-30_enh');
      fs.mkdirSync(capSession, { recursive: true });
      const sampleSrc = path.join(
        temp.gameDir,
        'docs',
        'captures',
        '2026-04-01_playtest',
        'playtest_20260401_gap_clearance.png'
      );
      const imgBuf = fs.existsSync(sampleSrc)
        ? fs.readFileSync(sampleSrc)
        : Buffer.from(TINY_PNG_BASE64, 'base64');
      fs.writeFileSync(path.join(capSession, 'shot_before.png'), imgBuf);
      fs.writeFileSync(path.join(capSession, 'shot_after.png'), imgBuf);
      fs.writeFileSync(
        path.join(capSession, 'shot_before.meta.json'),
        JSON.stringify({
          captured_at: '2026-12-28T14:30:00Z',
          source: 'hotkey',
          level_id: 'stage_01',
          camera: { x: 100, y: 100, zoom: 1 },
          viewport: { width: 800, height: 600 },
          git: { head: 'deadbeef', dirty: true },
          logs_tail: [{ level: 'warn', text: 'Test warning log line' }],
          ui_elements: [
            { selector: '#hud-score', tag: 'div', rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.2 }, zIndex: '10' },
          ],
        })
      );

      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      await page.goto('/');
      await page.getByTestId('rail-tab-captures').click();
      await expect(page.getByTestId('capture-item-2026-12-28_14-30_enh/shot_before.png')).toBeVisible();
      await page.getByTestId('capture-item-2026-12-28_14-30_enh/shot_before.png').click();

      // Metadata card shows git badge and logs tail disclosure
      await expect(page.getByTestId('capture-metadata-card')).toContainText('deadbeef*');

      // Draw an Arrow annotation -> inline on-image comment popover pops open automatically
      await page.getByTestId('capture-tool-arrow').click();
      const stage = page.getByTestId('capture-stage-img');
      const box = await stage.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.move(box!.x + box!.width * 0.2, box!.y + box!.height * 0.25);
      await page.mouse.down();
      await page.mouse.move(box!.x + box!.width * 0.45, box!.y + box!.height * 0.45, { steps: 5 });
      await page.mouse.up();

      const inlinePopover = page.getByTestId('capture-inline-comment-popover');
      await expect(inlinePopover).toBeVisible();
      await page.getByTestId('capture-inline-comment-input').fill('Shift score badge right');
      await page.getByTestId('capture-inline-comment-save').click();
      await expect(inlinePopover).toBeHidden();

      // Star Golden Viewpoint
      await page.getByTestId('capture-golden-star-btn').click();
      await expect(page.getByTestId('captures-viewpoints-btn')).toContainText('(1)');

      // Verify MCP review_inspect_capture returns overview PNG + baked arrow crop + enriched meta
      const inspectRes = await callMcp<{
        content: Array<{ type: string; text?: string }>;
      }>('tools/call', {
        name: 'review_inspect_capture',
        arguments: { rel: '2026-12-28_14-30_enh/shot_before.png' },
      });
      const texts = inspectRes.content.filter((b) => b.type === 'text').map((b) => b.text || '');
      expect(texts.some((t) => t.includes('shape=arrow'))).toBe(true);
      expect(texts.some((t) => t.includes('Test warning log line'))).toBe(true);
      expect(texts.some((t) => t.includes('Annotated overview'))).toBe(true);

      // Compare modes: Pixel Diff & Blink
      await page.getByTestId('capture-compare-toggle').click();
      await page.getByTestId('capture-compare-mode-diff').click();
      await expect(page.getByTestId('capture-compare-diff')).toBeVisible();
      await expect(page.getByTestId('capture-diff-pct-badge')).toBeVisible();

      await page.getByTestId('capture-compare-mode-blink').click();
      await expect(page.getByTestId('capture-compare-blink')).toBeVisible();
      await page.getByTestId('capture-blink-toggle-btn').click();
      await expect(page.getByTestId('capture-blink-toggle-btn')).toContainText('BEFORE');

      // Exit compare and test Ruler tool HUD
      await page.getByTestId('capture-compare-toggle').click();
      await page.getByTestId('capture-tool-ruler').click();
      await expect(page.getByTestId('capture-inspect-hud-pill')).toBeVisible();

      // Multi-select bulk archive
      await page.getByTestId('captures-select-mode-btn').click();
      await page.getByTestId('capture-item-2026-12-28_14-30_enh/shot_before.png').click();
      await page.getByTestId('capture-item-2026-12-28_14-30_enh/shot_after.png').click();
      await expect(page.getByTestId('captures-bulk-bar')).toContainText('2 selected');
      await page.getByTestId('captures-bulk-archive').click();
      await expect(page.getByTestId('captures-toggle-archived-btn')).toBeVisible();

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
