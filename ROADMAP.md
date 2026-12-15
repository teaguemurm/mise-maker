# Mise Maker — Roadmap & Future Ideas

This document tracks planned evolutions and high-leverage ideas for `mise-maker` and its engine integration contracts.

> **Scope & Stabilization Discipline:** The optional built-in genre tabs exist as **living examples and starter workbenches** that demonstrate how the console adapts to different game types — meant to be toggleable, editable, and disposable rather than bloated permanent mini-editors. Once **Performance & Budget Triage** lands, **new built-in tabs are feature-frozen** so focus stays on rock-solid polish, a first-class **Local Bundled MCP Server**, and effortless agent-authored `.mise-maker/tabs/*.tsx` customization.

---

## 1. Local Bundled MCP Server (`mise-maker-mcp`) *(Shipped)*

Mise Maker bundles a zero-dependency **Model Context Protocol (MCP)** server directly on top of the local sidecar API (`http://127.0.0.1:4174/mcp` over Streamable HTTP, plus standalone `stdio` via `npm run mcp`), while keeping **Copy for Agent** clipboard prompts as a zero-setup fallback across **Claude Code**, **Cursor**, **Codex**, **Antigravity**, and any other MCP client.

### Shipped Capabilities
- **Semantic Review Queue & Asset Tools:** `mise_status`, `review_get_queue`, `review_inspect_capture` (returning inline PNG crop buffers, full screenshot paths, `world_pos`, `camera`, `level_id`, `nearby_entities`, and repro state), `asset_propose_options`, `asset_groups`, and `review_mark_addressed` (transitions items to `re-review` with a fix summary — never allowing an agent to auto-approve human verdicts).
- **Self-Healing Custom Tabs:** `custom_tabs_inspect` exposes `esbuild` compile errors, browser runtime boundary errors, and `mcpReadiness` so agents authoring `<game-dir>/.mise-maker/tabs/*.tsx` can self-heal in a single turn.
- **Live Data, Simulation & Action Execution:** Allowlisted tools (`game_data`, `simulations_inspect`, `performance_inspect`, `pipeline_get_rules`, `run_studio_action`) let agents patch structured data, run verification/parity checks, and diff simulation runs in one loop.
- **Autonomous Verification & Capture Loop:** `game_control`, `capture_snap`, and `game_live_rpc` let agents launch/stop the game, inspect runtime logs, capture verification screenshots, and attach Before/After proof for human sign-off.
- **Zero-Friction Setup:** Auto-launched with `npm start` / `mise-maker open`, with one-click MCP config snippets inside the **Welcome Launcher**, **Quickstart** drawer, and **Settings (`,`)**.

---

## 2. Performance & Frame-Time Budget Triage *(Shipped — Built-In Tabs Now Feature-Frozen)*

Coding agents routinely introduce silent performance regressions (`O(n²)` update loops, per-frame allocations, oversized uncompressed textures, runaway entity counts). Adding lightweight runtime performance telemetry closes that blind spot:
- **Runtime Metrics in `.meta.json` & Live Bridge:** Optionally record frame-time percentiles (`p50`/`p95`/`p99`), FPS dips, draw calls, entity counts, and texture/heap memory alongside playtest captures and live snapshots.
- **Budget Guardrails & Diffing:** Define per-game budgets in `studio.config.json` (e.g., `16.6ms` frame target, max draw calls, max texture MB), highlight spikes and commit-over-commit regressions, and file structured perf review items straight into `docs/review_ledger.json` and MCP.

---

## 3. Save-State "Repro Cartridges" & Autonomous Overnight QA Inbox *(Repro Snapshots Shipped · Overnight Bot Sweeps Planned)*

Move Mise Maker from purely reactive human bug-spotting to a proactive **Agent Run → Morning Review Inbox** loop:
- **Save-State & Determinism Snapshots *(Shipped)*:** `F10` / `\` captures now accept an optional `repro` block (`seed`, `url_params`, `replay_cmd`, inline `state` or `.repro.json` sidecar) surfaced in **Captures** and MCP `review_inspect_capture` (with a working reference in *Cinder Hop*).
- **Headless Playtest & Invariant Sweeps *(Planned)*:** Let scripted agent runs / bot fuzzers execute across multiple seeds overnight and automatically drop screenshots + `.meta.json` into **Captures** whenever an invariant triggers (OOB fall, frame-time spike, soft-lock, asset error).

---

## 4. Engine Bridges: Three.js & C# + MonoGame *(Shipped)* · Thin Godot 4 QA Bridge *(Planned)*

- **TypeScript + Three.js & C# + MonoGame *(Shipped)*:** Full flagship stack blueprints (`STACK_THREE.md`, `STACK_MONOGAME.md`), auto-detection, live SSE **World & Scene** sync, and runnable reference microgames (`examples/sunstone-keep`, `examples/hexbound`) now ship alongside **TypeScript + Phaser** (`examples/cinder-hop`) and **Rust + Bevy** (`examples/lantern-ward`).
- **Godot 4 (Thin QA / Captures / Assets / MCP Bridge — Planned):** Because Godot 4 already has a mature built-in visual editor (Inspector, TileMap, AnimationPlayer), avoid duplicating editor UI. Instead, ship a lightweight GDScript `Autoload` (`mise_bridge.gd`) + `docs/agent/STACK_GODOT.md` focused strictly on what Godot lacks natively: `\`/`F10` playtest captures with `.meta.json` world-space projection, optional localhost live bridge for camera teleport / verification re-captures, asset provenance/`CREDITS.md`, simulations, and MCP routing.

---

## 5. Native In-Game Annotation Overlay *(Option 2 — Planned Evolution)*

The current **Captures** tab (Option 1) pairs an in-game screenshot hotkey (`\` by default, configurable in the web app) with cropping and commenting inside the Web Mise Maker. The next evolution brings lightweight visual pinning and cropping **directly inside the running Bevy game window** so single-monitor playtesting needs zero window switching.

### Core Capabilities
- **Reusable Dev-Only Crate (`bevy_mise_feedback`):** Opt-in Bevy plugin (`bevy_egui` or custom `bevy_ui` overlay) gated behind a `dev` feature flag so any game adopts it with one `.add_plugins(...)` line.
- **Freeze-Frame Region Cropping & Markup:** Pressing the pause-capture hotkey freezes gameplay and renders a darkened interactive overlay directly over the paused frame:
  - Drag a marquee rectangle to crop/highlight an issue.
  - Optional quick arrow / circle callout strokes.
  - Inline popover with category dropdown, quick-tag chips (`clipping`, `misaligned`, `lighting`, `hitbox`), and comment box.
  - `Enter` / `Cmd+Enter` submits and immediately unpauses gameplay.
- **Live Entity & Asset Picking:** Clicking or drawing a box over world geometry raycasts into the active Bevy world (`GlobalTransform`, `Sprite`, `Handle<Image>`, custom spawn IDs) to automatically resolve the exact entity name, component ID, and source asset path underneath the cursor — not just screen coordinates.
- **100% Shared Storage Format:** Writes directly into the same `<game-dir>/docs/captures/` PNG + `.meta.json` + `_crops/*.png` and `<game-dir>/docs/review_ledger.json` (`capture_reviews`) format used by the Web **Captures** tab, so notes created in-game and in-browser stay seamlessly interoperable.

---

## 6. Retroactive Rolling Frame Ring Buffer *(Option 3)*

For fast-paced action/combat games where animation hitboxes, parry windows, or particle glitches vanish before a human can react:
- Keep a lightweight rolling ring buffer of the last **3–5 seconds** (e.g., 60–120 frames at 20–30 fps) in memory while playtesting.
- Pressing a retroactive capture hotkey dumps the clip into `docs/captures/` so you can **scrub frame-by-frame** inside the **Captures** tab, select the exact bad frame, drag-crop the issue, and leave a comment.

---

## 7. Push-to-Talk Voice Notes While Playtesting

- Hold a configurable PTT key while playing to speak an observation aloud (e.g., *"the wall torch clips through the archway on the right"*).
- On release, capture the frame + `.meta.json` and transcribe the audio locally (e.g., `whisper.cpp`) or via API into a draft entry under `capture_reviews`, letting you review and crop it after the run without ever stopping to type.

---

## 8. One-Click Before / After Re-Capture Verification *(Shipped)*

- Because every playtest capture saves its exact `camera: { x, y, zoom }` and `level_id` (and MCP `review_mark_addressed` accepts `verificationCapture`), **Captures** now ships an interactive **Before / After Swipe Slider & Side-by-Side Comparison** mode plus live **Re-Capture** verification.

---

## 9. Brand Charm & Mascot — "Mise" the Fussy Stage-Director Mouse *(Future / Not Yet Implemented)*

- Introduce **"Mise"**, a charming, slightly fussy stage-director mouse mascot (tiny beret/headset, viewfinder framing gesture, clipboard/chalk mark) for future branding & UI delight: favicon/wordmark, Welcome Launcher accent, playful empty-state illustrations, and subtle review-queue celebrations.
- Intentionally held back for now so core creative-director workflows, MCP reliability, and flagship stack microgames stay front and center first.
