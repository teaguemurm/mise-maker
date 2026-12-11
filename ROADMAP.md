# Director's Console — Roadmap & Future Ideas

This document tracks planned evolutions and high-leverage ideas for `director-console` and its engine integration contracts.

> **Scope & Stabilization Discipline:** The optional built-in genre tabs exist as **living examples and starter workbenches** that demonstrate how the console adapts to different game types — meant to be toggleable, editable, and disposable rather than bloated permanent mini-editors. Once **Performance & Budget Triage** lands, **new built-in tabs are feature-frozen** so focus stays on rock-solid polish, a first-class **Local Bundled MCP Server**, and effortless agent-authored `.director/tabs/*.tsx` customization.

---

## 1. Local Bundled MCP Server (`director-console-mcp`) *(Shipped)*

Today, Director's Console bridges back to coding agents via **Copy Review Prompt** and `docs/review_ledger.json`. Keeping clipboard prompts as the zero-setup fallback is great for onboarding, while bundling a thin local **Model Context Protocol (MCP)** server on top of the existing sidecar API (`127.0.0.1:4174`) turns Director's Console into a closed-loop teammate across **Claude Code**, **Cursor**, **Codex**, **Antigravity**, and any other MCP client.

### Core Capabilities
- **Semantic Review Queue Tools:** `review_get_open_items` (returning cropped cutout image paths/buffers, full screenshot paths, `world_pos`, `camera`, `level_id`, `nearby_entities`, and open git context), `review_get_asset`, `review_get_design_audit`, and `review_mark_ready_for_verification` (transitions items to `re-review` / needs verification with a fix summary — never allowing an agent to auto-approve human verdicts).
- **Self-Healing Custom Tabs:** Expose `console_get_custom_tab_errors` so when an agent authors or edits `<game-dir>/.director/tabs/*.tsx`, it can read `esbuild` compilation and runtime boundary errors directly and self-heal broken tabs in a single turn.
- **Live Data, Simulation & Regression Execution:** Expose allowlisted wrappers around `/api/data/*`, `/api/simulations/*`, and `/api/commands/*` (`run_linter`, `run_simulation`, `rescan_assets`, `promote_seed`) so agents can tune, run Monte Carlo regressions, and diff outcomes in one loop.
- **Autonomous Verification & Capture Loop:** Expose `capture_request_verification_snap` / `capture_views` / `get_telemetry` (via `bevy_remote`, Playwright/Phaser scripts, or future engine bridges) so coding agents can boot to a saved camera pose or repro state, verify their own visual fixes, and queue Before/After comparisons for asynchronous human review.
- **Zero-Friction Setup:** Bundled right inside the repo (`npm run mcp` / `stdio` entrypoint) with one-click MCP config snippets inside **Settings** for Claude Code, Cursor, Codex, and Antigravity.

---

## 2. Performance & Frame-Time Budget Triage *(Shipped — Built-In Tabs Now Feature-Frozen)*

Coding agents routinely introduce silent performance regressions (`O(n²)` update loops, per-frame allocations, oversized uncompressed textures, runaway entity counts). Adding lightweight runtime performance telemetry closes that blind spot:
- **Runtime Metrics in `.meta.json` & Live Bridge:** Optionally record frame-time percentiles (`p50`/`p95`/`p99`), FPS dips, draw calls, entity counts, and texture/heap memory alongside playtest captures and live snapshots.
- **Budget Guardrails & Diffing:** Define per-game budgets in `studio.config.json` (e.g., `16.6ms` frame target, max draw calls, max texture MB), highlight spikes and commit-over-commit regressions, and file structured perf review items straight into `docs/review_ledger.json` and MCP.

---

## 3. Save-State "Repro Cartridges" & Autonomous Overnight QA Inbox *(Repro Snapshots Shipped · Overnight Bot Sweeps Planned)*

Move Director's Console from purely reactive human bug-spotting to a proactive **Agent Run → Morning Review Inbox** loop:
- **Save-State & Determinism Snapshots *(Shipped)*:** `F10` / `\` captures now accept an optional `repro` block (`seed`, `url_params`, `replay_cmd`, inline `state` or `.repro.json` sidecar) surfaced in **Captures** and MCP `review_inspect_capture` (with a working reference in *Cinder Hop*).
- **Headless Playtest & Invariant Sweeps *(Planned)*:** Let scripted agent runs / bot fuzzers execute across multiple seeds overnight and automatically drop screenshots + `.meta.json` into **Captures** whenever an invariant triggers (OOB fall, frame-time spike, soft-lock, asset error).

---

## 4. Next Engine Bridges: Three.js / R3F & Thin Godot 4 QA Bridge

- **Three.js / React Three Fiber (Next Full Editorless Stack):** Like Phaser and Bevy, R3F is code-first, widely used with coding agents, and has no native visual editor — making Director's Console's full Core + `.glb` asset triage + Captures + Perf loop immediately high-value.
- **Godot 4 (Thin QA / Captures / Assets / MCP Bridge):** Because Godot 4 already has a mature built-in visual editor (Inspector, TileMap, AnimationPlayer), avoid duplicating editor UI. Instead, ship a lightweight GDScript `Autoload` (`director_bridge.gd`) + `docs/agent/STACK_GODOT.md` focused strictly on what Godot lacks natively: `\`/`F10` playtest captures with `.meta.json` world-space projection, optional localhost live bridge for camera teleport / verification re-captures, asset provenance/`CREDITS.md`, simulations, and MCP routing.

---

## 5. Native In-Game Annotation Overlay *(Option 2 — Planned Evolution)*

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
