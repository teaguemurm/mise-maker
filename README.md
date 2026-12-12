# Mise Maker

A harness-agnostic, AI-extensible **local game studio companion** for agent-native game development. Works seamlessly with **Claude Code**, **Cursor**, **Codex**, **Antigravity**, or any coding agent — with **zero mandatory plugins or Python dependencies** and a **local bundled MCP server** that launches automatically with the web console.

Four flagship stacks are supported out of the box with full playtest capture, live telemetry, World & Scene sync, and tuning parity:
- **TypeScript + Phaser (Vite)** — 2D web flagship: instant browser hot-reload, JSON tuning, live `\` / `F10` screenshot + metadata capture (`POST /api/captures/ingest`), and live SSE scene sync — needs only Node.js.
- **TypeScript + Three.js (Vite)** — 3D web flagship: `.glb` assets, 3D **World & Scene** live SSE transform sync, and `\` / `F10` captures (`POST /api/captures/ingest`).
- **C# + MonoGame** — mature native 2D/3D flagship: stable cross-platform desktop API, fast `dotnet` builds/tests, raw `assets/` + JSON tuning, native `docs/captures/`, and live SSE scene sync.
- **Rust + Bevy** — systems native 2D/3D flagship: native window, validated JSON/RON tuning via `data_codec`, native `docs/captures/` screenshots, and optional `--capture-views` + `bevy_remote` live RPC.

---

## Quickstart (3 Steps)

**Prerequisite:** Node.js **≥ 22.6** (`node -v`).

### 1. Clone, install, and launch
```bash
git clone <repo-url> mise-maker
cd mise-maker
npm run setup
npm start
```
- **Web Studio UI:** `http://127.0.0.1:5173`
- **Local Sidecar API:** `http://127.0.0.1:4174`
- **Bundled MCP Server (Streamable HTTP — auto-launched with `npm start`):** `http://127.0.0.1:4174/mcp` *(also available over `stdio` via `npm run mcp` with read-only offline fallback)*

On a fresh checkout with no projects yet, Mise Maker boots cleanly into the **Welcome Launcher**, where you can create/attach a game or immediately explore the **4 Bundled Flagship Stack Demos** (`examples/` — with one-click **↺ Reset Demo** whenever you want to restore defaults):
- **Cinder Hop** (`examples/cinder-hop`, *TypeScript + Phaser 3 · 100% Open-Source CC0*) — 2D action-platformer showcasing 2D Sprite Lab, Action & Feel Lab (melee + ranged + movement), direct 2D Tilemap entity editing + Jump Ruler + live SSE sync, Performance snapshots & live probe (`docs/perf/`), staging seeds, and live `\` captures.
- **Sunstone Keep (3D)** (`examples/sunstone-keep`, *TypeScript + Three.js · 100% Open-Source CC0*) — Playable 3D low-poly courtyard diorama (Kenney Mini Dungeon) showcasing the 3D **World & Scene** editor (`W`/`E`/`R` transform gizmos, basic properties, live real-time SSE sync into the running 3D game window), interactive `.glb` asset inspection, and `\` captures.
- **Hexbound** (`examples/hexbound`, *C# + MonoGame · 100% Generated*) — Turn-based hex tactics & cards showcasing raw `assets/`/`data/` MonoGame loading (no MGCB lock-in), live SSE unit sync, native `docs/captures/`, `dotnet test`, Balance & Curves outliers, Before/After Simulation diffing + live `▶ Run Sim`, TOML tuning, and an MCP-ready custom tab (`.mise-maker/tabs/deck-curve.tsx` + `_deck-curve.mcp.ts`).
- **Lantern Ward** (`examples/lantern-ward`, *Rust + Bevy · Mixed CC0 + Generated + 3D*) — Top-down sanctuary mystery showcasing Narrative Graph (clean dialogue + WIP linter warnings), directly editable Room Blueprint `LevelDef`, native Bevy `\` captures + `--capture-views` + optional `--features brp`, 3D `.glb` turntable preview + seamless loop audio, custom Design Audit rubric, and mixed provenance/`CREDITS.md`.

### 2. Connect Your Coding Agent (MCP or Clipboard Prompts)
- **Bundled Local MCP (Recommended):** Already live at `http://127.0.0.1:4174/mcp` whenever `npm start` is running. Copy one-click configs for **Claude Code**, **Cursor**, **Codex**, or **Antigravity** right from **Settings (`,`) → Connect Your Agent (MCP)**, or run:
  ```bash
  claude mcp add --transport http mise-maker http://127.0.0.1:4174/mcp
  ```
  Your agent gets 14 focused tools (`mise_status`, `review_get_queue`, `review_inspect_capture` with inline PNG crops + world coordinates, `review_mark_addressed`, `performance_inspect`, `simulations_inspect`, `custom_tabs_inspect`, `game_data`, `game_control`, `capture_snap`, `run_studio_action`, `pipeline_get_rules`, etc.) — while **never being allowed to self-approve human verdicts**.
- **Zero-Setup Fallback:** Prefer not to wire MCP yet? Every tab still compiles into a single one-click **Copy Review Prompt** backed by `docs/review_ledger.json`.

### 3. Create or Attach a Game & Mutate the Studio Per Game
- **Create New Game:** Pick a stack (**TypeScript + Phaser**, **TypeScript + Three.js**, **C# + MonoGame**, **Rust + Bevy**, or **Custom**), optionally point at a **Local Asset Library folder** (pre-indexed into `docs/local_asset_inventory.json`), and scaffold `studio.config.json`, `pipeline.config.json`, `AGENTS.md`, `CLAUDE.md`, `.mise-maker/README.md`, and a tailored **Kickoff Prompt**.
- **Attach Existing Project:** Point at any existing game folder. Mise Maker auto-detects engine, assets, and data folders non-destructively (never overwriting existing `CLAUDE.md` / `AGENTS.md`), writes `docs/MISE_MAKER.md`, and generates a tiered **Integration Prompt**.
- **Self-Mutating Custom Tabs (`.mise-maker/tabs/*.tsx`):** Ask your agent (or use **Settings → + Build Custom Tab Prompt** / MCP prompt `author_custom_tab`) to build bespoke React + TypeScript tabs using `@mise-maker/sdk`. They compile on demand with `esbuild`, hot-reload live into the studio, report compile/runtime errors back to MCP for 1-turn self-healing, and declare `tabMeta.mcp` (+ optional `_<id>.mcp.ts` `summarize(ctx)` companions) so future LLM sessions automatically discover and use them.

---

## Workspaces Overview

- **6 Core Workspaces (Always On, Default for Every New Project):**
  - **Assets:** Pure-Node 2D, interactive 3D (`.glb`/glTF turntable), and Web Audio triage queue with SHA-256 automatic `re-review`, staging seed promotion, pitch stress-tester, and alpha/tile-seam checks.
  - **Tuning:** Schema-agnostic editor for JSON, RON (via `data_codec`), TOML, and YAML files under `data/`.
  - **World & Scene:** Direct 2D & 3D scene editor for moving, rotating, scaling, duplicating, deleting, and tweaking basic properties of placed objects (with Undo/Redo, non-destructive JSON/RON save, optional live preview sync to the running game window, and spatial review pins).
  - **Captures:** Live playtest screenshot inbox (`\` silent snap, `F10` pause+snap), drag-to-crop issue annotations, screen-to-world coordinate projection + optional **Repro State** snapshots, and **Before / After Swipe & Side-by-Side Comparison** for verification.
  - **Performance:** Frame-time timeline, hitch & phase attribution, live telemetry monitor (`/api/perf/ingest`), static asset/VRAM budgets, process RSS/CPU, and before/after benchmark diffs.
  - **Settings (`,`):** **Agent, MCP & Workspaces** (one-click MCP configs, custom tab prompt builder with 3 `@mise-maker/sdk` recipes), **Assets & Sourcing** (Local Asset Library + compliance policies), and the clearly optional **Python Finishing Add-On** (`uv`).
- **Human ↔ Agent Review Queue (Always Visible):**
  - Persistent two-bucket handoff badge (**Open for Agent** vs. **Ready for Your Re-Verify**) backed by `docs/review_ledger.json`, live SSE updates, `agent_fix` + `verification_capture` previews, project smoke-check status (`commands.verify`), and one-click **Approve / Re-open** — agents can never self-approve.
- **Unlimited Per-Game Custom Tabs (`.mise-maker/tabs/*.tsx`):** Game-specific tools built by your agent using 3 starter `@mise-maker/sdk` recipes and automatically exposed via MCP (`mise-maker://custom-tabs/<id>`).
- **Optional Starter Labs (Lazy-Loaded Examples, Off by Default):**
  - Toggleable reference examples (**Design Audit**, **Balance & Curves**, **Simulations**, **Narrative Graph**, **2D Sprite Lab**, **Action & Feel Lab**) tucked inside Settings for inspiration or quick prototyping.

---

## Repository Boundary
- **`mise-maker` (this repo):** 100% Node.js web studio UI (`studio/`), local API sidecar + bundled MCP server (`studio/server/`), single-source capability registry (`studio/src/shared/capabilities.ts`), harness-agnostic agent guides (`docs/agent/`), strictly optional Python finishing add-on (`addons/python-finishing/`), and three tiny zero-dependency demo/test micro-games (`examples/`).
- **Any Game Repo (`<game-dir>/`):** Pure game code, declarative `data/`, `assets/`, `studio.config.json`, `pipeline.config.json`, `AGENTS.md` / `CLAUDE.md`, `docs/GAME_DESIGN.md`, `docs/review_ledger.json`, `docs/captures/`, `docs/perf/`, `docs/simulations/`, and per-game custom tabs in `.mise-maker/tabs/*.tsx`.

---

## Launching Against a Specific Project (Optional)
```bash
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

## Docs & Optional Integrations
- **[docs/agent/MCP.md](docs/agent/MCP.md):** Local bundled MCP server setup (Streamable HTTP + `stdio`), 14 tools, resources, prompts, and `tabMeta.mcp` / `_<id>.mcp.ts` custom tab discovery contract.
- **[docs/agent/WORKFLOW.md](docs/agent/WORKFLOW.md):** Harness-agnostic workflow, MCP-first loop, and ledger contract.
- **[docs/agent/CUSTOM_TABS.md](docs/agent/CUSTOM_TABS.md):** Per-game `.mise-maker/tabs/*.tsx`, `@mise-maker/sdk`, `tabMeta.mcp`, and computed summary companions.
- **[docs/agent/PERFORMANCE.md](docs/agent/PERFORMANCE.md):** Live performance telemetry probe (`/api/perf/ingest`), repeatable benchmark snapshots, and static asset/VRAM budgets.
- **[docs/agent/ASSET_PIPELINE.md](docs/agent/ASSET_PIPELINE.md):** Bring-Your-Own asset generation pipeline contract & blueprints.
- **[docs/agent/DESIGN_AUDIT.md](docs/agent/DESIGN_AUDIT.md)**, **[SIMULATIONS.md](docs/agent/SIMULATIONS.md)**, **[ACTION_FEEL.md](docs/agent/ACTION_FEEL.md)**, **[NARRATIVE.md](docs/agent/NARRATIVE.md)**, **[WORLD_GRID.md](docs/agent/WORLD_GRID.md):** Optional lab data contracts.
- **[docs/agent/STACK_PHASER.md](docs/agent/STACK_PHASER.md)**, **[STACK_THREE.md](docs/agent/STACK_THREE.md)**, **[STACK_MONOGAME.md](docs/agent/STACK_MONOGAME.md)**, & **[STACK_BEVY.md](docs/agent/STACK_BEVY.md):** Flagship stack blueprints.
- **[ARCHITECTURE.md](ARCHITECTURE.md):** System architecture, `studio.config.json` schema, MCP & anti-drift capability registry, and API routes.
- **[PIPELINE.md](PIPELINE.md):** Universal visual/audio finishing, pack ingest, and `CREDITS.md` tools (`uv` / Python).
- **[ROADMAP.md](ROADMAP.md):** Planned future capabilities and stabilization discipline.
- **Optional Antigravity Plugin:** `./scripts/install_plugin.sh` installs the optional Antigravity skill pack into `~/.gemini/config/plugins/indie-game-studio`.
