import fs from 'node:fs';
import path from 'node:path';
import type { NarrativePoint } from '../src/shared/narrativeGraph.ts';
import { writeJsonAtomic } from './atomicFs.ts';
import type { ResolvedStudioContext } from './config.ts';
import { assertSafeObjectKey, FORBIDDEN_OBJECT_KEYS, hasOwn, resolveContainedPath } from './security.ts';

export const NARRATIVE_LAYOUT_REL_PATH = path.join('.mise-maker', 'narrative-layout.json');

export interface NarrativeViewportState {
  panX: number;
  panY: number;
  zoom: number;
}

export interface NarrativeFileLayout {
  nodes: Record<string, NarrativePoint>;
  viewport?: NarrativeViewportState;
}

export interface NarrativeLayoutStore {
  version: 1;
  files: Record<string, NarrativeFileLayout>;
}

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function sanitizeNodesMap(
  raw: unknown,
  validNodeIds?: string[]
): Record<string, NarrativePoint> {
  if (!isPlainObject(raw)) return {};
  const validSet = Array.isArray(validNodeIds) ? new Set(validNodeIds) : null;
  const out: Record<string, NarrativePoint> = {};
  for (const [id, pt] of Object.entries(raw)) {
    if (!id.trim() || FORBIDDEN_OBJECT_KEYS.has(id)) continue;
    if (validSet && !validSet.has(id)) continue;
    if (!isPlainObject(pt)) continue;
    const x = Number(pt.x);
    const y = Number(pt.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    out[id] = { x: Math.round(x), y: Math.round(y) };
  }
  return out;
}

function sanitizeViewport(raw: unknown): NarrativeViewportState | undefined {
  if (!isPlainObject(raw)) return undefined;
  const panX = Number(raw.panX);
  const panY = Number(raw.panY);
  const zoom = Number(raw.zoom);
  if (!Number.isFinite(panX) || !Number.isFinite(panY) || !Number.isFinite(zoom) || zoom <= 0) {
    return undefined;
  }
  return {
    panX: Math.round(panX * 10) / 10,
    panY: Math.round(panY * 10) / 10,
    zoom: Math.max(0.2, Math.min(4, Math.round(zoom * 1000) / 1000)),
  };
}

export function getNarrativeLayoutDiskPath(ctx: ResolvedStudioContext): string {
  return resolveContainedPath(ctx.gameDir, NARRATIVE_LAYOUT_REL_PATH, {
    label: 'narrative layout',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
}

export function readNarrativeLayoutStore(ctx: ResolvedStudioContext): NarrativeLayoutStore {
  const diskPath = getNarrativeLayoutDiskPath(ctx);
  if (!fs.existsSync(diskPath)) {
    return { version: 1, files: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(diskPath, 'utf-8')) as Partial<NarrativeLayoutStore>;
    const rawFiles = isPlainObject(parsed.files) ? parsed.files : {};
    const files: Record<string, NarrativeFileLayout> = {};
    for (const [key, entry] of Object.entries(rawFiles)) {
      const norm = normalizeRelPath(key);
      if (!norm || FORBIDDEN_OBJECT_KEYS.has(norm) || !isPlainObject(entry)) continue;
      const nodes = sanitizeNodesMap(entry.nodes);
      const viewport = sanitizeViewport(entry.viewport);
      files[norm] = viewport ? { nodes, viewport } : { nodes };
    }
    return { version: 1, files };
  } catch {
    return { version: 1, files: {} };
  }
}

export function readNarrativeFileLayout(
  ctx: ResolvedStudioContext,
  relPath: string
): NarrativeFileLayout {
  const norm = normalizeRelPath(relPath);
  if (!norm || FORBIDDEN_OBJECT_KEYS.has(norm)) return { nodes: {} };
  const store = readNarrativeLayoutStore(ctx);
  return hasOwn(store.files, norm) ? store.files[norm] : { nodes: {} };
}

export function writeNarrativeFileLayout(
  ctx: ResolvedStudioContext,
  relPath: string,
  payload: {
    nodes: Record<string, NarrativePoint>;
    viewport?: NarrativeViewportState;
    validNodeIds?: string[];
  }
): NarrativeFileLayout {
  const norm = assertSafeObjectKey(normalizeRelPath(relPath), 'narrative file path');
  if (norm.includes('..')) {
    throw Object.assign(new Error('Invalid narrative file path'), { statusCode: 400 });
  }

  const store = readNarrativeLayoutStore(ctx);
  const cleanNodes = sanitizeNodesMap(payload.nodes, payload.validNodeIds);
  const cleanViewport = sanitizeViewport(payload.viewport);

  if (Object.keys(cleanNodes).length === 0 && !cleanViewport) {
    delete store.files[norm];
  } else {
    store.files[norm] = cleanViewport
      ? { nodes: cleanNodes, viewport: cleanViewport }
      : { nodes: cleanNodes };
  }

  const diskPath = getNarrativeLayoutDiskPath(ctx);
  writeJsonAtomic(diskPath, store);

  return hasOwn(store.files, norm) ? store.files[norm] : { nodes: {} };
}
