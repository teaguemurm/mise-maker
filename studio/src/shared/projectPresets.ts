import type {
  AttachProjectRequest,
  CreateProjectRequest,
  InspectProjectResponse,
  NewGameAudioScope,
  NewGameEngine,
  NewGameMilestone,
  NewGameVisualStyle,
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
  playCmd?: string[];
  linterCmd?: string[];
  captureViewsCmd?: string[];
  gitignoreLines: string[];
}

export const ENGINE_PRESETS: Record<NewGameEngine, EnginePreset> = {
  phaser: {
    id: 'phaser',
    label: 'TypeScript + Phaser',
    subtitle: '2D web flagship — instant Vite HMR, JSON tuning, live SSE scene sync & \\ captures.',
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
    subtitle: '3D web flagship — Vite HMR, .glb assets, 3D World & Scene live SSE sync & \\ captures.',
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
    subtitle: 'GDScript / C# project paired with Director Console asset & review tools.',
    bestFor: 'Existing Godot 4 projects or full-editor 2D/3D workflows',
    category: 'native',
    defaultVisualStyle: 'stylized-2d',
    defaultDataFormat: 'json',
    playCmd: ['godot', '--path', '.'],
    gitignoreLines: ['.godot/', '*.translation'],
  },
  custom: {
    id: 'custom',
    label: 'Other / Custom Stack',
    subtitle: 'Engine-agnostic setup — choose any stack with your coding agent.',
    bestFor: 'PixiJS, LÖVE2D, Godot 4, Raylib, Unity, or any other runtime',
    category: 'custom',
    defaultVisualStyle: 'stylized-2d',
    defaultDataFormat: 'json',
    gitignoreLines: [],
  },
};

export const FLAGSHIP_ENGINE_IDS: NewGameEngine[] = ['phaser', 'three', 'monogame', 'bevy', 'custom'];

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

export function createDefaultProjectRequest(
  defaultParentDir = '',
  defaultLocalLibraryPath = ''
): CreateProjectRequest {
  const hasLocalLib = Boolean(defaultLocalLibraryPath.trim());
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
    sourcing: {
      allow_local_library: hasLocalLib,
      local_library_path: defaultLocalLibraryPath.trim(),
      allow_drive_reuse: false,
      allow_open_source: true,
      allow_paid_packs: false,
      allow_ai_generation: false,
      sync_to_drive: false,
    },
    defaultVisualTier: hasLocalLib ? 'tier0-local-library' : 'tier0-opensource',
    defaultAudioTier: hasLocalLib ? 'tier0-local-library' : 'tier0-opensource',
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
    savedReferenceFiles?: Array<{ rel: string; note?: string }>;
    localInventoryCreated?: boolean;
  }
): string {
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

  const visualStyleDisplay =
    req.visualStyle === 'other' && req.customVisualStyle?.trim()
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

  const localLibPath = (req.sourcing.local_library_path || '').trim();
  const useLocalLib = Boolean(req.sourcing.allow_local_library && localLibPath);

  const enabledSources: string[] = [];
  const disabledSources: string[] = [];
  const sourceChecks: Array<[boolean, string]> = [
    ...(localLibPath
      ? [[useLocalLib, `Local Asset Library folder (\`${localLibPath}\`)`] as [boolean, string]]
      : []),
    [req.sourcing.allow_open_source, 'Open-source / CC0 asset packs (Kenney, OpenGameArt, Freesound, Poly Pizza, etc.)'],
    [req.sourcing.allow_paid_packs, 'Paid packs (itch.io / asset stores — scout & link for approval)'],
    [req.sourcing.allow_ai_generation, 'AI asset generation (bring-your-own local or API pipeline)'],
  ];
  for (const [on, desc] of sourceChecks) {
    (on ? enabledSources : disabledSources).push(desc);
  }

  const allSchemaLabs = ['balance', 'simulations', 'narrative', 'sprites', 'combat'];
  const allOptionalTabs = ['design', ...allSchemaLabs];
  const activeOptionalTabs = allOptionalTabs.filter((t) => req.tabs.includes(t));
  const disabledOptionalTabs = allSchemaLabs.filter((t) => !req.tabs.includes(t));

  const activeLabContracts: string[] = [
    `\`${paths.toolRoot}/docs/agent/WORLD_GRID.md\``,
    `\`${paths.toolRoot}/docs/agent/PERFORMANCE.md\``,
  ];
  if (req.tabs.includes('simulations')) activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/SIMULATIONS.md\``);
  if (req.tabs.includes('combat')) activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/ACTION_FEEL.md\``);
  if (req.tabs.includes('narrative')) activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/NARRATIVE.md\``);
  if (req.tabs.includes('design')) activeLabContracts.push(`\`${paths.toolRoot}/docs/agent/DESIGN_AUDIT.md\``);

  const pitchBlock = req.pitch.trim()
    ? req.pitch.trim()
    : '[DESCRIBE YOUR GAME HERE — core loop, player fantasy, controls, mood/vibe, and any inspirations]';

  const stackGuideFile = getStackGuideFilename(req.engine);
  const stackDocPath = stackGuideFile ? `${paths.toolRoot}/docs/agent/${stackGuideFile}` : null;

  const lines: string[] = [
    `# New Game Kickoff: ${req.title.trim() || req.slug}`,
    '',
    '## My Game Idea',
    pitchBlock,
    '',
  ];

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
    '## Workspace & Director\'s Console Setup (Already Scaffolded)',
    `- **Game Directory:** \`${paths.gameDir}\``,
    `- **Scaffolded Baseline Files:** \`studio.config.json\`, \`pipeline.config.json\`, \`AGENTS.md\`, \`CLAUDE.md\`, and \`.director/README.md\` are already initialized.`,
    `- **Read First:** Read \`AGENTS.md\`${stackDocPath ? ` and \`${stackDocPath}\`` : ''} plus \`${paths.toolRoot}/docs/agent/CUSTOM_TABS.md\` before planning.`,
    ...(hasExplicitGenre ? [`- **Genre:** ${genreDisplay}`] : []),
    `- **Engine / Stack:** ${engineDisplay}`,
    `- **Data Format:** \`${req.dataFormat}\`${
      req.dataFormat === 'json'
        ? ' (use clean JSON files under `data/` — do NOT build a `data_codec` RON bridge unless asked later)'
        : ' (expose a zero-Bevy `game_data` crate + `data_codec` binary matching `studio.config.json`)'
    }`,
    `- **Active Studio Tabs:** ${CORE_DEFAULT_TABS.map((t) => `\`${t}\``).join(', ')}${activeOptionalTabs.length ? `, ${activeOptionalTabs.map((t) => `\`${t}\``).join(', ')}` : ''}`,
    ...(activeLabContracts.length > 0
      ? [`- **Active Lab Contracts:** ${activeLabContracts.join(', ')}`]
      : []),
  );

  if (disabledOptionalTabs.length > 0) {
    lines.push(
      `- **Disabled Built-In Labs (Do NOT scaffold schemas for these unless requested):** ${disabledOptionalTabs.map((t) => `\`${t}\``).join(', ')}`
    );
  }

  lines.push(
    '',
    '## Asset Sourcing & Art Direction',
    `- **Visual Style:** ${visualStyleDisplay}`,
    `- **Primary Visual Sourcing:** ${tierLabel(VISUAL_DEFAULT_TIERS, req.defaultVisualTier)}`,
    `- **Primary Audio Sourcing:** ${tierLabel(AUDIO_DEFAULT_TIERS, req.defaultAudioTier)}`,
    `- **Audio Scope:** ${audioScopeDisplay}`,
    `- **Allowed Sources:** ${enabledSources.length ? enabledSources.join('; ') : 'Procedural / code-drawn only'}`,
  );

  if (disabledSources.length > 0) {
    lines.push(`- **Do NOT Use:** ${disabledSources.join('; ')}`);
  }

  if (req.sourcing.allow_ai_generation) {
    lines.push(
      `- **Bring-Your-Own Asset Pipeline Guide:** Read \`${paths.toolRoot}/docs/agent/ASSET_PIPELINE.md\` if you need to wire local or cloud API generators into \`scripts/\` and \`pipeline.config.json\`.`
    );
  }

  if (useLocalLib) {
    lines.push(
      `- **Local Asset Library Onboarding:** ${
        paths.localInventoryCreated
          ? `A baseline inventory was pre-scanned into \`docs/local_asset_inventory.json\` from \`${localLibPath}\`. Inspect and enrich it with semantic tags as needed, and reuse matching assets from it before sourcing anything new.`
          : `Scan \`${localLibPath}\` first and generate \`docs/local_asset_inventory.json\` cataloging available sprites, tilesets, audio, and licenses so we reuse local assets first.`
      }`
    );
  }

  lines.push(
    `- **Provenance & Review:** Keep all game assets inside \`assets/\`, log external pack provenance so \`assets/CREDITS.md\` stays accurate, and respect \`pipeline.config.json\` + \`docs/review_ledger.json\`.`
  );

  lines.push(
    '',
    '## First Milestone & Onboarding Plan',
    `- **Goal:** ${milestoneDisplay}`,
    '- **Step 1 (Design Doc & Plan):** Create a concise living `docs/GAME_DESIGN.md` covering the core loop, player controls, camera/readability rules, and immediate Milestone 1 scope.',
    `- **Step 2 (Playable Build):** Wire the project so the configured play command (${engine.playCmd ? `\`${engine.playCmd.join(' ')}\`` : 'in `studio.config.json`'}) launches cleanly from the Director's Console **▶ Play** button.`
  );

  if (req.enableCaptureHotkey) {
    if (req.engine === 'phaser') {
      lines.push(
        '- **Step 3 (Playtest Capture & Live Scene Bridge):** Wire `\\` (silent) and `F10` (pause+snap) via `game.renderer.snapshot(...)` POSTing `{ pngBase64, meta }` to `http://127.0.0.1:4174/api/captures/ingest` (see `STACK_PHASER.md`), and optionally subscribe to `GET http://127.0.0.1:4174/api/scene/events` (`WORLD_GRID.md`) for live **World & Scene** edits.'
      );
    } else if (req.engine === 'three') {
      lines.push(
        '- **Step 3 (Playtest Capture & 3D Live Scene Bridge):** Wire `\\` (silent) and `F10` (pause+snap) via `renderer.render(scene, camera)` + `renderer.domElement.toDataURL(\'image/png\')` POSTing `{ pngBase64, meta }` to `http://127.0.0.1:4174/api/captures/ingest`, and subscribe to `GET http://127.0.0.1:4174/api/scene/events` for live 3D **World & Scene** sync (see `STACK_THREE.md` and `WORLD_GRID.md`).'
      );
    } else if (req.engine === 'web') {
      lines.push(
        '- **Step 3 (Playtest Capture & Live Scene Bridge):** Wire `\\` (silent) and `F10` (pause+snap) snapshotting the game canvas and POSTing `{ pngBase64, meta }` to `http://127.0.0.1:4174/api/captures/ingest`, and optionally subscribe to `GET http://127.0.0.1:4174/api/scene/events` (`WORLD_GRID.md`) for live **World & Scene** edits.'
      );
    } else if (req.engine === 'monogame') {
      lines.push(
        '- **Step 3 (Playtest Screenshots & Live Scene Sync):** Support `\\` (silent) and `F10` (pause+snap) saving PNG frames (+ optional `.meta.json`) directly into `docs/captures/`, and optionally subscribe to `GET http://127.0.0.1:4174/api/scene/events` for live **World & Scene** sync (see `STACK_MONOGAME.md`).'
      );
    } else {
      lines.push(
        '- **Step 3 (Playtest Screenshots):** Support `\\` (silent) and `F10` (pause+snap) saving PNG frames (+ optional `.meta.json`) into `docs/captures/` so playtest feedback can be cropped and annotated in the console.'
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
      '- **Live Bevy Bridge:** Enable `bevy_remote` (`127.0.0.1:15702`) with `director/get_snapshot` and debug hooks so the console can inspect live state.'
    );
  } else if (req.engine === 'bevy') {
    lines.push(
      '- **Keep It Lean:** Skip `bevy_remote` live RPC wiring for now — add it only once the core prototype is fun.'
    );
  }

  lines.push(
    '- **Step 4 (Tailored Studio Custom Tabs & MCP Discoverability):** As part of your initial plan, propose **1–2 game-specific custom Director\'s Console tabs** (to live in `.director/tabs/*.tsx` using `@director/sdk`, see `CUSTOM_TABS.md` and `MCP.md`) that will give us the highest leverage for balancing or authoring this game (e.g. Deck/Item Balancer, Wave Designer, Dialogue Inspector, Physics/Feel Tuner). When creating them, always populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`)—and optionally `_<slug>.mcp.ts` (`summarize(ctx)`)—then verify via `custom_tabs_inspect` so Director\'s Console MCP offers them cleanly to future sessions.',
    '- **Verification:** Run tests/typecheck and verify the game starts cleanly before inviting me to playtest.'
  );

  return lines.join('\n').trim() + '\n';
}

export function buildAttachIntegrationPrompt(
  req: AttachProjectRequest,
  inspected: InspectProjectResponse,
  paths: {
    gameDir: string;
    toolRoot: string;
    createdFiles: string[];
    localInventoryCreated?: boolean;
  }
): string {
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
    `# Director's Console Integration: ${req.title || inspected.detectedTitle}`,
    '',
    'I just attached **Director\'s Console** to this existing game repository. Please inspect the codebase first and propose a lightweight, non-invasive integration plan before modifying core gameplay architecture.',
    '',
    '## Current Repo Snapshot',
    `- **Game Directory:** \`${paths.gameDir}\``,
    `- **Detected Engine / Stack:** ${engine.label} (\`${req.engine}\`)`,
    `- **Assets Directory:** \`${req.assetsDir}/\` (${inspected.counts.assetFiles} files detected)`,
    `- **Data / Tuning Directory:** \`${req.dataDir}/\` (${inspected.counts.dataFiles} files detected, format: \`${req.dataFormat}\`)`,
    `- **Configured Play Command:** \`${playCmdStr}\``,
    `- **Files Added/Updated:** ${paths.createdFiles.length ? paths.createdFiles.map((f) => `\`${f}\``).join(', ') : 'none (existing config kept)'}`,
    '',
    '## Read First',
    '- Read `docs/DIRECTOR_CONSOLE.md` and `studio.config.json` in this repo.',
    `- Read \`${paths.toolRoot}/docs/agent/EXISTING_PROJECT.md\` and \`${paths.toolRoot}/docs/agent/CUSTOM_TABS.md\`.`,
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
    '1. **Tier 0 Check (Zero Code Changes):** Confirm `studio.config.json` paths (`assetsDir`, `dataDir`, `commands.play`, `commands.linter`) match how this project actually builds and runs. Fix any mismatches in `studio.config.json`.',
    `2. **Tier 1 Bindings (Playtest Captures):** Propose and wire a minimal \`\\\` (silent) and \`F10\` (pause+snap) capture hotkey:${
      req.engine === 'phaser'
        ? ' snapshot the canvas and `POST` `{ pngBase64, meta }` to `http://127.0.0.1:4174/api/captures/ingest` (see `STACK_PHASER.md`).'
        : req.engine === 'three'
          ? ' render and `POST` `renderer.domElement.toDataURL(\'image/png\')` + `meta` to `http://127.0.0.1:4174/api/captures/ingest` (see `STACK_THREE.md`).'
          : req.engine === 'web'
            ? ' snapshot the canvas and `POST` `{ pngBase64, meta }` to `http://127.0.0.1:4174/api/captures/ingest`.'
            : req.engine === 'monogame'
              ? ' write `docs/captures/playtest_<timestamp>.png` and optional companion `.meta.json` directly on disk (see `STACK_MONOGAME.md`).'
              : ' write `docs/captures/playtest_<timestamp>.png` and optional companion `.meta.json` directly on disk.'
    }`,
    '3. **Tier 2 Studio Mutation (Custom Tabs & MCP Discoverability):** After inspecting the game\'s mechanics and data files, propose **1–2 bespoke custom tabs** (`.director/tabs/*.tsx` using `@director/sdk`) that would make iterating on this specific game dramatically faster (e.g., level/wave/card/economy/physics inspector). Whenever authoring a custom tab, populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`) and optionally `_<slug>.mcp.ts` (`summarize(ctx)`), and verify via MCP `custom_tabs_inspect` so future sessions automatically discover it.',
    '',
    'Start by inspecting the repo and replying with your concise integration plan (Tiers 0–2) and which custom tabs you recommend.'
  );

  return lines.join('\n').trim() + '\n';
}
