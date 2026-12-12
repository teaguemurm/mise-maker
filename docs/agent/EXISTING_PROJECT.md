# Director's Console — Existing Project Integration Guide

When Director's Console is attached to an **existing game repository**, do **not** rewrite the game's architecture to match a rigid template. Instead, inspect the existing codebase first and propose a lightweight, tiered binding plan.

---

## Step 0: Inspect Before Modifying

1. Read `studio.config.json`, `pipeline.config.json`, and `docs/DIRECTOR_CONSOLE.md`.
2. Explore the existing repo layout (engine, entrypoint, asset directory, data/config files, build/run scripts).
3. If `pipeline.config.json` specifies `sourcing.local_library_path`, inspect or enrich `docs/local_asset_inventory.json` before suggesting new external assets.
4. Present a concise **Integration Plan** to the user covering Tiers 0, 1, and 2 below before making invasive code changes.

---

## Tier 0 — Works Immediately (Zero Code Changes)

Confirm these work out of the box and fix paths in `studio.config.json` if needed:
- **Assets Tab:** Points `assetsDir` at the repo's real asset folder (`assets`, `public/assets`, etc.).
- **Tuning Tab:** Points `dataDir` at the repo's JSON/TOML/YAML/RON config folder.
- **Play & Linter Buttons:** Verify `commands.play` starts the game cleanly and `commands.linter` runs tests or typechecks.
- **Captures Tab:** Any PNG dropped into `docs/captures/` appears immediately.

---

## Tier 1 — High-ROI Lightweight Bindings (~10–15 Minutes)

Wire these minimal hooks without disturbing core gameplay architecture:
1. **Playtest Capture Hotkey (`\` silent, `F10` pause-and-snap):**
   - **TypeScript + Phaser / Three.js / Web:** Add a small `directorBridge.ts` module that snapshots the canvas and POSTs `{ pngBase64, meta }` to `http://127.0.0.1:4174/api/captures/ingest` (see `STACK_PHASER.md` / `STACK_THREE.md`).
   - **C# + MonoGame / Rust + Bevy / Native:** Write `docs/captures/playtest_<timestamp>.png` and companion `.meta.json` directly on disk (see `STACK_MONOGAME.md` / `STACK_BEVY.md`).
2. **Externalize Key Tuning Constants (Optional):** If key gameplay feel constants (speeds, cooldowns, spawn rates, damage) are currently hardcoded, propose moving the highest-leverage ones into a clean JSON file under `data/` so the user can tune them live in the **Tuning** tab.

---

## Tier 2 — Tailored Studio Mutation (High Impact)

1. **Game-Specific Custom Tabs (`.director/tabs/*.tsx`):**
   - Based on what makes this game unique, propose **1–2 custom tabs** (see `CUSTOM_TABS.md`) that visualize and edit the game's actual data files (e.g., card/item balance curves, enemy wave tables, dialogue trees, level/room layouts, shader/palette tweaks).
   - Custom tabs require **zero changes** to `director-console` and automatically persist feedback into `docs/review_ledger.json` → `custom_reviews`.
2. **Optional Live Engine Bridge:**
   - For Bevy projects that benefit from live camera teleportation, debug toggles, or telemetry breadcrumbs, optionally add `bevy_remote` (`director/*` RPC methods — see `STACK_BEVY.md`).
