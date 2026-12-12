---
name: mise-maker-dev-eval
description: >-
  Run a full "as-a-human-developer" end-to-end test and UX evaluation of Mise Maker by
  onboarding and building a real playable game in a sibling folder outside the repo,
  driving the Studio UI and live game via the visible browser subagent so the user can
  follow along live, and reporting bugs, UX friction, and missing features. Use when the
  user asks to test Mise Maker like a developer, run a full dogfood/onboarding evaluation,
  or build a test game to verify new Mise Maker features.
---

# Mise Maker — As-a-Developer End-to-End Evaluation

Use this runbook whenever testing Mise Maker by onboarding, building a real small game,
and exercising the Studio UI like a human developer.

## Core Constraints

1. **Always use the visible `browser` subagent (`invoke_subagent` with `TypeName: "browser"`):**
   - Drive both Mise Maker (`http://127.0.0.1:5173`) and the live running game (`http://127.0.0.1:5175`) through the `browser` subagent so the user can watch every step live in the browser pane.
   - Reuse the active `browser` subagent via `send_message` across consecutive steps of the same evaluation run so the user's open browser tab stays continuous.
   - **Do NOT silently fall back to headless Playwright scripts.** If the `browser` subagent runtime errors or times out, stop and report the block to the user before taking any workaround.
2. **Keep test games strictly outside `mise-maker` (Two-Repo Boundary):**
   - Always create the test game in a sibling directory (e.g., `/Users/.../Programming/<slug>`), never inside `mise-maker`.
   - Never commit test-game assets or logic into `mise-maker`.
3. **Evaluate honestly like a human developer:**
   - Note every console error, layout clip/wrap at typical laptop viewports (`1280×800`), confusing label, broken shortcut, missing affordance, or clunky workflow as you go.

---

## Step 1 — Clean Up Prior Test Games (If Requested) & Launch Studio

1. Stop any running managed game (`POST http://127.0.0.1:4174/api/game/stop`).
2. If cleaning up previous test games:
   - Remove the old sibling game directory (`rm -rf ../<old-slug>`).
   - Prune its entry from `~/.cache/mise-maker/projects.json` (and `~/.cache/dungeon-assets/projects.json` if present) and clear `lastActive` if it pointed there.
3. Ensure Mise Maker is running:
   - Check `http://127.0.0.1:4174/api/health`. If offline, start `npm start` as a daemon (`IsDaemon: true`) and confirm the clean startup banner prints Studio UI (`:5173`), Sidecar API (`:4174`), and MCP (`:4174/mcp`).

---

## Step 2 — Onboarding & New Game Creation (via `browser` Subagent)

Delegate to the `browser` subagent at `http://127.0.0.1:5173`:
1. Inspect the **Welcome Launcher**: verify clean copy, **Detected Nearby — Click to Attach** placement, standalone **60-Second Tour**, and **Bundled Demos** grid.
2. Click **+ Create New Game** and walk through Steps 1–3:
   - Pick the requested engine stack (`TypeScript + Three.js` for 3D, `TypeScript + Phaser` for 2D, etc.) and any relevant optional starter labs (e.g., `Narrative Graph`, `2D Sprite Lab`).
   - Set a fresh game title in the sibling parent folder.
   - Enable **Scaffold minimal runnable starter** on Step 3 and submit.
3. Verify **Step 4** stays mounted cleanly (`Created: <Title>`, `Active in Console ✓`, Kickoff Prompt visible), then click **Open <Title>**.
4. **Test `▶ Play` pre-flight before `npm install`:**
   - Click **▶ Play** in the top bar right after opening the freshly scaffolded game.
   - Verify Mise Maker catches missing `node_modules/`, logs a clear hint, and surfaces the **Install Dependencies** button in the **Game Output** drawer.
   - Click **Install Dependencies** inside the UI and wait for installation to finish cleanly.

---

## Step 3 — Build a Small Real Playable Game in the Sibling Folder

Build a compact, genuinely playable game in `../<slug>` that exercises Mise Maker's real data & asset contracts:
- **Real playable assets under `assets/`** (no inline-only procedural visuals/audio): `.glb` models (3D) or `.png` sprites/portraits/textures, `.wav` audio files, plus `assets/provenance.json` and `assets/CREDITS.md`. Keep one extra `.glb` or `.png` outside the project (e.g. `/tmp/`) to test live **+ Import** in the UI.
- **Data-driven worlds under `data/scenes/`:**
  - Include a top-level `camera` definition (`position`, `target`, `fov` for 3D; `position`, `width`, `height`, `zoom` for 2D) plus placed entities/lights/props.
- **Tuning & optional lab data under `data/`:**
  - At least one `data/tuning/*.json` file (numeric parameters for sliders/conflict testing).
  - If testing 2D Narrative / Sprites / Custom Tabs, add `data/dialogue/*.json` (with flags & one intentional linter trigger), `data/sprites/*.json`, or a small `.mise-maker/tabs/*.tsx` tab.
- **Live Mise Bridge in the game runtime (`src/miseBridge.ts`):**
  - `\` (silent) & `F10` (pause+snap) + SSE `mise/snap_capture` posting `{ pngBase64, meta }` to `POST http://127.0.0.1:4174/api/captures/ingest` with camera/viewport/player metadata.
  - Heartbeat to `POST http://127.0.0.1:4174/api/game/live-state` including full 2D or 3D `camera` telemetry.
  - Subscribe to `GET http://127.0.0.1:4174/api/scene/events` for live `transform` and `data_saved` reload.
  - Batch perf frames to `POST http://127.0.0.1:4174/api/perf/ingest` with explicit `project`, `engine`, `scene`, `drawCalls`, `triangles`, and `entities`.

---

## Step 4 — Human-Developer Studio Walkthrough (via `browser` Subagent)

Continue in the same `browser` subagent session and verify every workspace while taking visual evidence:

1. **Assets Tab:**
   - Rescan if needed; inspect visual (`Checker`/`Dark`/`Light` backdrops), audio (WAV duration/sample rate/peak dB + dark `Audition Volume` slider), and 3D `.glb` turntable (triangle/node counts).
   - Test **+ Import** (upload the staged `.glb`/`.png`) and verify it lands in `assets/`, auto-selects, and shows **Reveal in OS ↗**.
   - Leave at least one asset verdict (`Approve` / `Edit`).
2. **World & Scene (3D and/or 2D):**
   - Verify the authored **Game Camera** appears in the Outliner and renders its 3D frustum or 2D dashed viewport frame.
   - In 3D: toggle **Game Cam (C)** preview viewfinder, double-click an Outliner item / press `F` to focus, test **+ Add Object**, Eye/Lock toggles, numeric transform + single-step **Undo**, drop a Spatial Pin, and **Save**.
   - In 2D: verify initial viewport auto-fit + **Fit** button, **+ Add Object**, Eye/Lock toggles, and dragging an entity.
3. **Tuning & External-Edit Conflict Guard:**
   - Open `data/tuning/*.json`, test sliders/numeric fields and **Reveal ↗**.
   - While clean, edit the JSON file externally on disk and verify clean auto-sync (`Updated from disk` toast).
   - Make an unsaved local edit in the UI, edit the file externally on disk, and verify the **`Updated on disk`** conflict banner (`Reload from Disk` / `Keep My Edits`) appears and reloads cleanly.
4. **Enabled Optional Labs / Custom Tabs (if present):**
   - Verify **Narrative Graph** (Flow Graph linter, Playthrough flag propagation, clean header layout), **2D Sprite Lab** (animation playback, foot anchor), or custom tab rendering.
5. **Live Play, Live Camera, Capture Sessions, Archive & MCP Closed Loop:**
   - Click **▶ Play** in the top bar (confirming a fresh capture session folder starts) and open the running game URL in the browser subagent; move/play briefly and confirm zero browser errors.
   - Switch back to Studio **World & Scene** to confirm the live ghost camera tracks the running game.
   - Open **Captures**: click **Snap Now**, verify the screenshot lands in `docs/captures/<session>/` with camera metadata, drag-crop a region and add a review note, then verify via MCP (`review_inspect_capture` on the nested `<session>/<file>.png` path) that inline PNG crops + metadata come back cleanly.
   - Click **+ New Session**, snap into Session #2, then test **Archive** → **Archived (1)** → **Restore**.
   - Open **Performance → Live Monitor** and verify frames belong exclusively to the active project (`Draw Calls`, `Triangles`, `Entities`, zero foreign-project leakage).
6. **Stop the game** cleanly (`Stop` button or `POST /api/game/stop`).

---

## Step 5 — Report Findings

Write a concise evaluation artifact (`<Artifact Directory>/evaluation_report.md`) with:
- Pass/fail coverage table across all tested workspaces and new features.
- Bugs & regressions (grouped P0 / P1 / P2) with exact steps to reproduce.
- UI/UX friction observations and missing features noticed while working like a human developer.
- Verified screenshots from the `browser` subagent (`BROWSER_HOST_FACTS`) and note where the sibling test game lives so the user can inspect or remove it.
