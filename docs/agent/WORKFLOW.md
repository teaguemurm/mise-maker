# Mise Maker — Agent Workflow Contract

This document defines the harness-agnostic contract between **any coding agent** (Claude Code, Cursor, Codex, Antigravity, etc.) and **Mise Maker**.

---

## 1. Two-Repo Boundary

- **Tool Repo (`mise-maker/`):** Reusable 100%-Node web studio UI (`studio/`), local API sidecar + MCP server (`http://127.0.0.1:4174`), and these agent guides (`docs/agent/`). Contains **no** game-specific code or assets.
- **Game Repo (`<game-dir>/`):** Pure game code, declarative data files (`data/`), game assets (`assets/`), `studio.config.json`, `pipeline.config.json`, `docs/GAME_DESIGN.md`, `docs/review_ledger.json`, `docs/captures/`, and game-specific custom studio tabs under `.mise-maker/tabs/`.

Keep all edits for a game inside `<game-dir>/`. Do not modify `mise-maker/` core files to add game-specific UI—create custom tabs in `<game-dir>/.mise-maker/tabs/*.tsx` instead (see `CUSTOM_TABS.md`).

---

## 2. Configuration & Review Files

| File | Purpose |
|---|---|
| `studio.config.json` | Project title, genre, `assetsDir`, optional `assetsIgnore` glob/folder exclusions, `dataDir`, `capturesDir`, `ledgerPath`, enabled `tabs`, `capture` hotkeys, and `commands` (`play`, `linter`, optional `captureViews`). |
| `pipeline.config.json` | Asset sourcing rules (`allow_local_library`, `local_library_path`, `allow_open_source`, `allow_paid_packs`, `allow_ai_generation`, optional `by_modality.{visual,audio}`), visual/audio presets, and review target tiers. |
| `docs/GAME_DESIGN.md` | Living design document covering target feeling, pillars, core loop, controls, readability/art direction, current milestone scope, and Parking Lot. |
| `docs/design_rubric.json` | Optional per-game editable rubric used when the **Design Audit** module is enabled. |
| `docs/design_audit.json` | Structured self-analysis report written by your coding agent and triaged in the optional **Design Audit** tab. |
| `docs/local_asset_inventory.json` | Searchable catalog of reusable assets scanned from `local_library_path` (when configured). |
| `docs/review_ledger.json` | Unified review queue written by Mise Maker (`assets`, `animation_reviews`, `level_pins`, `level_entity_reviews`, `combat_reviews`, `capture_reviews`, `data_reviews`, `design_reviews`, `custom_reviews`, `general_notes`, `general_feedback`). |
| `docs/captures/` | Playtest screenshots (`*.png`), optional companion metadata (`*.meta.json`), and user-drawn issue crops (`_crops/*.png`). |
| `.mise-maker/tabs/*.tsx` | Per-game custom Mise Maker tabs hot-reloaded by the studio. |

---

## 3. Asset Sourcing Discipline

Respect `pipeline.config.json` strictly:
1. **Local Asset Library First (`local_library_path`):** If configured, inspect `docs/local_asset_inventory.json` (and scan/enrich it if missing or stale) before downloading or generating anything new.
2. **Respect Disabled Channels (Per Modality):** Check `sourcing.by_modality.{visual,audio}` when present (falling back to top-level `allow_*` flags when absent), and never use a sourcing channel whose flag is `false` for that modality (e.g., do not invoke AI audio generation when `by_modality.audio.allow_ai_generation` is `false`, even if `allow_ai_generation` is `true` for visuals).
3. **Provenance & Credits:** Keep game assets under `assets/` and track external pack licenses in `assets/provenance.json` / `assets/CREDITS.md`.
4. **Replace In-Place & Flag Brand-New Assets:** When revising an existing asset from review feedback, overwrite the existing file path in place (never create `_v2` duplicates); SHA-256 hashing automatically moves modified `approved`/`edit`/`redo` files to `re-review` while preserving `previous_notes`. When adding a **brand-new canonical file** straight to `assets/` (without `asset_propose_options` multi-option staging), it lands as `unreviewed` unless you call `review_mark_addressed({ section: "assets", key: "assets/<rel>", summary })` to move it into `re-review` (`To Verify`). Use `asset_groups` to organize assets into logical groups (e.g., `GunSFX`, `Character Models`, `Enemies`) without moving files on disk.
5. **All Playable Assets Live Under `assets/` (Exclude Raw Packs via `assetsIgnore`):** Put playable visual, audio, and 3D assets as real files under `assets/` (never hiding SFX solely inside inline procedural Web Audio oscillators or sprites solely inside hardcoded runtime drawing), so every asset the player sees or hears is inspectable and auditionable in the **Assets** tab. If raw third-party vendor source packs must live inside `assets/`, exclude them in `studio.config.json` via `assetsIgnore` (e.g., `["polygon_*", "raw_packs/**"]`) so the **Assets** queue and **Human Quality Gate** track playable game assets cleanly.

---

## 3.5. Data-Driven Worlds & Automated Parity Enforcement (Zero Studio Drift)

Mise Maker's **World & Scene** tab and **Assets** tab can only stay accurate when the game runtime treats `data/` and `assets/` as the **single source of truth**:

- **Never hardcode static world geometry or placed entities in code:** Whenever a project uses declarative scene, level, tilemap, or board data (`data/scenes/*`, `data/levels/*`, `data/boards/*`, etc.), author all static world elements in data rather than in runtime source code—for example, environment geometry, props, lights, characters, interactables, or objectives depending on your genre.
- **Keep live transforms and gameplay systems in sync:** Live SSE transform updates from **World & Scene** should update both rendered transforms and any runtime bounds/colliders derived from them.
- **Explicit opt-outs for pure VFX / base surfaces:** Ephemeral runtime effects (e.g., particles, trails, transient UI indicators), base ground paving, or purely cosmetic overlays should be annotated with `// @mise-fx`, `// @mise-floor`, or `// @mise-decor`.
- **Automated Enforcement (`verify` & `parity-audit`):** Running `verify` (or MCP `run_studio_action({ action: "parity-audit" })`) automatically runs Mise Maker's stack-aware parity auditor (`studio/server/sceneParity.ts`), failing verification if data/code reference missing assets, if inline-only audio exists with 0 audio files in `assets/`, or if hardcoded static world elements bypass the declarative data files.

---

## 4. Processing the Unified Review Queue (`docs/review_ledger.json` & Bundled MCP)

**MCP-First (Recommended When Connected):** Mise Maker launches a local MCP server automatically with the web console (`http://127.0.0.1:4174/mcp`, or `stdio` via `npm run mcp` — see `docs/agent/MCP.md`). When MCP is connected:
- Call `mise_status` → `review_get_queue` to read all open items (including any threaded `replies[]` follow-up comments and `previous_agent_fixes[]` on assets, captures, annotations, tuning, pins, custom tabs, or general notes) → `review_inspect_capture` (inline crop PNGs + world/camera metadata + capture `replies[]`) → `custom_tabs_inspect` / `performance_inspect` / `simulations_inspect` → apply fixes → verify via `run_studio_action` / `game_control` / `capture_snap` → call `review_mark_addressed` (never self-approving human verdicts).
- **Chat-Driven Deliveries (Outside the Queue — Split for Individual Verification):** When you complete standalone work requested directly in chat (even with no prior review ticket), **never lump multiple unrelated changes into one big `general_notes` card.** Split work into **1 atomic item per independently verifiable change** in a single `review_mark_addressed({ items: [...] })` batch, routing file/entity edits to their native workspaces first:
  - Playable files under `assets/` → `section: "assets"`, `key: "assets/<rel>"` (moves `unreviewed` → `re-review` in **Assets**).
  - Tuning/config files or records under `data/` → `section: "data_reviews"`, `key: "<rel>"` or `"<rel>::<recordId>"` (creates a proactive `Agent delivery` in **Tuning & Data**).
  - Scene/level entities or level-specific updates → `section: "level_entity_reviews"`, `key: "<sceneId>::<kind>::<id>"`, or `section: "general_notes"` with `scope: "level"`, `levelId: "<sceneId>"` (surfaces in **World & Scene**).
  - Custom-tab items → `section: "custom_reviews"`, `tabId: "<slug>"`, `key: "<itemKey>"`.
  - Code, gameplay, shaders/VFX, UI/HUD, or audio-system changes → separate atomic `section: "general_notes"` items (omitting `key`), each with a focused `note` headline, `category` (`Visual|Game Feel|Gameplay|UI / HUD|Audio|Bug`), concise `summary`, optional `verifyHint` (one-line *"how to verify"* cue), optional `verifyTarget` (`{ scene?, checkpoint?, label?, position?, camera?, state?, url_params?, rpc? }` for one-click **Jump in Game** / **Play & Jump**), and optional `verificationCapture`. Each lands in `re-review` (`Your Review`) so the human can approve, jump straight into the running game at that exact spot, or send back each change independently.
- **Direct Verification Jumps (`verifyTarget` + `mise/jump_to`):** Whenever you fix or deliver something mid-game (e.g., a shrine interaction, boss phase, dialogue branch, or UI state), register a lightweight dev checkpoint (e.g., `MiseBridge.register_checkpoint(...)` in Godot) or pass a structured `verifyTarget` in `review_mark_addressed`. You can call `game_live_rpc({ method: "mise/jump_to", params: { ... } })` before `capture_snap` to verify and screenshot the exact moment yourself, then hand the same `verifyTarget` to the human. Check `mise_status.liveBridge.checkpoints` to reuse existing checkpoints first.
- **Verification Captures Are Judgment-Based:** Attach `verificationCapture` (via `capture_snap`) only when visual proof adds real signal—such as shaders, lighting, VFX, UI/HUD, or level-art changes—especially if you are already verifying the running game. Skip captures for under-the-hood code, refactors, data-only tuning, or audio (where marking new `assets/` files `re-review` puts them straight into **Assets** for audition).
- **Opt-In Playtest Request (`playtestAfterFixes`):** When `review_get_queue` (or `mise_status`) includes `playtestAfterFixes: true`, the human armed **Playtest after fixes** for this batch: launch/verify the running build, check `game_control({ action: "logs" })`, and attach visual verification captures where relevant (if your environment cannot drive interactive playtesting, verify via smoke checks/logs and note what remains).
- **Implement vs. Discuss Intent (`intent: "discuss"`):** General notes (`general_notes`), cropped capture annotations (`annotations[]`), and whole-capture reviews (`capture_reviews`) default to `"implement"` (omitted on disk). When an item carries `intent: "discuss"` (and `review_get_queue` includes `discussCount` + `discussGuidance`), **do NOT edit files or call `review_mark_addressed` for it yet**—investigate the relevant code, data, or captures, propose 2–3 concrete options with tradeoffs in chat, and leave the item open until the human chooses a direction. Process default `"implement"` items in the same queue normally.
- **Reconcile Change Triage Hints (`changeTriage`):** When `mise_status.changeTriage` is present with `unloggedOpenMatches`, verify whether those edits actually resolve the listed open items and call `review_mark_addressed({ items: [...] })` (with `annotationId` / `tabId` as provided) to move them to **Your Review**; if `needsPlaytestCapture: true`, snap a verification capture where visually useful.
- **Keep Mise in Sync After Major Features (`studioDrift`):** Whenever you ship a multi-file feature or new gameplay system (even outside the review queue), inspect `mise_status.studioDrift` and `parity-audit` warnings:
  1. Refresh `.mise-maker/data-fields.json` if new enum values, numeric bounds, or `data/*.json` files were added (and ensure the game's hot-reload handler covers newly added data files).
  2. Add or update `.mise-maker/tabs/*.tsx` (plus `_<slug>.mcp.ts`) when a major new mechanic isn't surfaced by existing tabs.
  3. Exclude large raw third-party source packs via `studio.config.json#assetsIgnore` so playable assets aren't drowned out.
  4. Batch atomic `review_mark_addressed({ items: [...] })` entries for new playable assets, data changes, and feature milestones.

**Clipboard Fallback:** When the user pastes the output of **Copy Review Prompt** (or asks to *"process the review queue"* without MCP):

1. **Read `<game-dir>/docs/review_ledger.json`** and inspect all open sections:
   - `assets` (`status` in `redo` / `edit`)
   - `capture_reviews` (each open crop in `annotations[]` AND whole-screenshot feedback when `whole_frame_open` are separate tasks; archived sessions under `_archive/` are excluded)
   - `general_notes` (first-class general playtest feedback notes with `open` → `re-review` → `approved` lifecycle)
   - `data_reviews` (Tuning tab feedback)
   - `perf_reviews` (Performance profiler & asset/VRAM budget feedback)
   - `design_reviews` (accepted & tailored changes from the optional **Design Audit** tab — also update `docs/GAME_DESIGN.md` where noted)
   - `custom_reviews` (feedback from per-game custom tabs under `.mise-maker/tabs/`)
   - `simulation_reviews`, `narrative_reviews`, `animation_reviews`, `level_pins`, `level_entity_reviews`, `combat_reviews`, legacy `general_feedback`
2. **Visually Inspect Captures & Crops:** Whenever `capture_reviews` has open annotations, visually inspect both the full screenshot (`docs/captures/<rel>`) and any cropped cutout (`docs/captures/_crops/<id>.png`) using your harness's file/image viewer (or `review_inspect_capture` over MCP). Use the attached `world_pos`, `camera`, `level_id`, and `nearby_entities` metadata to pinpoint the exact asset, data entry, or system involved.
3. **Feedback-for-Agent Semantics:** Every note in the ledger is written **to you as the engineering/art agent**. Never paste raw negative critique (e.g., *"too noisy, sword looks blurry"*) verbatim into generative prompts—translate critiques into clean positive specifications, targeted asset replacements, or code/data fixes.
4. **Verify Before Handing Back:** Run the configured `commands.linter` / typecheck / tests and confirm the game still starts cleanly via `commands.play`.

---

## 5. Playtest Capture Contract (`docs/captures/`)

Games should support a quick playtest screenshot hotkey (`Backslash` / `\` by default; pause-and-snap on `F10`) that saves `playtest_<timestamp>.png` plus an optional companion `playtest_<timestamp>.meta.json`:

```json
{
  "captured_at": "2026-01-01T12:00:00.000Z",
  "source": "hotkey",
  "paused_on_capture": false,
  "level_id": "stage_01",
  "room_id": "courtyard",
  "camera": { "x": 320, "y": 180, "zoom": 2.0 },
  "viewport": { "width": 1280, "height": 720 },
  "player": { "x": 320, "y": 180, "elevation": 0, "hp": 100, "max_hp": 100, "stamina": 100, "weapon": "blade", "state": "idle" },
  "entities": [
    { "id": "slime_1", "kind": "enemy", "x": 410, "y": 195, "hp": 30 }
  ]
}
```

- **Include UI / HUD by default (`capture.includeUi: true`):** Playtest screenshots MUST include the game's UI / HUD overlays by default (matching what the player sees on screen), unless the user explicitly toggles **Include UI / HUD in screenshots** off in **Captures → Hotkeys** or passes `includeUi: false`.
- **Native stacks (e.g. Unity, C# + MonoGame, Rust + Bevy):** Capture the final composed frame (including Screen Space Overlay / HUD layers) and write directly to `docs/captures/playtest_<ts>.png` + `.meta.json` (or upload via `/api/captures/ingest-media` for Unity; see `STACK_UNITY.md`, `STACK_MONOGAME.md`, `STACK_BEVY.md`).
- **Browser stacks (e.g. TypeScript + Phaser, TypeScript + Three.js, React/DOM+Canvas):** Always delegate captures to `GET http://127.0.0.1:4174/api/bridge/browser.js` (`captureAndUpload`), which composites the WebGL/2D `<canvas>` with visible HTML/CSS/SVG HUD overlays by default (`includeUi: true`), syncs hotkeys & `includeUi` with `GET /api/config/capture`, renders an isolated Shadow DOM "Capture saved" popup, and uploads `{ pngBase64, namePrefix, meta }` to `http://127.0.0.1:4174/api/captures/ingest` (falling back to raw canvas capture only if the sidecar helper cannot be loaded; see `STACK_PHASER.md` / `STACK_THREE.md`).

When `camera` and `viewport` are present, Mise Maker projects numbered annotations (`rect`/`ellipse`/`arrow`/`pin`/`freehand`) into 2D (`world_pos`) or 3D (`world_pos_3d`) coordinates, matches DOM `ui_hits`, and stamps `git` + `logs_tail` automatically.
