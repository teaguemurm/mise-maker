import type {
  AssetSourcingByModality,
  AttachProjectRequest,
  CreateProjectRequest,
  ImportedGddSummary,
  ImportedStarterAssetsSummary,
  InspectProjectResponse,
  ModalitySourcingPolicy,
  NewGameAudioScope,
  NewGameEngine,
  NewGameMilestone,
  NewGameVisualStyle,
  SourcingChannelKey,
} from './types.ts';

export interface GenrePreset {
  id: string;
  label: string;
  genre: string;
  summary: string;
  defaultTabs: string[];
  defaultVisualStyle: NewGameVisualStyle;
}

export const CORE_DEFAULT_TABS: string[] = ['assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'];
export const EDITOR_NATIVE_DEFAULT_TABS: string[] = ['assets', 'tuning', 'captures', 'performance', 'pipeline'];

export const GENRE_PRESETS: GenrePreset[] = [
  {
    id: '2d-action-roguelike',
    label: '2D Action / Roguelike',
    genre: '2d-action-roguelike',
    summary: 'Top-down or isometric combat, sprite sheets, rooms, attack frames & balance tables.',
    defaultTabs: [...CORE_DEFAULT_TABS],
    defaultVisualStyle: 'pixel-art',
  },
  {
    id: '2d-platformer',
    label: '2D Platformer / Metroidvania',
    genre: '2d-platformer',
    summary: 'Side-scrolling jump/dash feel, sprite animations, and tilemap levels with jump-arc ruler.',
    defaultTabs: [...CORE_DEFAULT_TABS],
    defaultVisualStyle: 'pixel-art',
  },
  {
    id: '2.5d-rpg',
    label: '2D Top-Down / RPG',
    genre: '2.5d-rpg',
    summary: 'Exploration, characters, branching dialogue/quests, balance curves, and tiled worlds.',
    defaultTabs: [...CORE_DEFAULT_TABS],
    defaultVisualStyle: 'pixel-art',
  },
  {
    id: '3d-action-rpg',
    label: '3D Exploration / Action',
    genre: '3d-action-rpg',
    summary: '3D scenes, combat/movement feel curves, balance tables, narrative & playtest captures.',
    defaultTabs: [...CORE_DEFAULT_TABS],
    defaultVisualStyle: 'lowpoly-3d',
  },
  {
    id: 'strategy-puzzle',
    label: 'Card / Strategy / Puzzle',
    genre: 'strategy-puzzle',
    summary: 'Tactical grids, balance scatter/curves, Monte Carlo balance sims, decks, turns, or puzzles.',
    defaultTabs: [...CORE_DEFAULT_TABS],
    defaultVisualStyle: 'stylized-2d',
  },
  {
    id: 'sim-sandbox',
    label: 'Sim / Narrative / Sandbox',
    genre: 'sim-sandbox',
    summary: 'Systemic loops, Monte Carlo sims, economy balance curves, or branching narrative games.',
    defaultTabs: [...CORE_DEFAULT_TABS],
    defaultVisualStyle: 'minimal-procedural',
  },
  {
    id: 'other',
    label: 'Other / Custom',
    genre: 'other',
    summary: 'Define your own genre or hybrid perspective (rhythm, detective, VR, etc.).',
    defaultTabs: [...CORE_DEFAULT_TABS],
    defaultVisualStyle: 'other',
  },
];

export interface EnginePreset {
  id: NewGameEngine;
  label: string;
  subtitle: string;
  bestFor?: string;
  category?: 'web' | 'native' | 'custom';
  stackDoc?: string;
  defaultVisualStyle?: NewGameVisualStyle;
  defaultDataFormat: 'ron' | 'json';
  /** Optional engine-specific default tab list (e.g. Unity & Godot omit World & Scene by default) */
  defaultTabs?: string[];
  /** True when the engine ships its own native world/scene editor */
  nativeSceneEditor?: boolean;
  playCmd?: string[];
  linterCmd?: string[];
  captureViewsCmd?: string[];
  gitignoreLines: string[];
}

export const ENGINE_PRESETS: Record<NewGameEngine, EnginePreset> = {
  phaser: {
    id: 'phaser',
    label: 'TypeScript + Phaser',
    subtitle: '2D web engine — instant Vite HMR, JSON tuning, live SSE scene sync & hotkey captures.',
    bestFor: '2D action, platformers, roguelikes, top-down RPGs, arcade, tactics & puzzles',
    category: 'web',
    stackDoc: 'STACK_PHASER.md',
    defaultVisualStyle: 'stylized-2d',
    defaultDataFormat: 'json',
    playCmd: ['npm', 'run', 'dev', '--', '--port', '5175'],
    linterCmd: ['npm', 'run', 'typecheck'],
    gitignoreLines: ['node_modules/', 'dist/', '.vite/'],
  },
  three: {
    id: 'three',
    label: 'TypeScript + Three.js',
    subtitle: '3D web engine — Vite HMR, .glb assets, 3D World & Scene live SSE sync & hotkey captures.',
    bestFor: '3D exploration, action-adventure, dioramas, low-poly worlds & isometric 3D',
    category: 'web',
    stackDoc: 'STACK_THREE.md',
    defaultVisualStyle: 'lowpoly-3d',
    defaultDataFormat: 'json',
    playCmd: ['npm', 'run', 'dev', '--', '--port', '5175'],
    linterCmd: ['npm', 'run', 'typecheck'],
    gitignoreLines: ['node_modules/', 'dist/', '.vite/'],
  },
  monogame: {
    id: 'monogame',
    label: 'C# + MonoGame',
    subtitle: 'Mature native 2D/3D — stable API, fast dotnet builds, raw assets, live SSE sync & disk captures.',
    bestFor: 'Native 2D/3D action, platformers, tactics, sims & desktop/Steam releases',
    category: 'native',
    stackDoc: 'STACK_MONOGAME.md',
    defaultVisualStyle: 'stylized-2d',
    defaultDataFormat: 'json',
    playCmd: ['dotnet', 'run'],
    linterCmd: ['dotnet', 'test'],
    gitignoreLines: ['bin/', 'obj/', '.vs/', '*.user'],
  },
  bevy: {
    id: 'bevy',
    label: 'Rust + Bevy',
    subtitle: 'Systems native 2D/3D — native window, JSON/RON tuning, captures & optional BRP.',
    bestFor: 'Systems-heavy native 2D/3D, ECS simulations, high entity counts & Rust codebases',
    category: 'native',
    stackDoc: 'STACK_BEVY.md',
    defaultVisualStyle: 'stylized-2d',
    defaultDataFormat: 'json',
    playCmd: ['cargo', 'run'],
    linterCmd: ['cargo', 'test'],
    captureViewsCmd: ['cargo', 'run', '--', '--capture-views'],
    gitignoreLines: ['/target/', 'Cargo.lock', '**/*.rs.bk'],
  },
  unity: {
    id: 'unity',
    label: 'Unity (C#)',
    subtitle: 'Unity Editor + C# — MiseBridge.cs captures, Read-Only 3D World Mirror + Pins, ScriptableObject tuning & custom tabs.',
    bestFor: 'Commercial 2D/3D Unity projects running in Unity Editor or standalone builds',
    category: 'native',
    stackDoc: 'STACK_UNITY.md',
    defaultVisualStyle: 'lowpoly-3d',
    defaultDataFormat: 'json',
    defaultTabs: [...CORE_DEFAULT_TABS],
    nativeSceneEditor: true,
    gitignoreLines: ['Library/', 'Temp/', 'Obj/', 'Build/', 'Builds/', 'Logs/', 'UserSettings/', '*.csproj', '*.sln'],
  },
  web: {
    id: 'web',
    label: 'Web (TypeScript)',
    subtitle: 'Canvas, PixiJS, Phaser, or Three.js iteration in the browser.',
    bestFor: 'Custom browser frameworks, PixiJS card/tactics games & HTML5 canvas',
    category: 'web',
    defaultVisualStyle: 'stylized-2d',
    defaultDataFormat: 'json',
    playCmd: ['npm', 'run', 'dev', '--', '--port', '5175'],
    linterCmd: ['npm', 'run', 'typecheck'],
    gitignoreLines: ['node_modules/', 'dist/', '.vite/'],
  },
  godot: {
    id: 'godot',
    label: 'Godot 4',
    subtitle: 'GDScript native 2D/3D/2.5D — direct .tscn scene reader, mise_bridge.gd captures/perf/SSE sync & JSON tuning.',
    bestFor: '2D, 3D, and 2.5D hybrid indie games in Godot 4 (GDScript)',
    category: 'native',
    stackDoc: 'STACK_GODOT.md',
    defaultVisualStyle: 'lowpoly-3d',
    defaultDataFormat: 'json',
    defaultTabs: [...CORE_DEFAULT_TABS],
    nativeSceneEditor: true,
    playCmd: ['godot', '--path', '.'],
    linterCmd: ['godot', '--headless', '--path', '.', '--quit'],
    gitignoreLines: ['.godot/', '*.translation'],
  },
  custom: {
    id: 'custom',
    label: 'Other / Custom Stack',
    subtitle: 'Engine-agnostic setup — choose any stack with your coding agent.',
    bestFor: 'PixiJS, LÖVE2D, Raylib, Unreal, or any other runtime',
    category: 'custom',
    defaultVisualStyle: 'stylized-2d',
    defaultDataFormat: 'json',
    gitignoreLines: [],
  },
};

export const FLAGSHIP_ENGINE_IDS: NewGameEngine[] = ['phaser', 'three', 'monogame', 'bevy', 'unity', 'godot', 'custom'];

export function getDefaultTabsForEngine(engine: NewGameEngine): string[] {
  const preset = ENGINE_PRESETS[engine];
  return preset?.defaultTabs ? [...preset.defaultTabs] : [...CORE_DEFAULT_TABS];
}

export function buildUnityTuningSyncPrompt(opts: {
  title: string;
  gameDir?: string;
  dataDir: string;
}): string {
  const dirLabel = opts.gameDir || opts.title;
  const targetDir = opts.dataDir || 'Assets/StreamingAssets';
  return [
    `Set up two-way ScriptableObject ↔ JSON tuning sync for ${opts.title} (${dirLabel}) so I can tune balance values live in Mise Maker → Tuning:`,
    `1. Inspect our existing ScriptableObject classes (weapons, enemies, items, waves, player stats, etc.) and pick the highest-leverage tunable assets.`,
    `2. Add a small Unity Editor script under \`Assets/MiseMaker/Editor/MiseTuningSync.cs\` (see \`STACK_UNITY.md\`) that:`,
    `   - Exports selected ScriptableObjects to clean, readable JSON files under \`${targetDir}/\` (one file per asset or grouped by type, with stable \`id\` fields).`,
    `   - Watches \`${targetDir}/*.json\` via \`AssetPostprocessor\` / menu action (\`Mise Maker → Sync Tuning JSON\`) and applies edits made in Mise Maker back onto the matching ScriptableObjects using \`EditorJsonUtility.FromJsonOverwrite\` + \`EditorUtility.SetDirty\` + \`AssetDatabase.SaveAssets()\`.`,
    `   - Guards against infinite re-import loops (comparing content hashes) and NEVER deletes or orphans Unity \`.meta\` GUID files.`,
    `3. Verify the mirrored JSON files appear cleanly in Mise Maker → Tuning and that editing a value in Studio updates the ScriptableObject in Unity.`,
  ].join('\n');
}

export function getStackGuideFilename(engine: NewGameEngine): string | null {
  return ENGINE_PRESETS[engine]?.stackDoc ?? null;
}

export interface VisualStylePreset {
  id: NewGameVisualStyle;
  label: string;
  summary: string;
}

export const VISUAL_STYLE_PRESETS: VisualStylePreset[] = [
  {
    id: 'pixel-art',
    label: 'Crisp Pixel Art',
    summary: 'Nearest-neighbor texels, crisp palette lock, and foot-anchored sprite sheets.',
  },
  {
    id: 'stylized-2d',
    label: 'Stylized / Hand-Painted 2D',
    summary: 'Clean 2D art, icons, cards, or vector/illustrated sprites without pixel quantization.',
  },
  {
    id: 'lowpoly-3d',
    label: 'Low-Poly / Stylized 3D',
    summary: 'glTF/GLB meshes, Blockbench cleanup, and cohesive texture sets.',
  },
  {
    id: 'minimal-procedural',
    label: 'Minimal / Geometric / Procedural',
    summary: 'Code-drawn shapes, typography, shaders, and minimal external art.',
  },
  {
    id: 'other',
    label: 'Other / Custom Style',
    summary: 'Describe your own visual direction (e.g. 1-bit dither, PS1 retro 3D, watercolor).',
  },
];

export interface SourcingTierChoice {
  value: string;
  label: string;
  sourceFlag?: keyof CreateProjectRequest['sourcing'];
}

export const VISUAL_DEFAULT_TIERS: SourcingTierChoice[] = [
  { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder First', sourceFlag: 'allow_local_library' },
  { value: 'tier0-opensource', label: 'Open-Source / CC0 Packs First', sourceFlag: 'allow_open_source' },
  { value: 'tier0-paid', label: 'Scout Paid Packs First', sourceFlag: 'allow_paid_packs' },
  { value: 'ai-generate-fast', label: 'AI Generation (Fast / Local)', sourceFlag: 'allow_ai_generation' },
  { value: 'ai-generate-hero', label: 'AI Generation (Hero / API)', sourceFlag: 'allow_ai_generation' },
];

export const AUDIO_DEFAULT_TIERS: SourcingTierChoice[] = [
  { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder First', sourceFlag: 'allow_local_library' },
  { value: 'tier0-opensource', label: 'Open-Source / CC0 Audio First', sourceFlag: 'allow_open_source' },
  { value: 'tier0-paid', label: 'Scout Paid Audio Packs First', sourceFlag: 'allow_paid_packs' },
  { value: 'ai-sfx', label: 'AI SFX / Foley Generation', sourceFlag: 'allow_ai_generation' },
  { value: 'ai-music-voice', label: 'AI Music / Voice Generation', sourceFlag: 'allow_ai_generation' },
  { value: 'tier1-dsp', label: 'Local Procedural / ffmpeg DSP' },
];

export const AUDIO_SCOPE_OPTIONS: Array<{ id: NewGameAudioScope; label: string; summary: string }> = [
  { id: 'full', label: 'Full SFX + Music + Ambience', summary: 'Complete soundscape once gameplay locks in.' },
  { id: 'sfx-only', label: 'Core SFX Only', summary: 'Tactile UI and gameplay feedback without heavy music production.' },
  { id: 'minimal', label: 'Silent / Minimal Prototype', summary: 'Skip audio initially to focus 100% on core mechanics.' },
  { id: 'other', label: 'Other / Custom', summary: 'Specify your own audio plan (e.g. voiceover, adaptive synth, rhythm stems).' },
];

export const MILESTONE_OPTIONS: Array<{ id: NewGameMilestone; label: string; summary: string }> = [
  {
    id: 'greybox-first',
    label: 'Playable Greybox First (Recommended)',
    summary: 'Nail the core game loop, feel, and readability with clean placeholder geometry before sourcing/generating final art.',
  },
  {
    id: 'vertical-slice',
    label: 'Art-Directed Vertical Slice',
    summary: 'Establish the visual palette, key assets, and one polished playable scene/encounter right away.',
  },
  {
    id: 'other',
    label: 'Other / Custom Milestone',
    summary: 'Define your own first target (e.g. mechanics sandbox, dialogue prototype, shader test).',
  },
];

export function slugifyProjectName(title: string): string {
  const cleaned = title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'new-game';
}

export const SOURCING_CHANNEL_KEYS: SourcingChannelKey[] = [
  'allow_open_source',
  'allow_paid_packs',
  'allow_ai_generation',
];

const SOURCING_SHORT_LABELS: Record<SourcingChannelKey, string> = {
  allow_open_source: 'Open-Source / CC0',
  allow_paid_packs: 'Paid Packs',
  allow_ai_generation: 'AI Generation',
};

const SOURCING_PROMPT_LABELS: Record<SourcingChannelKey, string> = {
  allow_open_source: 'Open-source / CC0 asset packs (Kenney, OpenGameArt, Freesound, Poly Pizza, etc.)',
  allow_paid_packs: 'Paid packs (itch.io / asset stores — scout & link for approval)',
  allow_ai_generation: 'AI asset generation (bring-your-own local or API pipeline)',
};

export interface SourcingLike {
  allow_open_source: boolean;
  allow_paid_packs: boolean;
  allow_ai_generation: boolean;
  by_modality?: AssetSourcingByModality;
}

export function resolveModalitySourcing(
  sourcing: SourcingLike,
  modality: 'visual' | 'audio' | 'model'
): ModalitySourcingPolicy {
  const override = modality === 'audio' ? sourcing.by_modality?.audio : sourcing.by_modality?.visual;
  if (override) {
    return {
      allow_open_source: Boolean(override.allow_open_source),
      allow_paid_packs: Boolean(override.allow_paid_packs),
      allow_ai_generation: Boolean(override.allow_ai_generation),
    };
  }
  return {
    allow_open_source: Boolean(sourcing.allow_open_source),
    allow_paid_packs: Boolean(sourcing.allow_paid_packs),
    allow_ai_generation: Boolean(sourcing.allow_ai_generation),
  };
}

export function modalityPoliciesEqual(
  a: ModalitySourcingPolicy,
  b: ModalitySourcingPolicy
): boolean {
  return (
    Boolean(a.allow_open_source) === Boolean(b.allow_open_source) &&
    Boolean(a.allow_paid_packs) === Boolean(b.allow_paid_packs) &&
    Boolean(a.allow_ai_generation) === Boolean(b.allow_ai_generation)
  );
}

export function updateModalitySourcing<T extends SourcingLike>(
  sourcing: T,
  modality: 'visual' | 'audio',
  channel: SourcingChannelKey,
  enabled: boolean
): T {
  const visual = resolveModalitySourcing(sourcing, 'visual');
  const audio = resolveModalitySourcing(sourcing, 'audio');
  if (modality === 'visual') {
    visual[channel] = enabled;
  } else {
    audio[channel] = enabled;
  }

  const next: T = {
    ...sourcing,
    allow_open_source: visual.allow_open_source || audio.allow_open_source,
    allow_paid_packs: visual.allow_paid_packs || audio.allow_paid_packs,
    allow_ai_generation: visual.allow_ai_generation || audio.allow_ai_generation,
  };

  if (modalityPoliciesEqual(visual, audio)) {
    delete next.by_modality;
  } else {
    next.by_modality = { visual, audio };
  }
  return next;
}

export function formatModalitySourcesSummary(policy: ModalitySourcingPolicy): string {
  const labels = SOURCING_CHANNEL_KEYS.filter((k) => Boolean(policy[k])).map(
    (k) => SOURCING_SHORT_LABELS[k]
  );
  return labels.length > 0 ? labels.join(' + ') : 'Procedural / code-drawn only';
}

export function createDefaultProjectRequest(
  defaultParentDir = '',
  _defaultLocalLibraryPath = ''
): CreateProjectRequest {
  return {
    title: '',
    slug: '',
    parentDir: defaultParentDir,
    genre: 'custom',
    customGenre: '',
    tabs: [...CORE_DEFAULT_TABS],
    engine: 'phaser',
    customEngine: '',
    dataFormat: 'json',
    assetSourcePath: '',
    assetSourcePaths: [],
    assetZipUpload: undefined,
    assetZipUploads: [],
    styleExplicitlyChosen: false,
    strictProvidedAssetsOnly: true,
    sourcing: {
      allow_local_library: false,
      local_library_path: '',
      allow_open_source: true,
      allow_paid_packs: false,
      allow_ai_generation: false,
    },
    defaultVisualTier: '',
    defaultAudioTier: '',
    visualStyle: 'stylized-2d',
    customVisualStyle: '',
    audioScope: 'sfx-only',
    customAudioScope: '',
    milestone: 'greybox-first',
    customMilestone: '',
    enableCaptureHotkey: true,
    enableCaptureViews: false,
    enableBevyRemote: false,
    initGit: true,
    pitch: '',
    gddSourcePath: '',
    referenceLinks: [],
    referenceFiles: [],
  };
}

function tierLabel(choices: SourcingTierChoice[], value: string): string {
  return choices.find((c) => c.value === value)?.label || value;
}

export function resolveGenreSlug(req: Pick<CreateProjectRequest, 'genre' | 'customGenre'>): string {
  if (req.genre === 'other') {
    const custom = (req.customGenre || '').trim();
    if (!custom) return 'custom';
    const slug = custom
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    return slug || 'custom';
  }
  return (req.genre || 'custom').trim();
}

export function buildKickoffPrompt(
  req: CreateProjectRequest,
  paths: {
    gameDir: string;
    toolRoot: string;
    apiPort?: number;
    savedReferenceFiles?: Array<{ rel: string; note?: string }>;
    localInventoryCreated?: boolean;
    importedAssets?: ImportedStarterAssetsSummary | null;
    importedGdd?: ImportedGddSummary | null;
  }
): string {
  const apiBase = `http://127.0.0.1:${paths.apiPort || 4174}`;
  const engine = ENGINE_PRESETS[req.engine] || ENGINE_PRESETS.custom;
  const style = VISUAL_STYLE_PRESETS.find((v) => v.id === req.visualStyle);
  const audioScope = AUDIO_SCOPE_OPTIONS.find((a) => a.id === req.audioScope);
  const milestone = MILESTONE_OPTIONS.find((m) => m.id === req.milestone);

  const resolvedGenre = resolveGenreSlug(req);
  const hasExplicitGenre =
    (req.genre === 'other' && Boolean(req.customGenre?.trim())) ||
    (req.genre !== 'other' && req.genre !== 'custom' && Boolean(req.genre?.trim()));
  const genreDisplay =
    req.genre === 'other' && req.customGenre?.trim()
      ? `${req.customGenre.trim()} (\`${resolvedGenre}\`)`
      : `\`${resolvedGenre}\``;

  const engineDisplay =
    req.engine === 'custom' && req.customEngine?.trim()
      ? `${req.customEngine.trim()} (Custom)`
      : engine.label;

  const imported = paths.importedAssets;
  const hasImportedAssets = Boolean(
    (imported && imported.copiedCount > 0) ||
      (req.assetSourcePath || '').trim() ||
      (req.assetSourcePaths && req.assetSourcePaths.some((p) => p.trim())) ||
      req.assetZipUpload ||
      (req.assetZipUploads && req.assetZipUploads.length > 0)
  );
  const strictProvidedOnly = Boolean(hasImportedAssets && req.strictProvidedAssetsOnly);
  const assetsDirLabel = req.engine === 'unity' ? 'Assets' : 'assets';

  const visualStyleDisplay =
    hasImportedAssets && !req.styleExplicitlyChosen
      ? `Match the starter assets copied into \`${assetsDirLabel}/\` (see \`docs/imported_assets.json\`).`
      : req.visualStyle === 'other' && req.customVisualStyle?.trim()
        ? `Custom — ${req.customVisualStyle.trim()}`
        : `${style?.label || req.visualStyle} — ${style?.summary || ''}`;

  const audioScopeDisplay =
    req.audioScope === 'other' && req.customAudioScope?.trim()
      ? `Custom — ${req.customAudioScope.trim()}`
      : `${audioScope?.label || req.audioScope} — ${audioScope?.summary || ''}`;

  const milestoneDisplay =
    req.milestone === 'other' && req.customMilestone?.trim()
      ? `**Custom Milestone** — ${req.customMilestone.trim()}`
      : `**${milestone?.label || req.milestone}** — ${milestone?.summary || ''}`;

  const zeroPolicy: ModalitySourcingPolicy = {
    allow_open_source: false,
    allow_paid_packs: false,
    allow_ai_generation: false,
  };
  const visualPolicy = strictProvidedOnly ? zeroPolicy : resolveModalitySourcing(req.sourcing, 'visual');
  const audioPolicy = strictProvidedOnly ? zeroPolicy : resolveModalitySourcing(req.sourcing, 'audio');
  const policiesMatch = modalityPoliciesEqual(visualPolicy, audioPolicy);

  const enabledSources: string[] = [];
  const disabledSources: string[] = [];
  if (hasImportedAssets) {
    enabledSources.push(`Starter assets copied into \`${assetsDirLabel}/\` (use these first)`);
  }
  for (const key of SOURCING_CHANNEL_KEYS) {
    (visualPolicy[key] ? enabledSources : disabledSources).push(SOURCING_PROMPT_LABELS[key]);
  }
  const visualAllowed = SOURCING_CHANNEL_KEYS.filter((k) => visualPolicy[k]).map(
    (k) => SOURCING_PROMPT_LABELS[k]
  );
  const visualDisabled = SOURCING_CHANNEL_KEYS.filter((k) => !visualPolicy[k]).map(
    (k) => SOURCING_PROMPT_LABELS[k]
  );
  const audioAllowed = SOURCING_CHANNEL_KEYS.filter((k) => audioPolicy[k]).map(
    (k) => SOURCING_PROMPT_LABELS[k]
  );
  const audioDisabled = SOURCING_CHANNEL_KEYS.filter((k) => !audioPolicy[k]).map(
    (k) => SOURCING_PROMPT_LABELS[k]
  );

  const effectiveTabs = req.tabs?.length ? req.tabs : getDefaultTabsForEngine(req.engine);
  const allSchemaLabs = ['balance', 'simulations', 'narrative', 'sprites', 'combat'];
  const disabledOptionalTabs = allSchemaLabs.filter((t) => !effectiveTabs.includes(t));

  const activeLabContracts: string[] = [];
  if (effectiveTabs.includes('levels')) {
    activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/WORLD_GRID.md\``);
  }
  activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/PERFORMANCE.md\``);
  if (effectiveTabs.includes('simulations')) activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/SIMULATIONS.md\``);
  if (effectiveTabs.includes('combat')) activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/ACTION_FEEL.md\``);
  if (effectiveTabs.includes('narrative')) activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/NARRATIVE.md\``);
  if (effectiveTabs.includes('design')) activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/DESIGN_AUDIT.md\``);

  const importedGdd = paths.importedGdd ?? null;
  const pitchBlock = req.pitch.trim()
    ? req.pitch.trim()
    : '[DESCRIBE YOUR GAME HERE — core loop, player fantasy, controls, mood/vibe, and any inspirations]';

  const stackGuideFile = getStackGuideFilename(req.engine);
  const stackDocPath = stackGuideFile ? `${paths.toolRoot}/docs/agent/${stackGuideFile}` : null;

  const lines: string[] = [
    `# New Game Kickoff: ${req.title.trim() || req.slug}`,
    '',
  ];

  if (importedGdd) {
    lines.push(
      '## Game Design Document (Source of Truth)',
      `- **Provided GDD:** \`${importedGdd.rel}\` (copied into this repository from \`${importedGdd.originalName}\`). Read this document first before proposing architecture, mechanics, or Milestone 1 scope.`,
      ...(importedGdd.kind === 'document'
        ? [
            `- Treat \`${importedGdd.rel}\` as the authoritative design specification, and maintain a concise agent-readable working summary in \`docs/GAME_DESIGN.md\` without contradicting the source GDD.`,
          ]
        : [
            `- Treat \`${importedGdd.rel}\` as the authoritative design specification. Do **NOT** overwrite, simplify away, or diverge from its mechanics or scope without asking me first.`,
          ]),
      ''
    );
    if (req.pitch.trim()) {
      lines.push('## Additional Focus & Milestone Notes', req.pitch.trim(), '');
    }
  } else {
    lines.push('## My Game Idea', pitchBlock, '');
  }

  const validLinks = (req.referenceLinks || []).filter((r) => r.urlOrTitle.trim().length > 0);
  const savedFiles = paths.savedReferenceFiles || [];
  if (validLinks.length > 0 || savedFiles.length > 0) {
    lines.push('## Reference Material & Inspirations');
    for (const ref of validLinks) {
      const note = ref.note.trim() ? ` — ${ref.note.trim()}` : '';
      lines.push(`- ${ref.urlOrTitle.trim()}${note}`);
    }
    if (savedFiles.length > 0) {
      lines.push('- **Local reference files saved in repo** (visually inspect these files before designing or sourcing art):');
      for (const f of savedFiles) {
        const note = f.note?.trim() ? ` — ${f.note.trim()}` : '';
        lines.push(`  - \`${f.rel}\`${note}`);
      }
    }
    lines.push('- All references are also logged in `docs/REFERENCES.md`.');
    lines.push('');
  }

  lines.push(
    '## Workspace & Mise Maker Setup (Already Scaffolded)',
    `- **Game Directory:** \`${paths.gameDir}\``,
    `- **Scaffolded Baseline Files:** \`studio.config.json\`, \`pipeline.config.json\`, \`AGENTS.md\`, \`CLAUDE.md\`, and \`.mise-maker/README.md\` are already initialized.`,
    `- **Read First:** Read \`AGENTS.md\`${stackDocPath ? ` and \`${stackDocPath}\`` : ''} before planning (read \`CUSTOM_TABS.md\` only in Step 4 when authoring a custom tab).`,
    ...(hasExplicitGenre ? [`- **Genre:** ${genreDisplay}`] : []),
    `- **Engine / Stack:** ${engineDisplay}`,
    `- **Data Format:** \`${req.dataFormat}\`${
      req.engine === 'unity'
        ? ' (use clean JSON under `Assets/StreamingAssets/` — or set up two-way ScriptableObject ↔ JSON mirroring per `STACK_UNITY.md`)'
        : req.dataFormat === 'json'
          ? ' (use clean JSON files under `data/` — do NOT build a `data_codec` RON bridge unless asked later)'
          : ' (expose a zero-Bevy `game_data` crate + `data_codec` binary matching `studio.config.json`)'
    }`,
    `- **Active Studio Tabs:** ${(req.tabs?.length ? req.tabs : getDefaultTabsForEngine(req.engine)).map((t) => `\`${t}\``).join(', ')}`,
    ...(activeLabContracts.length > 0
      ? [`- **Active Lab Contracts:** ${activeLabContracts.join(', ')}`]
      : []),
  );

  if (disabledOptionalTabs.length > 0) {
    lines.push(
      `- **Disabled Built-In Labs (Do NOT scaffold schemas for these unless requested):** ${disabledOptionalTabs.map((t) => `\`${t}\``).join(', ')}`
    );
  }

  const explicitVisualTier = (req.defaultVisualTier || '').trim();
  const explicitAudioTier = (req.defaultAudioTier || '').trim();

  lines.push(
    '',
    '## Asset Sourcing & Art Direction',
    `- **Visual Style:** ${visualStyleDisplay}`,
    ...(!hasImportedAssets
      ? [
          ...(explicitVisualTier
            ? [`- **Primary Visual Sourcing:** ${tierLabel(VISUAL_DEFAULT_TIERS, explicitVisualTier)}`]
            : []),
          ...(explicitAudioTier
            ? [`- **Primary Audio Sourcing:** ${tierLabel(AUDIO_DEFAULT_TIERS, explicitAudioTier)}`]
            : []),
          `- **Audio Scope:** ${audioScopeDisplay}`,
        ]
      : []),
  );

  if (policiesMatch) {
    lines.push(
      `- **Allowed Sources:** ${enabledSources.length ? enabledSources.join('; ') : 'Provided starter assets / procedural only'}`
    );
    if (disabledSources.length > 0) {
      lines.push(`- **Do NOT Use:** ${disabledSources.join('; ')}`);
    }
  } else {
    if (hasImportedAssets) {
      lines.push(`- **Starter Assets:** Copied into \`${assetsDirLabel}/\` (use these first)`);
    }
    lines.push(
      `- **Visual Assets (2D / 3D) — Allowed:** ${visualAllowed.length ? visualAllowed.join('; ') : 'Procedural / code-drawn only'}`
    );
    if (visualDisabled.length > 0) {
      lines.push(`- **Visual Assets (2D / 3D) — Do NOT Use:** ${visualDisabled.join('; ')}`);
    }
    lines.push(
      `- **Audio Assets (SFX / Music) — Allowed:** ${audioAllowed.length ? audioAllowed.join('; ') : 'Procedural / synthesized only'}`
    );
    if (audioDisabled.length > 0) {
      lines.push(`- **Audio Assets (SFX / Music) — Do NOT Use:** ${audioDisabled.join('; ')}`);
    }
  }

  if (!strictProvidedOnly && (visualPolicy.allow_ai_generation || audioPolicy.allow_ai_generation)) {
    lines.push(
      `- **Bring-Your-Own Asset Pipeline Guide:** Read \`${paths.toolRoot}/docs/agent/ASSET_PIPELINE.md\` if you need to wire local or cloud API generators into \`scripts/\` and \`pipeline.config.json\`.`
    );
  }

  if (imported && imported.copiedCount > 0) {
    const parts = [
      imported.byModality.visual ? `${imported.byModality.visual} visual` : '',
      imported.byModality.model ? `${imported.byModality.model} 3D` : '',
      imported.byModality.audio ? `${imported.byModality.audio} audio` : '',
      imported.byModality.other ? `${imported.byModality.other} other` : '',
    ].filter(Boolean);
    lines.push(
      `- **Starter Assets Already Copied In:** **${imported.copiedCount} file(s)** (${parts.join(', ') || 'assets'}) were copied from \`${imported.sourceLabel}\` directly into \`${assetsDirLabel}/\` and catalogued in \`docs/imported_assets.json\` (self-contained, not a live external link). Inspect and wire these assets into the game first before doing anything else.`
    );
  }

  if (strictProvidedOnly) {
    lines.push(
      `- **Strict Provided-Assets-Only Rule:** ONLY use the assets already copied into \`${assetsDirLabel}/\` (listed in \`docs/imported_assets.json\`). Do **NOT** download, scout, generate, or improvise replacement external assets.`,
      `- **Missing-Asset Gap Check (Required Before Building):** Before implementing any feature or milestone, cross-check your plan against \`docs/imported_assets.json\`. If the plan calls for any sprite, 3D model, texture, or audio clip that has no matching asset in \`${assetsDirLabel}/\`, **STOP and tell me explicitly which assets are missing** (and ask whether to adjust the plan or wait for me to supply them) rather than substituting different assets or changing direction.`
    );
  }

  lines.push(
    `- **Provenance & Review:** Keep all game assets inside \`${assetsDirLabel}/\`, log external pack provenance so \`${assetsDirLabel}/CREDITS.md\` stays accurate, and respect \`pipeline.config.json\` + \`docs/review_ledger.json\`.`
  );

  lines.push(
    '',
    '## First Milestone & Onboarding Plan',
    `- **Goal:** ${milestoneDisplay}`,
    `- **Step 0 (Connect & Verify Mise Maker MCP):** Connect to the local Mise Maker MCP server (\`${apiBase}/mcp\`, or offline \`stdio\` via \`npm run mcp\`) and call \`mise_status\` to confirm you are pointing at this project. If the MCP server is not registered in your client yet, pause and give me the exact one-line config/command to add it before continuing.`,
    importedGdd
      ? importedGdd.kind === 'markdown'
        ? `- **Step 1 (Review GDD & Milestone 1 Plan):** Read \`${importedGdd.rel}\` as the source of truth for this game. Propose a concise Milestone 1 implementation plan derived from it, flag any open design questions${strictProvidedOnly ? ', and cross-check every required visual/audio asset against `docs/imported_assets.json` before building' : ''}.`
        : `- **Step 1 (Review GDD & Milestone 1 Plan):** Read \`${importedGdd.rel}\` as the source of truth for this game, distill a concise working summary into \`docs/GAME_DESIGN.md\` without contradicting the source doc, and propose a Milestone 1 plan${strictProvidedOnly ? ' (including flagging any missing assets against `docs/imported_assets.json` before building)' : ''}.`
      : '- **Step 1 (Design Doc & Plan):** Create a concise living `docs/GAME_DESIGN.md` covering the core loop, player controls, camera/readability rules, and immediate Milestone 1 scope.',
    req.engine === 'unity'
      ? '- **Step 2 (Unity Project & Editor Workflow):** Confirm the Unity project opens cleanly in the Unity Editor (Play Mode runs inside Unity Editor; optional standalone build command can be added to `studio.config.json` later) and ensure `.meta` files & `Library/` stay clean per `STACK_UNITY.md`.'
      : `- **Step 2 (Playable Build):** Wire the project so the configured play command (${engine.playCmd ? `\`${engine.playCmd.join(' ')}\`` : 'in `studio.config.json`'}) launches cleanly from the Mise Maker **▶ Play** button.`
  );

  if (req.enableCaptureHotkey) {
    if (req.engine === 'phaser') {
      lines.push(
        `- **Step 3 (Playtest Capture & Live Scene Bridge):** Wire \`\\\` (silent) and \`F10\` (pause+snap) using \`${apiBase}/api/bridge/browser.js\` (\`captureAndUpload\` with \`includeUi: true\` by default so HTML/CSS UI & HUD overlays are included alongside \`game.renderer.snapshot(...)\`, posting \`{ pngBase64, meta }\` to \`${apiBase}/api/captures/ingest\` — see \`STACK_PHASER.md\`), and optionally subscribe to \`GET ${apiBase}/api/scene/events\` (\`WORLD_GRID.md\`) for live **World & Scene** edits.`
      );
    } else if (req.engine === 'three') {
      lines.push(
        `- **Step 3 (Playtest Capture & 3D Live Scene Bridge):** Wire \`\\\` (silent) and \`F10\` (pause+snap) using \`${apiBase}/api/bridge/browser.js\` (\`captureAndUpload\` with \`includeUi: true\` by default so HTML/CSS UI & HUD overlays are composited over \`renderer.render(scene, camera)\` + \`renderer.domElement.toDataURL('image/png')\`, posting \`{ pngBase64, meta }\` to \`${apiBase}/api/captures/ingest\`), and subscribe to \`GET ${apiBase}/api/scene/events\` for live 3D **World & Scene** sync (see \`STACK_THREE.md\` and \`WORLD_GRID.md\`).`
      );
    } else if (req.engine === 'web') {
      lines.push(
        `- **Step 3 (Playtest Capture & Live Scene Bridge):** Wire \`\\\` (silent) and \`F10\` (pause+snap) using \`${apiBase}/api/bridge/browser.js\` (\`captureAndUpload\` with \`includeUi: true\` by default so visible HTML/CSS UI & HUD overlays are composited with the game canvas and POSTed to \`${apiBase}/api/captures/ingest\`), and optionally subscribe to \`GET ${apiBase}/api/scene/events\` (\`WORLD_GRID.md\`) for live **World & Scene** edits.`
      );
    } else if (req.engine === 'monogame') {
      lines.push(
        `- **Step 3 (Playtest Screenshots & Live Scene Sync):** Support \`\\\` (silent) and \`F10\` (pause+snap) saving full-frame PNGs **including HUD/UI by default** (+ optional \`.meta.json\`) directly into \`docs/captures/\`, and optionally subscribe to \`GET ${apiBase}/api/scene/events\` for live **World & Scene** sync (see \`STACK_MONOGAME.md\`).`
      );
    } else if (req.engine === 'unity') {
      lines.push(
        `- **Step 3 (Unity MiseBridge.cs & ScriptableObject ↔ JSON Tuning):** Drop in \`Assets/MiseMaker/MiseBridge.cs\` from \`STACK_UNITY.md\` (\`includeUi = true\` by default so Screen Space Overlay UI/HUD is captured) so pressing \`\\\` / \`F10\` in Unity Play Mode POSTs PNG + full scene/camera/player/viewport metadata to \`${apiBase}/api/captures/ingest\`, streams frame timings to \`/api/perf/ingest\`, and forwards Unity Console errors to Studio. If using ScriptableObjects for balance, add \`Assets/MiseMaker/Editor/MiseTuningSync.cs\` to mirror them two-way with JSON in \`Assets/StreamingAssets/\`.`
      );
    } else if (req.engine === 'godot') {
      lines.push(
        `- **Step 3 (Godot 4 \`mise_bridge.gd\` & Direct \`.tscn\` Scenes):** Ensure \`addons/mise_maker/mise_bridge.gd\` is registered under \`[autoload]\` in \`project.godot\` (see \`STACK_GODOT.md\`). It wires \`\\\` / \`F10\` full-viewport captures (including \`CanvasLayer\` HUD) to \`${apiBase}/api/captures/ingest\`, live heartbeat + remote **Snap Now** / **Live Controls**, SSE \`/api/scene/events\` sync, frame-time perf streaming, and log forwarding. Godot \`.tscn\` scenes are read directly by **World & Scene** (read-only with Godot node paths & Spatial Pins); author optional live-editable scenes in \`data/scenes/*.json\`.`
      );
    } else {
      lines.push(
        '- **Step 3 (Playtest Screenshots):** Support `\\` (silent) and `F10` (pause+snap) saving full-frame PNGs **including HUD/UI by default** (+ optional `.meta.json`) into `docs/captures/` so playtest feedback can be cropped and annotated in the console.'
      );
    }
  }
  if (req.enableCaptureViews && req.engine === 'bevy') {
    lines.push(
      '- **Automated Self-Vision:** Support `--capture-views` to render verification screenshots into `docs/captures/`, and visually inspect the image files before asking me to review.'
    );
  }
  if (req.enableBevyRemote && req.engine === 'bevy') {
    lines.push(
      '- **Live Bevy Bridge:** Enable `bevy_remote` (`127.0.0.1:15702`) with `mise/get_snapshot` and debug hooks so the console can inspect live state.'
    );
  } else if (req.engine === 'bevy') {
    lines.push(
      '- **Keep It Lean:** Skip `bevy_remote` live RPC wiring for now — add it only once the core prototype is fun.'
    );
  }

  lines.push(
    '- **Step 4 (Tailored Studio Custom Tabs & MCP Discoverability):** As part of your initial plan, propose **1–2 game-specific custom Mise Maker tabs** (to live in `.mise-maker/tabs/*.tsx` using `@mise-maker/sdk`) that will give us the highest leverage for balancing or authoring this game (e.g. Deck/Item Balancer, Wave Designer, Dialogue Inspector, Physics/Feel Tuner). When authoring them, read `mise-maker://docs/CUSTOM_TABS.md#2-mise-makersdk-api`, `#5-mcp-discoverability`, and one matching recipe (`#recipe-a`, `#recipe-b`, or `#recipe-c`), populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`)—and optionally `_<slug>.mcp.ts` (`summarize(ctx)`)—and ensure every chart has a clear title, 1-line takeaway subtitle, units, and labeled reference lines.',
    '- **Step 5 (Playtest Connection & Verify All Tabs):** Before inviting me to playtest, run an explicit end-to-end check and report a concise pass/fail table covering:',
    '  1. **MCP Connection:** `mise_status` confirms active project & zero config errors.',
    '  2. **Build & Play:** Tests/typecheck pass (`run_studio_action({ action: "verify" })` when configured) and the game launches cleanly with `errorCount === 0`.',
    '  3. **Live Bridge & Tabs:** **Assets** discovers real files, **Tuning** loads `data/` (`game_data`), **World & Scene** / **Captures** / **Performance** respond cleanly, and any custom tab passes `custom_tabs_inspect` with zero compile/runtime errors and `mcpReadiness.ready === true`.'
  );

  return lines.join('\n').trim() + '\n';
}

export function buildAttachIntegrationPrompt(
  req: AttachProjectRequest,
  inspected: InspectProjectResponse,
  paths: {
    gameDir: string;
    toolRoot: string;
    apiPort?: number;
    createdFiles: string[];
    localInventoryCreated?: boolean;
  }
): string {
  const apiBase = `http://127.0.0.1:${paths.apiPort || 4174}`;
  const engine = ENGINE_PRESETS[req.engine] || ENGINE_PRESETS.custom;
  const stackGuideFile = getStackGuideFilename(req.engine);
  const stackDocPath = stackGuideFile ? `${paths.toolRoot}/docs/agent/${stackGuideFile}` : null;
  const localLibPath = (req.localLibraryPath || '').trim();
  const playCmdStr =
    req.playCmd && req.playCmd.length > 0
      ? req.playCmd.join(' ')
      : engine.playCmd
        ? engine.playCmd.join(' ')
        : '(configure in studio.config.json)';

  const lines: string[] = [
    `# Mise Maker Integration: ${req.title || inspected.detectedTitle}`,
    '',
    'I just attached **Mise Maker** to this existing game repository with minimal defaults. Please connect to the Mise Maker MCP server, inspect the real codebase layout, complete `studio.config.json`, and propose a lightweight, non-invasive integration plan before modifying core gameplay architecture.',
    '',
    '## Current Repo Snapshot',
    `- **Game Directory:** \`${paths.gameDir}\``,
    `- **Detected Engine / Stack:** ${engine.label} (\`${req.engine}\`)${inspected.detectedEngineVersion ? ` · ${inspected.detectedEngineVersion}` : ''}`,
    `- **Initial Assets Directory:** \`${req.assetsDir}/\` (${inspected.counts.assetFiles} media files detected — adjust in \`studio.config.json\` if your real art/audio folder is elsewhere)`,
    `- **Initial Data Directory:** \`${req.dataDir}/\` (${inspected.counts.dataFiles} data files detected — adjust in \`studio.config.json\` to match how this project stores tuning/config files)`,
    `- **Configured Play Command:** ${req.engine === 'unity' && (!req.playCmd || req.playCmd.length === 0) ? 'Unity Editor Play Mode (optional standalone build command in `studio.config.json`)' : `\`${playCmdStr}\``}`,
    `- **Files Added/Updated:** ${paths.createdFiles.length ? paths.createdFiles.map((f) => `\`${f}\``).join(', ') : 'none (existing config kept)'}`,
    '',
    '## Read First',
    '- Read `docs/MISE_MAKER.md`, `studio.config.json`, and `mise-maker://docs/EXISTING_PROJECT.md` (read `CUSTOM_TABS.md` sections only in Tier 2 when authoring a tab).',
  ];

  if (stackDocPath) {
    lines.push(`- Read \`${stackDocPath}\` for stack-specific capture and data-binding recipes.`);
  }

  if (localLibPath) {
    lines.push(
      '',
      '## Local Asset Library',
      paths.localInventoryCreated
        ? `- A baseline inventory was pre-scanned into \`docs/local_asset_inventory.json\` from \`${localLibPath}\`. Inspect it and prefer reusing matching local assets before adding external packs.`
        : `- Scan \`${localLibPath}\` and write \`docs/local_asset_inventory.json\` so we can reuse existing local assets first.`
    );
  }

  lines.push(
    '',
    '## Requested Onboarding Plan (Tiered)',
    `0. **Connect & Verify Mise Maker MCP:** Confirm you can reach the local Mise Maker MCP server (\`${apiBase}/mcp\`, or offline \`stdio\` via \`npm run mcp\`) by calling \`mise_status\`. If MCP is not registered in your agent client yet, give me the exact one-line config/command to connect it before proceeding.`,
    '1. **Tier 0 Config Completion (Zero Game Code Changes):** Inspect the actual repository structure and fill in / correct `studio.config.json` (`assetsDir`, `dataDir`, `dataFormat`, `commands.play`, `commands.linter`, `commands.setup`, `tabs`) so every Studio tab points at this repo\'s real folders and build/test commands (never force a rigid folder layout onto an existing game).',
    `2. **Tier 1 Bindings (Playtest Captures & Telemetry):** Propose and wire a minimal \`\\\` (silent) and \`F10\` (pause+snap) capture hotkey (including game UI/HUD by default):${
      req.engine === 'phaser'
        ? ` delegate to \`${apiBase}/api/bridge/browser.js\` (\`captureAndUpload\` with \`includeUi: true\` by default so HTML/CSS HUD overlays are composited over \`game.renderer.snapshot(...)\`, posting \`{ pngBase64, meta }\` to \`${apiBase}/api/captures/ingest\` — see \`STACK_PHASER.md\`).`
        : req.engine === 'three'
          ? ` delegate to \`${apiBase}/api/bridge/browser.js\` (\`captureAndUpload\` with \`includeUi: true\` by default so HTML/CSS HUD overlays are composited over \`renderer.render(scene, camera)\` + \`renderer.domElement.toDataURL('image/png')\`, posting to \`${apiBase}/api/captures/ingest\` — see \`STACK_THREE.md\`).`
          : req.engine === 'web'
            ? ` delegate to \`${apiBase}/api/bridge/browser.js\` (\`captureAndUpload\` with \`includeUi: true\` by default so visible HTML/CSS HUD overlays are composited with the game canvas and POSTed to \`${apiBase}/api/captures/ingest\`).`
            : req.engine === 'monogame'
              ? ' write full-frame `docs/captures/playtest_<timestamp>.png` (including HUD/UI by default) and optional companion `.meta.json` directly on disk (see `STACK_MONOGAME.md`).'
              : req.engine === 'unity'
                ? ` add \`Assets/MiseMaker/MiseBridge.cs\` (\`includeUi = true\` by default via \`ScreenCapture.CaptureScreenshotIntoRenderTexture\` / \`CaptureScreenshotAsTexture\` + \`UnityWebRequest\` → \`${apiBase}/api/captures/ingest\` with scene/camera/player/viewport metadata, plus console error & frame-time forwarding — see \`STACK_UNITY.md\`). Optionally add \`MiseTuningSync.cs\` to mirror existing ScriptableObjects two-way with JSON under \`Assets/StreamingAssets/\` so **Tuning** edits them live. Preserve all \`.meta\` files.`
                : req.engine === 'godot'
                  ? ' add `addons/mise_maker/mise_bridge.gd` registered under `[autoload]` in `project.godot` (one click via **Captures → Scaffold mise_bridge.gd** or `POST /api/godot/scaffold-bridge` — see `STACK_GODOT.md`). It handles `\\` / `F10` full-viewport captures (including `CanvasLayer` HUD), live heartbeat + remote controls, SSE `/api/scene/events` sync, perf telemetry, and logs. `.tscn` scenes are read directly by **World & Scene** without a mirror plugin. Preserve `.import`/`.uid` sidecars.'
                  : ' write full-frame `docs/captures/playtest_<timestamp>.png` (including HUD/UI by default) and optional companion `.meta.json` directly on disk.'
    }`,
    '3. **Tier 2 Studio Mutation (Custom Tabs & MCP Discoverability):** After inspecting the game\'s mechanics and data files, propose **1–2 custom tabs** (`.mise-maker/tabs/*.tsx` using `@mise-maker/sdk` — when building one, read `mise-maker://docs/CUSTOM_TABS.md#2-mise-makersdk-api`, `#5-mcp-discoverability`, and one recipe `#recipe-a`/`#recipe-b`/`#recipe-c`) tailored to this specific game. Populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`), ensure every chart includes a clear title, 1-line takeaway subtitle, units, and labeled reference lines, and verify via `custom_tabs_inspect`.',
    '4. **Playtest Connection & Verify Tabs:** Once Tier 0–1 are wired, verify `mise_status`, confirm Assets/Tuning/Captures/Performance (and any custom tabs) populate cleanly, and share a short pass/fail check before we playtest.',
    '',
    'Start by calling `mise_status` (or guiding me to connect MCP), inspecting the repo, and replying with your concise integration plan (Tiers 0–2) and recommended custom tabs.'
  );

  return lines.join('\n').trim() + '\n';
}
