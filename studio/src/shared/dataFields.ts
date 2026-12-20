import type { AssetModality } from './types.ts';

export type DataFieldPath = Array<string | number>;

export type DataFieldWidget =
  | 'color'
  | 'asset'
  | 'ref'
  | 'enum'
  | 'tags'
  | 'range'
  | 'vec'
  | 'text'
  | 'multiline'
  | 'number'
  | 'boolean';

export interface DataFieldOptionInput {
  value: string;
  label?: string;
  detail?: string;
}

export interface DataFieldRule {
  widget: DataFieldWidget;
  label?: string;
  description?: string;
  /** Enum or tag options */
  options?: Array<string | DataFieldOptionInput>;
  allowCustom?: boolean;
  /** Cross-file or "$self" reference lookup */
  source?: string;
  /** Dot/bracket path inside source document pointing to an array of records (or "" for root array) */
  path?: string;
  /** Record property used as the stored field value (defaults to "id", fallback "name") */
  valueKey?: string;
  /** Record property displayed in the dropdown (defaults to "name", fallback valueKey) */
  labelKey?: string;
  /** Optional secondary badge/meta shown alongside the label */
  detailKey?: string;
  /** Exact-match filter predicates on target records (e.g. { droppable: true }) */
  filter?: Record<string, unknown>;
  /** Allow clearing/selecting an empty value */
  allowEmpty?: boolean;
  /** Asset filtering hints */
  modality?: AssetModality;
  prefix?: string;
  extensions?: string[];
  /** Numeric range / unit hints */
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** Prevent accidental edits */
  readOnly?: boolean;
}

export interface DataFieldsConfig {
  version?: number;
  /** Map of data-relative file globs (e.g. "scenes/*.json") -> field path patterns (e.g. "objects[*].loot") -> rule */
  files: Record<string, Record<string, DataFieldRule>>;
}

export interface ResolvedFieldOption {
  value: string;
  label: string;
  detail?: string;
}

export interface DataFieldAssetEntry {
  rel: string;
  modality: AssetModality;
  ext: string;
}

export interface DataFieldContextPayload {
  fileRel: string;
  hasConfig: boolean;
  configSource?: string | null;
  warning?: string | null;
  /** Field path pattern -> rule matched for this file */
  rules: Record<string, DataFieldRule>;
  /** Field path pattern -> server-resolved options for cross-file `source` rules */
  resolvedOptions: Record<string, ResolvedFieldOption[]>;
  /** Scanned project assets available for asset pickers & existence checks */
  assets: DataFieldAssetEntry[];
}

export interface ResolvedFieldDescriptor {
  widget: DataFieldWidget;
  source: 'schema' | 'inferred';
  rulePattern?: string;
  rule?: DataFieldRule;
  label?: string;
  description?: string;
  options: ResolvedFieldOption[];
  allowCustom: boolean;
  allowEmpty: boolean;
  /** Asset filtering metadata */
  assetModality?: AssetModality;
  assetPrefix?: string;
  assetExtensions?: string[];
  /** Numeric range / unit hints */
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  unitTooltip?: string;
  /** Human-readable drift hint when live values exceed configured data-fields.json bounds/enums */
  schemaDrift?: string;
  /** Identity lock (true for `id` keys unless overridden) */
  protectedIdentity?: boolean;
  readOnly?: boolean;
  /** Color storage format when widget === 'color' */
  colorFormat?: 'hex' | 'rgb-normalized' | 'rgb-255';
  /** Vector axis labels when widget === 'vec' */
  vecLabels?: string[];
}

export function normalizeDataRelPath(rel: string): string {
  return rel
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/^data\//, '');
}

export function normalizeAssetRelPath(rel: string): string {
  return rel
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/^assets\//, '');
}

/**
 * Matches a data-relative file path (e.g. "scenes/courtyard.json") against a glob
 * pattern (e.g. "scenes/*.json", "data/scenes/*.json", "**\/*.json", "*").
 */
function matchGlobLinear(text: string, pattern: string): boolean {
  let ti = 0;
  let pi = 0;
  let starPi = -1;
  let starTi = -1;
  while (ti < text.length) {
    if (pi < pattern.length && pattern[pi] === '*') {
      starPi = pi++;
      starTi = ti;
    } else if (pi < pattern.length && (pattern[pi] === '?' || pattern[pi] === text[ti])) {
      ti++;
      pi++;
    } else if (starPi !== -1) {
      pi = starPi + 1;
      ti = ++starTi;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern[pi] === '*') pi++;
  return pi === pattern.length;
}

export function matchesFileGlob(fileRel: string, globPattern: string): boolean {
  const normFile = normalizeDataRelPath(fileRel);
  const normGlob = normalizeDataRelPath(globPattern);
  if (!normFile || !normGlob) return false;
  if (normGlob === '*' || normGlob === '**' || normGlob === '**/*') return true;
  if (normFile === normGlob) return true;

  // Segment-aware DP glob matcher: guaranteed O(F * P) worst-case time (zero ReDoS backtracking).
  const pSegs = normGlob.replace(/(?:\*\*\/)+/g, '**/').split('/');
  const fSegs = normFile.split('/');
  const memo = new Int8Array((pSegs.length + 1) * (fSegs.length + 1));
  const stride = fSegs.length + 1;
  const matchSegs = (pi: number, fi: number): boolean => {
    const idx = pi * stride + fi;
    if (memo[idx] !== 0) return memo[idx] === 1;
    let ok = false;
    if (pi === pSegs.length) {
      ok = fi === fSegs.length;
    } else if (pSegs[pi] === '**') {
      ok = matchSegs(pi + 1, fi) || (fi < fSegs.length && matchSegs(pi, fi + 1));
    } else if (fi < fSegs.length && matchGlobLinear(fSegs[fi], pSegs[pi].replace(/\*+/g, '*'))) {
      ok = matchSegs(pi + 1, fi + 1);
    }
    memo[idx] = ok ? 1 : -1;
    return ok;
  };
  return matchSegs(0, 0);
}

/**
 * Parses a field path pattern such as:
 *   "objects[*].loot" -> ['objects', '*', 'loot']
 *   "nodes[*].choices[*].next" -> ['nodes', '*', 'choices', '*', 'next']
 *   "[*].icon" -> ['*', 'icon']
 *   "player_move_speed" -> ['player_move_speed']
 */
export function parseFieldPathPattern(pattern: string): string[] {
  const clean = pattern.trim().replace(/^\$\.?/, '');
  if (!clean) return [];
  const tokens: string[] = [];
  const rawParts = clean.split('.');
  for (const part of rawParts) {
    if (!part) continue;
    const bracketRe = /([^\[\]]+)|\[([^\]]+)\]/g;
    let match: RegExpExecArray | null;
    while ((match = bracketRe.exec(part)) !== null) {
      if (match[1]) tokens.push(match[1]);
      else if (match[2]) tokens.push(match[2]);
    }
  }
  return tokens;
}

/**
 * Matches a concrete JSON path (e.g. ['objects', 2, 'loot']) against a pattern
 * (e.g. "objects[*].loot", "**.color", "*.loot").
 */
export function matchesFieldPath(path: DataFieldPath, pattern: string): boolean {
  const segs = parseFieldPathPattern(pattern);
  if (segs.length === 0) return false;

  const stride = segs.length + 1;
  const memo = new Int8Array((path.length + 1) * stride);
  const matchRec = (pi: number, si: number): boolean => {
    const idx = pi * stride + si;
    if (memo[idx] !== 0) return memo[idx] === 1;
    let ok = false;
    if (si === segs.length) {
      ok = pi === path.length;
    } else {
      const token = segs[si];
      if (token === '**') {
        ok = matchRec(pi, si + 1) || (pi < path.length && matchRec(pi + 1, si));
      } else if (pi < path.length) {
        const pathSeg = String(path[pi]);
        if (token === '*') {
          ok = matchRec(pi + 1, si + 1);
        } else if (token.includes('*')) {
          ok = matchGlobLinear(pathSeg, token.replace(/\*+/g, '*')) && matchRec(pi + 1, si + 1);
        } else {
          ok = token === pathSeg && matchRec(pi + 1, si + 1);
        }
      }
    }
    memo[idx] = ok ? 1 : -1;
    return ok;
  };

  return matchRec(0, 0);
}

/**
 * Computes a specificity score for a field pattern so more exact rules beat wildcards.
 */
function patternSpecificity(pattern: string): number {
  const segs = parseFieldPathPattern(pattern);
  let score = segs.length * 10;
  for (const s of segs) {
    if (s === '**') score -= 8;
    else if (s === '*') score -= 3;
    else if (s.includes('*')) score -= 2;
    else score += 5;
  }
  return score;
}

export function findMatchingRule(
  path: DataFieldPath,
  rules: Record<string, DataFieldRule> | undefined
): { pattern: string; rule: DataFieldRule } | null {
  if (!rules) return null;
  let best: { pattern: string; rule: DataFieldRule; score: number } | null = null;
  for (const [pattern, rule] of Object.entries(rules)) {
    if (!rule || typeof rule !== 'object' || !rule.widget) continue;
    if (!matchesFieldPath(path, pattern)) continue;
    const score = patternSpecificity(pattern);
    if (!best || score >= best.score) {
      best = { pattern, rule, score };
    }
  }
  return best ? { pattern: best.pattern, rule: best.rule } : null;
}

export function normalizeStaticOptions(
  options: DataFieldRule['options'] | undefined
): ResolvedFieldOption[] {
  if (!Array.isArray(options)) return [];
  const out: ResolvedFieldOption[] = [];
  const seen = new Set<string>();
  for (const item of options) {
    if (typeof item === 'string') {
      if (!seen.has(item)) {
        seen.add(item);
        out.push({ value: item, label: item });
      }
    } else if (item && typeof item === 'object' && typeof item.value === 'string') {
      if (!seen.has(item.value)) {
        seen.add(item.value);
        out.push({
          value: item.value,
          label: item.label || item.value,
          detail: item.detail,
        });
      }
    }
  }
  return out;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Extracts dropdown options from a parsed document (either cross-file or `$self`)
 * using `rule.path`, `rule.valueKey`, `rule.labelKey`, `rule.detailKey`, and `rule.filter`.
 */
export function extractOptionsFromData(
  docData: unknown,
  rule: Pick<DataFieldRule, 'path' | 'valueKey' | 'labelKey' | 'detailKey' | 'filter'>
): ResolvedFieldOption[] {
  if (docData == null) return [];

  let target: unknown = docData;
  const pathStr = (rule.path || '').trim();
  if (pathStr) {
    const segs = parseFieldPathPattern(pathStr);
    const collect = (cur: unknown, idx: number): unknown[] => {
      if (cur == null) return [];
      if (idx >= segs.length) return Array.isArray(cur) ? cur : [cur];
      const seg = segs[idx];
      if (seg === '*') {
        if (Array.isArray(cur)) return cur.flatMap((el) => collect(el, idx + 1));
        if (isPlainRecord(cur)) return Object.values(cur).flatMap((el) => collect(el, idx + 1));
        return [];
      }
      if (Array.isArray(cur)) {
        const n = Number(seg);
        return Number.isInteger(n) ? collect(cur[n], idx + 1) : cur.flatMap((el) => collect(el, idx));
      }
      if (isPlainRecord(cur)) {
        return collect(cur[seg], idx + 1);
      }
      return [];
    };
    target = collect(docData, 0);
  }

  const records = Array.isArray(target) ? target : isPlainRecord(target) ? Object.values(target) : [];
  const out: ResolvedFieldOption[] = [];
  const seen = new Set<string>();

  for (const rec of records) {
    if (typeof rec === 'string') {
      if (rec && !seen.has(rec)) {
        seen.add(rec);
        out.push({ value: rec, label: rec });
      }
      continue;
    }
    if (!isPlainRecord(rec)) continue;

    if (rule.filter && isPlainRecord(rule.filter)) {
      let matches = true;
      for (const [fk, fv] of Object.entries(rule.filter)) {
        if (rec[fk] !== fv) {
          matches = false;
          break;
        }
      }
      if (!matches) continue;
    }

    const valRaw = rule.valueKey
      ? rec[rule.valueKey]
      : rec.id !== undefined
        ? rec.id
        : rec.name;
    if (valRaw === undefined || valRaw === null) continue;
    const value = String(valRaw).trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);

    const lblRaw = rule.labelKey
      ? rec[rule.labelKey]
      : rec.name !== undefined
        ? rec.name
        : rec.label !== undefined
          ? rec.label
          : value;
    const label = lblRaw !== undefined && lblRaw !== null && String(lblRaw).trim() ? String(lblRaw).trim() : value;

    const detailRaw = rule.detailKey ? rec[rule.detailKey] : undefined;
    const detail =
      detailRaw !== undefined && detailRaw !== null && String(detailRaw).trim()
        ? String(detailRaw).trim()
        : undefined;

    out.push({ value, label, detail });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Color utilities
// ---------------------------------------------------------------------------

export function isColorKeyName(key: string): boolean {
  return /(^|_|-)(color|tint|emissive|albedo|specular|bg|background|fill|stroke|glow)$/i.test(key) ||
    /color|tint|emissive/i.test(key);
}

export function isHexColorString(value: string): boolean {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value.trim());
}

export function expandHexColor(hex: string): string {
  const clean = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
    const r = clean[1];
    const g = clean[2];
    const b = clean[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return '#ffffff';
}

export function rgbTupleToHex(arr: number[]): string {
  const normalized = arr.every((n) => n >= 0 && n <= 1.01);
  const toByte = (v: number) => {
    const scaled = normalized
      ? Math.round(Math.max(0, Math.min(1, v)) * 255)
      : Math.round(Math.max(0, Math.min(255, v)));
    return scaled.toString(16).padStart(2, '0');
  };
  return `#${toByte(arr[0] ?? 0)}${toByte(arr[1] ?? 0)}${toByte(arr[2] ?? 0)}`;
}

export function hexToRgbTuple(hex: string, normalized: boolean): [number, number, number] {
  const clean = expandHexColor(hex).slice(1);
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  if (normalized) {
    return [
      Math.round((r / 255) * 100) / 100,
      Math.round((g / 255) * 100) / 100,
      Math.round((b / 255) * 100) / 100,
    ];
  }
  return [r, g, b];
}

// ---------------------------------------------------------------------------
// Asset & unit heuristics (Layer 1)
// ---------------------------------------------------------------------------

const VISUAL_EXT_RE = /\.(png|jpg|jpeg|webp|gif|svg)$/i;
const AUDIO_EXT_RE = /\.(ogg|wav|mp3|flac)$/i;
const MODEL_EXT_RE = /\.(glb|gltf|fbx|obj)$/i;
const ANY_ASSET_EXT_RE = /\.(png|jpg|jpeg|webp|gif|svg|glb|gltf|fbx|obj|ogg|wav|mp3|flac)$/i;
/** Engine-internal non-media files (Unity ScriptableObjects/Prefabs, Godot scenes, scripts) that should not trigger missing-media warnings */
const NON_MEDIA_ENGINE_EXT_RE = /\.(asset|prefab|unity|mat|shader|anim|controller|scene|tscn|tres|cs|gd|rs|ts|js|json|ron|toml|yaml|yml)$/i;

export function looksLikeAssetPathString(s: string): boolean {
  return ANY_ASSET_EXT_RE.test(s.trim());
}

export function isNonMediaEnginePathString(s: string): boolean {
  return NON_MEDIA_ENGINE_EXT_RE.test(s.trim());
}

export function inferAssetModality(key: string, value: unknown): AssetModality | undefined {
  const str = typeof value === 'string' ? value.trim() : '';
  if (str) {
    if (VISUAL_EXT_RE.test(str)) return 'visual';
    if (AUDIO_EXT_RE.test(str)) return 'audio';
    if (MODEL_EXT_RE.test(str)) return 'model';
  }
  const k = key.toLowerCase();
  if (/(sfx|audio|sound|music|bgm|voice|clip)/.test(k)) return 'audio';
  if (/(model|mesh|glb|gltf)/.test(k)) return 'model';
  if (/(icon|sprite|texture|portrait|sheet|image|thumb|avatar|tileset)/.test(k)) return 'visual';
  return undefined;
}

function isAssetKeyName(key: string): boolean {
  const k = key.toLowerCase();
  return (
    /^(asset|icon|sprite|sprite_sheet|texture|floor_texture|wall_texture|model|mesh|audio|sfx|sound|music|portrait)$/.test(
      k
    ) || /(_asset|_icon|_sprite|_sheet|_texture|_model|_mesh|_audio|_sfx|_sound|_portrait)$/.test(k) ||
    /^(sfx_|audio_|sprite_|texture_|model_)/.test(k)
  );
}

export function inferUnitForNumberKey(
  key: string,
  value: number
): { unit?: string; tooltip?: string; autoRange?: { min: number; max: number; step: number } } {
  const k = key.toLowerCase();
  if (/_px$|pixels?$/.test(k)) return { unit: 'px' };
  if (/_deg$|_degrees?$|angle/.test(k)) return { unit: '°' };
  if (/_frames?$/.test(k)) {
    const ms = Math.round((value / 60) * 1000);
    return { unit: 'f', tooltip: `${value} frames (~${ms}ms @ 60fps)` };
  }
  if (/_ms$|millis/.test(k)) return { unit: 'ms' };
  if (/_per_sec$|_per_second$/.test(k)) return { unit: '/s' };
  if (/_sec$|_seconds?$/.test(k)) return { unit: 's' };
  if (/_hz$|frequency/.test(k)) return { unit: 'Hz' };
  if (/_pct$|_percent$/.test(k)) return { unit: '%' };

  if (
    /(alpha|opacity|volume|chance|probability|air_control|friction|restitution|damping|roughness|metalness)$/.test(k) &&
    value >= 0 &&
    value <= 1
  ) {
    return { autoRange: { min: 0, max: 1, step: 0.01 } };
  }
  return {};
}

export function smartNumberStep(num: number, keyName = ''): number {
  const k = keyName.toLowerCase();
  if (/rotat|angle|deg/.test(k)) return 5;
  if (/scale/.test(k)) return 0.1;
  if (!Number.isFinite(num)) return 1;
  if (Number.isInteger(num)) return 1;
  const abs = Math.abs(num);
  if (abs < 0.2) return 0.01;
  if (abs < 5) return 0.05;
  return 0.1;
}

const NON_ENUM_KEYS = new Set([
  'id',
  'name',
  'label',
  'title',
  'description',
  'desc',
  'text',
  'note',
  'notes',
  'summary',
  'path',
  'file',
  'url',
  'asset',
  'icon',
  'texture',
  'sprite',
  'sprite_sheet',
  'color',
  'tint',
  'loot',
]);

function collectSiblingStringOptions(
  keyName: string,
  siblingRecords: Array<Record<string, unknown>> | undefined
): ResolvedFieldOption[] {
  if (!siblingRecords || siblingRecords.length < 2) return [];
  if (NON_ENUM_KEYS.has(keyName.toLowerCase())) return [];
  const counts = new Map<string, number>();
  for (const rec of siblingRecords) {
    const v = rec?.[keyName];
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (!trimmed || trimmed.length > 40 || trimmed.includes('\n')) continue;
    if (isHexColorString(trimmed) || looksLikeAssetPathString(trimmed)) return [];
    counts.set(trimmed, (counts.get(trimmed) || 0) + 1);
  }
  if (counts.size < 2 || counts.size > 20) return [];
  return [...counts.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map((v) => ({ value: v, label: v }));
}

function collectSiblingTagOptions(
  keyName: string,
  siblingRecords: Array<Record<string, unknown>> | undefined
): ResolvedFieldOption[] {
  if (!siblingRecords || siblingRecords.length === 0) return [];
  const seen = new Set<string>();
  for (const rec of siblingRecords) {
    const arr = rec?.[keyName];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) seen.add(item.trim());
    }
  }
  return [...seen].sort((a, b) => a.localeCompare(b)).map((v) => ({ value: v, label: v }));
}

export function filterAssetsForField(
  assets: DataFieldAssetEntry[],
  descriptor: Pick<ResolvedFieldDescriptor, 'assetModality' | 'assetPrefix' | 'assetExtensions'>
): DataFieldAssetEntry[] {
  return assets.filter((a) => {
    if (descriptor.assetModality && a.modality !== descriptor.assetModality) return false;
    if (descriptor.assetPrefix) {
      const pref = normalizeAssetRelPath(descriptor.assetPrefix);
      if (!a.rel.startsWith(pref)) return false;
    }
    if (descriptor.assetExtensions && descriptor.assetExtensions.length > 0) {
      const lowerRel = a.rel.toLowerCase();
      const matched = descriptor.assetExtensions.some((ext) => {
        const normExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
        return lowerRel.endsWith(normExt);
      });
      if (!matched) return false;
    }
    return true;
  });
}

export interface ResolveFieldInput {
  keyName: string;
  path: DataFieldPath;
  value: unknown;
  fieldContext?: DataFieldContextPayload | null;
  draftData?: unknown;
  siblingRecords?: Array<Record<string, unknown>>;
}

/**
 * Resolves the effective smart widget descriptor for any field by combining:
 *   Layer 2 (explicit `.mise-maker/data-fields.json` / `studio.config.json#dataFields` rule)
 *   → Layer 1 (zero-config value + key + sibling inference)
 *   → Standard primitive fallback.
 */
export function resolveFieldDescriptor(input: ResolveFieldInput): ResolvedFieldDescriptor {
  const { keyName, path, value, fieldContext, draftData, siblingRecords } = input;
  const matched = findMatchingRule(path, fieldContext?.rules);

  if (matched) {
    const { pattern, rule } = matched;
    const isSelfRef = rule.source === '$self';
    let options: ResolvedFieldOption[] = [];

    if (rule.source) {
      if (isSelfRef) {
        options = extractOptionsFromData(draftData, rule);
      } else {
        options = fieldContext?.resolvedOptions?.[pattern] || [];
      }
    } else if (rule.options) {
      options = normalizeStaticOptions(rule.options);
    } else if (rule.widget === 'tags') {
      options = collectSiblingTagOptions(keyName, siblingRecords);
    }

    const colorFormat: ResolvedFieldDescriptor['colorFormat'] =
      rule.widget === 'color'
        ? Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number')
          ? value.every((n) => n >= 0 && n <= 1.01)
            ? 'rgb-normalized'
            : 'rgb-255'
          : 'hex'
        : undefined;

    const unitInfo = typeof value === 'number' ? inferUnitForNumberKey(keyName, value) : {};
    const effectiveUnit = rule.unit ?? unitInfo.unit;
    const unitTooltip =
      effectiveUnit === 'f' && typeof value === 'number'
        ? `${value} frames (~${Math.round((value / 60) * 1000)}ms @ 60fps)`
        : unitInfo.tooltip;

    let effectiveMin = rule.min;
    let effectiveMax = rule.max;
    let schemaDrift: string | undefined;

    if (rule.widget === 'range' && (typeof rule.min === 'number' || typeof rule.max === 'number')) {
      const observedNums: number[] = [];
      if (typeof value === 'number' && Number.isFinite(value)) observedNums.push(value);
      if (Array.isArray(siblingRecords)) {
        for (const rec of siblingRecords) {
          const sv = rec?.[keyName];
          if (typeof sv === 'number' && Number.isFinite(sv)) observedNums.push(sv);
        }
      }
      if (observedNums.length > 0) {
        const obsMin = Math.min(...observedNums);
        const obsMax = Math.max(...observedNums);
        const driftParts: string[] = [];
        if (typeof rule.max === 'number' && obsMax > rule.max) {
          effectiveMax = obsMax;
          driftParts.push(`max auto-expanded to ${obsMax} (rule max: ${rule.max})`);
        }
        if (typeof rule.min === 'number' && obsMin < rule.min) {
          effectiveMin = obsMin;
          driftParts.push(`min auto-expanded to ${obsMin} (rule min: ${rule.min})`);
        }
        if (driftParts.length > 0) {
          schemaDrift = driftParts.join('; ');
        }
      }
    }

    if (rule.widget === 'enum' && !rule.source && Array.isArray(rule.options)) {
      const existingValues = new Set(options.map((o) => o.value));
      const unlisted: string[] = [];
      const addIfUnlisted = (candidate: unknown) => {
        if (typeof candidate !== 'string') return;
        const clean = candidate.trim();
        if (!clean || existingValues.has(clean)) return;
        existingValues.add(clean);
        unlisted.push(clean);
      };
      addIfUnlisted(value);
      if (Array.isArray(siblingRecords)) {
        for (const rec of siblingRecords) addIfUnlisted(rec?.[keyName]);
      }
      if (unlisted.length > 0) {
        unlisted.sort((a, b) => a.localeCompare(b));
        options = [
          ...options,
          ...unlisted.map((v) => ({ value: v, label: v, detail: 'not in data-fields.json' })),
        ];
        schemaDrift = `Includes ${unlisted.length} unlisted ${unlisted.length === 1 ? 'value' : 'values'} missing from data-fields.json`;
      }
    }

    return {
      widget: rule.widget,
      source: 'schema',
      rulePattern: pattern,
      rule,
      label: rule.label,
      description: rule.description,
      options,
      allowCustom: rule.allowCustom ?? (rule.widget === 'tags' && !rule.source && !rule.options),
      allowEmpty: rule.allowEmpty ?? false,
      assetModality: rule.modality ?? (rule.widget === 'asset' ? inferAssetModality(keyName, value) : undefined),
      assetPrefix: rule.prefix,
      assetExtensions: rule.extensions,
      min: effectiveMin,
      max: effectiveMax,
      step: rule.step ?? (typeof value === 'number' ? smartNumberStep(value, keyName) : undefined),
      unit: effectiveUnit,
      unitTooltip,
      schemaDrift,
      protectedIdentity: keyName === 'id' && rule.readOnly !== false,
      readOnly: rule.readOnly,
      colorFormat,
      vecLabels:
        Array.isArray(value) && value.length >= 2 && value.length <= 4
          ? value.length === 2
            ? ['X', 'Y']
            : value.length === 3
              ? ['X', 'Y', 'Z']
              : ['0', '1', '2', '3']
          : undefined,
    };
  }

  // ---- Layer 1: Zero-Config Inference ----

  // Boolean
  if (typeof value === 'boolean') {
    return { widget: 'boolean', source: 'inferred', options: [], allowCustom: false, allowEmpty: false };
  }

  // Number (unit suffix + 0..1 auto-range)
  if (typeof value === 'number') {
    const unitInfo = inferUnitForNumberKey(keyName, value);
    if (unitInfo.autoRange) {
      return {
        widget: 'range',
        source: 'inferred',
        options: [],
        allowCustom: false,
        allowEmpty: false,
        min: unitInfo.autoRange.min,
        max: unitInfo.autoRange.max,
        step: unitInfo.autoRange.step,
        unit: unitInfo.unit,
        unitTooltip: unitInfo.tooltip,
      };
    }
    return {
      widget: 'number',
      source: 'inferred',
      options: [],
      allowCustom: false,
      allowEmpty: false,
      step: smartNumberStep(value, keyName),
      unit: unitInfo.unit,
      unitTooltip: unitInfo.tooltip,
    };
  }

  // String
  if (typeof value === 'string') {
    if (isHexColorString(value)) {
      return {
        widget: 'color',
        source: 'inferred',
        options: [],
        allowCustom: true,
        allowEmpty: false,
        colorFormat: 'hex',
      };
    }

    if (!isNonMediaEnginePathString(value) && (looksLikeAssetPathString(value) || isAssetKeyName(keyName))) {
      return {
        widget: 'asset',
        source: 'inferred',
        options: [],
        allowCustom: true,
        allowEmpty: true,
        assetModality: inferAssetModality(keyName, value),
      };
    }

    if (value.includes('\n') || value.length > 90) {
      return {
        widget: 'multiline',
        source: 'inferred',
        options: [],
        allowCustom: true,
        allowEmpty: true,
      };
    }

    const siblingOpts = collectSiblingStringOptions(keyName, siblingRecords);
    if (siblingOpts.length >= 2) {
      return {
        widget: 'enum',
        source: 'inferred',
        options: siblingOpts,
        allowCustom: true,
        allowEmpty: true,
      };
    }

    return {
      widget: 'text',
      source: 'inferred',
      options: [],
      allowCustom: true,
      allowEmpty: true,
      protectedIdentity: keyName === 'id',
    };
  }

  // Arrays
  if (Array.isArray(value)) {
    // RGB 3-tuple color on color/tint/emissive keys
    if (value.length === 3 && isColorKeyName(keyName) && value.every((n) => typeof n === 'number')) {
      const normalized = value.every((n) => n >= 0 && n <= 1.01);
      return {
        widget: 'color',
        source: 'inferred',
        options: [],
        allowCustom: false,
        allowEmpty: false,
        colorFormat: normalized ? 'rgb-normalized' : 'rgb-255',
      };
    }

    // Short numeric vector (2..4)
    if (value.length >= 2 && value.length <= 4 && value.every((n) => typeof n === 'number')) {
      return {
        widget: 'vec',
        source: 'inferred',
        options: [],
        allowCustom: false,
        allowEmpty: false,
        step: smartNumberStep(value[0] ?? 1, keyName),
        vecLabels: value.length === 2 ? ['X', 'Y'] : value.length === 3 ? ['X', 'Y', 'Z'] : ['0', '1', '2', '3'],
      };
    }

    // String array -> tag chips
    if (value.length > 0 && value.every((it) => typeof it === 'string')) {
      return {
        widget: 'tags',
        source: 'inferred',
        options: collectSiblingTagOptions(keyName, siblingRecords),
        allowCustom: true,
        allowEmpty: true,
      };
    }
  }

  return { widget: 'text', source: 'inferred', options: [], allowCustom: true, allowEmpty: true };
}
