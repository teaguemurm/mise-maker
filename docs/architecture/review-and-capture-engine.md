# Review Ledger, Asset Scanner & Capture Projection

Three tightly integrated sidecar modules—`ledger.ts`, `nodeAssetScanner.ts`, and `captures.ts` (plus `activity.ts`)—turn raw human playtesting and asset triage into structured, spatially precise work orders for coding agents.

---

## 1. Atomic Review Ledger (`studio/server/ledger.ts`)

All human verdicts, notes, spatial pins, capture crop annotations, agent fix summaries, and smoke-verification results live in one versioned JSON file inside the game repo: `<game-dir>/docs/review_ledger.json`.

- **Atomic Persistence (`writeLedgerAtomic`):** Writes to a sibling temporary file (`<ledger>.<pid>.<ts>.tmp`) and renames it atomically over `docs/review_ledger.json`. A crash or concurrent read from a coding agent never observes a half-written JSON file.
- **In-Memory Cache & Automatic Stale-Cache Guard (`LedgerStateCache` + `ensureFreshAssetsCache`):** Avoids redundant disk parsing across frequent API reads while coalescing concurrent `rescanAssets` calls and automatically rescanning whenever `cache.items` lags behind `docs/review_ledger.json` on disk (across `/api/ledger`, `/api/overview`, `/api/assets/groups`, and MCP `mise_status` / `review_get_queue`).
- **Unified Queue Compiler (`buildOpenReviewQueue`):** Iterates every section registered in `LEDGER_ALL_SECTIONS` (`studio/src/shared/capabilities.ts`), separating items waiting on the agent (`edit`, `redo`, open `general_notes`, open `level_pins`, unaddressed `capture_reviews` — excluding `_archive/` sessions and tracking whole-screenshot feedback independently from cropped regions) from items already addressed and awaiting human verification (`awaiting_human_verification`). When open general notes, whole-capture reviews, or capture annotations carry sparse `intent: "discuss"`, it attaches `discussCount` so MCP `review_get_queue` conditionally emits `discussGuidance`.
- **Agent Addressed Endpoint (`POST /api/ledger/agent-addressed`):** Records `agent_fix: { summary, verification_capture?, addressed_at }` and transitions open items (`edit`, `redo`, `unreviewed` with notes, `general_notes`, whole-screenshot captures, or specific capture `annotationId`s) to `re-review`. It structurally refuses to write `approved`.
- **Atomic Batch Asset Status (`POST /api/ledger/assets/batch-status`):** Updates `1..200` asset keys in one atomic ledger write and broadcasts `assets_changed`—powering 1-click **Promote to Verify** and **Undo** from Home's **New playable assets since check-in** strip.
- **Since Last Check-In Rollup (`studio/server/changes.ts`):** `getRecentGitCommits()` parses `git log --name-status` (capped at 40 files per commit) and `buildSinceCheckInSummary()` merges uncommitted working-tree files with commits newer than `lastSeenAt` (or a 72h / max-5-commit fallback on first visit), filtering `assetsIgnore`, extracting newly added playable assets, and flagging unlogged multi-file commits.
- **Safe Task Removal (`POST /api/ledger/dismiss`):** Clears any queued review task (general note, crop annotation, whole-screenshot feedback, pin, asset/data/lab/custom verdict) from the ledger without touching underlying game assets or screenshots on disk.
- **Universal Threaded Replies (`POST /api/ledger/reply` & `POST /api/ledger/reply/delete`):** Appends or deletes `replies[]` comments across every reviewable section (`assets`, `capture_reviews`, `capture_annotation`, `general_notes`, `level_pins`, simple review sections, and `custom_reviews`). When `reopen: true`, `agent_fix` is archived into `previous_agent_fixes[]` and the item flips back to `open`/`edit`; when `restoreReReview: true` on delete, **Undo** pops the archived fix back and restores the prior status. `scanAssetsNode` preserves `replies[]` and `previous_agent_fixes[]` across re-scans.

---

## 2. Pure-Node Asset Scanner (`studio/server/nodeAssetScanner.ts`)

Mise Maker scans `<game-dir>/assets/` (and optional staging directories) using 100% pure Node.js—zero ImageMagick, Pillow, or Python dependencies:

- **Modality Detection & `assetsIgnore` Exclusions:** Classifies `visual` (`.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`, `.gif`), `audio` (`.wav`, `.ogg`, `.mp3`, `.flac`, `.m4a`), and `model` (`.glb`, `.gltf`, `.fbx`, `.obj`), while automatically ignoring Unity metadata/build noise (`Library/`, `*.meta`) and any project-configured `studio.config.json → assetsIgnore` glob/folder patterns (pruned during tree traversal before hashing, with `ignoredCount` surfaced in `GET /api/overview` and editable via `PUT /api/config/assets-ignore`).
- **Live `assets/` Directory Watcher (`rebindAssetsDirWatcher`):** Watches `assetsDir` recursively (500ms burst debounce, ignoring self-writes and `assetsIgnore` paths) so external/agent asset additions and replacements automatically trigger `rescanAssets`, broadcast `assets_changed` on `/api/ledger/events`, and log a single summarized activity event.
- **Header Metadata Parsing:** Reads image dimensions, WAV duration/peak dB, and glTF/GLB triangle/node counts directly from binary headers (for both canonical `assets/` and staged candidates in `assets/_staging/`), estimates uncompressed VRAM footprint for the **Performance** budgets panel, and counts cross-references inside `data/` and source files (`ref_count`, `refs`).
- **Agent-Proposed Asset Options (`proposal` on `ledger.assets[key]`):** `POST /api/assets/propose-options` (and MCP `asset_propose_options`) validates 1–12 staged candidate paths inside `assets/_staging/`, stores `{ summary, proposed_at, options[] }` on `ledger.assets[key]`, and transitions the asset to `re-review` (supporting both existing assets and brand-new proposal-only slots with `is_new_proposal: true`). Human selection via `POST /api/assets/promote-option` copies the winner into canonical `assets/`, merges optional option provenance into `assets/provenance.json` (and rebuilds `CREDITS.md`), optionally cleans up staging copies inside `assets/_staging/`, clears the proposal, and refreshes SHA-256 digests.
- **Manual Asset Override & Cache-Backed Undo (`studio/server/assetReplace.ts`):** `POST /api/assets/replace` performs pre-write structural inspection (image dimension diffs, `.glb`/`.gltf` `animations[].name` clip & `skins` diffs, `.obj` `usemtl` material diffs, uncommitted git state, and active proposals) and enforces Unity's safe-only policy (`403 unity_editor_managed` for Unity 3D models and `spriteMode: 2` sliced sprites). Risky replacements return `{ ok: false, requiresConfirmation: true, warnings, delta }` before writing anything to disk. On commit, the sidecar snapshots the previous binary, ledger entry, provenance entry, and any auto-queued `Integration` `general_notes` ID into `~/.cache/mise-maker/asset-backups/<projectHash>/<backupId>` (keeping git status and Unity `Assets/` clean), writes atomically in place, stamps `hand-authored` provenance + `approved` (`manual-provide`) verdict, and broadcasts SSE updates. `POST /api/assets/undo-replace` atomically restores the prior binary, ledger, and provenance and removes unmodified auto-queued integration notes.
- **SHA-256 Automatic Re-Review:** Computes a SHA-256 digest of every asset file. During `POST /api/ledger/rescan` (or `run_studio_action("rescan")`), if a previously **`approved`** asset's SHA-256 differs from the recorded hash in `review_ledger.json`, its status automatically transitions to **`re-review`** so the human visually re-verifies the replacement.
- **Local Asset Library Indexing:** `POST /api/pipeline/scan-local-library` indexes a user-chosen local asset library folder into `<game-dir>/docs/local_asset_inventory.json`, letting agents reuse owned assets before generating new ones.

---

## 3. Captures, Video Clips & Screen-to-World Projection (`studio/server/captures.ts`)

```mermaid
flowchart TB
    subgraph Sources["Capture Sources"]
        direction LR
        Native["Native Game (MonoGame / Bevy / Unity)<br/>Writes PNG + .meta.json to docs/captures/"]
        Web["Browser Game (Phaser / Three.js)<br/>POST /api/captures/ingest or /ingest-media"]
        Rpc["MCP capture_snap<br/>Live bridge / Bevy screenshot"]
    end

    Native --> Watch["fs.watch + Session Manager<br/>docs/captures/&lt;session&gt;/"]
    Web --> Watch
    Rpc --> Watch

    Watch -->|"SSE /api/captures/events"| UI["Captures Tab"]
    UI -->|"Drag marquee<br/>POST /api/captures/crop"| Crop["docs/captures/_crops/&lt;id&gt;.png"]
    UI -->|"Attach note<br/>POST /api/ledger/capture/annotation"| Proj["Screen → World Projection<br/>(camera + viewport from .meta.json)"]
    Proj --> Ledger["docs/review_ledger.json<br/>capture_reviews[rel].annotations[]"]
    Ledger -->|"MCP review_inspect_capture"| Agent["Coding Agent<br/>(Inline PNG crop + world_pos + nearby entities)"]
```

### Sessions & Reserved Directories
- Captures are grouped into timestamped session folders (`YYYY-MM-DD_HH-MM[_label]`), validated against `SESSION_ID_RE` to block path traversal.
- Reserved subfolders & files under `docs/captures/` are excluded from session listings:
  - `_crops/` — Baked cutout PNGs (`<id>.png`) and 960px annotated overview PNGs (`ov_<hash>.png`) with numbered shapes and short note pills (up to 10 MB each).
  - `_refs/` — Pasted/uploaded reference images attached to annotations (`reference_images[]`, max 4 per annotation, automatically unlinked when parent annotation/capture is deleted).
  - `_archive/` — Archived playtest captures and sessions moved via `POST /api/captures/archive`, `POST /api/captures/session/archive`, or `POST /api/captures/bulk`, or automatically when the final open issue on a capture is resolved. Individual manual archiving guards against hiding unresolved work (`409 Conflict` when open issues remain unless `force: true`).
  - `_viewpoints.json` — Saved **Golden Viewpoints** (`id`, `name`, `camera`, `repro`, `includeUi`) for one-click regression recaptures (`GET/POST/DELETE /api/captures/viewpoints`, `POST /api/captures/viewpoints/snap`).
- Video clips (`.mp4`, `.webm`, `.mov`, up to 100 MB via `POST /api/captures/ingest-media`) support companion `.meta.json` files with `CaptureVideoMarker[]` (`{ t_sec, label, kind }`) so agents know the exact timestamp and game state of a recorded bug.

### Unified Shape Annotations, Enrichment & Screen-to-World Projection
- Every annotation shape (`rect` box, `ellipse` circle, `arrow`, `pin`, or `freehand` sketch) stores an optional normalized `shape` alongside its padded `crop` bounding box in `capture_reviews[rel].annotations[]`.
- On ingest/snap, `enrichCaptureMeta()` automatically stamps `git` (`head`, `dirty`, `branch`), `logs_tail` (recent errors/warnings from `GameProcessManager.getRecentLogTail()`), and browser `ui_elements` hit-test rectangles collected by `browserBridge.ts` (which also caches same-origin `@font-face` data URIs, snapshots CSS custom properties, and applies a `backdrop-filter` fallback).
- When a capture has companion `camera` + `viewport` metadata, `captureGeometry.ts` projects normalized crop rectangles into **2D world coordinates (`world_pos`)** or **3D perspective raycast intersections (`world_pos_3d`)**, ranks nearby entities, and matches overlapping DOM selectors (`ui_hits`). When the coding agent calls `review_inspect_capture`, it receives:
  1. The enriched `.meta.json` (`git`, `logs_tail`, `repro`, `world_pos`/`world_pos_3d`, `ui_hits`, nearby entities).
  2. The 960px **annotated overview PNG** (when available, saving image tokens over raw 4K full frames), baked native-resolution **cutout PNGs**, and any attached **reference images** as inline multimodal `image` content blocks.

---

## 4. Project Activity Feed (`studio/server/activity.ts`)

`ProjectActivityStore` records high-signal timeline events for the **Home** workspace (`GET /api/overview`), persisted atomically per project under `~/.cache/mise-maker/activity/<sha256-16>.json`:
- Keeps the latest **80** events per project.
- Coalesces rapid file edits within a 10-second window (`FILE_COALESCE_WINDOW_MS`) and deduplicates identical events within 2 seconds (`DUPLICATE_COALESCE_WINDOW_MS`) so noisy saves don't flood the dailies feed.
- Tracks actor identity (`agent` vs. `human` vs. `studio`, plus MCP transport `http`/`stdio`) and a `lastSeenAt` watermark (`POST /api/overview/seen`).
- Hydrates initial demo/template timelines from optional `.mise-maker/seed-activity.json` when no cached activity file exists yet, and clears cached state during **↺ Reset Demo** so seeded timelines restore cleanly.

---

## 5. Decision Model Change Triage (`decisionTriage.ts`, `decisionBaseline.ts`, `decisionSettings.ts`)

Machine-local, optional change-triage layer stored entirely under `~/.cache/mise-maker/` (`decision-settings.json` and `decisions/<projectHash>.{baseline,cache}.json`) — never written into game repos:

- **Trigger Modes:**
  - **`off` (default):** Change Report is hidden and the decision model is never called.
  - **`manual` (recommended):** Auto-check is off; developers trigger evaluation on demand via **Check changes** / **↻ Check now** / **↻ Re-check** on **Home** (including the Quiet L0 **`Housekeeping only`** strip) or **Change Report**.
  - **`auto`:** Runs automatically when edits finish rather than mid-edit, with inline **`Auto: On / Off`** toggles on both **Home** and **Change Report**.
- **Edit-Aware Auto-Trigger Lifecycle:**
  - **Active-edit deferral:** File-watcher updates (`assets/`, `data/`, Godot `.tscn`) and non-finish MCP tool calls invoke `recordDecisionEditActivity`, cancelling and deferring pending timers so active agent editing never triggers repeated calls.
  - **Agent-finish coalescing:** Explicit finish signals (`review_mark_addressed`, `verify`/`linter` actions, and git `HEAD` commit advances) coalesce over `2.5s` (`AUTO_FINISH_COALESCE_MS`).
  - **Quiet-settle fallback:** Standalone edits without an explicit finish signal wait for a `30s` quiet window (`AUTO_IDLE_SETTLE_MS`), re-checking both `mode === 'auto'` and elapsed quiet time before calling the API.
  - **Cancellation:** Switching mode away from `auto`, triggering a manual `/api/decision-triage/run`, updating the baseline (`/api/decision-triage/baseline`), or switching projects calls `cancelAutoDecisionTriage`.
  - **Cache key normalization:** In-flight, timer, and edit-activity maps normalize project paths with `fs.realpathSync` so symlinked paths (e.g., `/var` vs `/private/var` on macOS) always share the same entry.
