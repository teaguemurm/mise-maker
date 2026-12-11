# Optional Python Finishing Add-On (`addons/python-finishing/`)

Director's Console runs **100% on Node.js** with zero Python dependencies required for asset scanning, SHA-256 `re-review`, audio waveforms, tuning, playtest captures, performance budgets, custom tabs, or MCP.

The scripts in this directory are **strictly optional** finishing utilities powered by [`uv`](https://docs.astral.sh/uv/) (and `ffmpeg` for audio DSP):

- **`pixelize.py`** — Palette-locked nearest-neighbor pixelization, alpha cutoff, and background cutout previews.
- **`pack_spritesheet.py`** — Transparent-gutter sprite segmentation, uniform sheet scaling, and foot-anchor alignment.
- **`gen_audio.py` + `audio_master.py`** — Local ffmpeg audio mastering (`finish --preset <name>`) and staging seed promotion (`promote`).
- **`ingest_pack.py`** — Import local `.zip`/folder asset packs with provenance tracking (`assets/provenance.json`) and automatic `assets/CREDITS.md` generation.
- **`pipeline_config.py`** — Shared config loader reading `<game-dir>/pipeline.config.json`.

See [PIPELINE.md](../../PIPELINE.md) for usage examples.
