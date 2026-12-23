# Flagship Stack Blueprint — Godot 4 (GDScript)

**Godot 4 (GDScript)** integrates natively with Mise Maker for 2D, 3D, and 2.5D hybrid games (`Sprite3D` + `.glb` + `CanvasLayer` HUD) — with **zero mirror export plugins required** and a lightweight, zero-dependency GDScript Autoload (`mise_bridge.gd`).

---

## 1. Recommended Project Layout

```
<game-dir>/
├── project.godot              # Godot 4 project manifest (+ [autoload] MiseBridge)
├── studio.config.json         # commands.play = ["godot", "--path", "."]
├── pipeline.config.json
├── AGENTS.md / CLAUDE.md
├── addons/
│   └── mise_maker/
│       └── mise_bridge.gd     # Drop-in Autoload (captures, live controls, SSE, perf, logs)
├── scenes/
│   └── main.tscn              # Read DIRECTLY by Mise Maker World & Scene (no mirror needed)
├── scripts/
│   └── main.gd
├── assets/                    # Source of truth for sprites, .glb/.gltf models, audio
├── data/
│   ├── tuning.json            # Live-editable JSON parameters in Tuning tab
│   └── scenes/
│       └── encounters.json    # Optional live-editable scene data synced via SSE
└── docs/
    ├── GAME_DESIGN.md
    ├── captures/
    └── review_ledger.json
```

*(Note: Mise Maker automatically discovers `/Applications/Godot.app` on macOS and standard Windows/Linux installs even when `godot` is not on `PATH`.)*

---

## 2. World & Scene: Direct `.tscn` Reading + Optional Live JSON

Unlike engines with opaque binary/GUID scene serialization, Godot `.tscn` files are clean plain text. Mise Maker supports **both** workflows side by side:

1. **Direct `.tscn` Scene Reading (`GET /api/godot/scenes`):**
   - Mise Maker parses `scenes/*.tscn` (and `run/main_scene`) directly on the sidecar — **no editor mirror plugin needed**.
   - Supports nested `Node3D`/`Node2D` transform composition, `Transform3D` matrices, instanced `.glb`/`.gltf`/`.obj`/`.tscn` sub-scenes, **`Sprite3D`** 2.5D billboards (`billboard`, `pixel_size`, `hframes`, `vframes`, `frame`, `region_rect`, `flip_h`), lights, cameras, and Godot 4.3+ `TileMapLayer` cells.
   - Displays as **Read-Only Godot `.tscn` scene** in **World & Scene** with exact Godot node paths (`Main/Courtyard/TorchWest`), script paths, groups, right-handed Y-up coordinates, **Spatial Pins**, and **Open in Godot ↗**.
   - Automatically refreshes whenever you save a `.tscn` file in Godot Editor.
2. **Optional Live-Editable `data/scenes/*.json`:**
   - Place dynamic spawns, props, patrols, or encounter layouts in `data/scenes/*.json` to edit them directly with `W`/`E`/`R` gizmos and Undo/Redo inside **World & Scene**.
   - Saving or dragging streams live transforms over SSE (`GET /api/scene/events`) and heartbeat commands directly into Godot via `mise_bridge.gd`.

---

## 3. Drop-In `mise_bridge.gd` Autoload

Scaffold with one click from **Captures → Scaffold `addons/mise_maker/mise_bridge.gd`** (or `POST /api/godot/scaffold-bridge`). It registers itself under `[autoload]` in `project.godot`:

```ini
[autoload]

MiseBridge="*res://addons/mise_maker/mise_bridge.gd"
```

### Capabilities Provided (Dev/Debug Builds Only)
- **`\` (silent) & `F10` (pause + snap):** Captures full viewport (including `CanvasLayer` 2D HUD) after `RenderingServer.frame_post_draw` + rich `.meta.json` (`engine`, `scene`, active `Camera3D`/`Camera2D`, `player` group node, nearby entities, `fps`) → `POST /api/captures/ingest` (with disk fallback to `docs/captures/` when offline).
- **Live Heartbeat (`1.2s`):** Posts `{ project, engine: "godot", level_id, paused, show_gizmos, god_mode, capabilities: ["snap_capture", "pause", "debug_overlays", "god_mode", "reload_data"], camera, player }` to `POST /api/game/live-state`.
- **Non-Blocking SSE Sync:** Connects to `GET /api/scene/events` via `HTTPClient` for real-time `transform`, `data_saved`, and `live_command` updates with automatic reconnect backoff.
- **Live Entity Binding:** Call `MiseBridge.register_live_entity("entity_id", node)` (or set metadata `node.set_meta("mise_entity_id", "entity_id")`) so dragging objects in **World & Scene** moves nodes in Godot live.
- **Data Reload Signal:** Connect `MiseBridge.data_reload_requested` to reload `data/*.json` whenever you press Save in **Tuning**.
- **Performance & Logs:** Streams frame-time batches to `POST /api/perf/ingest` (`1.0s`) and exposes `MiseBridge.log_warn(...)` / `MiseBridge.log_error(...)` → `POST /api/game/logs/ingest` (`stream: "godot"`).

---

## 4. 2.5D Hybrid Pattern (`Sprite3D` + `.glb` + `CanvasLayer`)

- Author static 3D architecture (Kenney `.glb` floors, walls, columns, stairs, lighting, perspective `Camera3D`) in `scenes/main.tscn`.
- Author 2D pixel characters, NPCs, or shrines using `Sprite3D` (`billboard = 2` Y-billboard, `texture_filter = 0` Nearest for crisp pixels, `hframes`/`vframes`/`frame`, `pixel_size`).
- Put HUD/dialogue overlays inside a `CanvasLayer` (Mise Maker skips pure HUD nodes when rendering 3D world space, while `mise_bridge.gd` captures them in playtest PNGs).
- Use JSON `data/scenes/*.json` with `"dimension": "3d"`, `"asset": "sprites/hero_sheet.png"`, `"billboard": "y"`, `"pixelSize": 0.04`, `"hframes": 4` for live-editable 2.5D encounter objects.

---

## 5. `.import` / `.uid` & Git Hygiene Rules

1. **Replace assets in place.** When revising a texture, `.glb`, or `.ogg`, overwrite the exact path under `assets/` so Godot preserves `.import`/`.uid` references and Mise Maker detects the SHA-256 revision into `re-review`.
2. **Never commit `.godot/`.** Add `.godot/` to `.gitignore`.
3. **Headless verification command:**
   - `commands.linter`: `["godot", "--headless", "--path", ".", "--quit"]`
   - Run `godot --headless --path . --import --quit` once after adding new assets on a clean checkout.

---

## Data-Driven Parity Enforcement (`verify` / `parity-audit`)
- Keep all playable visual, 3D, and audio files under `assets/` (logged in `assets/provenance.json` + `assets/CREDITS.md`).
- Mise Maker's parity auditor scans `.gd` scripts for literal `res://assets/...` paths and validates references in `data/*.json` stay in sync with disk files.
