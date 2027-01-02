# Configuration & On-Disk File Contracts

Mise Maker stores all configuration and artifacts as plain, inspectable files inside your game repository (plus lightweight user-level launcher state in `~/.cache/mise-maker/`). This page documents each canonical file contract.

---

## 1. `<game-dir>/studio.config.json`

Defined by `StudioConfig` in [`studio/src/shared/types.ts`](../../studio/src/shared/types.ts). This is the single declarative entry point that links a game repository to Mise Maker.

| Field | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `project` | `string` | Yes | Machine slug for the game (e.g. `"cinder-hop"`). |
| `title` | `string` | Yes | Human-readable display title shown in the Studio top bar. |
| `genre` | `string` | Yes | Genre hint (e.g. `"2d-platformer"`, `"3d-action-rpg"`, `"strategy-puzzle"`, `"2d-rpg"`). |
| `engine` | `string` | No | Stack identifier (`phaser`, `three`, `monogame`, `bevy`, `unity`, `custom`). |
| `defaultLevel` | `string` | Yes | Default scene/level ID opened in **World & Scene**. |
| `assetsDir` | `string` | Yes | Relative path to playable assets (usually `"assets"`). |
| `assetsIgnore` | `string[]` | No | Optional glob/folder exclusion patterns relative to `assetsDir` (e.g. `["polygon_*", "raw_packs/**"]`) skipped by the asset scanner and watcher; editable in **Settings → Project Info** (`PUT /api/config/assets-ignore`). |
| `dataDir` | `string` | Yes | Relative path to declarative game data (usually `"data"`). |
| `capturesDir` | `string` | Yes | Relative path to playtest captures (usually `"docs/captures"`). |
| `ledgerPath` | `string` | Yes | Relative path to the review ledger (usually `"docs/review_ledger.json"`). |
| `stagingDir` | `string` | No | Optional multi-seed asset staging folder (usually `"assets/_staging"`). |
| `bevyRemoteUrl` | `string` | No | `bevy_remote` HTTP JSON-RPC endpoint (default `"http://127.0.0.1:15702"`). |
| `tabs` | `string[]` | Yes | Enabled workspace tab IDs (Core workspaces, Starter Labs, and optional Custom Tab IDs). |
| `capture` | `CaptureHotkeyConfig` | Yes | `{ silentHotkey: "Backslash", pauseHotkey: "F10", autoFocusNew: true, includeUi: true }`. |
| `dataFormat` | `"json" \| "ron"` | Yes | Primary declarative format. `"ron"` activates `codec` delegation. |
| `codec` | `object` | No | For RON projects: `{ bin, buildCmd?, kinds? }` pointing to the Rust `data_codec` binary. |
| `commands` | `object` | No | Argv arrays (never raw shell strings): `play`, `setup`, `verify`, `linter`, `captureViews`, `simulate`, `benchmark`. |
| `dataFields` | `Record<glob, Record<path, DataFieldRule>>` | No | Smart Tuning widget rules (`color`, `asset`, `ref`, `enum`, `tags`, `range`, `vec`, `readOnly`). |
| `demo` | `object` | No | Optional metadata for bundled demos (`assetStrategy`, `stack`, `tagline`). |

---

## 2. `<game-dir>/pipeline.config.json`

Defined by `PipelineConfig` in [`studio/src/shared/types.ts`](../../studio/src/shared/types.ts). Governs asset sourcing compliance, local library reuse, visual/audio finishing presets, and review target tiers. Read by coding agents via MCP `pipeline_get_rules`.

- **`sourcing`:** `allow_local_library`, `local_library_path`, `allow_open_source`, `allow_paid_packs`, `allow_ai_generation`, optional `by_modality` (`{ visual?, audio? }` with `{ allow_open_source, allow_paid_packs, allow_ai_generation }` when visual and audio policies differ, while top-level booleans remain their logical OR), `auto_generate_credits`, `preferred_licenses[]`.
- **`visual`:** `default_tier`, `local_model`, `gen_size`, `steps`, `quantize`, `style_prefix`, `style_suffix`, `palette`, `loras[]`, `pixelize` (`size`, `colors`, `dither`, `alpha_threshold`, `auto_cutout_bg`), `sprite_packer` (`cell_w`, `cell_h`, `cols`, `foot_margin`, `target_height`, `align`).
- **`audio`:** `default_tier`, `candidates`, `foley_suffix`, `presets`.
- **`target_tiers`:** Custom review tiers per modality (`visual[]`, `audio[]`, `model[]`).

---

## 3. `<game-dir>/docs/review_ledger.json`

Defined by `ReviewLedger` in [`studio/src/shared/types.ts`](../../studio/src/shared/types.ts). Written atomically by `studio/server/ledger.ts`.

- **Top-level metadata:** `version`, `updated_at`, `last_verify?` (`{ ok, ran_at, command, summary }`), `general_notes[]` (`GeneralFeedbackNote`), legacy `general_feedback`, `tool_feedback`.
- **All 16 review sections:** Registered canonically in `LEDGER_ALL_SECTIONS` — see [Capabilities Reference](capabilities.md#review-ledger-sections-docsreview_ledgerjson).
- **Asset metadata (`assets[key]`):** Stores `sha256`, `modality`, `status`, `tags`, `note`, `target_tier`, optional virtual `group` (e.g. `"GunSFX"`), `winner_candidate`, `previous_notes`, optional `proposal`, and `updated_at`.
- **Verdict statuses:** `"unreviewed" | "approved" | "edit" | "redo" | "re-review" | "deferred"`.
- **Agent fix record (`agent_fix` & `previous_agent_fixes[]`):** `{ summary: string, verify_hint?: string, verification_capture?: string, addressed_at: string, commit?: { sha, shortSha, subject, author?, at? } }`. When an item is re-opened, sent back, or resolved/approved, prior agent fixes archive into `previous_agent_fixes[]` instead of being discarded. Proactive domain-native entries in `data_reviews`, `level_entity_reviews`, `custom_reviews`, and other simple sections also store `source: "agent"`.
- **Threaded Comments (`replies[]`):** Optional `{ id: string, author: "human" | "agent", text: string, at: string, commit?: FeedbackCommitRef }[]` (up to 50 entries) supported on every reviewable section (`assets`, `capture_reviews`, `capture_annotation`, `general_notes`, `level_pins`, simple review sections, and `custom_reviews`).
- **Persistent General Feedback (`general_notes[]`):** Stores `created_at`, `approved_at`, optional `intent` (`"implement" | "discuss"`, sparsely persisted only when `"discuss"`), `replies[]` (follow-up notes), `previous_agent_fixes[]`, and optional linked git `commit`. Capture annotations (`capture_reviews[rel].annotations[]`) and whole-capture entries (`capture_reviews[rel]`) support the same optional sparse `intent` field.

---

## 4. `<game-dir>/docs/captures/` & `<name>.meta.json`

Directory structure:
```text
docs/captures/
├── 2026-12-13_15-00_boss-test/
│   ├── playtest_20261213_150012.png
│   ├── playtest_20261213_150012.meta.json
│   └── boss_phase2.webm
├── _crops/          # Saved marquee crop PNGs (max 10 MB each)
└── _archive/        # Archived capture sessions
```

Companion `.meta.json` (`CaptureMeta`):
- `captured_at`, `source`, `paused_on_capture`, `level_id`, `room_id`
- `camera`: 2D (`x`, `y`, `zoom`, `width`, `height`) or 3D (`position`, `target`, `rotation`, `fov`, `aspect`, `near`, `far`)
- `viewport`: `{ width, height }`
- `player`: `{ x, y, z?, elevation?, hp?, max_hp?, state?, weapon?, world_pos? }`
- `entities`: nearby entity snapshots for contextual agent diagnosis
- `repro`: `{ seed?, url_params?, replay_cmd?, state_file?, state? }`
- `markers`: `CaptureVideoMarker[]` (`{ t_sec, label, kind? }`) for video captures

---

## 5. Performance, Simulations & Provenance Files

| Path | Owner | Purpose |
| :--- | :--- | :--- |
| `docs/perf/*.json` | **Performance** (`perf.ts`) | Repeatable benchmark & frozen live telemetry runs (`frames[]`, phases, zones, hitches, metadata). See [`docs/agent/PERFORMANCE.md`](../../docs/agent/PERFORMANCE.md). |
| `docs/simulations/*.json` | **Simulations** (`simulations.ts`) | Monte Carlo run snapshots (`kpis[]`, `entities[]`, matchups, `alerts[]`, `smells[]`). See [`docs/agent/SIMULATIONS.md`](../../docs/agent/SIMULATIONS.md). |
| `docs/GAME_DESIGN.md` & `docs/design_audit.json` | **Design Audit** (`designAudit.ts`) | Living GDD, custom rubric, and agent self-analysis suggestions. See [`docs/agent/DESIGN_AUDIT.md`](../../docs/agent/DESIGN_AUDIT.md). |
| `assets/provenance.json` & `assets/CREDITS.md` | **Assets & Settings** (`pipeline.ts`) | Per-asset `source_type`, `license`, `author`, `pack_name`, `source_url`, `attribution_required` + auto-generated `CREDITS.md`. |
| `docs/local_asset_inventory.json` | **Settings** (`nodeAssetScanner.ts`) | Pre-indexed catalog of a user's local asset library folder for reuse-first asset sourcing. |
| `.mise-maker/tabs/*.tsx` & `_*.mcp.ts` | **Custom Tabs** (`customTabs.ts`) | Per-game self-mutating React workspaces and optional MCP summary companions. |
| `.mise-maker/setup-prompt.md` | **Settings & Project Wizards** (`projects.ts`) | Saved copy of the project's initial agent kickoff or attach integration prompt for re-copying in Settings (reconstructed automatically if absent). |
| `.mise-maker/launch.mjs` | **Game Launch Shim** (`agentDocs.ts`) | Zero-dependency launcher (`npm run mise`) that invokes `mise-maker open` via `PATH` or `~/.cache/mise-maker/install.json`. |

---

## 6. User-Level Cache (`~/.cache/mise-maker/`)

Controlled by `MISE_MAKER_CACHE` (never committed to git):
- `install.json` — Machine-local `toolRoot` and `nodeBin` pointer so `.mise-maker/launch.mjs` finds Mise Maker without hardcoding paths in game repos.
- `runtime-<apiPort>.json` — Active `dev-runner.ts` PID, ports, and log path used by `mise-maker status`, `mise-maker stop`, and `mise-maker restart`.
- `projects.json` — Known projects list, `lastGameDir`, `hideDemos` preference, and hidden project paths.
- `activity/<sha256-16>.json` — Per-project `ProjectActivityStore` timeline (max 80 coalesced events + `lastSeenAt` cursor).
- `decision-settings.json` (`0600` permissions) — Machine-local Decision Model configuration (`mode: "off" | "manual" | "auto"`, `model`, calibrated `thresholds`, optional local BYOK `GEMINI_API_KEY` override; never written to game repos).
- `decisions/<projectHash>.{baseline,cache}.json` — Per-project git-independent disk baseline snapshots and cached Decision Model triage evaluations.
- `studio.log` (or `studio-<apiPort>.log` on custom ports) — Background log output when Studio is started detached via `mise-maker open -d` (viewable with `mise-maker logs`).
