# Director's Console

A harness-agnostic, AI-extensible **local game studio companion** for agent-native game development. Works seamlessly with **Claude Code**, **Cursor**, **Codex**, **Antigravity**, or any coding agent — with zero mandatory plugins or Python dependencies.

Two flagship stacks are supported out of the box with full playtest capture and live tuning parity:
- **TypeScript + Phaser (Vite)** — instant browser hot-reload, JSON tuning, and live `\` / `F10` screenshot + metadata capture via `POST /api/captures/ingest` (needs only Node.js).
- **Rust + Bevy** — native window, JSON/RON tuning, native `docs/captures/` screenshots, and optional `--capture-views` + `bevy_remote` live RPC.

---

## Quickstart (3 Steps)

**Prerequisite:** Node.js **≥ 22.6** (`node -v`).

### 1. Clone, install, and launch
```bash
git clone <repo-url> director-console
cd director-console
npm run setup
npm start
```
Open **`http://127.0.0.1:5173`** (the local API sidecar runs on `http://127.0.0.1:4174`).

On a fresh checkout with no projects yet, Director's Console boots cleanly into the **Welcome Launcher**, where you can create/attach a game or immediately explore the **3 Bundled Demo Games** (`examples/`):
- **Cinder Hop** (`examples/cinder-hop`, *100% Open-Source CC0*) — 2D action-platformer showcasing 2D Sprite Lab, Action & Feel Lab (melee + ranged + movement), Tilemap + Tiled `.tmj` + Jump Ruler, staging seeds, and live `\` captures.
- **Hexbound** (`examples/hexbound`, *100% Generated*) — Turn-based hex tactics & cards showcasing Hex & Square tactical grids, Balance & Curves outliers, Before/After Simulation diffing + live `▶ Run Sim`, TOML tuning, and a custom `.director/tabs/deck-curve.tsx` tab.
- **Lantern Ward** (`examples/lantern-ward`, *Mixed CC0 + Generated + 3D*) — Top-down sanctuary mystery showcasing Narrative Graph (clean dialogue + WIP linter warnings), Room Blueprint `LevelDef`, 3D `.glb` + seamless loop audio, custom Design Audit rubric, and mixed provenance/`CREDITS.md`.

### 2. Create a New Game or Attach an Existing Repo
- **Create New Game:** Pick a flagship stack (**TypeScript + Phaser** or **Rust + Bevy**), optionally point at a **Local Asset Library folder** (pre-indexed into `docs/local_asset_inventory.json`), and create the folder. The wizard scaffolds `studio.config.json`, `pipeline.config.json`, `AGENTS.md`, `CLAUDE.md`, and `.director/README.md`, then generates a tailored **Kickoff Prompt**.
- **Attach Existing Project:** Point at any existing game folder. Director's Console auto-detects the engine, assets, and data folders non-destructively (never overwriting your existing `CLAUDE.md` / `AGENTS.md`), writes `docs/DIRECTOR_CONSOLE.md`, and generates a tiered **Integration Prompt**.

### 3. Paste the Prompt into Your Coding Agent & Evolve the Studio
Paste the generated prompt into **Claude Code**, **Cursor**, **Codex**, or **Antigravity**. As your game grows:
- Review assets, live JSON/RON tuning data, and cropped playtest captures inside Director's Console, then click **Copy Review Prompt** to hand structured feedback back to your agent.
- **Mutate the studio per game:** Ask your agent (or use **Settings → Workspace & Modules → + Build Custom Tab Prompt**) to author custom React + TypeScript tabs inside `<game-dir>/.director/tabs/*.tsx`. They compile on demand with `esbuild`, hot-reload live into the studio, and persist feedback straight into `docs/review_ledger.json` (`custom_reviews`).

---

## Repository Boundary
- **`director-console` (this repo):** Reusable web studio UI (`studio/`), local API sidecar (`studio/server/`), harness-agnostic agent guides (`docs/agent/`), optional Python asset pipeline tools (`tools/`), and three tiny zero-dependency demo/test micro-games (`examples/`).
- **Any Game Repo (`<game-dir>/`):** Pure game code, declarative `data/`, `assets/`, `studio.config.json`, `pipeline.config.json`, `AGENTS.md` / `CLAUDE.md`, `docs/GAME_DESIGN.md`, `docs/review_ledger.json`, `docs/captures/`, and per-game custom tabs in `.director/tabs/*.tsx`.

---

## Launching Against a Specific Project (Optional)
```bash
npm --prefix studio run dev -- --game-dir /path/to/your-game
# or:
STUDIO_GAME_DIR=/path/to/your-game npm start
```

---

## Docs & Optional Integrations
- **[docs/agent/WORKFLOW.md](docs/agent/WORKFLOW.md):** Harness-agnostic workflow & ledger contract.
- **[docs/agent/ASSET_PIPELINE.md](docs/agent/ASSET_PIPELINE.md):** Bring-Your-Own asset generation pipeline contract & blueprints (with one-click setup prompts in **Settings → Sourcing & Approaches**).
- **[docs/agent/CUSTOM_TABS.md](docs/agent/CUSTOM_TABS.md):** Per-game `.director/tabs/*.tsx` & `@director/sdk` authoring guide.
- **[docs/agent/STACK_PHASER.md](docs/agent/STACK_PHASER.md)** & **[docs/agent/STACK_BEVY.md](docs/agent/STACK_BEVY.md):** Flagship stack blueprints.
- **[ARCHITECTURE.md](ARCHITECTURE.md):** System architecture, `studio.config.json` schema, and API routes.
- **[PIPELINE.md](PIPELINE.md):** Universal visual/audio finishing, pack ingest, and `CREDITS.md` tools (`uv` / Python).
- **[ROADMAP.md](ROADMAP.md):** Planned future capabilities.
- **Optional Antigravity Plugin:** `./scripts/install_plugin.sh` installs the optional Antigravity skill pack into `~/.gemini/config/plugins/indie-game-studio`.
