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
  return toolRoot ? `${toolRoot.replace(/\/+$/, '')}/${rel}` : `director-console/${rel}`;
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
      `# Wire Director's Console: Monte Carlo & Simulation Lab`,
      '',
      `Project: ${hdr}`,
      '',
      `Please set up a lightweight headless Monte Carlo simulation harness for this game so we can inspect balance, matchup matrices, pacing variance, and before/after tuning diffs in Director's Console.`,
      '',
      `## Steps`,
      `1. Read the canonical snapshot schema in \`${doc}\`.`,
      `2. Build a fast, deterministic headless simulation script appropriate for this project's stack (reading live \`${dataDir}/\` data without duplicating game rules where possible) that runs N seeds across key matchups/scenarios.`,
      `3. Write timestamped JSON snapshots into \`docs/simulations/<timestamp>_<label>.json\` matching \`SimRunSnapshot\` (\`version: 1\`, \`meta\`, \`tuning_snapshot\`, \`kpis\`, \`alerts\`, \`entities\`, \`matrices\`, \`scenarios\`, \`distributions\`, \`drivers\`, \`smells\`).`,
      `4. Wire \`studio.config.json\` → \`commands.simulate\` so clicking **▶ Run Sim** in Director's Console runs the harness cleanly (respecting optional \`DIRECTOR_SIM_LABEL\`, \`DIRECTOR_SIM_SEEDS\`, \`DIRECTOR_SIM_SUITE\`, and \`DIRECTOR_SIM_OUT\` env vars).`,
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
      `# Wire Director's Console: Balance & Curves Workbench`,
      '',
      `Project: ${hdr}`,
      '',
      `The Balance & Curves Workbench works automatically on any array-of-objects inside \`${dataDir}/**/*.${ext}\`.`,
      '',
      `## Steps`,
      `1. Inspect our core game entities (cards, items, units, weapons, enemies, towers, upgrades, or economy tables).`,
      `2. Move hardcoded balance tables into clean declarative \`${dataDir}/*.${ext}\` files where each entry has a stable \`id\`, human \`name\`, optional category field (\`faction\`, \`rarity\`, \`tier\`, or \`type\`), and numeric tuning fields (e.g. \`cost\`, \`damage\`, \`hp\`, \`cooldown\`).`,
      `3. Keep the game reading those \`${dataDir}/\` files directly at runtime so designer nudges in Director's Console immediately take effect.`,
      `4. Verify the files load cleanly in Director's Console **Balance & Curves** and **Tuning** tabs.`,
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
      `# Wire Director's Console: Action & Feel Lab (Combat Timing)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please connect our combat/attack data to the **Action & Feel Lab** so we can scrub 60fps windup/active/recovery/parry frames, enemy telegraphs, and ranged/ability profiles.`,
      '',
      `## Steps`,
      `1. Read \`${doc}\` for the supported melee, ranged/projectile, ability, and enemy attack fields.`,
      `2. Create or adapt \`${dataDir}/combat/weapons.${ext}\` (and optionally \`${dataDir}/combat/enemies.${ext}\`) so runtime combat reads from those declarative files.${ext === 'ron' ? ' Expose `"weapons"` and `"enemies"` in `data_codec`.' : ''}`,
      `3. Verify both weapons and enemies appear cleanly in Director's Console **Action & Feel Lab** and run the project linter/tests.`,
    ].join('\n');

    const feelPrompt = [
      `# Wire Director's Console: Action & Feel Lab (Movement & Jump/Dash Feel)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please expose our character movement / platforming / dash feel parameters in \`${dataDir}/movement.${ext}\` so we can inspect jump arcs, coyote time, jump buffer, acceleration curves, and dash windows in Director's Console.`,
      '',
      `## Steps`,
      `1. Read the Movement & Feel schema section of \`${doc}\`.`,
      `2. Move movement feel constants (e.g. \`move_speed\`, \`accel\`, \`decel\`, \`jump_velocity\` or \`jump_height\`, \`gravity\`, \`fall_gravity_multiplier\`, \`coyote_ms\`, \`jump_buffer_ms\`, \`dash_speed\`, \`dash_duration_ms\`, \`dash_cooldown_ms\`) into \`${dataDir}/movement.${ext}\` and load it at runtime.`,
      `3. Verify the jump-arc and velocity curve render in Director's Console **Action & Feel Lab → Movement & Feel**.`,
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
      `# Wire Director's Console: Narrative, Dialogue & Quest Graph`,
      '',
      `Project: ${hdr}`,
      '',
      `Please store our branching dialogue, story events, or quest progressions as declarative node graphs so we can inspect flow topology, run flag-driven playthrough checks, catch dead ends, and leave per-node LLM feedback in Director's Console.`,
      '',
      `## Steps`,
      `1. Read \`${doc}\` for the lightweight narrative graph schema (\`nodes[]\` with \`id\`, \`speaker\`, \`text\`, \`choices[]\` with \`text\`, \`next\`, \`condition?\`, \`effects?\`).`,
      `2. Author or export our initial dialogue/event/quest files under \`${dataDir}/dialogue/*.${ext}\` (or \`${dataDir}/narrative/*.${ext}\` / \`${dataDir}/quests/*.${ext}\`) and read them at runtime.`,
      `3. Verify the graph renders cleanly with zero broken links in Director's Console **Narrative Graph**.`,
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
    const tilemapPrompt = [
      `# Wire Director's Console: 2D World & Grid Lab (Tilemap / Side-Scroller)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please wire our 2D levels into \`${dataDir}/levels/\` (or \`${dataDir}/maps/\`) so we can inspect tilemaps, test jump-arc clearance, and drop spatial review pins in Director's Console.`,
      '',
      `## Steps`,
      `1. Read the Tilemap / Side-Scroller section of \`${doc}\`.`,
      `2. Save levels as Tiled JSON (\`.tmj\` / \`.json\`), LDtk (\`.ldtk\`), or the simple \`{ id, name, tileSize, width, height, layers, entities }\` JSON format under \`${dataDir}/levels/\`.`,
      `3. Optionally include \`${dataDir}/movement.${ext}\` so the jump-arc ruler matches our real jump physics.`,
      `4. Verify the map renders cleanly in Director's Console **2D World & Grid**.`,
    ].join('\n');

    const gridPrompt = [
      `# Wire Director's Console: 2D World & Grid Lab (Tactical / Puzzle Grid)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please expose our board / puzzle / tactics maps under \`${dataDir}/levels/*.json\` so we can inspect square or hex layouts, terrain tags, unit placements, and leave exact \`(col, row)\` spatial feedback pins in Director's Console.`,
      '',
      `## Steps`,
      `1. Read the Tactical / Puzzle Grid section of \`${doc}\` (\`gridType: "square" | "hex"\`, \`cols\`, \`rows\`, \`tiles\`, \`entities\`, \`objectives\`).`,
      `2. Store our boards under \`${dataDir}/levels/\` (or \`${dataDir}/boards/\`) and load them at runtime.`,
      `3. Verify coordinates, terrain legend, and pins work in Director's Console **2D World & Grid**.`,
    ].join('\n');

    const roomPrompt = [
      `# Wire Director's Console: 2D World & Grid Lab (Room Blueprint)`,
      '',
      `Project: ${hdr}`,
      '',
      `Please wire our top-down room/dungeon levels to \`${dataDir}/levels/*.${ext}\` matching the Room Blueprint schema in \`${doc}\` (\`rooms\`, \`walls\`, \`gates\`, \`secret_walls\`, \`torches\`, \`spawns\`, \`pickups\`).${ext === 'ron' ? ' Expose `"level"` in `data_codec`.' : ''}`,
    ].join('\n');

    return {
      labId,
      contractDocRel: 'docs/agent/WORLD_GRID.md',
      expectedPath: `${dataDir}/levels/*.{json,tmj,ldtk,ron}`,
      primaryPrompt: tilemapPrompt,
      actions: [
        { id: 'levels:tilemap', label: 'Copy Tilemap Prompt', prompt: tilemapPrompt, primary: true },
        { id: 'levels:grid', label: 'Copy Tactical Grid Prompt', prompt: gridPrompt },
        { id: 'levels:rooms', label: 'Copy Room Blueprint Prompt', prompt: roomPrompt },
      ],
    };
  }

  if (labId === 'sprites') {
    const prompt = [
      `# Wire Director's Console: 2D Sprite Lab`,
      '',
      `Project: ${hdr}`,
      '',
      `Please create \`${dataDir}/sprites/*.${ext}\` descriptors matching \`SpriteSheetDef\` (\`id\`, \`name\`, \`texture\`, \`cell_width\`, \`cell_height\`, \`columns\`, \`rows\`, \`foot_anchor\`, \`clips[]\` with \`name\`, \`fps\`, \`loop_mode\`, \`frames\`, \`frame_boxes\`) so we can scrub animations, check foot anchors, and inspect hitboxes/hurtboxes in Director's Console.${ext === 'ron' ? ' Expose `"sprite"` in `data_codec`.' : ''}`,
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
      `# Wire Director's Console: Design Audit`,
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

  const fallback = `Wire up the "${labId}" lab for ${hdr}.`;
  return {
    labId,
    contractDocRel: null,
    expectedPath: `${dataDir}/**/*.${ext}`,
    primaryPrompt: fallback,
    actions: [{ id: `${labId}:default`, label: 'Copy Setup Prompt', prompt: fallback, primary: true }],
  };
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
