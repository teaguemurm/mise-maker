import { type ChildProcess, spawn } from 'node:child_process';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  E2E_API_URL,
  getFreePort,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Closed Loop: Live Game Capture -> SSE -> Drag Crop -> MCP Inspect & Mark Addressed', () => {
  test('presses \\ in live Cinder Hop game, crops issue in Captures tab, inspects PNG via /mcp, and marks addressed', async ({
    page,
    context,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    const gamePort = await getFreePort();
    let gameProc: ChildProcess | null = null;

    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // Open Mise Maker on Captures tab BEFORE triggering capture
      await page.goto('/');
      await page.getByTestId('rail-tab-captures').click();
      await expect(page.getByPlaceholder('Filter captures or notes… (/)')).toBeVisible();

      // Launch the real TypeScript + Phaser 3 Cinder Hop dev server on a free ephemeral port
      gameProc = spawn('npm', ['run', 'dev', '--', '--port', String(gamePort)], {
        cwd: temp.gameDir,
        env: { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const gameUrl = `http://127.0.0.1:${gamePort}/?miseApi=${encodeURIComponent(E2E_API_URL)}`;
      for (let i = 0; i < 60; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${gamePort}/`);
          if (r.ok) break;
        } catch {
          // wait for Vite server
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      // Open live playable Cinder Hop in a second tab and press '\' to snap a capture
      const gamePage = await context.newPage();
      await gamePage.goto(gameUrl);
      await expect(gamePage.locator('#game canvas')).toBeVisible({ timeout: 10_000 });
      await gamePage.waitForTimeout(500); // let Phaser render initial frames
      await gamePage.keyboard.press('Backslash');
      await gamePage.waitForTimeout(450);
      await gamePage.close();

      // Mise Maker Captures tab should receive the new playtest capture live via SSE (with Repro State!)
      await expect(page.getByText(/cinder_hop_20\d+/i).first()).toBeVisible({ timeout: 8000 });
      await page.getByText(/cinder_hop_20\d+/i).first().click();
      await expect(page.getByTestId('capture-repro-pill')).toBeVisible();

      // Drag a marquee crop box across the rendered screenshot
      const stageImg = page.getByTestId('capture-stage-img');
      await expect(stageImg).toBeVisible();
      const box = await stageImg.boundingBox();
      expect(box).not.toBeNull();
      const sx = box!.x + box!.width * 0.25;
      const sy = box!.y + box!.height * 0.25;
      const ex = box!.x + box!.width * 0.55;
      const ey = box!.y + box!.height * 0.55;

      await page.mouse.move(sx, sy);
      await page.mouse.down();
      await page.mouse.move(ex, ey, { steps: 6 });
      await page.mouse.up();

      // Fill annotation note in the inline composer (auto-saves on blur / Cmd+Enter)
      const noteInput = page.getByPlaceholder("Describe what's wrong or what should change here… (Cmd+Enter saves)");
      await expect(noteInput).toBeVisible();
      await noteInput.fill('Tighten platform edge collision by 2px');
      await noteInput.blur();

      // Wait until /mcp review_get_queue reflects the saved annotation + world_pos
      let capRel = '';
      let annId = '';
      await expect
        .poll(async () => {
          const queueResult = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
            name: 'review_get_queue',
            arguments: { section: 'captures' },
          });
          const queue = JSON.parse(queueResult.content[0].text) as {
            sections: {
              capture_reviews?: Array<{
                rel: string;
                open_annotations: Array<{ id: string; note: string; world_pos?: { x: number; y: number } }>;
              }>;
            };
          };
          const capEntry = (queue.sections.capture_reviews || []).find((c) => /^[^/]+\/cinder_hop_20\d+/.test(c.rel));
          const ann = capEntry?.open_annotations.find((a) =>
            a.note.includes('Tighten platform edge collision by 2px')
          );
          if (capEntry && ann && ann.world_pos) {
            capRel = capEntry.rel;
            annId = ann.id;
            return true;
          }
          return false;
        })
        .toBe(true);

      const inspectResult = await callMcp<{
        content: Array<{ type: string; data?: string; mimeType?: string; text?: string }>;
      }>('tools/call', {
        name: 'review_inspect_capture',
        arguments: {
          rel: capRel,
          annotationId: annId,
          includeCrops: true,
          includeFullImage: false,
        },
      });
      const imgBlock = inspectResult.content.find((b) => b.type === 'image');
      expect(imgBlock).toBeTruthy();
      expect(imgBlock!.mimeType).toBe('image/png');
      expect((imgBlock!.data || '').length).toBeGreaterThan(50);
      const metaText = inspectResult.content.find((b) => b.type === 'text')?.text || '{}';
      const inspectedPayload = JSON.parse(metaText) as { meta?: { repro?: { seed?: number } } };
      expect(inspectedPayload.meta?.repro?.seed).toBe(42);

      // Call review_mark_addressed via MCP with verificationCapture + runVerify=true
      const markResult = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'capture_reviews',
          key: capRel,
          annotationId: annId,
          summary: 'Adjusted ledge collider inset by 2px.',
          verificationCapture: capRel,
          runVerify: true,
        },
      });
      const marked = JSON.parse(markResult.content[0].text) as {
        ok: boolean;
        updated: { agent_fix: { summary: string; verification_capture?: string } };
        verify?: { ok: boolean };
      };
      expect(marked.ok).toBe(true);
      expect(marked.updated.agent_fix.summary).toBe('Adjusted ledge collider inset by 2px.');
      expect(marked.updated.agent_fix.verification_capture).toBe(capRel);
      expect(marked.verify?.ok).toBe(true);

      // Live SSE updates the two-bucket Re-Verify badge & inline AgentFixBanner without page reload
      await expect(page.getByTestId('reverify-badge')).toBeVisible({ timeout: 8000 });
      await expect(page.getByTestId('agent-fix-banner').first()).toBeVisible();

      // Open Before / After Swipe Comparison and toggle Side-by-Side
      await page.getByTestId('agent-fix-banner').first().getByRole('button', { name: 'Compare Before/After' }).click();
      await expect(page.getByTestId('capture-compare-swipe')).toBeVisible();
      await page.getByTestId('capture-compare-mode-side').click();
      await expect(page.getByTestId('capture-compare-side')).toBeVisible();
      await page.getByTestId('capture-compare-toggle').click();

      // Open Human <-> Agent Review Queue drawer (side-by-side split), verify smoke check Passed, and Approve ✓
      await page.getByTestId('topbar-review-queue-btn').click();
      await expect(page.getByTestId('review-inbox-drawer')).toBeVisible();
      await expect(page.getByTestId('inbox-col-reverify')).toBeVisible();
      await expect(page.getByTestId('inbox-col-agent')).toBeVisible();
      await expect(page.getByTestId('inbox-smoke-bar')).toContainText('Passed');
      await expect(page.getByTestId('inbox-col-reverify')).toContainText('Adjusted ledge collider inset by 2px.');
      await page.getByTestId('inbox-col-reverify').getByRole('button', { name: 'Approve ✓' }).first().click();
      await expect(page.getByTestId('reverify-badge')).toHaveCount(0, { timeout: 8000 });

      watcher.assertClean();
    } finally {
      if (gameProc && gameProc.exitCode === null) {
        gameProc.kill('SIGTERM');
      }
      temp.cleanup();
    }
  });
});
