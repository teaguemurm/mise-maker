# Ashenvale Chronicles

A playable, full-scale **2D JRPG vertical slice** built with **TypeScript + Phaser 3** and structured end-to-end for **Mise Maker**.

## Playable Features
- **3 Data-Driven 2D Maps (68 placed objects):**
  - `data/scenes/ashenvale_town.json` — Ashenvale Town Square (Elder Hall, Hearthstone Inn, Orin's Forge, Mira's Apothecary, 6 NPCs, Quest Board, portals)
  - `data/scenes/sunlit_meadow.json` — Sunlit Meadow & Old Road (Moonleaf Herbs, Raw Iron Ore, roaming Meadow Slimes, Timber Wolves, Road Bandits, rare Gilded Mimic)
  - `data/scenes/sunken_crypt.json` — Sunken Crypt (Bone Sentries, Ember Wisps, Sealed Gate, Crypt Warden boss confrontation)
- **Multi-Branch Dialogue & Quests:** 3 dialogue files (`29 nodes`) with multi-NPC `entryNodes`, flag-gated quest branches (`requiresFlags` / `setFlags`), and a live Quest Log (`Q`).
- **Turn-Based JRPG Combat:** 3-hero party (**Aria** Vanguard, **Kael** Arcanist, **Pip** Alchemist) with 10 skills, 10 items, pixel-art enemy sprites, hit-flash feedback, and synthesized `.wav` SFX + optional music toggle.
- **Live Mise Maker Bridge (`src/miseBridge.ts`):** Live 2D camera tracking, `\` / `F10` & remote `Snap Now` captures, real-time SSE scene transform sync, data hot-reload, and `snake_case` frame performance telemetry.

## Controls
- `W / A / S / D` or Arrow Keys — Move Aria (`Shift` to sprint)
- `E` or `Space` — Talk to NPCs, collect herbs/ore/chests, or enter portals
- `Q` — Toggle Quest Log
- `\` — Silent playtest screenshot capture into Mise Maker
- `F10` — Pause & capture
- Top HUD buttons — Quick warp (`Town` / `Meadow` / `Crypt`), `Quests (Q)`, and `🔇 / 🔊 Music`

## Mise Maker Showcase Tour
Open this project in Mise Maker to explore larger-scale 2D workflows:
1. **World & Scene** — Switch between all 3 maps, inspect grouped Outliner categories, decluttered labels, and live 2D Game Camera framing.
2. **Narrative Graph** — Inspect `town_square.json` (multi-NPC `entryNodes` with zero false-positive orphans) and `innkeeper_rumors.json` (1 intentional WIP rumor trigger to demonstrate the Static Flow Linter).
3. **Tuning & Smart Data Fields** — Browse 14 JSON files across 7 folders with cross-file `REF` dropdowns (see `quests/quests.json` → `q_lost_charter` for a showcase missing-ref alert).
4. **Balance & Curves** — Inspect `combat/enemies.json` (`Gilded Mimic` rare XP outlier) and `combat/skills.json` with collision-free scatter labels.
5. **2D Sprite Lab** — Preview Aria (`idle`, `walk`, `attack`, `cast`) and Bestiary clips with Hurtbox, Hitbox, and Foot Anchor overlays.
6. **Custom Tab (`Quest Ledger`)** — Inspect `.mise-maker/tabs/quest-ledger.tsx` and its MCP companion `_quest-ledger.mcp.ts`.

## Running Standalone
```bash
npm install
npm run dev
```
