import fs from 'node:fs';
import path from 'node:path';
import {
  type DataFieldPath,
  type DataFieldRule,
  findMatchingRule,
  matchesFileGlob,
  normalizeDataRelPath,
  normalizeStaticOptions,
} from '../src/shared/dataFields.ts';
import type {
  OverviewCommitSummary,
  ProjectActivityEvent,
  SinceCheckInSummary,
  StudioDriftItem,
  StudioDriftReport,
} from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { loadDataFieldsConfig } from './dataFields.ts';
import { listAllTuningFiles } from './gameData.ts';
import type { LedgerStateCache } from './ledger.ts';
import { matchesAssetIgnore } from './nodeAssetScanner.ts';

export interface DetectStudioDriftOptions {
  sinceCheckIn?: SinceCheckInSummary;
  recentCommits?: OverviewCommitSummary[];
  activity?: ProjectActivityEvent[];
  customTabDataFiles?: string[];
  hasCustomTabs?: boolean;
}

const NOISY_FOLDER_MIN_FILES = 80;
const NOISY_FOLDER_UNREVIEWED_RATIO = 0.9;
const MAX_JSON_SCAN_BYTES = 512 * 1024;
const UNCOVERED_DATA_MIN_BYTES = 1500;
const BUILTIN_SPECIAL_DATA_DIR_RE =
  /^(scenes|levels|maps|boards|dialogue|narrative|quests|sprites|combat)\/|^movement\.(json|ron|toml|ya?ml)$/i;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function normDirLabel(raw: string | undefined, fallback: string): string {
  const clean = (raw || fallback).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  return clean || fallback;
}

function detectNoisyAssetFolders(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): StudioDriftItem[] {
  const assetsLabel = normDirLabel(ctx.config.assetsDir, 'assets');
  const ignorePatterns = ctx.config.assetsIgnore;
  const folderStats = new Map<string, { total: number; unreviewed: number }>();

  for (const item of cache.items) {
    if (item.slot === 'staging') continue;
    const rel = item.rel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (matchesAssetIgnore(rel, ignorePatterns, false)) continue;
    const slashIdx = rel.indexOf('/');
    if (slashIdx <= 0) continue; // ignore loose root files
    const topDir = rel.slice(0, slashIdx);
    const cur = folderStats.get(topDir) || { total: 0, unreviewed: 0 };
    cur.total += 1;
    if (item.status === 'unreviewed') cur.unreviewed += 1;
    folderStats.set(topDir, cur);
  }

  // Collapse sibling folders sharing a `<prefix>_*` stem (e.g. `polygon_city`, `polygon_military` -> `polygon_*`)
  const prefixGroups = new Map<string, { dirs: string[]; total: number; unreviewed: number }>();
  for (const [dir, stats] of folderStats.entries()) {
    const m = dir.match(/^([a-z0-9]{3,})_/i);
    if (!m) continue;
    const prefix = m[1].toLowerCase();
    const grp = prefixGroups.get(prefix) || { dirs: [], total: 0, unreviewed: 0 };
    grp.dirs.push(dir);
    grp.total += stats.total;
    grp.unreviewed += stats.unreviewed;
    prefixGroups.set(prefix, grp);
  }

  const emittedDirs = new Set<string>();
  const items: StudioDriftItem[] = [];

  for (const [prefix, grp] of prefixGroups.entries()) {
    if (grp.dirs.length < 2) continue;
    const pattern = `${prefix}_*`;
    if (matchesAssetIgnore(`${prefix}_probe/file.png`, ignorePatterns, false)) continue;
    const ratio = grp.total > 0 ? grp.unreviewed / grp.total : 0;
    if (grp.total >= NOISY_FOLDER_MIN_FILES && ratio >= NOISY_FOLDER_UNREVIEWED_RATIO) {
      for (const d of grp.dirs) emittedDirs.add(d);
      items.push({
        id: `noisy-folder:${pattern}`,
        kind: 'noisy-asset-folder',
        severity: 'warn',
        title: `${assetsLabel}/${pattern} adds ${grp.unreviewed.toLocaleString()} unreviewed files`,
        detail: `${grp.dirs.length} sibling folders look like a raw vendor pack drowning out playable game assets.`,
        targetKey: pattern,
        action: {
          kind: 'assets_ignore',
          label: `Exclude ${pattern} (${grp.total.toLocaleString()})`,
          pattern,
          fileCount: grp.total,
        },
        meta: { fileCount: grp.total, unreviewed: grp.unreviewed, folderCount: grp.dirs.length },
      });
    }
  }

  for (const [dir, stats] of folderStats.entries()) {
    if (emittedDirs.has(dir)) continue;
    if (matchesAssetIgnore(`${dir}/file.png`, ignorePatterns, false)) continue;
    const ratio = stats.total > 0 ? stats.unreviewed / stats.total : 0;
    if (stats.total >= NOISY_FOLDER_MIN_FILES && ratio >= NOISY_FOLDER_UNREVIEWED_RATIO) {
      items.push({
        id: `noisy-folder:${dir}`,
        kind: 'noisy-asset-folder',
        severity: 'warn',
        title: `${assetsLabel}/${dir}/ adds ${stats.unreviewed.toLocaleString()} unreviewed files`,
        detail: `Large folder with ${Math.round(ratio * 100)}% unreviewed files may be a raw source pack.`,
        targetKey: dir,
        action: {
          kind: 'assets_ignore',
          label: `Exclude ${dir} (${stats.total.toLocaleString()})`,
          pattern: dir,
          fileCount: stats.total,
        },
        meta: { fileCount: stats.total, unreviewed: stats.unreviewed },
      });
    }
  }

  return items.sort((a, b) => Number(b.meta?.fileCount || 0) - Number(a.meta?.fileCount || 0));
}

function walkJsonLeaves(
  node: unknown,
  curPath: DataFieldPath,
  rules: Record<string, DataFieldRule>,
  onMatch: (matchedPattern: string, rule: DataFieldRule, value: unknown) => void,
  depth = 0
): void {
  if (depth > 64) return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      walkJsonLeaves(node[i], [...curPath, i], rules, onMatch, depth + 1);
    }
    return;
  }
  if (isPlainObject(node)) {
    for (const [k, v] of Object.entries(node)) {
      walkJsonLeaves(v, [...curPath, k], rules, onMatch, depth + 1);
    }
    return;
  }
  if (typeof node === 'number' || typeof node === 'string') {
    const matched = findMatchingRule(curPath, rules);
    if (matched) {
      onMatch(matched.pattern, matched.rule, node);
    }
  }
}

function detectDataFieldDrift(ctx: ResolvedStudioContext): {
  items: StudioDriftItem[];
  hasDataFieldsConfig: boolean;
  coveredGlobs: string[];
} {
  const loaded = loadDataFieldsConfig(ctx);
  const coveredGlobs = Object.keys(loaded.files);
  if (!loaded.hasConfig) {
    return { items: [], hasDataFieldsConfig: false, coveredGlobs };
  }

  const tuningFiles = listAllTuningFiles(ctx).filter((f) => f.ext === 'json');
  const items: StudioDriftItem[] = [];

  for (const tf of tuningFiles) {
    if (tf.sizeBytes > MAX_JSON_SCAN_BYTES) continue;
    const normRel = normalizeDataRelPath(tf.rel);
    const matchedRules: Record<string, DataFieldRule> = {};
    for (const [glob, ruleMap] of Object.entries(loaded.files)) {
      if (!matchesFileGlob(normRel, glob)) continue;
      for (const [pattern, rule] of Object.entries(ruleMap)) {
        matchedRules[pattern] = rule;
      }
    }
    if (Object.keys(matchedRules).length === 0) continue;

    let parsed: unknown;
    try {
      const abs = path.join(ctx.dataDir, normRel);
      parsed = JSON.parse(fs.readFileSync(abs, 'utf-8'));
    } catch {
      continue;
    }

    const rangeClips = new Map<
      string,
      { minBound?: number; maxBound?: number; clippedLow: number[]; clippedHigh: number[] }
    >();
    const missingEnums = new Map<string, { allowed: Set<string>; missing: Set<string> }>();

    walkJsonLeaves(parsed, [], matchedRules, (pattern, rule, value) => {
      if (rule.widget === 'range' && typeof value === 'number' && Number.isFinite(value)) {
        const hasMin = typeof rule.min === 'number' && Number.isFinite(rule.min);
        const hasMax = typeof rule.max === 'number' && Number.isFinite(rule.max);
        if (hasMin && value < rule.min!) {
          const entry = rangeClips.get(pattern) || {
            minBound: rule.min,
            maxBound: rule.max,
            clippedLow: [],
            clippedHigh: [],
          };
          entry.clippedLow.push(value);
          rangeClips.set(pattern, entry);
        } else if (hasMax && value > rule.max!) {
          const entry = rangeClips.get(pattern) || {
            minBound: rule.min,
            maxBound: rule.max,
            clippedLow: [],
            clippedHigh: [],
          };
          entry.clippedHigh.push(value);
          rangeClips.set(pattern, entry);
        }
      } else if (
        rule.widget === 'enum' &&
        !rule.source &&
        !rule.allowCustom &&
        Array.isArray(rule.options) &&
        typeof value === 'string' &&
        value.trim().length > 0
      ) {
        let entry = missingEnums.get(pattern);
        if (!entry) {
          const opts = normalizeStaticOptions(rule.options);
          entry = { allowed: new Set(opts.map((o) => o.value)), missing: new Set() };
          missingEnums.set(pattern, entry);
        }
        if (!entry.allowed.has(value)) {
          entry.missing.add(value);
        }
      }
    });

    for (const [pattern, clip] of rangeClips.entries()) {
      const parts: string[] = [];
      if (clip.clippedHigh.length > 0) {
        const uniq = Array.from(new Set(clip.clippedHigh)).sort((a, b) => b - a);
        const sample = uniq.slice(0, 3).join(', ');
        parts.push(`${sample} (> max: ${clip.maxBound})`);
      }
      if (clip.clippedLow.length > 0) {
        const uniq = Array.from(new Set(clip.clippedLow)).sort((a, b) => a - b);
        const sample = uniq.slice(0, 3).join(', ');
        parts.push(`${sample} (< min: ${clip.minBound})`);
      }
      const maxVal =
        clip.clippedHigh.length > 0 ? Math.max(...clip.clippedHigh) : Math.min(...clip.clippedLow);
      items.push({
        id: `range-clip:${normRel}:${pattern}`,
        kind: 'data-field-range-clip',
        severity: 'warn',
        title: `data-fields.json clips ${normRel} (${pattern})`,
        detail: `Live value${clip.clippedHigh.length + clip.clippedLow.length === 1 ? '' : 's'} ${parts.join(' and ')}. Sliders auto-expand in Tuning until rules are updated.`,
        targetKey: normRel,
        action: {
          kind: 'navigate',
          label: 'Inspect Tuning',
          tabId: 'tuning',
          targetKey: normRel,
        },
        meta: {
          observed: maxVal,
          ...(typeof clip.maxBound === 'number' ? { maxBound: clip.maxBound } : {}),
          ...(typeof clip.minBound === 'number' ? { minBound: clip.minBound } : {}),
        },
      });
    }

    for (const [pattern, entry] of missingEnums.entries()) {
      if (entry.missing.size === 0) continue;
      const missingList = Array.from(entry.missing).sort();
      const sample = missingList.slice(0, 4).join(', ');
      const extra = missingList.length > 4 ? ` +${missingList.length - 4} more` : '';
      items.push({
        id: `enum-missing:${normRel}:${pattern}`,
        kind: 'data-field-enum-missing',
        severity: 'warn',
        title: `data-fields.json omits ${missingList.length} ${missingList.length === 1 ? 'value' : 'values'} in ${normRel}`,
        detail: `Field "${pattern}" uses unlisted enum value${missingList.length === 1 ? '' : 's'}: ${sample}${extra}.`,
        targetKey: normRel,
        action: {
          kind: 'navigate',
          label: 'Inspect Tuning',
          tabId: 'tuning',
          targetKey: normRel,
        },
        meta: { missingCount: missingList.length },
      });
    }
  }

  return { items, hasDataFieldsConfig: true, coveredGlobs };
}

function detectUncoveredDataFiles(
  ctx: ResolvedStudioContext,
  hasDataFieldsConfig: boolean,
  coveredGlobs: string[],
  opts?: DetectStudioDriftOptions
): StudioDriftItem[] {
  if (!hasDataFieldsConfig && !opts?.hasCustomTabs) {
    return [];
  }

  const dataLabel = normDirLabel(ctx.config.dataDir, 'data');
  const dataPrefixLower = `${dataLabel.toLowerCase()}/`;
  const customDataSet = new Set(
    (opts?.customTabDataFiles || []).map((p) => normalizeDataRelPath(p)).filter(Boolean)
  );
  const newlyAddedDataSet = new Set(
    (opts?.sinceCheckIn?.files || [])
      .filter((f) => f.bucket === 'data' && (f.status === 'A' || f.status === '??'))
      .map((f) => {
        const candidate = f.targetKey || (f.path.toLowerCase().startsWith(dataPrefixLower) ? f.path.slice(dataPrefixLower.length) : f.path);
        return normalizeDataRelPath(candidate);
      })
  );

  const tuningFiles = listAllTuningFiles(ctx);
  const items: StudioDriftItem[] = [];

  for (const tf of tuningFiles) {
    const normRel = normalizeDataRelPath(tf.rel);
    if (BUILTIN_SPECIAL_DATA_DIR_RE.test(normRel)) continue;
    const isAdded = newlyAddedDataSet.has(normRel);
    if (!isAdded && tf.sizeBytes < UNCOVERED_DATA_MIN_BYTES) continue;

    const coveredByDataFields = coveredGlobs.some((glob) => matchesFileGlob(normRel, glob));
    const coveredByCustomTab =
      customDataSet.has(normRel) ||
      Array.from(customDataSet).some((pat) => pat.includes('*') && matchesFileGlob(normRel, pat));

    if (coveredByDataFields || coveredByCustomTab) continue;

    items.push({
      id: `uncovered-data:${normRel}`,
      kind: 'uncovered-data-file',
      severity: 'info',
      title: `${dataLabel}/${normRel} has no field bindings or custom tab`,
      detail: `${isAdded ? 'Added since check-in' : `${(tf.sizeBytes / 1024).toFixed(1)} KB`} — not referenced by .mise-maker/data-fields.json or any custom tab.`,
      targetKey: normRel,
      action: {
        kind: 'navigate',
        label: 'Open file',
        tabId: 'tuning',
        targetKey: normRel,
      },
      meta: { sizeBytes: tf.sizeBytes },
    });
  }

  return items;
}

export function detectStudioDrift(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  opts?: DetectStudioDriftOptions
): StudioDriftReport {
  const noisyItems = detectNoisyAssetFolders(ctx, cache);
  const { items: dataFieldItems, hasDataFieldsConfig, coveredGlobs } = detectDataFieldDrift(ctx);
  const uncoveredItems = detectUncoveredDataFiles(ctx, hasDataFieldsConfig, coveredGlobs, opts);

  const unloggedItems: StudioDriftItem[] = [];
  const unloggedShas = opts?.sinceCheckIn?.unloggedCommitShas || [];
  if (unloggedShas.length > 0) {
    const sample = unloggedShas.slice(0, 4).join(', ');
    unloggedItems.push({
      id: 'unlogged-feature-commits',
      kind: 'unlogged-feature-commits',
      severity: 'info',
      title: `${unloggedShas.length} ${unloggedShas.length === 1 ? 'commit' : 'commits'} since check-in ${unloggedShas.length === 1 ? 'has' : 'have'} 0 review deliveries`,
      detail: `Commits (${sample}${unloggedShas.length > 4 ? '…' : ''}) touched multiple files or added assets/data without review_mark_addressed.`,
      action: {
        kind: 'view_commits',
        label: 'View commits',
      },
      meta: { commitCount: unloggedShas.length },
    });
  }

  return {
    items: [...noisyItems, ...dataFieldItems, ...uncoveredItems, ...unloggedItems],
    updatedAt: new Date().toISOString(),
  };
}
