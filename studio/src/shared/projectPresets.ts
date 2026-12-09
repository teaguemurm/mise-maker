import type {
  CreateProjectRequest,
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

export const GENRE_PRESETS: GenrePreset[] = [
  {
    id: '2d-action-roguelike',
    label: '2D Action / Roguelike',
    genre: '2d-action-roguelike',
    summary: 'Top-down or isometric combat, sprite sheets, rooms & attack frames.',
    defaultTabs: ['assets', 'sprites', 'levels', 'combat'],
    defaultVisualStyle: 'pixel-art',
  },
  {
    id: '2d-platformer',
    label: '2D Platformer / Metroidvania',
    genre: '2d-platformer',
    summary: 'Side-scrolling movement, sprite animations, and interconnected rooms.',
    defaultTabs: ['assets', 'sprites', 'levels'],
    defaultVisualStyle: 'pixel-art',
  },
  {
    id: '2.5d-rpg',
    label: '2D Top-Down / RPG',
    genre: '2.5d-rpg',
    summary: 'Exploration, characters, dialogue or quests, and tiled world areas.',
    defaultTabs: ['assets', 'sprites', 'levels'],
    defaultVisualStyle: 'pixel-art',
  },
  {
    id: '3d-action-rpg',
    label: '3D Exploration / Action',
    genre: '3d-action-rpg',
    summary: '3D scenes, glTF models, lighting, and camera-driven playtests.',
    defaultTabs: ['assets'],
    defaultVisualStyle: 'lowpoly-3d',
  },
  {
    id: 'strategy-puzzle',
    label: 'Card / Strategy / Puzzle',
    genre: 'strategy-puzzle',
    summary: 'Tactical systems, UI-heavy boards, decks, turns, or grid puzzles.',
    defaultTabs: ['assets'],
    defaultVisualStyle: 'stylized-2d',
  },
  {
    id: 'sim-sandbox',
    label: 'Sim / Narrative / Sandbox',
    genre: 'sim-sandbox',
    summary: 'Systemic loops, builders, cozy sims, physics toys, or narrative games.',
    defaultTabs: ['assets'],
    defaultVisualStyle: 'minimal-procedural',
  },
  {
    id: 'other',
    label: 'Other / Custom',
    genre: 'other',
    summary: 'Define your own genre or hybrid perspective (rhythm, detective, VR, etc.).',
    defaultTabs: ['assets'],
    defaultVisualStyle: 'other',
  },
];

export interface EnginePreset {
  id: NewGameEngine;
  label: string;
  subtitle: string;
  defaultDataFormat: 'ron' | 'json';
  playCmd?: string[];
  linterCmd?: string[];
  captureViewsCmd?: string[];
  gitignoreLines: string[];
}

export const ENGINE_PRESETS: Record<NewGameEngine, EnginePreset> = {
  bevy: {
    id: 'bevy',
    label: 'Rust + Bevy',
    subtitle: 'Full Director Console support (native window, captures, optional BRP).',
    defaultDataFormat: 'json',
    playCmd: ['cargo', 'run'],
    linterCmd: ['cargo', 'test'],
    captureViewsCmd: ['cargo', 'run', '--', '--capture-views'],
    gitignoreLines: ['/target/', 'Cargo.lock', '**/*.rs.bk'],
  },
  web: {
    id: 'web',
    label: 'Web (TypeScript)',
    subtitle: 'Fast Canvas, Pixi, Phaser, or Three.js iteration in the browser.',
    defaultDataFormat: 'json',
    playCmd: ['npm', 'run', 'dev'],
    linterCmd: ['npm', 'run', 'typecheck'],
    gitignoreLines: ['node_modules/', 'dist/', '.vite/'],
  },
  godot: {
    id: 'godot',
    label: 'Godot 4',
    subtitle: 'GDScript / C# project paired with Director Console asset & review tools.',
    defaultDataFormat: 'json',
    playCmd: ['godot', '--path', '.'],
    gitignoreLines: ['.godot/', '*.translation'],
  },
  custom: {
    id: 'custom',
    label: 'Custom / Decide Later',
    subtitle: 'Engine-agnostic setup — choose your stack with the agent.',
    defaultDataFormat: 'json',
    gitignoreLines: [],
  },
};

export interface VisualStylePreset {
  id: NewGameVisualStyle;
  label: string;
  summary: string;
}

export const VISUAL_STYLE_PRESETS: VisualStylePreset[] = [
  {
    id: 'pixel-art',
    label: 'Crisp Pixel Art',
    summary: 'Nearest-neighbor texels, pixelize.py palette finishing, foot-anchored sheets.',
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
  { value: 'tier0-opensource', label: 'Open-Source / CC0 Packs First', sourceFlag: 'allow_open_source' },
  { value: 'tier0-drive', label: 'Reuse from Drive Library First', sourceFlag: 'allow_drive_reuse' },
  { value: 'tier0-paid', label: 'Scout Paid Packs First', sourceFlag: 'allow_paid_packs' },
  { value: 'tier1-mflux', label: 'Local AI Generation (mflux)', sourceFlag: 'allow_ai_generation' },
  { value: 'tier2-colab', label: 'Cloud GPU Batch / LoRA (Colab)', sourceFlag: 'allow_ai_generation' },
  { value: 'tier3-nano-banana', label: 'AI Hero Generation (Nano Banana)', sourceFlag: 'allow_ai_generation' },
];

export const AUDIO_DEFAULT_TIERS: SourcingTierChoice[] = [
  { value: 'tier0-opensource', label: 'Open-Source / CC0 Foley First', sourceFlag: 'allow_open_source' },
  { value: 'tier0-drive', label: 'Reuse from Drive Library First', sourceFlag: 'allow_drive_reuse' },
  { value: 'tier0-paid', label: 'Scout Paid Audio Packs First', sourceFlag: 'allow_paid_packs' },
  { value: 'tier2-tangoflux', label: 'AI Foley Generation (TangoFlux)', sourceFlag: 'allow_ai_generation' },
  { value: 'tier2-acestep', label: 'AI Music Loops (ACE-Step)', sourceFlag: 'allow_ai_generation' },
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

export function createDefaultProjectRequest(defaultParentDir = ''): CreateProjectRequest {
  const preset = GENRE_PRESETS[4]; // Strategy / Puzzle is a clean minimal non-roguelike default, easily switched
  return {
    title: '',
    slug: '',
    parentDir: defaultParentDir,
    genre: preset.genre,
    customGenre: '',
    tabs: [...preset.defaultTabs],
    engine: 'bevy',
    customEngine: '',
    dataFormat: 'json',
    sourcing: {
      allow_drive_reuse: true,
      allow_open_source: true,
      allow_paid_packs: false,
      allow_ai_generation: true,
      sync_to_drive: true,
    },
    defaultVisualTier: 'tier0-opensource',
    defaultAudioTier: 'tier0-opensource',
    visualStyle: preset.defaultVisualStyle,
    customVisualStyle: '',
    audioScope: 'sfx-only',
    customAudioScope: '',
    milestone: 'greybox-first',
    customMilestone: '',
    enableCaptureHotkey: true,
    enableCaptureViews: true,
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
  paths: { gameDir: string; toolRoot: string; savedReferenceFiles?: Array<{ rel: string; note?: string }> }
): string {
  const engine = ENGINE_PRESETS[req.engine];
  const style = VISUAL_STYLE_PRESETS.find((v) => v.id === req.visualStyle);
  const audioScope = AUDIO_SCOPE_OPTIONS.find((a) => a.id === req.audioScope);
  const milestone = MILESTONE_OPTIONS.find((m) => m.id === req.milestone);

  const genreDisplay =
    req.genre === 'other' && req.customGenre?.trim()
      ? `${req.customGenre.trim()} (\`${resolveGenreSlug(req)}\`)`
      : `\`${resolveGenreSlug(req)}\``;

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

  const enabledSources: string[] = [];
  const disabledSources: string[] = [];
  const sourceChecks: Array<[boolean, string]> = [
    [req.sourcing.allow_drive_reuse, 'Google Drive Asset Catalog reuse'],
    [req.sourcing.allow_open_source, 'Open-source / CC0 asset packs (Kenney, OpenGameArt, Freesound, Poly Pizza, etc.)'],
    [req.sourcing.allow_paid_packs, 'Paid packs (itch.io / asset stores — scout & link for approval)'],
    [req.sourcing.allow_ai_generation, 'AI asset generation (local mflux / Colab / Gemini / TangoFlux / ACE-Step)'],
  ];
  for (const [on, desc] of sourceChecks) {
    (on ? enabledSources : disabledSources).push(desc);
  }

  const allOptionalTabs = ['sprites', 'levels', 'combat'];
  const activeOptionalTabs = allOptionalTabs.filter((t) => req.tabs.includes(t));
  const disabledOptionalTabs = allOptionalTabs.filter((t) => !req.tabs.includes(t));

  const pitchBlock = req.pitch.trim()
    ? req.pitch.trim()
    : '[DESCRIBE YOUR GAME HERE — core loop, player fantasy, controls, mood/vibe, and any inspirations]';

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
      lines.push('- **Local reference files saved in repo** (inspect with `read_file` before designing or sourcing art):');
      for (const f of savedFiles) {
        const note = f.note?.trim() ? ` — ${f.note.trim()}` : '';
        lines.push(`  - \`${f.rel}\`${note}`);
      }
    }
    lines.push('- All references are also logged in `docs/REFERENCES.md`.');
    lines.push('');
  }

  lines.push(
    '## Workspace & Director\'s Console Setup (Already Configured)',
    `- **Game Directory:** \`${paths.gameDir}\``,
    `- **Director's Console Tooling:** \`${paths.toolRoot}\` (shared asset tools live under \`${paths.toolRoot}/tools/\`)`,
    `- **Config Files Created:** \`studio.config.json\` and \`pipeline.config.json\` are already initialized in the game directory.`,
    `- **Genre:** ${genreDisplay}`,
    `- **Engine / Stack:** ${engineDisplay}`,
    `- **Data Format:** \`${req.dataFormat}\`${
      req.dataFormat === 'json'
        ? ' (use clean JSON data files — do NOT build a `data_codec` RON bridge unless asked later)'
        : ' (expose a zero-Bevy `game_data` crate + `data_codec` binary matching `studio.config.json`)'
    }`,
    `- **Active Studio Tabs:** \`assets\`, \`tuning\`, \`captures\`, \`pipeline\`${activeOptionalTabs.length ? `, ${activeOptionalTabs.map((t) => `\`${t}\``).join(', ')}` : ''}`,
  );

  if (disabledOptionalTabs.length > 0) {
    lines.push(
      `- **Disabled Studio Tabs (Do NOT scaffold schemas for these unless requested):** ${disabledOptionalTabs.map((t) => `\`${t}\``).join(', ')}`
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

  lines.push(
    `- **Provenance & Review:** Keep all game assets inside \`assets/\`, log external pack provenance so \`assets/CREDITS.md\` stays accurate, and respect \`pipeline.config.json\` + \`docs/review_ledger.json\`.`
  );

  lines.push(
    '',
    '## First Milestone & Workflow',
    `- **Goal:** ${milestoneDisplay}`,
    '- **Step 1 (Design Doc):** Create a concise living `docs/GAME_DESIGN.md` covering the core loop, player controls, camera/readability rules, and immediate Milestone 1 scope before writing heavy code.',
    `- **Step 2 (Playable Build):** Wire the project so the configured play command (${engine.playCmd ? `\`${engine.playCmd.join(' ')}\`` : 'in `studio.config.json`'}) launches cleanly from the Director's Console **▶ Play** button.`
  );

  if (req.enableCaptureHotkey) {
    lines.push(
      '- **Playtest Screenshots:** Support a quick capture hotkey (`\\` by default, read from `studio.config.json` if desired) that saves PNG frames into `docs/captures/` so playtest feedback can be cropped and annotated in the console.'
    );
  }
  if (req.enableCaptureViews && req.engine === 'bevy') {
    lines.push(
      '- **Automated Self-Vision:** Support `--capture-views` to render verification screenshots into `docs/captures/`, and visually inspect them via `read_file` before asking me to review.'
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
    '- **Verification:** Run tests/typecheck and verify the app starts cleanly before inviting me to playtest.'
  );

  return lines.join('\n').trim() + '\n';
}
