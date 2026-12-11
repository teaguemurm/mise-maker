# Source-Agnostic, Editable Asset Sourcing & Finishing Pipeline

All optional visual/audio finishing and pack-ingest scripts live in `director-console/addons/python-finishing/` and operate against any game repo via `STUDIO_GAME_DIR` or `--game-dir`. Director's Console itself runs **100% on Node.js** — asset scanning, SHA-256 `re-review`, and Web Audio waveforms require zero Python.

Every game configures its asset workflow live inside Director's Console (**Settings (`,`) → Assets & Sourcing / Python Finishing Add-On**), persisted to `<game-dir>/pipeline.config.json`.

## Core Philosophy: Bring Your Own Generators, Share One Finishing & Review Layer
1. **No Lock-In to One Source or AI Provider:** Combine **Local Asset Library reuse**, **open-source / CC0 packs**, **purchased commercial packs**, **hand-authored art**, and **optional bring-your-own AI generation** in whatever ratio fits the game.
2. **Build Your Own Generation Pipeline:** Director's Console intentionally stays free of hardcoded cloud notebooks or vendor lock-in. Use the **Asset Pipeline Setup Kit** inside **Settings → Sourcing & Approaches** (and [docs/agent/ASSET_PIPELINE.md](docs/agent/ASSET_PIPELINE.md)) to have your coding agent scaffold a tailored generator inside `<game-dir>/scripts/` (Cloud API, local ComfyUI/Apple Silicon, zero-AI packs/procedural, or custom cloud worker).
3. **Unified Finishing & Anti-Soup Cohesion:** Whether an asset came from itch.io, Kenney CC0, a local folder, or any image/audio generator, pipe it through the same configurable finishing tools (`pixelize.py`, `pack_spritesheet.py`, `gen_audio.py finish`) so palette, texel density, foot-anchors, and LUFS loudness stay cohesive.
4. **Lightweight Provenance & Auto-`CREDITS.md`:** `addons/python-finishing/ingest_pack.py` records `source_type`, `license`, `author`, `pack_name`, and `source_url` in `<game-dir>/assets/provenance.json` and auto-generates `<game-dir>/assets/CREDITS.md`.
5. **Feedback Semantics:** All notes in `docs/review_ledger.json` are **Feedback for Agent**. Never paste raw user critiques verbatim into generation prompts (prevents negative-prompt leakage); translate critiques into positive physical descriptions, approved style references, sourcing criteria, or DSP parameters.

## Sourcing & Pack Ingest
- **Local Asset Library Folder:** Point `sourcing.local_library_path` at a folder of existing packs, sprites, or SFX on your machine and scan it into `docs/local_asset_inventory.json` from **Settings → Sourcing & Approaches**.
- **Open-Source, CC0, Paid, or Local Packs (`ingest_pack.py`):**
  ```bash
  uv run addons/python-finishing/ingest_pack.py \
    --game-dir ../your-game \
    --source ~/Downloads/kenney_tiny_dungeon.zip \
    --target-subdir textures \
    --finish pixelize \
    --source-type cc0 \
    --license CC0-1.0 \
    --author "Kenney" \
    --pack-name "Tiny Dungeon"
  ```
  Also runnable directly from **Settings → Python Finishing Add-On → Import Packs & Credits** in Director's Console.

## Optional Visual & Audio Finishing Scripts (`addons/python-finishing/`)
- **Pixelization & Alpha Cutout (`addons/python-finishing/pixelize.py`):** Nearest-neighbor downscale, shared palette lock, `--alpha-threshold`, `--auto-cutout-bg`.
- **Foot-Anchor Sprite Packing (`addons/python-finishing/pack_spritesheet.py`):** Transparent-gutter segmentation, uniform sheet-wide scaling, fringe despill, and pixel-exact bottom-center foot anchor alignment.
- **Local Audio Mastering & Staging Promotion (`addons/python-finishing/gen_audio.py` + `audio_master.py`):** Requires `uv` and `ffmpeg` on `PATH`.
  - `uv run addons/python-finishing/gen_audio.py finish --preset <name>` reads all custom/edited EQ, LUFS, max-duration, loop crossfade, and fade-out presets directly from `<game-dir>/pipeline.config.json`.
  - `uv run addons/python-finishing/gen_audio.py promote --candidate <path> --output <path>` promotes winning multi-seed candidates from `assets/_staging/` into canonical `assets/audio/`.

## Unified Review Gate (Built-In Node Scanner)
Director's Console scans all 2D, 3D, and audio assets natively in Node.js (zero Python required) and computes audio waveforms in-browser via Web Audio API. Every sourced or generated asset flows through **Asset Review Gate** with automatic SHA-256 `re-review` tracking whenever a file is revised in place.
