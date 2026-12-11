# Director's Console — Bring-Your-Own Asset Pipeline Contract

Director's Console ships **universal finishing, pack-ingest, and review tools** (`pixelize.py`, `pack_spritesheet.py`, `gen_audio.py`, `ingest_pack.py`) and leaves **asset generation providers** completely up to each game repo.

Any coding agent can use this contract to scaffold a custom, project-local asset pipeline inside `<game-dir>/scripts/` wired cleanly to `<game-dir>/pipeline.config.json` and the **Asset Review Gate**.

---

## 1. Where Custom Pipeline Code Lives

- **Game Repo (`<game-dir>/scripts/`):** Put provider-specific generators here (e.g., `scripts/gen_image.mjs`, `scripts/gen_sfx.py`, `scripts/asset_pipeline.py`) plus `.env.example` documenting required API keys or local endpoints. **Never commit secrets** (ensure `.env` is gitignored).
- **Director's Console (`director-console/addons/python-finishing/`):** Optional `uv`/Python post-processing scripts you can invoke from your own generators so every asset—whether hand-drawn, CC0, purchased, or AI-generated—shares the same palette, sprite grid, loudness, and provenance format.

---

## 2. `pipeline.config.json` Contract

Every game configures its allowed channels, style presets, and review dropdown tiers in `<game-dir>/pipeline.config.json` (editable live in **Settings → Sourcing & Approaches / Visual / Audio**):

```json
{
  "version": 1,
  "sourcing": {
    "allow_local_library": false,
    "local_library_path": "",
    "allow_open_source": true,
    "allow_paid_packs": false,
    "allow_ai_generation": true,
    "auto_generate_credits": true
  },
  "visual": {
    "default_tier": "ai-generate-fast",
    "local_model": "gpt-image-1",
    "style_prefix": "crisp pixel art, clean silhouette, flat albedo",
    "style_suffix": "isolated on solid chroma background, no text",
    "palette": "assets/palettes/master.png",
    "pixelize": { "size": 64, "colors": 16, "dither": "none", "alpha_threshold": 128, "auto_cutout_bg": true },
    "sprite_packer": { "cell_w": 48, "cell_h": 48, "cols": 4, "foot_margin": 2, "target_height": 36, "alpha_threshold": 128, "auto_cutout_bg": true, "align": "foot" }
  },
  "audio": {
    "default_tier": "ai-sfx",
    "candidates": 2,
    "foley_suffix": "close mic studio foley, atonal, no music, no chime",
    "presets": { "...": "LUFS / EQ / fade-out presets read by gen_audio.py finish" }
  },
  "target_tiers": {
    "visual": [
      { "value": "tier0-opensource", "label": "Find Open-Source / CC0", "enabled": true, "kind": "source_open" },
      { "value": "ai-generate-fast", "label": "Generate (My Provider)", "enabled": true, "kind": "ai_gen" },
      { "value": "pixelize-cutout", "label": "Re-Finish / Cutout", "enabled": true, "kind": "finish" }
    ]
  }
}
```

### Registering Your Real Providers as `target_tiers`
When you set up a generator for a project, update `pipeline.config.json` → `target_tiers.{visual,audio,model}` so the Asset Review Gate dropdown reflects the actual tools you wired (e.g., `"ComfyUI (Local Flux)"`, `"OpenAI gpt-image-1"`, `"ElevenLabs SFX"`, `"Kenney CC0 Pack"`). Each entry has:
- `value`: stable slug stored in `docs/review_ledger.json` (`target_tier`)
- `label`: human-readable label shown in **Asset Review Gate**
- `enabled`: boolean
- `kind`: one of `'source_local' | 'source_open' | 'source_paid' | 'ai_gen' | 'finish'`

---

## 3. Optional Finishing Layer (`director-console/addons/python-finishing/`)

Pipe raw outputs from **any** upstream source through these optional `uv`/Python tools (or call equivalents in your project's own runtime):

### Pixelization, Palette Lock & Matte Cutout (`pixelize.py`)
```bash
uv run <director-console>/addons/python-finishing/pixelize.py \
  --input /tmp/raw_hero.png \
  --output assets/textures/hero.png \
  --size 64 --colors 16 --dither none \
  --alpha-threshold 128 --auto-cutout-bg \
  --palette assets/palettes/master.png
```

### Foot-Anchored Sprite Sheet Packing (`pack_spritesheet.py`)
```bash
uv run <director-console>/addons/python-finishing/pack_spritesheet.py \
  --input /tmp/raw_walk_frames.png \
  --output assets/sprites/hero_walk.png \
  --cell-w 48 --cell-h 48 --cols 4 --foot-margin 2 --target-height 36 \
  --auto-cutout-bg
```

### Local Audio Mastering, Seamless Looping & Staging Promotion (`gen_audio.py`)
Requires `ffmpeg` on `PATH` and `uv`:
```bash
# Finish a one-shot SFX or seamless music loop using presets from pipeline.config.json
STUDIO_GAME_DIR=. uv run <director-console>/addons/python-finishing/gen_audio.py finish \
  --input /tmp/raw_slash.wav \
  --output assets/audio/sword_slash.ogg \
  --preset whoosh_light

# Promote a winning multi-seed candidate from assets/_staging/ into assets/audio/
STUDIO_GAME_DIR=. uv run <director-console>/addons/python-finishing/gen_audio.py promote \
  --candidate assets/_staging/sword_slash_c2.ogg \
  --output assets/audio/sword_slash.ogg
```

### Pack Ingest, Provenance & Auto-`CREDITS.md` (`ingest_pack.py`)
```bash
uv run <director-console>/addons/python-finishing/ingest_pack.py \
  --game-dir . \
  --source ~/Downloads/kenney_pack.zip \
  --target-subdir textures \
  --finish pixelize \
  --source-type cc0 --license CC0-1.0 --author "Kenney" --pack-name "Tiny Dungeon"
```
Also runnable directly from **Settings → Python Finishing Add-On → Import Packs & Credits**.

---

## 4. Review Gate, Staging & Revision Contract

1. **In-Place Replacement:** Always overwrite the canonical path under `assets/` when revising an asset (never append `_v2` / `_final`). Director's Console hashes every file with SHA-256 and automatically transitions modified `redo` / `edit` items to **`re-review`** while preserving `previous_notes`.
2. **Multi-Candidate Staging (`assets/_staging/`):** When generating multiple audio or image takes for A/B auditioning, save candidates as:
   - `assets/_staging/<canonical_stem>_c1.<ext>`
   - `assets/_staging/<canonical_stem>_c2.<ext>`
   Director's Console groups `_c1`/`_c2` side-by-side inside the **Asset Review Gate** so the user can pick a winner and promote it with one click.
3. **Preserve Raw Originals (Recommended):** Keep high-res un-pixelized PNGs or un-mastered WAVs in a gitignored cache (e.g. `~/.cache/director-assets/raw/<project>/` or `<game-dir>/.cache/raw/`) so **Re-Finish / Cutout** and audio re-EQ never suffer generational loss.
4. **Feedback-for-Agent Semantics:** Never paste raw user review notes (e.g. *"too noisy, remove the glow"*) verbatim into generative prompts—translate critiques into positive physical descriptions, style references, or finishing parameter adjustments.

---

## 5. Starter Pipeline Blueprints

Choose the blueprint that matches the developer's machine and budget, then scaffold inside `<game-dir>/scripts/`:

### Blueprint A — Cloud API Generators (Zero Local GPU Needed)
- **Best for:** Fast setup on any laptop using API keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `FAL_KEY`, `REPLICATE_API_TOKEN`, `ELEVENLABS_API_KEY`, `MESHY_API_KEY`, etc.).
- **Scaffold:**
  - `<game-dir>/scripts/gen_asset.mjs` (or `.py`): reads `pipeline.config.json` for `style_prefix`, `style_suffix`, `palette`, and `audio.presets`; calls the chosen API; writes raw output to `.cache/raw/`; pipes through `pixelize.py` / `pack_spritesheet.py` / `gen_audio.py finish` into `assets/` (or `assets/_staging/` for multi-seed audio).
  - `<game-dir>/.env.example`: documents required environment variables without secrets.
  - Register the real provider labels in `pipeline.config.json` → `target_tiers`.

### Blueprint B — Local GPU / Apple Silicon (Offline, Zero Per-Asset Cost)
- **Best for:** Developers running local servers or CLIs such as **ComfyUI** (`http://127.0.0.1:8188`), **mflux** (Apple Silicon), **Automatic1111 / Forge**, or local audio generators.
- **Scaffold:**
  - `<game-dir>/scripts/gen_local.py` (or `.mjs`): checks that the local server/CLI is reachable (with a clear setup hint if not), submits prompts merged with `pipeline.config.json` (`style_prefix`, `style_suffix`, optional `loras`), saves raw outputs, and runs `pixelize.py` / `pack_spritesheet.py` / `gen_audio.py finish`.
  - Optionally store reusable ComfyUI workflow JSON templates under `<game-dir>/scripts/workflows/`.

### Blueprint C — Zero-AI Packs & Procedural Assets
- **Best for:** Games built from CC0/open-source packs (Kenney, OpenGameArt, Freesound, Poly Pizza), purchased itch.io packs, hand-drawn art, or procedural SVG/canvas/Web Audio synthesis.
- **Scaffold:**
  - Set `sourcing.allow_ai_generation: false` in `pipeline.config.json`.
  - Point `sourcing.local_library_path` at any local pack folder and scan into `docs/local_asset_inventory.json`.
  - Use `ingest_pack.py` (or **Settings → Import Packs & Credits**) to pull assets with unified palette/pixelize/DSP finishing and automatic `assets/CREDITS.md` tracking.
  - Optionally add `<game-dir>/scripts/build_procedural_assets.mjs` for deterministic SVG/canvas sprite sheets or synthesized SFX.

### Blueprint D — Custom Cloud GPU / Batch Worker
- **Best for:** Batch texture sets, LoRA training, or heavy 3D/audio generation on Modal, RunPod, Hugging Face Endpoints, or a personal cloud notebook.
- **Scaffold:**
  - `<game-dir>/scripts/remote_assets.py`: packages a JSON job manifest from `pipeline.config.json`, submits to the user's cloud worker, downloads raw renders to `.cache/raw/`, stages multi-seed candidates in `assets/_staging/`, and runs local finishing (`pixelize.py` / `gen_audio.py`) before review.
