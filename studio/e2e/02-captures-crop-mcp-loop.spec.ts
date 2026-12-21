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
        detached: process.platform !== 'win32',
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

      // Re-open on crop preserves the previous agent reply and exposes an inline Undo button
      await page.getByTestId('agent-fix-banner').first().getByRole('button', { name: 'Re-open', exact: true }).click();
      await expect(page.getByTestId(`capture-crop-prev-reply-${annId}`)).toContainText(
        'Adjusted ledge collider inset by 2px.',
        { timeout: 8000 }
      );
      await expect(page.getByTestId(`capture-crop-undo-bar-${annId}`)).toBeVisible();
      await page.getByTestId(`capture-crop-undo-btn-${annId}`).click();
      await expect(page.getByTestId('agent-fix-banner').first()).toBeVisible({ timeout: 8000 });

      // Open Before / After Swipe Comparison and toggle Side-by-Side
      await page.getByTestId('agent-fix-banner').first().getByRole('button', { name: 'Compare Before/After' }).click();
      await expect(page.getByTestId('capture-compare-swipe')).toBeVisible();
      await page.getByTestId('capture-compare-mode-side').click();
      await expect(page.getByTestId('capture-compare-side')).toBeVisible();
      await page.getByTestId('capture-compare-toggle').click();

      // Open Human <-> Agent Review Queue drawer, verify two-column layout, MCP status strip & Playtest toggle, and Resolve auto-archiving the final open issue
      await page.getByTestId('topbar-review-queue-btn').click();
      await expect(page.getByTestId('review-inbox-drawer')).toBeVisible();
      const reverifyColEl = page.getByTestId('inbox-col-reverify');
      const agentColEl = page.getByTestId('inbox-col-agent');
      await expect(reverifyColEl).toBeVisible();
      await expect(agentColEl).toBeVisible();
      const [reverifyBox, agentBox] = await Promise.all([reverifyColEl.boundingBox(), agentColEl.boundingBox()]);
      expect(reverifyBox).toBeTruthy();
      expect(agentBox).toBeTruthy();
      expect(agentBox!.x).toBeGreaterThanOrEqual(reverifyBox!.x + reverifyBox!.width - 2);
      expect(Math.abs(agentBox!.y - reverifyBox!.y)).toBeLessThanOrEqual(2);
      await expect(page.getByTestId('inbox-status-bar')).toBeVisible();
      await expect(page.getByTestId('inbox-playtest-toggle')).toBeVisible();
      const cropReverifyCard = page.getByTestId(`reverify-item-capture_ann:${capRel}:${annId}`);
      await expect(cropReverifyCard).toBeVisible();
      await expect(cropReverifyCard).toContainText('Adjusted ledge collider inset by 2px.');
      await expect(cropReverifyCard.getByRole('button', { name: 'Resolve & Archive', exact: true })).toHaveCount(0);
      await cropReverifyCard.getByRole('button', { name: 'Resolve', exact: true }).click();
      await expect(cropReverifyCard).toHaveCount(0, { timeout: 8000 });
      await expect(page.getByTestId('captures-toggle-archived-btn')).toContainText('Archived (1)', { timeout: 8000 });

      watcher.assertClean();
    } finally {
      if (gameProc && gameProc.exitCode === null) {
        const exited = new Promise<void>((resolve) => {
          gameProc!.once('exit', () => resolve());
        });
        const pid = gameProc.pid;
        try {
          if (process.platform !== 'win32' && pid) {
            process.kill(-pid, 'SIGTERM');
          } else {
            gameProc.kill('SIGTERM');
          }
        } catch {
          // process already gone
        }
        await Promise.race([exited, new Promise((r) => setTimeout(r, 2500))]);
        if (gameProc.exitCode === null) {
          try {
            if (process.platform !== 'win32' && pid) {
              process.kill(-pid, 'SIGKILL');
            } else {
              gameProc.kill('SIGKILL');
            }
          } catch {
            // process already gone
          }
        }
      }
      temp.cleanup();
    }
  });

  test('supports independent whole-screenshot + crop tasks, two-click Remove, first-class General Feedback MCP loop, and archived session exclusion', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    const tinyPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // Ingest a fresh playtest screenshot into a dedicated session
      const ingestResp = await fetch(`${E2E_API_URL}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pngBase64: tinyPng,
          namePrefix: 'multi_task',
          session: '2026-12-13_20-24',
          meta: { level_id: 'stage_01', source: 'studio' },
        }),
      });
      expect(ingestResp.ok).toBe(true);
      const ingested = (await ingestResp.json()) as { rel: string; session: string };

      // Attach a crop annotation AND a whole-screenshot note on the SAME screenshot
      const annResp = await fetch(`${E2E_API_URL}/api/ledger/capture/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: ingested.rel,
          annotation: {
            crop: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 },
            category: 'collision',
            note: 'Cannot shoot barrels',
            status: 'open',
          },
        }),
      });
      expect(annResp.ok).toBe(true);
      const annData = (await annResp.json()) as { annotation: { id: string } };

      await page.goto('/');
      await page.getByTestId('rail-tab-captures').click();
      // Whole-Screenshot Feedback uses Open/Resolve triage (no Redo/Defer/Clean buttons or R/D hotkeys)
      await expect(page.getByRole('button', { name: /^Redo\b/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Defer\b/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Clean\b/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Open\s+E$/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Resolve\s+A$/ })).toBeVisible();
      await page.keyboard.press('r');
      await page.keyboard.press('d');
      await expect(page.getByText('Replace')).toHaveCount(0);

      const wholeInput = page.getByTestId('capture-whole-note-input');
      await expect(wholeInput).toBeVisible();
      await wholeInput.fill('Overall arena lighting is too dim');
      await wholeInput.blur();

      // Open Review Queue drawer -> both tasks (Whole screenshot + Crop #1) appear independently in Agent Queue
      await page.getByTestId('topbar-review-queue-btn').click();
      const agentCol = page.getByTestId('inbox-col-agent');
      await expect(agentCol).toBeVisible();
      await expect(agentCol).toContainText('Whole screenshot');
      await expect(agentCol).toContainText('Overall arena lighting is too dim');
      await expect(agentCol).toContainText('Cannot shoot barrels');
      const wholeCaptureCard = page.getByTestId(`agent-item-capture:${ingested.rel}`);
      await expect(wholeCaptureCard).toContainText('Open');
      await expect(wholeCaptureCard).not.toContainText('Needs edit');

      // Two-click inline Remove on the crop task (Cancel first, then Confirm remove)
      const cropUid = `capture_ann:${ingested.rel}:${annData.annotation.id}`;
      await page.getByTestId(`agent-remove-btn-${cropUid}`).click();
      await expect(page.getByTestId(`agent-confirm-remove-btn-${cropUid}`)).toBeVisible();
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByTestId(`agent-confirm-remove-btn-${cropUid}`)).toHaveCount(0);

      await page.getByTestId(`agent-remove-btn-${cropUid}`).click();
      await page.getByTestId(`agent-confirm-remove-btn-${cropUid}`).click();
      await expect(agentCol).not.toContainText('Cannot shoot barrels');
      // Whole-screenshot task stays intact
      await expect(agentCol).toContainText('Overall arena lighting is too dim');

      // Archive the capture session -> whole-screenshot task disappears from Agent Queue immediately
      const archResp = await fetch(`${E2E_API_URL}/api/captures/session/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: ingested.session, archived: true }),
      });
      expect(archResp.ok).toBe(true);
      await expect(agentCol).not.toContainText('Overall arena lighting is too dim', { timeout: 8000 });

      // Add a first-class General Feedback note right inside Review Queue
      await page.getByTestId('general-note-category').selectOption('Gameplay');
      await page.getByTestId('general-note-input').fill('Show extraction progress ring around the zone');
      await page.getByTestId('general-note-add-btn').click();
      await expect(agentCol).toContainText('Show extraction progress ring around the zone');

      // Categories in the queue are collapsible and remember their collapsed state
      const generalToggle = page.getByTestId('inbox-category-toggle-agent-general');
      await expect(generalToggle).toHaveAttribute('aria-expanded', 'true');
      await generalToggle.click();
      await expect(generalToggle).toHaveAttribute('aria-expanded', 'false');
      await expect(agentCol).not.toContainText('Show extraction progress ring around the zone');
      await generalToggle.click();
      await expect(generalToggle).toHaveAttribute('aria-expanded', 'true');
      await expect(agentCol).toContainText('Show extraction progress ring around the zone');

      // Fetch open queue via MCP and mark the general note addressed
      const qRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_get_queue',
        arguments: { section: 'general' },
      });
      const qData = JSON.parse(qRes.content[0].text) as {
        sections?: { general_notes?: Array<{ id: string; note: string }> };
      };
      const note = (qData.sections?.general_notes || []).find((n) =>
        n.note.includes('extraction progress ring')
      );
      expect(note).toBeTruthy();

      const markRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'general_notes',
          key: note!.id,
          summary: 'Added radial shader fill + countdown ring on extraction beacon.',
        },
      });
      expect(JSON.parse(markRes.content[0].text).ok).toBe(true);

      // Live SSE moves the General Feedback note to Your Review -> Approve
      const reverifyCol = page.getByTestId('inbox-col-reverify');
      const noteReverifyCard = page.getByTestId(`reverify-item-general_notes:${note!.id}`);
      await expect(noteReverifyCard).toContainText('Added radial shader fill + countdown ring on extraction beacon.', {
        timeout: 8000,
      });
      await noteReverifyCard.getByRole('button', { name: 'Approve', exact: true }).click();
      await expect(noteReverifyCard).toHaveCount(0, { timeout: 8000 });
      await expect(reverifyCol).not.toContainText('extraction progress ring', { timeout: 8000 });

      // Mini Queue drawer shortcut opens the full Review & Notes page
      await page.getByTestId('inbox-open-full-btn').click();
      await expect(page.getByTestId('review-notes-tab')).toBeVisible();
      await expect(page.getByTestId('review-inbox-drawer')).toHaveCount(0);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('verifies Before/After comparison (Swipe slider, Swap, Side-by-Side, and Previous agent reply Compare) across two distinct captures', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    // 2x2 valid PNGs (distinct bytes)
    const pngBefore =
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR42mP8z8DAwMDAxMDAAAQAAzEBAAH4H1sAAAAASUVORK5CYII=';
    const pngAfter =
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR42mNkYGBgYGBhYGBgAAIAAA0AAQH8f9SAAAAASUVORK5CYII=';

    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      const beforeResp = await fetch(`${E2E_API_URL}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pngBase64: pngBefore,
          namePrefix: 'before_shot',
          session: '2026-12-14_21-00',
          meta: { level_id: 'stage_01', source: 'studio' },
        }),
      });
      expect(beforeResp.ok).toBe(true);
      const beforeCap = (await beforeResp.json()) as { rel: string };

      await new Promise((r) => setTimeout(r, 30));

      const afterResp = await fetch(`${E2E_API_URL}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pngBase64: pngAfter,
          namePrefix: 'after_shot',
          session: '2026-12-14_21-00',
          meta: { level_id: 'stage_01', source: 'studio' },
        }),
      });
      expect(afterResp.ok).toBe(true);
      const afterCap = (await afterResp.json()) as { rel: string };

      // Open whole-screenshot feedback on before_shot, then mark addressed with verificationCapture = after_shot
      await fetch(`${E2E_API_URL}/api/ledger/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: beforeCap.rel,
          status: 'edit',
          note: 'Fix reload indicator bar',
        }),
      });
      const markRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'capture_reviews',
          key: beforeCap.rel,
          summary: 'Removed extra reload bar and kept radial circle.',
          verificationCapture: afterCap.rel,
        },
      });
      expect(JSON.parse(markRes.content[0].text).ok).toBe(true);

      await page.goto('/');
      await page.getByTestId('rail-tab-captures').click();
      await page.getByText(/before_shot/i).first().click();

      const fixBanner = page.getByTestId('agent-fix-banner').first();
      await expect(fixBanner).toBeVisible();
      await fixBanner.getByRole('button', { name: 'Compare Before/After' }).click();

      // Swipe mode: both BEFORE and AFTER images load cleanly with distinct URLs, and slider adjusts clipPath
      const swipeStage = page.getByTestId('capture-compare-swipe');
      await expect(swipeStage).toBeVisible();
      await expect(swipeStage).toContainText(/BEFORE · before_shot/);
      await expect(swipeStage).toContainText(/AFTER · after_shot/);
      const swipeImgs = await swipeStage.locator('img').evaluateAll((els) =>
        els.map((el) => {
          const img = el as HTMLImageElement;
          return {
            src: img.getAttribute('src') || '',
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            clipPath: img.style.clipPath || '',
          };
        })
      );
      expect(swipeImgs).toHaveLength(2);
      expect(swipeImgs[0].naturalWidth).toBeGreaterThan(0);
      expect(swipeImgs[1].naturalWidth).toBeGreaterThan(0);
      expect(swipeImgs[0].src).not.toBe(swipeImgs[1].src);
      expect(swipeImgs[1].clipPath).toContain('50%');

      await page.getByTestId('capture-compare-slider').fill('25');
      await expect(swipeStage).toContainText('After (75%)');
      const clippedAfter = await swipeStage
        .locator('img')
        .nth(1)
        .evaluate((el) => (el as HTMLImageElement).style.clipPath);
      expect(clippedAfter).toContain('25%');

      // Swap flips BEFORE and AFTER
      await page.getByTestId('capture-compare-swap').click();
      await expect(swipeStage).toContainText(/BEFORE · after_shot/);
      await expect(swipeStage).toContainText(/AFTER · before_shot/);

      // Side-by-Side mode renders both images
      await page.getByTestId('capture-compare-mode-side').click();
      const sideStage = page.getByTestId('capture-compare-side');
      await expect(sideStage).toBeVisible();
      await expect(sideStage).toContainText(/BEFORE · after_shot/);
      await expect(sideStage).toContainText(/AFTER · before_shot/);
      const sideWidths = await sideStage
        .locator('img')
        .evaluateAll((els) => els.map((el) => (el as HTMLImageElement).naturalWidth));
      expect(sideWidths).toEqual([2, 2]);

      // Exit compare, Re-open, then verify Previous agent reply Compare button still opens comparison
      await page.getByTestId('capture-compare-toggle').click();
      await fixBanner.getByRole('button', { name: 'Re-open', exact: true }).click();
      const prevReply = page.getByTestId('capture-whole-prev-reply');
      await expect(prevReply).toBeVisible();
      await prevReply.getByRole('button', { name: 'Compare', exact: true }).click();
      await expect(page.getByTestId('capture-compare-swipe')).toBeVisible();
      await expect(page.getByTestId('capture-compare-swipe')).toContainText(/AFTER · after_shot/);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('guards manual archive on open captures, auto-archives on final resolved issue with Undo, removes feedback tags, and renders inline voice dictation UI', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      const pngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR42mP8z8BQz0AEABsBAf9n7l2NAAAAAElFTkSuQmCC';
      const ingResp = await fetch(`${E2E_API_URL}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pngBase64,
          namePrefix: 'multi_guard',
          meta: { level_id: 'arena', source: 'hotkey' },
        }),
      });
      const ing = (await ingResp.json()) as { ok: boolean; rel: string };
      expect(ing.ok).toBe(true);

      // Add 2 open issues on the same capture: whole-capture note + 1 crop annotation
      await fetch(`${E2E_API_URL}/api/ledger/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rel: ing.rel, status: 'edit', note: 'Whole frame dark' }),
      });
      const annResp = await fetch(`${E2E_API_URL}/api/ledger/capture/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: ing.rel,
          annotation: {
            crop: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 },
            category: 'visual',
            note: 'Torch clips arch',
            status: 'open',
          },
        }),
      });
      const annData = (await annResp.json()) as { annotation: { id: string } };
      const annId = annData.annotation.id;

      // Server API blocks manual archive with 409 while open issues remain
      const blockedArchiveResp = await fetch(`${E2E_API_URL}/api/captures/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rel: ing.rel, archived: true }),
      });
      expect(blockedArchiveResp.status).toBe(409);

      await page.goto('/');
      await page.getByTestId('rail-tab-captures').click();
      await expect(page.getByTestId(`capture-item-${ing.rel}`)).toBeVisible({ timeout: 8000 });
      await page.getByTestId(`capture-item-${ing.rel}`).click();

      // Manual Archive button is disabled while open issues remain
      await expect(page.getByTestId('capture-archive-btn')).toBeDisabled();

      // Built-in quick tag chips (e.g. "clipping", "misaligned") are removed from Captures crop cards
      await expect(page.getByRole('button', { name: 'clipping', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'misaligned', exact: true })).toHaveCount(0);

      // Voice dictation buttons render cleanly on Captures whole-frame and crop cards
      await expect(page.getByTestId('capture-whole-voice-btn')).toBeVisible();
      await expect(page.getByTestId(`capture-crop-voice-btn-${annId}`)).toBeVisible();

      // Resolve whole-frame issue (#1 of 2) -> capture must STAY active (not auto-archived)
      await page.locator('button.triage-btn[data-verdict="resolved"]').click();
      await expect(page.getByTestId(`capture-item-${ing.rel}`)).toBeVisible();
      await expect(page.getByTestId('capture-archive-btn')).toBeDisabled();

      // Resolve crop annotation (#2 of 2, final open issue) -> capture auto-archives with Undo
      await page.getByRole('button', { name: 'Open', exact: true }).last().click();
      await expect(page.getByTestId('captures-toggle-archived-btn')).toContainText('Archived (1)', { timeout: 8000 });
      await expect(page.getByTestId('capture-banner-undo-btn')).toBeVisible({ timeout: 5000 });

      // Click Undo -> restores capture out of _archive/ back into active list
      await page.getByTestId('capture-banner-undo-btn').click();
      await expect(page.getByTestId(`capture-item-${ing.rel}`)).toBeVisible({ timeout: 8000 });

      // Verify Assets VerdictPanel has no feedback tags and shows inline voice dictation button
      await page.getByTestId('rail-tab-assets').click();
      await expect(page.getByTestId('verdict-voice-btn')).toBeVisible({ timeout: 8000 });
      await expect(page.getByRole('button', { name: 'edge-fringe', exact: true })).toHaveCount(0);

      // Verify Review & Notes composer shows inline voice dictation button (on Agent Review tab)
      await page.getByTestId('rail-tab-review').click();
      await page.getByTestId('review-tab-agent').click();
      await expect(page.getByTestId('review-note-voice-btn')).toBeVisible({ timeout: 8000 });

      // Verify Settings -> Studio shows VoiceSettingsCard
      await page.getByTestId('rail-tab-pipeline').click();
      await expect(page.getByTestId('voice-settings-card')).toBeVisible({ timeout: 8000 });
      await expect(page.getByTestId('voice-provider-select')).toBeVisible();

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
