import type { StudioConfig } from './types.ts';

export interface SetupPromptAction {
  id: string;
  label: string;
  prompt: string;
  primary?: boolean;
}

export interface LabSetupBundle {
  labId: string;
  contractDocRel: string | null;
  expectedPath: string;
  primaryPrompt: string;
  actions: SetupPromptAction[];
}

function docPath(toolRoot: string | undefined, rel: string): string {
  return toolRoot ? `${toolRoot.replace(/\/+$/, '')}/${rel}` : `mise-maker/${rel}`;
}

function projectHeader(config: StudioConfig): string {
  const dirNote = config.gameDir ? ` (\`${config.gameDir}\`)` : '';
  return `**${config.title || config.project}**${dirNote} · genre: \`${config.genre || 'custom'}\` · data: \`${config.dataDir}/*.${config.dataFormat}\``;
}

export function buildLabSetupBundle(
  labId: string,
  config: StudioConfig,
  toolRoot?: string
): LabSetupBundle {
  const ext = config.dataFormat === 'json' ? 'json' : 'ron';
  const dataDir = config.dataDir || 'data';
  const hdr = projectHeader(config);

  if (labId === 'simulations') {
    const doc = docPath(toolRoot, 'docs/agent/SIMULATIONS.md');
    const prompt = [
      `# Wire Mise Maker: Monte Carlo & Simulation Lab`,
      '',
      `Project: ${hdr}`,
      '',
      `Please set up a lightweight headless Monte Carlo simulation harness for this game so we can inspect balance, matchup matrices, pacing variance, and before/after tuning diffs in Mise Maker.`,
      '',
      `## Steps`,
      `1. Read the canonical snapshot schema in \`${doc}\`.`,
      `2. Build a fast, deterministic headless simulation script appropriate for this project's stack (reading live \`${dataDir}/\` data without duplicating game rules where possible) that runs N seeds across key matchups/scenarios.`,
      `3. Write timestamped JSON snapshots into \`docs/simulations/<timestamp>_<label>.json\` matching \`SimRunSnapshot\` (\`version: 1\`, \`meta\`, \`tuning_snapshot\`, \`kpis\`, \`alerts\`, \`entities\`, \`matrices\`, \`scenarios\`, \`distributions\`, \`drivers\`, \`smells\`).`,
      `4. Wire \`studio.config.json\` → \`commands.simulate\` so clicking **▶ Run Sim** in Mise Maker runs the harness cleanly (respecting optional \`MISE_MAKER_SIM_LABEL\`, \`MISE_MAKER_SIM_SEEDS\`, \`MISE_MAKER_SIM_SUITE\`, and \`MISE_MAKER_SIM_OUT\` env vars).`,
      `5. Run an initial \`baseline\` simulation (e.g. 10–25 seeds) and confirm it appears in \`GET http://127.0.0.1:4174/api/simulations\`.`,
    ].join('\n');
    return {
      labId,
      contractDocRel: 'docs/agent/SIMULATIONS.md',
      expectedPath: 'docs/simulations/*.json (plus optional studio.config.json → commands.simulate)',
      primaryPrompt: prompt,
      actions: [{ id: 'simulations:harness', label: 'Copy Monte Carlo Harness Prompt', prompt, primary: true }],
    };
  }

  if (labId === 'balance') {
    const prompt = [
      `# Wire Mise Maker: Balance & Curves Workbench`,
      '',
      `Project: ${hdr}`,
      '',
      `The Balance & Curves Workbench works automatically on any array-of-objects inside \`${dataDir}/**/*.${ext}\`.`,
      '',
      `## Steps`,
      `1. Inspect our core game entities (cards, items, units, weapons, enemies, towers, upgrades, or economy tables).`,
      `2. Move hardcoded balance tables into clean declarative \`${dataDir}/*.${ext}\` files where each entry has a stable \`id\`, human \`name\`, optional category field (\`faction\`, \`rarity\`, \`tier\`, or \`type\`), and numeric tuning fields (e.g. \`cost\`, \`damage\`, \`hp\`, \`cooldown\`).`,
      `3. Keep the game reading those \`${dataDir}/\` files directly at runtime so designer nudges in Mise Maker immediately take effect.`,
      `4. Verify the files load cleanly in Mise Maker **Balance & Curves** and **Tuning** tabs.`,
    ].join('\n');
    return {
      labId,
      contractDocRel: null,
      expectedPath: `${dataDir}/**/*.${ext} (any array of objects with numeric stats)`,
      primaryPrompt: prompt,
      actions: [{ id: 'balance:data', label: 'Copy Balance Data Prompt', prompt, primary: true }],
    };
  }

  if (labId === 'combat') {
    const doc = docPath(toolRoot, 'docs/agent/ACTION_FEEL.md');
    const combatPrompt = [
      `# Wire Mise Maker: Action & Feel Lab (Combat Timing)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please connect our combat/attack data to the **Action & Feel Lab** so we can scrub 60fps windup/active/recovery/parry frames, enemy telegraphs, and ranged/ability profiles.`,
      '',
      `## Steps`,
      `1. Read \`mise-maker://docs/ACTION_FEEL.md#1-combat\` (or \`${doc}\`) for the supported melee, ranged/projectile, ability, and enemy attack fields.`,
      `2. Create or adapt \`${dataDir}/combat/weapons.${ext}\` (and optionally \`${dataDir}/combat/enemies.${ext}\`) so runtime combat reads from those declarative files.${ext === 'ron' ? ' Expose `"weapons"` and `"enemies"` in `data_codec`.' : ''}`,
      `3. Verify both weapons and enemies appear cleanly in Mise Maker **Action & Feel Lab** and run the project linter/tests.`,
    ].join('\n');

    const feelPrompt = [
      `# Wire Mise Maker: Action & Feel Lab (Movement & Jump/Dash Feel)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please expose our character movement / platforming / dash feel parameters in \`${dataDir}/movement.${ext}\` so we can inspect jump arcs, coyote time, jump buffer, acceleration curves, and dash windows in Mise Maker.`,
      '',
      `## Steps`,
      `1. Read \`mise-maker://docs/ACTION_FEEL.md#2-movement\` (or the Movement & Feel section of \`${doc}\`).`,
      `2. Move movement feel constants (e.g. \`move_speed\`, \`accel\`, \`decel\`, \`jump_velocity\` or \`jump_height\`, \`gravity\`, \`fall_gravity_multiplier\`, \`coyote_ms\`, \`jump_buffer_ms\`, \`dash_speed\`, \`dash_duration_ms\`, \`dash_cooldown_ms\`) into \`${dataDir}/movement.${ext}\` and load it at runtime.`,
      `3. Verify the jump-arc and velocity curve render in Mise Maker **Action & Feel Lab → Movement & Feel**.`,
    ].join('\n');

    return {
      labId,
      contractDocRel: 'docs/agent/ACTION_FEEL.md',
      expectedPath: `${dataDir}/combat/{weapons,enemies}.${ext} · ${dataDir}/movement.${ext}`,
      primaryPrompt: combatPrompt,
      actions: [
        { id: 'combat:attacks', label: 'Copy Combat Timing Prompt', prompt: combatPrompt, primary: true },
        { id: 'combat:feel', label: 'Copy Movement & Feel Prompt', prompt: feelPrompt },
      ],
    };
  }

  if (labId === 'narrative') {
    const doc = docPath(toolRoot, 'docs/agent/NARRATIVE.md');
    const prompt = [
      `# Wire Mise Maker: Narrative, Dialogue & Quest Graph`,
      '',
      `Project: ${hdr}`,
      '',
      `Please store our branching dialogue, story events, or quest progressions as declarative node graphs so we can inspect flow topology, run flag-driven playthrough checks, catch dead ends, and leave per-node LLM feedback in Mise Maker.`,
      '',
      `## Steps`,
      `1. Read \`${doc}\` for the lightweight narrative graph schema (\`nodes[]\` with \`id\`, \`speaker\`, \`text\`, \`choices[]\` with \`text\`, \`next\`, \`condition?\`, \`effects?\`).`,
      `2. Author or export our initial dialogue/event/quest files under \`${dataDir}/dialogue/*.${ext}\` (or \`${dataDir}/narrative/*.${ext}\` / \`${dataDir}/quests/*.${ext}\`) and read them at runtime.`,
      `3. Verify the graph renders cleanly with zero broken links in Mise Maker **Narrative Graph**.`,
    ].join('\n');
    return {
      labId,
      contractDocRel: 'docs/agent/NARRATIVE.md',
      expectedPath: `${dataDir}/{dialogue,narrative,quests}/*.${ext}`,
      primaryPrompt: prompt,
      actions: [{ id: 'narrative:graph', label: 'Copy Narrative Graph Prompt', prompt, primary: true }],
    };
  }

  if (labId === 'levels') {
    const doc = docPath(toolRoot, 'docs/agent/WORLD_GRID.md');
    const scene3dPrompt = [
      `# Wire Mise Maker: World & Scene (3D Scene Editor)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please store our 3D scene object placements in \`${dataDir}/scenes/*.${ext}\` so we can move, rotate, scale, and tweak basic object properties directly in Mise Maker **World & Scene** (with optional live game sync).`,
      '',
      `## Steps`,
      `1. Read \`mise-maker://docs/WORLD_GRID.md#1-3d-scene\` (or \`${doc}\`) for the 3D Scene schema (\`dimension: "3d"\`, \`objects[]\` with \`id\`, \`label\`, \`kind\`, \`position: [x, y, z]\`, \`rotation: [rx, ry, rz]\`, \`scale: [sx, sy, sz]\`, optional \`asset\` \`.glb\` path, and basic scalar properties).`,
      `2. Load the scene JSON at runtime and optionally subscribe to \`GET http://127.0.0.1:4174/api/scene/events\` (or \`mise/set_transform\` in Bevy) for live real-time preview while dragging gizmos.`,
      `3. Verify the 3D scene opens and saves cleanly in Mise Maker **World & Scene**.`,
    ].join('\n');

    const tilemapPrompt = [
      `# Wire Mise Maker: World & Scene (2D Tilemap / Side-Scroller)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please wire our 2D levels into \`${dataDir}/levels/\` (or \`${dataDir}/maps/\`) so we can inspect tilemaps, move placed entities directly, test jump-arc clearance, and drop spatial review pins in Mise Maker.`,
      '',
      `## Steps`,
      `1. Read \`mise-maker://docs/WORLD_GRID.md#2-2d-tilemap\` (or \`${doc}\`).`,
      `2. Save levels as Tiled JSON (\`.tmj\` / \`.json\`), LDtk (\`.ldtk\`), or the simple \`{ id, name, tileSize, width, height, layers, entities }\` JSON format under \`${dataDir}/levels/\`.`,
      `3. Optionally include \`${dataDir}/movement.${ext}\` so the jump-arc ruler matches our real jump physics.`,
      `4. Verify the map renders cleanly in Mise Maker **World & Scene**.`,
    ].join('\n');

    const gridPrompt = [
      `# Wire Mise Maker: World & Scene (Tactical / Puzzle Grid)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please expose our board / puzzle / tactics maps under \`${dataDir}/levels/*.json\` so we can inspect square or hex layouts, move units/objectives directly, and leave exact \`(col, row)\` spatial feedback pins in Mise Maker.`,
      '',
      `## Steps`,
      `1. Read \`mise-maker://docs/WORLD_GRID.md#3-tactical\` (or \`${doc}\`) for the Tactical / Puzzle Grid schema (\`gridType: "square" | "hex"\`, \`cols\`, \`rows\`, \`tiles\`, \`entities\`, \`objectives\`).`,
      `2. Store our boards under \`${dataDir}/levels/\` (or \`${dataDir}/boards/\`) and load them at runtime.`,
      `3. Verify coordinates, terrain legend, direct entity moves, and pins work in Mise Maker **World & Scene**.`,
    ].join('\n');

    const roomPrompt = [
      `# Wire Mise Maker: World & Scene (2D Room Blueprint)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please wire our top-down room/dungeon levels to \`${dataDir}/levels/*.${ext}\` matching \`mise-maker://docs/WORLD_GRID.md#4-top-down\` (or \`${doc}\`: \`rooms\`, \`walls\`, \`gates\`, \`secret_walls\`, \`torches\`, \`spawns\`, \`pickups\`).${ext === 'ron' ? ' Expose `"level"` in `data_codec`.' : ''}`,
    ].join('\n');

    return {
      labId,
      contractDocRel: 'docs/agent/WORLD_GRID.md',
      expectedPath: `${dataDir}/{scenes,levels,maps,boards}/*.{json,ron,tmj,ldtk}`,
      primaryPrompt: tilemapPrompt,
      actions: [
        { id: 'levels:scene3d', label: 'Copy 3D Scene Prompt', prompt: scene3dPrompt, primary: true },
        { id: 'levels:tilemap', label: 'Copy 2D Tilemap Prompt', prompt: tilemapPrompt },
        { id: 'levels:grid', label: 'Copy Tactical Grid Prompt', prompt: gridPrompt },
        { id: 'levels:rooms', label: 'Copy Room Blueprint Prompt', prompt: roomPrompt },
      ],
    };
  }

  if (labId === 'sprites') {
    const prompt = [
      `# Wire Mise Maker: 2D Sprite Lab`,
      '',
      `Project: ${hdr}`,
      '',
      `Please create \`${dataDir}/sprites/*.${ext}\` descriptors matching \`SpriteSheetDef\` (\`id\`, \`name\`, \`texture\`, \`cell_width\`, \`cell_height\`, \`columns\`, \`rows\`, \`foot_anchor\`, \`clips[]\` with \`name\`, \`fps\`, \`loop_mode\`, \`frames\`, \`frame_boxes\`) so we can scrub animations, check foot anchors, and inspect hitboxes/hurtboxes in Mise Maker.${ext === 'ron' ? ' Expose `"sprite"` in `data_codec`.' : ''}`,
    ].join('\n');
    return {
      labId,
      contractDocRel: null,
      expectedPath: `${dataDir}/sprites/*.${ext}`,
      primaryPrompt: prompt,
      actions: [{ id: 'sprites:sheets', label: 'Copy Sprite Lab Prompt', prompt, primary: true }],
    };
  }

  if (labId === 'design') {
    const doc = docPath(toolRoot, 'docs/agent/DESIGN_AUDIT.md');
    const prompt = [
      `# Wire Mise Maker: Design Audit`,
      '',
      `Project: ${hdr}`,
      '',
      `Read \`${doc}\`, create or sync \`docs/GAME_DESIGN.md\` with the current playable build, and write an evidence-backed design evaluation into \`docs/design_audit.json\` with quest-log-sized suggestions.`,
    ].join('\n');
    return {
      labId,
      contractDocRel: 'docs/agent/DESIGN_AUDIT.md',
      expectedPath: 'docs/GAME_DESIGN.md · docs/design_audit.json',
      primaryPrompt: prompt,
      actions: [{ id: 'design:audit', label: 'Copy Design Audit Prompt', prompt, primary: true }],
    };
  }

  if (labId === 'performance') {
    const doc = docPath(toolRoot, 'docs/agent/PERFORMANCE.md');
    const probePrompt = [
      `# Wire Mise Maker: Live Performance Telemetry Probe`,
      '',
      `Project: ${hdr}`,
      '',
      `Please add a lightweight dev-only performance probe to our game loop so Mise Maker's **Performance** tab can monitor real-time frame times, hitch spikes, phase breakdowns, and room/scene hotspots.`,
      '',
      `## Steps`,
      `1. Read \`mise-maker://docs/PERFORMANCE.md#3-live-ingest\` (or \`${doc}\`) for the live ingest contract and drop-in helper examples.`,
      `2. Measure wall-clock \`frame_ms\` and key named \`phases\` (e.g. \`physics\`, \`ai\`, \`particles\`, \`render\`) plus relevant counters (\`entities\`, \`draw_calls\`, \`particles\`, \`mem_mb\`) and the current \`scene\` / \`room_id\`.`,
      `3. Batch samples (~400ms flush interval) and POST to \`http://127.0.0.1:4174/api/perf/ingest\` (failing silently if the sidecar is offline, gated to dev builds only).`,
      `4. Verify live frames stream into Mise Maker **Performance → Live Monitor** and can be saved into \`docs/perf/\`.`,
    ].join('\n');

    const benchPrompt = [
      `# Wire Mise Maker: Repeatable Performance Benchmark Harness`,
      '',
      `Project: ${hdr}`,
      '',
      `Please add a deterministic stress benchmark script so we can compare before/after optimization snapshots in Mise Maker **Performance → Compare**.`,
      '',
      `## Steps`,
      `1. Read \`mise-maker://docs/PERFORMANCE.md#2-canonical\` (or \`${doc}\`) for the \`PerfRunSnapshot\` (\`version: 1\`) schema and \`MISE_MAKER_PERF_*\` env vars.`,
      `2. Create a repeatable stress benchmark scenario exercising our heaviest gameplay loop (many entities, particles, AI, or rendering load) and write a \`PerfRunSnapshot\` JSON to \`MISE_MAKER_PERF_OUT\` (or \`docs/perf/<timestamp>_<label>.json\`).`,
      `3. Wire \`studio.config.json\` → \`commands.benchmark\` so clicking **▶ Run Benchmark** in Mise Maker runs the harness cleanly.`,
      `4. Run an initial \`baseline\` snapshot and verify it loads in \`GET http://127.0.0.1:4174/api/perf\`.`,
    ].join('\n');

    const budgetPrompt = [
      `# Audit & Optimize Flagged Asset Performance Budgets`,
      '',
      `Project: ${hdr}`,
      '',
      `Please inspect \`GET http://127.0.0.1:4174/api/perf/budgets\` (and any flagged items in \`docs/review_ledger.json\` → \`perf_reviews\`) and optimize assets exceeding VRAM, texture dimension, uncompressed audio, or 3D triangle budgets without sacrificing visual quality.`,
    ].join('\n');

    return {
      labId,
      contractDocRel: 'docs/agent/PERFORMANCE.md',
      expectedPath: 'docs/perf/*.json · POST /api/perf/ingest · assets/ budgets',
      primaryPrompt: probePrompt,
      actions: [
        { id: 'performance:probe', label: 'Copy Runtime Perf Probe Prompt', prompt: probePrompt, primary: true },
        { id: 'performance:benchmark', label: 'Copy Benchmark Harness Prompt', prompt: benchPrompt },
        { id: 'performance:budgets', label: 'Copy Asset Budget Prompt', prompt: budgetPrompt },
      ],
    };
  }

  const fallback = `Wire up the "${labId}" lab for ${hdr}.`;
  return {
    labId,
    contractDocRel: null,
    expectedPath: `${dataDir}/**/*.${ext}`,
    primaryPrompt: fallback,
    actions: [{ id: `${labId}:default`, label: 'Copy Setup Prompt', prompt: fallback, primary: true }],
  };
}

export type AssetPipelineRecipeId =
  | 'cloud-api'
  | 'local-gpu'
  | 'packs-procedural'
  | 'custom-worker';

export interface AssetPipelineRecipe {
  id: AssetPipelineRecipeId;
  label: string;
  summary: string;
  placeholder: string;
}

export const ASSET_PIPELINE_RECIPES: AssetPipelineRecipe[] = [
  {
    id: 'cloud-api',
    label: 'Cloud API Generators',
    summary: 'OpenAI, Gemini, fal.ai, Replicate, ElevenLabs, or Meshy via .env API keys + local finishing.',
    placeholder: 'e.g. Gemini Imagen + ElevenLabs SFX, or OpenAI gpt-image-1',
  },
  {
    id: 'local-gpu',
    label: 'Local GPU / Apple Silicon',
    summary: 'ComfyUI, mflux, SD WebUI, or local audio tools running on your machine + palette/DSP finishing.',
    placeholder: 'e.g. Local ComfyUI on :8188 (Flux) + ffmpeg DSP',
  },
  {
    id: 'packs-procedural',
    label: 'CC0 Packs & Procedural Only',
    summary: 'Zero AI — Kenney / OpenGameArt / Freesound / local packs + procedural scripts + auto CREDITS.md.',
    placeholder: 'e.g. Kenney CC0 packs + procedural Web Audio SFX',
  },
  {
    id: 'custom-worker',
    label: 'Custom Cloud GPU / Worker',
    summary: 'Modal, RunPod, Hugging Face Endpoints, or custom batch workers wired to staging + finishing.',
    placeholder: 'e.g. Modal GPU worker for batch sprites + TRELLIS 3D',
  },
];

export interface BuildAssetPipelinePromptOptions {
  recipeId: AssetPipelineRecipeId;
  config: StudioConfig;
  customTools?: string;
  toolRoot?: string;
}

export function buildAssetPipelineSetupPrompt(opts: BuildAssetPipelinePromptOptions): string {
  const { recipeId, config, customTools, toolRoot } = opts;
  const doc = docPath(toolRoot, 'docs/agent/ASSET_PIPELINE.md');
  const recipe = ASSET_PIPELINE_RECIPES.find((r) => r.id === recipeId) || ASSET_PIPELINE_RECIPES[0];
  const hdr = projectHeader(config);
  const assetsDir = config.assetsDir || 'assets';
  const toolsNote = customTools?.trim()
    ? customTools.trim()
    : 'Ask me which API keys, local tools, or asset packs I have available if not already configured.';

  const recipeGuidance: Record<AssetPipelineRecipeId, string[]> = {
    'cloud-api': [
      '- Follow **Blueprint A (Cloud API Generators)** in the contract doc.',
      '- Scaffold a lightweight project-local generator script under `scripts/` (matching this repo\'s language/runtime) plus `.env.example` for API keys (never commit `.env`).',
      '- Normalize generated images/audio in your project script (consistent palette, sprite dimensions, LUFS loudness) and output reviewable files directly into `' + assetsDir + '/` (or `' + assetsDir + '/_staging/` for multi-seed selection).',
    ],
    'local-gpu': [
      '- Follow **Blueprint B (Local GPU / Apple Silicon)** in the contract doc.',
      '- Detect or verify the local server/CLI (e.g. ComfyUI, mflux, SD WebUI) and print a clear install/launch hint if unreachable.',
      '- Scaffold `scripts/` to read style prompts and settings from `pipeline.config.json`, preserve raw renders in a gitignored cache, and output finished files into `' + assetsDir + '/`.',
    ],
    'packs-procedural': [
      '- Follow **Blueprint C (Zero-AI Packs & Procedural Assets)** in the contract doc.',
      '- Keep `sourcing.allow_ai_generation` set to `false` in `pipeline.config.json`.',
      '- Track imported pack licenses in `assets/provenance.json` (run `rebuild-credits` to regenerate `assets/CREDITS.md`) and/or add a deterministic procedural asset script under `scripts/`.',
    ],
    'custom-worker': [
      '- Follow **Blueprint D (Custom Cloud GPU / Batch Worker)** in the contract doc.',
      '- Scaffold `scripts/` to package job manifests from `pipeline.config.json`, invoke the remote worker, download raw renders to a gitignored cache, and stage multi-seed candidates into `' + assetsDir + '/_staging/` for review.',
    ],
  };

  return [
    `# Set Up Custom Asset Pipeline: ${recipe.label}`,
    '',
    `Project: ${hdr}`,
    `Assets Directory: \`${assetsDir}/\``,
    `Preferred Tools / Providers: ${toolsNote}`,
    '',
    `Please set up a clean, reusable asset pipeline inside this game repo (without modifying \`mise-maker\` core files) wired to \`pipeline.config.json\` and the **Asset Review Gate**.`,
    '',
    '## Steps',
    `1. Read the Bring-Your-Own Asset Pipeline contract at \`${doc}\`.`,
    ...recipeGuidance[recipeId],
    `2. Update \`pipeline.config.json\` → \`target_tiers\` (\`visual\`, \`audio\`, \`model\`) so the **Asset Review Gate** dropdown lists our actual configured workflows and providers cleanly.`,
    `3. Run a quick smoke test producing one sample asset into \`${assetsDir}/\` (or \`${assetsDir}/_staging/\`) and verify it appears cleanly in Mise Maker **Asset Review Gate**.`,
    '4. Document the exact one-line commands in our repo\'s `README.md` or `AGENTS.md` so we can re-run or revise assets in place on demand.',
  ].join('\n');
}

export async function copyPromptText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch {
      return false;
    }
  }
}
