# Ember Vale — Agent Guide

Godot 4 (GDScript) 2.5D Hybrid bundled demo paired with **Mise Maker**.

- **Read first:** `mise-maker://docs/STACK_GODOT.md` and `docs/GAME_DESIGN.md`.
- **Direct `.tscn` reading:** `scenes/main.tscn` is parsed directly by **World & Scene** (read-only with node paths, `Sprite3D` billboards, and Spatial Pins).
- **Live-editable JSON:** `data/scenes/encounters.json` is editable in **World & Scene** with SSE live sync into `scripts/main.gd`.
- **Verify:** Run `godot --headless --path . --quit` (or `run_studio_action({ action: "verify" })`).
- **Keep `.godot/` untracked** and preserve sibling `.import`/`.uid` sidecars when replacing assets in place.
