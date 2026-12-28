import type {
  CaptureAnnotation,
  CaptureAnnotationShape,
  CaptureCropRect,
  CaptureMeta,
} from './types.ts';

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizeCropRect(crop: CaptureCropRect): CaptureCropRect {
  const x = clamp01(crop.x);
  const y = clamp01(crop.y);
  const w = Math.max(0.005, Math.min(1 - x, Math.abs(crop.w)));
  const h = Math.max(0.005, Math.min(1 - y, Math.abs(crop.h)));
  return { x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
}

/**
 * Computes the padded normalized cutout bounding box for any unified annotation shape
 * (`rect`, `ellipse`, `arrow`, `pin`, or `freehand`), keeping non-box shapes centered
 * inside surrounding visual context.
 */
export function computeShapeCropRect(
  shape: CaptureAnnotationShape | undefined,
  fallbackCrop?: CaptureCropRect
): CaptureCropRect {
  if (!shape || shape.kind === 'rect') {
    return normalizeCropRect(fallbackCrop || { x: 0.25, y: 0.25, w: 0.2, h: 0.2 });
  }

  let left = 0;
  let top = 0;
  let right = 0;
  let bottom = 0;
  const padX = 0.04;
  const padY = 0.05;

  if (shape.kind === 'ellipse') {
    left = shape.cx - Math.abs(shape.rx) - padX;
    right = shape.cx + Math.abs(shape.rx) + padX;
    top = shape.cy - Math.abs(shape.ry) - padY;
    bottom = shape.cy + Math.abs(shape.ry) + padY;
  } else if (shape.kind === 'arrow') {
    left = Math.min(shape.x1, shape.x2) - padX;
    right = Math.max(shape.x1, shape.x2) + padX;
    top = Math.min(shape.y1, shape.y2) - padY;
    bottom = Math.max(shape.y1, shape.y2) + padY;
  } else if (shape.kind === 'pin') {
    const halfW = 0.09;
    const halfH = 0.1;
    left = shape.x - halfW;
    right = shape.x + halfW;
    top = shape.y - halfH;
    bottom = shape.y + halfH;
  } else if (shape.kind === 'freehand') {
    if (!shape.points || shape.points.length === 0) {
      return normalizeCropRect(fallbackCrop || { x: 0.25, y: 0.25, w: 0.2, h: 0.2 });
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of shape.points) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    left = minX - padX;
    right = maxX + padX;
    top = minY - padY;
    bottom = maxY + padY;
  }

  // Ensure a readable minimum cutout size (~10% x 12%)
  const minW = 0.1;
  const minH = 0.12;
  const cx = clamp01((left + right) / 2);
  const cy = clamp01((top + bottom) / 2);
  let w = Math.max(minW, Math.min(1, right - left));
  let h = Math.max(minH, Math.min(1, bottom - top));
  let x = clamp01(cx - w / 2);
  let y = clamp01(cy - h / 2);
  if (x + w > 1) x = Math.max(0, 1 - w);
  if (y + h > 1) y = Math.max(0, 1 - h);
  if (w > 1 - x) w = 1 - x;
  if (h > 1 - y) h = 1 - y;

  return { x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
}

export function getShapeAnchor(ann: Pick<CaptureAnnotation, 'crop' | 'shape'>): { x: number; y: number } {
  const s = ann.shape;
  if (!s || s.kind === 'rect') {
    return { x: clamp01(ann.crop.x), y: clamp01(ann.crop.y) };
  }
  if (s.kind === 'ellipse') {
    return { x: clamp01(s.cx - Math.abs(s.rx)), y: clamp01(s.cy - Math.abs(s.ry)) };
  }
  if (s.kind === 'arrow') {
    return { x: clamp01(s.x1), y: clamp01(s.y1) };
  }
  if (s.kind === 'pin') {
    return { x: clamp01(s.x), y: clamp01(s.y) };
  }
  if (s.kind === 'freehand' && s.points.length > 0) {
    return { x: clamp01(s.points[0][0]), y: clamp01(s.points[0][1]) };
  }
  return { x: clamp01(ann.crop.x), y: clamp01(ann.crop.y) };
}

export function formatAnnotationShapeLabel(shape?: CaptureAnnotationShape): string {
  switch (shape?.kind) {
    case 'ellipse':
      return 'Circle';
    case 'arrow':
      return 'Arrow';
    case 'pin':
      return 'Pin';
    case 'freehand':
      return 'Draw';
    case 'rect':
    default:
      return 'Box';
  }
}

export function is3DCameraMeta(cam: CaptureMeta['camera'] | null | undefined): boolean {
  if (!cam) return false;
  if (Array.isArray(cam.position) && cam.position.length >= 3) return true;
  return typeof cam.x === 'number' && typeof cam.y === 'number' && typeof cam.z === 'number';
}

export function extract3DCameraPos(
  cam: CaptureMeta['camera'] | null | undefined
): [number, number, number] | null {
  if (!cam) return null;
  if (Array.isArray(cam.position) && cam.position.length >= 3) {
    const p: [number, number, number] = [Number(cam.position[0]), Number(cam.position[1]), Number(cam.position[2])];
    return p.every(Number.isFinite) ? p : null;
  }
  if (typeof cam.x === 'number' && typeof cam.y === 'number' && typeof cam.z === 'number') {
    const p: [number, number, number] = [cam.x, cam.y, cam.z];
    return p.every(Number.isFinite) ? p : null;
  }
  return null;
}

export function extract2DCameraMeta(
  cam: CaptureMeta['camera'] | null | undefined
): { x: number; y: number; zoom: number } | null {
  if (!cam || is3DCameraMeta(cam)) return null;
  const pos = Array.isArray(cam.position) ? (cam.position as unknown as number[]) : null;
  const x = typeof cam.x === 'number' ? cam.x : pos && pos.length === 2 && typeof pos[0] === 'number' ? pos[0] : null;
  const y = typeof cam.y === 'number' ? cam.y : pos && pos.length === 2 && typeof pos[1] === 'number' ? pos[1] : null;
  if (x === null || y === null) return null;
  const zoom = typeof cam.zoom === 'number' && Number.isFinite(cam.zoom) && cam.zoom > 0 ? cam.zoom : 1;
  return { x, y, zoom };
}

export function projectCropContext2D(
  crop: CaptureCropRect,
  meta: CaptureMeta | null,
  naturalSize: { w: number; h: number }
): { worldPos: { x: number; y: number } | null; nearbyEntities: string[] } {
  const cam2d = extract2DCameraMeta(meta?.camera);
  if (!cam2d) return { worldPos: null, nearbyEntities: [] };

  const vpW = meta?.viewport?.width || naturalSize.w || 1120;
  const vpH = meta?.viewport?.height || naturalSize.h || 640;
  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;
  const wx = Math.round((cam2d.x + (cx - 0.5) * vpW * cam2d.zoom) * 10) / 10;
  const wy = Math.round((cam2d.y - (cy - 0.5) * vpH * cam2d.zoom) * 10) / 10;

  const nearby: Array<{ label: string; dist: number }> = [];
  for (const ent of meta?.entities || []) {
    if (typeof ent.x !== 'number' || typeof ent.y !== 'number') continue;
    const dist = Math.hypot(ent.x - wx, ent.y - wy);
    if (dist <= 160) {
      nearby.push({ label: `${ent.id} (${ent.kind})`, dist });
    }
  }
  nearby.sort((a, b) => a.dist - b.dist);
  return {
    worldPos: { x: wx, y: wy },
    nearbyEntities: nearby.slice(0, 3).map((e) => e.label),
  };
}

type Vec3 = [number, number, number];

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function len3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function norm3(a: Vec3): Vec3 {
  const l = len3(a);
  if (l <= 1e-6) return [0, 0, -1];
  return [a[0] / l, a[1] / l, a[2] / l];
}

function build3DCameraBasis(cam: NonNullable<CaptureMeta['camera']>): {
  pos: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  planeY: number;
} | null {
  const pos = extract3DCameraPos(cam);
  if (!pos) return null;

  let forward: Vec3;
  let planeY = 0;

  if (Array.isArray(cam.target) && cam.target.length >= 3) {
    const tgt: Vec3 = [Number(cam.target[0]), Number(cam.target[1]), Number(cam.target[2])];
    forward = norm3(sub3(tgt, pos));
    planeY = Number.isFinite(tgt[1]) ? tgt[1] : 0;
  } else if (Array.isArray(cam.rotation) && cam.rotation.length >= 3) {
    // Interpret Euler pitch (x) / yaw (y) in degrees if magnitudes > 2*pi, otherwise radians
    const rawPitch = Number(cam.rotation[0]);
    const rawYaw = Number(cam.rotation[1]);
    const looksDeg = Math.abs(rawPitch) > 6.3 || Math.abs(rawYaw) > 6.3;
    const pitch = looksDeg ? (rawPitch * Math.PI) / 180 : rawPitch;
    const yaw = looksDeg ? (rawYaw * Math.PI) / 180 : rawYaw;
    forward = norm3([
      -Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      -Math.cos(yaw) * Math.cos(pitch),
    ]);
  } else {
    forward = norm3(sub3([0, 0, 0], pos));
  }

  const worldUp: Vec3 = Math.abs(forward[1]) > 0.98 ? [0, 0, -1] : [0, 1, 0];
  const right = norm3(cross3(forward, worldUp));
  const up = norm3(cross3(right, forward));
  return { pos, forward, right, up, planeY };
}

function extractEntity3DPos(ent: NonNullable<CaptureMeta['entities']>[number]): Vec3 | null {
  const rec = ent as Record<string, unknown>;
  if (Array.isArray(rec.position) && rec.position.length >= 3) {
    const p: Vec3 = [Number(rec.position[0]), Number(rec.position[1]), Number(rec.position[2])];
    return p.every(Number.isFinite) ? p : null;
  }
  if (Array.isArray(rec.world_pos) && rec.world_pos.length >= 3) {
    const p: Vec3 = [Number(rec.world_pos[0]), Number(rec.world_pos[1]), Number(rec.world_pos[2])];
    return p.every(Number.isFinite) ? p : null;
  }
  if (typeof rec.x === 'number' && typeof rec.y === 'number' && typeof rec.z === 'number') {
    const p: Vec3 = [rec.x, rec.y, rec.z];
    return p.every(Number.isFinite) ? p : null;
  }
  return null;
}

/**
 * Projects a normalized crop box through a 3D perspective camera onto the ground plane
 * and ranks nearby 3D entities inside (or nearest to) the crop frustum.
 */
export function projectCropContext3D(
  crop: CaptureCropRect,
  meta: CaptureMeta | null,
  naturalSize: { w: number; h: number }
): { worldPos3d: Vec3 | null; nearbyEntities: string[] } {
  const cam = meta?.camera;
  if (!cam || !is3DCameraMeta(cam)) return { worldPos3d: null, nearbyEntities: [] };

  const basis = build3DCameraBasis(cam);
  if (!basis) return { worldPos3d: null, nearbyEntities: [] };

  const vpW = meta?.viewport?.width || naturalSize.w || 1280;
  const vpH = meta?.viewport?.height || naturalSize.h || 720;
  const aspect =
    typeof cam.aspect === 'number' && Number.isFinite(cam.aspect) && cam.aspect > 0
      ? cam.aspect
      : vpW / Math.max(1, vpH);
  const fovDeg =
    typeof cam.fov === 'number' && Number.isFinite(cam.fov) && cam.fov > 5 && cam.fov < 170
      ? cam.fov
      : 50;
  const tanHalfFov = Math.tan(((fovDeg * Math.PI) / 180) / 2);

  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;
  const ndcX = cx * 2 - 1;
  const ndcY = 1 - cy * 2;

  const rayDir = norm3(
    add3(
      basis.forward,
      add3(scale3(basis.right, ndcX * aspect * tanHalfFov), scale3(basis.up, ndcY * tanHalfFov))
    )
  );

  const groundY =
    Array.isArray(meta?.player?.world_pos) && meta.player.world_pos.length >= 3 && Number.isFinite(Number(meta.player.world_pos[1]))
      ? Number(meta.player.world_pos[1])
      : typeof meta?.player?.y === 'number' && Number.isFinite(meta.player.y)
        ? meta.player.y
        : basis.planeY;

  let worldPos3d: Vec3 | null = null;
  if (Math.abs(rayDir[1]) > 1e-4) {
    const t = (groundY - basis.pos[1]) / rayDir[1];
    if (t > 0 && t < 5000) {
      const hit = add3(basis.pos, scale3(rayDir, t));
      worldPos3d = [round2(hit[0]), round2(hit[1]), round2(hit[2])];
    }
  }

  // Project 3D entities into normalized screen coordinates and score against crop box & ray
  const ranked: Array<{ label: string; score: number }> = [];
  for (const ent of meta?.entities || []) {
    const ePos = extractEntity3DPos(ent);
    if (!ePos) continue;
    const toEnt = sub3(ePos, basis.pos);
    const depth = dot3(toEnt, basis.forward);
    if (depth <= 0.05) continue;

    const ex = dot3(toEnt, basis.right) / (depth * aspect * tanHalfFov);
    const ey = dot3(toEnt, basis.up) / (depth * tanHalfFov);
    const u = (ex + 1) / 2;
    const v = (1 - ey) / 2;

    const inCrop =
      u >= crop.x - 0.03 && u <= crop.x + crop.w + 0.03 && v >= crop.y - 0.03 && v <= crop.y + crop.h + 0.03;
    const cosAng = Math.max(-1, Math.min(1, dot3(norm3(toEnt), rayDir)));
    const angDist = Math.acos(cosAng);
    if (inCrop || angDist <= 0.25) {
      const label = ent.kind ? `${ent.id} (${ent.kind})` : String(ent.id);
      // Lower score = higher priority; entities inside crop rank before near-ray ones
      ranked.push({ label, score: (inCrop ? 0 : 10) + angDist });
    }
  }

  ranked.sort((a, b) => a.score - b.score);
  return {
    worldPos3d,
    nearbyEntities: ranked.slice(0, 4).map((r) => r.label),
  };
}

/**
 * Finds DOM/UI elements captured in `meta.ui_elements` whose normalized box intersects `crop`.
 * Prefers smaller, more specific HUD elements (higher specificity & IoU).
 */
export function intersectUiElements(
  crop: CaptureCropRect,
  meta: CaptureMeta | null,
  naturalSize: { w: number; h: number }
): string[] {
  const uiEls = meta?.ui_elements;
  if (!Array.isArray(uiEls) || uiEls.length === 0) return [];

  const vpW = meta?.viewport?.width || naturalSize.w || 1280;
  const vpH = meta?.viewport?.height || naturalSize.h || 720;

  const hits: Array<{ label: string; score: number }> = [];
  for (const el of uiEls) {
    const r = el.rect;
    if (!r) continue;
    const ix1 = Math.max(crop.x, r.x);
    const iy1 = Math.max(crop.y, r.y);
    const ix2 = Math.min(crop.x + crop.w, r.x + r.w);
    const iy2 = Math.min(crop.y + crop.h, r.y + r.h);
    const iw = ix2 - ix1;
    const ih = iy2 - iy1;
    if (iw <= 0 || ih <= 0) continue;

    const interArea = iw * ih;
    const elArea = Math.max(1e-6, r.w * r.h);
    const cropArea = Math.max(1e-6, crop.w * crop.h);
    const unionArea = elArea + cropArea - interArea;
    const iou = interArea / unionArea;
    const coverEl = interArea / elArea;
    // Skip giant near-fullscreen wrapper containers unless crop covers most of them
    if (elArea > 0.72 && coverEl < 0.5) continue;

    const pxW = Math.round(r.w * vpW);
    const pxH = Math.round(r.h * vpH);
    const zPart = el.zIndex && el.zIndex !== 'auto' ? `, z:${el.zIndex}` : '';
    const label = `${el.selector} (${pxW}x${pxH}${zPart})`;
    hits.push({ label, score: iou * 2 + coverEl - elArea * 0.5 });
  }

  hits.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const h of hits) {
    if (seen.has(h.label)) continue;
    seen.add(h.label);
    out.push(h.label);
    if (out.length >= 4) break;
  }
  return out;
}

export function projectCaptureAnnotationContext(
  crop: CaptureCropRect,
  meta: CaptureMeta | null,
  naturalSize: { w: number; h: number }
): {
  worldPos: { x: number; y: number } | null;
  worldPos3d: [number, number, number] | null;
  nearbyEntities: string[];
  uiHits: string[];
} {
  const uiHits = intersectUiElements(crop, meta, naturalSize);
  if (is3DCameraMeta(meta?.camera)) {
    const p3 = projectCropContext3D(crop, meta, naturalSize);
    return {
      worldPos: null,
      worldPos3d: p3.worldPos3d,
      nearbyEntities: p3.nearbyEntities,
      uiHits,
    };
  }
  const p2 = projectCropContext2D(crop, meta, naturalSize);
  return {
    worldPos: p2.worldPos,
    worldPos3d: null,
    nearbyEntities: p2.nearbyEntities,
    uiHits,
  };
}

/**
 * Pure pixel-diff computation comparing two equal-sized RGBA buffers.
 * Highlights changed pixels in Signal Red (230, 57, 70) over a dimmed grayscale reference.
 */
export function computePixelDiff(
  beforeData: Uint8ClampedArray,
  afterData: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = 24
): {
  diffRgba: Uint8ClampedArray;
  changedPixels: number;
  totalPixels: number;
  changedPct: number;
} {
  const totalPixels = Math.max(1, width * height);
  const diffRgba = new Uint8ClampedArray(width * height * 4);
  const maxLen = Math.min(beforeData.length, afterData.length, diffRgba.length);
  let changedPixels = 0;

  for (let i = 0; i < maxLen; i += 4) {
    const dr = Math.abs(beforeData[i] - afterData[i]);
    const dg = Math.abs(beforeData[i + 1] - afterData[i + 1]);
    const db = Math.abs(beforeData[i + 2] - afterData[i + 2]);
    const mag = (dr + dg + db) / 3;
    if (mag >= threshold) {
      changedPixels += 1;
      diffRgba[i] = 230;
      diffRgba[i + 1] = 57;
      diffRgba[i + 2] = 70;
      diffRgba[i + 3] = 255;
    } else {
      const lum = Math.round((afterData[i] + afterData[i + 1] + afterData[i + 2]) / 6);
      diffRgba[i] = lum;
      diffRgba[i + 1] = lum;
      diffRgba[i + 2] = lum;
      diffRgba[i + 3] = 255;
    }
  }

  const changedPct = Math.round((changedPixels / totalPixels) * 1000) / 10;
  return { diffRgba, changedPixels, totalPixels, changedPct };
}

function colorForAnnotationStatus(status: 'open' | 'resolved' | 're-review' = 'open'): string {
  if (status === 're-review') return '#4ecdc4';
  if (status === 'resolved') return '#52c47d';
  return '#f4c430';
}

function drawShapeOnCanvas2D(
  ctx: CanvasRenderingContext2D,
  shape: CaptureAnnotationShape | undefined,
  crop: CaptureCropRect,
  color: string,
  mapX: (nx: number) => number,
  mapY: (ny: number) => number,
  lineWidth: number
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const s = shape || { kind: 'rect' as const };
  if (s.kind === 'rect') {
    const x1 = mapX(crop.x);
    const y1 = mapY(crop.y);
    const x2 = mapX(crop.x + crop.w);
    const y2 = mapY(crop.y + crop.h);
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
  } else if (s.kind === 'ellipse') {
    const cx = mapX(s.cx);
    const cy = mapY(s.cy);
    const rx = Math.max(2, Math.abs(mapX(s.cx + s.rx) - cx));
    const ry = Math.max(2, Math.abs(mapY(s.cy + s.ry) - cy));
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (s.kind === 'arrow') {
    const x1 = mapX(s.x1);
    const y1 = mapY(s.y1);
    const x2 = mapX(s.x2);
    const y2 = mapY(s.y2);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(10, lineWidth * 4);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(ang - 0.45), y2 - headLen * Math.sin(ang - 0.45));
    ctx.lineTo(x2 - headLen * Math.cos(ang + 0.45), y2 - headLen * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fill();
  } else if (s.kind === 'pin') {
    const px = mapX(s.x);
    const py = mapY(s.y);
    const r = Math.max(6, lineWidth * 2.4);
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#141312';
    ctx.lineWidth = Math.max(1.5, lineWidth * 0.7);
    ctx.stroke();
  } else if (s.kind === 'freehand' && s.points.length > 0) {
    ctx.beginPath();
    s.points.forEach(([px, py], idx) => {
      const mx = mapX(px);
      const my = mapY(py);
      if (idx === 0) ctx.moveTo(mx, my);
      else ctx.lineTo(mx, my);
    });
    ctx.stroke();
  }
  ctx.restore();
}

function drawBadgePill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  color: string,
  note?: string,
  canvasW?: number,
  canvasH?: number
): void {
  ctx.save();
  const fontSize = 12;
  ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  const numText = label || '#';
  const numW = Math.ceil(ctx.measureText(numText).width) + 12;
  const trimmedNote = note ? note.trim().replace(/\s+/g, ' ').slice(0, 32) : '';
  ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  const noteW = trimmedNote ? Math.ceil(ctx.measureText(trimmedNote).width) + 14 : 0;
  const totalW = numW + noteW;
  const h = 22;

  let bx = Math.round(x);
  let by = Math.round(y);
  if (typeof canvasW === 'number') bx = Math.max(4, Math.min(canvasW - totalW - 4, bx));
  if (typeof canvasH === 'number') by = Math.max(4, Math.min(canvasH - h - 4, by));

  // Background pill
  ctx.fillStyle = 'rgba(18, 17, 16, 0.92)';
  ctx.fillRect(bx, by, totalW, h);
  // Number chip
  ctx.fillStyle = color;
  ctx.fillRect(bx, by, numW, h);
  ctx.fillStyle = '#141312';
  ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText(numText, bx + 6, by + h / 2 + 0.5);

  if (trimmedNote) {
    ctx.fillStyle = '#f4efe6';
    ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.fillText(trimmedNote, bx + numW + 7, by + h / 2 + 0.5);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(bx + 0.5, by + 0.5, totalW - 1, h - 1);
  ctx.restore();
}

function getSourceDimensions(source: HTMLImageElement | HTMLVideoElement | null): { w: number; h: number } | null {
  if (!source) return null;
  if (source instanceof HTMLVideoElement) {
    if (source.readyState < 2 || source.videoWidth <= 0 || source.videoHeight <= 0) return null;
    return { w: source.videoWidth, h: source.videoHeight };
  }
  if (!source.complete || source.naturalWidth <= 0 || source.naturalHeight <= 0) return null;
  return { w: source.naturalWidth, h: source.naturalHeight };
}

/**
 * Renders a native-resolution cutout PNG with the annotation's shape and `#N` badge baked in.
 */
export function renderAnnotatedCropPng(
  source: HTMLImageElement | HTMLVideoElement | null,
  crop: CaptureCropRect,
  opts?: {
    shape?: CaptureAnnotationShape;
    label?: string;
    status?: 'open' | 'resolved' | 're-review';
  }
): string | undefined {
  const dims = getSourceDimensions(source);
  if (!source || !dims) return undefined;

  const sx = Math.max(0, Math.floor(crop.x * dims.w));
  const sy = Math.max(0, Math.floor(crop.y * dims.h));
  const sw = Math.max(2, Math.min(dims.w - sx, Math.round(crop.w * dims.w)));
  const sh = Math.max(2, Math.min(dims.h - sy, Math.round(crop.h * dims.h)));

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);

  if (opts?.shape && opts.shape.kind !== 'rect') {
    const col = colorForAnnotationStatus(opts.status);
    drawShapeOnCanvas2D(
      ctx,
      opts.shape,
      crop,
      col,
      (nx) => nx * dims.w - sx,
      (ny) => ny * dims.h - sy,
      Math.max(2.5, Math.min(5, Math.round(Math.min(sw, sh) * 0.015)))
    );
  }
  if (opts?.label && sw >= 48 && sh >= 32) {
    drawBadgePill(
      ctx,
      6,
      6,
      opts.label,
      colorForAnnotationStatus(opts.status),
      undefined,
      sw,
      sh
    );
  }

  try {
    return canvas.toDataURL('image/png');
  } catch {
    return undefined;
  }
}

/**
 * Renders a downscaled overview PNG (max 960px wide) with all active annotations,
 * shapes, numbered `#N` badges, and short truncated note pills baked in for MCP.
 */
export function renderAnnotatedOverviewPng(
  source: HTMLImageElement | HTMLVideoElement | null,
  annotations: CaptureAnnotation[],
  maxWidth = 960
): string | undefined {
  const dims = getSourceDimensions(source);
  if (!source || !dims) return undefined;

  const scale = dims.w > maxWidth ? maxWidth / dims.w : 1;
  const outW = Math.max(2, Math.round(dims.w * scale));
  const outH = Math.max(2, Math.round(dims.h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;

  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(source, 0, 0, outW, outH);

  for (const ann of annotations) {
    const effStatus: 'open' | 'resolved' | 're-review' =
      ann.status === 'resolved' ? 'resolved' : ann.agent_fix?.summary ? 're-review' : 'open';
    const col = colorForAnnotationStatus(effStatus);
    drawShapeOnCanvas2D(
      ctx,
      ann.shape,
      ann.crop,
      col,
      (nx) => nx * outW,
      (ny) => ny * outH,
      2.5
    );
    const anchor = getShapeAnchor(ann);
    const ax = anchor.x * outW;
    const ay = Math.max(4, anchor.y * outH - 24);
    drawBadgePill(ctx, ax, ay, ann.label, col, ann.note, outW, outH);
  }

  try {
    return canvas.toDataURL('image/png');
  } catch {
    return undefined;
  }
}
