import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  E2E_API_URL,
  switchSidecarProject,
} from './fixtures.ts';

test.describe('Project Home (Dailies Feed & Agent Activity)', () => {
  test('lands on Home by default, surfaces MCP fixes & activity, deep-links to tabs, and approves inline', async ({
    page,
  }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      const watcher = attachErrorWatchers(page);

      // Dismiss onboarding pill so it doesn't interfere with clicks
      await page.goto('/');
      await page.evaluate(() => {
        window.localStorage.setItem(
          'mise-maker:onboarding:v1',
          JSON.stringify({
            welcomeSetupCompleted: true,
            drawerOpen: false,
            workspacePromptDismissed: true,
            completed: {},
          })
        );
      });
      await page.reload();

      // 1. Project opens directly on Home (Dailies Feed) instead of Assets and is scrollable
      await expect(page.getByTestId('project-home-tab')).toBeVisible();
      await expect(page.getByTestId('rail-tab-home')).toHaveAttribute('data-active', 'true');
      const homeScrollCheck = await page.getByTestId('project-home-tab').evaluate((el) => {
        const before = el.scrollTop;
        el.scrollTop = 120;
        const after = el.scrollTop;
        el.scrollTop = 0;
        return {
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          scrolled: after > before,
        };
      });
      expect(homeScrollCheck.scrollHeight).toBeGreaterThan(homeScrollCheck.clientHeight);
      expect(homeScrollCheck.scrolled).toBe(true);
      await expect(page.getByTestId('home-quality-gate')).toBeVisible();
      await expect(page.getByTestId('home-workspace-list')).toBeVisible();

      // 2. Discover an existing asset key from /api/ledger so we can run a real agent handoff loop
      const ledgerResp = await fetch(`${E2E_API_URL}/api/ledger`);
      const ledgerJson = (await ledgerResp.json()) as { items: Array<{ key: string }> };
      expect(ledgerJson.items.length).toBeGreaterThan(0);
      const targetAssetKey = ledgerJson.items[0].key;

      // Mark that asset as needing edit, then simulate an MCP agent fixing it & running verify
      await fetch(`${E2E_API_URL}/api/ledger/verdict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: targetAssetKey, status: 'edit', note: 'Boost edge highlight' }),
      });

      await callMcp('initialize', {
        protocolVersion: '2025-03-26',
        clientInfo: { name: 'Playwright Agent', version: '1.0' },
      });
      await callMcp('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'assets',
          key: targetAssetKey,
          summary: 'Boosted warm rim highlight along top edge.',
        },
      });
      await callMcp('tools/call', {
        name: 'review_get_queue',
        arguments: {},
      });

      // Reload Home and verify Ready to Verify, MCP actor badge, and Recent Activity
      await page.reload();
      await expect(page.getByTestId('project-home-tab')).toBeVisible();
      await expect(page.getByTestId('home-mcp-badge')).toContainText('Playwright Agent');

      const reVerifyItem = page.getByTestId(`home-reverify-item-${targetAssetKey}`);
      await expect(reVerifyItem).toBeVisible({ timeout: 8000 });
      await expect(reVerifyItem).toContainText('Boosted warm rim highlight along top edge.');

      const activityFeed = page.getByTestId('home-activity-feed');
      await expect(activityFeed).toContainText('Playwright Agent');
      await expect(activityFeed).toContainText(`Marked ${targetAssetKey} addressed`);

      // 3. Click Inspect on the Ready to Verify item -> deep-links straight into Assets tab
      await reVerifyItem.getByRole('button', { name: 'Inspect' }).click();
      await expect(page.getByTestId('rail-tab-assets')).toHaveAttribute('data-active', 'true');

      // 4. Return to Home via shortcut '0' and approve inline
      await page.keyboard.press('0');
      await expect(page.getByTestId('project-home-tab')).toBeVisible();
      await page.getByTestId(`home-reverify-item-${targetAssetKey}`).getByRole('button', { name: 'Approve' }).click();
      await expect(page.getByTestId(`home-reverify-item-${targetAssetKey}`)).toHaveCount(0, { timeout: 8000 });

      // 5. Workspace jump link navigates cleanly
      await page.getByTestId('home-workspace-link-tuning').click();
      await expect(page.getByTestId('rail-tab-tuning')).toHaveAttribute('data-active', 'true');

      // Return to Home, trigger Check in / Mark seen, and verify Poster Light theme parity
      await page.getByTestId('rail-tab-home').click();
      const [seenResp] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/api/overview/seen') && r.request().method() === 'POST'),
        page.getByTestId('home-mark-seen-btn').click(),
      ]);
      expect(seenResp.ok()).toBe(true);
      const overviewResp = await fetch(`${E2E_API_URL}/api/overview`);
      const overviewJson = (await overviewResp.json()) as { lastSeenAt: string | null };
      expect(overviewJson.lastSeenAt).toBeTruthy();

      await page.getByTestId('theme-toggle-btn').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.getByTestId('theme-toggle-btn').click();
      await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'light');

      // 6. Dedicated Review & Notes tab: 2-tab (Your Review | Agent Review) flow, agent-logged delivery + capture preview, playtest toggle, collapsible Past & resolved reviews, Re-open & Undo
      await page.getByTestId('rail-tab-review').click();
      await expect(page.getByTestId('review-notes-tab')).toBeVisible();
      await expect(page.getByTestId('rail-tab-review')).toHaveAttribute('data-active', 'true');
      await expect(page.getByTestId('review-queue-tablist')).toBeVisible();
      // Cinder Hop has seeded ready-to-verify items, so Review & Notes lands directly on Your Review
      await expect(page.getByTestId('review-tab-reverify')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('review-tab-agent')).toHaveAttribute('aria-selected', 'false');
      const initialReVerifyCount = Number((await page.getByTestId('review-tab-count-reverify').textContent()) || '0');
      expect(initialReVerifyCount).toBeGreaterThan(0);

      // Arm Playtest after fixes toggle and verify MCP review_get_queue & mise_status surface it
      const playtestToggle = page.getByTestId('review-playtest-toggle');
      await expect(playtestToggle).toHaveAttribute('aria-checked', 'false');
      await playtestToggle.click();
      await expect(playtestToggle).toHaveAttribute('aria-checked', 'true');
      const qWithPlaytestRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_get_queue',
        arguments: {},
      });
      const qWithPlaytest = JSON.parse(qWithPlaytestRes.content[0].text) as {
        playtestAfterFixes?: boolean;
        playtestGuidance?: string;
      };
      expect(qWithPlaytest.playtestAfterFixes).toBe(true);
      expect(qWithPlaytest.playtestGuidance).toContain('running build');

      // Capture baseline resolved archive count before adding/approving new notes (archive is hidden by default)
      await expect(page.getByTestId('review-archive-toggle')).toHaveAttribute('aria-expanded', 'false');
      const initialArchiveCount = Number((await page.getByTestId('review-archive-count').textContent()) || '0');

      // Switch to Agent Review and add a human note — appears once (no duplication) inside Agent Review
      await page.getByTestId('review-tab-agent').click();
      await expect(page.getByTestId('review-tab-agent')).toHaveAttribute('aria-selected', 'true');
      await page.getByTestId('review-note-input').fill('Add solo pause menu');
      await page.getByTestId('review-note-add-btn').click();
      await expect(page.getByTestId('review-agent-section')).toContainText('Add solo pause menu', { timeout: 8000 });

      const qNotesRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_get_queue',
        arguments: { section: 'general' },
      });
      const qNotes = JSON.parse(qNotesRes.content[0].text) as {
        sections?: { general_notes?: Array<{ id: string; note: string }> };
      };
      const pauseNote = (qNotes.sections?.general_notes || []).find((n) => n.note.includes('solo pause menu'));
      expect(pauseNote).toBeTruthy();

      const pauseCard = page.getByTestId(`review-note-card-${pauseNote!.id}`);
      await expect(pauseCard).toHaveCount(1);

      // Mark addressed via MCP -> increments Your Review badge and moves into Your Review tab as a single card
      await callMcp('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'general_notes',
          key: pauseNote!.id,
          summary: 'Added Escape/P solo pause modal with Resume and Audio mute.',
        },
      });

      await expect(page.getByTestId('review-tab-count-reverify')).toHaveText(String(initialReVerifyCount + 1), {
        timeout: 8000,
      });
      await page.getByTestId('review-tab-reverify').click();
      await expect(page.getByTestId('review-tab-reverify')).toHaveAttribute('aria-selected', 'true');
      await expect(pauseCard).toHaveCount(1, { timeout: 8000 });
      await expect(pauseCard).toContainText('Added Escape/P solo pause modal', { timeout: 8000 });
      await expect(page.getByTestId(`review-reverify-item-general_notes:${pauseNote!.id}`)).toBeVisible();
      await pauseCard.getByRole('button', { name: 'Approve', exact: true }).click();
      await expect(page.getByTestId('review-undo-bar')).toBeVisible({ timeout: 8000 });

      // Past & resolved reviews is collapsed by default, shows the incremented count badge, and reveals the preserved card on expand
      await expect(page.getByTestId('review-archive-toggle')).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByTestId('review-archive-count')).toHaveText(String(initialArchiveCount + 1));
      await expect(pauseCard).toHaveCount(0);
      await page.getByTestId('review-archive-toggle').click();
      await expect(page.getByTestId('review-archive-toggle')).toHaveAttribute('aria-expanded', 'true');
      await expect(pauseCard).toBeVisible();
      await expect(pauseCard).toContainText('Add solo pause menu');
      await expect(pauseCard).toContainText('Added Escape/P solo pause modal');

      // Reply & Re-open moves note back to Agent Review with follow-up reply, and Undo restores Approved in archive
      await page.getByTestId(`review-note-reply-btn-${pauseNote!.id}`).click();
      await page.getByTestId(`review-note-reply-input-${pauseNote!.id}`).fill('Add sensitivity slider too');
      await page.getByTestId(`review-note-reply-submit-${pauseNote!.id}`).click();
      await page.getByTestId('review-tab-agent').click();
      await expect(page.getByTestId('review-agent-section')).toContainText('Add sensitivity slider too', {
        timeout: 8000,
      });
      await expect(pauseCard).toHaveCount(1);
      await expect(pauseCard).toContainText('Open');
      await page.getByTestId('review-undo-btn').click();
      await expect(page.getByTestId('review-archive-body')).toContainText('Add solo pause menu', { timeout: 8000 });
      await expect(pauseCard).toContainText('Approved', { timeout: 8000 });

      // Agent proactively logs a VFX/graphics delivery note with a verification capture thumbnail
      const tinyPng =
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR42mP8z8DAwMDAxMDAAAQAAzEBAAH4H1sAAAAASUVORK5CYII=';
      const capResp = await fetch(`${E2E_API_URL}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pngBase64: tinyPng,
          namePrefix: 'vfx_verify',
          session: '2026-12-17_09-00',
          meta: { level_id: 'stage_01', source: 'studio' },
        }),
      });
      expect(capResp.ok).toBe(true);
      const capJson = (await capResp.json()) as { rel: string };

      const deliveryRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          section: 'general_notes',
          note: 'Upgraded bloom & rain puddle reflections',
          category: 'Visual',
          summary: 'Added selective HDR bloom and planar puddle reflections.',
          verificationCapture: capJson.rel,
        },
      });
      const deliveryJson = JSON.parse(deliveryRes.content[0].text) as {
        ok: boolean;
        updated: { key: string; source: string; created: boolean };
      };
      expect(deliveryJson.ok).toBe(true);
      expect(deliveryJson.updated.source).toBe('agent');

      // Live SSE updates Your Review tab badge; clicking Your Review shows the Agent Delivery once with inline capture thumbnail & lightbox
      await expect(page.getByTestId('review-tab-count-reverify')).toHaveText(String(initialReVerifyCount + 1), {
        timeout: 8000,
      });
      await page.getByTestId('review-tab-reverify').click();
      const deliveryReverify = page.getByTestId(`review-reverify-item-general_notes:${deliveryJson.updated.key}`);
      await expect(deliveryReverify).toBeVisible({ timeout: 8000 });
      await expect(page.getByTestId(`review-note-card-${deliveryJson.updated.key}`)).toHaveCount(1);
      await expect(deliveryReverify).toContainText('Agent delivery');
      await deliveryReverify.getByTestId(`review-verify-thumb-${capJson.rel}`).click();
      await expect(page.getByTestId('review-capture-lightbox')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('review-capture-lightbox')).toHaveCount(0);

      // Approve the Agent delivery -> moves into Past & resolved reviews; Section & Origin filters isolate Notes and Agent vs You
      await deliveryReverify.getByRole('button', { name: 'Approve', exact: true }).click();
      await expect(deliveryReverify).toHaveCount(0, { timeout: 8000 });
      await expect(page.getByTestId('review-archive-count')).toHaveText(String(initialArchiveCount + 2));
      await page.getByTestId('review-archive-section-notes').click();
      await page.getByTestId('review-notes-origin-agent').click();
      await expect(page.getByTestId(`review-note-card-${deliveryJson.updated.key}`)).toBeVisible();
      await expect(pauseCard).toHaveCount(0);
      await page.getByTestId('review-notes-origin-all').click();
      await page.getByTestId('review-archive-section-all').click();

      // Re-open works on approved Agent deliveries and moves it back to Agent Review
      await page.getByTestId(`review-note-reopen-${deliveryJson.updated.key}`).click();
      await page.getByTestId('review-tab-agent').click();
      await expect(page.getByTestId(`review-note-card-${deliveryJson.updated.key}`)).toContainText('Open', {
        timeout: 8000,
      });
      await expect(page.getByTestId('review-agent-section')).toContainText('Upgraded bloom & rain puddle reflections');

      // 6b. Split external agent deliveries: proactive data_reviews (file::recordId) + level-scoped note + atomic code note with verifyHint
      const splitBatch = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
        name: 'review_mark_addressed',
        arguments: {
          items: [
            {
              section: 'data_reviews',
              key: 'combat/enemies.json::ash_knight',
              summary: 'Tuned Ash Patrol HP and windup timing.',
              verifyHint: 'Fight Ash Patrol in stage_01 and confirm readable 24-frame windup.',
            },
            {
              section: 'general_notes',
              scope: 'level',
              levelId: 'stage_01',
              note: 'Widened stage_01 jump landing ledge',
              category: 'Gameplay',
              summary: 'Added 24px landing margin near the central torch gap.',
              verifyHint: 'Jump across central gap in stage_01 at base speed.',
            },
          ],
        },
      });
      const splitJson = JSON.parse(splitBatch.content[0].text || '{}') as {
        ok: boolean;
        updated: Array<{ section: string; key: string; created?: boolean }>;
      };
      expect(splitJson.ok).toBe(true);
      expect(splitJson.updated.length).toBe(2);
      const levelNoteId = splitJson.updated.find((u) => u.section === 'general_notes')!.key;

      await page.getByTestId('review-tab-reverify').click();
      const dataCard = page.getByTestId('review-reverify-item-data_reviews:combat/enemies.json::ash_knight');
      const levelCard = page.getByTestId(`review-reverify-item-general_notes:${levelNoteId}`);
      await expect(dataCard).toBeVisible({ timeout: 8000 });
      await expect(dataCard).toContainText('Agent delivery');
      await expect(dataCard).toContainText('Delivery summary:');
      await expect(dataCard).toContainText('Fight Ash Patrol in stage_01');
      await expect(levelCard).toBeVisible({ timeout: 8000 });
      await expect(levelCard).toContainText('stage_01');
      await expect(levelCard).toContainText('Jump across central gap in stage_01');

      // Inspect in Tuning & Data jumps straight to combat/enemies.json::ash_knight with cyan re-review badge & AgentFixBanner
      await dataCard.getByRole('button', { name: /Inspect in Tuning & Data/ }).click();
      await expect(page.getByTestId('tuning-file-rereview-combat/enemies.json')).toBeVisible({ timeout: 8000 });
      await expect(page.getByTestId('agent-fix-banner')).toContainText('Agent delivery', { timeout: 8000 });
      await expect(page.getByTestId('agent-fix-verify-hint')).toContainText('Fight Ash Patrol in stage_01');

      // Return to Review & Notes: approving data_reviews item leaves level-scoped item untouched, and Inspect in World & Scene jumps cleanly
      await page.getByTestId('rail-tab-review').click();
      await page.getByTestId('review-tab-reverify').click();
      await dataCard.getByRole('button', { name: 'Approve', exact: true }).click();
      await expect(dataCard).toHaveCount(0, { timeout: 8000 });
      await expect(levelCard).toBeVisible();
      await page.getByTestId(`review-note-inspect-level-${levelNoteId}`).click();
      await expect(page.getByTestId('rail-tab-levels')).toHaveAttribute('data-active', 'true', { timeout: 8000 });

      // 7. Settings -> Project Info displays stack, bounded footprint, git status, and verification check
      await page.getByTestId('rail-tab-pipeline').click();
      await page.getByTestId('settings-section-info').click();
      await expect(page.getByTestId('settings-project-info-view')).toBeVisible();
      await expect(page.getByTestId('project-info-stack-card')).toContainText('TypeScript + Phaser 3', {
        timeout: 8000,
      });
      await expect(page.getByTestId('project-info-footprint-card')).toContainText('Source Code');
      await expect(page.getByTestId('project-info-assets-ignore-card')).toBeVisible();
      await page.getByTestId('assets-ignore-input').fill('vendor_raw/**');
      await page.getByTestId('assets-ignore-add-btn').click();
      await expect(page.getByTestId('assets-ignore-row-vendor_raw/**')).toBeVisible({ timeout: 8000 });
      await page.getByTestId('assets-ignore-row-vendor_raw/**').getByRole('button', { name: 'Remove' }).click();
      await expect(page.getByTestId('assets-ignore-row-vendor_raw/**')).toHaveCount(0, { timeout: 8000 });
      await expect(page.getByTestId('project-info-git-card')).toBeVisible();
      await expect(page.getByTestId('settings-smoke-btn')).toBeVisible();

      watcher.assertClean();
    } finally {
      temp.cleanup();
    }
  });
});
