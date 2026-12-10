# Director's Console — Roadmap & Future Ideas

This document tracks planned evolutions and high-leverage ideas for `director-console` and its engine integration contracts.

---

## 1. Local Bundled MCP Server (`director-console-mcp`) *(High Priority)*

Today, Director's Console bridges back to coding agents via **Copy Review Prompt** and `docs/review_ledger.json`. Keeping clipboard prompts as the zero-setup fallback is great for onboarding, while bundling a thin local **Model Context Protocol (MCP)** server on top of the existing sidecar API (`127.0.0.1:4174`) removes copy-paste friction for daily agentic workflows across **Claude Code**, **Cursor**, **Codex**, **Antigravity**, and any other MCP client.

### Core Capabilities
- **Direct Review Queue Tools:** `get_open_review_queue`, `get_asset_review`, `get_capture_annotations` (returning cropped cutout paths, full screenshot paths, `world_pos`, `camera`, `level_id`, and `nearby_entities`), `get_design_audit`, and `mark_items_ready_for_re_review` (never auto-approving human verdicts).
- **Live Data, Simulation & Action Execution:** Expose allowlisted read/write wrappers around `/api/data/*`, `/api/simulations/*`, and `/api/commands/*` (`run_linter`, `run_simulation`, `rescan_assets`, `promote_seed`) so agents can tune, test, and diff outcomes inside a single loop.
- **Autonomous Playtest & Capture Loop:** Expose `trigger_capture` / `capture_views` / `get_telemetry` (via `bevy_remote`, Playwright/Phaser scripts, or Godot's live bridge) so coding agents can autonomously run scripted playtest scenarios, drop screenshots + simulation snapshots into Director's Console, and queue them for asynchronous human review.
- **Zero-Friction Setup:** Bundled right inside the repo (`npm run mcp` or `stdio` entrypoint) with one-click MCP config snippets inside **Settings** for Claude Code, Cursor, Codex, and Antigravity.

---

## 2. Godot 4 Flagship Stack Blueprint *(Next Flagship Stack)*

Alongside **TypeScript + Phaser** and **Rust + Bevy**, **Godot 4** is the next logical flagship stack: it combines massive indie mindshare with text-based scene and resource files (`.tscn` / `.tres`) that coding agents can inspect and edit reliably without black-box binary lock-in.

### Core Capabilities
- **Stack Guide & Scaffolder (`docs/agent/STACK_GODOT.md`):** Add Godot 4 to the Create New Game wizard, Attach Existing Project auto-detector (`project.godot`), and tailored Kickoff / Integration prompts.
- **Drop-In Capture & Telemetry Autoload (`director_bridge.gd`):** A tiny dev-only GDScript autoload reading `studio.config.json` hotkeys (`\` silent snap, `F10` pause + snap) and writing `docs/captures/playtest_<ts>.png` + `.meta.json` (camera pose, viewport, player state, nearby nodes) so world-space crop projection works identically to Phaser and Bevy.
- **Optional Local HTTP/WebSocket Live Bridge:** Mirror the `director/*` live RPC contract (`get_snapshot`, `teleport_camera`, `teleport_player`, `capture_view`, `reload_data`, `get_telemetry`) over a lightweight localhost listener in debug builds, unlocking live Level Blueprint teleportation and Before/After re-capture verification without requiring a forked engine.
- **Declarative Data & Resource Support:** First-class support for JSON/TOML/YAML `data/` alongside optional `.tres` inspection in **Tuning** and **World & Grid**.

---

## 3. Native In-Game Annotation Overlay *(Option 2 — Planned Evolution)*

The current **Captures** tab (Option 1) pairs an in-game screenshot hotkey (`\` by default, configurable in the web app) with cropping and commenting inside the Web Director's Console. The next evolution brings lightweight visual pinning and cropping **directly inside the running Bevy game window** so single-monitor playtesting needs zero window switching.

### Core Capabilities
- **Reusable Dev-Only Crate (`bevy_director_feedback`):** Opt-in Bevy plugin (`bevy_egui` or custom `bevy_ui` overlay) gated behind a `dev` feature flag so any game adopts it with one `.add_plugins(...)` line.
- **Freeze-Frame Region Cropping & Markup:** Pressing the pause-capture hotkey freezes gameplay and renders a darkened interactive overlay directly over the paused frame:
  - Drag a marquee rectangle to crop/highlight an issue.
  - Optional quick arrow / circle callout strokes.
  - Inline popover with category dropdown, quick-tag chips (`clipping`, `misaligned`, `lighting`, `hitbox`), and comment box.
  - `Enter` / `Cmd+Enter` submits and immediately unpauses gameplay.
- **Live Entity & Asset Picking:** Clicking or drawing a box over world geometry raycasts into the active Bevy world (`GlobalTransform`, `Sprite`, `Handle<Image>`, custom spawn IDs) to automatically resolve the exact entity name, component ID, and source asset path underneath the cursor — not just screen coordinates.
- **100% Shared Storage Format:** Writes directly into the same `<game-dir>/docs/captures/` PNG + `.meta.json` + `_crops/*.png` and `<game-dir>/docs/review_ledger.json` (`capture_reviews`) format used by the Web **Captures** tab, so notes created in-game and in-browser stay seamlessly interoperable.

---

## 4. Retroactive Rolling Frame Ring Buffer *(Option 3)*

For fast-paced action/combat games where animation hitboxes, parry windows, or particle glitches vanish before a human can react:
- Keep a lightweight rolling ring buffer of the last **3–5 seconds** (e.g., 60–120 frames at 20–30 fps) in memory while playtesting.
- Pressing a retroactive capture hotkey dumps the clip into `docs/captures/` so you can **scrub frame-by-frame** inside the **Captures** tab, select the exact bad frame, drag-crop the issue, and leave a comment.

---

## 5. Push-to-Talk Voice Notes While Playtesting

- Hold a configurable PTT key while playing to speak an observation aloud (e.g., *"the wall torch clips through the archway on the right"*).
- On release, capture the frame + `.meta.json` and transcribe the audio locally (e.g., `whisper.cpp`) or via API into a draft entry under `capture_reviews`, letting you review and crop it after the run without ever stopping to type.

---

## 6. One-Click Before / After Re-Capture Verification

- Because every playtest capture saves its exact `camera: { x, y, zoom }` and `level_id`, add a **Re-Capture & Compare** action on resolved annotations inside the **Captures** tab.
- Clicking it calls `director/capture_view` at the saved camera pose and renders an interactive side-by-side / swipe slider comparing the original issue crop against the newly captured frame.
