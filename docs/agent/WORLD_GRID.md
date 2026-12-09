# Director's Console — 2D World & Grid Lab Contract

When `"levels"` (**2D World & Grid**) is enabled in `studio.config.json` → `tabs`, Director's Console auto-detects three spatial map styles under `data/levels/`, `data/maps/`, `data/boards/`, or `data/puzzles/`. All three share the same **Spatial Review Pins** (`level_pins`), **Entity Feedback** (`level_entity_reviews`), and **Copy Review Prompt** workflow.

---

## 1. 2D Tilemap / Side-Scroller (Platformers, Metroidvanias, Top-Down Tilemaps)

Supported directly:
- **Tiled JSON** (`.tmj` or `.json` with `tilewidth`, `width`, `height`, `layers[].data` and optional `objectgroup` layers)
- **LDtk** (`.ldtk` — inspects the first/selected level's `intGridCsv` / `gridTiles` / `entityInstances`)
- **Simple Tilemap JSON:**
```json
{
  "id": "level_01",
  "name": "Clockwork Approach",
  "tileSize": 32,
  "width": 20,
  "height": 10,
  "legend": {
    "1": { "label": "Solid Stone", "color": "#4b5568" },
    "2": { "label": "One-Way Platform", "color": "#58d1eb" },
    "3": { "label": "Spikes", "color": "#f85149" }
  },
  "layers": [
    {
      "name": "terrain",
      "grid": [
        [0, 0, 0, 0, 0, 0],
        [1, 1, 0, 0, 1, 1]
      ]
    }
  ],
  "entities": [
    { "id": "spawn_player", "kind": "spawn", "label": "Player Start", "col": 1, "row": 0 },
    { "id": "chest_1", "kind": "pickup", "label": "Relic Chest", "col": 4, "row": 0 }
  ]
}
```
*(ASCII `grid: ["......", "##..##"]` is also accepted!)*

### Jump-Arc Clearance Ruler
In Tilemap mode, toggling **Jump Ruler** lets you click any tile/ledge to project a parabolic jump arc. If `data/movement.json` exists, the ruler automatically reads `move_speed`, `jump_velocity` (or `jump_height`), `gravity`, and `fall_gravity_multiplier` from it.

---

## 2. Tactical / Puzzle Grid (Turn-Based Strategy, Hex Wargames, Grid Puzzles)

```json
{
  "id": "bridge_ambush",
  "name": "Bridge Ambush",
  "gridType": "hex",
  "cols": 9,
  "rows": 7,
  "tiles": [
    { "col": 4, "row": 3, "terrain": "bridge", "label": "Stone Bridge", "color": "#8b7355" },
    { "col": 4, "row": 2, "terrain": "water", "color": "#2b5b84" },
    { "col": 2, "row": 4, "terrain": "forest", "color": "#2f6b47" }
  ],
  "entities": [
    { "id": "p1", "kind": "ally", "label": "Vanguard", "col": 1, "row": 3, "color": "#3fb950" },
    { "id": "e1", "kind": "enemy", "label": "Crossbow", "col": 7, "row": 3, "color": "#f85149" }
  ],
  "objectives": [
    { "id": "obj_bridge", "label": "Hold Crossing", "col": 4, "row": 3 }
  ]
}
```
Set `"gridType": "square"` for chess/tactics/Sokoban boards or `"gridType": "hex"` for pointy-top hex grids. Dropping a Spatial Pin snaps to `(col, row)` coordinates so the LLM receives exact cell coordinates.

---

## 3. Top-Down Room Blueprint (`LevelDef`)

Existing top-down room/dungeon schema (`id`, `name`, `tile_size`, `player_spawn`, `rooms`, `walls`, `gates`, `secret_walls`, `torches`, `spawns`, `pickups`, `camera_bookmarks`) continues working identically, including live `bevy_remote` camera teleport & playtest telemetry.
