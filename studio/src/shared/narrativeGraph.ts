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
  containerKey: string | null; // null if root array
  nodes: NarrativeNode[];
  issues: NarrativeLintIssue[];
  allFlags: string[];
  layout: Record<string, NarrativeLayoutNode>;
  bounds: { width: number; height: number };
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function readStr(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function readEffects(obj: Record<string, unknown>): Record<string, boolean | number | string> | undefined {
  for (const k of ['effects', 'set', 'flags']) {
    const v = obj[k];
    if (isPlainObj(v)) {
      const out: Record<string, boolean | number | string> = {};
      for (const [fk, fv] of Object.entries(v)) {
        if (typeof fv === 'boolean' || typeof fv === 'number' || typeof fv === 'string') {
          out[fk] = fv;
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

export function extractNarrativeGraph(fileRel: string, rawData: unknown): NarrativeGraph | null {
  let containerKey: string | null = null;
  let rawNodes: unknown[] | null = null;
  let rootObj: Record<string, unknown> | null = null;

  if (Array.isArray(rawData)) {
    rawNodes = rawData;
  } else if (isPlainObj(rawData)) {
    rootObj = rawData;
    for (const k of ['nodes', 'passages', 'steps', 'entries', 'dialogue']) {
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
    const hasId = typeof o.id === 'string' && o.id.trim().length > 0;
    const hasBranchOrText =
      typeof o.text === 'string' ||
      typeof o.line === 'string' ||
      typeof o.prompt === 'string' ||
      Array.isArray(o.choices) ||
      Array.isArray(o.options) ||
      typeof o.next === 'string' ||
      typeof o.target === 'string';
    return hasId && hasBranchOrText;
  });
  if (!looksNarrative) return null;

  const nodes: NarrativeNode[] = rawNodes.map((raw, idx) => {
    const o = raw as Record<string, unknown>;
    const id = readStr(o, ['id', 'key']) || `node_${idx + 1}`;
    const speaker = readStr(o, ['speaker', 'character', 'actor', 'npc', 'title']);
    const text = readStr(o, ['text', 'line', 'body', 'prompt', 'description']);
    const next = readStr(o, ['next', 'target', 'goto', 'to']) || null;
    const end = Boolean(o.end || o.terminal || o.is_end);
    const condition = readStr(o, ['condition', 'requires', 'if']) || undefined;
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
        text: readStr(c, ['text', 'label', 'prompt', 'option']) || '(continue)',
        next: readStr(c, ['next', 'target', 'goto', 'to']) || null,
        condition: readStr(c, ['condition', 'requires', 'if']) || undefined,
        effects: readEffects(c),
      }));

    return { id, speaker, text, next, end, condition, effects, choices, rawIndex: idx };
  });

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const explicitStart = rootObj ? readStr(rootObj, ['start', 'start_id', 'entry', 'root']) : '';
  const startId = explicitStart && nodeMap.has(explicitStart) ? explicitStart : nodes[0].id;

  // Reachability + layered BFS layout
  const depth = new Map<string, number>();
  const queue: string[] = [startId];
  depth.set(startId, 0);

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
      const f = parseConditionFlagName(n.condition);
      if (f) condFlags.add(f);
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
        const f = parseConditionFlagName(c.condition);
        if (f) condFlags.add(f);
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

  // Assign orphan column after max reachable depth
  const maxDepth = Math.max(0, ...Array.from(depth.values()));
  const byCol = new Map<number, NarrativeNode[]>();
  for (const n of nodes) {
    const col = depth.has(n.id) ? depth.get(n.id)! : maxDepth + 1;
    if (!byCol.has(col)) byCol.set(col, []);
    byCol.get(col)!.push(n);
  }

  const colWidth = 240;
  const rowHeight = 112;
  const layout: Record<string, NarrativeLayoutNode> = {};
  let maxRows = 1;

  for (const [col, list] of byCol.entries()) {
    maxRows = Math.max(maxRows, list.length);
    list.forEach((n, row) => {
      layout[n.id] = {
        id: n.id,
        col,
        row,
        x: 36 + col * colWidth,
        y: 36 + row * rowHeight,
      };
    });
  }

  const allCols = byCol.size > 0 ? Math.max(...Array.from(byCol.keys())) + 1 : 1;
  const title = (rootObj && readStr(rootObj, ['title', 'name', 'id'])) || fileRel.replace(/\.[^.]+$/, '');
  const id = (rootObj && readStr(rootObj, ['id'])) || fileRel;

  return {
    id,
    title,
    startId,
    containerKey,
    nodes,
    issues,
    allFlags: Array.from(new Set([...setFlags, ...condFlags])).sort(),
    layout,
    bounds: {
      width: Math.max(520, 72 + allCols * colWidth),
      height: Math.max(320, 72 + maxRows * rowHeight),
    },
  };
}
