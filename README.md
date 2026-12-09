# Director's Console

A self-contained, genre-adaptive **Web Director's Console**, **shared 3-tier asset pipeline**, and **Antigravity Indie Game Studio plugin** for agent-native, zero-GUI-editor Rust + Bevy game development.

## Repository Boundary
- **`director-console` (this repo):** Reusable web studio UI (`studio/`), local API sidecar, shared Visual/Audio/Sprite-Packing pipeline scripts (`tools/`), and reusable Antigravity skills (`plugin/`). Contains **no** game-specific code or assets.
- **Any Game Repo (e.g. `../cindervault`):** Pure Rust/Bevy game code, declarative `data/` schemas, `assets/`, `studio.config.json`, `docs/GAME_DESIGN.md`, and `docs/review_ledger.json`.

## Quickstart

### 1. Launch the Director's Console against any game directory
```bash
cd studio
npm install
npm run dev -- --game-dir /Users/teaguemm/Documents/Programming/cindervault
```
Or via environment variable:
```bash
STUDIO_GAME_DIR=/Users/teaguemm/Documents/Programming/cindervault npm run dev
```
- Web UI: `http://127.0.0.1:5173`
- Local API Sidecar: `http://127.0.0.1:4174` (proxied at `/api/*`)
- Default Bevy Remote Protocol (`bevy_remote`) target: `http://127.0.0.1:15702` (configured in `<game-dir>/studio.config.json`)

### 2. Install / Symlink Reusable Antigravity Skills
```bash
./scripts/install_plugin.sh          # symlinks plugin/ -> ~/.gemini/config/plugins/indie-game-studio
./scripts/install_plugin.sh --copy   # or copies instead of symlinking
```

### 3. Shared Asset Pipeline & Review Tools
See [PIPELINE.md](PIPELINE.md) for the full 3-tier Visual + Audio generation, foot-anchor sprite packing (`tools/pack_spritesheet.py`), Google Drive reuse-first catalog (`tools/drive_sync.py`), and `asset_review.py` workflow.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the `studio.config.json` schema, `bevy_remote` RPC contract, Design System primitives, and pluggable tab registry.

See [ROADMAP.md](ROADMAP.md) for planned future capabilities (including the native in-game Bevy annotation overlay, retroactive frame ring buffer, and voice pins).
