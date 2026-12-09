import fs from 'node:fs';
import path from 'node:path';
import type {
  PipelineApiPayload,
  PipelineConfig,
  ProvenanceEntry,
  ProvenancePayload,
} from '../src/shared/types.ts';
import { getAssetCacheRoot, type ResolvedStudioContext } from './config.ts';

export const DEFAULT_PIPELINE_CONFIG: PipelineConfig = {
  version: 1,
  sourcing: {
    allow_local_library: false,
    local_library_path: '',
    allow_drive_reuse: false,
    allow_open_source: true,
    allow_paid_packs: false,
    allow_ai_generation: false,
    auto_generate_credits: true,
    sync_to_drive: false,
    preferred_licenses: ['CC0-1.0', 'MIT', 'Apache-2.0', 'CC-BY-4.0', 'Commercial'],
  },
  visual: {
    default_tier: 'tier0-opensource',
    local_model: 'flux3-image-klein',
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
      { value: 'tier0-drive', label: 'Reuse from Drive Library', enabled: false, kind: 'source_drive' },
      { value: 'tier0-opensource', label: 'Find Open-Source / CC0', enabled: true, kind: 'source_open' },
      { value: 'tier0-paid', label: 'Scout Paid Pack', enabled: true, kind: 'source_paid' },
      { value: 'tier1-mflux', label: 'Generate Locally', enabled: true, kind: 'ai_gen' },
      { value: 'tier2-colab', label: 'Generate on Cloud GPU', enabled: true, kind: 'ai_gen' },
      { value: 'tier3-nano-banana', label: 'AI Hero Generation', enabled: true, kind: 'ai_gen' },
      { value: 'pixelize-cutout', label: 'Re-Finish / Cutout', enabled: true, kind: 'finish' },
      { value: 'pack-spritesheet', label: 'Re-Pack Sprite Sheet', enabled: true, kind: 'finish' },
    ],
    audio: [
      { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder', enabled: true, kind: 'source_local' },
      { value: 'tier0-drive', label: 'Reuse from Drive Library', enabled: false, kind: 'source_drive' },
      { value: 'tier0-opensource', label: 'Find Open-Source Foley', enabled: true, kind: 'source_open' },
      { value: 'tier0-paid', label: 'Scout Paid Audio Pack', enabled: true, kind: 'source_paid' },
      { value: 'tier1-dsp', label: 'Audio Mastering / EQ', enabled: true, kind: 'finish' },
      { value: 'tier2-tangoflux', label: 'Generate Foley Candidates', enabled: true, kind: 'ai_gen' },
      { value: 'tier2-acestep', label: 'Generate Music Loop', enabled: true, kind: 'ai_gen' },
      { value: 'tier3-lyria', label: 'Generate Music Score', enabled: true, kind: 'ai_gen' },
      { value: 'tier3-tts', label: 'Generate Voice Line', enabled: true, kind: 'ai_gen' },
    ],
    model: [
      { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder', enabled: true, kind: 'source_local' },
      { value: 'tier0-drive', label: 'Reuse from Drive Library', enabled: false, kind: 'source_drive' },
      { value: 'tier0-opensource', label: 'Find Open-Source 3D Model', enabled: true, kind: 'source_open' },
      { value: 'tier0-paid', label: 'Scout Paid 3D Pack', enabled: true, kind: 'source_paid' },
      { value: 'blockbench', label: 'Clean Up Mesh / UV', enabled: true, kind: 'finish' },
      { value: 'tier2-trellis', label: 'Generate 3D from Concept', enabled: true, kind: 'ai_gen' },
      { value: 'tier3-concept', label: 'New Concept -> 3D', enabled: true, kind: 'ai_gen' },
    ],
  },
};

function deepMerge<T>(base: T, override: unknown): T {
  if (typeof base !== 'object' || base === null || Array.isArray(base)) {
    return (override !== undefined ? override : base) as T;
  }
  const out: Record<string, unknown> = structuredClone(base as Record<string, unknown>);
  if (typeof override === 'object' && override !== null && !Array.isArray(override)) {
    for (const [k, v] of Object.entries(override as Record<string, unknown>)) {
      if (k in out && typeof out[k] === 'object' && out[k] !== null && !Array.isArray(out[k]) && typeof v === 'object' && v !== null && !Array.isArray(v)) {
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
  const walk = (cur: string) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (exts.includes(path.extname(ent.name).toLowerCase())) {
        results.push(relBase ? path.relative(relBase, full).replace(/\\/g, '/') : ent.name);
      }
    }
  };
  try {
    walk(dir);
  } catch {
    // ignore unreadable dirs
  }
  return Array.from(new Set(results)).sort();
}

export function getPipelineConfigPath(ctx: ResolvedStudioContext): string {
  return path.join(ctx.gameDir, 'pipeline.config.json');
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
  const tmp = `${cfgPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, cfgPath);
  return readPipelinePayload(ctx);
}

export function readProvenancePayload(ctx: ResolvedStudioContext): ProvenancePayload {
  const provPath = path.join(ctx.assetsDir, 'provenance.json');
  const creditsPath = path.join(ctx.assetsDir, 'CREDITS.md');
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
