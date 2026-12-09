---
name: asset-review-gate
description: >-
  Use this skill whenever generating, revising, staging, or auditing visual assets
  (2D textures, UI/icons, sprites, 3D gltf/glb models) or audio assets (SFX, foley,
  vocals, ambience, music, multi-seed candidates) in any game project. Enforces a
  reuse-first catalog check, launches the bundled interactive Visual + Audio Review
  Board (asset_review.py), persists verdicts to a JSON ledger, and executes redo/edit
  queues cleanly with automatic SHA-256 re-review tracking.
---

# Asset Review Gate (Visual + Audio QA)

Never assume freshly generated visual or audio assets are shippable on the first roll. Route every new or revised batch through the bundled **Visual + Audio Asset Review Board** so the developer can inspect silhouettes, alpha edges, tile seams, audio transients, loop seams, and pitch-shift stability in one keyboard-driven table before promotion.

## Bundled Tool Location

```bash
REVIEW_TOOL="$HOME/.gemini/config/plugins/indie-game-studio/skills/asset-review-gate/scripts/asset_review.py"
```

If the current repository provides a project wrapper (e.g., `tools/asset_review.py` pre-bound to project `--raw-dir` and `--ledger` defaults), prefer `uv run tools/asset_review.py ...`; otherwise invoke `uv run "$REVIEW_TOOL" ...` directly from the repository root.

## Mandatory 4-Step Studio Gate

### Step 1: Respect Project Sourcing & Pipeline Config (`pipeline.config.json`)
Check `<game-dir>/pipeline.config.json` (editable in **Settings** of Director's Console) to see which asset channels are enabled for the project:
- **Local Asset Library Reuse:** Check `docs/local_asset_inventory.json` (when `local_library_path` is configured) first.
- **Open-Source, CC0, or Purchased Packs:** When allowed by `pipeline.config.json`, scouting open-source/CC0 assets (Kenney, OpenGameArt, Freesound CC0, Google Fonts) or shortlisting paid packs is a first-class option alongside AI generation. Use `tools/ingest_pack.py` to normalize/finish imported packs, log provenance in `assets/provenance.json`, and update `assets/CREDITS.md`.
- **Optional Bring-Your-Own AI Generation:** When `allow_ai_generation` is enabled, use the project's configured local or API generator (see `docs/agent/ASSET_PIPELINE.md`), inheriting style presets, palettes, and DSP presets from `pipeline.config.json`.

### Step 2: Scan & Launch the Review Board
After generating or staging a batch of visual or audio assets:
1. Run `scan` to refresh SHA-256 content hashes, git-changed markers, raw-archive links, and project reference counts:
   ```bash
   uv run "$REVIEW_TOOL" scan --scope all
   ```
   *(For multi-seed audio or experimental visual candidates staged outside `assets/`, pass `--staging <staging_dir>` so `_c1`/`_c2` candidates group side-by-side in one row.)*
2. Start the local review board (or confirm it is running) and invite the user to triage:
   ```bash
   uv run "$REVIEW_TOOL" serve --scope changed --open
   ```
   - Every verdict click (`Approve`, `Edit`, `Redo`, `Defer`, tags, target tier, notes, or staging winner) saves live to the ledger (`docs/asset_review.json` or `.asset_review.json`).
   - Users can either reply *"done reviewing, process the queue"* (zero paste needed) **or** click **Copy Review Prompt** in the board toolbar to paste a markdown summary into chat.

### Step 3: Read & Execute the Redo / Edit Queue
When the user finishes reviewing, pull the exact actionable queue:
```bash
uv run "$REVIEW_TOOL" summary --status redo,edit --format json
```
- **Treat review notes as direction for the agent — NEVER pass user feedback verbatim into image or audio generation prompts.** Diffusion/audio models suffer from negative-prompt leakage (e.g., writing *"no bones"* or *"no crunch"* makes them generate bones/crunch). Always translate the user's critique into clean, positive physical descriptions, reference images, or targeted DSP fixes.
Route every item deterministically by modality, verdict, and `target_tier`:

| Modality | Verdict | Recommended Execution |
|---|---|---|
| **Visual 2D (UI / Icons / Hero)** | `edit` | Targeted in-place edit (e.g., object-level edit from archived raw, or re-finishing raw with `--alpha-threshold` / `--auto-cutout-bg` / `--palette`). |
| **Visual 2D (UI / Icons / Hero)** | `redo` | Regenerate or re-source using approved project assets as style references, native transparency where applicable, and crisp nearest-neighbor finishing. |
| **Visual 2D (Tileable Surface)** | `redo` / `edit` | Re-roll or fix tile seams via seamless/inpaint pass; inspect in 2×2 tile mode. |
| **Visual 3D (`.gltf` / `.glb`)** | `edit` / `redo` | Clean UVs/proportions/texel density (e.g. Blockbench/Blender) or re-source/regenerate and decimate. |
| **Audio (SFX / Vocals / Music)** | `edit` | Local DSP finishing (re-EQ preset, onset trim, fade, duration cap, pitch shift, or two-stem layering from archived raw WAV). |
| **Audio (SFX / Vocals / Music)** | `redo` | Generate `--candidates 2` into a staging directory, pre-audition every candidate with `read_file` (zero musical bleed, clean onset/tail), then stage in `asset_review.py --staging <dir>` for final selection. |

### Step 4: Replace In-Place & Auto-Trigger `re-review`
1. Overwrite canonical filenames in-place (never append `_v2` / `_final` copies).
2. Update `assets/provenance.json` / `assets/CREDITS.md` if sourcing changed, and run project tests / engine checks.
3. Re-run `scan`:
   ```bash
   uv run "$REVIEW_TOOL" scan --scope all
   ```
   Because `asset_review.py` tracks SHA-256 content hashes, every updated file automatically flips from `redo`/`edit` to **`re-review`** (while preserving the user's prior feedback in `previous_notes`), ready for a fast final sign-off.
