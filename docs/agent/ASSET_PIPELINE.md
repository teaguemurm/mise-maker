# Mise Maker — Bring-Your-Own Asset Pipeline Contract

Mise Maker ships a **100% Node.js Asset Review Gate, provenance/credits builder, and multi-candidate staging loop**, and leaves **asset generation and finishing scripts** completely up to each game repo.

Any coding agent can use this contract to scaffold a custom, project-local asset pipeline inside `<game-dir>/scripts/` wired cleanly to `<game-dir>/pipeline.config.json` and the **Asset Review Gate**.

---

## 1. Where Custom Pipeline Code Lives

- **Game Repo (`<game-dir>/scripts/`):** Put provider-specific generators and any project-specific post-processing scripts here (e.g., `scripts/gen_image.mjs`, `scripts/gen_sfx.mjs`, `scripts/finish_sprites.mjs`) plus `.env.example` documenting required API keys or local endpoints. **Never commit secrets** (ensure `.env` is gitignored).
- **Mise Maker (Built-In Node Sidecar):** Handles SHA-256 asset scanning, `assets/_staging/` winner promotion (`promote-seed`), local library indexing, and pure-Node `assets/CREDITS.md` generation (`rebuild-credits`).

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
    "by_modality": {
      "visual": { "allow_open_source": false, "allow_paid_packs": false, "allow_ai_generation": true },
      "audio": { "allow_open_source": true, "allow_paid_packs": false, "allow_ai_generation": false }
    },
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
    "presets": { "...": "LUFS / EQ / fade-out presets read by your audio finishing script" }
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

## 3. Provenance, Credits & Project-Local Finishing

- **Provenance & Pure-Node `CREDITS.md`:** Record external pack attributions in `<game-dir>/assets/provenance.json` (`source_type`, `license`, `author`, `pack_name`, `source_url`) and regenerate `<game-dir>/assets/CREDITS.md` via **Settings → Assets & Sourcing → Rebuild CREDITS.md** or MCP `run_studio_action("rebuild-credits")`.
- **Multi-Candidate Promotion:** Promote winning `_c1`/`_c2` takes from `assets/_staging/` into canonical `assets/` via the **Asset Review Gate** UI or MCP `run_studio_action("promote-seed")`.
- **Project-Local Finishing (`<game-dir>/scripts/`):** If your game needs pixelization, sprite-sheet packing, palette quantization, or `ffmpeg` LUFS mastering, keep a small script in `<game-dir>/scripts/` (using `sharp`, `canvas`, `ffmpeg`, ImageMagick, or whatever fits the project's toolchain) that reads `<game-dir>/pipeline.config.json`.

---

## 4. Review Gate, Staging, Grouping & Revision Contract

1. **In-Place Replacement:** Always overwrite the canonical path under `assets/` when revising an asset (never append `_v2` / `_final`). Mise Maker hashes every file with SHA-256 and automatically transitions modified `redo` / `edit` items to **`re-review`** while preserving `previous_notes`.
2. **Brand-New Canonical Assets Written Straight to `assets/`:** When you write a single finished file straight to `assets/<rel>` (without multi-option `_staging/`), Mise Maker's scanner indexes it as **`unreviewed`** (`New`, alongside any pre-existing unreviewed pack files, though `git_changed: true` flags uncommitted/untracked files). To promote a newly created asset into the human's **`To Verify`** (`re-review`) queue with a summary of what you added, call **`review_mark_addressed({ section: "assets", key: "assets/<rel>", summary: "..." })`** (which auto-scans the file if needed and transitions `unreviewed` → `re-review`).
3. **Multi-Option Proposals (`assets/_staging/` + MCP `asset_propose_options`):** When pitching multiple visual, 3D, or audio takes for A/B/C selection (either replacing an existing asset or proposing a **brand-new** asset slot not yet in `assets/`):
   - Stage candidate files under `assets/_staging/` (e.g. `assets/_staging/sprites/hero_c1.png`, `assets/_staging/sprites/hero_c2.png`).
   - Call MCP **`asset_propose_options`** with `targetRel` (canonical path relative to `assets/`), `summary`, optional `group` (e.g. `"Character Models"`), and `options: [{ candidateRel, label, note?, source?, provenance? }]`.
   - Mise Maker presents all options side-by-side in the **Assets** Contact Sheet Grid & Focus view (`Compare Grid` / `Focus`, `Compare Current`, `1`–`9` hotkeys). When the user picks a winner, Mise Maker promotes it into canonical `assets/<targetRel>`, merges optional `provenance` into `assets/provenance.json`, cleans up staging copies when enabled, and marks it approved.
   - Without MCP, saving files as `assets/_staging/<canonical_stem>_c1.<ext>` / `_c2.<ext>` / `_seed1.<ext>` continues to auto-group under matching canonical assets.
4. **Logical Asset Grouping (`asset_groups`):** Use MCP **`asset_groups`** (`list`, `assign`, `rename`, `ungroup`) to organize assets into logical virtual groups (e.g., `"GunSFX"`, `"Character Models"`, `"Enemies"`) persisted in `docs/review_ledger.json` without moving files on disk or breaking game asset paths.
5. **Preserve Raw Originals (Recommended):** Keep high-res un-pixelized PNGs or un-mastered WAVs in a gitignored cache (e.g. `~/.cache/mise-maker-assets/raw/<project>/` or `<game-dir>/.cache/raw/`) so **Re-Finish / Cutout** and audio re-EQ never suffer generational loss.
6. **Feedback-for-Agent Semantics:** Never paste raw user review notes (e.g. *"too noisy, remove the glow"*) verbatim into generative prompts—translate critiques into positive physical descriptions, style references, or finishing parameter adjustments.

---

## 5. Starter Pipeline Blueprints

Choose the blueprint that matches the developer's machine and budget, then scaffold inside `<game-dir>/scripts/`:

### Blueprint A — Cloud API Generators (Zero Local GPU Needed)
- **Best for:** Fast setup on any laptop using API keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `FAL_KEY`, `REPLICATE_API_TOKEN`, `ELEVENLABS_API_KEY`, `MESHY_API_KEY`, etc.).
- **Scaffold:**
  - `<game-dir>/scripts/gen_asset.mjs`: reads `pipeline.config.json` for `style_prefix`, `style_suffix`, `palette`, and `audio.presets`; calls the chosen API; writes raw output to `.cache/raw/`; runs any project-local resize/audio finishing into `assets/` (or `assets/_staging/` for multi-seed audio).
  - `<game-dir>/.env.example`: documents required environment variables without secrets.
  - Register the real provider labels in `pipeline.config.json` → `target_tiers`.

### Blueprint B — Local GPU / Apple Silicon (Offline, Zero Per-Asset Cost)
- **Best for:** Developers running local servers or CLIs such as **ComfyUI** (`http://127.0.0.1:8188`), **mflux** (Apple Silicon), **Automatic1111 / Forge**, or local audio generators.
- **Scaffold:**
  - `<game-dir>/scripts/gen_local.mjs` (or `.py`): checks that the local server/CLI is reachable (with a clear setup hint if not), submits prompts merged with `pipeline.config.json` (`style_prefix`, `style_suffix`, optional `loras`), saves raw outputs, and runs any project-local post-processing into `assets/`.
  - Optionally store reusable ComfyUI workflow JSON templates under `<game-dir>/scripts/workflows/`.

### Blueprint C — Zero-AI Packs & Procedural Assets
- **Best for:** Games built from CC0/open-source packs (Kenney, OpenGameArt, Freesound, Poly Pizza), purchased itch.io packs, hand-drawn art, or procedural SVG/canvas/Web Audio synthesis.
- **Scaffold:**
  - Set `sourcing.allow_ai_generation: false` in `pipeline.config.json`.
  - Point `sourcing.local_library_path` at any local pack folder and scan into `docs/local_asset_inventory.json`.
  - Copy or unpack chosen assets into `assets/`, record entries in `assets/provenance.json`, and run **Rebuild CREDITS.md** from **Settings → Assets & Sourcing** (or MCP `run_studio_action("rebuild-credits")`).
  - Optionally add `<game-dir>/scripts/build_procedural_assets.mjs` for deterministic SVG/canvas sprite sheets or synthesized SFX.

### Blueprint D — Custom Cloud GPU / Batch Worker
- **Best for:** Batch texture sets, LoRA training, or heavy 3D/audio generation on Modal, RunPod, Hugging Face Endpoints, or a personal cloud notebook.
- **Scaffold:**
  - `<game-dir>/scripts/remote_assets.mjs` (or `.py`): packages a JSON job manifest from `pipeline.config.json`, submits to the user's cloud worker, downloads raw renders to `.cache/raw/`, stages multi-seed candidates in `assets/_staging/`, and writes finished assets into `assets/` before review.
