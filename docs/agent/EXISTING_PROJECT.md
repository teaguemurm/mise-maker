# Mise Maker — Existing Project Integration Guide

When Mise Maker is attached to an **existing game repository**, do **not** rewrite the game's architecture to match a rigid template. Instead, inspect the existing codebase first and propose a lightweight, tiered binding plan.

---

## Step 0: Connect MCP & Inspect Before Modifying

1. **Connect & Verify MCP:** Confirm you can reach Mise Maker's local MCP server (`http://127.0.0.1:4174/mcp`, or offline `stdio` via `npm run mcp`) by calling `mise_status`. If MCP isn't configured in your client yet, give the user the exact config snippet before proceeding.
2. Read `studio.config.json`, `pipeline.config.json`, and `docs/MISE_MAKER.md`.
3. Explore the existing repo layout (engine — including Unity, Godot, Phaser, Three.js, MonoGame, Bevy, or custom — entrypoint, asset folders, data/config files, build/run scripts).
4. If `pipeline.config.json` specifies `sourcing.local_library_path`, inspect or enrich `docs/local_asset_inventory.json` before suggesting new external assets.
5. Present a concise **Integration Plan** to the user covering Tiers 0, 1, and 2 below before making invasive code changes.

---

## Tier 0 — Complete `studio.config.json` (Zero Game Code Changes)

Attach writes minimal defaults — update `studio.config.json` so every tab matches the real repository:
- **Assets Tab:** Point `assetsDir` at the repo's real asset folder (`Assets` / `Assets/Art` for Unity, `assets`, `public/assets`, etc.).
- **Tuning Tab:** Point `dataDir` at the repo's JSON/TOML/YAML/RON config folder (e.g., `Assets/StreamingAssets` for Unity, `data`, `config`, etc.).
- **Play, Setup & Linter Commands:** Configure `commands.play`, optional `commands.setup`, and `commands.linter` (or omit `commands.play` for Editor-driven stacks like Unity).
- **Captures Tab:** Any PNG dropped into `docs/captures/` appears immediately.

---

## Tier 1 — High-ROI Lightweight Bindings (~10–15 Minutes)

Wire these minimal hooks without disturbing core gameplay architecture:
1. **Playtest Capture Hotkey (`\` silent, `F10` pause-and-snap):**
   - **Unity (C#):** Drop in `Assets/MiseMaker/MiseBridge.cs` (`ScreenCapture.CaptureScreenshotAsTexture` + `UnityWebRequest` → `http://127.0.0.1:4174/api/captures/ingest`, plus console error & frame-time forwarding — see `STACK_UNITY.md`). Preserve all `.meta` files.
   - **TypeScript + Phaser / Three.js / Web:** Add a small `miseBridge.ts` module that delegates to `GET http://127.0.0.1:4174/api/bridge/browser.js` (compositing canvas + HTML/CSS UI by default with a game-agnostic "Capture saved" popup, falling back to `canvas.toDataURL('image/png')` offline) and POSTs `{ pngBase64, meta }` to `http://127.0.0.1:4174/api/captures/ingest` (see `STACK_PHASER.md` / `STACK_THREE.md`).
   - **C# + MonoGame / Rust + Bevy / Native:** Write `docs/captures/playtest_<timestamp>.png` and companion `.meta.json` directly on disk (see `STACK_MONOGAME.md` / `STACK_BEVY.md`).
2. **Externalize Key Tuning Constants (Optional):** If key gameplay feel constants (speeds, cooldowns, spawn rates, damage) are currently hardcoded, propose moving the highest-leverage ones into a clean JSON file under `data/` so the user can tune them live in the **Tuning** tab.

---

## Tier 2 — Tailored Studio Mutation & Connection Verification

1. **Game-Specific Custom Tabs (`.mise-maker/tabs/*.tsx`):**
   - Based on what makes this game unique, propose **1–2 custom tabs** (see `CUSTOM_TABS.md`) that visualize and edit the game's actual data files (e.g., card/item balance curves, enemy wave tables, dialogue trees, level/room layouts, shader/palette tweaks).
   - Custom tabs require **zero changes** to `mise-maker` and automatically persist feedback into `docs/review_ledger.json` → `custom_reviews`.
2. **Verify Connection & All Tabs Before Playtesting:**
   - Confirm `mise_status`, verify Assets/Tuning/Captures/Performance load cleanly, verify any custom tab passes `custom_tabs_inspect` with zero errors, and report a concise pass/fail summary to the user.
