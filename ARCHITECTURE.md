# Director's Console — Architecture

## 1. Two-Repo Boundary (`director-console` vs. Game Repo)

`director-console` is strictly game-agnostic (with three small zero-dependency demo/fixture micro-games bundled under `examples/` for demos and automated tab testing, surfaced in the Welcome Launcher and Project Switcher). Every game connects to it via a single declarative `<game-dir>/studio.config.json` file:

```json
{
  "project": "cindervault",
  "title": "Cindervault",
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
- **Unified Ledger Persistence & Pure-Node Asset Scanner (`ledger.ts`, `nodeAssetScanner.ts`):** Atomic temp-file-rename read/write for `<game-dir>/docs/review_ledger.json` (including `custom_reviews[tabId]` for per-game custom tabs). Uses `uv run tools/asset_review.py` when `uv` is available and transparently falls back to a zero-dependency Node SHA-256 + image-dimension scanner when `uv` is absent. Also indexes optional user-configured local asset libraries (`POST /api/pipeline/scan-local-library`) into `docs/local_asset_inventory.json`.
- **Per-Game Custom Tabs Compiler (`customTabs.ts`):** Discovers `<game-dir>/.director/tabs/*.{tsx,ts,jsx,js}`, compiles each tab on demand with `esbuild` (externalizing `react`, `react/jsx-runtime`, and `@director/sdk` onto `window.__DIRECTOR_SDK__`), caches by `mtimeMs`, serves ESM bundles at `/api/custom-tabs/:id.js`, and hot-reloads on file edits via SSE (`/api/custom-tabs/events`).
- **Harness-Agnostic Agent Doc Scaffolder (`agentDocs.ts`):** Scaffolds `AGENTS.md`, `CLAUDE.md`, and `.director/README.md` for new projects, and non-destructively writes `docs/DIRECTOR_CONSOLE.md` + guarded `<!-- director-console:start/end -->` pointers when attaching existing repos.
- **Game Schema Bridge (`gameData.ts`):** Lists, reads, and writes JSON/TOML/YAML/RON files under `data/` (delegating RON conversion to `data_codec` when configured).
- **Bevy Remote Proxy (`bevyProxy.ts`):** Forwards JSON-RPC calls to `bevy_remote` (`127.0.0.1:15702`) with fast offline detection so the browser stays single-origin with zero CORS pain.
- **Allowlisted Local Action Runner (`commands.ts`):** Executes only hardcoded action IDs (`rescan`, `linter`, `capture-views`, `refinish-preview`, `promote-seed`) — never arbitrary shell strings — returning structured exit status and live stdout/stderr output.
- **Managed Game Process (`gameProcess.ts`) & Change Tracker (`changes.ts`):** Launches/stops/restarts `<game-dir>` via `studio.config.json`'s `commands.play` inside a detached POSIX process group with a 500-line timestamped stdout/stderr ring buffer (`/api/game/*`), and surfaces `git status` + ledger review counts (`/api/changes`).
- **Editable Asset Pipeline (`pipeline.ts`):** Reads/writes `<game-dir>/pipeline.config.json` (`/api/pipeline`), supports Local Asset Library folder reuse, discovers cached local LoRAs & palettes, exposes `assets/provenance.json` + `CREDITS.md` (`/api/pipeline/provenance`), and runs allowlisted `ingest-pack` & `rebuild-credits` commands.
- **Playtest Captures, Localhost Ingest & Live Watcher (`captures.ts`):** Watches `<game-dir>/docs/captures/` via `fs.watch` and pushes real-time Server-Sent Events (`/api/captures/events`), accepts localhost-only CORS PNG + `.meta.json` uploads from browser games like **TypeScript + Phaser** (`POST /api/captures/ingest`), lists screenshots enriched with companion `<name>.meta.json` engine snapshots (`/api/captures`), proxies live Bevy capture requests (`/api/captures/snap`), saves client-cropped cutouts to `docs/captures/_crops/<id>.png` (`/api/captures/crop`), and persists configurable playtest hotkeys into `<game-dir>/studio.config.json` (`PUT /api/config/capture`).

## 4. Bevy Remote Protocol (`bevy_remote`) Contract

Any Bevy game integrates with the Level Blueprint & Live Bridge tab by enabling `RemotePlugin` + `RemoteHttpPlugin` and exposing custom `director/*` RPC methods alongside standard `bevy/query` / `bevy/get`:
- `director/get_snapshot` → `{ level_id, camera, debug: { god_mode, show_gizmos, paused }, player, entities }`
- `director/teleport_camera` → params `{ x, y, zoom?, follow_player? }` moves the live Bevy camera.
- `director/teleport_player` → params `{ x, y }` teleports the player entity directly to any room/coordinate.
- `director/set_debug` / `director/step_frame` / `director/refill_vitals` / `director/respawn_enemies` → live playtest debug controls (God Mode, Bevy `Gizmos`, Pause & Step +1f, refill HP/stamina, respawn room enemies).
- `director/get_telemetry` / `director/clear_telemetry` → movement breadcrumbs, combat/parry/damage/death events, and per-room dwell timers rendered on the Level Blueprint.
- `director/capture_view` → params `{ name, x?, y?, zoom? }` triggers a native Metal screenshot into `<game-dir>/docs/captures/<name>.png`.
- `director/reload_data` → reloads RON definitions on demand.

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
1. **Core Workspaces (Always On):**
   - `assets`: Visual 2D / 3D / Audio triage, Web Audio pitch stress-tester, staging seed selector, alpha-cutout preview.
   - `tuning`: Schema-agnostic inspector & editor for all JSON, RON, TOML, and YAML files under `data/`.
   - `captures`: Live playtest screenshot inbox (SSE-synced, supporting both native disk captures and browser `POST /api/captures/ingest`), drag-to-crop region annotation, and screen-to-world coordinate projection.
   - `pipeline` (`,` — Settings): Workspace modules, custom tab prompt builder, Local Asset Library folder scanner, sourcing policies, visual/audio presets, and Pack Ingest + `CREDITS.md`.
2. **Optional Built-In Genre Labs (`studio.config.json` → `tabs`):**
   - `sprites`: 2D sprite-sheet grid slicer, foot-anchor crosshair, frame-by-frame hitbox/hurtbox overlays.
   - `levels`: Multi-elevation 2D room/wall/light/spawn map, spatial feedback pins, live Bevy camera teleport.
   - `combat`: 60fps Windup/Active/Recovery/Parry/Cancel frame scrubber, 2D reach/arc visualizer, stamina curve.
3. **Per-Game Custom Tabs (`<game-dir>/.director/tabs/*.tsx`):**
   - Authored by any coding agent following `docs/agent/CUSTOM_TABS.md` and importing from `react` + `@director/sdk` (`SplitInspector`, `CanvasStage`, `VerdictPanel`, `Lightbox`, `useHotkeys`, `useGameData`, `useCustomReview`, `assetUrl`).
   - Compiled via `esbuild` in the sidecar, hot-reloaded over SSE, isolated inside `CustomTabBoundary` (with **Copy Error for Agent**), and automatically persisted to `docs/review_ledger.json` (`custom_reviews`) + **Copy Review Prompt**.
