import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  E2E_API_URL,
  getFreePort,
  switchSidecarProject,
} from './fixtures.ts';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test.describe('Deep-Link Selection, Issue Capture Display & Game-Agnostic UI-Included Capture Popup', () => {
  test('Inspect in Assets selects the exact target asset (not filtered[0]), even across collapsed groups', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('sunstone-keep');
    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // Fetch real scanned assets and pick a non-first asset (preferring a 3D model or last item)
      const ledgerResp = await fetch(`${E2E_API_URL}/api/ledger`);
      expect(ledgerResp.ok).toBe(true);
      const ledgerData = (await ledgerResp.json()) as {
        items: Array<{ key: string; rel: string; group?: string | null }>;
      };
      expect(ledgerData.items.length).toBeGreaterThanOrEqual(3);
      const targetItem = ledgerData.items[ledgerData.items.length - 1];

      // Mark that specific non-first asset as edit -> re-review via MCP
      const verdictResp = await fetch(`${E2E_API_URL}/api/ledger/verdict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: targetItem.key, status: 'edit', note: 'Polish silhouette' }),
      });
      expect(verdictResp.ok).toBe(true);

      const markRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'assets',
          key: targetItem.key,
          summary: 'Refined geometry silhouette.',
        },
      });
      const marked = JSON.parse(markRes.content[0].text) as { ok: boolean };
      expect(marked.ok).toBe(true);

      // Collapse the asset's group in localStorage before navigating to ensure deep-link auto-expands it
      await page.goto('/');
      const groupName = targetItem.group?.trim() || 'Ungrouped';
      await page.evaluate(
        ({ grp }) => {
          window.localStorage.setItem(
            'mise-assets-prefs:sunstone-keep',
            JSON.stringify({ sortBy: 'name', sortDir: 'asc', groupBy: 'group', collapsedGroups: [`group:${grp}`] })
          );
        },
        { grp: groupName }
      );

      // Navigate to Review & Notes and click "Inspect in Assets ->" on the specific asset card
      await page.getByTestId('rail-tab-review').click();
      const assetCard = page.getByTestId(`review-reverify-item-assets:${targetItem.key}`);
      await expect(assetCard).toBeVisible({ timeout: 8000 });
      await assetCard.getByRole('button', { name: /Inspect in Assets/ }).click();

      // Assets tab must open with the EXACT target asset selected & visible (not filtered[0])
      const targetRow = page.getByTestId(`asset-row-${targetItem.key}`);
      await expect(targetRow).toBeVisible({ timeout: 8000 });
      await expect(targetRow).toHaveAttribute('data-selected', 'true');

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('Review & Notes shows actual issue capture/crop thumbnails and Inspect in Captures opens the exact capture & crop (not first capture)', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      const session = '2026-12-17_21-02';
      // Ingest 3 captures in ascending time order so verify_newest is captures[0] (newest first)
      const ingest = async (namePrefix: string) => {
        const r = await fetch(`${E2E_API_URL}/api/captures/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pngBase64: TINY_PNG_BASE64,
            namePrefix,
            session,
            meta: { level_id: 'stage_01', source: 'hotkey' },
          }),
        });
        expect(r.ok).toBe(true);
        return (await r.json()) as { rel: string };
      };

      const older = await ingest('issue_older');
      await new Promise((r) => setTimeout(r, 30));
      const middle = await ingest('issue_middle');
      await new Promise((r) => setTimeout(r, 30));
      const newestVerify = await ingest('verify_newest');

      // Attach a crop annotation on `older` (with saved crop PNG) and a whole-screenshot note on `middle`
      const annResp = await fetch(`${E2E_API_URL}/api/ledger/capture/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: older.rel,
          cropPngBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
          annotation: {
            crop: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 },
            category: 'collision',
            note: 'Cannot walk under carport',
            status: 'open',
          },
        }),
      });
      expect(annResp.ok).toBe(true);
      const annData = (await annResp.json()) as { annotation: { id: string } };
      const annId = annData.annotation.id;

      const wholeResp = await fetch(`${E2E_API_URL}/api/ledger/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: middle.rel,
          status: 'edit',
          note: 'Trees look odd',
        }),
      });
      expect(wholeResp.ok).toBe(true);

      // Mark BOTH addressed referencing the SAME newest verification capture
      await callMcp('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          items: [
            {
              section: 'capture_reviews',
              key: older.rel,
              annotationId: annId,
              summary: 'Split carport collider boxes.',
              verificationCapture: newestVerify.rel,
            },
            {
              section: 'capture_reviews',
              key: middle.rel,
              summary: 'Replaced pine tree mesh.',
              verificationCapture: newestVerify.rel,
            },
          ],
        },
      });

      await page.goto('/');
      await page.getByTestId('rail-tab-review').click();

      // Both cards must display THEIR OWN actual issue thumbnail alongside the verify shot
      const olderCard = page.getByTestId(`review-reverify-item-capture_ann:${older.rel}:${annId}`);
      await expect(olderCard).toBeVisible({ timeout: 8000 });
      await expect(olderCard.getByTestId(`review-issue-thumb-${older.rel}`)).toBeVisible();
      await expect(olderCard.getByTestId(`review-verify-thumb-${newestVerify.rel}`)).toBeVisible();

      const middleCard = page.getByTestId(`review-reverify-item-capture:${middle.rel}`);
      await expect(middleCard).toBeVisible();
      await expect(middleCard.getByTestId(`review-issue-thumb-${middle.rel}`)).toBeVisible();
      await expect(middleCard.getByTestId(`review-verify-thumb-${newestVerify.rel}`)).toBeVisible();

      // Clicking "Inspect in Captures ->" on the OLDER issue must select `older.rel` (NOT `newestVerify.rel`!)
      await olderCard.getByRole('button', { name: /Inspect in Captures/ }).click();
      const olderRow = page.getByTestId(`capture-item-${older.rel}`);
      await expect(olderRow).toBeVisible({ timeout: 8000 });
      await expect(olderRow).toHaveAttribute('data-selected', 'true');
      await expect(page.getByTestId(`capture-item-${newestVerify.rel}`)).toHaveAttribute('data-selected', 'false');

      // And the targeted annotation note should be visible in both the on-image #N tag and inspector
      await expect(page.getByText('Cannot walk under carport').first()).toBeVisible();

      // Return to Review & Notes -> lands on Your Review; resolving the capture crop moves it into the collapsed Past & resolved reviews archive
      await page.getByTestId('rail-tab-review').click();
      await expect(page.getByTestId('review-tab-reverify')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('review-archive-toggle')).toHaveAttribute('aria-expanded', 'false');
      await olderCard.getByRole('button', { name: 'Resolve', exact: true }).click();
      await expect(olderCard).toHaveCount(0, { timeout: 8000 });

      await page.getByTestId('review-archive-toggle').click();
      await page.getByTestId('review-archive-section-captures').click();
      const archivedOlderRel = `_archive/${older.rel}`;
      const resolvedCropCard = page.getByTestId(`review-resolved-card-resolved:capture_ann:${archivedOlderRel}:${annId}`);
      await expect(resolvedCropCard).toBeVisible({ timeout: 8000 });
      await expect(resolvedCropCard).toContainText('Split carport collider boxes.');

      // Re-open restores the capture crop (and un-archives the capture) back into Agent Review
      await page.getByTestId(`review-resolved-reopen-resolved:capture_ann:${archivedOlderRel}:${annId}`).click();
      await page.getByTestId('review-tab-agent').click();
      await expect(page.getByTestId(`review-agent-item-capture_ann:${older.rel}:${annId}`)).toBeVisible({
        timeout: 8000,
      });

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('shows global Studio "Capture saved" toast on any tab, includes HTML UI by default via /api/bridge/browser.js, and shows game-agnostic Shadow DOM popup', async ({
    page,
    context,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    let harnessServer: http.Server | null = null;
    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // 1. Open Studio on Review & Notes tab (NOT Captures) and verify includeUi defaults to true
      await page.goto('/');
      await page.getByTestId('rail-tab-captures').click();
      await page.getByRole('button', { name: /Hotkeys/ }).click();
      await expect(page.getByTestId('capture-include-ui-toggle')).toBeChecked();
      await page.getByTestId('rail-tab-review').click();
      await expect(page.getByTestId('review-notes-tab')).toBeVisible();

      // 2. Serve a minimal standalone HTML game harness with a green <canvas> + bright red DOM HUD
      const harnessPort = await getFreePort();
      const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
      #game-canvas { position: fixed; inset: 0; width: 640px; height: 360px; display: block; }
      #hud-badge {
        position: fixed;
        top: 12px;
        left: 12px;
        width: 140px;
        height: 44px;
        background: rgb(235, 30, 30);
        color: #fff;
        font: 700 14px sans-serif;
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 20;
      }
    </style>
  </head>
  <body>
    <canvas id="game-canvas" width="640" height="360"></canvas>
    <div id="hud-badge">HUD ACTIVE</div>
    <script>
      const c = document.getElementById('game-canvas');
      const ctx = c.getContext('2d');
      ctx.fillStyle = 'rgb(20, 180, 70)';
      ctx.fillRect(0, 0, 640, 360);
    </script>
  </body>
</html>`;
      harnessServer = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      });
      await new Promise<void>((resolve) => harnessServer!.listen(harnessPort, '127.0.0.1', resolve));

      const gamePage = await context.newPage();
      await gamePage.setViewportSize({ width: 640, height: 360 });
      await gamePage.goto(`http://127.0.0.1:${harnessPort}/`);

      // Trigger capture via sidecar's game-agnostic /api/bridge/browser.js with default includeUi=true
      const uiShot = await gamePage.evaluate(async (apiUrl) => {
        const mod = await import(`${apiUrl}/api/bridge/browser.js`);
        const canvas = document.getElementById('game-canvas');
        const res = await mod.captureAndUpload({
          apiUrl,
          canvas,
          namePrefix: 'ui_included',
          paused: false,
        });
        const host = document.getElementById('__mise_capture_overlay_root__');
        const toastText = host?.shadowRoot?.querySelector('.toast')?.textContent || '';
        const toastVisible = Boolean(host?.shadowRoot?.querySelector('.toast.show'));
        const overlayAttr = host?.getAttribute('data-mise-overlay');
        return { res, toastText, toastVisible, overlayAttr };
      }, E2E_API_URL);

      expect(uiShot.res.ok).toBe(true);
      expect(uiShot.res.includedUi).toBe(true);
      expect(uiShot.toastVisible).toBe(true);
      expect(uiShot.overlayAttr).toBe('true');
      expect(uiShot.toastText).toContain('Capture saved');

      // Studio (still sitting on Review & Notes tab!) must pop the global "Capture saved" toast!
      const studioToast = page.getByTestId('studio-capture-toast');
      await expect(studioToast).toBeVisible({ timeout: 8000 });
      await expect(studioToast).toContainText('Capture saved');

      // Verify the saved PNG ACTUALLY contains the red HUD pixels at (40, 30) and green canvas at (320, 200)
      const inspectPixels = async (rel: string) =>
        page.evaluate(async (capRel) => {
          const img = new Image();
          const url = `/api/files/capture/${capRel.split('/').map(encodeURIComponent).join('/')}`;
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = reject;
            img.src = url;
          });
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const ctx = c.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          const sx = img.naturalWidth / 640;
          const sy = img.naturalHeight / 360;
          const hudPx = Array.from(ctx.getImageData(Math.round(18 * sx), Math.round(18 * sy), 1, 1).data);
          const canvasPx = Array.from(ctx.getImageData(Math.round(320 * sx), Math.round(200 * sy), 1, 1).data);
          const popupCornerPx = Array.from(ctx.getImageData(Math.round(600 * sx), Math.round(330 * sy), 1, 1).data);
          return { w: img.naturalWidth, h: img.naturalHeight, hudPx, canvasPx, popupCornerPx };
        }, rel);

      const withUiPixels = await inspectPixels(uiShot.res.rel);
      // Red HUD pixel (r > 180, g < 80) and green canvas pixel (g > 130, r < 80)
      expect(withUiPixels.hudPx[0]).toBeGreaterThan(180);
      expect(withUiPixels.hudPx[1]).toBeLessThan(80);
      expect(withUiPixels.canvasPx[1]).toBeGreaterThan(130);
      expect(withUiPixels.canvasPx[0]).toBeLessThan(80);

      // Take a SECOND rapid UI-included capture while the Shadow DOM popup is visible on screen
      // and confirm the popup itself (bottom-right corner) is excluded from the captured PNG!
      const secondUiShot = await gamePage.evaluate(async (apiUrl) => {
        const mod = await import(`${apiUrl}/api/bridge/browser.js`);
        const canvas = document.getElementById('game-canvas');
        return mod.captureAndUpload({
          apiUrl,
          canvas,
          namePrefix: 'ui_rapid_second',
          paused: false,
        });
      }, E2E_API_URL);
      expect(secondUiShot.ok).toBe(true);
      expect(secondUiShot.includedUi).toBe(true);
      const secondPixels = await inspectPixels(secondUiShot.rel);
      // Bottom-right corner must still be green canvas (NOT the dark popup overlay!)
      expect(secondPixels.popupCornerPx[1]).toBeGreaterThan(130);
      expect(secondPixels.popupCornerPx[0]).toBeLessThan(80);

      // Now capture with includeUi: false and verify HUD is excluded (pixel at (40, 30) is green canvas!)
      const canvasOnlyShot = await gamePage.evaluate(async (apiUrl) => {
        const mod = await import(`${apiUrl}/api/bridge/browser.js`);
        const canvas = document.getElementById('game-canvas');
        return mod.captureAndUpload({
          apiUrl,
          canvas,
          namePrefix: 'canvas_only',
          paused: false,
          includeUi: false,
        });
      }, E2E_API_URL);
      expect(canvasOnlyShot.ok).toBe(true);
      expect(canvasOnlyShot.includedUi).toBe(false);

      const canvasOnlyPixels = await inspectPixels(canvasOnlyShot.rel);
      expect(canvasOnlyPixels.hudPx[1]).toBeGreaterThan(130);
      expect(canvasOnlyPixels.hudPx[0]).toBeLessThan(80);

      // Clicking "Inspect ->" on Studio's global capture toast jumps straight to Captures & selects that capture
      await expect(studioToast).toBeVisible({ timeout: 8000 });
      await page.getByTestId('studio-capture-toast-inspect').click();
      await expect(page.getByTestId(`capture-item-${canvasOnlyShot.rel}`)).toHaveAttribute('data-selected', 'true', {
        timeout: 8000,
      });

      // Also verify realistic SPA/Phaser layout: opaque #app wrapper around a cleared WebGL-like canvas
      // with async captureBasePng + HTML HUD + SVG HUD overlay -> composites BOTH game frame & UI cleanly!
      const wrappedShot = await gamePage.evaluate(async (apiUrl) => {
        // Prepare a green PNG simulating Phaser's renderer.snapshot() while live <canvas> is blank/cleared
        const off = document.createElement('canvas');
        off.width = 640;
        off.height = 360;
        const octx = off.getContext('2d')!;
        octx.fillStyle = 'rgb(20, 180, 70)';
        octx.fillRect(0, 0, 640, 360);
        const snapDataUrl = off.toDataURL('image/png');

        // Replace body with opaque #app wrapper + cleared canvas + HTML HUD + SVG HUD
        document.body.innerHTML = '';
        const app = document.createElement('div');
        app.id = 'app';
        app.style.cssText = 'position:fixed;inset:0;background:rgb(15,23,42);';
        const c = document.createElement('canvas');
        c.id = 'cleared-webgl-canvas';
        c.width = 640;
        c.height = 360;
        c.style.cssText = 'position:fixed;inset:0;width:640px;height:360px;display:block;';
        const hud = document.createElement('div');
        hud.style.cssText =
          'position:fixed;top:12px;left:12px;width:140px;height:44px;background:rgb(235,30,30);z-index:20;';
        hud.textContent = 'HUD';
        const svgHud = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svgHud.setAttribute('width', '60');
        svgHud.setAttribute('height', '40');
        svgHud.setAttribute('style', 'position:fixed;top:12px;left:180px;z-index:20;');
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', '0');
        rect.setAttribute('y', '0');
        rect.setAttribute('width', '60');
        rect.setAttribute('height', '40');
        rect.setAttribute('fill', 'rgb(240, 210, 20)');
        svgHud.appendChild(rect);
        app.appendChild(c);
        app.appendChild(hud);
        app.appendChild(svgHud);
        document.body.appendChild(app);

        const mod = await import(`${apiUrl}/api/bridge/browser.js`);
        return mod.captureAndUpload({
          apiUrl,
          canvas: c,
          captureBasePng: async () => snapDataUrl,
          namePrefix: 'wrapped_spa_ui',
          paused: false,
        });
      }, E2E_API_URL);

      expect(wrappedShot.ok).toBe(true);
      expect(wrappedShot.includedUi).toBe(true);
      const wrappedPixels = await page.evaluate(async (capRel) => {
        const img = new Image();
        const url = `/api/files/capture/${capRel.split('/').map(encodeURIComponent).join('/')}`;
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = reject;
          img.src = url;
        });
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const sx = img.naturalWidth / 640;
        const sy = img.naturalHeight / 360;
        return {
          hudPx: Array.from(ctx.getImageData(Math.round(18 * sx), Math.round(18 * sy), 1, 1).data),
          svgPx: Array.from(ctx.getImageData(Math.round(200 * sx), Math.round(24 * sy), 1, 1).data),
          canvasPx: Array.from(ctx.getImageData(Math.round(320 * sx), Math.round(200 * sy), 1, 1).data),
        };
      }, wrappedShot.rel);
      // Red HTML HUD, yellow SVG HUD, AND green captureBasePng canvas (not obscured by #app slate or cleared canvas!)
      expect(wrappedPixels.hudPx[0]).toBeGreaterThan(180);
      expect(wrappedPixels.hudPx[1]).toBeLessThan(80);
      expect(wrappedPixels.svgPx[0]).toBeGreaterThan(180);
      expect(wrappedPixels.svgPx[1]).toBeGreaterThan(160);
      expect(wrappedPixels.svgPx[2]).toBeLessThan(80);
      expect(wrappedPixels.canvasPx[1]).toBeGreaterThan(130);
      expect(wrappedPixels.canvasPx[0]).toBeLessThan(80);

      await gamePage.close();
      watcher.assertClean();
    } finally {
      if (harnessServer) {
        await new Promise<void>((resolve) => harnessServer!.close(() => resolve()));
      }
      temp.cleanup();
    }
  });

  test('World & Scene surfaces per-scene notification badges and 1-click jump strip for pins, entities, and level notes', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('sunstone-keep');
    try {
      // Add a second 3D scene so notifications span multiple scenes
      const outpostScenePath = path.join(temp.gameDir, 'data', 'scenes', 'outpost.json');
      fs.writeFileSync(
        outpostScenePath,
        JSON.stringify(
          {
            id: 'outpost',
            name: 'Rusty Outpost',
            dimension: '3d',
            unitSize: 1,
            objects: [
              { id: 'watchtower_01', label: 'Watchtower North', kind: 'prop', position: [6, 0, -4], color: '#f4c430' },
              { id: 'crate_02', label: 'Supply Crate', kind: 'prop', position: [-3, 0, 2], color: '#58d1eb' },
            ],
          },
          null,
          2
        ),
        'utf-8'
      );

      // Seed 3 World & Scene re-review notifications across both scenes:
      // 1) Entity verdict in `outpost` (not initially selected)
      // 2) 3D Pin with agent_fix in `courtyard`
      // 3) Level-scoped general_notes delivery on `outpost`
      const ledgerPath = path.join(temp.gameDir, 'docs', 'review_ledger.json');
      const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')) as Record<string, unknown>;
      ledger.level_entity_reviews = {
        'outpost::prop::watchtower_01': {
          status: 're-review',
          tags: [],
          note: 'Raise watchtower clearance slightly',
          updated_at: '2026-12-18T08:00:00.000Z',
          agent_fix: {
            summary: 'Raised watchtower base clearance by +0.6m',
            addressed_at: '2026-12-18T08:05:00.000Z',
          },
        },
      };
      ledger.level_pins = [
        {
          id: 'pin_courtyard_arch',
          level: 'courtyard',
          room_id: 'courtyard',
          x: 2,
          y: 1,
          z: -3,
          elevation: 0,
          status: 'open',
          category: 'lighting',
          note: 'Archway shadow is too dark',
          agent_fix: {
            summary: 'Added warm fill torch near north archway',
            addressed_at: '2026-12-18T08:06:00.000Z',
          },
        },
      ];
      ledger.general_notes = [
        {
          id: 'gnote_outpost_delivery',
          scope: 'level',
          level_id: 'outpost',
          category: 'Visual',
          source: 'agent',
          status: 're-review',
          note: 'Added perimeter cover crates and outpost lighting pass',
          created_at: '2026-12-18T08:07:00.000Z',
          updated_at: '2026-12-18T08:07:00.000Z',
          agent_fix: {
            summary: 'Completed outpost cover + warm floodlight pass',
            addressed_at: '2026-12-18T08:07:00.000Z',
          },
        },
      ];
      fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), 'utf-8');

      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      await page.goto('/');
      await page.getByTestId('rail-tab-levels').click();

      // 1. Per-scene cyan re-verify badges appear directly on Scenes & Maps rows
      await expect(page.getByTestId('scene-map-reverify-scene::scenes/courtyard.json')).toContainText('1', {
        timeout: 10000,
      });
      await expect(page.getByTestId('scene-map-reverify-scene::scenes/outpost.json')).toContainText('2');

      // 2. Compact jump strip lists all 3 items with previews immediately
      const strip = page.getByTestId('scene-review-queue-strip');
      await expect(strip).toBeVisible();
      await expect(strip).toContainText('3 to verify');

      // 3. Click the entity alert in the OTHER scene (`outpost`) -> switches scene, selects object, auto-opens verdict & AgentFixBanner
      await page.getByTestId('scene-review-alert-entity:outpost::prop::watchtower_01').click();
      await expect(page.getByTestId('scene-outliner-watchtower_01')).toHaveClass(/active/, { timeout: 8000 });
      await expect(page.getByTestId('agent-fix-banner')).toBeVisible();
      await expect(page.getByTestId('agent-fix-banner')).toContainText('Raised watchtower base clearance');
      await expect(page.getByTestId('scene3d-filter-flagged')).toContainText('Review (1)');

      // 4. Click the 3D Pin alert in `courtyard` -> switches back to courtyard, selects pin, and shows AgentFixBanner
      await page.getByTestId('scene-review-alert-pin:pin_courtyard_arch').click();
      await expect(page.getByTestId('agent-fix-banner')).toContainText('Added warm fill torch', { timeout: 8000 });

      // 5. Click the level-scoped general note alert -> opens SceneLevelNoteInspector and approves cleanly
      await page.getByTestId('scene-review-alert-level_note:gnote_outpost_delivery').click();
      const noteInspector = page.getByTestId('scene-level-note-inspector-gnote_outpost_delivery');
      await expect(noteInspector).toBeVisible({ timeout: 8000 });
      await expect(noteInspector).toContainText('Completed outpost cover');
      await noteInspector.getByRole('button', { name: 'Approve' }).click();
      await expect(noteInspector).toHaveCount(0, { timeout: 8000 });
      await expect(strip).toContainText('2 to verify');

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });

  test('Focus Review Modal opens from cards and Expand, supports compare modes, Crop/Full toggle, queue stepping, and inline resolve', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      const session = '2026-12-30_10-20';
      const ingest = async (namePrefix: string) => {
        const r = await fetch(`${E2E_API_URL}/api/captures/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pngBase64: TINY_PNG_BASE64,
            namePrefix,
            session,
            meta: { level_id: 'stage_01', source: 'hotkey' },
          }),
        });
        expect(r.ok).toBe(true);
        return (await r.json()) as { rel: string };
      };

      const cropShot = await ingest('focus_crop_before');
      await new Promise((r) => setTimeout(r, 30));
      const wholeShot = await ingest('focus_whole_before');
      await new Promise((r) => setTimeout(r, 30));
      const verifyShot = await ingest('focus_after_verify');

      const annResp = await fetch(`${E2E_API_URL}/api/ledger/capture/annotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: cropShot.rel,
          cropPngBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
          annotation: {
            crop: { x: 0.15, y: 0.2, w: 0.35, h: 0.3 },
            category: 'visual',
            note: 'Can see seam along cliff edge',
            status: 'open',
          },
        }),
      });
      expect(annResp.ok).toBe(true);
      const annData = (await annResp.json()) as { annotation: { id: string } };
      const annId = annData.annotation.id;

      const wholeResp = await fetch(`${E2E_API_URL}/api/ledger/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rel: wholeShot.rel,
          status: 'edit',
          note: 'Sloping grass looks faceted',
        }),
      });
      expect(wholeResp.ok).toBe(true);

      await callMcp('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          items: [
            {
              section: 'capture_reviews',
              key: cropShot.rel,
              annotationId: annId,
              summary: 'Feathered cliff turf crest lip.',
              verifyHint: 'Check cliff crest from rear orbit angle.',
              verificationCapture: verifyShot.rel,
            },
            {
              section: 'capture_reviews',
              key: wholeShot.rel,
              summary: 'Switched to analytic heightfield normals.',
              verifyHint: 'Confirm smooth coastal grass shading.',
              verificationCapture: verifyShot.rel,
            },
          ],
        },
      });

      await page.goto('/');
      await page.getByTestId('rail-tab-review').click();
      await expect(page.getByTestId('review-notes-tab')).toBeVisible();

      // Filter to Captures so the Focus Review Modal steps cleanly through the 2 capture items
      await page.getByTestId('review-filter-section-captures').click();

      const cropCard = page.getByTestId(`review-reverify-item-capture_ann:${cropShot.rel}:${annId}`);
      await expect(cropCard).toBeVisible({ timeout: 8000 });

      // 1. Clicking card body opens Focus Review Modal in Side-by-side mode with full fix/verify context
      await cropCard.getByText('Can see seam along cliff edge').click();
      const modal = page.getByTestId('review-focus-modal');
      await expect(modal).toBeVisible();
      await expect(page.getByTestId('review-capture-lightbox')).toBeVisible();
      await expect(modal).toContainText('Feathered cliff turf crest lip.');
      await expect(modal).toContainText('Check cliff crest from rear orbit angle.');
      await expect(page.getByTestId('capture-compare-side')).toBeVisible();
      const counter = page.getByTestId('review-focus-counter');
      const initialCounterText = (await counter.textContent())?.trim() || '';
      const match = initialCounterText.match(/^(\d+)\s*\/\s*(\d+)$/);
      expect(match).not.toBeNull();
      const startIdx = Number(match![1]);
      const totalCount = Number(match![2]);
      expect(totalCount).toBeGreaterThanOrEqual(2);
      expect(startIdx).toBeLessThan(totalCount);

      // 2. Toggle Crop -> Full frame while staying in Side-by-side
      await page.getByTestId('review-focus-crop-toggle-full').click();
      await expect(page.getByTestId('review-focus-crop-toggle-full')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('capture-compare-side')).toBeVisible();
      await page.getByTestId('review-focus-crop-toggle-crop').click();

      // 3. Switch comparison modes (Swipe, Blink, Diff) without leaving Review & Notes
      await page.getByTestId('review-focus-mode-swipe').click();
      await expect(page.getByTestId('capture-compare-swipe')).toBeVisible();
      await page.getByTestId('review-focus-mode-blink').click();
      await expect(page.getByTestId('capture-compare-blink')).toBeVisible();
      await page.getByTestId('review-focus-mode-diff').click();
      await expect(page.getByTestId('capture-compare-diff')).toBeVisible();
      await expect(page.getByTestId('review-notes-tab')).toBeVisible();

      // 4. Step Next -> Prev across the queue
      await page.getByTestId('review-focus-next').click();
      await expect(counter).toHaveText(`${startIdx + 1} / ${totalCount}`);
      await expect(modal).toContainText('Switched to analytic heightfield normals.');
      await page.getByTestId('review-focus-prev').click();
      await expect(counter).toHaveText(`${startIdx} / ${totalCount}`);

      // 5. Resolve inside modal -> removes resolved item & auto-advances to the remaining item
      await page.getByTestId('review-focus-resolve-btn').click();
      await expect(modal).toContainText('Switched to analytic heightfield normals.', { timeout: 8000 });
      await expect(page.getByTestId('review-focus-undo')).toBeVisible();

      // 6. Close with Escape -> returns to Review & Notes where only the second item remains
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
      await expect(cropCard).toHaveCount(0);
      await expect(page.getByTestId(`review-reverify-item-capture:${wholeShot.rel}`)).toBeVisible();

      // 7. Explicit Expand button also opens the modal
      await page.getByTestId(`review-expand-btn-capture:${wholeShot.rel}`).click();
      await expect(modal).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
