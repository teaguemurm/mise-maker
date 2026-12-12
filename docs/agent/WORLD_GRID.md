# Director's Console — World & Scene Editor Contract (2D & 3D)

**World & Scene** (`levels`) is an always-on **Core Workspace** in Director's Console. It lets humans directly move, rotate, scale, duplicate, delete, and edit basic scalar/enum/asset properties of placed objects in **both 2D and 3D games** without round-tripping through an LLM — while keeping **Spatial Review Pins** (`level_pins`) and **Entity Feedback** (`level_entity_reviews`) right alongside for structural changes that belong to the coding agent.

Director's Console auto-detects four declarative spatial schemas under `data/{scenes,levels,maps,boards,stages}/*.{json,ron,tmj,ldtk}`:

---

## 1. 3D Scene (`dimension: "3d"`)

Auto-detected when `"dimension": "3d"` is set or when objects include 3-component `position: [x, y, z]`, `{ x, y, z }`, or `.glb`/`.gltf` `asset`/`model` references. Uses right-handed **Y-up** coordinates (matching Three.js, glTF, Bevy, and Godot) and Euler **degrees** (or radians when `"rotationUnit": "rad"`).

```json
{
  "id": "courtyard",
  "name": "Sunstone Keep — Courtyard (3D)",
  "dimension": "3d",
  "unitSize": 1,
  "rotationUnit": "deg",
  "objects": [
    {
      "id": "relic_chest",
      "label": "Sunstone Relic Chest",
      "kind": "pickup",
      "asset": "models/chest.glb",
      "position": [0, 0, -3.5],
      "rotation": [0, 0, 0],
      "scale": [1.15, 1.15, 1.15],
      "color": "#e3b341",
      "locked": false
    },
    {
      "id": "brazier_light",
      "label": "Courtyard Brazier Light",
      "kind": "light",
      "shape": "light",
      "position": [-1.5, 1.6, -2.5],
      "color": "#ff9438",
      "lightIntensity": 2.4
    }
  ]
}
```

- **Direct Controls:** `W` Move, `E` Rotate, `R` Scale, `G` Snap toggle, `L` World/Local space, `F` Frame selected, `P` 3D Spatial Pin, `Cmd+D` Duplicate, `Cmd+Z` / `Cmd+Shift+Z` Undo/Redo, `Cmd+S` Save.
- **Non-Destructive Patching:** Saving mutates only the edited transform/basic-property keys in the object's original encoding — custom game-specific keys are preserved verbatim.

---

## 2. 2D Tilemap / Side-Scroller (Platformers, Metroidvanias, Top-Down Tilemaps)

Supported directly:
- **Simple Tilemap JSON:** editable entities (`col`/`row` or pixel `x`/`y`), Jump-Arc clearance ruler (`data/movement.json`), and spatial pins.
- **Tiled JSON (`.tmj`):** object-layer entity `x`/`y` editable directly (tile layers preserved verbatim).
- **LDtk (`.ldtk`):** rendered read-only with Spatial Pins so external LDtk project metadata is never overwritten.

```json
{
  "id": "stage_01",
  "name": "Clockwork Approach",
  "tileSize": 32,
  "width": 20,
  "height": 10,
  "legend": {
    "1": { "label": "Solid Stone", "color": "#4b5568" },
    "2": { "label": "One-Way Platform", "color": "#58d1eb" }
  },
  "layers": [
    { "name": "terrain", "grid": [[0,0,0,0,0,0],[1,1,0,0,1,1]] }
  ],
  "entities": [
    { "id": "spawn_player", "kind": "spawn", "label": "Player Start", "col": 1, "row": 0 },
    { "id": "chest_1", "kind": "pickup", "label": "Relic Chest", "col": 4, "row": 0 }
  ]
}
```

---

## 3. Tactical / Puzzle Grid (`gridType: "square" | "hex"`)

Drag units/entities/objectives across square or pointy-top hex cells directly, nudge with Arrow keys, edit basic properties, or drop `(col, row)` spatial pins.

```json
{
  "id": "bridge_ambush",
  "name": "Bridge Ambush",
  "gridType": "hex",
  "cols": 9,
  "rows": 7,
  "tiles": [{ "col": 4, "row": 3, "terrain": "bridge", "label": "Stone Bridge", "color": "#8b7355" }],
  "entities": [{ "id": "p1", "kind": "ally", "label": "Vanguard", "col": 1, "row": 3, "color": "#3fb950" }],
  "objectives": [{ "id": "obj_bridge", "label": "Hold Crossing", "col": 4, "row": 3 }]
}
```

---

## 4. Top-Down Room Blueprint (`LevelDef`) & 2D Freeform Scene

- **Room Blueprint (`LevelDef`):** `player_spawn`, `rooms`, `walls`, `gates` (including lever handle), `secret_walls`, `torches`, `spawns`, and `pickups` are all directly draggable with grid snap, inline property editing, Undo/Redo, and Save (JSON or RON via `data_codec`).
- **2D Freeform Scene (`dimension: "2d"`):** `objects[]` / `entities[]` with `position: [x, y]` (or `{ x, y }`), optional `rotation` & `scale`, and arbitrary basic properties.

---

## 5. Optional Live Preview Sync (Real-Time WYSIWYG Without In-Engine Gizmos)

When dragging objects or editing properties in **World & Scene**, the sidecar broadcasts live updates so the running game window reflects changes in real time:

- **Browser Games (Phaser, Three.js, R3F, Canvas):** Subscribe to the sidecar SSE stream (`GET http://127.0.0.1:4174/api/scene/events`):
  ```js
  const es = new EventSource('http://127.0.0.1:4174/api/scene/events');
  es.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'transform') applyLiveTransform(msg); // { file, entityId, kind, position, rotation, scale, col, row, props }
    if (msg.type === 'data_saved') reloadSceneFromDisk();
  };
  ```
- **Rust + Bevy (`bevy_remote`):** Optionally handle `director/set_transform` for live drag preview and `director/reload_data` on Save.
