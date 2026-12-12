export interface NarrativePoint {
  x: number;
  y: number;
}

export interface NarrativeChoice {
  text: string;
  next: string | null;
  condition?: string;
  effects?: Record<string, boolean | number | string>;
}

export interface NarrativeNode {
  id: string;
  speaker: string;
  text: string;
  next: string | null;
  end: boolean;
  condition?: string;
  effects?: Record<string, boolean | number | string>;
  choices: NarrativeChoice[];
  rawIndex: number;
}

export interface NarrativeLintIssue {
  kind: 'broken-link' | 'orphan' | 'dead-end' | 'external-flag';
  severity: 'error' | 'warn' | 'info';
  nodeId: string;
  message: string;
}

export interface NarrativeLayoutNode {
  id: string;
  col: number;
  row: number;
  x: number;
  y: number;
}

export interface NarrativeGraph {
  id: string;
  title: string;
  startId: string;
  entryIds?: string[];
  containerKey: string | null; // null if root array
  nodes: NarrativeNode[];
  issues: NarrativeLintIssue[];
  allFlags: string[];
  layout: Record<string, NarrativeLayoutNode>;
  bounds: { width: number; height: number };
}

export interface NarrativePinRef {
  nodeId: string;
  /** null for linear node.next output pin; >= 0 for choices[choiceIndex] output pin */
  choiceIndex: number | null;
}

export interface NarrativeEdge {
  id: string;
  sourceNodeId: string;
  /** null for linear node.next edge; >= 0 for choices[choiceIndex] */
  choiceIndex: number | null;
  targetNodeId: string;
  label?: string;
  condition?: string;
  broken: boolean;
}

export interface NarrativeSchemaConventions {
  containerKey: string | null;
  startKey: string;
  idKey: string;
  speakerKey: string;
  textKey: string;
  nextKey: string;
  endKey: string;
  conditionKey: string;
  effectsKey: string;
  choicesKey: string;
  choiceTextKey: string;
  choiceNextKey: string;
  choiceConditionKey: string;
  choiceEffectsKey: string;
}

export interface ReconciledNarrativeLayout {
  positions: Record<string, NarrativePoint>;
  autoPlacedIds: string[];
  staleIds: string[];
  bounds: { minX: number; minY: number; width: number; height: number };
}

export const NARRATIVE_NODE_W = 240;
export const NARRATIVE_HEADER_H = 28;
export const NARRATIVE_BODY_H = 44;
export const NARRATIVE_META_H = 20;
export const NARRATIVE_PIN_ROW_H = 24;
export const NARRATIVE_FOOTER_H = 12;
export const NARRATIVE_COL_STEP = 310;
export const NARRATIVE_ROW_GAP = 28;

const CONTAINER_KEYS = ['nodes', 'passages', 'steps', 'entries', 'dialogue'] as const;
const START_KEYS = ['start', 'start_id', 'entry', 'root'] as const;
const ID_KEYS = ['id', 'key'] as const;
const SPEAKER_KEYS = ['speaker', 'character', 'actor', 'npc', 'title'] as const;
const TEXT_KEYS = ['text', 'line', 'body', 'prompt', 'description'] as const;
const NEXT_KEYS = ['next', 'target', 'goto', 'to'] as const;
const END_KEYS = ['end', 'terminal', 'is_end'] as const;
const CONDITION_KEYS = ['condition', 'requires', 'requiresFlags', 'requires_flags', 'if'] as const;
const EFFECTS_KEYS = ['effects', 'set', 'setFlags', 'set_flags', 'sets', 'flags'] as const;
const ENTRY_NODES_KEYS = ['entryNodes', 'entry_nodes', 'starts'] as const;
const CHOICES_KEYS = ['choices', 'options', 'branches'] as const;
const CHOICE_TEXT_KEYS = ['text', 'label', 'prompt', 'option'] as const;

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function readStr(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function findExistingKey(
  obj: Record<string, unknown>,
  keys: readonly string[],
  fallback: string
): string {
  for (const k of keys) {
    if (k in obj) return k;
  }
  return fallback;
}

function readCondition(obj: Record<string, unknown>): string | undefined {
  for (const k of CONDITION_KEYS) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v)) {
      const parts = v
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim());
      if (parts.length > 0) return parts.join(' && ');
    }
  }
  return undefined;
}

function readEffects(obj: Record<string, unknown>): Record<string, boolean | number | string> | undefined {
  for (const k of EFFECTS_KEYS) {
    const v = obj[k];
    if (isPlainObj(v)) {
      const out: Record<string, boolean | number | string> = {};
      for (const [fk, fv] of Object.entries(v)) {
        if (typeof fv === 'boolean' || typeof fv === 'number' || typeof fv === 'string') {
          out[fk] = fv;
        }
      }
      if (Object.keys(out).length > 0) return out;
    } else if (Array.isArray(v)) {
      const out: Record<string, boolean | number | string> = {};
      for (const item of v) {
        if (typeof item === 'string' && item.trim()) {
          out[item.trim()] = true;
        }
      }
      if (Object.keys(out).length > 0) return out;
    }
  }
  return undefined;
}

function parseConditionFlagName(cond: string): string {
  return cond.trim().replace(/^!+/, '').split(/\s+/)[0] || '';
}

function extractConditionFlagNames(cond: string): string[] {
  return cond
    .split(/\s*&&\s*/)
    .map((part) => parseConditionFlagName(part))
    .filter(Boolean);
}

export function evaluateCondition(
  condition: string | undefined,
  flags: Record<string, boolean>
): boolean {
  if (!condition || !condition.trim()) return true;
  const parts = condition.split(/\s*&&\s*/);
  return parts.every((raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    const negated = trimmed.startsWith('!');
    const key = parseConditionFlagName(trimmed);
    const val = Boolean(flags[key]);
    return negated ? !val : val;
  });
}

export function hasNodeMetaRow(node: NarrativeNode): boolean {
  return Boolean(node.condition || (node.effects && Object.keys(node.effects).length > 0));
}

export function getNarrativeNodeHeight(node: NarrativeNode): number {
  const meta = hasNodeMetaRow(node) ? NARRATIVE_META_H : 0;
  const pinRows = Math.max(1, node.choices.length);
  return NARRATIVE_HEADER_H + NARRATIVE_BODY_H + meta + pinRows * NARRATIVE_PIN_ROW_H + NARRATIVE_FOOTER_H;
}

export function getInputPinLocalPos(_node?: NarrativeNode): NarrativePoint {
  return { x: 0, y: Math.round(NARRATIVE_HEADER_H / 2) };
}

export function getOutputPinLocalPos(node: NarrativeNode, choiceIndex: number | null): NarrativePoint {
  const meta = hasNodeMetaRow(node) ? NARRATIVE_META_H : 0;
  const rowsStartY = NARRATIVE_HEADER_H + NARRATIVE_BODY_H + meta;
  const rowIdx = choiceIndex !== null && choiceIndex >= 0 ? choiceIndex : 0;
  return {
    x: NARRATIVE_NODE_W,
    y: rowsStartY + rowIdx * NARRATIVE_PIN_ROW_H + Math.round(NARRATIVE_PIN_ROW_H / 2),
  };
}

export function extractNarrativeEdges(graph: NarrativeGraph): NarrativeEdge[] {
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const edges: NarrativeEdge[] = [];
  for (const n of graph.nodes) {
    if (n.choices.length > 0) {
      n.choices.forEach((c, idx) => {
        if (c.next) {
          edges.push({
            id: `${n.id}::choice:${idx}->${c.next}`,
            sourceNodeId: n.id,
            choiceIndex: idx,
            targetNodeId: c.next,
            label: c.text,
            condition: c.condition,
            broken: !nodeIds.has(c.next),
          });
        }
      });
    } else if (n.next) {
      edges.push({
        id: `${n.id}::next->${n.next}`,
        sourceNodeId: n.id,
        choiceIndex: null,
        targetNodeId: n.next,
        broken: !nodeIds.has(n.next),
      });
    }
  }
  return edges;
}

export function extractNarrativeGraph(fileRel: string, rawData: unknown): NarrativeGraph | null {
  let containerKey: string | null = null;
  let rawNodes: unknown[] | null = null;
  let rootObj: Record<string, unknown> | null = null;

  if (Array.isArray(rawData)) {
    rawNodes = rawData;
  } else if (isPlainObj(rawData)) {
    rootObj = rawData;
    for (const k of CONTAINER_KEYS) {
      if (Array.isArray(rawData[k])) {
        containerKey = k;
        rawNodes = rawData[k] as unknown[];
        break;
      }
    }
  }

  if (!rawNodes || rawNodes.length === 0) return null;
  if (!rawNodes.every((n) => isPlainObj(n))) return null;

  // Heuristic: must look like a narrative/dialogue/quest graph (has id + text/choices/next/speaker)
  const looksNarrative = rawNodes.some((n) => {
    const o = n as Record<string, unknown>;
    const hasId =
      (typeof o.id === 'string' && o.id.trim().length > 0) ||
      (typeof o.key === 'string' && o.key.trim().length > 0);
    const hasBranchOrText =
      typeof o.text === 'string' ||
      typeof o.line === 'string' ||
      typeof o.body === 'string' ||
      typeof o.prompt === 'string' ||
      typeof o.description === 'string' ||
      Array.isArray(o.choices) ||
      Array.isArray(o.options) ||
      Array.isArray(o.branches) ||
      typeof o.next === 'string' ||
      typeof o.target === 'string' ||
      typeof o.goto === 'string';
    return hasId && hasBranchOrText;
  });
  if (!looksNarrative) return null;

  const nodes: NarrativeNode[] = rawNodes.map((raw, idx) => {
    const o = raw as Record<string, unknown>;
    const id = readStr(o, ID_KEYS) || `node_${idx + 1}`;
    const speaker = readStr(o, SPEAKER_KEYS);
    const text = readStr(o, TEXT_KEYS);
    const next = readStr(o, NEXT_KEYS) || null;
    const end = Boolean(o.end || o.terminal || o.is_end);
    const condition = readCondition(o);
    const effects = readEffects(o);

    const rawChoices = (Array.isArray(o.choices)
      ? o.choices
      : Array.isArray(o.options)
      ? o.options
      : Array.isArray(o.branches)
      ? o.branches
      : []) as unknown[];

    const choices: NarrativeChoice[] = rawChoices
      .filter((c): c is Record<string, unknown> => isPlainObj(c))
      .map((c) => ({
        text: readStr(c, CHOICE_TEXT_KEYS) || '(continue)',
        next: readStr(c, NEXT_KEYS) || null,
        condition: readCondition(c),
        effects: readEffects(c),
      }));

    return { id, speaker, text, next, end, condition, effects, choices, rawIndex: idx };
  });

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const explicitStart = rootObj ? readStr(rootObj, START_KEYS) : '';
  const startId = explicitStart && nodeMap.has(explicitStart) ? explicitStart : nodes[0].id;

  // Multi-entry RPG dialogue support: root entryNodes/starts[] + per-node entry: true
  const entrySet = new Set<string>([startId]);
  if (rootObj) {
    for (const key of ENTRY_NODES_KEYS) {
      const val = rootObj[key];
      if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string' && nodeMap.has(item.trim())) {
            entrySet.add(item.trim());
          }
        }
      }
    }
  }
  rawNodes.forEach((raw, idx) => {
    const o = raw as Record<string, unknown>;
    if (o.entry === true || o.is_entry === true) {
      entrySet.add(nodes[idx].id);
    }
  });
  const entryIds = Array.from(entrySet);

  // Reachability + layered BFS layout
  const depth = new Map<string, number>();
  const queue: string[] = [...entryIds];
  for (const eid of entryIds) {
    depth.set(eid, 0);
  }

  const outgoing = (n: NarrativeNode): string[] => {
    const targets: string[] = [];
    if (n.next) targets.push(n.next);
    for (const c of n.choices) {
      if (c.next) targets.push(c.next);
    }
    return targets;
  };

  while (queue.length > 0) {
    const curId = queue.shift()!;
    const curDepth = depth.get(curId) ?? 0;
    const node = nodeMap.get(curId);
    if (!node) continue;
    for (const tgt of outgoing(node)) {
      if (nodeMap.has(tgt) && !depth.has(tgt)) {
        depth.set(tgt, curDepth + 1);
        queue.push(tgt);
      }
    }
  }

  // Static linter
  const issues: NarrativeLintIssue[] = [];
  const setFlags = new Set<string>();
  const condFlags = new Set<string>();

  for (const n of nodes) {
    if (n.effects) {
      for (const k of Object.keys(n.effects)) setFlags.add(k);
    }
    if (n.condition) {
      for (const f of extractConditionFlagNames(n.condition)) condFlags.add(f);
    }
    if (n.next && !nodeMap.has(n.next)) {
      issues.push({
        kind: 'broken-link',
        severity: 'error',
        nodeId: n.id,
        message: `Node "${n.id}" points to missing next target "${n.next}".`,
      });
    }
    for (const c of n.choices) {
      if (c.effects) {
        for (const k of Object.keys(c.effects)) setFlags.add(k);
      }
      if (c.condition) {
        for (const f of extractConditionFlagNames(c.condition)) condFlags.add(f);
      }
      if (c.next && !nodeMap.has(c.next)) {
        issues.push({
          kind: 'broken-link',
          severity: 'error',
          nodeId: n.id,
          message: `Choice "${c.text}" in "${n.id}" points to missing target "${c.next}".`,
        });
      }
    }
    if (!depth.has(n.id)) {
      issues.push({
        kind: 'orphan',
        severity: 'warn',
        nodeId: n.id,
        message: `Node "${n.id}" is unreachable from start node "${startId}".`,
      });
    }
    if (!n.end && !n.next && n.choices.length === 0) {
      issues.push({
        kind: 'dead-end',
        severity: 'warn',
        nodeId: n.id,
        message: `Node "${n.id}" has no outgoing link or choices and is not marked end: true.`,
      });
    }
  }

  for (const f of condFlags) {
    if (!setFlags.has(f)) {
      issues.push({
        kind: 'external-flag',
        severity: 'info',
        nodeId: startId,
        message: `Condition flag "${f}" is not set inside this file (external world flag or typo).`,
      });
    }
  }

  // Assign orphan column after max reachable depth using dynamic card heights
  const maxDepth = Math.max(0, ...Array.from(depth.values()));
  const byCol = new Map<number, NarrativeNode[]>();
  for (const n of nodes) {
    const col = depth.has(n.id) ? depth.get(n.id)! : maxDepth + 1;
    if (!byCol.has(col)) byCol.set(col, []);
    byCol.get(col)!.push(n);
  }

  const layout: Record<string, NarrativeLayoutNode> = {};
  let maxRight = 520;
  let maxBottom = 320;

  for (const [col, list] of byCol.entries()) {
    let cursorY = 40;
    list.forEach((n, row) => {
      const x = 40 + col * NARRATIVE_COL_STEP;
      const y = cursorY;
      const h = getNarrativeNodeHeight(n);
      layout[n.id] = { id: n.id, col, row, x, y };
      cursorY += h + NARRATIVE_ROW_GAP;
      maxRight = Math.max(maxRight, x + NARRATIVE_NODE_W + 60);
      maxBottom = Math.max(maxBottom, y + h + 60);
    });
  }

  const title = (rootObj && readStr(rootObj, ['title', 'name', 'id'])) || fileRel.replace(/\.[^.]+$/, '');
  const id = (rootObj && readStr(rootObj, ['id'])) || fileRel;

  return {
    id,
    title,
    startId,
    entryIds,
    containerKey,
    nodes,
    issues,
    allFlags: Array.from(new Set([...setFlags, ...condFlags])).sort(),
    layout,
    bounds: {
      width: maxRight,
      height: maxBottom,
    },
  };
}

/**
 * Pure BFS auto-layout returning a nodeId -> { x, y } map using dynamic card heights.
 */
export function computeAutoNarrativeLayout(graph: NarrativeGraph): Record<string, NarrativePoint> {
  const out: Record<string, NarrativePoint> = {};
  for (const n of graph.nodes) {
    const slot = graph.layout[n.id];
    out[n.id] = slot ? { x: slot.x, y: slot.y } : { x: 40, y: 40 };
  }
  return out;
}

interface PlacedRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsOverlap(a: PlacedRect, b: PlacedRect, pad = 18): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

function computeLayoutBounds(
  graph: NarrativeGraph,
  positions: Record<string, NarrativePoint>
): { minX: number; minY: number; width: number; height: number } {
  if (graph.nodes.length === 0) {
    return { minX: 0, minY: 0, width: 640, height: 400 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of graph.nodes) {
    const pos = positions[n.id] || { x: 40, y: 40 };
    const h = getNarrativeNodeHeight(n);
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + NARRATIVE_NODE_W);
    maxY = Math.max(maxY, pos.y + h);
  }
  const pad = 110;
  const bMinX = Math.floor(minX - pad);
  const bMinY = Math.floor(minY - pad);
  const width = Math.max(640, Math.ceil(maxX + pad - bMinX));
  const height = Math.max(400, Math.ceil(maxY + pad - bMinY));
  return { minX: bMinX, minY: bMinY, width, height };
}

/**
 * Reconciles sidecar saved positions with the current narrative graph.
 * - Valid saved IDs keep their exact coordinates.
 * - Newly added IDs (e.g., created externally by an LLM) are placed relative to
 *   their first positioned parent (or positioned child / BFS fallback) and shifted
 *   clear of any overlapping pinned cards.
 * - Deleted IDs are ignored and reported in `staleIds` for lazy sidecar pruning.
 */
export function reconcileNarrativeLayout(
  graph: NarrativeGraph,
  savedPositions: Record<string, NarrativePoint> | null | undefined
): ReconciledNarrativeLayout {
  const auto = computeAutoNarrativeLayout(graph);
  const validIds = new Set(graph.nodes.map((n) => n.id));
  const saved = savedPositions || {};

  const pinned: Record<string, NarrativePoint> = {};
  const staleIds: string[] = [];

  for (const [nodeId, pt] of Object.entries(saved)) {
    if (
      !validIds.has(nodeId) ||
      !pt ||
      typeof pt.x !== 'number' ||
      typeof pt.y !== 'number' ||
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y)
    ) {
      staleIds.push(nodeId);
      continue;
    }
    pinned[nodeId] = { x: Math.round(pt.x), y: Math.round(pt.y) };
  }

  // Fresh graph with no saved positions yet -> pure auto-layout, zero reconciliation noise
  if (Object.keys(pinned).length === 0) {
    return {
      positions: auto,
      autoPlacedIds: [],
      staleIds,
      bounds: computeLayoutBounds(graph, auto),
    };
  }

  // Build parent/child adjacency for relative placement of unpositioned nodes
  const parentsOf = new Map<string, Array<{ parentId: string; edgeIdx: number }>>();
  const childrenOf = new Map<string, string[]>();
  for (const n of graph.nodes) {
    const outgoing: string[] = [];
    if (n.choices.length > 0) {
      for (const c of n.choices) {
        if (c.next && validIds.has(c.next)) outgoing.push(c.next);
      }
    } else if (n.next && validIds.has(n.next)) {
      outgoing.push(n.next);
    }
    outgoing.forEach((tgt, idx) => {
      if (!parentsOf.has(tgt)) parentsOf.set(tgt, []);
      parentsOf.get(tgt)!.push({ parentId: n.id, edgeIdx: idx });
      if (!childrenOf.has(n.id)) childrenOf.set(n.id, []);
      childrenOf.get(n.id)!.push(tgt);
    });
  }

  const placed: Record<string, NarrativePoint> = { ...pinned };
  const placedRects: PlacedRect[] = graph.nodes
    .filter((n) => n.id in pinned)
    .map((n) => ({
      id: n.id,
      x: pinned[n.id].x,
      y: pinned[n.id].y,
      w: NARRATIVE_NODE_W,
      h: getNarrativeNodeHeight(n),
    }));

  const unplaced = graph.nodes.filter((n) => !(n.id in pinned));
  const autoPlacedIds: string[] = [];
  const remaining = new Set(unplaced.map((n) => n.id));
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));

  const placeWithNoOverlap = (node: NarrativeNode, startX: number, startY: number) => {
    const h = getNarrativeNodeHeight(node);
    const rect: PlacedRect = {
      id: node.id,
      x: Math.round(startX),
      y: Math.round(startY),
      w: NARRATIVE_NODE_W,
      h,
    };
    let guard = 0;
    while (guard < 60) {
      const blocker = placedRects.find((other) => rectsOverlap(rect, other, 18));
      if (!blocker) break;
      rect.y = Math.round(blocker.y + blocker.h + NARRATIVE_ROW_GAP);
      guard++;
    }
    placed[node.id] = { x: rect.x, y: rect.y };
    placedRects.push(rect);
    autoPlacedIds.push(node.id);
    remaining.delete(node.id);
  };

  // Multi-pass placement so chains of LLM-added nodes (A -> B -> C) cascade cleanly left-to-right
  let progress = true;
  while (remaining.size > 0 && progress) {
    progress = false;
    for (const nodeId of Array.from(remaining)) {
      const node = nodeMap.get(nodeId)!;
      const parents = parentsOf.get(nodeId) || [];
      const positionedParent = parents.find((p) => p.parentId in placed);
      if (positionedParent) {
        const pPos = placed[positionedParent.parentId];
        const x = pPos.x + NARRATIVE_COL_STEP;
        const y = pPos.y + positionedParent.edgeIdx * (getNarrativeNodeHeight(node) + NARRATIVE_ROW_GAP);
        placeWithNoOverlap(node, x, y);
        progress = true;
        continue;
      }
      const children = childrenOf.get(nodeId) || [];
      const positionedChild = children.find((cid) => cid in placed);
      if (positionedChild) {
        const cPos = placed[positionedChild];
        const x = Math.max(40, cPos.x - NARRATIVE_COL_STEP);
        const y = cPos.y;
        placeWithNoOverlap(node, x, y);
        progress = true;
      }
    }
  }

  // Fallback for disconnected / orphan newly added nodes
  for (const nodeId of Array.from(remaining)) {
    const node = nodeMap.get(nodeId)!;
    const fallback = auto[nodeId] || { x: 40, y: 40 };
    placeWithNoOverlap(node, fallback.x, fallback.y);
  }

  return {
    positions: placed,
    autoPlacedIds,
    staleIds,
    bounds: computeLayoutBounds(graph, placed),
  };
}

// ============================================================================
// Non-Destructive Schema-Preserving Document Mutators
// ============================================================================

function getRawContainer(rawDoc: unknown): {
  rootObj: Record<string, unknown> | null;
  containerKey: string | null;
  arr: Record<string, unknown>[];
} {
  if (Array.isArray(rawDoc)) {
    return {
      rootObj: null,
      containerKey: null,
      arr: rawDoc as Record<string, unknown>[],
    };
  }
  if (isPlainObj(rawDoc)) {
    for (const k of CONTAINER_KEYS) {
      if (Array.isArray(rawDoc[k])) {
        return {
          rootObj: rawDoc,
          containerKey: k,
          arr: rawDoc[k] as Record<string, unknown>[],
        };
      }
    }
  }
  throw new Error('Document is not a supported narrative graph structure.');
}

function getRawNodeId(obj: Record<string, unknown>, idx: number): string {
  return readStr(obj, ID_KEYS) || `node_${idx + 1}`;
}

function findRawNodeIndex(arr: Record<string, unknown>[], nodeId: string): number {
  return arr.findIndex((o, idx) => getRawNodeId(o, idx) === nodeId);
}

export function detectNarrativeConventions(rawDoc: unknown): NarrativeSchemaConventions {
  const { rootObj, containerKey, arr } = getRawContainer(rawDoc);

  const pickKeyFromList = (objs: Record<string, unknown>[], candidates: readonly string[], fallback: string) => {
    for (const k of candidates) {
      if (objs.some((o) => k in o)) return k;
    }
    return fallback;
  };

  const allChoices: Record<string, unknown>[] = [];
  for (const o of arr) {
    for (const ck of CHOICES_KEYS) {
      if (Array.isArray(o[ck])) {
        for (const item of o[ck] as unknown[]) {
          if (isPlainObj(item)) allChoices.push(item);
        }
      }
    }
  }

  return {
    containerKey,
    startKey: rootObj ? findExistingKey(rootObj, START_KEYS, 'start') : 'start',
    idKey: pickKeyFromList(arr, ID_KEYS, 'id'),
    speakerKey: pickKeyFromList(arr, SPEAKER_KEYS, 'speaker'),
    textKey: pickKeyFromList(arr, TEXT_KEYS, 'text'),
    nextKey: pickKeyFromList(arr, NEXT_KEYS, 'next'),
    endKey: pickKeyFromList(arr, END_KEYS, 'end'),
    conditionKey: pickKeyFromList(arr, CONDITION_KEYS, 'condition'),
    effectsKey: pickKeyFromList(arr, EFFECTS_KEYS, 'effects'),
    choicesKey: pickKeyFromList(arr, CHOICES_KEYS, 'choices'),
    choiceTextKey: pickKeyFromList(allChoices, CHOICE_TEXT_KEYS, 'text'),
    choiceNextKey: pickKeyFromList(allChoices, NEXT_KEYS, 'next'),
    choiceConditionKey: pickKeyFromList(allChoices, CONDITION_KEYS, 'condition'),
    choiceEffectsKey: pickKeyFromList(allChoices, EFFECTS_KEYS, 'effects'),
  };
}

export function generateUniqueNodeId(rawDoc: unknown, baseSlug = 'node'): string {
  const { arr } = getRawContainer(rawDoc);
  const existing = new Set(arr.map((o, idx) => getRawNodeId(o, idx)));
  const cleaned =
    baseSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'node';
  if (!existing.has(cleaned)) return cleaned;
  const stem = cleaned.replace(/_\d+$/, '');
  let i = 1;
  while (existing.has(`${stem}_${i}`)) i++;
  return `${stem}_${i}`;
}

function buildRawChoice(
  conv: NarrativeSchemaConventions,
  choice?: Partial<NarrativeChoice>
): Record<string, unknown> {
  const raw: Record<string, unknown> = {
    [conv.choiceTextKey]: choice?.text?.trim() || 'New choice',
  };
  if (choice?.next) {
    raw[conv.choiceNextKey] = choice.next;
  }
  if (choice?.condition && choice.condition.trim()) {
    raw[conv.choiceConditionKey] = choice.condition.trim();
  }
  if (choice?.effects && Object.keys(choice.effects).length > 0) {
    raw[conv.choiceEffectsKey] = { ...choice.effects };
  }
  return raw;
}

export function addNarrativeNode(
  rawDoc: unknown,
  opts?: {
    id?: string;
    speaker?: string;
    text?: string;
    end?: boolean;
    next?: string | null;
    condition?: string;
    effects?: Record<string, boolean | number | string>;
    choices?: Partial<NarrativeChoice>[];
  }
): { nextDoc: unknown; nodeId: string } {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { arr } = getRawContainer(cloned);
  const nodeId = generateUniqueNodeId(cloned, opts?.id || (opts?.end ? 'ending' : 'node'));

  const newNode: Record<string, unknown> = {
    [conv.idKey]: nodeId,
  };
  if (opts?.speaker !== undefined ? opts.speaker.trim() : true) {
    const defaultSpeaker = arr.length > 0 ? readStr(arr[0], SPEAKER_KEYS) : '';
    const sp = opts?.speaker !== undefined ? opts.speaker.trim() : defaultSpeaker;
    if (sp) newNode[conv.speakerKey] = sp;
  }
  newNode[conv.textKey] = opts?.text ?? '';

  if (opts?.condition && opts.condition.trim()) {
    newNode[conv.conditionKey] = opts.condition.trim();
  }
  if (opts?.effects && Object.keys(opts.effects).length > 0) {
    newNode[conv.effectsKey] = { ...opts.effects };
  }
  if (opts?.choices && opts.choices.length > 0) {
    newNode[conv.choicesKey] = opts.choices.map((c) => buildRawChoice(conv, c));
  } else if (opts?.next) {
    newNode[conv.nextKey] = opts.next;
  }
  if (opts?.end) {
    newNode[conv.endKey] = true;
  }

  arr.push(newNode);
  return { nextDoc: cloned, nodeId };
}

export function duplicateNarrativeNode(
  rawDoc: unknown,
  nodeId: string
): { nextDoc: unknown; nodeId: string } {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) throw new Error(`Node "${nodeId}" not found.`);

  const copy = structuredClone(arr[idx]);
  const newId = generateUniqueNodeId(cloned, `${nodeId}_copy`);
  const idKey = findExistingKey(copy, ID_KEYS, conv.idKey);
  copy[idKey] = newId;

  arr.splice(idx + 1, 0, copy);
  return { nextDoc: cloned, nodeId: newId };
}

export function deleteNarrativeNode(
  rawDoc: unknown,
  nodeId: string,
  opts?: { clearIncomingRefs?: boolean }
): unknown {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { rootObj, arr } = getRawContainer(cloned);
  if (arr.length <= 1) {
    throw new Error('Cannot delete the only remaining node in a narrative graph.');
  }
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) return cloned;

  arr.splice(idx, 1);

  if (rootObj) {
    const startKey = findExistingKey(rootObj, START_KEYS, conv.startKey);
    if (rootObj[startKey] === nodeId && arr.length > 0) {
      rootObj[startKey] = getRawNodeId(arr[0], 0);
    }
  }

  if (opts?.clearIncomingRefs !== false) {
    for (const n of arr) {
      for (const nk of NEXT_KEYS) {
        if (n[nk] === nodeId) delete n[nk];
      }
      for (const ck of CHOICES_KEYS) {
        if (Array.isArray(n[ck])) {
          for (const item of n[ck] as unknown[]) {
            if (isPlainObj(item)) {
              for (const nk of NEXT_KEYS) {
                if (item[nk] === nodeId) delete item[nk];
              }
            }
          }
        }
      }
    }
  }

  return cloned;
}

export function setNarrativeStart(rawDoc: unknown, nodeId: string): unknown {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { rootObj, arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) throw new Error(`Node "${nodeId}" not found.`);

  if (rootObj) {
    const startKey = findExistingKey(rootObj, START_KEYS, conv.startKey);
    rootObj[startKey] = nodeId;
  } else if (idx > 0) {
    // Root array format: start node is index 0
    const [item] = arr.splice(idx, 1);
    arr.unshift(item);
  }
  return cloned;
}

function setOrDeleteEffects(
  obj: Record<string, unknown>,
  fallbackKey: string,
  effects: Record<string, boolean | number | string> | undefined
): void {
  const key = findExistingKey(obj, EFFECTS_KEYS, fallbackKey);
  if (!effects || Object.keys(effects).length === 0) {
    delete obj[key];
  } else {
    obj[key] = { ...effects };
  }
}

export function updateNarrativeNode(
  rawDoc: unknown,
  nodeId: string,
  patch: {
    id?: string;
    speaker?: string;
    text?: string;
    next?: string | null;
    end?: boolean;
    condition?: string;
    effects?: Record<string, boolean | number | string> | undefined;
  }
): { nextDoc: unknown; nodeId: string; renamedFrom?: string } {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { rootObj, arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) throw new Error(`Node "${nodeId}" not found.`);

  const target = arr[idx];
  let finalId = nodeId;
  let renamedFrom: string | undefined;

  if (patch.id !== undefined) {
    const trimmed = patch.id.trim();
    if (!trimmed) throw new Error('Node ID cannot be empty.');
    if (trimmed !== nodeId) {
      const collision = arr.some((o, i) => i !== idx && getRawNodeId(o, i) === trimmed);
      if (collision) throw new Error(`Node ID "${trimmed}" already exists.`);
      const idKey = findExistingKey(target, ID_KEYS, conv.idKey);
      target[idKey] = trimmed;
      finalId = trimmed;
      renamedFrom = nodeId;

      // Atomically rewrite all references to the renamed ID
      if (rootObj) {
        const startKey = findExistingKey(rootObj, START_KEYS, conv.startKey);
        if (rootObj[startKey] === nodeId) {
          rootObj[startKey] = trimmed;
        }
      }
      for (const n of arr) {
        for (const nk of NEXT_KEYS) {
          if (n[nk] === nodeId) n[nk] = trimmed;
        }
        for (const ck of CHOICES_KEYS) {
          if (Array.isArray(n[ck])) {
            for (const item of n[ck] as unknown[]) {
              if (isPlainObj(item)) {
                for (const nk of NEXT_KEYS) {
                  if (item[nk] === nodeId) item[nk] = trimmed;
                }
              }
            }
          }
        }
      }
    }
  }

  if (patch.speaker !== undefined) {
    const spKey = findExistingKey(target, SPEAKER_KEYS, conv.speakerKey);
    if (patch.speaker.trim()) {
      target[spKey] = patch.speaker;
    } else {
      delete target[spKey];
    }
  }

  if (patch.text !== undefined) {
    const textKey = findExistingKey(target, TEXT_KEYS, conv.textKey);
    target[textKey] = patch.text;
  }

  if ('next' in patch) {
    const nextKey = findExistingKey(target, NEXT_KEYS, conv.nextKey);
    if (patch.next) {
      target[nextKey] = patch.next;
      const endKey = findExistingKey(target, END_KEYS, conv.endKey);
      if (target[endKey]) delete target[endKey];
    } else {
      delete target[nextKey];
    }
  }

  if (patch.end !== undefined) {
    const endKey = findExistingKey(target, END_KEYS, conv.endKey);
    if (patch.end) {
      target[endKey] = true;
    } else {
      delete target[endKey];
    }
  }

  if ('condition' in patch) {
    const condKey = findExistingKey(target, CONDITION_KEYS, conv.conditionKey);
    if (patch.condition && patch.condition.trim()) {
      target[condKey] = patch.condition.trim();
    } else {
      delete target[condKey];
    }
  }

  if ('effects' in patch) {
    setOrDeleteEffects(target, conv.effectsKey, patch.effects);
  }

  return { nextDoc: cloned, nodeId: finalId, renamedFrom };
}

export function connectNarrativePin(
  rawDoc: unknown,
  source: NarrativePinRef,
  targetNodeId: string | null
): unknown {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, source.nodeId);
  if (idx < 0) throw new Error(`Source node "${source.nodeId}" not found.`);

  const nodeObj = arr[idx];
  const choicesKey = findExistingKey(nodeObj, CHOICES_KEYS, conv.choicesKey);

  if (source.choiceIndex === null) {
    const nextKey = findExistingKey(nodeObj, NEXT_KEYS, conv.nextKey);
    if (targetNodeId) {
      nodeObj[nextKey] = targetNodeId;
      const endKey = findExistingKey(nodeObj, END_KEYS, conv.endKey);
      if (nodeObj[endKey]) delete nodeObj[endKey];
    } else {
      delete nodeObj[nextKey];
    }
    return cloned;
  }

  const rawChoices = Array.isArray(nodeObj[choicesKey])
    ? (nodeObj[choicesKey] as Record<string, unknown>[])
    : null;
  if (!rawChoices || source.choiceIndex < 0 || source.choiceIndex >= rawChoices.length) {
    throw new Error(`Choice index ${source.choiceIndex} out of bounds on "${source.nodeId}".`);
  }
  const choiceObj = rawChoices[source.choiceIndex];
  const nextKey = findExistingKey(choiceObj, NEXT_KEYS, conv.choiceNextKey);
  if (targetNodeId) {
    choiceObj[nextKey] = targetNodeId;
    const endKey = findExistingKey(nodeObj, END_KEYS, conv.endKey);
    if (nodeObj[endKey]) delete nodeObj[endKey];
  } else {
    delete choiceObj[nextKey];
  }
  return cloned;
}

export function disconnectNarrativeNodeLinks(
  rawDoc: unknown,
  nodeId: string,
  direction: 'outgoing' | 'incoming' | 'both' = 'both'
): unknown {
  const cloned = structuredClone(rawDoc);
  const { arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) return cloned;

  if (direction === 'outgoing' || direction === 'both') {
    const nodeObj = arr[idx];
    for (const nk of NEXT_KEYS) delete nodeObj[nk];
    for (const ck of CHOICES_KEYS) {
      if (Array.isArray(nodeObj[ck])) {
        for (const item of nodeObj[ck] as unknown[]) {
          if (isPlainObj(item)) {
            for (const nk of NEXT_KEYS) delete item[nk];
          }
        }
      }
    }
  }

  if (direction === 'incoming' || direction === 'both') {
    for (const n of arr) {
      for (const nk of NEXT_KEYS) {
        if (n[nk] === nodeId) delete n[nk];
      }
      for (const ck of CHOICES_KEYS) {
        if (Array.isArray(n[ck])) {
          for (const item of n[ck] as unknown[]) {
            if (isPlainObj(item)) {
              for (const nk of NEXT_KEYS) {
                if (item[nk] === nodeId) delete item[nk];
              }
            }
          }
        }
      }
    }
  }

  return cloned;
}

export function addNarrativeChoice(
  rawDoc: unknown,
  nodeId: string,
  choice?: Partial<NarrativeChoice>
): { nextDoc: unknown; choiceIndex: number } {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) throw new Error(`Node "${nodeId}" not found.`);

  const nodeObj = arr[idx];
  const choicesKey = findExistingKey(nodeObj, CHOICES_KEYS, conv.choicesKey);
  const existingChoices = Array.isArray(nodeObj[choicesKey])
    ? (nodeObj[choicesKey] as Record<string, unknown>[])
    : [];

  // If converting a linear node into a choice node, preserve its previous next target on the first choice
  const prevLinearNext = readStr(nodeObj, NEXT_KEYS) || null;
  if (existingChoices.length === 0 && prevLinearNext) {
    for (const nk of NEXT_KEYS) delete nodeObj[nk];
  }

  const endKey = findExistingKey(nodeObj, END_KEYS, conv.endKey);
  if (nodeObj[endKey]) delete nodeObj[endKey];

  const choicePayload: Partial<NarrativeChoice> = {
    text: choice?.text ?? (existingChoices.length === 0 && prevLinearNext ? 'Continue' : `Option ${existingChoices.length + 1}`),
    next: choice?.next !== undefined ? choice.next : existingChoices.length === 0 ? prevLinearNext : null,
    condition: choice?.condition,
    effects: choice?.effects,
  };

  existingChoices.push(buildRawChoice(conv, choicePayload));
  nodeObj[choicesKey] = existingChoices;
  return { nextDoc: cloned, choiceIndex: existingChoices.length - 1 };
}

export function updateNarrativeChoice(
  rawDoc: unknown,
  nodeId: string,
  choiceIndex: number,
  patch: Partial<NarrativeChoice>
): unknown {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) throw new Error(`Node "${nodeId}" not found.`);

  const nodeObj = arr[idx];
  const choicesKey = findExistingKey(nodeObj, CHOICES_KEYS, conv.choicesKey);
  const rawChoices = Array.isArray(nodeObj[choicesKey])
    ? (nodeObj[choicesKey] as Record<string, unknown>[])
    : null;
  if (!rawChoices || choiceIndex < 0 || choiceIndex >= rawChoices.length) {
    throw new Error(`Choice index ${choiceIndex} out of bounds on "${nodeId}".`);
  }

  const choiceObj = rawChoices[choiceIndex];
  if (patch.text !== undefined) {
    const tk = findExistingKey(choiceObj, CHOICE_TEXT_KEYS, conv.choiceTextKey);
    choiceObj[tk] = patch.text;
  }
  if ('next' in patch) {
    const nk = findExistingKey(choiceObj, NEXT_KEYS, conv.choiceNextKey);
    if (patch.next) choiceObj[nk] = patch.next;
    else delete choiceObj[nk];
  }
  if ('condition' in patch) {
    const ck = findExistingKey(choiceObj, CONDITION_KEYS, conv.choiceConditionKey);
    if (patch.condition && patch.condition.trim()) choiceObj[ck] = patch.condition.trim();
    else delete choiceObj[ck];
  }
  if ('effects' in patch) {
    setOrDeleteEffects(choiceObj, conv.choiceEffectsKey, patch.effects);
  }
  return cloned;
}

export function deleteNarrativeChoice(
  rawDoc: unknown,
  nodeId: string,
  choiceIndex: number
): unknown {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) throw new Error(`Node "${nodeId}" not found.`);

  const nodeObj = arr[idx];
  const choicesKey = findExistingKey(nodeObj, CHOICES_KEYS, conv.choicesKey);
  const rawChoices = Array.isArray(nodeObj[choicesKey])
    ? (nodeObj[choicesKey] as Record<string, unknown>[])
    : null;
  if (!rawChoices || choiceIndex < 0 || choiceIndex >= rawChoices.length) {
    return cloned;
  }
  rawChoices.splice(choiceIndex, 1);
  if (rawChoices.length === 0) {
    delete nodeObj[choicesKey];
  }
  return cloned;
}

export function reorderNarrativeChoice(
  rawDoc: unknown,
  nodeId: string,
  fromIndex: number,
  toIndex: number
): unknown {
  const cloned = structuredClone(rawDoc);
  const conv = detectNarrativeConventions(cloned);
  const { arr } = getRawContainer(cloned);
  const idx = findRawNodeIndex(arr, nodeId);
  if (idx < 0) return cloned;

  const nodeObj = arr[idx];
  const choicesKey = findExistingKey(nodeObj, CHOICES_KEYS, conv.choicesKey);
  const rawChoices = Array.isArray(nodeObj[choicesKey])
    ? (nodeObj[choicesKey] as Record<string, unknown>[])
    : null;
  if (
    !rawChoices ||
    fromIndex < 0 ||
    fromIndex >= rawChoices.length ||
    toIndex < 0 ||
    toIndex >= rawChoices.length ||
    fromIndex === toIndex
  ) {
    return cloned;
  }
  const [moved] = rawChoices.splice(fromIndex, 1);
  rawChoices.splice(toIndex, 0, moved);
  return cloned;
}

export function insertNarrativeNodeOnEdge(
  rawDoc: unknown,
  source: NarrativePinRef,
  targetNodeId: string,
  newNodeOpts?: { id?: string; speaker?: string; text?: string }
): { nextDoc: unknown; nodeId: string } {
  const { nextDoc: withNode, nodeId } = addNarrativeNode(rawDoc, {
    id: newNodeOpts?.id || `${source.nodeId}_beat`,
    speaker: newNodeOpts?.speaker,
    text: newNodeOpts?.text ?? '',
    next: targetNodeId,
  });
  const wired = connectNarrativePin(withNode, source, nodeId);
  return { nextDoc: wired, nodeId };
}
