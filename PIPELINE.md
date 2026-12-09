# Hybrid Asset Generation, Packing & Review Pipeline

All reusable scripts live in `director-console/tools/` and operate against any game repo via `STUDIO_GAME_DIR` or `--game-dir` / `--project` / `--level`.

## Core Policies
1. **Zero External Asset Downloads:** Only assets generated through this 3-tier pipeline (or reused from `My Drive/Assets`) may enter a game.
2. **Reuse-First Catalog Check (`drive_sync.py`):** Always search `~/.cache/dungeon-assets/catalog.json` before generating anything new:
   ```bash
   uv run tools/drive_sync.py list --search stone
   uv run tools/drive_sync.py list --search unused
   ```
3. **In-Place Replacement & Mandatory Drive Sync:** Keep canonical filenames (never `_v2`/`_final`). Push updated raw + finished files with `uv run tools/drive_sync.py push <path> --kind <kind> --project <proj> --level <lvl> --force`.
4. **Feedback Semantics:** All notes in `docs/review_ledger.json` are **Feedback for Agent**. Never paste raw user critiques verbatim into diffusion or audio prompts (prevents negative-prompt leakage); translate into positive physical descriptions, approved reference images, or DSP adjustments.

## Visual Pipeline (3 Tiers + Unified Finishing + Foot-Anchor Packing)
- **Tier 1 (Local `mflux`):** `tools/gen_tex.py` (default `flux3-image-klein`, stackable Style/Setting LoRAs, high-res raw archived automatically in `~/.cache/dungeon-assets/raw/<project>/<level>/`).
- **Tier 2 (Colab GPU):** `tools/colab_lora.py` (Style/Setting LoRAs), `tools/colab_3d.py` (`TRELLIS.2` + decimation), `tools/colab_tex.py` (batch/rembg).
- **Tier 3 (Nano Banana 3):** `tools/gen_tex.py --backend tier3` or Antigravity `image-generator` for complex sprites, UI icons, and style anchors.
- **Unified Finishing (`tools/pixelize.py`):** Nearest-neighbor downscale, optional shared palette, `--alpha-threshold 128`, `--auto-cutout-bg`.
- **Foot-Anchor Sprite Packing (`tools/pack_spritesheet.py`):** Extracts frame bounding boxes, trims/normalizes height, and packs every animation frame onto a pixel-exact `cell_w × cell_h` grid aligned to a shared bottom-center foot anchor `(anchor_x, anchor_y)`:
  ```bash
  uv run tools/pack_spritesheet.py \
    --sheet raw_hero_strip.png --in-cols 4 --in-rows 1 \
    --cell-w 32 --cell-h 32 --cols 4 --foot-margin 2 \
    --target-height 24 --auto-cutout-bg --alpha-threshold 128 \
    --output ../cindervault/assets/sprites/hero_knight.png
  ```

## Audio Pipeline (3 Tiers + Multi-Seed Staging)
- **Tier 1 (Local `ffmpeg` + `soundfile` DSP):** `tools/gen_audio.py finish` with curated EQ/LUFS/trim presets (`ui`, `whoosh_light`, `whoosh_heavy`, `impact_dry`, `impact_sub`, `impact_metal`, `vocal`, `ambience`, `music`) + local pitch/layer variations.
- **Tier 2 (Colab GPU):** `tools/colab_audio.py sfx` (`TangoFlux` `--candidates 2 --staging-dir ...`) & `music` (`ACE-Step`).
- **Tier 3 (Flagship Cloud):** `tools/gen_audio.py tier3` (`Lyria 3.5`, `Gemini TTS`).
- **Dry-Foley Rule:** Describe physical objects/actions with zero musical keywords; audition every candidate before promoting via `tools/gen_audio.py promote`.

## Unified Review Gate (`tools/asset_review.py`)
```bash
uv run tools/asset_review.py scan --game-dir ../cindervault --scope all
uv run tools/asset_review.py summary --game-dir ../cindervault --status redo,edit --format markdown
```
Or triage visually inside the Director's Console (`studio/`).
