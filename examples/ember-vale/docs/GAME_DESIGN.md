# Ember Vale — Game Design Summary

**Ember Vale** is a lightweight **2.5D HD-2D hybrid** courtyard prototype built in **Godot 4 (GDScript)**:
- **3D Courtyard (`scenes/main.tscn`):** Low-poly Kenney Mini Dungeon `.glb` stone walls, columns, gate arch, stairs, chest, barrels, and warm `OmniLight3D` torches viewed through an angled perspective `Camera3D`.
- **2D Pixel Characters in 3D Space (`Sprite3D`):** Billboarded pixel-art Hero, patrolling Ash Knight, and Ember Shrine moving across the 3D floor with crisp nearest-neighbor filtering.
- **2D HUD (`CanvasLayer`):** Non-intrusive top-left control hint banner captured cleanly inside playtest screenshots.
- **Live Tuning & Encounters:** `data/tuning.json` and `data/scenes/encounters.json` reload live over `mise_bridge.gd` SSE when edited inside Mise Maker.
