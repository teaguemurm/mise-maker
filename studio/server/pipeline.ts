import fs from 'node:fs';
import path from 'node:path';
import type {
  PipelineApiPayload,
  PipelineConfig,
  ProvenanceEntry,
  ProvenancePayload,
} from '../src/shared/types.ts';
import { readJsonOrQuarantine, writeFileAtomic, writeJsonAtomic } from './atomicFs.ts';
import { getAssetCacheRoot, type ResolvedStudioContext } from './config.ts';
import { assertSafeObjectKey, hasOwn, resolveContainedPath } from './security.ts';

export const DEFAULT_PIPELINE_CONFIG: PipelineConfig = {
  version: 1,
  sourcing: {
    allow_local_library: false,
    local_library_path: '',
    allow_open_source: true,
    allow_paid_packs: false,
    allow_ai_generation: false,
    auto_generate_credits: true,
    preferred_licenses: ['CC0-1.0', 'MIT', 'Apache-2.0', 'CC-BY-4.0', 'Commercial'],
  },
  visual: {
    default_tier: 'tier0-opensource',
    local_model: '',
    gen_size: 512,
    steps: 16,
    quantize: 8,
    style_prefix: '',
    style_suffix: '',
    palette: '',
    loras: [],
    pixelize: {
      size: 64,
      colors: 16,
      dither: 'none',
      alpha_threshold: 128,
      auto_cutout_bg: false,
    },
    sprite_packer: {
      cell_w: 48,
      cell_h: 48,
      cols: 4,
      foot_margin: 2,
      target_height: 36,
      alpha_threshold: 128,
      auto_cutout_bg: true,
      align: 'foot',
    },
  },
  audio: {
    default_tier: 'tier0-opensource',
    candidates: 2,
    foley_suffix: 'close mic studio foley, atonal, no music, no chime',
    presets: {
      ui: { mode: 'sfx', max_duration: 0.22, target_lufs: -16.0, highpass_hz: 80.0, lowpass_hz: 4000.0, fade_in_sec: 0, fade_out_sec: 0.05, trim_silence: true },
      whoosh_light: { mode: 'sfx', max_duration: 0.28, target_lufs: -15.0, highpass_hz: 100.0, lowpass_hz: 7500.0, fade_in_sec: 0, fade_out_sec: 0.06, trim_silence: true },
      whoosh_heavy: { mode: 'sfx', max_duration: 0.44, target_lufs: -14.0, highpass_hz: 35.0, lowpass_hz: 3400.0, fade_in_sec: 0, fade_out_sec: 0.09, trim_silence: true },
      impact_dry: { mode: 'sfx', max_duration: 0.3, target_lufs: -13.5, highpass_hz: 60.0, lowpass_hz: 8000.0, fade_in_sec: 0, fade_out_sec: 0.06, trim_silence: true },
      impact_sub: { mode: 'sfx', max_duration: 0.28, target_lufs: -13.0, highpass_hz: 30.0, lowpass_hz: 2400.0, fade_in_sec: 0, fade_out_sec: 0.06, trim_silence: true },
      impact_metal: { mode: 'sfx', max_duration: 0.65, target_lufs: -13.0, highpass_hz: 140.0, lowpass_hz: 10500.0, fade_in_sec: 0, fade_out_sec: 0.11, trim_silence: true },
      vocal: { mode: 'sfx', max_duration: 1.6, target_lufs: -13.0, highpass_hz: 60.0, lowpass_hz: 9500.0, fade_in_sec: 0.015, fade_out_sec: 0.12, trim_silence: true },
      ambience: { mode: 'sfx', max_duration: null, target_lufs: -22.0, highpass_hz: 35.0, lowpass_hz: 8500.0, fade_in_sec: 0, fade_out_sec: 0.06, loop_crossfade: 3.0, trim_silence: true },
      music: { mode: 'music', max_duration: null, target_lufs: -16.0, highpass_hz: 30.0, lowpass_hz: null, fade_in_sec: 0, fade_out_sec: 0, crossfade_sec: 4.0 },
    },
  },
  target_tiers: {
    visual: [
      { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder', enabled: true, kind: 'source_local' },
      { value: 'tier0-opensource', label: 'Find Open-Source / CC0', enabled: true, kind: 'source_open' },
      { value: 'tier0-paid', label: 'Scout Paid Pack', enabled: true, kind: 'source_paid' },
      { value: 'ai-generate-fast', label: 'AI Generate (Fast / Local)', enabled: true, kind: 'ai_gen' },
      { value: 'ai-generate-hero', label: 'AI Generate (Hero / API)', enabled: true, kind: 'ai_gen' },
      { value: 'pixelize-cutout', label: 'Re-Finish / Cutout', enabled: true, kind: 'finish' },
      { value: 'pack-spritesheet', label: 'Re-Pack Sprite Sheet', enabled: true, kind: 'finish' },
      { value: 'manual-provide', label: 'Provide Your Own Asset', enabled: true, kind: 'manual' },
    ],
    audio: [
      { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder', enabled: true, kind: 'source_local' },
      { value: 'tier0-opensource', label: 'Find Open-Source / CC0 Audio', enabled: true, kind: 'source_open' },
      { value: 'tier0-paid', label: 'Scout Paid Audio Pack', enabled: true, kind: 'source_paid' },
      { value: 'procedural-audio', label: 'Generate Audio (Procedural / Synth)', enabled: true, kind: 'procedural' },
      { value: 'tier1-dsp', label: 'Audio Mastering / EQ', enabled: true, kind: 'finish' },
      { value: 'ai-sfx', label: 'AI Generate SFX / Foley', enabled: true, kind: 'ai_gen' },
      { value: 'ai-music-voice', label: 'AI Generate Music / Voice', enabled: true, kind: 'ai_gen' },
      { value: 'manual-provide', label: 'Provide Your Own Asset', enabled: true, kind: 'manual' },
    ],
    model: [
      { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder', enabled: true, kind: 'source_local' },
      { value: 'tier0-opensource', label: 'Find Open-Source 3D Model', enabled: true, kind: 'source_open' },
      { value: 'tier0-paid', label: 'Scout Paid 3D Pack', enabled: true, kind: 'source_paid' },
      { value: 'mesh-cleanup', label: 'Clean Up Mesh / UV', enabled: true, kind: 'finish' },
      { value: 'ai-3d', label: 'AI Generate 3D Model', enabled: true, kind: 'ai_gen' },
      { value: 'manual-provide', label: 'Provide Your Own Asset', enabled: true, kind: 'manual' },
    ],
  },
};

const FORBIDDEN_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function deepMerge<T>(base: T, override: unknown): T {
  if (typeof base !== 'object' || base === null || Array.isArray(base)) {
    return (override !== undefined ? override : base) as T;
  }
  const out: Record<string, unknown> = structuredClone(base as Record<string, unknown>);
  if (typeof override === 'object' && override !== null && !Array.isArray(override)) {
    for (const [k, v] of Object.entries(override as Record<string, unknown>)) {
      if (FORBIDDEN_MERGE_KEYS.has(k)) continue;
      if (
        Object.prototype.hasOwnProperty.call(out, k) &&
        typeof out[k] === 'object' &&
        out[k] !== null &&
        !Array.isArray(out[k]) &&
        typeof v === 'object' &&
        v !== null &&
        !Array.isArray(v)
      ) {
        out[k] = deepMerge(out[k], v);
      } else if (v !== undefined) {
        out[k] = v;
      }
    }
  }
  return out as T;
}

function listFilesByExt(dir: string, exts: string[], relBase?: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  const maxFiles = 2000;
  const maxDepth = 16;
  const walk = (cur: string, depth: number) => {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) break;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile() && exts.includes(path.extname(ent.name).toLowerCase())) {
        results.push(relBase ? path.relative(relBase, full).replace(/\\/g, '/') : ent.name);
      }
    }
  };
  try {
    walk(dir, 0);
  } catch {
    // ignore unreadable dirs
  }
  return Array.from(new Set(results)).sort();
}

export function getPipelineConfigPath(ctx: ResolvedStudioContext): string {
  return resolveContainedPath(ctx.gameDir, 'pipeline.config.json', {
    label: 'pipeline.config.json',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
}

export function readPipelinePayload(ctx: ResolvedStudioContext): PipelineApiPayload {
  const cfgPath = getPipelineConfigPath(ctx);
  const existsOnDisk = fs.existsSync(cfgPath);
  let config = structuredClone(DEFAULT_PIPELINE_CONFIG);
  if (existsOnDisk) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      config = deepMerge(DEFAULT_PIPELINE_CONFIG, parsed);
    } catch {
      // fallback to default
    }
  }

  const cacheRoot = getAssetCacheRoot();

  const availableLoras = listFilesByExt(path.join(cacheRoot, 'loras'), ['.safetensors']);
  const availablePalettes = [
    ...listFilesByExt(path.join(ctx.assetsDir, 'palettes'), ['.png'], ctx.gameDir),
    ...listFilesByExt(path.join(cacheRoot, 'palettes'), ['.png']),
  ];

  return {
    config,
    existsOnDisk,
    availableLoras,
    availablePalettes: Array.from(new Set(availablePalettes)).sort(),
  };
}

export function writePipelineConfigAtomic(
  ctx: ResolvedStudioContext,
  nextRaw: Partial<PipelineConfig>
): PipelineApiPayload {
  const merged = deepMerge(DEFAULT_PIPELINE_CONFIG, nextRaw);
  merged.version = 1;
  const cfgPath = getPipelineConfigPath(ctx);
  writeJsonAtomic(cfgPath, merged);
  return readPipelinePayload(ctx);
}

export function readProvenancePayload(ctx: ResolvedStudioContext): ProvenancePayload {
  const provPath = resolveContainedPath(ctx.assetsDir, 'provenance.json', {
    label: 'provenance.json',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  const creditsPath = resolveContainedPath(ctx.assetsDir, 'CREDITS.md', {
    label: 'CREDITS.md',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  let assets: Record<string, ProvenanceEntry> = {};
  if (fs.existsSync(provPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(provPath, 'utf-8')) as {
        assets?: Record<string, ProvenanceEntry>;
      };
      if (data.assets && typeof data.assets === 'object') {
        assets = data.assets;
      }
    } catch {
      assets = {};
    }
  }
  const creditsMarkdown = fs.existsSync(creditsPath)
    ? fs.readFileSync(creditsPath, 'utf-8')
    : '_No assets/CREDITS.md generated yet._';
  return { assets, creditsMarkdown };
}

/**
 * Pure-Node generator for `assets/CREDITS.md` from `assets/provenance.json`.
 */
export function rebuildCreditsMarkdown(ctx: ResolvedStudioContext): {
  creditsPath: string;
  assetCount: number;
  markdown: string;
} {
  const { assets } = readProvenancePayload(ctx);
  const entries = Object.entries(assets).sort(([a], [b]) => a.localeCompare(b));
  const lines: string[] = [
    `# ${ctx.config.title || ctx.config.project} — Asset Credits & Provenance`,
    '',
    '_Generated automatically from `assets/provenance.json` by Mise Maker._',
    '',
  ];

  if (entries.length === 0) {
    lines.push('_No external or tracked asset provenance entries recorded yet._', '');
  } else {
    const groups = new Map<
      string,
      {
        pack: string;
        author: string;
        license: string;
        sourceType: string;
        sourceUrl: string;
        attributionRequired: boolean;
        files: string[];
      }
    >();

    for (const [rel, entry] of entries) {
      const pack = (entry.pack_name || '').trim() || 'Individual Assets';
      const author = (entry.author || '').trim() || 'Unknown';
      const license = (entry.license || '').trim() || 'Unspecified';
      const sourceType = (entry.source_type || '').trim() || 'other';
      const sourceUrl = (entry.source_url || '').trim();
      const key = `${pack}||${author}||${license}||${sourceUrl}`;
      const existing = groups.get(key) || {
        pack,
        author,
        license,
        sourceType,
        sourceUrl,
        attributionRequired: Boolean(entry.attribution_required),
        files: [],
      };
      existing.attributionRequired = existing.attributionRequired || Boolean(entry.attribution_required);
      existing.files.push(rel);
      groups.set(key, existing);
    }

    const sortedGroups = Array.from(groups.values()).sort((a, b) => a.pack.localeCompare(b.pack));
    for (const g of sortedGroups) {
      const title = g.sourceUrl ? `[${g.pack}](${g.sourceUrl})` : g.pack;
      lines.push(`## ${title}`);
      lines.push(
        `- **Author:** ${g.author} · **License:** \`${g.license}\` · **Source:** \`${g.sourceType}\`${
          g.attributionRequired ? ' · **Attribution required**' : ''
        }`
      );
      for (const file of g.files.sort()) {
        lines.push(`  - \`${file}\``);
      }
      lines.push('');
    }
  }

  const markdown = lines.join('\n').trimEnd() + '\n';
  fs.mkdirSync(ctx.assetsDir, { recursive: true });
  const creditsPath = resolveContainedPath(ctx.assetsDir, 'CREDITS.md', {
    label: 'CREDITS.md',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });
  writeFileAtomic(creditsPath, markdown);
  return { creditsPath, assetCount: entries.length, markdown };
}

/**
 * Atomically records or updates an asset's provenance entry in `assets/provenance.json`
 * and regenerates `assets/CREDITS.md` when `sourcing.auto_generate_credits` is enabled.
 */
export function upsertAssetProvenance(
  ctx: ResolvedStudioContext,
  rel: string,
  entry: Partial<ProvenanceEntry>
): { provPath: string; entry: ProvenanceEntry; rebuiltCredits: boolean } {
  const cleanRel = assertSafeObjectKey(
    rel.replace(/^assets\//i, '').replace(/^\/+/, '').replace(/\\/g, '/'),
    'provenance asset key'
  );
  fs.mkdirSync(ctx.assetsDir, { recursive: true });
  const provPath = resolveContainedPath(ctx.assetsDir, 'provenance.json', {
    label: 'provenance.json',
    allowRoot: false,
    rejectSymlinkLeaf: true,
  });

  const parsed = readJsonOrQuarantine<{ version?: number; assets?: Record<string, ProvenanceEntry> }>(
    provPath,
    () => ({ version: 1, assets: {} }),
    'provenance.json'
  );
  const doc: { version?: number; assets: Record<string, ProvenanceEntry> } = {
    version: parsed.version ?? 1,
    assets: parsed.assets && typeof parsed.assets === 'object' && !Array.isArray(parsed.assets) ? { ...parsed.assets } : {},
  };

  const prev = hasOwn(doc.assets, cleanRel) ? doc.assets[cleanRel] : undefined;
  const merged: ProvenanceEntry = {
    source_type: String(entry.source_type ?? prev?.source_type ?? 'other'),
    license: String(entry.license ?? prev?.license ?? 'Unspecified'),
    author: String(entry.author ?? prev?.author ?? 'Unknown'),
    pack_name: String(entry.pack_name ?? prev?.pack_name ?? ''),
    source_url: String(entry.source_url ?? prev?.source_url ?? ''),
    attribution_required: Boolean(entry.attribution_required ?? prev?.attribution_required ?? false),
    ...(entry.finish_mode ?? prev?.finish_mode ? { finish_mode: String(entry.finish_mode ?? prev?.finish_mode) } : {}),
    ingested_at: entry.ingested_at || new Date().toISOString(),
  };

  doc.assets[cleanRel] = merged;
  const sortedAssets: Record<string, ProvenanceEntry> = {};
  for (const k of Object.keys(doc.assets).sort((a, b) => a.localeCompare(b))) {
    sortedAssets[k] = doc.assets[k];
  }
  writeJsonAtomic(provPath, { version: doc.version ?? 1, assets: sortedAssets });

  const pipe = readPipelinePayload(ctx);
  const autoCredits = pipe.config.sourcing?.auto_generate_credits !== false;
  if (autoCredits) {
    rebuildCreditsMarkdown(ctx);
  }
  return { provPath, entry: merged, rebuiltCredits: autoCredits };
}

/**
 * Restores (or removes, when `prevEntry` is null/undefined) a single asset entry in
 * `assets/provenance.json` and rebuilds `CREDITS.md` when auto-generation is enabled.
 */
export function restoreAssetProvenance(
  ctx: ResolvedStudioContext,
  rel: string,
  prevEntry: ProvenanceEntry | null | undefined
): { provPath: string; rebuiltCredits: boolean } {
  const cleanRel = rel.replace(/^assets\//i, '').replace(/^\/+/, '').replace(/\\/g, '/');
  const provPath = path.join(ctx.assetsDir, 'provenance.json');
  if (!fs.existsSync(provPath)) {
    if (!prevEntry) return { provPath, rebuiltCredits: false };
    const res = upsertAssetProvenance(ctx, cleanRel, prevEntry);
    return { provPath: res.provPath, rebuiltCredits: res.rebuiltCredits };
  }

  const parsed = readJsonOrQuarantine<{ version?: number; assets?: Record<string, ProvenanceEntry> }>(
    provPath,
    () => ({ version: 1, assets: {} }),
    'provenance.json'
  );
  const doc: { version?: number; assets: Record<string, ProvenanceEntry> } = {
    version: parsed.version ?? 1,
    assets: parsed.assets && typeof parsed.assets === 'object' ? { ...parsed.assets } : {},
  };

  if (prevEntry) {
    doc.assets[cleanRel] = prevEntry;
  } else {
    delete doc.assets[cleanRel];
  }

  const sortedAssets: Record<string, ProvenanceEntry> = {};
  for (const k of Object.keys(doc.assets).sort((a, b) => a.localeCompare(b))) {
    sortedAssets[k] = doc.assets[k];
  }
  writeJsonAtomic(provPath, { version: doc.version ?? 1, assets: sortedAssets });

  const pipe = readPipelinePayload(ctx);
  const autoCredits = pipe.config.sourcing?.auto_generate_credits !== false;
  if (autoCredits) {
    rebuildCreditsMarkdown(ctx);
  }
  return { provPath, rebuiltCredits: autoCredits };
}
