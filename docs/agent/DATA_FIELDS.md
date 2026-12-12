# Game-Aware Data Fields (`.mise-maker/data-fields.json`)

Mise Maker's **Tuning** tab and **World & Scene** property inspector automatically render game-aware controls for files under `data/` using a two-layer system:

1. **Layer 1 — Zero-Config Inference:** Works automatically on any game without configuration:
   - **Color pickers:** `#rgb` / `#rrggbb` hex strings and `[r, g, b]` numeric tuples on `color` / `tint` / `emissive` keys.
   - **Asset pickers:** Paths matching visual/audio/3D extensions (or keys like `asset`, `icon`, `texture`, `sprite_sheet`, `sfx_*`) with inline 24px visual thumbnails, `▶` audio audition buttons, and missing-asset badges.
   - **Sibling-inferred comboboxes:** Low-cardinality string fields across record arrays automatically suggest existing sibling values while allowing custom entries.
   - **Tag lists:** Primitive `string[]` arrays render as removable pill chips with quick-add.
   - **Unit-aware numbers & sliders:** Suffixes like `_px`, `_deg` / `_degrees`, `_frames` (with `ms @ 60fps` tooltip), `_ms`, `_sec`, `_per_sec`, `_hz`, `_pct` render unit badges; `0..1` ratios (`alpha`, `opacity`, `volume`, `chance`, `air_control`) get inline sliders.
   - **Colored `X/Y/Z` vectors** and **protected `id` fields** (locked by default with one-click unlock).

2. **Layer 2 — Declarative Field Bindings (`.mise-maker/data-fields.json`):**
   Drop `.mise-maker/data-fields.json` in your game repo (or optionally set inline `dataFields` inside `studio.config.json`) to wire cross-file lookups, filtered loot/item dropdowns, `$self` node/room references, strict enums, filtered asset pickers, and bounded range sliders.

---

## Schema Format

```json
{
  "version": 1,
  "files": {
    "scenes/*.json": {
      "objects[*].loot": {
        "widget": "ref",
        "source": "items.json",
        "path": "items",
        "valueKey": "name",
        "labelKey": "name",
        "detailKey": "rarity",
        "filter": { "droppable": true },
        "allowEmpty": true
      },
      "objects[*].kind": {
        "widget": "enum",
        "options": ["player", "enemy", "pickup", "architecture", "prop"]
      },
      "objects[*].asset": {
        "widget": "asset",
        "modality": "model",
        "prefix": "models/",
        "extensions": [".glb", ".gltf"]
      },
      "objects[*].moveSpeed": {
        "widget": "range",
        "min": 1,
        "max": 12,
        "step": 0.1,
        "unit": "m/s"
      }
    },
    "dialogue/*.json": {
      "nodes[*].choices[*].next": {
        "widget": "ref",
        "source": "$self",
        "path": "nodes",
        "valueKey": "id",
        "labelKey": "id",
        "detailKey": "speaker",
        "allowEmpty": true
      }
    }
  }
}
```

### Supported Widgets & Properties
| `widget` | Key Properties | Behavior |
|---|---|---|
| `ref` | `source` (data-relative path or `"$self"`), `path` (dot/bracket path to array), `valueKey`, `labelKey`, `detailKey`, `filter` (exact-match record predicates), `allowEmpty` | Live dropdown populated from another `data/` file (JSON or codec-backed RON) or `$self` draft data. Flags missing/dangling IDs inline. |
| `asset` | `modality` (`visual` \| `audio` \| `model`), `prefix`, `extensions`, `allowEmpty`, `allowCustom` | Filtered picker over scanned `assets/` with visual thumbnails, inline `▶` audio audition, and missing-file warnings. |
| `enum` | `options` (`string[]` or `{ value, label?, detail? }[]`), `allowCustom`, `allowEmpty` | Strict `<select>` dropdown (or editable combobox when `allowCustom: true`). |
| `tags` | `options` or `source`/`path`/`filter`, `allowCustom` | Removable pill chips with `+ Add` dropdown/combobox for `string[]` fields. |
| `range` | `min`, `max`, `step`, `unit` | Paired range slider + numeric input + unit badge. |
| `color` | *(none)* | Color swatch picker paired with hex input or normalized/255 `[r, g, b]` inputs. |
| `vec` | `step` | Colored `X / Y / Z` numeric tuple editor. |

### Agent Best Practices
- Whenever you add a new game table (`data/items.json`, `data/enemies.json`, `data/dialogue/*.json`), add matching `ref` / `asset` / `enum` / `range` rules in `.mise-maker/data-fields.json` so the human director can tune and cross-link content safely in **Tuning** and **World & Scene**.
- Use `"source": "$self"` for intra-file graphs (dialogue node `next` pointers, room IDs, state-machine transitions) so broken links surface immediately while editing.
