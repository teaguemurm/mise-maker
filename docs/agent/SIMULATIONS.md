# Director's Console — Monte Carlo & Simulation Lab Contract

When a project enables `"simulations"` in `studio.config.json` → `tabs`, Director's Console watches `<game-dir>/docs/simulations/*.json` live over SSE and provides:
- **Overview & Automated Outlier Alerts**
- **Entities Scatter Plot & Pairwise Matchup Heatmaps**
- **Scenarios, Strategy Pairs, Distributions & Driver Breakdowns**
- **Seed Variance (σ) & Smell-Test Repro Queue**
- **Before / After Baseline Diffing** (parameter snapshot deltas + ranked outcome movers)
- **Direct Review Ledger Integration** (`simulation_reviews` → **Copy Review Prompt**)

---

## 1. Snapshot Location & Optional Runner Command

- **Directory:** `<game-dir>/docs/simulations/<timestamp>_<label>.json`
- **Optional One-Click Runner (`studio.config.json`):**
```json
{
  "commands": {
    "simulate": ["node", "scripts/run_sim.mjs"]
  }
}
```
When clicked from the **▶ Run Sim** button in Director's Console, the sidecar executes `commands.simulate` with safe environment variables:
- `DIRECTOR_SIM_LABEL` — human-readable run label (e.g. `baseline`, `nerf_archer`)
- `DIRECTOR_SIM_SEEDS` — requested seed count (e.g. `25`)
- `DIRECTOR_SIM_SUITE` — optional suite filter (e.g. `all` or `duels,campaign`)
- `DIRECTOR_SIM_OUT` — suggested output path inside `docs/simulations/`

---

## 2. Canonical `SimRunSnapshot` (`version: 1`) Schema

Only `version`, `label`, and `created_at` are required. Populate whichever sections match your game's mechanics:

```json
{
  "version": 1,
  "label": "post_card_rebalance",
  "created_at": "2026-04-01T14:20:00Z",
  "git": { "sha": "a1b2c3d", "branch": "main", "dirty": false },
  "seed_count": 25,
  "trial_count": 600,
  "suites": ["matchups", "floors"],
  "elapsed_s": 3.4,
  "tuning_snapshot": {
    "starting_gold": 100,
    "enemy_hp_scale": 1.15
  },
  "entities_snapshot": {
    "iron_shield": { "cost": 2, "block": 12 },
    "fire_bolt": { "cost": 1, "damage": 9 }
  },
  "kpis": [
    { "id": "win_rate", "label": "Overall Win Rate", "value": 0.54, "unit": "%", "higher_is_better": true },
    { "id": "avg_turns", "label": "Avg Run Length", "value": 18.4, "unit": "turns" },
    { "id": "timeout_rate", "label": "Timeout Rate", "value": 0.02, "unit": "%", "higher_is_better": false }
  ],
  "entities": [
    {
      "id": "fire_bolt",
      "name": "Fire Bolt",
      "group": "Mage",
      "win_rate": 0.68,
      "pick_rate": 0.42,
      "cost": 1,
      "efficiency": 9.0,
      "survival": 0.61,
      "samples": 120,
      "metrics": { "avg_damage": 27.4 }
    }
  ],
  "matrices": [
    {
      "id": "archetype_vs_boss",
      "title": "Archetype × Boss Win Rate",
      "rows": ["aggro", "control"],
      "cols": ["warden", "lich"],
      "labels": { "aggro": "Aggro", "control": "Control", "warden": "Warden", "lich": "Lich" },
      "cells": {
        "aggro": {
          "warden": { "value": 0.72, "samples": 25, "detail": "Avg 6.2 turns" },
          "lich": { "value": 0.36, "samples": 25, "detail": "Avg 9.8 turns" }
        }
      }
    }
  ],
  "scenarios": [
    {
      "id": "act1_boss",
      "label": "Act 1 Boss — The Warden",
      "suite": "floors",
      "difficulty": "normal",
      "strategy": "greedy",
      "samples": 25,
      "win_rate": 0.64,
      "timeout_rate": 0.0,
      "avg_duration": 24.5,
      "outcome_sd": 0.48
    }
  ],
  "distributions": [
    { "id": "duration", "title": "Encounter Duration", "unit": "s", "values": [12.1, 18.4, 22.0, 15.8] }
  ],
  "drivers": [
    {
      "id": "loss_causes",
      "title": "Primary Loss Drivers",
      "items": [
        { "label": "Burst Damage", "value": 48, "color": "#f85149" },
        { "label": "Resource Starvation", "value": 31, "color": "#e3b341" },
        { "label": "Timeout", "value": 9, "color": "#58d1eb" }
      ]
    }
  ],
  "smells": [
    {
      "kind": "timeout",
      "scenario_id": "act1_boss",
      "label": "Act 1 Boss — The Warden",
      "suite": "floors",
      "seed": 1007,
      "duration": 120,
      "detail": "Stalemate loop: neither side broke shield regeneration."
    }
  ]
}
```

## 3. Best Practices for Headless Harnesses
1. **Run the real game math:** Import your game's simulation/combat/economy module directly (headless Node/TS, Rust test binary, Godot `--headless`, or Python) rather than maintaining a diverging toy model.
2. **Always record `tuning_snapshot`:** Capturing the active `data/` parameters alongside results makes **Compare Runs** immediately show which tweak caused which win-rate shift.
3. **Emit concrete `smells` with exact `seed`:** Whenever a trial hits a timeout cap, deals 0 damage, softlocks, or leaves an AI idle, log `{ kind, scenario_id, seed, detail }` so the developer can reproduce or hand that exact seed back to the coding agent.
