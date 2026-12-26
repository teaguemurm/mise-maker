# Mise Maker

A harness-agnostic, AI-extensible **local game studio companion** for agent-native game development. Works seamlessly with **Claude Code**, **Cursor**, **Codex**, **Antigravity**, or any coding agent — with **zero mandatory plugins or Python dependencies** and a **local bundled MCP server** that launches automatically with the web console.

**[Website & Technical Handbook](https://teaguemurm.github.io/mise-maker/)** · **[Documentation Hub (`docs/README.md`)](docs/README.md)** · **[MCP Server Reference](docs/reference/mcp-reference.md)**

![Mise Maker Studio — Project Home & Human Quality Gate](docs/images/home-quality-gate.png)
*Project Home showing the Human Quality Gate, live MCP agent status, items ready for human sign-off, latest playtest frame, and smoke checks.*

Six flagship engine stacks ship with **7 runnable bundled demos** — with playtest capture, live telemetry, World & Scene sync, and tuning parity:
- **TypeScript + Phaser (Vite)** — 2D web engine: instant browser hot-reload, JSON tuning, live `\` / `F10` screenshot + metadata capture (`POST /api/captures/ingest`), and live SSE scene sync — needs only Node.js.
- **TypeScript + Three.js (Vite)** — 3D web engine: `.glb` assets, 3D **World & Scene** live SSE transform sync, and `\` / `F10` captures (`POST /api/captures/ingest`).
- **C# + MonoGame** — mature native 2D/3D engine: stable cross-platform desktop API, fast `dotnet` builds/tests, raw `assets/` + JSON tuning, native `docs/captures/`, and live SSE scene sync.
- **Rust + Bevy** — systems native 2D/3D engine: native window, validated JSON/RON tuning via `data_codec`, native `docs/captures/` screenshots, and optional `--capture-views` + `bevy_remote` live RPC.
- **Unity (C#)** — non-destructive `.meta`-safe integration: Unity Hub version detection, one-click `MiseBridge.cs` scaffolding for live Play Mode captures/logs/telemetry, and `Assets/` provenance tracking (`docs/agent/STACK_UNITY.md`).
- **Godot 4 (GDScript)** — direct `.tscn` scene parsing (no mirror plugin needed), 2.5D `Sprite3D` + `.glb` support, one-click `mise_bridge.gd` Autoload scaffolding, and macOS/Windows/Linux Godot Editor discovery (`docs/agent/STACK_GODOT.md`).

---

## Quickstart (3 Steps)

**Prerequisite:** Node.js **≥ 22.6** (`node -v`).

### 1. Clone, install, and launch
```bash
git clone https://github.com/teaguemurm/mise-maker.git
cd mise-maker
npm run setup
npm start
```
- **Web Studio UI:** `http://127.0.0.1:5173`
- **Local Sidecar API:** `http://127.0.0.1:4174`
- **Bundled MCP Server (Streamable HTTP — auto-launched with `npm start`):** `http://127.0.0.1:4174/mcp` *(also available over `stdio` via `npm run mcp` with read-only offline fallback)*

On a fresh checkout with no projects yet, Mise Maker boots cleanly into the **Welcome Launcher**, where you can create/attach a game or immediately explore the **7 Bundled Demos** (`examples/` — with one-click **↺ Reset Demo** whenever you want to restore defaults):
- **Cinder Hop** (`examples/cinder-hop`, *TypeScript + Phaser 3 · 100% Open-Source CC0*) — 2D action-platformer showcasing 2D Sprite Lab, Action & Feel Lab (melee + ranged + movement), direct 2D Tilemap entity editing + Jump Ruler + live SSE sync, Performance snapshots & live probe (`docs/perf/`), staging seeds, and live `\` captures.
- **Ashenvale Chronicles** (`examples/ashenvale-chronicles`, *TypeScript + Phaser 3 · Full-Scale 2D JRPG*) — Multi-map 2D JRPG showcasing World & Scene map editing, Narrative Graph dialogue & quest branching, Balance & Curves stat tables, 2D Sprite Lab, `dataFields` smart tuning widgets, and Performance telemetry.
- **Sunstone Keep (3D)** (`examples/sunstone-keep`, *TypeScript + Three.js · 100% Open-Source CC0*) — Playable 3D low-poly courtyard diorama (Kenney Mini Dungeon) showcasing the 3D **World & Scene** editor (`W`/`E`/`R` transform gizmos, basic properties, live real-time SSE sync into the running 3D game window), interactive `.glb` asset inspection, and `\` captures.
- **Hexbound** (`examples/hexbound`, *C# + MonoGame · 100% Generated*) — Turn-based hex tactics & cards showcasing raw `assets/`/`data/` MonoGame loading (no MGCB lock-in), live SSE unit sync, native `docs/captures/`, `dotnet test`, Balance & Curves outliers, Before/After Simulation diffing + live `▶ Run Sim`, TOML tuning, and an MCP-ready custom tab (`.mise-maker/tabs/deck-curve.tsx` + `_deck-curve.mcp.ts`).
- **Lantern Ward** (`examples/lantern-ward`, *Rust + Bevy · Mixed CC0 + Generated + 3D*) — Top-down sanctuary mystery showcasing Narrative Graph (clean dialogue + WIP linter warnings), directly editable Room Blueprint `LevelDef`, native Bevy `\` captures + `--capture-views` + optional `--features brp`, 3D `.glb` turntable preview + seamless loop audio, custom Design Audit rubric, and mixed provenance/`CREDITS.md`.
- **Driftline (Unity)** (`examples/driftline`, *Unity 6 C# · 100% Open-Source CC0 Kenney*) — 3D arcade circuit racer showcasing Unity’s **1-Way Read-Only 3D World Mirror** (`MiseSceneSync.cs` + Unity-native `(X, Y, Z)` spatial pins & hierarchy inspection), an interactive custom **Track Designer** tab (`.mise-maker/tabs/track-designer.tsx` + `_track-designer.mcp.ts`) feeding `TrackSplineBuilder.cs`, two-way `ScriptableObject` vehicle handling tuning (`MiseTuningSync.cs`), `MiseBridge.cs` captures/perf, and `.meta`-safe Kenney `.glb`/`.fbx`/`.ogg` asset review.
- **Ember Vale (2.5D)** (`examples/ember-vale`, *Godot 4 GDScript · 100% Open-Source CC0 Kenney*) — 2.5D HD-2D hybrid courtyard showcasing **direct `.tscn` scene parsing** (no mirror plugin required; Kenney `.glb` courtyard + `Sprite3D` pixel-art billboards + `CanvasLayer` HUD), live-editable `data/scenes/encounters.json` synced via SSE, `addons/mise_maker/mise_bridge.gd` Autoload captures/perf/logs/remote controls, and `.import`/`.uid`-safe asset triage.

### 2. Connect Your Coding Agent (MCP or Clipboard Prompts)
- **Bundled Local MCP (Recommended):** Already live at `http://127.0.0.1:4174/mcp` whenever `npm start` is running. Copy one-click configs for **Claude Code**, **Cursor**, **Codex**, or **Antigravity** (with a live **Agent Connected** indicator) right from the **Quickstart** drawer, **Settings (`,`)**, or the **Create New Game / Attach Existing Project** completion step, or run:
  ```bash
  claude mcp add --transport http mise-maker http://127.0.0.1:4174/mcp
  ```
  Your agent gets 16 focused tools (`mise_status`, `review_get_queue`, `review_inspect_capture` with inline PNG crops + world coordinates, `review_mark_addressed`, `asset_propose_options`, `asset_groups`, `performance_inspect`, `simulations_inspect`, `custom_tabs_inspect`, `game_data`, `game_control`, `capture_snap`, `run_studio_action`, `pipeline_get_rules`, etc.) — while **never being allowed to self-approve human verdicts**.
- **Zero-Setup Fallback:** Prefer not to wire MCP yet? Open **Review & Notes (`Q`)** or the top-bar **Review Queue** drawer and click **Copy for Agent** to copy a structured Markdown prompt compiled directly from `docs/review_ledger.json`.

### 3. Create or Attach a Game & Mutate the Studio Per Game
- **Create New Game:** Pick a stack (**TypeScript + Phaser**, **TypeScript + Three.js**, **C# + MonoGame**, **Rust + Bevy**, **Unity**, or **Custom**), optionally point at a **Local Asset Library folder** (pre-indexed into `docs/local_asset_inventory.json`), and scaffold `studio.config.json`, `pipeline.config.json`, `AGENTS.md`, `CLAUDE.md`, `.mise-maker/README.md`, and a tailored **Kickoff Prompt**.
- **Attach Existing Project:** Point at any existing game folder. Mise Maker auto-detects engine, assets, and data folders non-destructively (never overwriting existing `CLAUDE.md` / `AGENTS.md`), writes `docs/MISE_MAKER.md`, and generates a tiered **Integration Prompt**.
- **Self-Mutating Custom Tabs (`.mise-maker/tabs/*.tsx`):** Ask your agent (or use **Settings → + Build Custom Tab Prompt** / MCP prompt `author_custom_tab`) to build custom React + TypeScript tabs using `@mise-maker/sdk`. They compile on demand with `esbuild`, hot-reload live into the studio, report compile/runtime errors back to MCP for 1-turn self-healing, and declare `tabMeta.mcp` (+ optional `_<id>.mcp.ts` `summarize(ctx)` companions) so future LLM sessions automatically discover and use them.

---

## Example Workflows

### Workflow A — Zero-Setup Playtest & Triage (Ending with Copy Prompt)
*Best for trying Mise Maker in 2 minutes without configuring MCP.*

1. **Launch a demo:** In the **Welcome Setup Wizard** (or **Welcome Launcher**), click **Start Guided Test in Cinder Hop** (or **Start Tour**, Node.js only) and press **▶ Play** in the top bar.
2. **Capture an issue live:** While playing, spot a bug or feel tweak and press `\` (silent) or `F10` (pause + snap) — Mise Maker ingests a UI-included screenshot alongside its `.meta.json` (camera, world coordinates, and repro state) into `docs/captures/` and surfaces a **"Capture saved"** popup with **Inspect →**.
3. **Crop & annotate:** Open **Captures** (or click **Inspect →** on the capture popup), drag a marquee box over a runtime, hitbox, or rendering issue (static placement tweaks you can drag directly with gizmos in **World & Scene**), and leave a note (e.g., *"Slash VFX spawns behind the knight when facing left, and knockback clips the player into the wall"*). Optionally triage an asset in **Assets** (`E` for `edit`, `R` for `redo`).
4. **Copy the structured prompt:** Open **Review & Notes (`Q`)** or click **Review Queue** in the top-right bar, optionally arm **Playtest after fixes**, and click **Copy for Agent**. Mise Maker compiles every open crop path, world coordinate, verdict, and note from `docs/review_ledger.json` into one ready-to-paste Markdown prompt.
5. **Paste & verify:** Paste the prompt into **Claude Code**, **Cursor**, **Codex**, or **Antigravity**. Once your agent makes the fix, reload/playtest in Mise Maker and click **Approve**.

### Workflow B — Closed-Loop Iteration (Using Bundled Local MCP)
*Best for day-to-day development — zero copy-pasting, inline crop images, and structured human re-verification.*

1. **Wire MCP once:** Copy a config from the **Quickstart** drawer, **Settings (`,`)**, or the **Create / Attach Project** handoff screen (e.g. `claude mcp add --transport http mise-maker http://127.0.0.1:4174/mcp`), or simply ask your coding agent to connect to the local MCP server at `http://127.0.0.1:4174/mcp`. The live MCP status indicator in **Home**, **Review & Notes**, **Review Queue**, **Quickstart**, and **Settings** flips to cyan **Agent Connected** on the first handshake.
2. **Leave feedback naturally:** Playtest with **▶ Play**, snap with `\` or `F10`, crop issues in **Captures**, drop a spatial pin in **World & Scene**, leave a tuning note in **Tuning**, or jot a note in **Review & Notes (`Q`)** — all saved automatically to `docs/review_ledger.json`.
3. **Hand off with a one-liner:** Tell your coding agent: *"Check Mise Maker for open review items and fix them."*
4. **Agent executes the loop over MCP:**
   - Calls `mise_status` and `review_get_queue` to read all open human feedback (and checks `playtestAfterFixes` if armed).
   - Calls `review_inspect_capture` to view cropped PNGs inline with exact `world_pos`, nearby entities, and repro parameters (plus `game_control({ action: "logs" })` for runtime/browser errors).
   - Edits code or `data/` files, runs `run_studio_action({ action: "verify" })`, and optionally triggers `capture_snap` for a verification screenshot.
   - Calls `review_mark_addressed` with a fix summary (and optional `verificationCapture`), moving each item to **`re-review`** — agents can never self-approve human verdicts.
5. **Re-verify & approve:** **Review & Notes (`Q`)** and the top-bar **Review Queue** update live via SSE with a cyan **`N to verify`** badge. Review the fix summary (or drag the **Before / After** swipe slider in **Captures**) and click **Approve** or **Send back**.

---

## Workspaces Overview

| Human ↔ Agent Review Queue | Playtest Captures & Crop Triage |
| :---: | :---: |
| ![Two-Bucket Human and Agent Review Queue](docs/images/review-queue.png) | ![Captures tab with crop regions, repro state, and agent fixes](docs/images/captures-triage.png) |
| *Two-bucket sign-off: **Your Review** (agent fixes ready to verify) alongside **Agent Queue** — agents can never self-approve.* | *Annotate playtest frames with marquee crops, world coordinates, repro seeds, and Before/After verification.* |

| 2D / 3D World & Scene Editor | Assets & Audio Triage |
| :---: | :---: |
| ![World and Scene 3D editor in Sunstone Keep](docs/images/world-3d-scene.png) | ![Assets tab audio waveform and pitch-shift stress-tester](docs/images/assets-audio-triage.png) |
| *Move, rotate, scale, and tweak placed objects directly without calling an LLM — with live sync back to the running game.* | *Pure-Node 2D, 3D `.glb`, and Web Audio triage with pitch-shift stress-testing, SHA-256 re-review, and provenance tracking.* |

- **8 Core Workspaces (Default for Every New Project):**
  - **Home (`0`):** Project dailies feed, Human Quality Gate overview, recent agent activity, and git changed files mapped back to workspaces.
  - **Review & Notes (`Q`):** Full-page unified director triage desk (Ready to verify & Open for agent), persistent human notes, agent delivery log, inline verification capture previews, and opt-in playtest toggle.
  - **Assets (`1`):** Pure-Node 2D, interactive 3D (`.glb`/glTF turntable), and Web Audio triage queue with SHA-256 automatic `re-review`, staging seed promotion, pitch stress-tester, and alpha/tile-seam checks.
  - **Tuning (`2`):** Schema-agnostic editor for JSON, RON (via `data_codec`), TOML, and YAML files under `data/` with smart `dataFields` widgets.
  - **World & Scene:** Direct 2D & 3D scene editor for moving, rotating, scaling, duplicating, deleting, and tweaking basic properties of placed objects (with Undo/Redo, non-destructive JSON/RON save, optional live preview sync to the running game window, and spatial review pins).
  - **Captures:** Session-organized playtest screenshot & video clip inbox (`docs/captures/<session>/`, `\` silent snap, `F10` pause+snap), drag-to-crop issue annotations, screen-to-world coordinate projection + optional **Repro State** snapshots, session archiving, and **Before / After Swipe & Side-by-Side Comparison** for verification.
  - **Performance:** Frame-time timeline, hitch & phase attribution, live telemetry monitor (`/api/perf/ingest`), static asset/VRAM budgets, process RSS/CPU, and before/after benchmark diffs.
  - **Settings (`,`):** **Agent, MCP & Workspaces** (one-click MCP configs, custom tab prompt builder with `@mise-maker/sdk` recipes) and **Assets & Sourcing** (Local Asset Library, compliance policies, and pure-Node `assets/CREDITS.md` builder).
- **Top-Bar `Review Queue` Drawer (Always Reachable Alongside `Review & Notes`):**
  - Dual-column slide-over shortcut (**Your Review** for `re-review` sign-off on the left vs. **Agent Queue** + quick-add note composer on the right) backed by `docs/review_ledger.json`, live SSE updates, `agent_fix` + `verification_capture` previews, opt-in **Playtest after fixes** toggle, project smoke-check status (`commands.verify`), and **`Open full page →`** jumping to **Review & Notes (`Q`)** — agents can never self-approve.
- **Unlimited Per-Game Custom Tabs (`.mise-maker/tabs/*.tsx`):** Game-specific tools built by your agent using 3 starter `@mise-maker/sdk` recipes and automatically exposed via MCP (`mise-maker://custom-tabs/<id>`).
- **Optional Starter Labs (Lazy-Loaded Examples, Off by Default):**
  - Toggleable reference examples (**Design Audit**, **Balance & Curves**, **Simulations**, **Narrative Graph**, **2D Sprite Lab**, **Action & Feel Lab**) tucked inside Settings for inspiration or quick prototyping.

---

## Repository Boundary
- **`mise-maker` (this repo):** 100% Node.js web studio UI (`studio/`), local API sidecar + bundled MCP server (`studio/server/`), single-source capability registry (`studio/src/shared/capabilities.ts`), harness-agnostic agent guides (`docs/agent/`, including `STACK_UNITY.md` and `STACK_GODOT.md`), and seven demo/test micro-games (`examples/`).
- **Any Game Repo (`<game-dir>/`):** Pure game code, declarative `data/`, `assets/`, `studio.config.json`, `pipeline.config.json`, `AGENTS.md` / `CLAUDE.md`, `docs/GAME_DESIGN.md`, `docs/review_ledger.json`, `docs/captures/`, `docs/perf/`, `docs/simulations/`, and per-game custom tabs in `.mise-maker/tabs/*.tsx`.

---

## Launching Against a Specific Project (Optional)
```bash
# From inside any game repository (runs in the foreground with Ctrl+C to stop,
# or pass -d / --detach to run in the background and manage with stop/status/logs):
mise-maker open
mise-maker open -d && mise-maker status
mise-maker stop
# or in Node/JS games (uses .mise-maker/launch.mjs with zero hardcoded paths):
npm run mise

# Or from the mise-maker repo directly:
npm --prefix studio run dev -- --game-dir /path/to/your-game
# or:
STUDIO_GAME_DIR=/path/to/your-game npm start

# Standalone stdio MCP server (proxies to live sidecar when running, read-only disk fallback when offline):
npm run mcp -- --game-dir /path/to/your-game
```

---

## Testing & End-to-End Verification
```bash
# Fast zero-browser suite: unit tests, MCP tests, anti-drift guards & Tier 1 sidecar/SSE/MCP process E2E
npm test

# Typecheck + production UI build
npm run typecheck && npm run build

# One-time Chromium download for real browser E2E (Playwright)
npm run e2e:install

# Tier 2 Playwright browser E2E (isolated ports 4274/5273, never mutates examples/)
npm run test:e2e

# Interactive Playwright UI debugger
npm run test:e2e:ui

# Full suite (unit + Tier 1 E2E + typecheck + Tier 2 Playwright E2E)
npm run test:all
```

---

## Technical Documentation & Optional Integrations

- **[Technical Documentation Hub (`docs/README.md`)](docs/README.md):** Full human-readable handbook covering **what Mise Maker does** and **how it works under the hood**:
  - **[Getting Started & Mental Model](docs/getting-started/mental-model.md)** · **[Workspaces Guide](docs/workspaces/README.md)** · **[Under the Hood Architecture](docs/architecture/system-overview.md)**
  - **[Engine & Agent Integrations](docs/integrations/engines.md)** · **[Capabilities Reference](docs/reference/capabilities.md)** · **[MCP Reference](docs/reference/mcp-reference.md)** · **[Sidecar HTTP/SSE API Reference](docs/reference/api-routes.md)** · **[Config & File Contracts](docs/reference/config-and-files.md)**
- **Agent Contract Specs (`docs/agent/` — served over MCP via `mise-maker://docs/<file>`):**
  - **[MCP.md](docs/agent/MCP.md)**, **[WORKFLOW.md](docs/agent/WORKFLOW.md)**, **[CUSTOM_TABS.md](docs/agent/CUSTOM_TABS.md)**, **[PERFORMANCE.md](docs/agent/PERFORMANCE.md)**, **[ASSET_PIPELINE.md](docs/agent/ASSET_PIPELINE.md)**, **[DATA_FIELDS.md](docs/agent/DATA_FIELDS.md)**, **[DESIGN_AUDIT.md](docs/agent/DESIGN_AUDIT.md)**, **[SIMULATIONS.md](docs/agent/SIMULATIONS.md)**, **[ACTION_FEEL.md](docs/agent/ACTION_FEEL.md)**, **[NARRATIVE.md](docs/agent/NARRATIVE.md)**, **[WORLD_GRID.md](docs/agent/WORLD_GRID.md)**, **[STACK_PHASER.md](docs/agent/STACK_PHASER.md)**, **[STACK_THREE.md](docs/agent/STACK_THREE.md)**, **[STACK_MONOGAME.md](docs/agent/STACK_MONOGAME.md)**, **[STACK_BEVY.md](docs/agent/STACK_BEVY.md)**, **[STACK_UNITY.md](docs/agent/STACK_UNITY.md)**, **[STACK_GODOT.md](docs/agent/STACK_GODOT.md)**, & **[EXISTING_PROJECT.md](docs/agent/EXISTING_PROJECT.md)**.
- **[ARCHITECTURE.md](ARCHITECTURE.md):** Concise executive architecture summary at repo root.
- **[PIPELINE.md](PIPELINE.md):** Source-agnostic asset sourcing, provenance tracking, and pure-Node `CREDITS.md` pipeline.
- **[ROADMAP.md](ROADMAP.md):** Planned future capabilities and stabilization discipline.
- **[CONTRIBUTING.md](CONTRIBUTING.md) & [SECURITY.md](SECURITY.md):** Contributor workflow, anti-drift checks, and local-first security model.

---

## License
Mise Maker is licensed under the **[Apache License, Version 2.0](LICENSE)** (see also **[NOTICE](NOTICE)**).

- **Your games stay yours:** Games built with Mise Maker — including scaffolded configs, agent docs, and per-game custom tabs under `.mise-maker/tabs/` — are not restricted by Mise Maker's license.
- **Bundled demo assets:** Visual, 3D, and audio assets under `examples/*/assets/` are `CC0-1.0` (Kenney packs and synthesized starter assets); see each example's `assets/CREDITS.md` and `assets/provenance.json` for exact provenance.
