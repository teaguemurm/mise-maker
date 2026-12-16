# 2. Live 3D Scene Editing & Spatial Pins

**Time:** 8 min · **Demo:** `sunstone-keep` *(+ Read-Only Unity Mirror note for `driftline`)*
**Goal:** Transform 3D courtyard entities live inside the running game window, save safely without stripping game data, and drop coordinate-anchored Spatial Pins.
**Start here:** Open **Sunstone Keep (3D)** (`sunstone-keep`) and arrange Studio and the game window side by side.

```mermaid
flowchart LR
    A["Step 1 · Gizmos<br/>Drag W / E / R"] --> B["Step 2 · SSE Sync<br/>Live Game Updates"]
    B --> C["Step 3 · Save<br/>Non-destructive JSON"]
    C --> D["Step 4 · Pin (P)<br/>Anchor 3D Task"]
```

---

## 1. Move, rotate, and scale props live in the running game

### What you do

1. Click **▶ Play** in the top bar so the Three.js courtyard is running beside Studio.
2. Switch to **World & Scene** in Studio and select an entity in the left hierarchy (such as `relic_chest` or `orc_sentry`).
3. Use `W` (**Move**), `E` (**Rotate**), and `R` (**Scale**) to drag the 3D gizmo in Studio, or edit exact numbers in the right-hand **Transform** inspector.

### Impact

- The running Three.js game window moves, rotates, and scales the object in real time as you drag—letting you judge lighting, sightlines, and scale live before committing anything to disk.
- Full **Undo** / **Redo** history lets you experiment freely.

![World and Scene 3D editor in Sunstone Keep showing transform gizmos and Inspector](../images/world-3d-scene.png)

<details>
<summary><strong>Under the hood: Live scene SSE transform stream</strong></summary>

- Every gizmo drag or inspector tweak sends `POST /api/scene/live-transform` with `{ file, entityId, position, rotation, scale, props }`.
- The sidecar immediately broadcasts that payload over `GET /api/scene/events` (with localhost CORS headers).
- In `sunstone-keep`, `examples/sunstone-keep/src/miseBridge.ts` listens with `new EventSource("http://127.0.0.1:4174/api/scene/events")` and applies the transform directly to the live Three.js mesh. See [Real-Time Sync &amp; Live Engine Bridge](../architecture/realtime-and-live-bridge.md).

</details>

---

## 2. Save non-destructively & drop a 3D Spatial Pin

### What you do

1. Press `Cmd/Ctrl+S` (or click **Save**) in **World & Scene** to write your layout tweaks to disk.
2. Click **+ Pin** (`P`) in the viewport toolbar, click near the north arch gate (or inspect the pre-seeded pin `pin_sun_north_gate`), pick a category (e.g., `lighting`), and enter a note such as *"Add two brazier lights flanking the north arch"*.

### Impact

- Saving updates `data/scenes/courtyard.json` cleanly while preserving every custom game field (`patrol`, `loot`, triggers, etc.).
- Dropping a Spatial Pin queues a coordinate-anchored task in **Review Queue** so your coding agent receives exact `(x, y, z)` and `room_id` coordinates instead of guessing from text.

> **Using Unity (`driftline`)?** When a scene carries `"readOnly": true` or `"engine": "unity"`, **World & Scene** automatically switches to **Read-Only Unity Mirror** mode—hiding transform/save buttons so Unity prefabs and `.meta` GUIDs stay untouched, while keeping **3D Spatial Pins** (`P`) and hierarchy inspection active.

<details>
<summary><strong>Under the hood: Schema-preserving saves, parity audit &amp; <code>level_pins</code></strong></summary>

- **Non-destructive serialization:** [`studio/server/sceneModel.ts`](../../studio/server/sceneModel.ts) patches entity transform fields in-place inside `data/scenes/courtyard.json` without stripping unknown runtime keys.
- **Zero drift:** Running **Verify** (`run_studio_action("verify")`) executes [`studio/server/sceneParity.ts`](../../studio/server/sceneParity.ts) to confirm static props, lights, and spawns remain authored in `data/scenes/` rather than hardcoded in runtime source.
- **Spatial pin persistence:** Pins are stored in `docs/review_ledger.json` under `level_pins[]` (`{ id, level, room_id, x, y, z, elevation, category, note, status }`) and surface automatically in MCP `review_get_queue`.

</details>

---

## Wrap-Up & Next Steps

- Click **↺ Reset Demo** on `sunstone-keep` whenever you want to restore the original courtyard layout.
- Continue to **[3. Asset Triage, Options & Safe Overrides](03-asset-triage-options-and-overrides.md)** to audition staged asset variants and test manual overrides.
