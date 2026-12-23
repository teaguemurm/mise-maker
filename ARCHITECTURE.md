# Mise Maker — Architecture

> **Looking for the full in-depth technical handbook?** See **[`docs/README.md`](docs/README.md)** and the deep-dive chapters under **[`docs/architecture/`](docs/architecture/system-overview.md)** (Process Topology, Real-Time Sync & Live Bridges, Data & Parity Engine, Review & Capture Engine, Custom Tabs Runtime, MCP & Anti-Drift, Security Boundaries, plus auto-generated [API Routes](docs/reference/api-routes.md) and [MCP Reference](docs/reference/mcp-reference.md)). This file serves as a concise repo-root executive summary.

## 1. Two-Repo Boundary (`mise-maker` vs. Game Repo)

`mise-maker` is strictly game-agnostic (with seven demo/fixture micro-games bundled under `examples/` — `cinder-hop`, `ashenvale-chronicles`, `sunstone-keep`, `hexbound`, `lantern-ward`, `driftline`, and `ember-vale` — surfaced in the Welcome Launcher and Project Switcher). Every game connects to it via a single declarative `<game-dir>/studio.config.json` file:

```json
{
  "project": "my-game",
  "title": "My Game",
  "genre": "2d-action-roguelike",
  "defaultLevel": "wing_01",
  "assetsDir": "assets",
  "dataDir": "data",
  "capturesDir": "docs/captures",
  "ledgerPath": "docs/review_ledger.json",
  "stagingDir": "assets/_staging",
  "bevyRemoteUrl": "http://127.0.0.1:15702",
  "tabs": ["assets", "sprites", "levels", "combat", "captures"],
  "capture": {
    "silentHotkey": "Backslash",
    "pauseHotkey": "F10",
    "autoFocusNew": true
  },
  "dataFormat": "ron",
  "codec": {
    "bin": "target/debug/data_codec",
    "buildCmd": ["cargo", "build", "-p", "game_data", "--bin", "data_codec"]
  },
  "commands": {
    "linter": ["cargo", "test", "-p", "game_data"],
    "captureViews": ["cargo", "run", "-p", "game_app", "--", "--capture-views"]
  }
}
```

## 2. Single Source of Truth for Declarative Data (No Custom TS RON Parser)

Rather than maintaining fragile regex/hand-written RON parsers in TypeScript, the sidecar delegates RON ↔ JSON conversion to the game's zero-Bevy Rust `game_data` binary (`data_codec`):
- `data_codec ron2json <kind> <path>` → emits validated JSON to stdout.
- `data_codec json2ron <kind> <path>` → validates JSON from stdin against the Rust `serde` structs and atomically writes pretty-formatted `.ron`.
- Games using plain JSON (`"dataFormat": "json"`) bypass the codec automatically.

## 3. Local API Sidecar (`studio/server/`)

A lightweight Node (≥ 22.6) TypeScript HTTP server (`127.0.0.1:4174`, proxied through Vite at `/api/*`) supporting **zero-project launcher boot** (boots cleanly with `ctx = null` when no game exists yet, activating on first Create/Attach/Switch):
- **Allowlisted File Streaming (`files.ts`):** Serves files strictly inside allowlisted root slots (`asset`, `raw`, `staging`, `capture`, `preview`) with path-traversal protection and full HTTP `206 Partial Content` `Range` support for instant audio scrubbing.
- **Unified Ledger Persistence & Pure-Node Asset Scanner (`ledger.ts`, `nodeAssetScanner.ts`):** Atomic temp-file-rename read/write for `<game-dir>/docs/review_ledger.json` (including `custom_reviews[tabId]` for per-game custom tabs). Zero-dependency Node SHA-256 + image-dimension scanner (supporting `.glb`/`.gltf`/`.fbx`/`.obj` and ignoring Unity `Library/`/`.meta` files). Also indexes optional user-configured local asset libraries (`POST /api/pipeline/scan-local-library`) into `docs/local_asset_inventory.json`.
- **Per-Game Custom Tabs Compiler & MCP Discovery (`customTabs.ts`):** Discovers `<game-dir>/.mise-maker/tabs/*.{tsx,ts,jsx,js}`, compiles each tab on demand with `esbuild` (externalizing `react`, `react/jsx-runtime`, and `@mise-maker/sdk` dynamically from `studio/src/shared/capabilities.ts`), parses optional `tabMeta.mcp` metadata, statically infers `useGameData` paths and `useCustomReview` usage, tracks browser runtime errors (`POST /api/custom-tabs/runtime-error`), evaluates `mcpReadiness`, executes optional `_<id>.mcp.ts` `summarize(ctx)` companions (`/api/custom-tabs/:id/mcp-summary`), caches by `mtimeMs`, serves ESM bundles at `/api/custom-tabs/:id.js`, and hot-reloads via SSE (`/api/custom-tabs/events`) while emitting MCP `notifications/resources/list_changed`.
- **Performance Profiler & Static Asset Budgets (`perf.ts`):** Watches `<game-dir>/docs/perf/*.json` via SSE (`/api/perf/events`), ingests live dev-probe frame batches over localhost CORS (`POST /api/perf/ingest`), freezes live buffers to snapshots (`POST /api/perf/live/save`), audits static disk/VRAM/mesh asset budgets (`/api/perf/budgets`), and samples live game process RSS/CPU (`/api/perf/process`).
- **Local Bundled MCP Server (`mcpProtocol.ts`, `mcpBackend.ts`, `mcpServer.ts`, `mcp.ts`):** Zero-dependency MCP JSON-RPC 2.0 server mounted automatically at **`http://127.0.0.1:4174/mcp`** (Streamable HTTP, also proxied at `5173/mcp`) whenever the web console runs, and additionally runnable over `stdio` via `npm run mcp` (proxying to the live sidecar when online, with read-only disk fallback when `--game-dir` is provided offline). Exposes 16 curated tools, multimodal inline PNG capture crops, dynamic `mise-maker://custom-tabs/<id>` and `mise-maker://docs/<file>` resources, 4 workflow prompts, and hard human-approval guardrails (`POST /api/ledger/agent-addressed`).
- **Single-Source Capabilities & Anti-Drift Sync (`studio/src/shared/capabilities.ts`, `GET /api/capabilities`, `mcpSync.test.ts`, `docsSync.test.ts`):** Canonical registries for `LEDGER_ALL_SECTIONS`, `ALLOWLISTED_STUDIO_ACTIONS`, `MISE_MAKER_SDK_EXPORTS`, and `BUILTIN_TABS_META`. Automated drift-guard tests fail `npm test` whenever a new ledger section, allowlisted action, `@mise-maker/sdk` export, built-in tab, MCP definition, or HTTP route drifts from MCP or the generated technical docs (`npm run docs:generate`).
- **Harness-Agnostic Agent Doc Scaffolder (`agentDocs.ts`):** Scaffolds `AGENTS.md`, `CLAUDE.md`, and `.mise-maker/README.md` for new projects, and non-destructively writes `docs/MISE_MAKER.md` + guarded `<!-- mise-maker:start/end -->` pointers when attaching existing repos.
- **Game Schema Bridge, Data Fields & Parity (`gameData.ts`, `dataFields.ts`, `sceneModel.ts`, `sceneParity.ts`):** Lists, reads, and writes JSON/TOML/YAML/RON files under `data/` (delegating RON conversion to `data_codec` when configured), resolves smart `dataFields` widget metadata, unifies 2D/3D scene editing, and audits World & Asset parity across runtime source, `data/`, and `assets/`.
- **Bevy Remote Proxy, Unity & Godot 4 Bridges (`bevyProxy.ts`, `unityEditor.ts`, `unityTemplates.ts`, `godotEditor.ts`, `godotTscn.ts`, `godotTemplates.ts`):** Forwards safe JSON-RPC calls to `bevy_remote` (`127.0.0.1:15702`) with fast offline detection, detects/opens matching Unity Hub editors from `ProjectVersion.txt` and scaffolds C# Unity bridge scripts, discovers Godot 4 binaries (including `/Applications/Godot*.app`), parses `.tscn` scenes directly (with `Sprite3D` 2.5D billboards and `TileMapLayer` support), and scaffolds the GDScript `mise_bridge.gd` Autoload.
- **Allowlisted Local Action Runner (`commands.ts`):** Executes only hardcoded action IDs (`rescan`, `linter`, `simulate`, `benchmark`, `capture-views`, `promote-seed`, `rebuild-credits`, `verify`, `parity-audit`) — never arbitrary shell strings — returning structured exit status and live stdout/stderr output.
- **Managed Game Process, Toolchain Preflight & Activity Store (`gameProcess.ts`, `toolchains.ts`, `changes.ts`, `activity.ts`):** Probes installed runtimes (`node`, `dotnet`, `cargo`, `godot`, Unity), surfaces guided/opt-in dependency setup (`/api/game/preflight`, `/api/game/setup`), launches/stops/restarts `<game-dir>` via `studio.config.json`'s `commands.play` inside a detached POSIX process group with a 500-line timestamped stdout/stderr/browser ring buffer (`/api/game/*`), surfaces `git status` + ledger review counts (`/api/changes`), and persists coalesced dailies events per project in `~/.cache/mise-maker/activity/`.
- **Editable Asset Pipeline (`pipeline.ts`):** Reads/writes `<game-dir>/pipeline.config.json` (`/api/pipeline`), supports Local Asset Library folder reuse, discovers cached local LoRAs & palettes, exposes `assets/provenance.json` + `CREDITS.md` (`/api/pipeline/provenance`), and runs pure-Node `rebuild-credits`.
- **Playtest Captures, Video Clips, Localhost Ingest & Live Watcher (`captures.ts`):** Watches `<game-dir>/docs/captures/` via `fs.watch` and pushes real-time Server-Sent Events (`/api/captures/events`), accepts localhost-only CORS PNG + `.meta.json` and video clip (`.mp4`/`.webm`/`.mov`, up to 100 MB) uploads from browser games (`POST /api/captures/ingest`, `POST /api/captures/ingest-media`), lists captures enriched with companion `<name>.meta.json` engine snapshots (`/api/captures`), proxies live Bevy capture requests (`/api/captures/snap`), saves client-cropped cutouts to `docs/captures/_crops/<id>.png` (`/api/captures/crop`), and persists configurable playtest hotkeys into `<game-dir>/studio.config.json` (`PUT /api/config/capture`).

## 4. Bevy Remote Protocol (`bevy_remote`) Contract

Any Bevy game integrates with the Level Blueprint & Live Bridge tab by enabling `RemotePlugin` + `RemoteHttpPlugin` and exposing custom `mise/*` RPC methods alongside standard `bevy/query` / `bevy/get`:
- `mise/get_snapshot` → `{ level_id, camera, debug: { god_mode, show_gizmos, paused }, player, entities }`
- `mise/teleport_camera` → params `{ x, y, zoom?, follow_player? }` moves the live Bevy camera.
- `mise/teleport_player` → params `{ x, y }` teleports the player entity directly to any room/coordinate.
- `mise/set_debug` / `mise/step_frame` / `mise/refill_vitals` / `mise/respawn_enemies` → live playtest debug controls (God Mode, Bevy `Gizmos`, Pause & Step +1f, refill HP/stamina, respawn room enemies).
- `mise/get_telemetry` / `mise/clear_telemetry` → movement breadcrumbs, combat/parry/damage/death events, and per-room dwell timers rendered on the Level Blueprint.
- `mise/capture_view` → params `{ name, x?, y?, zoom? }` triggers a native Metal screenshot into `<game-dir>/docs/captures/<name>.png`.
- `mise/reload_data` → reloads RON definitions on demand.

### Playtest Capture Hotkeys & `.meta.json` Contract
Any Bevy game can optionally read `capture.silentHotkey` (default `Backslash` / `\`) and `capture.pauseHotkey` (default `F10`) from `<game-dir>/studio.config.json` (configurable in the **Captures** tab). Pressing the capture hotkey saves `docs/captures/playtest_<timestamp>.png` alongside an optional companion `docs/captures/playtest_<timestamp>.meta.json` containing `{ captured_at, source, paused_on_capture, level_id, room_id, camera: { x, y, zoom }, viewport: { width, height }, player, entities }`. The sidecar detects new captures immediately via `fs.watch` and projects drawn crop boxes back into Bevy world coordinates when `camera` + `viewport` are present.

## 5. Locked Studio Design System (`studio/src/design/`)

Every tab is composed exclusively from shared dark-studio primitives so dynamically added genre tabs always share one visual language and keyboard/mouse grammar:
- `tokens.css` — dark studio surface hierarchy, crisp hairline borders, semantic verdict accents, nearest-neighbor image utilities, checkerboard alpha backdrop.
- `StudioShell` — top bar (project/genre badge, live Bevy status pill, allowlisted Command Action bar with live stdout toast, `Copy Review Prompt`, `Tool Feedback` popover, `?` hotkey trigger, tab switcher `1`–`4` with live badge counts).
- `SplitInspector` — consistent master-detail layout.
- `CanvasStage` — wheel zoom, drag pan, backdrop cycle (`dark`/`light`/`checker`/`crypt`), pixel grid toggle, fit/1×–8× zoom.
- `VerdictPanel` — Approve (`A`), Edit (`E`), Redo (`R`), Defer (`D`), modality-filtered Target Tiers, quick tags, **Feedback for Agent** note field, `previous_notes` history.
- `Lightbox` (`F` / `Esc`, `2×2` tile-seam `T`, backdrop `C`) and `HotkeyHelpModal` (`?`).
- Hooks: `useReviewLedger()`, `useBevyRemote()`, `useHotkeys()` (auto-disabled inside inputs/textareas).

## 6. Pluggable Tab Registry & Per-Game Custom Tabs (`studio/src/tabs/registry.ts`, `studio/src/sdk/index.ts`)

Tabs register as `{ id, label, shortcut, tier, genres, badgeCount, Component }` and compose three layers:
1. **Core Workspaces (`tier: "core"`):**
   - `home` (`0`): Project dailies feed, Human Quality Gate overview, recent agent activity, and changed files mapped to workspaces.
   - `review` (`q`): Unified director triage desk (Ready to verify & Open for agent), persistent human notes, agent delivery log, inline verification capture previews, and opt-in playtest toggle.
   - `assets`: Visual 2D / 3D / Audio triage, Web Audio pitch stress-tester, staging seed selector, alpha-cutout preview, and SHA-256 auto re-review.
   - `tuning`: Schema-agnostic inspector & editor for all JSON, RON, TOML, and YAML files under `data/` with smart `dataFields` widgets.
   - `levels` (**World & Scene**): Direct 2D & 3D scene editor (`Scene2DView`, `Scene3DView`, `WorldGridView`) for placement, rotation, scale, live game sync, and spatial review pins.
   - `captures`: Live playtest screenshot & video clip inbox (SSE-synced, native disk + browser ingest), drag-to-crop region annotation, and screen-to-world coordinate projection.
   - `performance`: Frame-time timeline, hitch & phase attribution, live telemetry monitor (`/api/perf/ingest`), static asset/VRAM budgets, process RSS/CPU, and before/after benchmark diffs.
   - `pipeline` (`,` — Settings): Workspace modules, **Connect Your Agent (MCP)** setup snippets, custom tab prompt builder & MCP readiness badges, Local Asset Library folder scanner, sourcing policies, visual/audio presets, and `CREDITS.md`.
2. **Optional Built-In Starter Labs (`studio.config.json` → `tabs`, toggleable starter examples):**
   - `design`: Living `docs/GAME_DESIGN.md` anchor, editable design rubric, and quest-log-sized agent self-analysis triage.
   - `balance`: Schema-agnostic cross-record scatter/curve plots, outlier highlights, and quick stat nudges across `data/`.
   - `simulations`: Monte Carlo run snapshots, matchup heatmaps, before/after tuning diffs, and live `▶ Run Sim`.
   - `narrative`: Auto-laid-out dialogue/quest flow graph, flag-driven playthrough preview, static dead-end linter, and per-node feedback.
   - `sprites`: 2D sprite-sheet grid slicer, foot-anchor crosshair, frame-by-frame hitbox/hurtbox overlays.
   - `combat`: 60fps Windup/Active/Recovery/Parry/Cancel frame scrubber, 2D reach/arc visualizer, and jump/dash/acceleration feel curves.
3. **Per-Game Custom Tabs (`<game-dir>/.mise-maker/tabs/*.tsx`):**
   - Authored by any coding agent following `docs/agent/CUSTOM_TABS.md` and importing from `react` + `@mise-maker/sdk`.
   - Declare optional `tabMeta.mcp` metadata (`whenToUse`, `dataFiles`, `reviewKeys`, `suggestedActions`, `llmGuidance`) and optional `_<id>.mcp.ts` (`summarize(ctx)`) computed summary companions so the bundled MCP server automatically evaluates and surfaces them to LLMs.
   - Compiled via `esbuild` in the sidecar, hot-reloaded over SSE, isolated inside `CustomTabBoundary` (reporting runtime errors to `/api/custom-tabs/runtime-error` + **Copy Error for Agent**), and automatically persisted to `docs/review_ledger.json` (`custom_reviews`) + MCP + **Copy Review Prompt**.
