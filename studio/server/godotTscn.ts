import fs from 'node:fs';
import path from 'node:path';
import type {
  SceneDimension,
  SceneDocument,
  SceneObject,
  SceneProxyShape,
  SceneTilemapLayer,
} from '../src/shared/sceneModel.ts';
import type { ResolvedStudioContext } from './config.ts';
import { readGodotProjectMeta } from './godotEditor.ts';

interface ExtResource {
  id: string;
  type: string;
  resPath: string;
}

interface SubResource {
  id: string;
  type: string;
  props: Record<string, string>;
}

interface ParsedTscnNode {
  name: string;
  type: string;
  parent: string; // "" for root, "." for direct child of root, "A/B" for nested
  instanceId?: string;
  groups: string[];
  props: Record<string, string>;
}

interface ParsedTscnFile {
  extResources: Map<string, ExtResource>;
  subResources: Map<string, SubResource>;
  nodes: ParsedTscnNode[];
}

export interface DiscoveredGodotScene {
  fileRel: string;
  scene: SceneDocument;
  rawDoc: Record<string, unknown>;
}

type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

const NODE_3D_TYPES = new Set([
  'Node3D',
  'Spatial',
  'MeshInstance3D',
  'MultiMeshInstance3D',
  'Sprite3D',
  'AnimatedSprite3D',
  'Camera3D',
  'OmniLight3D',
  'SpotLight3D',
  'DirectionalLight3D',
  'CharacterBody3D',
  'StaticBody3D',
  'RigidBody3D',
  'Area3D',
  'Marker3D',
  'CSGBox3D',
  'CSGCylinder3D',
  'CSGSphere3D',
  'CSGMesh3D',
  'CSGPolygon3D',
  'GridMap',
  'WorldEnvironment',
]);

const NODE_2D_TYPES = new Set([
  'Node2D',
  'Sprite2D',
  'AnimatedSprite2D',
  'TileMap',
  'TileMapLayer',
  'Camera2D',
  'PointLight2D',
  'CharacterBody2D',
  'StaticBody2D',
  'RigidBody2D',
  'Area2D',
  'Marker2D',
  'Line2D',
  'Polygon2D',
  'ColorRect',
]);

const SKIP_3D_NODE_TYPES = new Set([
  'WorldEnvironment',
  'DirectionalLight3D',
  'AudioStreamPlayer',
  'AudioStreamPlayer3D',
  'AudioStreamPlayer2D',
  'AnimationPlayer',
  'AnimationTree',
  'Timer',
  'CollisionShape3D',
  'CollisionPolygon3D',
  'CollisionShape2D',
  'CollisionPolygon2D',
  'CanvasLayer',
  'Control',
  'Panel',
  'PanelContainer',
  'Label',
  'RichTextLabel',
  'Button',
  'TextureRect',
  'ProgressBar',
  'HBoxContainer',
  'VBoxContainer',
  'MarginContainer',
  'CenterContainer',
  'GridContainer',
  'ColorRect',
  'ShaderGlobalsOverride',
]);

const MODEL_EXTS = new Set(['.glb', '.gltf', '.obj', '.fbx']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
const SKIP_SCAN_DIRS = new Set([
  '.godot',
  '.git',
  'addons',
  'docs',
  'node_modules',
  'build',
  'builds',
  '_staging',
  '_meshes',
  'target',
  'dist',
]);

function roundClean(n: number, decimals = 3): number {
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function identityMat4(): Mat4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0) as Mat4;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      out[row * 4 + col] =
        a[row * 4 + 0] * b[0 * 4 + col] +
        a[row * 4 + 1] * b[1 * 4 + col] +
        a[row * 4 + 2] * b[2 * 4 + col] +
        a[row * 4 + 3] * b[3 * 4 + col];
    }
  }
  return out;
}

function mat4FromTRS(
  pos: [number, number, number],
  rotRad: [number, number, number],
  scale: [number, number, number]
): Mat4 {
  // Match Three.js Euler('XYZ'): R = Rx * Ry * Rz
  const cx = Math.cos(rotRad[0]);
  const sx = Math.sin(rotRad[0]);
  const cy = Math.cos(rotRad[1]);
  const sy = Math.sin(rotRad[1]);
  const cz = Math.cos(rotRad[2]);
  const sz = Math.sin(rotRad[2]);

  const r00 = cy * cz;
  const r01 = -cy * sz;
  const r02 = sy;
  const r10 = sx * sy * cz + cx * sz;
  const r11 = -sx * sy * sz + cx * cz;
  const r12 = -sx * cy;
  const r20 = -cx * sy * cz + sx * sz;
  const r21 = cx * sy * sz + sx * cz;
  const r22 = cx * cy;

  return [
    r00 * scale[0], r01 * scale[1], r02 * scale[2], pos[0],
    r10 * scale[0], r11 * scale[1], r12 * scale[2], pos[1],
    r20 * scale[0], r21 * scale[1], r22 * scale[2], pos[2],
    0, 0, 0, 1,
  ];
}

export function decomposeMat4(m: Mat4): {
  position: [number, number, number];
  rotationDeg: [number, number, number];
  scale: [number, number, number];
} {
  const position: [number, number, number] = [m[3], m[7], m[11]];

  const c0x = m[0], c0y = m[4], c0z = m[8];
  const c1x = m[1], c1y = m[5], c1z = m[9];
  const c2x = m[2], c2y = m[6], c2z = m[10];

  let sx = Math.hypot(c0x, c0y, c0z);
  const sy = Math.hypot(c1x, c1y, c1z);
  const sz = Math.hypot(c2x, c2y, c2z);

  const det =
    c0x * (c1y * c2z - c1z * c2y) -
    c1x * (c0y * c2z - c0z * c2y) +
    c2x * (c0y * c1z - c0z * c1y);
  if (det < 0) sx = -sx;

  const invX = Math.abs(sx) > 1e-8 ? 1 / sx : 0;
  const invY = Math.abs(sy) > 1e-8 ? 1 / sy : 0;
  const invZ = Math.abs(sz) > 1e-8 ? 1 / sz : 0;

  const r00 = c0x * invX;
  const r01 = c1x * invY;
  const r02 = c2x * invZ;
  const r11 = c1y * invY;
  const r12 = c2y * invZ;
  const r21 = c1z * invY;
  const r22 = c2z * invZ;

  // Extract XYZ Euler matching Three.js right-handed 'XYZ'
  const clamped = Math.max(-1, Math.min(1, r02));
  const ry = Math.asin(clamped);
  let rx = 0;
  let rz = 0;
  if (Math.abs(clamped) < 0.99999) {
    rx = Math.atan2(-r12, r22);
    rz = Math.atan2(-r01, r00);
  } else {
    rx = Math.atan2(r21, r11);
    rz = 0;
  }

  return {
    position: [roundClean(position[0]), roundClean(position[1]), roundClean(position[2])],
    rotationDeg: [roundClean(rx * RAD_TO_DEG, 2), roundClean(ry * RAD_TO_DEG, 2), roundClean(rz * RAD_TO_DEG, 2)],
    scale: [roundClean(sx), roundClean(sy), roundClean(sz)],
  };
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:"((?:\\.|[^"\\])*)"|(\[[^\]]*\])|([A-Za-z_][A-Za-z0-9_]*\([^)]*\))|([^\s\]]+))/g;
  for (const m of raw.matchAll(re)) {
    const key = m[1];
    const val = m[2] !== undefined ? m[2].replace(/\\"/g, '"') : (m[3] ?? m[4] ?? m[5] ?? '');
    attrs[key] = val;
  }
  return attrs;
}

function parseTscnText(text: string): ParsedTscnFile {
  const extResources = new Map<string, ExtResource>();
  const subResources = new Map<string, SubResource>();
  const nodes: ParsedTscnNode[] = [];

  let currentSection: 'header' | 'ext_resource' | 'sub_resource' | 'node' | 'connection' | 'editable' = 'header';
  let currentSub: SubResource | null = null;
  let currentNode: ParsedTscnNode | null = null;
  let pendingKey: string | null = null;
  let pendingVal = '';

  const flushPendingProp = () => {
    if (!pendingKey) return;
    const val = pendingVal.trim();
    if (currentSection === 'sub_resource' && currentSub) {
      currentSub.props[pendingKey] = val;
    } else if (currentSection === 'node' && currentNode) {
      currentNode.props[pendingKey] = val;
    }
    pendingKey = null;
    pendingVal = '';
  };

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(';')) continue;

    if (trimmed.startsWith('[') && trimmed.endsWith(']') && !pendingKey) {
      flushPendingProp();
      const inner = trimmed.slice(1, -1).trim();
      const spaceIdx = inner.indexOf(' ');
      const kind = spaceIdx >= 0 ? inner.slice(0, spaceIdx) : inner;
      const attrStr = spaceIdx >= 0 ? inner.slice(spaceIdx + 1) : '';
      const attrs = parseAttributes(attrStr);

      if (kind === 'gd_scene') {
        currentSection = 'header';
        currentSub = null;
        currentNode = null;
      } else if (kind === 'ext_resource') {
        currentSection = 'ext_resource';
        currentSub = null;
        currentNode = null;
        if (attrs.id && attrs.path) {
          extResources.set(attrs.id, {
            id: attrs.id,
            type: attrs.type || '',
            resPath: attrs.path,
          });
        }
      } else if (kind === 'sub_resource') {
        currentSection = 'sub_resource';
        currentNode = null;
        const sub: SubResource = {
          id: attrs.id || '',
          type: attrs.type || '',
          props: {},
        };
        currentSub = sub;
        if (sub.id) subResources.set(sub.id, sub);
      } else if (kind === 'node') {
        currentSection = 'node';
        currentSub = null;
        const instanceMatch = attrs.instance?.match(/ExtResource\(\s*"?([^"\s)]+)"?\s*\)/);
        const groupsRaw = attrs.groups || '';
        const groups = Array.from(groupsRaw.matchAll(/"([^"]+)"/g)).map((m) => m[1]);
        const node: ParsedTscnNode = {
          name: attrs.name || 'Node',
          type: attrs.type || (instanceMatch ? 'Instance' : 'Node'),
          parent: attrs.parent ?? '',
          ...(instanceMatch?.[1] ? { instanceId: instanceMatch[1] } : {}),
          groups,
          props: {},
        };
        currentNode = node;
        nodes.push(node);
      } else {
        currentSection = kind === 'connection' ? 'connection' : 'editable';
        currentSub = null;
        currentNode = null;
      }
      continue;
    }

    if (currentSection !== 'sub_resource' && currentSection !== 'node') continue;

    if (pendingKey) {
      pendingVal += `\n${line}`;
      const opens = (pendingVal.match(/[([{]/g) || []).length;
      const closes = (pendingVal.match(/[)\]}]/g) || []).length;
      if (closes >= opens) {
        flushPendingProp();
      }
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx > 0) {
      const key = line.slice(0, eqIdx).trim();
      const val = line.slice(eqIdx + 1).trim();
      const opens = (val.match(/[([{]/g) || []).length;
      const closes = (val.match(/[)\]}]/g) || []).length;
      pendingKey = key;
      pendingVal = val;
      if (closes >= opens) {
        flushPendingProp();
      }
    }
  }
  flushPendingProp();

  return { extResources, subResources, nodes };
}

function parseNums(raw: string): number[] {
  return (raw.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) || []).map(Number).filter(Number.isFinite);
}

function parseTransform3D(raw: string | undefined): Mat4 | null {
  if (!raw) return null;
  const m = raw.match(/Transform3D\s*\(([^)]+)\)/);
  if (!m) return null;
  const n = parseNums(m[1]);
  if (n.length < 12) return null;
  // Godot Transform3D serializes Basis row-major followed by origin (ox, oy, oz)
  return [
    n[0], n[1], n[2], n[9],
    n[3], n[4], n[5], n[10],
    n[6], n[7], n[8], n[11],
    0, 0, 0, 1,
  ];
}

function parseVector3(raw: string | undefined): [number, number, number] | null {
  if (!raw) return null;
  const m = raw.match(/Vector3\s*\(([^)]+)\)/);
  if (!m) return null;
  const n = parseNums(m[1]);
  if (n.length < 3) return null;
  return [n[0], n[1], n[2]];
}

function parseVector2(raw: string | undefined): [number, number] | null {
  if (!raw) return null;
  const m = raw.match(/Vector2\s*\(([^)]+)\)/);
  if (!m) return null;
  const n = parseNums(m[1]);
  if (n.length < 2) return null;
  return [n[0], n[1]];
}

function parseColorHex(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/Color\s*\(([^)]+)\)/);
  if (!m) return null;
  const n = parseNums(m[1]);
  if (n.length < 3) return null;
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${toHex(n[0])}${toHex(n[1])}${toHex(n[2])}`;
}

function parseRect2(raw: string | undefined): [number, number, number, number] | null {
  if (!raw) return null;
  const m = raw.match(/Rect2\s*\(([^)]+)\)/);
  if (!m) return null;
  const n = parseNums(m[1]);
  if (n.length < 4) return null;
  return [n[0], n[1], n[2], n[3]];
}

function extractExtRef(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/ExtResource\(\s*"?([^"\s)]+)"?\s*\)/);
  return m?.[1] ?? null;
}

function extractSubRef(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/SubResource\(\s*"?([^"\s)]+)"?\s*\)/);
  return m?.[1] ?? null;
}

function parseBoolProp(raw: string | undefined, fallback = false): boolean {
  if (!raw) return fallback;
  const clean = raw.trim().toLowerCase();
  if (clean === 'true') return true;
  if (clean === 'false') return false;
  return fallback;
}

function parseNumProp(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : undefined;
}

function toAssetRel(resPath: string, assetsDirRel: string): string {
  const clean = resPath.replace(/^res:\/\//, '').replace(/\\/g, '/').replace(/^\/+/, '');
  const prefix = assetsDirRel.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (prefix && clean.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)) {
    return clean.slice(prefix.length + 1);
  }
  return clean;
}

function getLocalMatrix3D(node: ParsedTscnNode): Mat4 {
  const t3 = parseTransform3D(node.props.transform);
  if (t3) return t3;
  const pos = parseVector3(node.props.position) || [0, 0, 0];
  const rotDeg = parseVector3(node.props.rotation_degrees);
  const rotRad = rotDeg
    ? ([rotDeg[0] * DEG_TO_RAD, rotDeg[1] * DEG_TO_RAD, rotDeg[2] * DEG_TO_RAD] as [number, number, number])
    : parseVector3(node.props.rotation) || [0, 0, 0];
  const scale = parseVector3(node.props.scale) || [1, 1, 1];
  return mat4FromTRS(pos, rotRad, scale);
}

function getLocalTransform2D(node: ParsedTscnNode): { x: number; y: number; rotRad: number; sx: number; sy: number } {
  const pos = parseVector2(node.props.position) || [0, 0];
  const rotDeg = parseNumProp(node.props.rotation_degrees);
  const rotRad = rotDeg !== undefined ? rotDeg * DEG_TO_RAD : parseNumProp(node.props.rotation) || 0;
  const scale = parseVector2(node.props.scale) || [1, 1];
  return { x: pos[0], y: pos[1], rotRad, sx: scale[0], sy: scale[1] };
}

function detectSceneDimension(parsed: ParsedTscnFile, gameDir: string, depth: number): SceneDimension {
  let has3d = false;
  let has2d = false;
  for (const node of parsed.nodes) {
    if (NODE_3D_TYPES.has(node.type)) has3d = true;
    else if (NODE_2D_TYPES.has(node.type)) has2d = true;
    if (node.props.transform && node.props.transform.includes('Transform3D')) has3d = true;
    if (node.instanceId && depth < 2) {
      const ext = parsed.extResources.get(node.instanceId);
      if (ext) {
        const lower = ext.resPath.toLowerCase();
        if (MODEL_EXTS.has(path.posix.extname(lower))) has3d = true;
        else if (lower.endsWith('.tscn')) {
          const subFile = path.join(gameDir, ext.resPath.replace(/^res:\/\//, ''));
          if (fs.existsSync(subFile)) {
            try {
              const subParsed = parseTscnText(fs.readFileSync(subFile, 'utf-8'));
              if (detectSceneDimension(subParsed, gameDir, depth + 1) === '3d') has3d = true;
            } catch {
              // ignore
            }
          }
        }
      }
    }
  }
  if (has3d) return '3d';
  if (has2d) return '2d';
  return '3d';
}

function colorForNodeType(type: string, name: string): string {
  const t = type.toLowerCase();
  const n = name.toLowerCase();
  if (t.includes('camera')) return '#58d1eb';
  if (t.includes('light') || /torch|lantern|brazier|lamp/.test(n)) return '#ff9438';
  if (/player|hero|spawn|start/.test(n)) return '#3fb950';
  if (/enemy|knight|orc|guard|boss|slime/.test(n)) return '#f85149';
  if (/chest|shrine|coin|pickup|loot|goal/.test(n)) return '#e3b341';
  if (t.includes('sprite')) return '#e3b341';
  if (/wall|floor|pillar|column|stairs|gate/.test(n)) return '#7c8aa3';
  return '#7c8aa3';
}

function shapeForNodeType(type: string, name: string): SceneProxyShape {
  const t = type.toLowerCase();
  const n = name.toLowerCase();
  if (t.includes('camera')) return 'camera';
  if (t.includes('light')) return 'light';
  if (/player|hero|spawn/.test(n)) return 'spawn';
  if (/enemy|knight|orc|guard|npc/.test(n)) return 'capsule';
  if (t.includes('marker')) return 'marker';
  return 'box';
}

function extractSubMeshSpec(sub: SubResource | undefined): { shape: SceneProxyShape; size?: [number, number, number]; color?: string } {
  if (!sub) return { shape: 'box' };
  const color = parseColorHex(sub.props.albedo_color) || undefined;
  if (sub.type === 'BoxMesh') {
    const s = parseVector3(sub.props.size) || [1, 1, 1];
    return { shape: 'box', size: s, color };
  }
  if (sub.type === 'SphereMesh') {
    const r = parseNumProp(sub.props.radius) ?? 0.5;
    const h = parseNumProp(sub.props.height) ?? r * 2;
    return { shape: 'sphere', size: [r * 2, h, r * 2], color };
  }
  if (sub.type === 'CylinderMesh') {
    const r = parseNumProp(sub.props.bottom_radius) ?? parseNumProp(sub.props.top_radius) ?? 0.5;
    const h = parseNumProp(sub.props.height) ?? 2;
    return { shape: 'cylinder', size: [r * 2, h, r * 2], color };
  }
  if (sub.type === 'CapsuleMesh') {
    const r = parseNumProp(sub.props.radius) ?? 0.5;
    const h = parseNumProp(sub.props.height) ?? 2;
    return { shape: 'capsule', size: [r * 2, h, r * 2], color };
  }
  if (sub.type === 'PlaneMesh') {
    const s = parseVector2(sub.props.size) || [2, 2];
    return { shape: 'box', size: [s[0], 0.08, s[1]], color };
  }
  return { shape: 'box', color };
}

/**
 * Decodes Godot 4.3+ TileMapLayer `tile_map_data = PackedByteArray(...)` cells.
 * Binary layout: 2-byte little-endian format version, then 12-byte records:
 * (x: i16, y: i16, source_id: u16, atlas_x: u16, atlas_y: u16, alternative: u16).
 */
export function decodeGodotTileMapData(raw: string | undefined): SceneTilemapLayer | null {
  if (!raw) return null;
  const m = raw.match(/PackedByteArray\s*\(([^)]*)\)/);
  if (!m || !m[1].trim()) return null;
  const bytes = parseNums(m[1]).map((b) => b & 0xff);
  if (bytes.length < 14) return null;

  const buf = Buffer.from(bytes);
  const cells: Array<[number, number, number]> = [];
  const paletteMap = new Map<string, number>();
  const palette: SceneTilemapLayer['palette'] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const paletteColors = ['#5b6a82', '#6f8b68', '#9b7b56', '#7b6888', '#4f868e', '#a36b5e'];

  for (let offset = 2; offset + 12 <= buf.length; offset += 12) {
    const cx = buf.readInt16LE(offset);
    const cy = buf.readInt16LE(offset + 2);
    const srcId = buf.readUInt16LE(offset + 4);
    const ax = buf.readUInt16LE(offset + 6);
    const ay = buf.readUInt16LE(offset + 8);
    const key = `${srcId}:${ax}:${ay}`;
    let pIdx = paletteMap.get(key);
    if (pIdx === undefined) {
      pIdx = palette.length;
      paletteMap.set(key, pIdx);
      palette.push({ color: paletteColors[pIdx % paletteColors.length] });
    }
    cells.push([cx, cy, pIdx]);
    if (cx < minX) minX = cx;
    if (cy < minY) minY = cy;
    if (cx > maxX) maxX = cx;
    if (cy > maxY) maxY = cy;
  }

  if (cells.length === 0) return null;
  return {
    cellSize: [16, 16],
    origin: [minX, minY],
    cols: maxX - minX + 1,
    rows: maxY - minY + 1,
    palette,
    cells,
  };
}

function buildNodeHierarchyPath(node: ParsedTscnNode, rootName: string, parentPrefix: string): string {
  let localPath: string;
  if (!node.parent) {
    localPath = rootName;
  } else if (node.parent === '.') {
    localPath = `${rootName}/${node.name}`;
  } else {
    localPath = `${rootName}/${node.parent}/${node.name}`;
  }
  return parentPrefix ? `${parentPrefix}/${localPath.replace(/^[^/]+\/?/, '')}` : localPath;
}

function collectObjectsFromTscn(
  parsed: ParsedTscnFile,
  gameDir: string,
  assetsDirRel: string,
  dimension: SceneDimension,
  parentWorld3D: Mat4,
  parentWorld2D: { x: number; y: number; rotRad: number; sx: number; sy: number },
  hierarchyPrefix: string,
  prefabPath: string | undefined,
  depth: number,
  visitedPaths: Set<string>,
  out: SceneObject[],
  idCounter: { n: number }
): void {
  const world3DByPath = new Map<string, Mat4>();
  const world2DByPath = new Map<string, { x: number; y: number; rotRad: number; sx: number; sy: number }>();
  const rootName = parsed.nodes[0]?.name || 'Root';

  for (let i = 0; i < parsed.nodes.length; i++) {
    const node = parsed.nodes[i];
    const isRoot = i === 0 && !node.parent;
    const relKey = isRoot ? '.' : node.parent === '.' || !node.parent ? node.name : `${node.parent}/${node.name}`;
    const parentKey = isRoot ? null : node.parent === '.' || !node.parent ? '.' : node.parent;

    const p3D = parentKey ? world3DByPath.get(parentKey) || parentWorld3D : parentWorld3D;
    const world3D = multiplyMat4(p3D, getLocalMatrix3D(node));
    world3DByPath.set(relKey, world3D);

    const p2D = parentKey ? world2DByPath.get(parentKey) || parentWorld2D : parentWorld2D;
    const l2D = getLocalTransform2D(node);
    const cos = Math.cos(p2D.rotRad);
    const sin = Math.sin(p2D.rotRad);
    const wx = p2D.x + (l2D.x * p2D.sx * cos - l2D.y * p2D.sy * sin);
    const wy = p2D.y + (l2D.x * p2D.sx * sin + l2D.y * p2D.sy * cos);
    const world2D = {
      x: wx,
      y: wy,
      rotRad: p2D.rotRad + l2D.rotRad,
      sx: p2D.sx * l2D.sx,
      sy: p2D.sy * l2D.sy,
    };
    world2DByPath.set(relKey, world2D);

    const hierarchyPath = buildNodeHierarchyPath(node, rootName, hierarchyPrefix);
    if (SKIP_3D_NODE_TYPES.has(node.type)) continue;

    // Handle instanced resources (.glb/.gltf/.obj/.fbx or nested .tscn)
    if (node.instanceId) {
      const ext = parsed.extResources.get(node.instanceId);
      if (ext) {
        const cleanExt = path.posix.extname(ext.resPath).toLowerCase();
        if (MODEL_EXTS.has(cleanExt)) {
          const dec = decomposeMat4(world3D);
          const id = `${hierarchyPath.replace(/[^\w-]+/g, '_')}_${idCounter.n++}`;
          out.push({
            id,
            label: node.name,
            kind: 'mesh',
            color: '#9aa6bc',
            assetRel: toAssetRel(ext.resPath, assetsDirRel),
            shape: 'box',
            hierarchyPath,
            prefabPath: ext.resPath,
            ...(node.groups[0] ? { tag: node.groups[0] } : {}),
            components: [node.type, 'PackedScene'],
            position: dec.position,
            rotationDeg: dec.rotationDeg,
            scale: dec.scale,
            sourcePath: ['nodes', idCounter.n],
            encoding: { posStyle: 'vec3', rotStyle: 'vec3-deg', scaleStyle: 'vec3' },
            rawObject: {
              id,
              nodeType: 'PackedScene',
              nodePath: hierarchyPath,
              asset: ext.resPath,
              ...(node.groups.length ? { groups: node.groups } : {}),
            },
          });
          continue;
        }
        if (cleanExt === '.tscn' && depth < 4) {
          const subRel = ext.resPath.replace(/^res:\/\//, '');
          const subAbs = path.resolve(gameDir, subRel);
          if (fs.existsSync(subAbs) && !visitedPaths.has(subAbs)) {
            try {
              const subParsed = parseTscnText(fs.readFileSync(subAbs, 'utf-8'));
              const nextVisited = new Set(visitedPaths);
              nextVisited.add(subAbs);
              const subObjs: SceneObject[] = [];
              collectObjectsFromTscn(
                subParsed,
                gameDir,
                assetsDirRel,
                dimension,
                world3D,
                world2D,
                hierarchyPath,
                ext.resPath,
                depth + 1,
                nextVisited,
                subObjs,
                idCounter
              );
              // Hoist single-visual character/prop sub-scene nicely onto the instanced node name
              if (subObjs.length === 1 && subObjs[0].assetRel) {
                const hoisted = subObjs[0];
                hoisted.label = node.name;
                hoisted.hierarchyPath = hierarchyPath;
                hoisted.prefabPath = ext.resPath;
                if (node.groups[0]) hoisted.tag = node.groups[0];
                const scriptRef = extractExtRef(node.props.script);
                if (scriptRef && parsed.extResources.get(scriptRef)) {
                  hoisted.rawObject.script = parsed.extResources.get(scriptRef)!.resPath;
                }
              }
              out.push(...subObjs);
              continue;
            } catch {
              // fall through to generic marker
            }
          }
        }
      }
    }

    // Skip empty structural containers unless they carry a script or interesting group
    const isStructuralContainer =
      node.type === 'Node' ||
      node.type === 'Node3D' ||
      node.type === 'Node2D' ||
      node.type === 'Spatial' ||
      node.type === 'StaticBody3D' ||
      node.type === 'StaticBody2D' ||
      node.type === 'CharacterBody3D' ||
      node.type === 'CharacterBody2D' ||
      node.type === 'RigidBody3D' ||
      node.type === 'RigidBody2D' ||
      node.type === 'Area3D' ||
      node.type === 'Area2D';
    if (isStructuralContainer && isRoot) continue;
    if (isStructuralContainer && node.groups.length === 0 && !node.props.script) continue;

    const dec3 = decomposeMat4(world3D);
    const position: [number, number, number] =
      dimension === '3d'
        ? dec3.position
        : [roundClean(world2D.x), roundClean(world2D.y), 0];
    const rotationDeg: [number, number, number] =
      dimension === '3d'
        ? dec3.rotationDeg
        : [0, 0, roundClean(world2D.rotRad * RAD_TO_DEG, 2)];
    const scale: [number, number, number] =
      dimension === '3d'
        ? dec3.scale
        : [roundClean(world2D.sx), roundClean(world2D.sy), 1];

    const scriptRef = extractExtRef(node.props.script);
    const scriptPath = scriptRef ? parsed.extResources.get(scriptRef)?.resPath : undefined;

    let shape = shapeForNodeType(node.type, node.name);
    let color = colorForNodeType(node.type, node.name);
    let size: [number, number, number] | undefined;
    let assetRel: string | undefined;
    let spriteBillboard: SceneObject['spriteBillboard'];
    let pixelSize: number | undefined;
    let hframes: number | undefined;
    let vframes: number | undefined;
    let spriteFrame: number | undefined;
    let spriteRect: [number, number, number, number] | undefined;
    let flipX: boolean | undefined;
    let flipY: boolean | undefined;
    let tilemap: SceneTilemapLayer | undefined;
    const rawExtra: Record<string, unknown> = {
      nodeType: node.type,
      nodePath: hierarchyPath,
      ...(scriptPath ? { script: scriptPath } : {}),
      ...(prefabPath ? { prefab: prefabPath } : {}),
      ...(node.groups.length ? { groups: node.groups } : {}),
    };

    if (node.type === 'MeshInstance3D') {
      const extMeshId = extractExtRef(node.props.mesh);
      const subMeshId = extractSubRef(node.props.mesh);
      if (extMeshId && parsed.extResources.get(extMeshId)) {
        const res = parsed.extResources.get(extMeshId)!;
        if (MODEL_EXTS.has(path.posix.extname(res.resPath).toLowerCase())) {
          assetRel = toAssetRel(res.resPath, assetsDirRel);
        }
      } else if (subMeshId) {
        const spec = extractSubMeshSpec(parsed.subResources.get(subMeshId));
        shape = spec.shape;
        if (spec.size) size = spec.size;
        if (spec.color) color = spec.color;
      }
      const matSubId = extractSubRef(node.props['surface_material_override/0'] || node.props.material_override);
      if (matSubId) {
        const matColor = parseColorHex(parsed.subResources.get(matSubId)?.props.albedo_color);
        if (matColor) color = matColor;
      }
    } else if (node.type === 'CSGBox3D') {
      shape = 'box';
      size = parseVector3(node.props.size) || [1, 1, 1];
    } else if (node.type === 'CSGCylinder3D') {
      shape = 'cylinder';
      const r = parseNumProp(node.props.radius) ?? 0.5;
      const h = parseNumProp(node.props.height) ?? 2;
      size = [r * 2, h, r * 2];
    } else if (node.type === 'CSGSphere3D') {
      shape = 'sphere';
      const r = parseNumProp(node.props.radius) ?? 0.5;
      size = [r * 2, r * 2, r * 2];
    } else if (node.type === 'Sprite3D' || node.type === 'Sprite2D') {
      const texRef = extractExtRef(node.props.texture);
      if (texRef && parsed.extResources.get(texRef)) {
        const res = parsed.extResources.get(texRef)!;
        if (IMAGE_EXTS.has(path.posix.extname(res.resPath).toLowerCase())) {
          assetRel = toAssetRel(res.resPath, assetsDirRel);
        }
      }
      const bbNum = parseNumProp(node.props.billboard);
      if (node.type === 'Sprite3D') {
        spriteBillboard = bbNum === 2 ? 'y' : bbNum === 1 ? 'enabled' : 'none';
        pixelSize = parseNumProp(node.props.pixel_size) ?? 0.01;
        rawExtra.pixelSize = pixelSize;
        rawExtra.billboard = spriteBillboard;
        rawExtra.spriteCentered = parseBoolProp(node.props.centered, true);
      }
      const hf = parseNumProp(node.props.hframes);
      const vf = parseNumProp(node.props.vframes);
      const fr = parseNumProp(node.props.frame);
      if (hf && hf > 1) {
        hframes = Math.round(hf);
        rawExtra.hframes = hframes;
      }
      if (vf && vf > 1) {
        vframes = Math.round(vf);
        rawExtra.vframes = vframes;
      }
      if (fr !== undefined && fr >= 0) {
        spriteFrame = Math.round(fr);
        rawExtra.frame = spriteFrame;
      }
      if (parseBoolProp(node.props.region_enabled, false)) {
        const rect = parseRect2(node.props.region_rect);
        if (rect) spriteRect = rect;
      }
      flipX = parseBoolProp(node.props.flip_h, false) || undefined;
      flipY = parseBoolProp(node.props.flip_v, false) || undefined;
      const modColor = parseColorHex(node.props.modulate);
      if (modColor) color = modColor;
    } else if (node.type === 'OmniLight3D' || node.type === 'SpotLight3D' || node.type === 'PointLight2D') {
      shape = 'light';
      color = parseColorHex(node.props.light_color || node.props.color) || '#ff9438';
      const energy = parseNumProp(node.props.light_energy || node.props.energy);
      if (energy !== undefined) rawExtra.lightIntensity = energy;
    } else if (node.type === 'Camera3D') {
      shape = 'camera';
      color = '#58d1eb';
      rawExtra.fov = parseNumProp(node.props.fov) ?? 75;
    } else if (node.type === 'TileMapLayer') {
      const decoded = decodeGodotTileMapData(node.props.tile_map_data);
      if (decoded) {
        tilemap = decoded;
        rawExtra.tileCount = decoded.cells.length;
      } else {
        continue;
      }
    }

    // Keep structural nodes only when they add real info (group/script)
    if (isStructuralContainer && !assetRel && !tilemap && shape === 'box') {
      shape = 'marker';
    }

    const kind =
      node.type === 'OmniLight3D' || node.type === 'SpotLight3D' || node.type === 'PointLight2D'
        ? 'light'
        : node.type === 'Camera3D' || node.type === 'Camera2D'
          ? 'camera'
          : node.type === 'Sprite3D'
            ? 'sprite3d'
            : node.type === 'Sprite2D'
              ? 'sprite'
              : node.type === 'TileMapLayer'
                ? 'tilemap'
                : node.type === 'MeshInstance3D'
                  ? 'mesh'
                  : node.groups[0] || node.type.toLowerCase();

    const id = `${hierarchyPath.replace(/[^\w-]+/g, '_')}_${idCounter.n++}`;
    out.push({
      id,
      label: node.name,
      kind,
      color,
      ...(assetRel ? { assetRel } : {}),
      ...(spriteBillboard ? { spriteBillboard } : {}),
      ...(pixelSize !== undefined ? { pixelSize } : {}),
      ...(hframes !== undefined ? { hframes } : {}),
      ...(vframes !== undefined ? { vframes } : {}),
      ...(spriteFrame !== undefined ? { spriteFrame } : {}),
      ...(spriteRect ? { spriteRect } : {}),
      ...(flipX ? { flipX } : {}),
      ...(flipY ? { flipY } : {}),
      ...(tilemap ? { tilemap } : {}),
      shape,
      ...(size ? { size } : {}),
      hierarchyPath,
      ...(prefabPath ? { prefabPath } : {}),
      ...(node.groups[0] ? { tag: node.groups[0] } : {}),
      components: [node.type],
      position,
      rotationDeg,
      scale,
      sourcePath: ['nodes', idCounter.n],
      encoding:
        dimension === '3d'
          ? { posStyle: 'vec3', rotStyle: 'vec3-deg', scaleStyle: 'vec3' }
          : { posStyle: 'vec2', rotStyle: 'scalar-deg', scaleStyle: 'vec2' },
      rawObject: {
        id,
        ...rawExtra,
      },
    });
  }
}

/**
 * Parses a Godot 4 `.tscn` text scene directly into a read-only Mise Maker `SceneDocument`.
 * Supports 2D & 3D hierarchies, Transform3D matrix composition, instanced `.glb`/`.tscn`
 * sub-scenes, `Sprite3D` 2.5D billboards, and Godot 4.3+ `TileMapLayer` byte arrays.
 */
export function parseGodotTscnFile(
  gameDir: string,
  fileRel: string,
  opts: { assetsDirRel?: string } = {}
): SceneDocument | null {
  const normRel = fileRel.replace(/\\/g, '/').replace(/^\/+/, '');
  const absPath = path.resolve(gameDir, normRel);
  const resolvedRoot = path.resolve(gameDir);
  if (!absPath.startsWith(resolvedRoot + path.sep) || !fs.existsSync(absPath)) {
    return null;
  }

  let text: string;
  try {
    text = fs.readFileSync(absPath, 'utf-8');
  } catch {
    return null;
  }
  if (!text.trimStart().startsWith('[gd_scene')) return null;

  const parsed = parseTscnText(text);
  if (parsed.nodes.length === 0) return null;

  const assetsDirRel = opts.assetsDirRel || 'assets';
  const dimension = detectSceneDimension(parsed, gameDir, 0);
  const objects: SceneObject[] = [];
  collectObjectsFromTscn(
    parsed,
    gameDir,
    assetsDirRel,
    dimension,
    identityMat4(),
    { x: 0, y: 0, rotRad: 0, sx: 1, sy: 1 },
    '',
    undefined,
    0,
    new Set([absPath]),
    objects,
    { n: 0 }
  );

  if (objects.length === 0) return null;

  const rootName = parsed.nodes[0]?.name || path.posix.basename(normRel, '.tscn');
  const mtimeMs = (() => {
    try {
      return fs.statSync(absPath).mtimeMs;
    } catch {
      return 0;
    }
  })();

  return {
    fileRel: normRel,
    id: normRel.replace(/\.tscn$/i, '').replace(/[^\w-]+/g, '_'),
    name: `${rootName} (.tscn)`,
    dimension,
    coordinateSystem: 'right-handed',
    ...(dimension === '2d' ? { yAxis: 'down' as const } : {}),
    sourceEngine: 'godot',
    sourceScene: `res://${normRel}`,
    exportedAt: mtimeMs ? new Date(mtimeMs).toISOString() : undefined,
    unitSize: dimension === '3d' ? 1 : 16,
    rotationUnit: 'deg',
    objects,
    editable: false,
    readOnlyReason:
      'Read-only Godot .tscn scene — inspect, drop pins, and leave notes for your agent, or edit directly in Godot Editor.',
  };
}

function walkTscnFiles(dir: string, rootDir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length >= 60 || !fs.existsSync(dir)) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (out.length >= 60) break;
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_SCAN_DIRS.has(ent.name.toLowerCase())) continue;
      walkTscnFiles(full, rootDir, out, depth + 1);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.tscn')) {
      out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

/**
 * Discovers and parses Godot 4 `.tscn` scenes in a project directory directly from disk
 * (no editor mirror plugin required). Prioritizes `run/main_scene` and `scenes/` first.
 */
export function discoverGodotTscnScenes(ctx: ResolvedStudioContext): DiscoveredGodotScene[] {
  const isGodot =
    ctx.config.engine === 'godot' || fs.existsSync(path.join(ctx.gameDir, 'project.godot'));
  if (!isGodot) return [];

  const meta = readGodotProjectMeta(ctx.gameDir);
  const mainSceneRel = meta?.mainScene?.replace(/^res:\/\//, '').replace(/\\/g, '/');

  const relFiles = walkTscnFiles(ctx.gameDir, ctx.gameDir);
  relFiles.sort((a, b) => {
    const aMain = mainSceneRel && a === mainSceneRel ? 0 : 1;
    const bMain = mainSceneRel && b === mainSceneRel ? 0 : 1;
    if (aMain !== bMain) return aMain - bMain;
    const aInScenes = a.toLowerCase().startsWith('scenes/') ? 0 : 1;
    const bInScenes = b.toLowerCase().startsWith('scenes/') ? 0 : 1;
    if (aInScenes !== bInScenes) return aInScenes - bInScenes;
    return a.localeCompare(b);
  });

  const results: DiscoveredGodotScene[] = [];
  for (const fileRel of relFiles) {
    const scene = parseGodotTscnFile(ctx.gameDir, fileRel, {
      assetsDirRel: ctx.config.assetsDir || 'assets',
    });
    if (!scene) continue;
    results.push({
      fileRel,
      scene,
      rawDoc: {
        id: scene.id,
        engine: 'godot',
        readOnly: true,
        readOnlyReason: scene.readOnlyReason,
        dimension: scene.dimension,
        coordinateSystem: scene.coordinateSystem,
        ...(scene.yAxis ? { yAxis: scene.yAxis } : {}),
        unitSize: scene.unitSize,
        rotationUnit: scene.rotationUnit,
        sourceScene: scene.sourceScene,
        ...(scene.exportedAt ? { exportedAt: scene.exportedAt } : {}),
        name: scene.name,
        objects: scene.objects.map((o) => ({
          ...o.rawObject,
          id: o.id,
          label: o.label,
          kind: o.kind,
          shape: o.shape,
          color: o.color,
          ...(o.size ? { size: o.size } : {}),
          position: o.position,
          rotation: o.rotationDeg,
          scale: o.scale,
          ...(o.assetRel ? { asset: o.assetRel } : {}),
          ...(o.spriteBillboard ? { billboard: o.spriteBillboard } : {}),
          ...(o.pixelSize !== undefined ? { pixelSize: o.pixelSize } : {}),
          ...(o.hframes !== undefined ? { hframes: o.hframes } : {}),
          ...(o.vframes !== undefined ? { vframes: o.vframes } : {}),
          ...(o.spriteFrame !== undefined ? { frame: o.spriteFrame } : {}),
          ...(o.spriteRect ? { spriteRect: o.spriteRect } : {}),
          ...(o.flipX ? { flipX: true } : {}),
          ...(o.flipY ? { flipY: true } : {}),
          ...(o.tilemap ? { tilemap: o.tilemap } : {}),
          ...(o.hierarchyPath ? { hierarchyPath: o.hierarchyPath } : {}),
          ...(o.prefabPath ? { prefabPath: o.prefabPath } : {}),
          ...(o.tag ? { tag: o.tag } : {}),
          ...(o.components ? { components: o.components } : {}),
        })),
      },
    });
  }
  return results;
}
