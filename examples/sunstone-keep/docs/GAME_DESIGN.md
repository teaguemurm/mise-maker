# Sunstone Keep (3D) — Game Design Document

## Target Feeling & Vision
**Sunstone Keep** is a compact, tactile 3D action-adventure courtyard microgame built in **TypeScript + Three.js** using Kenney CC0 *Mini Dungeon* `.glb` models, full skeletal animations (`idle`, `walk`, `sprint`, `attack-melee-right`, `interact-right`, `open`, `die`), sliding 3D OBB/circle collision, and real-time live transform sync with **Mise Maker**.

## Core Loop & Gameplay
1. **Explore & Smash:** Navigate the tiled medieval stone courtyard with camera-relative **WASD / Arrow keys** (with real sliding collisions against walls, pillars, boulders, barrels, and the closed arch gate, plus walkable south steps). Collect **Sun Coins** and smash destructible **Supply Barrels** (`Space` / Left-Click) for bonus loot or a **Vault Key**.
2. **Duel or Outmaneuver the Sentry:** The **Courtyard Sentry (`orc_sentry`)** patrols around its configured `patrolRadius` and chases on sight. Dodge swings with **`Shift` Dash** (brief i-frames) and strike back with **`Space` / Click** sword slashes.
3. **Claim the Sunstone Relic & Escape:** Approach the **Sunstone Relic Chest** (`relic_chest`) and press **`E`** to open it (respecting its live `locked` property from `courtyard.json`), claim the **Sunstone Signet**, and raise the **Keep Arch Gate (`north_gate`)** so you can walk through the archway to victory.

## Controls & Mise Maker Live Sync
- **Move:** `W`/`A`/`S`/`D` or Arrow Keys · **Melee Slash:** `Space` / `J` / Left-Click
- **Dodge Dash:** `Shift` · **Open Chest:** `E` · **Orbit Camera:** Mouse Drag · **Reset:** `R`
- **Live Scene Sync:** Open **World & Scene** in Mise Maker to move, rotate, scale, or toggle `locked` / `patrolRadius` / `lightIntensity` and watch both the 3D scene and its spatial colliders update live.
- **Playtest Captures:** Press `\` (silent) or `F10` (pause) to drop captures into **Captures**.
