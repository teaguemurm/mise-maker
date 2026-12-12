# Mise Maker — Narrative, Dialogue & Quest Graph Contract

When `"narrative"` (**Narrative Graph**) is enabled in `studio.config.json` → `tabs`, Mise Maker automatically discovers branching dialogue, story events, and quest files under `data/dialogue/`, `data/narrative/`, `data/quests/` (or any `data/**/*.json` containing a `nodes` array) and renders:
- A **Blueprint-inspired interactive Flow Graph** with draggable node cards, per-choice output pins, drag-to-wire & drag-to-spawn connections, right-click context menus (add/duplicate/delete nodes, insert node on wire, break links), `Alt+Click` wire disconnect, and Undo/Redo (`Cmd/Ctrl+Z`)
- A **live-synced Raw Data editor** (JSON/RON) + **Node & Choice Inspector** (preserving custom fields and schema aliases)
- A **static flow linter** (broken links, unreachable orphan nodes, unmarked dead ends, condition flags) with 1-click quick fixes
- An **interactive playthrough simulator** with toggleable world flags (live against unsaved edits)
- **Per-node LLM feedback** (`narrative_reviews` → **Copy Review Prompt**)

> **Sidecar Node Layout (`.mise-maker/narrative-layout.json`):**
> Manual graph node positions are stored in `<gameDir>/.mise-maker/narrative-layout.json` rather than inside `data/**/*.json`. **Never add `_layout`, `x`, or `y` editor coordinates into narrative data files.** When an agent adds, renames, or removes nodes in the raw JSON file, Mise Maker automatically reconciles the layout—keeping pinned nodes in place, placing newly added nodes cleanly next to their parent without overlap, and lazily pruning deleted node IDs.

---

## Canonical JSON Schema

```json
{
  "id": "innkeeper_intro",
  "title": "The Broken Lantern — Innkeeper Intro",
  "start": "greeting",
  "nodes": [
    {
      "id": "greeting",
      "speaker": "Mara (Innkeeper)",
      "text": "Rain's been hammering the shutters since dusk. Looking for a room, or trouble?",
      "choices": [
        {
          "text": "Ask about the sealed crypt.",
          "next": "crypt_rumor",
          "effects": { "asked_about_crypt": true }
        },
        {
          "text": "Show the Warden's Signet.",
          "next": "signet_branch",
          "condition": "has_signet"
        },
        {
          "text": "Just a warm meal.",
          "next": "meal_end"
        }
      ]
    },
    {
      "id": "crypt_rumor",
      "speaker": "Mara (Innkeeper)",
      "text": "Keep your voice down. Two patrols went past the iron gate last week and only one came back.",
      "next": "meal_end"
    },
    {
      "id": "signet_branch",
      "speaker": "Mara (Innkeeper)",
      "text": "So the Council finally sent someone. Take the cellar key — don't let the guards see it.",
      "effects": { "has_cellar_key": true },
      "end": true
    },
    {
      "id": "meal_end",
      "speaker": "Mara (Innkeeper)",
      "text": "Stew's on the hearth. Stay off the east wall after midnight.",
      "end": true
    }
  ]
}
```

### Supported Field Aliases
To work smoothly with existing projects without rigid rewrites, the Narrative Graph also tolerates common variants:
- Node array keys: `nodes`, `passages`, `steps`, `entries`, or a root array
- Choice array keys: `choices`, `options`, `branches`
- Edge target keys: `next`, `target`, `goto`, `to`
- Condition keys: `condition`, `requires`, `if` (prefix with `!` to negate, e.g. `"!has_key"`)
- Effects keys: `effects`, `set`, `flags` (object of `{ flagName: boolean | number | string }`)
