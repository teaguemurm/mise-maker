# Source-Agnostic, Editable Asset Sourcing & Generation Pipeline

All reusable scripts live in `director-console/tools/` and operate against any game repo via `STUDIO_GAME_DIR` or `--game-dir` / `--project` / `--level`.

Every game can configure and edit its asset workflow live inside the Director's Console (**Tab `5`: Asset Pipeline**), persisted to `<game-dir>/pipeline.config.json`.

## Core Philosophy: Mix Existing Assets & Optional AI Generation Freely
1. **No Lock-In to One Source:** Combine **Drive archive reuse (Tier 0A)**, **open-source / CC0 packs (Tier 0B)**, **purchased commercial packs (Tier 0C)**, **hand-authored art**, and **optional 3-tier AI generation (Tiers 1–3)** in whatever ratio fits the game.
2. **Unified Finishing & Anti-Soup Cohesion:** Whether an asset came from itch.io, Kenney CC0, Drive, or a diffusion/audio model, run it through the same configurable finishing tools (`pixelize.py`, `pack_spritesheet.py`, `gen_audio.py finish`) so palette, texel density, foot-anchors, and LUFS loudness stay cohesive.
3. **Lightweight Provenance & Auto-`CREDITS.md`:** `tools/ingest_pack.py` records `source_type`, `license`, `author`, `pack_name`, and `source_url` in `<game-dir>/assets/provenance.json` and auto-generates `<game-dir>/assets/CREDITS.md`.
4. **Feedback Semantics:** All notes in `docs/review_ledger.json` are **Feedback for Agent**. Never paste raw user critiques verbatim into diffusion or audio prompts (prevents negative-prompt leakage); translate critiques into positive physical descriptions, approved style references, sourcing criteria, or DSP parameters.

## Sourcing & Pack Ingest (Tier 0)
- **Tier 0A — Internal Drive Archive (`drive_sync.py`):**
  ```bash
  uv run tools/drive_sync.py list --search stone
  ```
- **Tier 0B / 0C — Open-Source, CC0, Paid, or Local Packs (`ingest_pack.py`):**
  ```bash
  uv run tools/ingest_pack.py \
    --game-dir ../cindervault \
    --source ~/Downloads/kenney_tiny_dungeon.zip \
    --target-subdir textures \
    --finish pixelize \
    --source-type cc0 \
    --license CC0-1.0 \
    --author "Kenney" \
    --pack-name "Tiny Dungeon"
  ```
  Also runnable directly from **Tab `5` → Ingest Pack & Credits** in the Director's Console.

## Optional Visual Generation & Finishing Pipeline (Configured in `pipeline.config.json`)
- **Tier 1 (Local `mflux`):** `tools/gen_tex.py` (reads default model, LoRAs, palette, and style prefix/suffix from `pipeline.config.json`).
- **Tier 2 (Colab GPU):** `tools/colab_lora.py`, `tools/colab_3d.py` (`TRELLIS.2`), `tools/colab_tex.py`.
- **Tier 3 (Nano Banana 3):** `tools/gen_tex.py --backend tier3` or Antigravity `image-generator`.
- **Unified Finishing (`tools/pixelize.py`):** Nearest-neighbor downscale, shared palette, `--alpha-threshold`, `--auto-cutout-bg`.
- **Foot-Anchor Sprite Packing (`tools/pack_spritesheet.py`):** Transparent-gutter segmentation, uniform sheet-wide scaling, magenta fringe despill, and pixel-exact bottom-center foot anchor alignment.

## Optional Audio Generation & Local DSP Mastering (Configured in `pipeline.config.json`)
- **Tier 1 (Local `ffmpeg` + `soundfile` DSP):** `tools/gen_audio.py finish --preset <name>` reads all custom/edited EQ, LUFS, max-duration, and fade-out presets directly from `<game-dir>/pipeline.config.json`.
- **Tier 2 (Colab GPU):** `tools/colab_audio.py sfx` (`TangoFlux` multi-seed staging) & `music` (`ACE-Step`).
- **Tier 3 (Flagship Cloud):** `tools/gen_audio.py tier3` (`Lyria 3.5`, `Gemini TTS`).

## Unified Review Gate (`tools/asset_review.py`)
```bash
uv run tools/asset_review.py scan --game-dir ../cindervault --scope all
```
Every sourced or generated asset flows through Tab `1` (**Asset Review Gate**) with SHA-256 `re-review` tracking.
