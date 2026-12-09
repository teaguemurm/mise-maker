---
name: director-console
description: >-
  Agent-Native, Zero-GUI-Editor Rust + Bevy game development workflow paired with the
  Genre-Adaptive Web Director's Console. Use when scaffolding or iterating on a Rust + Bevy
  game backed by declarative RON/TOML/WGSL data, bevy_remote live inspection, native Metal
  --capture-views self-vision, foot-anchored sprite packing, and unified docs/review_ledger.json
  review queues.
---

# Director's Console Workflow (Rust + Bevy, Zero GUI Editor)

Build and iterate on Rust + Bevy games where the **agent owns 100% of code, schemas, physics, shaders, and linters**, while the developer's sole interface is the **Web Director's Console** (`director-console/studio/`) plus playtesting the native Bevy window.

## 1. Two-Repo Boundary
- **Tool Repo (`director-console/`):** Reusable Web Director's Console (`studio/`), shared finishing & pack-ingest tools (`tools/`), and reusable skills (`plugin/`). Launch against any game via:
  ```bash
  cd /path/to/director-console/studio
  npm run dev -- --game-dir /path/to/your-game
  ```
- **Game Repo (`<game-dir>/`):** Pure game code (`Cargo.toml`, `crates/game_data`, `crates/game_app`), hot-reloadable declarative schemas (`data/*.ron`), game assets (`assets/`), `studio.config.json`, living `docs/GAME_DESIGN.md`, and `docs/review_ledger.json`.

## 2. Single Source of Truth for Declarative Data
- Never write ad-hoc RON parsers in TypeScript. Keep all schemas strongly typed in `crates/game_data` (zero Bevy dependency so `cargo test -p game_data` finishes in < 1s) and expose a tiny `data_codec` binary (`ron2json` / `json2ron`) configured in `studio.config.json`.
- Keep levels, sprite sheet metadata, combat timings, and WGSL shaders hot-reloadable so gameplay tuning never requires recompiles.

## 3. Automated Verification & Self-Vision Before Human Review
Before inviting the developer to inspect a milestone:
1. Run `cargo test --workspace` (zero wall/spawn overlaps, valid corridor/door clearances, BFS reachability across rooms + secret paths, combat frame invariants, valid asset paths).
2. Run native Metal multi-angle screenshot capture:
   ```bash
   cargo run -p game_app -- --capture-views
   ```
3. Visually inspect every screenshot in `<game-dir>/docs/captures/*.png` via `read_file` to verify crisp pixel-art texels, silhouette contrast, lighting, and camera framing.

## 4. Pixel-Art Sprite Sheet Discipline
- Source or generate sprites strictly according to `pipeline.config.json` (and finish via `tools/pixelize.py` when using pixel art).
- Pack and align animation frames with `tools/pack_spritesheet.py` so every frame lands on an exact pixel grid with a consistent bottom-center foot anchor (zero jitter).
- Verify hitboxes, hurtboxes, and foot-anchor crosshairs in the **Sprite Sheet & Animation Lab** tab.

## 5. Processing the Unified Review Queue (`docs/review_ledger.json`)
When the developer says *"process the queue"* (or pastes the output of **Copy Review Prompt**):
1. Read `<game-dir>/docs/review_ledger.json` (containing `assets`, `animation_reviews`, `level_pins`, `combat_reviews`, `capture_reviews`, and `tool_feedback`).
2. **Playtest Screenshot & Crop Annotations (`capture_reviews`):** When open annotations exist, inspect both the full frame (`docs/captures/<rel>`) and any saved crop cutout (`docs/captures/_crops/<id>.png`) via `read_file`, using the attached world coordinates, room/level metadata, and nearby entities to locate the exact asset, level object, or code responsible.
3. **Feedback Semantics:** Treat all notes as **Feedback for Agent**. Never paste raw negative critique verbatim into image/audio generation prompts (avoids negative-prompt leakage). Translate critiques into clean positive physical descriptions, approved style reference images, or targeted DSP/RON parameter updates.
4. Replace revised assets **in-place** (never `_v2`), re-run `tools/asset_review.py scan --game-dir <game-dir> --scope all` (or refresh in Director's Console; SHA-256 automatically flips changed assets to `re-review` while preserving `previous_notes`), and re-run `cargo test` + `--capture-views`.
