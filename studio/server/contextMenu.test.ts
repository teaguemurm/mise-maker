import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clampMenuPosition, shouldBypassContextMenu } from '../src/shared/contextMenuUtils.ts';

describe('ContextMenu helpers', () => {
  it('keeps position in-bounds when clicking inside safe area and flips near viewport edges', () => {
    assert.deepEqual(clampMenuPosition(120, 140, 200, 180, 1280, 720), { left: 120, top: 140 });
    // Near right edge: flips left of cursor
    assert.deepEqual(clampMenuPosition(1200, 100, 200, 180, 1280, 720), { left: 1000, top: 100 });
    // Near bottom edge: flips above cursor
    assert.deepEqual(clampMenuPosition(200, 680, 200, 180, 1280, 720), { left: 200, top: 500 });
    // Tiny viewport clamps to margin (8px)
    assert.deepEqual(clampMenuPosition(40, 30, 300, 250, 260, 200), { left: 8, top: 8 });
  });

  it('bypasses custom menu on Shift+Right-Click and editable elements', () => {
    assert.equal(shouldBypassContextMenu(true, { tagName: 'DIV' }), true);
    assert.equal(shouldBypassContextMenu(false, { tagName: 'INPUT' }), true);
    assert.equal(shouldBypassContextMenu(false, { tagName: 'textarea' }), true);
    assert.equal(shouldBypassContextMenu(false, { tagName: 'SELECT' }), true);
    assert.equal(shouldBypassContextMenu(false, { tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(
      shouldBypassContextMenu(false, { tagName: 'SPAN', closest: () => ({ tagName: 'TEXTAREA' }) }),
      true
    );
    assert.equal(
      shouldBypassContextMenu(false, { tagName: 'BUTTON', closest: () => null }),
      false
    );
  });
});
