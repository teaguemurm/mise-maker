import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorWatchers,
  callMcp,
  cloneExampleToTemp,
  E2E_UI_URL,
  switchSidecarProject,
} from './fixtures.ts';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAQklEQVR42u3PQQ0AAAjAoNu/tD0Y2IMkaG3f2gMAAAD4W+u2BgAAAAAAAAAA/gAAAP//AwAAAAAAAAAAAADgZgJ8mAAB0xZ/WwAAAABJRU5ErkJggg==';

test('Implement vs Discuss intent toggle persists on general notes and capture annotations and flows to MCP & Copy for Agent', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const proj = cloneExampleToTemp('cinder-hop');
  const errors = attachErrorWatchers(page);

  try {
    // Seed one screenshot so Captures tab can be exercised deterministically
    const capDir = path.join(proj.gameDir, 'docs', 'captures', 'intent_session');
    fs.mkdirSync(capDir, { recursive: true });
    fs.writeFileSync(path.join(capDir, 'shot_01.png'), Buffer.from(TINY_PNG_BASE64, 'base64'));
    await switchSidecarProject(proj.gameDir);

    await page.goto(E2E_UI_URL, { waitUntil: 'networkidle' });

    // 1. Review & Notes: create a Discuss note and an Implement note
    await page.getByTestId('rail-tab-review').click();
    await page.getByTestId('review-tab-agent').click();

    await page.getByTestId('review-note-intent-discuss').click();
    await expect(page.getByTestId('review-note-intent-discuss')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('review-note-input').fill('Should combo recovery support dodge-cancels?');
    await page.getByTestId('review-note-add-btn').click();

    // Composer resets back to Implement after submitting
    await expect(page.getByTestId('review-note-intent-implement')).toHaveAttribute('aria-pressed', 'true');

    // Add a regular Implement note so both sections appear in Copy for Agent & filter bar
    await page.getByTestId('review-note-input').fill('Tighten jump buffer by 15ms');
    await page.getByTestId('review-note-add-btn').click();

    await expect(page.getByText('Should combo recovery support dodge-cancels?')).toBeVisible();
    await expect(page.getByText('Tighten jump buffer by 15ms')).toBeVisible();
    await expect(page.getByTestId('review-filter-intent-discuss')).toBeVisible();
    await expect(page.getByTestId('review-filter-intent-implement')).toBeVisible();

    // Reload and confirm persistence
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByTestId('rail-tab-review').click();
    await page.getByTestId('review-tab-agent').click();

    const ledgerAfterNote = JSON.parse(
      fs.readFileSync(path.join(proj.gameDir, 'docs', 'review_ledger.json'), 'utf-8')
    ) as { general_notes: Array<{ id: string; note: string; intent?: string }> };
    const discussNote = ledgerAfterNote.general_notes.find((n) => n.note.includes('dodge-cancels'));
    const implNote = ledgerAfterNote.general_notes.find((n) => n.note.includes('jump buffer'));
    expect(discussNote?.intent).toBe('discuss');
    expect(implNote && 'intent' in implNote).toBe(false);

    // Flip Discuss -> Implement on the open card, verify sparse removal, then flip back to Discuss
    await page.getByTestId(`review-note-card-intent-${discussNote!.id}-implement`).click();
    await expect
      .poll(() => {
        const l = JSON.parse(
          fs.readFileSync(path.join(proj.gameDir, 'docs', 'review_ledger.json'), 'utf-8')
        ) as { general_notes: Array<{ id: string; intent?: string }> };
        const n = l.general_notes.find((x) => x.id === discussNote!.id);
        return Boolean(n && 'intent' in n);
      })
      .toBe(false);

    await page.getByTestId(`review-note-card-intent-${discussNote!.id}-discuss`).click();
    await expect(page.getByTestId(`review-note-discuss-badge-${discussNote!.id}`)).toBeVisible();

    // Verify Copy for Agent prompt separates Discuss First vs Implement
    await page.getByTestId('review-copy-prompt-btn').click();
    const copiedPrompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedPrompt).toContain('General Game Feedback — Implement');
    expect(copiedPrompt).toContain('General Game Feedback — Discuss First');
    expect(copiedPrompt).toContain('[Discuss first]');

    // 2. Captures: toggle Discuss on whole screenshot and drawn crop annotation
    await page.getByTestId('rail-tab-captures').click();
    const capItem = page.getByTestId('capture-item-intent_session/shot_01.png');
    await capItem.waitFor({ state: 'visible', timeout: 8000 });
    await capItem.click();
    await page.getByTestId('capture-whole-intent-discuss').click();
    await page.getByTestId('capture-whole-note-input').fill('Compare warm vs cool rim light');
    await page.getByTestId('capture-whole-note-input').blur();

    // Draw a crop rectangle
    const imgFrame = page.getByTestId('capture-stage-img');
    await imgFrame.waitFor({ state: 'visible', timeout: 8000 });
    const box = await imgFrame.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width * 0.2, box!.y + box!.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width * 0.6, box!.y + box!.height * 0.6, { steps: 6 });
    await page.mouse.up();

    // Toggle Discuss in the inline comment popover when visible
    const inlinePopover = page.getByTestId('capture-inline-comment-popover');
    if (await inlinePopover.isVisible({ timeout: 2500 }).catch(() => false)) {
      await page.getByTestId('capture-inline-intent-discuss').click();
      await page.getByTestId('capture-inline-comment-input').fill('HUD spacing options here?');
      await page.getByTestId('capture-inline-comment-save').click();
    } else {
      // Fallback if Comment-on-Draw is off: wait for sidebar annotation card
      const l = JSON.parse(
        fs.readFileSync(path.join(proj.gameDir, 'docs', 'review_ledger.json'), 'utf-8')
      ) as { capture_reviews: Record<string, { annotations: Array<{ id: string }> }> };
      const annId = l.capture_reviews['intent_session/shot_01.png'].annotations[0].id;
      await page.getByTestId(`capture-ann-intent-${annId}-discuss`).click();
    }

    await expect
      .poll(() => {
        const l = JSON.parse(
          fs.readFileSync(path.join(proj.gameDir, 'docs', 'review_ledger.json'), 'utf-8')
        ) as {
          capture_reviews: Record<
            string,
            { intent?: string; annotations?: Array<{ intent?: string }> }
          >;
        };
        const rev = l.capture_reviews['intent_session/shot_01.png'];
        return rev?.intent === 'discuss' && rev?.annotations?.[0]?.intent === 'discuss';
      })
      .toBe(true);

    // 3. Verify Review Queue Drawer shows the Discuss first badge
    await page.getByTestId('topbar-review-queue-btn').click();
    await expect(page.getByTestId('review-inbox-drawer')).toBeVisible();
    await expect(page.getByTestId('review-inbox-drawer').getByText('Discuss first').first()).toBeVisible();
    await page.keyboard.press('Escape');

    // 4. Verify MCP review_get_queue surfaces discussCount=3 + discussGuidance
    const mcpRes = await callMcp<{ content: Array<{ text: string }> }>('tools/call', {
      name: 'review_get_queue',
      arguments: {},
    });
    const queue = JSON.parse(mcpRes.content[0].text) as {
      discussCount?: number;
      discussGuidance?: string;
    };
    expect(queue.discussCount).toBe(3);
    expect(queue.discussGuidance).toContain('intent:"discuss"');

    errors.assertClean();
  } finally {
    proj.cleanup();
  }
});
