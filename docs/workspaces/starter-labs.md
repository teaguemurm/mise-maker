# Optional Starter Labs

In addition to the 7 Core Workspaces, Mise Maker ships **6 Optional Starter Labs** (`tier: "lab"` in `studio/src/tabs/registry.ts`). They are **off by default** on new projects and can be toggled on at any time from **Settings (`,`)** (`PUT /api/config/tabs`), which updates `studio.config.json` → `tabs`.

Built-in tabs are intentionally feature-frozen as reference workbenches: use Starter Labs when their data contracts fit your game, and build [Per-Game Custom Tabs](custom-tabs.md) whenever you need bespoke domain tooling.

---

## 1. Design Audit (`design`)

- **Component:** [`DesignAuditTab.tsx`](../../studio/src/tabs/DesignAuditTab.tsx) · **Backend:** `designAudit.ts` · **Contract:** [`docs/agent/DESIGN_AUDIT.md`](../../docs/agent/DESIGN_AUDIT.md)
- **Data Files:** `docs/GAME_DESIGN.md`, `docs/design_audit.json`
- **What it does:** Pairs your living Game Design Document (`docs/GAME_DESIGN.md`, editable in-place via `PUT /api/design/gdd`) with an editable universal design rubric (`PUT /api/design/rubric`) and a triage queue of quest-log-sized (~1–4 hour) agent self-analysis suggestions. You can accept, defer, or dismiss suggestions (`POST /api/design/audit/suggestion`), and dismissed items are preserved so future audits never re-suggest intentional design choices.
- **MCP Integration:** Driven by the `run_design_audit` prompt and `mise-maker://project/gdd` resource.

## 2. Balance & Curves (`balance`)

- **Component:** [`BalanceWorkbenchTab.tsx`](../../studio/src/tabs/BalanceWorkbenchTab.tsx)
- **Data Files:** Any array of numeric records under `data/**/*.{json,ron}`
- **What it does:** Schema-agnostic quantitative balancing workbench. Automatically discovers numeric columns across item, enemy, card, or spell tables, renders interactive scatter/curve plots (`ScatterPlot`), flags statistical outliers, and supports quick inline stat nudges with live saves back to `data/`.

## 3. Simulations (`simulations`)

- **Component:** [`SimulationsTab.tsx`](../../studio/src/tabs/SimulationsTab.tsx) · **Backend:** `simulations.ts`, `simDiff.ts` · **Contract:** [`docs/agent/SIMULATIONS.md`](../../docs/agent/SIMULATIONS.md)
- **Data Files:** `docs/simulations/*.json`
- **What it does:** Inspects Monte Carlo balance runs triggered via `▶ Run Sim` (`run_studio_action("simulate")`). Displays KPI summaries, entity win-rate/efficiency tables, matchup heatmaps (`HeatmapGrid`), **Before/After tuning diffs** between any two snapshots, and reproducible "smell-test" seeds for edge-case failures.
- **MCP Integration:** Exposed via `simulations_inspect` (`list`, `read`, `diff`).

## 4. Narrative Graph (`narrative`)

- **Component:** [`NarrativeGraphTab.tsx`](../../studio/src/tabs/NarrativeGraphTab.tsx), [`NarrativeGraphCanvas.tsx`](../../studio/src/tabs/NarrativeGraphCanvas.tsx), [`NarrativeNodeInspector.tsx`](../../studio/src/tabs/NarrativeNodeInspector.tsx) · **Backend:** `narrativeLayout.ts`, `narrativeGraph.ts` · **Contract:** [`docs/agent/NARRATIVE.md`](../../docs/agent/NARRATIVE.md)
- **Data Files:** `data/{dialogue,narrative,quests}/*.json`
- **What it does:** Auto-lays out branching dialogue and quest graphs, persists manual node positions (`GET`/`PUT /api/narrative/layout`), runs a static linter to catch dead ends, unreachable nodes, and undefined flags, lets you step through flag-driven playthrough previews, and attaches per-node review verdicts (`narrative_reviews`) that survive node renames (`POST /api/ledger/narrative/rename`).

## 5. 2D Sprite Lab (`sprites`)

- **Component:** [`SpriteAnimLabTab.tsx`](../../studio/src/tabs/SpriteAnimLabTab.tsx)
- **Data Files:** `data/sprites/*.{json,ron}`
- **What it does:** Interactive 2D sprite-sheet grid slicer and animation previewer with adjustable FPS playback, foot-anchor crosshairs, and frame-by-frame hitbox/hurtbox overlays. Edits save directly via `PUT /api/data/sprites`, and review notes persist under `animation_reviews`.

## 6. Action & Feel Lab (`combat`)

- **Component:** [`CombatTimingLabTab.tsx`](../../studio/src/tabs/CombatTimingLabTab.tsx) · **Contract:** [`docs/agent/ACTION_FEEL.md`](../../docs/agent/ACTION_FEEL.md)
- **Data Files:** `data/combat/{weapons,enemies}.*`, `data/movement.*`
- **What it does:** 60fps combat frame scrubber visualizing Windup, Active, Recovery, Parry, and Cancel windows alongside 2D reach/arc geometry—paired with movement feel curve visualizers for jump arcs, coyote time, dash impulses, and acceleration. Saves directly to `PUT /api/data/combat/weapons` and `PUT /api/data/combat/enemies`, recording notes in `combat_reviews`.
