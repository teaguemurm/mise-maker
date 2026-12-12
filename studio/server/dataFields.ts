import fs from 'node:fs';
import path from 'node:path';
import {
  type DataFieldAssetEntry,
  type DataFieldContextPayload,
  type DataFieldRule,
  type DataFieldsConfig,
  type ResolvedFieldOption,
  extractOptionsFromData,
  matchesFileGlob,
  normalizeDataRelPath,
} from '../src/shared/dataFields.ts';
import type { AssetItem } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { readTuningFile } from './gameData.ts';
import { scanAssetsNode } from './nodeAssetScanner.ts';

export const DATA_FIELDS_REL_PATH = path.join('.mise-maker', 'data-fields.json');

export interface LoadedDataFieldsConfig {
  files: Record<string, Record<string, DataFieldRule>>;
  hasConfig: boolean;
  configSource: string | null;
  warning: string | null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function normalizeRulesMap(raw: unknown): Record<string, Record<string, DataFieldRule>> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, Record<string, DataFieldRule>> = {};
  for (const [glob, fieldMap] of Object.entries(raw)) {
    if (!isPlainObject(fieldMap)) continue;
    const cleanFields: Record<string, DataFieldRule> = {};
    for (const [pattern, rule] of Object.entries(fieldMap)) {
      if (isPlainObject(rule) && typeof rule.widget === 'string') {
        cleanFields[pattern] = rule as unknown as DataFieldRule;
      }
    }
    if (Object.keys(cleanFields).length > 0) {
      out[glob] = cleanFields;
    }
  }
  return out;
}

/**
 * Loads Layer 2 declarative field rules from `.mise-maker/data-fields.json`
 * merged with optional inline `studio.config.json#dataFields` (dedicated file takes precedence).
 */
export function loadDataFieldsConfig(ctx: ResolvedStudioContext): LoadedDataFieldsConfig {
  const merged: Record<string, Record<string, DataFieldRule>> = {};
  const sources: string[] = [];
  let warning: string | null = null;

  // 1. Optional inline `studio.config.json#dataFields`
  if (ctx.config.dataFields && isPlainObject(ctx.config.dataFields)) {
    const inlineFiles = normalizeRulesMap(ctx.config.dataFields);
    for (const [glob, rules] of Object.entries(inlineFiles)) {
      merged[glob] = { ...(merged[glob] || {}), ...rules };
    }
    if (Object.keys(inlineFiles).length > 0) {
      sources.push('studio.config.json#dataFields');
    }
  }

  // 2. Dedicated `.mise-maker/data-fields.json` (overrides inline rules on same glob/path)
  const diskPath = path.join(ctx.gameDir, DATA_FIELDS_REL_PATH);
  if (fs.existsSync(diskPath) && fs.statSync(diskPath).isFile()) {
    try {
      const parsed = JSON.parse(fs.readFileSync(diskPath, 'utf-8')) as Partial<DataFieldsConfig>;
      const rawFiles = isPlainObject(parsed.files) ? parsed.files : parsed;
      const diskFiles = normalizeRulesMap(rawFiles);
      for (const [glob, rules] of Object.entries(diskFiles)) {
        merged[glob] = { ...(merged[glob] || {}), ...rules };
      }
      if (Object.keys(diskFiles).length > 0) {
        sources.push('.mise-maker/data-fields.json');
      }
    } catch (err) {
      warning = `Failed to parse ${DATA_FIELDS_REL_PATH}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  return {
    files: merged,
    hasConfig: sources.length > 0,
    configSource: sources.length > 0 ? sources.join(' + ') : null,
    warning,
  };
}

/**
 * Resolves all matched Layer 2 field rules, pre-resolved cross-file reference options,
 * and project asset inventory for a given data file under `<gameDir>/data/`.
 */
export async function resolveDataFieldContext(
  ctx: ResolvedStudioContext,
  fileRel: string,
  cachedAssets?: AssetItem[]
): Promise<DataFieldContextPayload> {
  const normFile = normalizeDataRelPath(fileRel);
  const loaded = loadDataFieldsConfig(ctx);

  const matchedRules: Record<string, DataFieldRule> = {};
  if (normFile) {
    for (const [glob, fieldRules] of Object.entries(loaded.files)) {
      if (!matchesFileGlob(normFile, glob)) continue;
      for (const [pattern, rule] of Object.entries(fieldRules)) {
        matchedRules[pattern] = rule;
      }
    }
  }

  // Resolve cross-file reference sources (cached per target file in this request)
  const docCache = new Map<string, unknown>();
  const resolvedOptions: Record<string, ResolvedFieldOption[]> = {};
  let resolveWarning = loaded.warning;

  for (const [pattern, rule] of Object.entries(matchedRules)) {
    const sourceRaw = (rule.source || '').trim();
    if (!sourceRaw || sourceRaw === '$self') continue;
    const targetRel = normalizeDataRelPath(sourceRaw);
    if (!targetRel) continue;

    if (!docCache.has(targetRel)) {
      try {
        const doc = await readTuningFile(ctx, targetRel);
        docCache.set(targetRel, doc.mode === 'structured' ? doc.data : null);
      } catch (err) {
        docCache.set(targetRel, null);
        if (!resolveWarning) {
          resolveWarning = `Reference source "${targetRel}" unavailable (${err instanceof Error ? err.message : String(err)})`;
        }
      }
    }

    const targetData = docCache.get(targetRel);
    resolvedOptions[pattern] = extractOptionsFromData(targetData, rule);
  }

  // Build compact asset index for asset pickers and existence checks
  let items = cachedAssets;
  if (!items || items.length === 0) {
    try {
      items = scanAssetsNode(ctx).items;
    } catch {
      items = [];
    }
  }

  const assets: DataFieldAssetEntry[] = items
    .map((it) => ({
      rel: it.rel,
      modality: it.modality,
      ext: path.posix.extname(it.rel).toLowerCase(),
    }))
    .sort((a, b) => a.rel.localeCompare(b.rel));

  return {
    fileRel: normFile,
    hasConfig: Object.keys(matchedRules).length > 0,
    configSource: loaded.configSource,
    warning: resolveWarning,
    rules: matchedRules,
    resolvedOptions,
    assets,
  };
}
