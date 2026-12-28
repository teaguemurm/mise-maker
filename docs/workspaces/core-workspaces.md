# Core Workspaces

Mise Maker's **8 Core Workspaces** cover the complete day-to-day loop of reviewing, inspecting, tuning, editing, playtesting, profiling, and verifying a game alongside a coding agent.

---

## 1. Home (`home` · Shortcut `0`)

**Component:** [`ProjectHomeTab.tsx`](../../studio/src/tabs/ProjectHomeTab.tsx) · **API:** `GET /api/overview`, `POST /api/overview/seen`, `GET /api/changes`

Home is the project's **dailies feed and Human Quality Gate dashboard**:
- **Human Quality Gate Summary & Custom Tab Health:** Shows items waiting on your sign-off (`re-review`), open items waiting on your coding agent (`edit`/`redo`, or `N sync gaps` when drift exists), optional muted `N ignored` link when `assetsIgnore` patterns are active, and a quiet left-ruled error callout whenever any custom tab has a compile or runtime error.
- **Studio Sync Needed & Sync Prompt Drawer (`studio/server/studioDrift.ts`):** Collapsible Canary-ruled callout directly beneath the Review status bar surfacing noisy unreviewed vendor folders (1-click **`Exclude <pattern>`** with Undo), clipped `data-fields.json` slider bounds, missing static enum options, uncovered `data/*.json` files, and unlogged feature commits—paired with a **`Copy sync prompt`** drawer (`studio/src/shared/studioDriftPrompt.ts`) generating live Markdown instructions (also incorporating Change Triage `needsStudioSync` cues when active).
- **Optional Decision Model Change Triage (`HomeDecisionHero.tsx` & `ChangeReportView.tsx`):** When enabled in **Settings → Decision Model** (machine-local BYOK, zero repo writes), **Home** adds an adaptive **Decision Hero**: collapsing to a quiet 1-line **`Housekeeping only`** strip on `L0` changes, and expanding on `L1–L3` with a compact inline 2–4 step verification checklist, clickable **`▶ Play & Snap`** / **`Open Sync Prompt`** buttons, deep-linked workspace jumps (`since_checkin` path filter), and 1-click **`Move all N to Your Review`** batch reconciliation for unlogged open-item matches. Choose **Manual** mode (auto-check off, with on-demand **Check changes** / **↻ Check now** buttons) or **Auto** mode (fires after an agent finishes — `review_mark_addressed`, `verify`, git commit — or after 30s of quiet edits, never mid-edit); toggle inline anytime via **`Auto: On / Off`**. Switch to the **Change Report** tab for ranked workspace groups, folded plumbing, commit views, and raw calibrated probabilities.
- **Live SSE Refresh & Recent Activity:** Subscribes to `/api/ledger/events` and `/api/scene/events` (plus window focus) so external asset and data changes appear automatically without manual reloads. Powered by `ProjectActivityStore` (`studio/server/activity.ts`), coalescing rapid file edits and recording MCP tool calls, addressed review items, capture ingests, and verification runs—with an unread marker persisted via `POST /api/overview/seen`.
- **Since Last Check-In (`All changes` | `Uncommitted` | `Commits`):** Merges uncommitted `git status` edits with commits newer than `lastSeenAt` (falling back to the last 72h / max 5 commits on first visit) so committed features stay visible even on a clean working tree. Includes a dedicated **New playable assets since check-in** strip with 1-click **`Promote to Verify`** (`POST /api/ledger/assets/batch-status`, with Undo) and **`Review in Assets →`** (`since_checkin` filter), workspace-grouped file deltas, and expandable commit timelines with clickable file rows.
- **Suggested Lab Hints:** Surfaces context-aware suggestions when your repo contains data or commands matching an inactive Starter Lab (e.g., dialogue graphs, simulation snapshots, or `commands.simulate`).

---

## 2. Review & Notes (`review` · Shortcut `Q`)

**Component:** [`ReviewNotesTab.tsx`](../../studio/src/tabs/ReviewNotesTab.tsx) · **API:** `GET /api/ledger`, `POST /api/ledger/general-note`, `POST /api/ledger/agent-addressed`, `POST /api/ledger/queue-preferences`

The dedicated **Director's Review Desk** for the Human ↔ Agent loop (paired with the top-bar dual-column **Review Queue** slide-over drawer), organized into two focused active tabs plus a hidden-by-default collapsible archive:
- **Two-Tab Active Queue (`Your Review` | `Agent Review`):** Switch cleanly between **Your Review** (`re-review` — sign off agent fixes and proactive `Agent delivery` entries with **inline clickable issue & verification capture thumbnails**, Lightbox preview, commit pinning, inline **`Reply`** composer with **`Reply & Send Back`**, inline voice dictation, and a quiet **`Send back without note`** option, comment deletion with **Undo**, and one-click **Approve** / **Resolve**, auto-archiving captures once their final open issue is resolved) and **Agent Review** (quick-add **Add note for agent** composer with voice dictation at the top, followed by open items grouped by section where every item type—`General notes`, Captures, Assets, Tuning, World & Scene, Performance, and Custom Tabs—supports inline **`Comment`**, deletable threaded `replies[]`, and preserved `previous_agent_fixes[]`). Opens directly on **Your Review** whenever fixes await sign-off, or **Agent Review** when caught up.
- **Collapsible `Past & resolved reviews` Archive (Bottom, Hidden by Default):** Completed reviews across general notes, agent deliveries, resolved capture crops & whole-capture reviews, resolved spatial pins, and reviewed assets/tuning/custom items (excluding untouched bulk-approved assets) stay tucked inside a collapsible bottom archive (collapsed by default, auto-expanding on deep-links) with section filters (`All`, `Notes`, `Captures`, `Assets & World`), origin filters (`Any`, `Agent`, `You`), search across notes/summaries/commits, commit linking, inline **Undo**, and one-click **`Re-open`** / **`Reply & Re-open`** if a regression turns up later.
- **Opt-In `Playtest after fixes` Toggle:** Off by default (`queue_preferences.playtest_after_fixes`); when armed, signals both MCP (`review_get_queue` / `mise_status`) and **Copy for Agent** that you want the agent to launch/verify the running build and check runtime logs before handing back.

---

## 3. Assets (`assets` · Shortcut `1`)

**Component:** [`AssetReviewTab.tsx`](../../studio/src/tabs/AssetReviewTab.tsx) · **Backend:** `nodeAssetScanner.ts`, `assetReplace.ts`, `files.ts`, `pipeline.ts`

Pure-Node triage queue for **2D visuals**, **3D models**, and **audio** inside `assets/` (plus staging candidates in `assets/_staging/`):
- **2D Visuals (`.png`, `.jpg`, `.webp`, `.svg`, `.gif`):** Pixel-accurate nearest-neighbor rendering, alpha-checkerboard & dark/light backdrops, pixel-grid toggle, `2×2` tile-seam check (`T`), and automated warnings (e.g., dimensions, unreferenced assets).
- **3D Models (`.glb`, `.gltf`, `.fbx`, `.obj`):** Interactive Three.js turntable viewer with orbit/zoom, mesh/triangle/animation-clip inspection, and wireframe/lighting inspection.
- **Audio (`.wav`, `.ogg`, `.mp3`, `.flac`, `.m4a`):** Waveform preview (`GET /api/waveform`), HTTP `206` Range scrubbing, seamless-loop testing, and Web Audio **pitch stress-tester** to catch repetition fatigue.
- **Manual Asset Override (`Replace File…` & Stage Drag-and-Drop):** Swap any canonical asset directly in place with a local file (`POST /api/assets/replace`) without going through an LLM—via **`Replace File…`** in the inspector or row context menu, or by dropping a file directly onto the center preview stage. Safe drop-in swaps (same-format audio or same-dimension textures with clean git status) commit immediately with an Emerald banner and one-click **`Undo`** (`POST /api/assets/undo-replace`), while cross-format audio automatically transcodes via `ffmpeg` when installed. Potentially breaking swaps (resized 2D textures/sprites, 3D model swaps with missing `.glb` animation clips or `.obj` materials, uncommitted git edits, or active proposals) pause with a pre-write **Confirm Asset Replacement** dialog and can auto-queue an **`Integration`** check in `general_notes` while keeping the replaced asset itself **`Approved`** (`manual-provide`) so agents never overwrite it. For **Unity** projects (`engine: "unity"`), in-place override is intentionally restricted to safe drop-ins (**audio** and single-mode textures) while **3D models** and `spriteMode: 2` sliced sprite sheets defer to Unity Editor (`Reveal in OS ↗`) so `.meta` sub-asset links stay intact.
- **Agent-Proposed Multi-Option Comparison (`AssetOptionsStage.tsx`):** Agents can stage 1–12 candidate files in `assets/_staging/` and register them via MCP `asset_propose_options` (`POST /api/assets/propose-options`)—either replacing an existing asset or proposing a **brand-new** asset slot not yet in `assets/`. Filter by **`Options`**, compare side-by-side in **Contact Sheet Grid** (with `Compare Current`, synchronized backdrops, `2×2 Tile`, and in-card audio audition) or switch to **Focus** mode with a docked filmstrip (`1`–`9`, `0` Current, `G` Grid/Focus). Click **`Use Option & Approve`** (`POST /api/assets/promote-option`) to copy the winner into canonical `assets/`, merge optional provenance into `assets/provenance.json`, and clean up staging copies—or click **`None of these — Request another round`** to send comparative feedback back to the agent queue.
- **Sorting, Grouping & Git Change Tracking:** Sort the queue by **Date Modified** (`mtimeMs`), **Name**, **Type**, **Review Status**, or **File Size**; group by custom virtual **Groups** (e.g. `GunSFX`, `Character Models`, `Enemies` stored in `docs/review_ledger.json` without moving files on disk), **Folder**, **Type**, **Status**, or **Flat List**; bulk-assign selected assets or manage groups via the right-hand inspector, context menus, and MCP `asset_groups` (`POST /api/assets/groups`). Filter by **Git Changed** (`git_changed` / `git_status`) to isolate newly added or uncommitted assets from pre-existing pack files.
- **Automatic SHA-256 Re-Review:** Every scanned asset stores its SHA-256 hash in `docs/review_ledger.json`. Whenever a file changes on disk, `rescan` detects the hash mismatch and automatically transitions `approved` → `re-review`.
- **Upload & Provenance:** Drag-and-drop new asset uploads onto the asset list (`POST /api/assets/upload`) and provenance badges backed by `assets/provenance.json`.

---

## 4. Tuning (`tuning` · Shortcut `2`)

**Component:** [`TuningTab.tsx`](../../studio/src/tabs/TuningTab.tsx) · **Backend:** `gameData.ts`, `dataFields.ts`

Schema-agnostic structured inspector and editor for all declarative files under `data/`:
- **Multi-Format Support:** Reads and writes **JSON**, **TOML**, **YAML**, and **RON** (via the game's validated Rust `data_codec` binary so RON syntax and `serde` types stay 100% valid).
- **Smart Field Widgets (`dataFields`):** Projects can configure field metadata in `studio.config.json` (`dataFields`) or `.mise-maker/data-fields.json` (which takes precedence; see [`docs/agent/DATA_FIELDS.md`](../../docs/agent/DATA_FIELDS.md)) to upgrade raw JSON fields into rich editors:
  - `color` pickers, `asset` pickers (filtered by modality/prefix/extension), cross-file `ref` dropdowns (including `$self` lookups), `enum` & `tags` selectors, bounded `range` sliders with units, `vec` editors, and `readOnly` guards.
- **External Change Awareness & `Changed` Filter:** Detects when your coding agent edits, adds, or deletes a `data/` file on disk—auto-refreshing the file rail, surfacing a cyan **External File Changed** reload banner on the active file, and providing a **`Changed (N)`** filter toggle with quiet `+` / `~` git status markers per file.
- **Per-File Review Verdicts:** Attach `edit`/`redo` notes directly to `data_reviews` in `docs/review_ledger.json`.

---

## 5. World & Scene (`levels` · Core Editable Workspace)

**Components:** [`LevelBlueprintTab.tsx`](../../studio/src/tabs/LevelBlueprintTab.tsx), [`Scene2DView.tsx`](../../studio/src/tabs/Scene2DView.tsx), [`Scene3DView.tsx`](../../studio/src/tabs/Scene3DView.tsx), [`WorldGridView.tsx`](../../studio/src/tabs/WorldGridView.tsx) · **Shared Model:** `sceneModel.ts`, `worldGrid.ts`

Direct visual editor for 2D and 3D worlds authored in `data/{scenes,levels,maps,boards}/*.{json,ron,tmj,ldtk}`:
- **2D Editing (`Scene2DView` & `WorldGridView`):** Inspect and edit room blueprints, walls, lights, spawns, Tiled `.tmj` / LDtk tilemaps, and square/hex tactical grids. Includes a **Jump Ruler** overlay for platformer reach verification.
- **3D Editing (`Scene3DView`):** Interactive Three.js viewport with `W` (Move), `E` (Rotate), and `R` (Scale) transform gizmos, `.glb`/`.gltf` (plus best-effort `.fbx`/`.obj`) mesh rendering, camera frustum overlays, and property inspection.
- **Read-Only Unity World Mirror (2D & 3D):** For Unity projects (or any `.scene.json` carrying `"readOnly": true` / `"engine": "unity"`), World & Scene switches automatically into a streamlined **Read-Only Mirror** mode—hiding transform/save buttons, surfacing a clear **Read-only Unity mirror** banner with `Open in Unity ↗`, keeping Inspector values and Spatial Pins in Unity-native coordinates (left-handed `(X, Y, Z)` for 3D, Y-up world units for 2D with `Tilemap`, sliced `SpriteRenderer`, `Collider2D`, and orthographic camera support), and showing Unity hierarchy paths, prefab sources, tags/layers, and components alongside agent review verdicts.
- **Non-Destructive Saves, Live Discovery & Git Markers:** Supports multi-select, duplicate, delete, batch transforms, full Undo/Redo, and atomic writes back to the source JSON/RON file without stripping unknown game fields. Automatically discovers newly added scene/map files via SSE `/api/scene/events` and annotates uncommitted scenes with quiet `· new` / `· mod` indicators in the scene switcher.
- **Live Game Sync:** Moving or tweaking an entity broadcasts `POST /api/scene/live-transform` → SSE `/api/scene/events`, updating the running game window in real time when the game subscribes.
- **Spatial Review Pins:** Drop coordinate-anchored pins (`level_pins` in `docs/review_ledger.json`) anywhere in 2D or 3D space so agents know the exact `(x, y, z?, elevation, room_id)` of a layout issue.

---

## 6. Captures (`captures`)

**Component:** [`CapturesTab.tsx`](../../studio/src/tabs/CapturesTab.tsx) · **Backend:** `captures.ts`

Session-organized playtest media inbox for `docs/captures/`:
- **Dual Ingest Paths & UI-Included Default:** Watches `docs/captures/` on disk via `fs.watch` (for native MonoGame, Bevy, Unity, and Godot captures) **and** accepts direct localhost CORS uploads from browser games (`POST /api/captures/ingest` for PNG + `.meta.json`, `POST /api/captures/ingest-media` up to 100 MB for `.mp4`/`.webm`/`.mov` video clips and screenshots). By default (`capture.includeUi: true`, configurable in **Captures → Hotkeys**), screenshots include game UI/HUD overlays, and a game-agnostic **"Capture saved"** popup appears both in-game (via `GET /api/bridge/browser.js`, Unity `MiseBridge.cs`, Godot `mise_bridge.gd`, or Bevy `mise_bridge.rs`) and globally across all Studio tabs (with thumbnail + **Inspect →** deep-link).
- **Configurable Playtest Hotkeys:** Defaults to `\` (silent snap) and `F10` (pause + snap), stored in `studio.config.json` via `PUT /api/config/capture`.
- **Unified Numbered Shape Annotations & On-Image Comments:** Draw a **Box (`X`)**, **Circle (`O`)**, **Arrow (`V`)**, **Pin (`T`)**, or **Freehand (`D`)** directly on the screenshot. Every shape creates a standard numbered annotation (`#1`, `#2`, `#3`, …) with an automatic padded cutout PNG (shape + `#N` baked in), a clickable `#N` tag on the image (with **`Text: On / # Only`** toggle) opening an anchored inline comment popover synced 1:1 with the right sidebar, and a 960px annotated overview PNG for MCP. When `.meta.json` provides `camera` + `viewport` (2D or 3D) or DOM `ui_elements`, Studio projects `world_pos` / `world_pos_3d`, nearby entities, and overlapping DOM `ui_hits`.
- **Inspect Tools, Clipboard Paste & Enriched Metadata:** Measure exact pixel deltas with the **Ruler (`M`)** or sample `#hex` colors with the **Eyedropper (`I`)** and insert straight into the selected note. Press **`Cmd+V`** to paste screenshots into the active session or attach reference images (`_refs/`) to any annotation. Every capture metadata card displays its automatic `git` SHA/dirty badge and collapsible runtime `logs_tail`.
- **Video Clips & Timeline Markers:** Scrub playtest clips with `CaptureVideoMarker` timestamps (`t_sec`, `label`, `kind`) and annotate specific moments.
- **Unified Capture Triage (`Unreviewed` / `Open` / `Ready to verify` / `Resolved`):** Whole-screenshot feedback (`Open` `[E]` / `Resolve` `[A]`) and numbered annotations share one task vocabulary. Re-opening preserves the previous agent reply (`previous_agent_fixes[]`) and shows an inline **Undo** bar.
- **Sessions, Bulk Triage, Golden Viewpoints & Diff Verification:** Organize captures into timestamped sessions (`docs/captures/<session>/`) with rapid-shot burst grouping, multi-select (`Select`, `Shift`/`Cmd+Click`) bulk **Resolve / Archive / Move Session / Delete**, auto-archiving on final resolution, and **★ Golden Viewpoints** (`_viewpoints.json`) for 1-click regression recaptures. Compare captures (`C` for previous shot) with **Swipe**, **Side-by-Side**, **Pixel Diff Heatmap** (`% changed` + sensitivity slider), and **Onion-Skin / Blink (`B`)** modes, plus inline **BEFORE / AFTER** pairs inside both Captures and **Review & Notes → Your Review**.

---

## 7. Performance (`performance`)

**Component:** [`PerformanceTab.tsx`](../../studio/src/tabs/PerformanceTab.tsx) · **Backend:** `perf.ts`, `perfAnalysis.ts`

Frame-time profiling, live telemetry, and static asset budget auditing:
- **Live Telemetry Monitor:** Running games stream frame batches to `POST /api/perf/ingest`; Studio plots real-time FPS/frame-time timelines and lets you freeze the live buffer into a permanent snapshot (`POST /api/perf/live/save`).
- **Benchmark Snapshots & Diffs:** Reads `docs/perf/*.json` (written by `run_studio_action("benchmark")` or frozen live runs), computes percentiles (`p50`/`p95`/`p99`), worst hitches, per-phase breakdowns (physics, render, AI, GC), per-zone hotspots, and **Before/After optimization diffs**.
- **Static Asset & VRAM Budgets (`GET /api/perf/budgets`):** Audits disk footprint, uncompressed texture VRAM estimates, and 3D mesh sizes across `assets/` against configurable thresholds.
- **Live Process Monitor (`GET /api/perf/process`):** Samples RSS memory and CPU usage of the managed game process.

---

## 8. Settings (`pipeline` · Shortcut `,`)

**Component:** [`PipelineTab.tsx`](../../studio/src/tabs/PipelineTab.tsx) · **Backend:** `pipeline.ts`, `toolchains.ts`, `unityEditor.ts`

Project configuration, agent connectivity, custom tab authoring, and asset sourcing compliance:
- **Agent, MCP & Workspaces:** Live MCP connection indicator, one-click configs for Claude Code / Cursor / Codex / Antigravity, a **Project Setup Prompt** card to view, edit, and re-copy the project's kickoff or integration prompt (`GET /api/project/setup-prompt`, backed by `.mise-maker/setup-prompt.md` with automatic reconstruction for older projects), toggles for Optional Starter Labs & World & Scene, and a Custom Tab Prompt Builder with live `mcpReadiness` badges.
- **Assets & Sourcing (`pipeline.config.json`):** Configure independent **Visuals** and **Audio** sourcing toggles (open-source/CC0, paid packs, AI generation — persisted via optional `sourcing.by_modality.{visual,audio}` when they differ), preferred licenses, **Local Asset Library** scanning (`docs/local_asset_inventory.json`), visual/audio finishing presets, and one-click pure-Node `assets/CREDITS.md` regeneration from `assets/provenance.json`.
- **Project Info (`GET /api/project/info`):** Dedicated diagnostic overview showing detected engine/stack & framework versions, configured `studio.config.json` commands, bounded source-code/asset/capture footprint breakdowns, sanitized Git repository status & recent commits, **Verification & Parity Audit** (`commands.verify` / `commands.linter` + `last_verify`), and active project paths & local toolchains.
