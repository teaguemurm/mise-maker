# Source-Agnostic, Editable Asset Sourcing & Provenance Pipeline

Mise Maker runs **100% on Node.js** — asset scanning, SHA-256 `re-review`, Web Audio waveforms, and `assets/CREDITS.md` generation require zero Python or external runtimes.

Every game configures its asset workflow live inside Mise Maker (**Settings (`,`) → Assets & Sourcing**), persisted to `<game-dir>/pipeline.config.json`.

## Core Philosophy: Bring Your Own Generators, Share One Review & Provenance Layer
1. **No Lock-In to One Source or AI Provider:** Combine **Local Asset Library reuse**, **open-source / CC0 packs**, **purchased commercial packs**, **hand-authored art**, and **optional bring-your-own AI generation** in whatever ratio fits the game.
2. **Build Your Own Generation & Finishing Pipeline:** Mise Maker intentionally stays free of hardcoded cloud notebooks, Python wrappers, or vendor lock-in. Use the **Asset Pipeline Setup Kit** inside **Settings → Assets & Sourcing** (and [docs/agent/ASSET_PIPELINE.md](docs/agent/ASSET_PIPELINE.md)) to have your coding agent scaffold a tailored generator or finishing script inside `<game-dir>/scripts/` (Cloud API, local ComfyUI/Apple Silicon, zero-AI packs/procedural, or custom cloud worker).
3. **Lightweight Provenance & Pure-Node `CREDITS.md`:** Record `source_type`, `license`, `author`, `pack_name`, and `source_url` in `<game-dir>/assets/provenance.json`, then run **Rebuild CREDITS.md** from **Settings → Assets & Sourcing** (or MCP `run_studio_action("rebuild-credits")`) to regenerate `<game-dir>/assets/CREDITS.md`.
4. **Feedback Semantics:** All notes in `docs/review_ledger.json` are **Feedback for Agent**. Never paste raw user critiques verbatim into generation prompts (prevents negative-prompt leakage); translate critiques into positive physical descriptions, approved style references, sourcing criteria, or DSP parameters.

## Sourcing & Local Library Reuse
- **Local Asset Library Folder:** Point `sourcing.local_library_path` at a folder of existing packs, sprites, or SFX on your machine and scan it into `docs/local_asset_inventory.json` from **Settings → Assets & Sourcing**.
- **Provenance Tracking:** Keep third-party pack metadata in `<game-dir>/assets/provenance.json` and rebuild `<game-dir>/assets/CREDITS.md` via the built-in pure-Node `rebuild-credits` action.

## Unified Review Gate (Built-In Node Scanner)
Mise Maker scans all 2D, 3D (`.glb`, `.gltf`, `.fbx`, `.obj`), and audio assets natively in Node.js and computes audio waveforms in-browser via Web Audio API. Every sourced or generated asset flows through **Asset Review Gate** with automatic SHA-256 `re-review` tracking whenever a file is revised in place.
