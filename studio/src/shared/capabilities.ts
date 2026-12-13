/**
 * Single-source capability registry shared across the Web UI, Sidecar API,
 * Custom Tab SDK shim, MCP Server, and anti-drift verification tests.
 *
 * Whenever a new ledger section, allowlisted action, @mise-maker/sdk export, or
 * built-in tab is added to Mise Maker, register it here so the MCP
 * server and custom-tab tooling stay automatically in sync.
 */

export const MISE_MAKER_VERSION = '0.1.0';

export const LEDGER_SIMPLE_SECTIONS = [
  'animation_reviews',
  'combat_reviews',
  'level_entity_reviews',
  'data_reviews',
  'design_reviews',
  'simulation_reviews',
  'narrative_reviews',
  'perf_reviews',
] as const;

export type LedgerSimpleSection = (typeof LEDGER_SIMPLE_SECTIONS)[number];

export const LEDGER_ALL_SECTIONS = [
  'assets',
  ...LEDGER_SIMPLE_SECTIONS,
  'level_pins',
  'level_general_feedback',
  'capture_reviews',
  'custom_reviews',
  'general_feedback',
  'tool_feedback',
] as const;

export type LedgerSectionKey = (typeof LEDGER_ALL_SECTIONS)[number];

export interface StudioActionMeta {
  id: string;
  label: string;
  description: string;
  paramsHint?: Record<string, string>;
}

export const ALLOWLISTED_STUDIO_ACTIONS: readonly StudioActionMeta[] = [
  {
    id: 'rescan',
    label: 'Rescan Assets',
    description: 'Rescan game assets and update SHA-256 hashes (automatically moving modified approved files to re-review).',
  },
  {
    id: 'verify',
    label: 'Run Smoke Verification',
    description: 'Run the project commands.verify smoke check (falling back to commands.linter) plus stack-aware World & Asset parity audit, and record pass/fail status on the review ledger.',
  },
  {
    id: 'parity-audit',
    label: 'Audit World & Asset Parity',
    description: 'Run stack-aware static & structural checks ensuring World & Scene data files, source code, and assets/ have zero drift or missing files.',
  },
  {
    id: 'linter',
    label: 'Run Linter / Tests',
    description: 'Run the project commands.linter test/typecheck command configured in studio.config.json.',
  },
  {
    id: 'capture-views',
    label: 'Capture Views',
    description: 'Run commands.captureViews to render batch screenshots into docs/captures/.',
  },
  {
    id: 'refinish-preview',
    label: 'Refinish Visual Preview',
    description: 'Run pixelize.py preview or in-place refinish on a visual asset (requires uv).',
    paramsHint: {
      assetRel: 'Relative path under assets/',
      rawRel: 'Optional raw source relative path',
      size: 'Target pixel size (8..512)',
      colors: 'Palette color count (2..256)',
      dither: 'none | floyd | bayer',
      alphaThreshold: 'Alpha cutoff (0..255)',
      autoCutoutBg: 'boolean',
      applyInPlace: 'boolean',
    },
  },
  {
    id: 'ingest-pack',
    label: 'Ingest Asset Pack',
    description: 'Import an external/local asset pack via addons/python-finishing/ingest_pack.py and update provenance.json + CREDITS.md.',
    paramsHint: {
      source: 'Local path to .zip, folder, or file',
      targetSubdir: 'Subfolder under assets/ (default textures)',
      finish: 'none | pixelize | pack-spritesheet | audio-dsp',
      sourceType: 'cc0 | paid | local | generated | hand',
      license: 'SPDX or license label',
      author: 'Author or studio name',
      packName: 'Pack name',
    },
  },
  {
    id: 'rebuild-credits',
    label: 'Rebuild CREDITS.md',
    description: 'Regenerate assets/CREDITS.md from assets/provenance.json.',
  },
  {
    id: 'promote-seed',
    label: 'Promote Staging Seed',
    description: 'Promote a winning candidate from assets/_staging/ into canonical assets/.',
    paramsHint: {
      candidateRel: 'Relative path inside assets/_staging/',
      targetRel: 'Target relative path inside assets/',
    },
  },
  {
    id: 'simulate',
    label: 'Run Simulation',
    description: 'Run commands.simulate Monte Carlo harness and write a snapshot to docs/simulations/.',
    paramsHint: {
      label: 'Short run label (e.g. after_nerf)',
      seeds: 'Seed count (1..10000, default 25)',
      suite: 'Suite filter (default all)',
    },
  },
  {
    id: 'benchmark',
    label: 'Run Performance Benchmark',
    description: 'Run commands.benchmark stress harness and write a snapshot to docs/perf/.',
    paramsHint: {
      label: 'Short benchmark label (e.g. after_spatial_hash)',
      durationS: 'Duration in seconds (1..300, default 10)',
    },
  },
] as const;

export const ALLOWLISTED_ACTION_IDS: readonly string[] = ALLOWLISTED_STUDIO_ACTIONS.map((a) => a.id);

export const MISE_MAKER_SDK_EXPORTS = [
  'SplitInspector',
  'CanvasStage',
  'ContextMenu',
  'VerdictPanel',
  'Lightbox',
  'DeltaBadge',
  'SortableTable',
  'ScatterPlot',
  'HeatmapGrid',
  'HistogramChart',
  'StackedDriverBar',
  'useContextMenu',
  'useHotkeys',
  'useGameData',
  'useCustomReview',
  'assetUrl',
] as const;

export type MiseMakerSdkExportName = (typeof MISE_MAKER_SDK_EXPORTS)[number];

export interface BuiltinTabMeta {
  id: string;
  label: string;
  tier: 'core' | 'lab';
  description: string;
  schemaHint?: string;
  contractDoc?: string;
}

export const BUILTIN_TABS_META: readonly BuiltinTabMeta[] = [
  {
    id: 'home',
    label: 'Home',
    tier: 'core',
    description: 'Project dailies feed, Human Quality Gate overview, recent agent activity, and changed files mapped to workspaces.',
    contractDoc: 'docs/agent/WORKFLOW.md',
  },
  {
    id: 'assets',
    label: 'Assets',
    tier: 'core',
    description: 'Visual 2D, 3D glTF/GLB, and audio review queue with staging & finishing tools.',
    contractDoc: 'docs/agent/ASSET_PIPELINE.md',
  },
  {
    id: 'tuning',
    label: 'Tuning',
    tier: 'core',
    description: 'Schema-agnostic inspector & editor for all JSON, RON, TOML, and YAML files under data/.',
    schemaHint: 'data/**/*.{json,ron,toml,yaml}',
  },
  {
    id: 'design',
    label: 'Design Audit',
    tier: 'lab',
    description: 'Optional living GAME_DESIGN.md anchor, editable universal design rubric & agent self-analysis triage.',
    schemaHint: 'docs/GAME_DESIGN.md · docs/design_audit.json',
    contractDoc: 'docs/agent/DESIGN_AUDIT.md',
  },
  {
    id: 'balance',
    label: 'Balance & Curves',
    tier: 'lab',
    description: 'Schema-agnostic cross-record scatter/curve plots, outlier highlights, and quick stat nudges across data/.',
    schemaHint: 'data/**/*.{json,ron} (any array of records)',
  },
  {
    id: 'simulations',
    label: 'Simulations',
    tier: 'lab',
    description: 'Monte Carlo run snapshots, matchup heatmaps, before/after tuning diffs, and smell-test repro seeds.',
    schemaHint: 'docs/simulations/*.json',
    contractDoc: 'docs/agent/SIMULATIONS.md',
  },
  {
    id: 'narrative',
    label: 'Narrative Graph',
    tier: 'lab',
    description: 'Auto-laid-out dialogue/quest flow graph, flag-driven playthrough preview, static dead-end linter, and per-node feedback.',
    schemaHint: 'data/{dialogue,narrative,quests}/*.json',
    contractDoc: 'docs/agent/NARRATIVE.md',
  },
  {
    id: 'sprites',
    label: '2D Sprite Lab',
    tier: 'lab',
    description: '2D sprite-sheet frame slicer, foot anchor crosshair, and frame-by-frame hitbox overlays.',
    schemaHint: 'data/sprites/*.{json,ron}',
  },
  {
    id: 'levels',
    label: 'World & Scene',
    tier: 'core',
    description: 'Direct 2D & 3D scene editor for object placement, rotation, scale, basic properties, live game sync, and spatial review pins.',
    schemaHint: 'data/{scenes,levels,maps,boards}/*.{json,ron,tmj,ldtk}',
    contractDoc: 'docs/agent/WORLD_GRID.md',
  },
  {
    id: 'combat',
    label: 'Action & Feel Lab',
    tier: 'lab',
    description: '60fps melee/ranged/enemy timing scrubber with parry overlay plus jump-arc, acceleration & dash feel curves.',
    schemaHint: 'data/combat/{weapons,enemies}.* · data/movement.*',
    contractDoc: 'docs/agent/ACTION_FEEL.md',
  },
  {
    id: 'captures',
    label: 'Captures',
    tier: 'core',
    description: 'Live playtest screenshot inbox with drag-to-crop annotations and world-coordinate projection.',
    contractDoc: 'docs/agent/WORKFLOW.md',
  },
  {
    id: 'performance',
    label: 'Performance',
    tier: 'core',
    description: 'Frame-time timeline, hitch & phase attribution, live telemetry monitor, asset VRAM/size budgets, and baseline diffs.',
    schemaHint: 'docs/perf/*.json · /api/perf/ingest · assets/ budgets',
    contractDoc: 'docs/agent/PERFORMANCE.md',
  },
  {
    id: 'pipeline',
    label: 'Settings',
    tier: 'core',
    description: 'Workspace modules, MCP agent setup, asset sourcing channels, visual/audio finishing presets & pack ingest.',
    contractDoc: 'docs/agent/ASSET_PIPELINE.md',
  },
] as const;
