/**
 * Pure presentation-layer shaping, JSON path selection/patching, and Markdown
 * section-slicing helpers for the bundled Mise Maker MCP server.
 *
 * All shaping stays strictly in the MCP response layer so Sidecar HTTP APIs
 * and the Studio Web UI remain untouched.
 */

export function compactJson(obj: unknown): string {
  return JSON.stringify(obj);
}

/**
 * Shallow-only envelope pruner: drops undefined, null, empty strings, empty
 * arrays, and empty plain objects on top-level keys of a response object
 * (unless explicitly listed in `keep`).
 *
 * NEVER recurses into nested payloads so real game data (e.g. `enemies: []`,
 * `note: ""`, `target: null`) is never silently stripped.
 */
export function pruneShallow<T extends Record<string, unknown>>(
  obj: T,
  keep?: ReadonlySet<string>
): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (keep?.has(k)) {
      out[k] = v;
      continue;
    }
    if (v === null || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (
      typeof v === 'object' &&
      !Array.isArray(v) &&
      Object.getPrototypeOf(v) === Object.prototype &&
      Object.keys(v as Record<string, unknown>).length === 0
    ) {
      continue;
    }
    out[k] = v;
  }
  return out as Partial<T>;
}

/**
 * Keep only non-zero numeric (or truthy boolean) counts.
 */
export function nonZeroCounts(
  counts: Record<string, number | boolean | undefined>
): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {};
  for (const [k, v] of Object.entries(counts)) {
    if (typeof v === 'number' && v !== 0) {
      out[k] = v;
    } else if (typeof v === 'boolean' && v) {
      out[k] = true;
    }
  }
  return out;
}

export function capList<T>(
  list: T[],
  limit: number
): { items: T[]; total: number; truncated: boolean } {
  const safeLimit = Math.max(0, Math.floor(limit));
  if (list.length <= safeLimit) {
    return { items: list, total: list.length, truncated: false };
  }
  return {
    items: list.slice(0, safeLimit),
    total: list.length,
    truncated: true,
  };
}

/**
 * Caps noisy command output (stdout/stderr) while keeping the tail lines where
 * compilers, test runners, and parity reports place their failure summaries.
 */
export function capTextTail(
  raw: string,
  maxBytes = 4096,
  maxLines = 80
): { text: string; truncated: boolean; totalLines: number; totalBytes: number } {
  const text = raw || '';
  const totalBytes = Buffer.byteLength(text, 'utf8');
  if (!text) {
    return { text: '', truncated: false, totalLines: 0, totalBytes: 0 };
  }
  const lines = text.split(/\r?\n/);
  const totalLines = lines.length;
  if (totalLines <= maxLines && totalBytes <= maxBytes) {
    return { text, truncated: false, totalLines, totalBytes };
  }

  // Keep a small head (first 12 lines) + tail so initial error causes and final summaries both survive
  let sliced = text;
  if (totalLines > maxLines) {
    const headCount = Math.min(12, Math.floor(maxLines / 4));
    const tailCount = Math.max(1, maxLines - headCount);
    const omittedCount = totalLines - headCount - tailCount;
    sliced = [
      ...lines.slice(0, headCount),
      `... [${omittedCount} lines omitted] ...`,
      ...lines.slice(-tailCount),
    ].join('\n');
  }

  if (Buffer.byteLength(sliced, 'utf8') > maxBytes) {
    const headBudget = Math.floor(maxBytes * 0.25);
    const tailBudget = Math.max(256, maxBytes - headBudget - 40);
    const headPart = sliced.slice(0, headBudget);
    const tailPart = sliced.slice(-tailBudget);
    sliced = `${headPart}\n... [truncated] ...\n${tailPart}`;
  }

  return { text: sliced, truncated: true, totalLines, totalBytes };
}

// =============================================================================
// Safe JSON Path Selection & Patching (`game_data` read `select` & `patch`)
// =============================================================================

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type PathSegment = string | number;

/**
 * Parses dot/bracket paths such as:
 *   - `enemies[3].hp`
 *   - `objects[0].position[1]`
 *   - `items["weapons.sword"].damage`
 *   - `rooms['boss_room'].spawns[2]`
 */
export function parseDataPath(pathExpr: string): PathSegment[] {
  const raw = String(pathExpr || '').trim();
  if (!raw) throw new Error('Data path must not be empty');
  const segments: PathSegment[] = [];
  let i = 0;

  while (i < raw.length) {
    if (raw[i] === '.') {
      i++;
      if (i >= raw.length) throw new Error(`Invalid trailing dot in path '${pathExpr}'`);
    }

    if (raw[i] === '[') {
      i++;
      if (i >= raw.length) throw new Error(`Unclosed '[' in path '${pathExpr}'`);
      if (raw[i] === '"' || raw[i] === "'") {
        const quote = raw[i++];
        let key = '';
        while (i < raw.length && raw[i] !== quote) {
          if (raw[i] === '\\' && i + 1 < raw.length) {
            i++;
          }
          key += raw[i++];
        }
        if (raw[i] !== quote) throw new Error(`Unterminated string key in path '${pathExpr}'`);
        i++; // closing quote
        if (raw[i] !== ']') throw new Error(`Expected ']' after key in path '${pathExpr}'`);
        i++; // closing bracket
        if (FORBIDDEN_PATH_KEYS.has(key)) {
          throw new Error(`Forbidden path segment '${key}'`);
        }
        segments.push(key);
      } else {
        const close = raw.indexOf(']', i);
        if (close === -1) throw new Error(`Unclosed '[' in path '${pathExpr}'`);
        const inner = raw.slice(i, close).trim();
        i = close + 1;
        if (/^-?\d+$/.test(inner)) {
          segments.push(Number(inner));
        } else if (inner.length > 0) {
          if (FORBIDDEN_PATH_KEYS.has(inner)) {
            throw new Error(`Forbidden path segment '${inner}'`);
          }
          segments.push(inner);
        } else {
          throw new Error(`Empty bracket segment in path '${pathExpr}'`);
        }
      }
    } else {
      let start = i;
      while (i < raw.length && raw[i] !== '.' && raw[i] !== '[') {
        i++;
      }
      const key = raw.slice(start, i);
      if (!key) throw new Error(`Empty path segment in path '${pathExpr}'`);
      if (FORBIDDEN_PATH_KEYS.has(key)) {
        throw new Error(`Forbidden path segment '${key}'`);
      }
      segments.push(key);
    }
  }

  return segments;
}

export function selectPath(root: unknown, pathExpr: string): { found: boolean; value: unknown } {
  const segments = parseDataPath(pathExpr);
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return { found: false, value: undefined };
    }
    if (Array.isArray(cur)) {
      const idx = typeof seg === 'number' ? (seg < 0 ? cur.length + seg : seg) : Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) {
        return { found: false, value: undefined };
      }
      cur = cur[idx];
    } else {
      const rec = cur as Record<string, unknown>;
      const key = String(seg);
      if (!Object.prototype.hasOwnProperty.call(rec, key)) {
        return { found: false, value: undefined };
      }
      cur = rec[key];
    }
  }
  return { found: true, value: cur };
}

export interface DataPatchOp {
  path: string;
  value?: unknown;
  delete?: boolean;
}

/**
 * Applies structured set/delete patch operations on a cloned JSON value.
 */
export function applyJsonPatches(root: unknown, ops: DataPatchOp[]): unknown {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new Error('patch requires a non-empty ops[] array');
  }
  if (ops.length > 50) {
    throw new Error('patch accepts at most 50 operations per call');
  }
  const cloned = structuredClone(root);

  for (const op of ops) {
    if (!op || typeof op !== 'object' || typeof op.path !== 'string' || !op.path.trim()) {
      throw new Error('Each patch op must include a non-empty string `path`');
    }
    const segments = parseDataPath(op.path);
    if (segments.length === 0) {
      throw new Error('Patch path cannot be empty');
    }

    let cur: unknown = cloned;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      if (cur === null || cur === undefined || typeof cur !== 'object') {
        throw new Error(`Path '${op.path}' failed: parent at '${String(seg)}' is not an object or array`);
      }
      if (Array.isArray(cur)) {
        const idx = typeof seg === 'number' ? (seg < 0 ? cur.length + seg : seg) : Number(seg);
        if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) {
          throw new Error(`Path '${op.path}' failed: array index ${String(seg)} out of bounds (length ${cur.length})`);
        }
        cur = cur[idx];
      } else {
        const rec = cur as Record<string, unknown>;
        const key = String(seg);
        if (!Object.prototype.hasOwnProperty.call(rec, key)) {
          throw new Error(`Path '${op.path}' failed: missing intermediate key '${key}'`);
        }
        cur = rec[key];
      }
    }

    const last = segments[segments.length - 1];
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      throw new Error(`Path '${op.path}' failed: target parent is not an object or array`);
    }

    if (op.delete === true) {
      if (Array.isArray(cur)) {
        const idx = typeof last === 'number' ? (last < 0 ? cur.length + last : last) : Number(last);
        if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) {
          throw new Error(`Delete path '${op.path}' failed: array index ${String(last)} out of bounds`);
        }
        cur.splice(idx, 1);
      } else {
        const rec = cur as Record<string, unknown>;
        delete rec[String(last)];
      }
    } else {
      if (!('value' in op)) {
        throw new Error(`Patch op for '${op.path}' must specify \`value\` or \`delete: true\``);
      }
      if (Array.isArray(cur)) {
        const idx = typeof last === 'number' ? (last < 0 ? cur.length + last : last) : Number(last);
        if (!Number.isInteger(idx) || idx < 0 || idx > cur.length) {
          throw new Error(`Set path '${op.path}' failed: array index ${String(last)} out of bounds (length ${cur.length})`);
        }
        cur[idx] = op.value;
      } else {
        const rec = cur as Record<string, unknown>;
        rec[String(last)] = op.value;
      }
    }
  }

  return cloned;
}

// =============================================================================
// Markdown Heading Index & Section Slicing (`mise-maker://docs/<file>#<slug>`)
// =============================================================================

export interface MarkdownSectionEntry {
  slug: string;
  level: number;
  title: string;
  approxTokens: number;
}

/**
 * GitHub Flavored Markdown heading slugger (mirrors `docsSync.test.ts`).
 */
export function githubHeadingSlug(rawHeading: string): string {
  const cleaned = rawHeading
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/(?<!\w)\*([^*]+)\*(?!\w)/g, '$1')
    .trim()
    .toLowerCase();
  return cleaned.replace(/[^\p{L}\p{N}\s_-]+/gu, '').replace(/\s+/g, '-');
}

interface ParsedSection {
  slug: string;
  level: number;
  title: string;
  startLine: number;
  endLine: number; // exclusive
}

function parseMarkdownSections(markdown: string): { lines: string[]; sections: ParsedSection[] } {
  const lines = markdown.split(/\r?\n/);
  const headings: Array<{ slug: string; level: number; title: string; lineIdx: number }> = [];
  const counts = new Map<string, number>();

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        inFence = false;
        continue;
      }
    }
    if (inFence) continue;

    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (!m) continue;
    const level = m[1].length;
    const title = m[2].trim();
    const base = githubHeadingSlug(title);
    if (!base) continue;
    const seen = counts.get(base) || 0;
    counts.set(base, seen + 1);
    const slug = seen === 0 ? base : `${base}-${seen}`;
    headings.push({ slug, level, title, lineIdx: i });
  }

  const sections: ParsedSection[] = headings.map((h, idx) => {
    let endLine = lines.length;
    for (let j = idx + 1; j < headings.length; j++) {
      if (headings[j].level <= h.level) {
        endLine = headings[j].lineIdx;
        break;
      }
    }
    return {
      slug: h.slug,
      level: h.level,
      title: h.title,
      startLine: h.lineIdx,
      endLine,
    };
  });

  return { lines, sections };
}

export function indexMarkdownSections(markdown: string): MarkdownSectionEntry[] {
  const { lines, sections } = parseMarkdownSections(markdown);
  return sections
    .filter((s) => s.level >= 2 && s.level <= 3)
    .map((s) => {
      const slice = lines.slice(s.startLine, s.endLine).join('\n');
      return {
        slug: s.slug,
        level: s.level,
        title: s.title,
        approxTokens: Math.max(1, Math.ceil(slice.length / 4)),
      };
    });
}

export function extractMarkdownSection(markdown: string, rawSlug: string): string | null {
  const target = rawSlug.trim().toLowerCase().replace(/^#/, '');
  if (!target) return null;
  const { lines, sections } = parseMarkdownSections(markdown);
  const found =
    sections.find((s) => s.slug === target) ||
    sections.find((s) => s.slug.startsWith(target));
  if (!found) return null;
  return lines.slice(found.startLine, found.endLine).join('\n').trim() + '\n';
}
