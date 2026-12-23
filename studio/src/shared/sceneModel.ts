/**
 * Unified 2D Freeform & 3D Scene Data Model + Non-Destructive Path Patching.
 *
 * Pure TypeScript (zero DOM dependencies) so it can be unit-tested in Node
 * and shared across 2D/3D viewports and custom tabs.
 */

export type JsonPath = Array<string | number>;

export type SceneDimension = '2d' | '3d';

export type SceneCoordinateSystem = 'right-handed' | 'left-handed';

export type SceneYAxis = 'down' | 'up';

export interface SceneTilemapPaletteEntry {
  asset?: string;
  /** Top-left pixel crop [x, y, width, height] inside the sprite sheet texture. */
  rect?: [number, number, number, number];
  /** Full source texture dimensions [width, height] in pixels. */
  texSize?: [number, number];
  color?: string;
}

export interface SceneTilemapLayer {
  cellSize: [number, number];
  /** Grid cell origin [col, row] (Unity Tilemap cellBounds.min). */
  origin: [number, number];
  cols: number;
  rows: number;
  palette: SceneTilemapPaletteEntry[];
  /** Occupied cells as [cellX, cellY, paletteIndex] in tilemap grid coordinates. */
  cells: Array<[number, number, number]>;
}

export type SceneProxyShape =
  | 'box'
  | 'sphere'
  | 'capsule'
  | 'cylinder'
  | 'light'
  | 'spawn'
  | 'marker'
  | 'camera';

export interface SceneTransformEncoding {
  posStyle: 'vec3' | 'vec2' | 'xyz-obj' | 'xy-obj' | 'xyz-flat' | 'xy-flat';
  rotStyle: 'vec3-deg' | 'vec3-rad' | 'scalar-deg' | 'scalar-rad' | 'none';
  scaleStyle: 'vec3' | 'vec2' | 'scalar' | 'none';
  posKey?: string;
  rotKey?: string;
  scaleKey?: string;
}

export interface SceneObject {
  id: string;
  label: string;
  kind: string;
  group?: string;
  color: string;
  assetRel?: string;
  spriteFrame?: number;
  frameSize?: [number, number];
  /** Optional top-left pixel crop [x, y, w, h] for sliced 2D sprite sheets (e.g. Unity SpriteMode.Multiple). */
  spriteRect?: [number, number, number, number];
  /** Optional full texture dimensions [width, height] in pixels paired with spriteRect. */
  textureSize?: [number, number];
  flipX?: boolean;
  flipY?: boolean;
  sortingOrder?: number;
  tiledTexture?: boolean;
  /** Optional 3D sprite billboard mode (e.g. Godot Sprite3D / 2.5D HD-2D games). */
  spriteBillboard?: 'none' | 'y' | 'enabled';
  /** Optional world units per texture pixel for 3D sprites (Godot Sprite3D default 0.01). */
  pixelSize?: number;
  /** Optional sprite sheet horizontal/vertical frame counts for 3D sprites. */
  hframes?: number;
  vframes?: number;
  /** Optional compact 2D Tilemap layer payload (e.g. Unity Tilemap exported as a single outliner object). */
  tilemap?: SceneTilemapLayer;
  shape: SceneProxyShape;
  size?: [number, number, number];
  locked?: boolean;
  /** Optional engine-mirror metadata (e.g. Unity GameObject hierarchy, prefab, tag, layer, components). */
  hierarchyPath?: string;
  prefabPath?: string;
  tag?: string;
  layer?: string;
  components?: string[];
  position: [number, number, number];
  rotationDeg: [number, number, number];
  scale: [number, number, number];
  sourcePath: JsonPath;
  encoding: SceneTransformEncoding;
  rawObject: Record<string, unknown>;
}

export interface SceneDocument {
  fileRel: string;
  id: string;
  name: string;
  dimension: SceneDimension;
  coordinateSystem?: SceneCoordinateSystem;
  yAxis?: SceneYAxis;
  pixelsPerUnit?: number;
  sourceEngine?: string;
  sourceScene?: string;
  exportedAt?: string;
  unitSize: number;
  rotationUnit: 'deg' | 'rad';
  bounds?: { width: number; height: number };
  backgroundTexture?: string;
  tileSize?: number;
  objects: SceneObject[];
  editable: boolean;
  readOnlyReason?: string;
}

/**
 * Convert a scene-space 3D position into Three.js right-handed render coordinates.
 * For Unity (left-handed Y-up, +Z forward), reflects Z so Inspector values and pins
 * remain in Unity-native (X, Y, Z) while Three.js renders with faithful chirality.
 */
export function scenePosToThree(
  pos: [number, number, number],
  coordSys: SceneCoordinateSystem = 'right-handed'
): [number, number, number] {
  if (coordSys === 'left-handed') {
    return [pos[0], pos[1], -pos[2]];
  }
  return [pos[0], pos[1], pos[2]];
}

/**
 * Inverse of `scenePosToThree` — converts a Three.js raycast hit back into scene-native coordinates.
 */
export function threePosToScene(
  pos: [number, number, number],
  coordSys: SceneCoordinateSystem = 'right-handed'
): [number, number, number] {
  if (coordSys === 'left-handed') {
    return [pos[0], pos[1], -pos[2]];
  }
  return [pos[0], pos[1], pos[2]];
}

/**
 * Convert scene-space Euler degrees into Three.js Euler radians + rotation order.
 * Unity applies extrinsic Z -> X -> Y (intrinsic YXZ); under Z-reflection into Three.js
 * right-handed space, Unity (rx, ry, rz) maps to Three.js Euler(-rx, -ry, +rz, 'YXZ').
 */
export function sceneRotDegToThreeEuler(
  rotDeg: [number, number, number],
  coordSys: SceneCoordinateSystem = 'right-handed'
): { x: number; y: number; z: number; order: 'XYZ' | 'YXZ' } {
  if (coordSys === 'left-handed') {
    return {
      x: -rotDeg[0] * DEG_TO_RAD,
      y: -rotDeg[1] * DEG_TO_RAD,
      z: rotDeg[2] * DEG_TO_RAD,
      order: 'YXZ',
    };
  }
  return {
    x: rotDeg[0] * DEG_TO_RAD,
    y: rotDeg[1] * DEG_TO_RAD,
    z: rotDeg[2] * DEG_TO_RAD,
    order: 'XYZ',
  };
}

/**
 * Compute the SVG pixels-per-world-unit scale for a 2D scene.
 * Pixel-space 2D scenes (e.g. Phaser/Tiled with unitSize >= 8) keep ppu = 1;
 * world-unit 2D scenes (e.g. Unity 2D with unitSize = 1) project using pixelsPerUnit (default 64)
 * so Inspector values & 2D pins remain in Unity-native meters while SVG renders crisp & legible.
 */
export function compute2DRenderPpu(
  doc: Pick<SceneDocument, 'unitSize' | 'pixelsPerUnit'> | null | undefined
): number {
  if (!doc) return 1;
  if (typeof doc.pixelsPerUnit === 'number' && Number.isFinite(doc.pixelsPerUnit) && doc.pixelsPerUnit > 0) {
    return Math.min(256, Math.max(1, doc.pixelsPerUnit));
  }
  return doc.unitSize <= 4 ? 64 : 1;
}

/**
 * Project a 2D scene-space point into SVG viewport coordinates.
 * When `yUp` is true (Unity 2D), +Y points upward and is flipped into SVG +Y-down space.
 */
export function scene2DPointToSvg(
  x: number,
  y: number,
  bounds: { minX: number; minY: number; maxY: number },
  opts: { yUp: boolean; ppu: number }
): { x: number; y: number } {
  const ppu = Math.max(0.001, opts.ppu || 1);
  return {
    x: (x - bounds.minX) * ppu,
    y: (opts.yUp ? bounds.maxY - y : y - bounds.minY) * ppu,
  };
}

/**
 * Inverse of `scene2DPointToSvg` — converts an SVG click/drag coordinate back to scene-native 2D coordinates.
 */
export function svgPointToScene2D(
  sx: number,
  sy: number,
  bounds: { minX: number; minY: number; maxY: number },
  opts: { yUp: boolean; ppu: number }
): { x: number; y: number } {
  const ppu = Math.max(0.001, opts.ppu || 1);
  return {
    x: bounds.minX + sx / ppu,
    y: opts.yUp ? bounds.maxY - sy / ppu : bounds.minY + sy / ppu,
  };
}

/**
 * Convert a 2D Z-rotation (degrees) into SVG rotate() degrees.
 * In Y-up engines (Unity 2D), positive Z rotation is counter-clockwise, opposite SVG's clockwise convention.
 */
export function scene2DRotationToSvgDeg(rotZDeg: number, yUp: boolean): number {
  if (!Number.isFinite(rotZDeg) || rotZDeg === 0) return 0;
  return yUp ? -rotZDeg : rotZDeg;
}

export interface TransformPatch {
  position?: [number, number, number];
  rotationDeg?: [number, number, number];
  scale?: [number, number, number];
}

const RESERVED_TRANSFORM_KEYS = new Set([
  'position',
  'pos',
  'x',
  'y',
  'z',
  'rotation',
  'rot',
  'rotationDeg',
  'rotation_deg',
  'angle',
  'yaw',
  'scale',
]);

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function roundClean(n: number, decimals = 3): number {
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

export function getAtPath(root: unknown, path: JsonPath): unknown {
  let cur = root;
  for (const seg of path) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (typeof seg === 'string' && (seg === '__proto__' || seg === 'constructor' || seg === 'prototype')) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return cur;
}

export function setAtPath<T>(root: T, path: JsonPath, value: unknown): T {
  if (path.length === 0) return value as T;
  const [head, ...rest] = path;
  if (Array.isArray(root) && typeof head === 'number') {
    const next = [...root];
    next[head] = setAtPath(next[head], rest, value);
    return next as unknown as T;
  }
  if (isPlainObj(root)) {
    const key = String(head);
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return root;
    }
    return {
      ...root,
      [key]: setAtPath(Object.prototype.hasOwnProperty.call(root, key) ? root[key] : undefined, rest, value),
    } as T;
  }
  return root;
}

function defaultColorForKind(kind: string): string {
  const k = kind.toLowerCase();
  if (/camera|cam\b/.test(k)) return '#58d1eb';
  if (/light|torch|brazier|lamp|lantern/.test(k)) return '#ff9438';
  if (/enemy|foe|orc|guard|boss|hazard|trap/.test(k)) return '#f85149';
  if (/player|hero|ally|spawn|start|knight/.test(k)) return '#3fb950';
  if (/pickup|chest|coin|loot|relic|objective|goal/.test(k)) return '#e3b341';
  if (/wall|pillar|column|arch|gate|floor|ground|terrain|stairs|rock/.test(k)) return '#7c8aa3';
  return '#58d1eb';
}

function defaultShapeForKind(kind: string): SceneProxyShape {
  const k = kind.toLowerCase();
  if (/camera|cam\b/.test(k)) return 'camera';
  if (/light|torch|brazier|lamp|lantern/.test(k)) return 'light';
  if (/player|hero|spawn|start/.test(k)) return 'spawn';
  if (/enemy|foe|npc|guard|orc|knight|character/.test(k)) return 'capsule';
  if (/pillar|column|barrel|tree|tower/.test(k)) return 'cylinder';
  if (/orb|coin|crystal|sphere/.test(k)) return 'sphere';
  if (/waypoint|trigger|marker|objective/.test(k)) return 'marker';
  return 'box';
}

function isRoomBlueprint(obj: Record<string, unknown>): boolean {
  return Array.isArray(obj.rooms) && Array.isArray(obj.walls) && typeof obj.tile_size === 'number';
}

function isGridLike(obj: Record<string, unknown>): boolean {
  if (obj.gridType === 'square' || obj.gridType === 'hex') return true;
  if (Array.isArray(obj.levels) && obj.levels.length > 0 && isPlainObj(obj.levels[0]) && Array.isArray(obj.levels[0].layerInstances)) {
    return true;
  }
  if (Array.isArray(obj.layers) && obj.layers.length > 0) return true;
  if (Array.isArray(obj.grid) && obj.grid.length > 0) return true;
  if (typeof obj.cols === 'number' && typeof obj.rows === 'number' && Array.isArray(obj.tiles)) return true;
  return false;
}

function isNumArray(v: unknown, minLen: number): v is number[] {
  return Array.isArray(v) && v.length >= minLen && v.slice(0, minLen).every((n) => typeof n === 'number' && Number.isFinite(n));
}

function extractAssetRel(obj: Record<string, unknown>): string | undefined {
  for (const key of ['asset', 'model', 'mesh', 'glb', 'gltf', 'sprite', 'texture']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function looks3DObject(obj: Record<string, unknown>): boolean {
  const pos = obj.position ?? obj.pos;
  if (isNumArray(pos, 3)) return true;
  if (isPlainObj(pos) && typeof pos.z === 'number') return true;
  if (typeof obj.z === 'number') return true;
  const asset = extractAssetRel(obj);
  if (asset && /\.(glb|gltf|fbx|obj)$/i.test(asset)) return true;
  const rot = obj.rotation ?? obj.rot;
  if (isNumArray(rot, 3)) return true;
  const scale = obj.scale;
  if (isNumArray(scale, 3)) return true;
  return false;
}

function hasAnyPosition(obj: Record<string, unknown>): boolean {
  const pos = obj.position ?? obj.pos;
  if (isNumArray(pos, 2)) return true;
  if (isPlainObj(pos) && typeof pos.x === 'number' && typeof pos.y === 'number') return true;
  if (typeof obj.x === 'number' && typeof obj.y === 'number') return true;
  return false;
}

function parseSingleObject(
  raw: Record<string, unknown>,
  sourcePath: JsonPath,
  defaultKind: string,
  idx: number,
  dimension: SceneDimension,
  rotationUnit: 'deg' | 'rad'
): SceneObject {
  const kind = String(raw.kind ?? raw.type ?? defaultKind);
  const id = String(raw.id ?? `${kind}_${idx + 1}`);
  const label = String(raw.label ?? raw.name ?? id);
  const color = typeof raw.color === 'string' && raw.color.startsWith('#') ? raw.color : defaultColorForKind(kind);
  const assetRel = extractAssetRel(raw);
  const shape: SceneProxyShape =
    typeof raw.shape === 'string' &&
    ['box', 'sphere', 'capsule', 'cylinder', 'light', 'spawn', 'marker', 'camera'].includes(raw.shape)
      ? (raw.shape as SceneProxyShape)
      : defaultShapeForKind(kind);

  // Position parsing & encoding capture
  let position: [number, number, number] = [0, 0, 0];
  let posStyle: SceneTransformEncoding['posStyle'] = dimension === '3d' ? 'vec3' : 'vec2';
  let posKey: string | undefined = 'position';

  const rawPosKey = raw.position !== undefined ? 'position' : raw.pos !== undefined ? 'pos' : undefined;
  const rawPosVal = rawPosKey ? raw[rawPosKey] : undefined;

  if (isNumArray(rawPosVal, 3)) {
    position = [rawPosVal[0], rawPosVal[1], rawPosVal[2]];
    posStyle = 'vec3';
    posKey = rawPosKey;
  } else if (isNumArray(rawPosVal, 2)) {
    position = [rawPosVal[0], rawPosVal[1], 0];
    posStyle = 'vec2';
    posKey = rawPosKey;
  } else if (isPlainObj(rawPosVal) && typeof rawPosVal.x === 'number' && typeof rawPosVal.y === 'number') {
    if (typeof rawPosVal.z === 'number' || dimension === '3d') {
      position = [Number(rawPosVal.x), Number(rawPosVal.y), Number(rawPosVal.z ?? 0)];
      posStyle = 'xyz-obj';
    } else {
      position = [Number(rawPosVal.x), Number(rawPosVal.y), 0];
      posStyle = 'xy-obj';
    }
    posKey = rawPosKey;
  } else if (typeof raw.x === 'number' && typeof raw.y === 'number') {
    if (typeof raw.z === 'number' || dimension === '3d') {
      position = [Number(raw.x), Number(raw.y), Number(raw.z ?? 0)];
      posStyle = 'xyz-flat';
    } else {
      position = [Number(raw.x), Number(raw.y), 0];
      posStyle = 'xy-flat';
    }
    posKey = undefined;
  }

  // Rotation parsing & encoding capture
  let rotationDeg: [number, number, number] = [0, 0, 0];
  let rotStyle: SceneTransformEncoding['rotStyle'] = 'none';
  let rotKey: string | undefined;
  const toDeg = (v: number) => (rotationUnit === 'rad' ? roundClean(v * RAD_TO_DEG, 2) : roundClean(v, 2));

  const candidateRotKey =
    raw.rotation !== undefined
      ? 'rotation'
      : raw.rot !== undefined
        ? 'rot'
        : raw.rotationDeg !== undefined
          ? 'rotationDeg'
          : raw.angle !== undefined
            ? 'angle'
            : raw.yaw !== undefined
              ? 'yaw'
              : undefined;

  if (candidateRotKey) {
    const rv = raw[candidateRotKey];
    rotKey = candidateRotKey;
    const isExplicitDeg = candidateRotKey === 'rotationDeg';
    const conv = (v: number) => (isExplicitDeg ? roundClean(v, 2) : toDeg(v));
    if (isNumArray(rv, 3)) {
      rotationDeg = [conv(rv[0]), conv(rv[1]), conv(rv[2])];
      rotStyle = isExplicitDeg || rotationUnit === 'deg' ? 'vec3-deg' : 'vec3-rad';
    } else if (typeof rv === 'number' && Number.isFinite(rv)) {
      if (dimension === '3d') {
        rotationDeg = [0, conv(rv), 0];
      } else {
        rotationDeg = [0, 0, conv(rv)];
      }
      rotStyle = isExplicitDeg || rotationUnit === 'deg' ? 'scalar-deg' : 'scalar-rad';
    }
  }

  // Scale parsing & encoding capture
  let scale: [number, number, number] = [1, 1, 1];
  let scaleStyle: SceneTransformEncoding['scaleStyle'] = 'none';
  let scaleKey: string | undefined;

  if (raw.scale !== undefined) {
    scaleKey = 'scale';
    if (isNumArray(raw.scale, 3)) {
      scale = [raw.scale[0], raw.scale[1], raw.scale[2]];
      scaleStyle = 'vec3';
    } else if (isNumArray(raw.scale, 2)) {
      scale = [raw.scale[0], raw.scale[1], 1];
      scaleStyle = 'vec2';
    } else if (typeof raw.scale === 'number' && Number.isFinite(raw.scale)) {
      scale = [raw.scale, raw.scale, raw.scale];
      scaleStyle = 'scalar';
    }
  }

  // Optional bounding size
  let size: [number, number, number] | undefined;
  if (isNumArray(raw.size, 3)) {
    size = [raw.size[0], raw.size[1], raw.size[2]];
  } else if (isNumArray(raw.size, 2)) {
    size = [raw.size[0], raw.size[1], 1];
  } else if (typeof raw.width === 'number' && typeof raw.height === 'number') {
    size = [raw.width, raw.height, typeof raw.depth === 'number' ? raw.depth : 1];
  }

  const spriteFrame =
    typeof raw.spriteFrame === 'number' && Number.isFinite(raw.spriteFrame)
      ? Math.max(0, Math.floor(raw.spriteFrame))
      : typeof raw.sprite_frame === 'number' && Number.isFinite(raw.sprite_frame)
        ? Math.max(0, Math.floor(raw.sprite_frame))
        : typeof raw.frame === 'number' && Number.isFinite(raw.frame)
          ? Math.max(0, Math.floor(raw.frame))
          : undefined;
  let frameSize: [number, number] | undefined;
  if (isNumArray(raw.frameSize, 2) && raw.frameSize[0] > 0 && raw.frameSize[1] > 0) {
    frameSize = [raw.frameSize[0], raw.frameSize[1]];
  } else if (
    typeof raw.frameWidth === 'number' &&
    typeof raw.frameHeight === 'number' &&
    raw.frameWidth > 0 &&
    raw.frameHeight > 0
  ) {
    frameSize = [raw.frameWidth, raw.frameHeight];
  }
  const tiledTexture = raw.tiled === true || raw.textureMode === 'tile';
  const spriteRect: [number, number, number, number] | undefined =
    isNumArray(raw.spriteRect, 4) && raw.spriteRect[2] > 0 && raw.spriteRect[3] > 0
      ? [raw.spriteRect[0], raw.spriteRect[1], raw.spriteRect[2], raw.spriteRect[3]]
      : undefined;
  const textureSize: [number, number] | undefined =
    isNumArray(raw.textureSize, 2) && raw.textureSize[0] > 0 && raw.textureSize[1] > 0
      ? [raw.textureSize[0], raw.textureSize[1]]
      : undefined;
  const flipX = raw.flipX === true || raw.flip_h === true ? true : undefined;
  const flipY = raw.flipY === true || raw.flip_v === true ? true : undefined;
  const sortingOrder =
    typeof raw.sortingOrder === 'number' && Number.isFinite(raw.sortingOrder) ? Math.round(raw.sortingOrder) : undefined;
  const rawBb = raw.spriteBillboard ?? raw.billboard;
  const spriteBillboard: SceneObject['spriteBillboard'] =
    rawBb === 'y' || rawBb === 2
      ? 'y'
      : rawBb === 'enabled' || rawBb === true || rawBb === 1
        ? 'enabled'
        : rawBb === 'none' || rawBb === false || rawBb === 0
          ? 'none'
          : undefined;
  const rawPxSize = Number(raw.pixelSize ?? raw.pixel_size);
  const pixelSize = Number.isFinite(rawPxSize) && rawPxSize > 0 ? rawPxSize : undefined;
  const rawHf = Number(raw.hframes);
  const hframes = Number.isFinite(rawHf) && rawHf >= 1 ? Math.round(rawHf) : undefined;
  const rawVf = Number(raw.vframes);
  const vframes = Number.isFinite(rawVf) && rawVf >= 1 ? Math.round(rawVf) : undefined;

  let tilemap: SceneTilemapLayer | undefined;
  if (isPlainObj(raw.tilemap) && Array.isArray(raw.tilemap.cells) && Array.isArray(raw.tilemap.palette)) {
    const rawTm = raw.tilemap;
    const rawPalette = rawTm.palette as unknown[];
    const rawCells = rawTm.cells as unknown[];
    const cellSize: [number, number] = isNumArray(rawTm.cellSize, 2)
      ? [Math.max(0.01, rawTm.cellSize[0]), Math.max(0.01, rawTm.cellSize[1])]
      : [1, 1];
    const origin: [number, number] = isNumArray(rawTm.origin, 2) ? [rawTm.origin[0], rawTm.origin[1]] : [0, 0];
    const palette: SceneTilemapPaletteEntry[] = [];
    for (const p of rawPalette) {
      if (!isPlainObj(p)) {
        palette.push({});
        continue;
      }
      const entry: SceneTilemapPaletteEntry = {};
      if (typeof p.asset === 'string' && p.asset.trim()) entry.asset = p.asset.trim();
      if (isNumArray(p.rect, 4) && p.rect[2] > 0 && p.rect[3] > 0) {
        entry.rect = [p.rect[0], p.rect[1], p.rect[2], p.rect[3]];
      }
      if (isNumArray(p.texSize, 2) && p.texSize[0] > 0 && p.texSize[1] > 0) {
        entry.texSize = [p.texSize[0], p.texSize[1]];
      }
      if (typeof p.color === 'string' && p.color.trim()) entry.color = p.color.trim();
      palette.push(entry);
    }
    const cells: Array<[number, number, number]> = [];
    for (const c of rawCells) {
      if (isNumArray(c, 3)) {
        cells.push([c[0], c[1], Math.floor(c[2])]);
      }
    }
    const cols = typeof rawTm.cols === 'number' && Number.isFinite(rawTm.cols) ? Math.max(1, Math.round(rawTm.cols)) : 1;
    const rows = typeof rawTm.rows === 'number' && Number.isFinite(rawTm.rows) ? Math.max(1, Math.round(rawTm.rows)) : 1;
    if (cells.length > 0) {
      tilemap = { cellSize, origin, cols, rows, palette, cells };
    }
  }

  const groupName = typeof raw.group === 'string' && raw.group.trim() ? raw.group.trim() : undefined;
  const hierarchyPath =
    typeof raw.hierarchyPath === 'string' && raw.hierarchyPath.trim()
      ? raw.hierarchyPath.trim()
      : typeof raw.hierarchy_path === 'string' && raw.hierarchy_path.trim()
        ? raw.hierarchy_path.trim()
        : undefined;
  const prefabPath =
    typeof raw.prefabPath === 'string' && raw.prefabPath.trim()
      ? raw.prefabPath.trim()
      : typeof raw.prefab_path === 'string' && raw.prefab_path.trim()
        ? raw.prefab_path.trim()
        : undefined;
  const tag = typeof raw.tag === 'string' && raw.tag.trim() ? raw.tag.trim() : undefined;
  const layer = typeof raw.layer === 'string' && raw.layer.trim() ? raw.layer.trim() : undefined;
  const components = Array.isArray(raw.components)
    ? raw.components.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim())
    : undefined;

  return {
    id,
    label,
    kind,
    ...(groupName ? { group: groupName } : {}),
    color,
    assetRel,
    ...(spriteFrame !== undefined ? { spriteFrame } : {}),
    ...(frameSize ? { frameSize } : {}),
    ...(spriteRect ? { spriteRect } : {}),
    ...(textureSize ? { textureSize } : {}),
    ...(flipX ? { flipX: true } : {}),
    ...(flipY ? { flipY: true } : {}),
    ...(sortingOrder !== undefined ? { sortingOrder } : {}),
    ...(tiledTexture ? { tiledTexture: true } : {}),
    ...(spriteBillboard ? { spriteBillboard } : {}),
    ...(pixelSize !== undefined ? { pixelSize } : {}),
    ...(hframes !== undefined ? { hframes } : {}),
    ...(vframes !== undefined ? { vframes } : {}),
    ...(tilemap ? { tilemap } : {}),
    shape,
    size,
    locked: raw.locked === true,
    ...(hierarchyPath ? { hierarchyPath } : {}),
    ...(prefabPath ? { prefabPath } : {}),
    ...(tag ? { tag } : {}),
    ...(layer ? { layer } : {}),
    ...(components && components.length > 0 ? { components } : {}),
    position,
    rotationDeg,
    scale,
    sourcePath,
    encoding: {
      posStyle,
      rotStyle,
      scaleStyle,
      posKey,
      rotKey,
      scaleKey,
    },
    rawObject: raw,
  };
}

const OBJECT_ARRAY_KEYS: Array<{ key: string; defaultKind: string }> = [
  { key: 'objects', defaultKind: 'prop' },
  { key: 'entities', defaultKind: 'entity' },
  { key: 'props', defaultKind: 'prop' },
  { key: 'lights', defaultKind: 'light' },
  { key: 'spawns', defaultKind: 'spawn' },
  { key: 'pickups', defaultKind: 'pickup' },
  { key: 'actors', defaultKind: 'actor' },
];

export function parseSceneDocument(fileRel: string, rawData: unknown): SceneDocument | null {
  if (!isPlainObj(rawData)) return null;
  if (isRoomBlueprint(rawData) || isGridLike(rawData)) return null;

  // Collect candidate object arrays
  const foundArrays: Array<{ key: string; defaultKind: string; items: Record<string, unknown>[] }> = [];
  for (const { key, defaultKind } of OBJECT_ARRAY_KEYS) {
    const arr = rawData[key];
    if (!Array.isArray(arr) || arr.length === 0) continue;
    const valid = arr.filter((it): it is Record<string, unknown> => isPlainObj(it) && hasAnyPosition(it));
    if (valid.length > 0) {
      foundArrays.push({ key, defaultKind, items: arr as Record<string, unknown>[] });
    }
  }

  const explicitDim =
    rawData.dimension === '3d' || rawData.dimension === '3D'
      ? '3d'
      : rawData.dimension === '2d' || rawData.dimension === '2D'
        ? '2d'
        : null;

  if (foundArrays.length === 0 && !explicitDim) return null;

  let detected3D = explicitDim === '3d';
  if (!explicitDim) {
    for (const grp of foundArrays) {
      if (grp.items.some((it) => isPlainObj(it) && looks3DObject(it))) {
        detected3D = true;
        break;
      }
    }
  }

  const dimension: SceneDimension = detected3D ? '3d' : '2d';
  const rotationUnit: 'deg' | 'rad' = rawData.rotationUnit === 'rad' || rawData.rotation_unit === 'rad' ? 'rad' : 'deg';
  const unitSize = Math.max(
    0.1,
    Number(rawData.unitSize ?? rawData.gridSize ?? rawData.tileSize ?? rawData.tile_size ?? (dimension === '3d' ? 1 : 32))
  );

  const objects: SceneObject[] = [];
  if (isPlainObj(rawData.camera) && hasAnyPosition(rawData.camera)) {
    const camObj = parseSingleObject(rawData.camera, ['camera'], 'camera', 0, dimension, rotationUnit);
    camObj.id =
      typeof rawData.camera.id === 'string' && rawData.camera.id.trim()
        ? rawData.camera.id.trim()
        : '__scene_camera__';
    camObj.label = String(rawData.camera.label || rawData.camera.name || 'Game Camera');
    camObj.kind = 'camera';
    camObj.shape = 'camera';
    objects.push(camObj);
  }
  for (const grp of foundArrays) {
    grp.items.forEach((rawItem, idx) => {
      if (!isPlainObj(rawItem) || !hasAnyPosition(rawItem)) return;
      objects.push(parseSingleObject(rawItem, [grp.key, idx], grp.defaultKind, idx, dimension, rotationUnit));
    });
  }

  if (objects.length === 0 && !explicitDim) return null;

  const baseId =
    (typeof rawData.id === 'string' && rawData.id.trim()) ||
    fileRel.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_');
  const baseName =
    (typeof rawData.name === 'string' && rawData.name.trim()) ||
    (typeof rawData.title === 'string' && rawData.title.trim()) ||
    fileRel;

  const rawBounds = isPlainObj(rawData.bounds) ? rawData.bounds : null;
  const bounds =
    rawBounds &&
    typeof rawBounds.width === 'number' &&
    typeof rawBounds.height === 'number' &&
    rawBounds.width > 0 &&
    rawBounds.height > 0
      ? { width: rawBounds.width, height: rawBounds.height }
      : undefined;

  let backgroundTexture: string | undefined;
  for (const key of ['backgroundTexture', 'floorTexture', 'defaultTexture', 'tileTexture', 'biome']) {
    const v = rawData[key];
    if (typeof v === 'string' && v.trim()) {
      backgroundTexture = v.trim();
      break;
    }
  }
  const tileSizeRaw = Number(rawData.tileSize ?? rawData.tile_size);
  const tileSize = Number.isFinite(tileSizeRaw) && tileSizeRaw >= 8 ? Math.round(tileSizeRaw) : undefined;

  const sourceEngine =
    typeof rawData.engine === 'string' && rawData.engine.trim()
      ? rawData.engine.trim().toLowerCase()
      : undefined;
  const rawCoordSys = typeof rawData.coordinateSystem === 'string' ? rawData.coordinateSystem.trim().toLowerCase() : '';
  const coordinateSystem: SceneCoordinateSystem =
    rawCoordSys === 'left-handed' || rawCoordSys === 'unity' || sourceEngine === 'unity'
      ? 'left-handed'
      : 'right-handed';
  const rawYAxis = typeof rawData.yAxis === 'string' ? rawData.yAxis.trim().toLowerCase() : '';
  const yAxis: SceneYAxis =
    rawYAxis === 'up' || (rawYAxis !== 'down' && dimension === '2d' && sourceEngine === 'unity')
      ? 'up'
      : 'down';
  const rawPpu = Number(rawData.pixelsPerUnit ?? rawData.pixels_per_unit);
  const pixelsPerUnit = Number.isFinite(rawPpu) && rawPpu > 0 ? Math.min(256, Math.max(1, rawPpu)) : undefined;
  const sourceScene =
    typeof rawData.sourceScene === 'string' && rawData.sourceScene.trim()
      ? rawData.sourceScene.trim()
      : typeof rawData.source_scene === 'string' && rawData.source_scene.trim()
        ? rawData.source_scene.trim()
        : undefined;
  const exportedAt =
    typeof rawData.exportedAt === 'string' && rawData.exportedAt.trim()
      ? rawData.exportedAt.trim()
      : typeof rawData.exported_at === 'string' && rawData.exported_at.trim()
        ? rawData.exported_at.trim()
        : undefined;
  const isReadOnly =
    rawData.readOnly === true ||
    rawData.read_only === true ||
    rawData.editable === false ||
    sourceEngine === 'unity';
  const readOnlyReason =
    typeof rawData.readOnlyReason === 'string' && rawData.readOnlyReason.trim()
      ? rawData.readOnlyReason.trim()
      : isReadOnly
        ? sourceEngine === 'unity'
          ? 'Read-only Unity scene mirror — inspect, drop pins, and leave notes for your agent, or edit directly in Unity.'
          : sourceEngine === 'godot'
            ? 'Read-only Godot .tscn scene — inspect, drop pins, and leave notes for your agent, or edit directly in Godot Editor.'
            : 'This scene snapshot is read-only. Drop pins or verdicts for your agent to request edits.'
        : undefined;

  return {
    fileRel,
    id: baseId,
    name: baseName,
    dimension,
    coordinateSystem,
    ...(dimension === '2d' ? { yAxis } : {}),
    ...(pixelsPerUnit !== undefined ? { pixelsPerUnit } : {}),
    ...(sourceEngine ? { sourceEngine } : {}),
    ...(sourceScene ? { sourceScene } : {}),
    ...(exportedAt ? { exportedAt } : {}),
    unitSize,
    rotationUnit,
    ...(bounds ? { bounds } : {}),
    ...(backgroundTexture ? { backgroundTexture } : {}),
    ...(tileSize ? { tileSize } : {}),
    objects,
    editable: !isReadOnly,
    ...(readOnlyReason ? { readOnlyReason } : {}),
  };
}

/**
 * Non-destructively patch an object's transform on the raw JSON/RON document,
 * preserving its original encoding (array vs object vs flat fields, deg vs rad)
 * and leaving all unknown game-specific keys untouched.
 */
export function patchSceneObjectTransform<T>(
  rawDoc: T,
  obj: SceneObject,
  patch: TransformPatch,
  dimension: SceneDimension = '3d',
  docRotationUnit: 'deg' | 'rad' = 'deg'
): T {
  const existing = getAtPath(rawDoc, obj.sourcePath);
  if (!isPlainObj(existing)) return rawDoc;

  const nextObj: Record<string, unknown> = { ...existing };
  const enc = obj.encoding;

  if (patch.position) {
    const [px, py, pz] = patch.position.map((v) => roundClean(v, 3));
    if (enc.posStyle === 'vec3') {
      nextObj[enc.posKey || 'position'] = [px, py, pz];
    } else if (enc.posStyle === 'vec2') {
      nextObj[enc.posKey || 'position'] = [px, py];
    } else if (enc.posStyle === 'xyz-obj') {
      const prevPos = isPlainObj(nextObj[enc.posKey || 'position'])
        ? (nextObj[enc.posKey || 'position'] as Record<string, unknown>)
        : {};
      nextObj[enc.posKey || 'position'] = { ...prevPos, x: px, y: py, z: pz };
    } else if (enc.posStyle === 'xy-obj') {
      const prevPos = isPlainObj(nextObj[enc.posKey || 'position'])
        ? (nextObj[enc.posKey || 'position'] as Record<string, unknown>)
        : {};
      nextObj[enc.posKey || 'position'] = { ...prevPos, x: px, y: py };
    } else if (enc.posStyle === 'xyz-flat') {
      nextObj.x = px;
      nextObj.y = py;
      nextObj.z = pz;
    } else {
      nextObj.x = px;
      nextObj.y = py;
    }
  }

  if (patch.rotationDeg) {
    const [rx, ry, rz] = patch.rotationDeg;
    const isRad =
      enc.rotStyle === 'vec3-rad' ||
      enc.rotStyle === 'scalar-rad' ||
      (enc.rotStyle === 'none' && docRotationUnit === 'rad');
    const out = (deg: number) => (isRad ? roundClean(deg * DEG_TO_RAD, 4) : roundClean(deg, 2));

    if (enc.rotStyle === 'vec3-deg' || enc.rotStyle === 'vec3-rad') {
      nextObj[enc.rotKey || 'rotation'] = [out(rx), out(ry), out(rz)];
    } else if (enc.rotStyle === 'scalar-deg' || enc.rotStyle === 'scalar-rad') {
      nextObj[enc.rotKey || 'rotation'] = out(dimension === '3d' ? ry : rz);
    } else {
      // Object had no rotation key yet — add clean canonical key
      if (dimension === '3d') {
        nextObj.rotation = [out(rx), out(ry), out(rz)];
      } else {
        nextObj.rotation = out(rz);
      }
    }
  }

  if (patch.scale) {
    const [sx, sy, sz] = patch.scale.map((v) => roundClean(v, 3));
    if (enc.scaleStyle === 'vec3') {
      nextObj[enc.scaleKey || 'scale'] = [sx, sy, sz];
    } else if (enc.scaleStyle === 'vec2') {
      nextObj[enc.scaleKey || 'scale'] = [sx, sy];
    } else if (enc.scaleStyle === 'scalar') {
      nextObj[enc.scaleKey || 'scale'] = sx;
    } else {
      nextObj.scale = dimension === '3d' ? [sx, sy, sz] : [sx, sy];
    }
  }

  return setAtPath(rawDoc, obj.sourcePath, nextObj);
}

/**
 * Non-destructively patch a single basic property on a SceneObject.
 */
export function patchSceneObjectProperty<T>(
  rawDoc: T,
  obj: SceneObject,
  propKey: string,
  value: unknown
): T {
  const existing = getAtPath(rawDoc, obj.sourcePath);
  if (!isPlainObj(existing)) return rawDoc;
  if (value === undefined) {
    if (!(propKey in existing)) return rawDoc;
    const nextObj = { ...existing };
    delete nextObj[propKey];
    return setAtPath(rawDoc, obj.sourcePath, nextObj);
  }
  return setAtPath(rawDoc, [...obj.sourcePath, propKey], value);
}

/**
 * Extract basic editable non-transform properties from any object record.
 */
export function extractBasicProperties(
  rawObj: Record<string, unknown>,
  extraExclude?: Set<string>
): Array<{ key: string; value: unknown }> {
  const out: Array<{ key: string; value: unknown }> = [];
  for (const [k, v] of Object.entries(rawObj)) {
    if (RESERVED_TRANSFORM_KEYS.has(k) || extraExclude?.has(k)) continue;
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      (Array.isArray(v) && v.length >= 2 && v.length <= 4 && v.every((n) => typeof n === 'number'))
    ) {
      out.push({ key: k, value: v });
    }
  }
  return out;
}

/**
 * Add a brand-new SceneObject into the scene document's primary array with a unique ID.
 */
export function addSceneObject<T>(
  rawDoc: T,
  sceneDoc: SceneDocument,
  spec: {
    idPrefix?: string;
    label: string;
    kind: string;
    asset?: string;
    shape?: SceneProxyShape;
    position: [number, number, number];
    rotation?: [number, number, number];
    scale?: [number, number, number];
    color?: string;
    extra?: Record<string, unknown>;
  }
): { nextDoc: T; newId: string } {
  let parentPath: JsonPath = ['objects'];
  const firstArrayObj = sceneDoc.objects.find(
    (o) => o.sourcePath.length >= 2 && typeof o.sourcePath[o.sourcePath.length - 1] === 'number'
  );
  if (firstArrayObj) {
    parentPath = firstArrayObj.sourcePath.slice(0, -1);
  } else if (Array.isArray(rawDoc)) {
    parentPath = [];
  } else if (isPlainObj(rawDoc)) {
    for (const candidate of ['objects', 'entities', 'props', 'nodes', 'items']) {
      if (Array.isArray(rawDoc[candidate])) {
        parentPath = [candidate];
        break;
      }
    }
  }

  const existingArr = getAtPath(rawDoc, parentPath);
  const arr = Array.isArray(existingArr) ? existingArr : [];
  const existingIds = new Set(
    arr.map((it) => (isPlainObj(it) && typeof it.id === 'string' ? it.id : '')).filter(Boolean)
  );

  const prefix =
    (spec.idPrefix || spec.kind || 'object')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'object';
  let counter = 1;
  let newId = `${prefix}_${counter}`;
  while (existingIds.has(newId)) {
    counter += 1;
    newId = `${prefix}_${counter}`;
  }

  const pos = spec.position.map((n) => roundClean(n, 2));
  const rot = (spec.rotation || [0, 0, 0]).map((n) => roundClean(n, 2));
  const scl = (spec.scale || [1, 1, 1]).map((n) => roundClean(n, 3));

  const record: Record<string, unknown> = {
    id: newId,
    label: spec.label,
    kind: spec.kind,
    ...(spec.asset ? { asset: spec.asset } : {}),
    ...(spec.shape ? { shape: spec.shape } : {}),
    position: sceneDoc.dimension === '3d' ? [pos[0], pos[1], pos[2]] : [pos[0], pos[1]],
    ...(sceneDoc.dimension === '3d' ? { rotation: [rot[0], rot[1], rot[2]], scale: [scl[0], scl[1], scl[2]] } : {}),
    color: spec.color || defaultColorForKind(spec.kind),
    ...(spec.extra || {}),
  };

  const nextArr = [...arr, record];
  const nextDoc = parentPath.length === 0 ? (nextArr as unknown as T) : setAtPath(rawDoc, parentPath, nextArr);
  return { nextDoc, newId };
}

/**
 * Duplicate a SceneObject inside its parent array with a unique ID and slight offset.
 */
export function duplicateSceneObject<T>(
  rawDoc: T,
  obj: SceneObject,
  offset: [number, number, number] = [1, 0, 1],
  dimension: SceneDimension = '3d',
  docRotationUnit: 'deg' | 'rad' = 'deg'
): { nextDoc: T; newId: string } {
  const parentPath = obj.sourcePath.slice(0, -1);
  const idx = obj.sourcePath[obj.sourcePath.length - 1];
  const parent = getAtPath(rawDoc, parentPath);
  if (!Array.isArray(parent) || typeof idx !== 'number') {
    return { nextDoc: rawDoc, newId: obj.id };
  }

  const existingIds = new Set(
    parent.map((it) => (isPlainObj(it) && typeof it.id === 'string' ? it.id : '')).filter(Boolean)
  );
  const baseId = obj.id.replace(/_\d+$/, '');
  let counter = 2;
  let newId = `${baseId}_${counter}`;
  while (existingIds.has(newId)) {
    counter += 1;
    newId = `${baseId}_${counter}`;
  }

  const cloned = structuredClone(parent[idx]) as Record<string, unknown>;
  if (typeof cloned.id === 'string' || 'id' in cloned) cloned.id = newId;
  if (typeof cloned.label === 'string') cloned.label = `${cloned.label} (${counter})`;
  else if (typeof cloned.name === 'string') cloned.name = `${cloned.name} (${counter})`;

  const nextArr = [...parent.slice(0, idx + 1), cloned, ...parent.slice(idx + 1)];
  let nextDoc = setAtPath(rawDoc, parentPath, nextArr);
  const insertedObj: SceneObject = {
    ...obj,
    id: newId,
    sourcePath: [...parentPath, idx + 1],
  };
  nextDoc = patchSceneObjectTransform(
    nextDoc,
    insertedObj,
    {
      position: [
        obj.position[0] + offset[0],
        obj.position[1] + offset[1],
        obj.position[2] + offset[2],
      ],
    },
    dimension,
    docRotationUnit
  );

  return { nextDoc, newId };
}

/**
 * Delete a SceneObject from its parent array.
 */
export function deleteSceneObject<T>(rawDoc: T, obj: SceneObject): T {
  const parentPath = obj.sourcePath.slice(0, -1);
  const idx = obj.sourcePath[obj.sourcePath.length - 1];
  const parent = getAtPath(rawDoc, parentPath);
  if (!Array.isArray(parent) || typeof idx !== 'number') return rawDoc;
  const nextArr = [...parent.slice(0, idx), ...parent.slice(idx + 1)];
  return setAtPath(rawDoc, parentPath, nextArr);
}

export interface SceneObjectGroup {
  key: string;
  label: string;
  isCustomGroup: boolean;
  items: SceneObject[];
}

const CANONICAL_KIND_ORDER = [
  'camera',
  'player',
  'spawn',
  'npc',
  'boss',
  'enemy',
  'architecture',
  'building',
  'portal',
  'interactable',
  'pickup',
  'chest',
  'light',
  'prop',
];

function formatKindLabel(raw: string): string {
  return raw.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Group scene objects for both 2D and 3D outliners.
 * Objects with an explicit `group` field appear in named custom groups;
 * remaining objects group by their `kind` in canonical editor order.
 */
export function groupSceneObjects(objects: SceneObject[]): SceneObjectGroup[] {
  const customMap = new Map<string, SceneObject[]>();
  const kindMap = new Map<string, SceneObject[]>();

  for (const obj of objects) {
    if (obj.group && obj.group.trim()) {
      const g = obj.group.trim();
      const list = customMap.get(g) || [];
      list.push(obj);
      customMap.set(g, list);
    } else {
      const k = (obj.kind || 'prop').toLowerCase();
      const list = kindMap.get(k) || [];
      list.push(obj);
      kindMap.set(k, list);
    }
  }

  const customGroups: SceneObjectGroup[] = Array.from(customMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, items]) => ({
      key: `group:${name}`,
      label: name,
      isCustomGroup: true,
      items,
    }));

  const kindGroups: SceneObjectGroup[] = Array.from(kindMap.entries())
    .sort((a, b) => {
      const ia = CANONICAL_KIND_ORDER.indexOf(a[0]);
      const ib = CANONICAL_KIND_ORDER.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a[0].localeCompare(b[0]);
    })
    .map(([kind, items]) => ({
      key: `kind:${kind}`,
      label: formatKindLabel(kind),
      isCustomGroup: false,
      items,
    }));

  return [...customGroups, ...kindGroups];
}

/**
 * List sorted unique custom group names currently present in the scene.
 */
export function listCustomGroups(objects: SceneObject[]): string[] {
  const set = new Set<string>();
  for (const obj of objects) {
    if (obj.group && obj.group.trim()) set.add(obj.group.trim());
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/**
 * Atomically patch transforms across multiple unlocked SceneObjects in one immutable pass.
 */
export function patchSceneObjectsTransform<T>(
  rawDoc: T,
  objects: SceneObject[],
  getPatch: (obj: SceneObject) => TransformPatch | null,
  dimension: SceneDimension = '3d',
  docRotationUnit: 'deg' | 'rad' = 'deg'
): T {
  let nextDoc = rawDoc;
  for (const obj of objects) {
    if (obj.locked) continue;
    const patch = getPatch(obj);
    if (!patch) continue;
    nextDoc = patchSceneObjectTransform(nextDoc, obj, patch, dimension, docRotationUnit);
  }
  return nextDoc;
}

/**
 * Atomically patch a single property across multiple SceneObjects in one immutable pass.
 * Pass `value = undefined` to remove the key from each object cleanly.
 */
export function patchSceneObjectsProperty<T>(
  rawDoc: T,
  objects: SceneObject[],
  propKey: string,
  value: unknown
): T {
  let nextDoc = rawDoc;
  for (const obj of objects) {
    nextDoc = patchSceneObjectProperty(nextDoc, obj, propKey, value);
  }
  return nextDoc;
}

/**
 * Atomically duplicate multiple SceneObjects in one immutable pass.
 * Inserts in descending index order per parent array so earlier indices never shift.
 */
export function duplicateSceneObjects<T>(
  rawDoc: T,
  objects: SceneObject[],
  offset: [number, number, number] = [1, 0, 1],
  dimension: SceneDimension = '3d',
  docRotationUnit: 'deg' | 'rad' = 'deg'
): { nextDoc: T; newIds: string[] } {
  const byParent = new Map<string, { parentPath: JsonPath; items: Array<{ obj: SceneObject; idx: number }> }>();
  for (const obj of objects) {
    if (obj.sourcePath.length === 0) continue;
    const idx = obj.sourcePath[obj.sourcePath.length - 1];
    if (typeof idx !== 'number') continue;
    const parentPath = obj.sourcePath.slice(0, -1);
    const key = JSON.stringify(parentPath);
    const bucket = byParent.get(key) || { parentPath, items: [] };
    bucket.items.push({ obj, idx });
    byParent.set(key, bucket);
  }

  let nextDoc = rawDoc;
  const newIdsByOrigOrder = new Map<string, string>();

  for (const { parentPath, items } of byParent.values()) {
    const parent = getAtPath(nextDoc, parentPath);
    if (!Array.isArray(parent)) continue;

    const existingIds = new Set(
      parent.map((it) => (isPlainObj(it) && typeof it.id === 'string' ? it.id : '')).filter(Boolean)
    );
    // Deduplicate indices & sort descending so splice insertions never shift unprocessed indices
    const seenIdx = new Set<number>();
    const sorted = items
      .filter((it) => {
        if (seenIdx.has(it.idx) || it.idx < 0 || it.idx >= parent.length) return false;
        seenIdx.add(it.idx);
        return true;
      })
      .sort((a, b) => b.idx - a.idx);

    for (const { obj, idx } of sorted) {
      const curParent = getAtPath(nextDoc, parentPath);
      if (!Array.isArray(curParent) || idx >= curParent.length) continue;

      const baseId = obj.id.replace(/_\d+$/, '');
      let counter = 2;
      let newId = `${baseId}_${counter}`;
      while (existingIds.has(newId)) {
        counter += 1;
        newId = `${baseId}_${counter}`;
      }
      existingIds.add(newId);

      const cloned = structuredClone(curParent[idx]) as Record<string, unknown>;
      if (typeof cloned.id === 'string' || 'id' in cloned) cloned.id = newId;
      if (typeof cloned.label === 'string') cloned.label = `${cloned.label} (${counter})`;
      else if (typeof cloned.name === 'string') cloned.name = `${cloned.name} (${counter})`;

      const nextArr = [...curParent.slice(0, idx + 1), cloned, ...curParent.slice(idx + 1)];
      nextDoc = setAtPath(nextDoc, parentPath, nextArr);
      const insertedObj: SceneObject = {
        ...obj,
        id: newId,
        sourcePath: [...parentPath, idx + 1],
      };
      nextDoc = patchSceneObjectTransform(
        nextDoc,
        insertedObj,
        {
          position: [
            obj.position[0] + offset[0],
            obj.position[1] + offset[1],
            obj.position[2] + offset[2],
          ],
        },
        dimension,
        docRotationUnit
      );
      newIdsByOrigOrder.set(obj.id, newId);
    }
  }

  const newIds = objects
    .map((o) => newIdsByOrigOrder.get(o.id))
    .filter((id): id is string => Boolean(id));

  return { nextDoc, newIds };
}

/**
 * Atomically delete multiple SceneObjects in one immutable pass.
 * Splices in descending index order per parent array so indices never shift.
 */
export function deleteSceneObjects<T>(rawDoc: T, objects: SceneObject[]): T {
  const byParent = new Map<string, { parentPath: JsonPath; indices: Set<number> }>();
  for (const obj of objects) {
    if (obj.sourcePath.length === 0) continue;
    const idx = obj.sourcePath[obj.sourcePath.length - 1];
    if (typeof idx !== 'number') continue;
    const parentPath = obj.sourcePath.slice(0, -1);
    const key = JSON.stringify(parentPath);
    const bucket = byParent.get(key) || { parentPath, indices: new Set<number>() };
    bucket.indices.add(idx);
    byParent.set(key, bucket);
  }

  let nextDoc = rawDoc;
  for (const { parentPath, indices } of byParent.values()) {
    const parent = getAtPath(nextDoc, parentPath);
    if (!Array.isArray(parent)) continue;
    const nextArr = parent.filter((_, i) => !indices.has(i));
    nextDoc = setAtPath(nextDoc, parentPath, nextArr);
  }
  return nextDoc;
}

/**
 * Align unlocked selected SceneObjects along a single axis (0=X, 1=Y, 2=Z).
 */
export function alignSceneObjects<T>(
  rawDoc: T,
  objects: SceneObject[],
  axis: 0 | 1 | 2,
  mode: 'min' | 'center' | 'max',
  dimension: SceneDimension = '3d',
  docRotationUnit: 'deg' | 'rad' = 'deg'
): T {
  const unlocked = objects.filter((o) => !o.locked);
  if (unlocked.length < 2) return rawDoc;

  const vals = unlocked.map((o) => o.position[axis]);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const target = mode === 'min' ? minVal : mode === 'max' ? maxVal : roundClean((minVal + maxVal) / 2, 3);

  return patchSceneObjectsTransform(
    rawDoc,
    unlocked,
    (obj) => {
      const nextPos: [number, number, number] = [...obj.position];
      nextPos[axis] = target;
      return { position: nextPos };
    },
    dimension,
    docRotationUnit
  );
}

/**
 * Evenly distribute 3+ unlocked SceneObjects along a single axis (0=X, 1=Y, 2=Z).
 */
export function distributeSceneObjects<T>(
  rawDoc: T,
  objects: SceneObject[],
  axis: 0 | 1 | 2,
  dimension: SceneDimension = '3d',
  docRotationUnit: 'deg' | 'rad' = 'deg'
): T {
  const unlocked = objects.filter((o) => !o.locked);
  if (unlocked.length < 3) return rawDoc;

  const sorted = [...unlocked].sort((a, b) => a.position[axis] - b.position[axis]);
  const first = sorted[0].position[axis];
  const last = sorted[sorted.length - 1].position[axis];
  const step = (last - first) / (sorted.length - 1);

  const targetById = new Map<string, number>();
  sorted.forEach((obj, i) => {
    targetById.set(obj.id, roundClean(first + step * i, 3));
  });

  return patchSceneObjectsTransform(
    rawDoc,
    sorted,
    (obj) => {
      const nextPos: [number, number, number] = [...obj.position];
      nextPos[axis] = targetById.get(obj.id) ?? obj.position[axis];
      return { position: nextPos };
    },
    dimension,
    docRotationUnit
  );
}

/**
 * Pure immutable undo/redo stack for scene edits.
 */
export interface UndoState<T> {
  past: T[];
  present: T;
  future: T[];
}

export function createUndoState<T>(initial: T): UndoState<T> {
  return { past: [], present: initial, future: [] };
}

export function pushUndoState<T>(state: UndoState<T>, next: T, maxDepth = 50): UndoState<T> {
  const past = [...state.past, state.present];
  if (past.length > maxDepth) past.splice(0, past.length - maxDepth);
  return { past, present: next, future: [] };
}

export function undoStep<T>(state: UndoState<T>): UndoState<T> {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future],
  };
}

export function redoStep<T>(state: UndoState<T>): UndoState<T> {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  return {
    past: [...state.past, state.present],
    present: next,
    future: state.future.slice(1),
  };
}
