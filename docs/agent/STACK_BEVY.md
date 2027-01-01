# Flagship Stack Blueprint — Rust + Bevy

**Rust + Bevy** is Mise Maker's native flagship stack: high-performance 2D/3D rendering, native filesystem captures, hot-reloadable declarative data, optional zero-Bevy schema validation, and optional live `bevy_remote` RPC inspection.

---

## 1. Recommended Project Layout

Start lean with JSON data files (zero codec boilerplate) and graduate to a multi-crate RON workspace only if you want compile-time Rust schema validation:

```
<game-dir>/
├── Cargo.toml
├── studio.config.json      # commands.play = ["cargo", "run"], commands.linter = ["cargo", "test"]
├── pipeline.config.json
├── AGENTS.md / CLAUDE.md
├── assets/                 # Textures, sprite sheets, audio, glTF/GLB
├── data/                   # Declarative JSON (or RON with data_codec)
├── docs/
│   ├── GAME_DESIGN.md
│   ├── captures/           # Native PNG + .meta.json playtest screenshots
│   └── review_ledger.json
├── .mise-maker/
│   └── tabs/               # Game-specific custom Mise Maker tabs (*.tsx)
└── src/                    # (or crates/game_data + crates/game_app)
```

---

## 2. Native Playtest Capture Hotkey (`docs/captures/`)

Read `capture.silentHotkey` (default `Backslash`) and `capture.pauseHotkey` (default `F10`) from `studio.config.json` (or default to `KeyCode::Backslash` / `KeyCode::F10`):
- Trigger Bevy's built-in `Screenshot::primary_window()` saved to `docs/captures/playtest_<timestamp>.png` (captures the full window including Bevy UI/HUD by default).
- Write a companion `docs/captures/playtest_<timestamp>.meta.json` containing `{ captured_at, source: "hotkey", paused_on_capture, level_id, room_id, camera: { x, y, zoom }, viewport: { width, height }, player, entities }`.
- Mise Maker watches `docs/captures/` via `fs.watch` and pops new frames into the **Captures** tab automatically with screen-to-world coordinate projection.

---

## 3. Optional Upgrades (Add When Needed)

1. **Automated Self-Vision (`--capture-views`):**
   - Support a `--capture-views` CLI flag that renders key views into `docs/captures/*.png` and exits cleanly.
   - Visually inspect those PNGs before inviting the user to playtest.
2. **Typed RON + `data_codec` (only when `dataFormat: "ron"`):**
   - Keep schemas in a zero-Bevy `crates/game_data` crate so `cargo test -p game_data` finishes in < 1s.
   - Expose a tiny `data_codec` binary implementing `ron2json <kind> <path>` and `json2ron <kind> <path>` configured under `studio.config.json` → `codec`.
3. **Live Bevy Remote Protocol (`bevy_remote`, `http://127.0.0.1:15702`):**
   - Enable `RemotePlugin` + `RemoteHttpPlugin` and expose `mise/get_snapshot`, `mise/teleport_camera`, `mise/teleport_player`, `mise/set_debug`, `mise/step_frame`, `mise/capture_view`, `mise/reload_data`, and optional `mise/set_transform` (for real-time WYSIWYG drag preview from Mise Maker's 2D/3D **World & Scene** editor).
   - Keep this opt-in—don't add BRP plumbing until the core prototype is fun.

---

## 4. Verification Checklist Before Human Playtest

1. Run `cargo test` (data invariants, reachability/overlap checks, asset path validation).
2. Confirm `cargo run` launches cleanly from Mise Maker's **▶ Play** button.
3. If `--capture-views` is wired, run it and visually inspect the generated frames in `docs/captures/`.

---

## Data-Driven Parity Enforcement (`verify` / `parity-audit`)
- **Single Source of Truth for Worlds:** Author static world layout and placed entities in declarative data files (`data/levels/*.json` or `.ron`) rather than hardcoding literal world coordinates (e.g., `to_world(x, y)`) in Rust startup systems—whether your game places terrain, structures, lights, characters, interactables, or triggers—so **World & Scene** matches the live Bevy world 1:1.
- **Explicit Opt-Outs for Pure Decor / VFX:** Annotate purely cosmetic ambient overlays or transient runtime VFX with `// @mise-decor` or `// @mise-fx`.
- **Discoverable Assets on Disk:** Ensure every `asset_server.load("...")` path and every asset reference in `data/` resolves to a real file under `assets/`—enforced automatically by Mise Maker's `verify` and `parity-audit` actions.

## Direct Verification Jump (`mise/jump_to` & Checkpoints)
- Advertise `"jump_to"` (and optional `"teleport_player"`) plus `checkpoints: [{ id, label, scene? }]` in `POST /api/game/live-state`.
- Read `MISE_VERIFY_TARGET` on startup for **Play & Jump** boot warps and report `"consumed_boot_jump": true` once handled.
- Handle `"mise/jump_to"` and `"mise/teleport_player"` inside `process_live_commands` (see `examples/lantern-ward/src/mise_bridge.rs` & `main.rs`).
