import { expect, test } from '@playwright/test';

const API_URL = process.env.MISE_E2E_API_URL || 'http://127.0.0.1:4274';

test.describe('Direct Verification Jump', () => {
  test('renders Play & Jump offline, Jump in Game + Next Review + Checkpoints live, and honest fallback without jump_to', async ({ page, request }) => {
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
  });
});
