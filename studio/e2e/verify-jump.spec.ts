import { expect, test } from '@playwright/test';
import { cloneExampleToTemp, switchSidecarProject } from './fixtures.ts';

const API_URL = process.env.MISE_E2E_API_URL || 'http://127.0.0.1:4274';

test.describe('Direct Verification Jump', () => {
  test('renders Play & Jump offline, Jump in Game + Next Review + Checkpoints live, and honest fallback without jump_to', async ({ page, request }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      // 1. Seed two re-review deliveries with verifyTarget
    const r1 = await request.post(`${API_URL}/api/ledger/agent-addressed`, {
      data: {
        section: 'general_notes',
        note: 'Verify shrine ignition banner',
        category: 'UI / HUD',
        summary: 'Updated banner copy after shrine ignite.',
        verifyHint: 'Confirm the Shrine ignited banner reads cleanly.',
        verifyTarget: { scene: 'main', checkpoint: 'shrine_ignited', label: 'Shrine Ignited' },
      },
    });
    expect(r1.ok()).toBeTruthy();

    const r2 = await request.post(`${API_URL}/api/ledger/agent-addressed`, {
      data: {
        section: 'general_notes',
        note: 'Verify Ash Knight patrol speed',
        category: 'Gameplay',
        summary: 'Tuned knight patrol turn timing.',
        verifyHint: 'Watch two full patrol cycles.',
        verifyTarget: { scene: 'main', checkpoint: 'knight_patrol', label: 'Knight Patrol' },
      },
    });
    expect(r2.ok()).toBeTruthy();

    // Ensure disconnected first
    await request.post(`${API_URL}/api/game/live-state`, {
      data: { disconnected: true },
    });

    await page.goto('/');
    await page.locator('[data-testid="rail-tab-review"]').click();
    await expect(page.locator('[data-testid="review-jump-next-btn"]')).toBeVisible();
    await expect(page.locator('[data-testid="review-jump-next-btn"]')).toContainText('Play & jump to next');

    // 2. Simulate connected Godot game WITH jump_to + checkpoints
    const hb = await request.post(`${API_URL}/api/game/live-state`, {
      data: {
        engine: 'godot',
        level_id: 'main',
        paused: false,
        show_gizmos: false,
        god_mode: false,
        capabilities: ['snap_capture', 'pause', 'jump_to', 'teleport_player', 'teleport_camera'],
        checkpoints: [
          { id: 'shrine_ignited', label: 'Shrine Ignited', scene: 'main' },
          { id: 'knight_patrol', label: 'Knight Patrol', scene: 'main' },
        ],
      },
    });
    expect(hb.ok()).toBeTruthy();

    // Wait for UI polling to detect live bridge
    await expect(page.locator('[data-testid="review-jump-next-btn"]')).toContainText('Jump to next review point', {
      timeout: 8000,
    });

    // Click Jump to next review point and confirm feedback
    await page.locator('[data-testid="review-jump-next-btn"]').click();
    await expect(page.locator('[data-testid="review-jump-next-notice"]')).toContainText('Jumped to');

    // Check LiveControlsMenu shows Checkpoints & Jump to Next Review Point
    await page.locator('[data-testid="topbar-live-controls-btn"]').click();
    await expect(page.locator('[data-testid="live-ctrl-next-review"]')).toBeVisible();
    await expect(page.locator('[data-testid="live-ctrl-checkpoint-shrine_ignited"]')).toBeVisible();
    await page.locator('[data-testid="live-ctrl-checkpoint-shrine_ignited"]').click();
    await page.keyboard.press('Escape');

    // Open Focus Review Modal and verify Jump in Game + Jump to next + Approve & Jump Next
    await page.locator('[data-testid^="review-note-card-"]').first().click();
    await expect(page.locator('[data-testid="review-focus-jump-next-btn"]')).toBeVisible();
    await expect(page.locator('[data-testid="review-focus-approve-jump-next-btn"]')).toBeVisible();
    await page.keyboard.press('Escape');

    // 3. Simulate older Godot game WITHOUT jump_to capability -> honest Update MiseBridge shortcut
    await request.post(`${API_URL}/api/game/live-state`, {
      data: {
        engine: 'godot',
        level_id: 'main',
        paused: false,
        show_gizmos: false,
        god_mode: false,
        capabilities: ['snap_capture', 'pause'],
        checkpoints: [],
      },
    });
    await expect(page.locator('[data-testid^="verify-jump-update-bridge-"]').first()).toBeVisible({
      timeout: 8000,
    });

    // Clean up live state
    await request.post(`${API_URL}/api/game/live-state`, {
      data: { disconnected: true },
    });
    } finally {
      temp.cleanup();
    }
  });

  test('guards Approve inside ReviewFocusModal when reply composer has unsent text', async ({ page, request }) => {
    const temp = cloneExampleToTemp('cinder-hop');
    try {
      await switchSidecarProject(temp.gameDir);
      const n1 = await request.post(`${API_URL}/api/ledger/agent-addressed`, {
      data: {
        section: 'general_notes',
        note: 'Guard test discard note',
        category: 'Gameplay',
        summary: 'Fixed first test item.',
      },
    });
    expect(n1.ok()).toBeTruthy();

    const n2 = await request.post(`${API_URL}/api/ledger/agent-addressed`, {
      data: {
        section: 'general_notes',
        note: 'Guard test send reply note',
        category: 'Gameplay',
        summary: 'Fixed second test item.',
      },
    });
    expect(n2.ok()).toBeTruthy();

    await page.goto('/');
    await page.locator('[data-testid="rail-tab-review"]').click();
    await page.locator('[data-testid="review-tab-reverify"]').click();

    // 1. Discard & Approve path (Cancel preserves draft, Discard & Approve removes from Your Review)
    const card1 = page.locator('article', { hasText: 'Guard test discard note' }).first();
    await card1.locator('text=Guard test discard note').click();
    await expect(page.locator('[data-testid="review-focus-modal"]')).toBeVisible();
    await page.locator('[data-testid="review-focus-reply-btn"]').click();
    await page.locator('[data-testid="review-focus-reply-input"]').fill('Needs one more tweak');
    await page.locator('[data-testid="review-focus-resolve-btn"]').click();
    await expect(page.locator('[data-testid="review-focus-unsent-guard"]')).toBeVisible();

    // Cancel keeps draft intact
    await page.locator('[data-testid="review-focus-unsent-cancel"]').click();
    await expect(page.locator('[data-testid="review-focus-unsent-guard"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="review-focus-reply-input"]')).toHaveValue('Needs one more tweak');

    // Discard & Approve approves cleanly
    await page.locator('[data-testid="review-focus-resolve-btn"]').click();
    await page.locator('[data-testid="review-focus-unsent-discard-approve"]').click();
    await expect(card1).toHaveCount(0, { timeout: 8000 });
    await page.locator('[data-testid="review-focus-modal"] button', { hasText: 'Close' }).click();
    await expect(page.locator('[data-testid="review-focus-modal"]')).toHaveCount(0);

    // 2. Send Reply Instead path moves note back to Agent Review with reply saved
    const card2 = page.locator('article', { hasText: 'Guard test send reply note' }).first();
    await card2.locator('text=Guard test send reply note').click();
    await expect(page.locator('[data-testid="review-focus-modal"]')).toBeVisible();
    await page.locator('[data-testid="review-focus-reply-btn"]').click();
    await page.locator('[data-testid="review-focus-reply-input"]').fill('Please adjust pacing');
    await page.locator('[data-testid="review-focus-resolve-btn"]').click();
    await expect(page.locator('[data-testid="review-focus-unsent-guard"]')).toBeVisible();
    await page.locator('[data-testid="review-focus-unsent-send"]').click();
    await expect(card2).toHaveCount(0, { timeout: 8000 });
    await page.locator('[data-testid="review-focus-modal"] button', { hasText: 'Close' }).click();
    await expect(page.locator('[data-testid="review-focus-modal"]')).toHaveCount(0);

    await page.locator('[data-testid="review-tab-agent"]').click();
    await expect(page.locator('[data-testid="review-agent-section"]')).toContainText('Please adjust pacing', {
      timeout: 8000,
    });
    } finally {
      temp.cleanup();
    }
  });
});
