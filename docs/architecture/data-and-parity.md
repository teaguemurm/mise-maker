# Data Formats, Scene Model & Parity Engine

Mise Maker is designed around a single core principle for game content: **declarative data files under `data/` are the single source of truth** shared between the Studio editors, your coding agent, and the running game.

---

## 1. Multi-Format Game Data Bridge (`studio/server/gameData.ts`)

`gameData.ts` lists (`GET /api/data/all`), reads (`GET /api/data/file`), and atomically writes (`PUT /api/data/file`) declarative tuning files across four formats:

| Format | Handling Strategy |
| :--- | :--- |
| **JSON (`.json`)** | Native read/write in Node.js with formatted 2-space indentation. |
| **TOML (`.toml`)** & **YAML (`.yaml`, `.yml`)** | Parsed/serialized directly in Node for Tuning & Balance inspection. |
| **RON (`.ron`)** | **Zero custom TS RON parser.** Delegates RON ↔ JSON conversion to the game's own compiled Rust binary configured in `studio.config.json` → `codec.bin` (`data_codec`). |

### Why `data_codec` Delegation Matters for Rust/Bevy

Rather than maintaining a brittle regex-based RON parser in TypeScript that silently drifts from Rust `serde` definitions, Mise Maker invokes:
- `data_codec ron2json <kind> <path>` → emits validated JSON to `stdout`.
- `data_codec json2ron <kind> <path>` → deserializes JSON from `stdin` into the exact Rust `serde` structs, rejects invalid enum variants or missing fields immediately, and atomically writes pretty-formatted `.ron`.

Both the **Tuning** UI and MCP `game_data` use this exact same path, guaranteeing that neither humans nor agents can corrupt `.ron` game data.

---

## 2. Smart Field Metadata (`studio/server/dataFields.ts` & `studio/src/shared/dataFields.ts`)

Raw JSON editors struggle when a field holds an asset path (`"sprites/hero.png"`), a cross-file foreign key (`"enemy_goblin"`), or a bounded percentage. Mise Maker solves this without locking you into a rigid schema via **Data Field Rules**:

- Rules are defined in `studio.config.json` (`dataFields`) and/or `<game-dir>/.mise-maker/data-fields.json` (disk file takes precedence), mapping **file globs** (e.g., `"scenes/*.json"`) + **field path patterns** (e.g., `"objects[*].loot"`) to typed widgets.
- Supported widgets: `color`, `asset`, `ref`, `enum`, `tags`, `range`, `vec`, `text`, `multiline`, `number`, `boolean`.
- `GET /api/data/field-context` resolves live option lists for `asset` pickers (filtering `assets/` by `modality`, `prefix`, or `extensions`) and `ref` dropdowns (reading cross-file arrays or `"$self"` records, applying optional `filter` predicates, and mapping `valueKey`, `labelKey`, and `detailKey`).
- **Self-Healing Drift Tolerance:** `resolveFieldDescriptor()` auto-expands `range` slider `min`/`max` when live or sibling values exceed `.mise-maker/data-fields.json` bounds (never silently clamping), unions live unlisted sibling strings into static `enum` dropdowns, and attaches `schemaDrift` hints rendered subtly beneath the control in Tuning.

---

## 3. Unified 2D & 3D Scene Model (`studio/src/shared/sceneModel.ts`)

Games represent levels in wildly different schemas—Tiled `.tmj`, LDtk `.ldtk`, custom 2D room blueprints, hex/square tactical boards (`worldGrid.ts`), or 3D Three.js scene manifests (`data/scenes/*.json`).

`sceneModel.ts` normalizes these heterogeneous files into an in-memory scene graph supporting:
- Unified selection, multi-select, duplicate, delete, and batch transform operations (tested in `sceneModel.test.ts` and `sceneModelBatch.test.ts`).
- Undo/Redo command snapshots.
- **Non-destructive write-back:** Only mutated entity transforms/properties are patched back into the original JSON structure so game-specific custom fields, metadata, and ordering remain intact.
- **Read-only engine mirrors & 2D/3D coordinate systems:** Scene documents can declare `"readOnly": true`, `"engine": "unity"`, `"coordinateSystem": "left-handed"`, `"yAxis": "up"`, `"pixelsPerUnit": 64`, and `"sourceScene"` (plus per-object `hierarchyPath`, `prefabPath`, `tag`, `layer`, `components`, `spriteRect`/`textureSize`, `flipX`/`flipY`, `sortingOrder`, and compact `tilemap` layers). Pure helpers (`scenePosToThree`, `threePosToScene`, `sceneRotDegToThreeEuler` for 3D; `compute2DRenderPpu`, `scene2DPointToSvg`, `svgPointToScene2D`, `scene2DRotationToSvgDeg` for 2D) convert strictly at the render/raycast boundary so Inspector readouts and Spatial Pins remain 1:1 with Unity’s native coordinates.

---

## 4. Stack-Aware Zero-Drift Parity Auditor (`studio/server/sceneParity.ts`)

A classic failure mode in AI-assisted game dev is **editor/runtime drift**: an agent edits `data/scenes/level_1.json` for Mise Maker, while leaving hardcoded walls, lights, or inline synthesized audio inside `src/Scene.ts`—so what you edit in **World & Scene** no longer matches what runs in the game.

`sceneParity.ts` (run via `run_studio_action("parity-audit")`, automatically included in `verify`, and enforced on all 6 bundled demos by `studio/server/examples.test.ts`) performs stack-aware static and structural verification across `data/`, `assets/`, and runtime source files:

| Issue Code | Severity | What It Catches |
| :--- | :--- | :--- |
| `data-missing-asset` | `error` | Any `asset`, `texture`, `floor_texture`, `icon_texture`, `sprite_texture`, `icon`, `audio`, `model`, or `mesh` path in `data/` that does not exist under `assets/`. |
| `code-missing-asset` | `error` | Runtime source file references to an asset path missing from `assets/`. |
| `inline-only-audio` | `warn` / `error` | Procedural/inline audio synthesis with no corresponding playable audio files under `assets/`. |
| `hardcoded-scene-entity` | `error` | Static walls, towers, lights, NPCs, or spawns hardcoded in runtime source code instead of loaded from `data/{scenes,levels,boards}/*.json`. |
| `noisy-asset-folder` | `warn` | Top-level `assets/` folder (or `<prefix>_*` sibling pack) with `>= 80` files and `>= 90%` `unreviewed` not excluded by `assetsIgnore`. |
| `data-field-range-clip` | `warn` | Live numeric values in `data/*.json` exceed `range` `min`/`max` rules defined in `.mise-maker/data-fields.json`. |
| `data-field-enum-missing` | `warn` | Live string values in `data/*.json` are omitted from strict static `enum` options in `.mise-maker/data-fields.json`. |
| `uncovered-data-file` | `warn` | Substantial or newly added `data/` file not covered by `.mise-maker/data-fields.json` or any custom tab (in projects that use either). |

### Intentional Opt-Out Annotations

Purely ephemeral visual effects, procedural base floor paving, or intentional inline helpers can opt out explicitly with an inline comment recognized by `OPT_OUT_RE`:

```ts
// @mise-fx      — ephemeral particle/slash VFX
// @mise-floor   — procedural base floor paving helper
// @mise-decor   — purely decorative non-editable prop helper
// @mise-allow-inline — intentional inline audio/helper
```
