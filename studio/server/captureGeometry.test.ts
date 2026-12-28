import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePixelDiff,
  computeShapeCropRect,
  intersectUiElements,
  projectCropContext2D,
  projectCropContext3D,
} from '../src/shared/captureGeometry.ts';
import type { CaptureMeta } from '../src/shared/types.ts';

test('computeShapeCropRect produces padded bounded boxes for all unified annotation shapes', () => {
  const rect = computeShapeCropRect({ kind: 'rect' }, { x: 0.2, y: 0.3, w: 0.25, h: 0.15 });
  assert.deepEqual(rect, { x: 0.2, y: 0.3, w: 0.25, h: 0.15 });

  const arrow = computeShapeCropRect({ kind: 'arrow', x1: 0.4, y1: 0.4, x2: 0.5, y2: 0.45 });
  assert.ok(arrow.x < 0.4 && arrow.x + arrow.w > 0.5);
  assert.ok(arrow.y < 0.4 && arrow.y + arrow.h > 0.45);
  assert.ok(arrow.w >= 0.1 && arrow.h >= 0.12);

  const ellipse = computeShapeCropRect({ kind: 'ellipse', cx: 0.5, cy: 0.5, rx: 0.08, ry: 0.06 });
  assert.ok(ellipse.x <= 0.42 && ellipse.x + ellipse.w >= 0.58);
  assert.ok(ellipse.y <= 0.44 && ellipse.y + ellipse.h >= 0.56);

  const pin = computeShapeCropRect({ kind: 'pin', x: 0.01, y: 0.99 });
  assert.ok(pin.x >= 0 && pin.y >= 0 && pin.x + pin.w <= 1 && pin.y + pin.h <= 1);

  const free = computeShapeCropRect({ kind: 'freehand', points: [[0.3, 0.2], [0.35, 0.28], [0.42, 0.24]] });
  assert.ok(free.x < 0.3 && free.x + free.w > 0.42);
  assert.ok(free.y < 0.2 && free.y + free.h > 0.28);
});

test('projectCropContext2D computes exact world coordinates and ranks nearby entities', () => {
  const meta: CaptureMeta = {
    captured_at: '2026-12-28T12:00:00Z',
    source: 'hotkey',
    camera: { x: 100, y: 200, zoom: 1 },
    viewport: { width: 1000, height: 600 },
    entities: [
      { id: 'torch_1', kind: 'prop', x: 120, y: 195 },
      { id: 'far_boss', kind: 'enemy', x: 900, y: 900 },
    ],
  };
  const out = projectCropContext2D({ x: 0.45, y: 0.45, w: 0.1, h: 0.1 }, meta, { w: 1000, h: 600 });
  assert.deepEqual(out.worldPos, { x: 100, y: 200 });
  assert.deepEqual(out.nearbyEntities, ['torch_1 (prop)']);
});

test('projectCropContext3D raycasts onto ground plane and ranks entities inside crop frustum', () => {
  const meta: CaptureMeta = {
    captured_at: '2026-12-28T12:00:00Z',
    source: 'hotkey',
    camera: { position: [0, 5, 10], target: [0, 0, 0], fov: 50, aspect: 16 / 9 },
    viewport: { width: 1280, height: 720 },
    entities: [
      { id: 'arch_pillar', kind: 'prop', x: 0, y: 0, z: 0 } as never,
      { id: 'behind_cam', kind: 'prop', x: 0, y: 0, z: 25 } as never,
    ],
  };
  const out = projectCropContext3D({ x: 0.45, y: 0.45, w: 0.1, h: 0.1 }, meta, { w: 1280, h: 720 });
  assert.ok(out.worldPos3d, 'expected 3D ground-plane hit');
  assert.ok(Math.abs(out.worldPos3d![0]) < 0.2);
  assert.equal(out.worldPos3d![1], 0);
  assert.ok(Math.abs(out.worldPos3d![2]) < 0.2);
  assert.deepEqual(out.nearbyEntities, ['arch_pillar (prop)']);
});

test('intersectUiElements matches specific overlapping HUD elements and ignores unrelated ones', () => {
  const meta: CaptureMeta = {
    captured_at: '2026-12-28T12:00:00Z',
    source: 'hotkey',
    viewport: { width: 1000, height: 500 },
    ui_elements: [
      { selector: '#hud-stamina', tag: 'div', rect: { x: 0.05, y: 0.05, w: 0.2, h: 0.04 }, zIndex: '20' },
      { selector: '#minimap', tag: 'div', rect: { x: 0.8, y: 0.7, w: 0.15, h: 0.2 }, zIndex: '10' },
      { selector: '#root-wrap', tag: 'div', rect: { x: 0, y: 0, w: 1, h: 1 } },
    ],
  };
  const hits = intersectUiElements({ x: 0.04, y: 0.04, w: 0.22, h: 0.06 }, meta, { w: 1000, h: 500 });
  assert.deepEqual(hits, ['#hud-stamina (200x20, z:20)']);
});

test('computePixelDiff flags changed pixels and reports exact percentage', () => {
  // 2x2 image (4 pixels)
  const before = new Uint8ClampedArray([
    10, 10, 10, 255,
    10, 10, 10, 255,
    10, 10, 10, 255,
    10, 10, 10, 255,
  ]);
  const after = new Uint8ClampedArray([
    200, 200, 200, 255, // changed!
    10, 10, 10, 255,
    12, 12, 12, 255, // below threshold
    10, 10, 10, 255,
  ]);
  const res = computePixelDiff(before, after, 2, 2, 24);
  assert.equal(res.changedPixels, 1);
  assert.equal(res.totalPixels, 4);
  assert.equal(res.changedPct, 25);
  assert.equal(res.diffRgba[0], 230);
  assert.equal(res.diffRgba[1], 57);
  assert.equal(res.diffRgba[2], 70);
});
