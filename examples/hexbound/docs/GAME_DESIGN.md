# Hexbound — Game Design Document

## Target Feeling & Vision
**Hexbound** is a crisp turn-based tactical card skirmish microgame built in **C# + MonoGame**, blending *Into the Breach* spatial clarity with a three-school spell hand (**Pyre**, **Bastion**, **Gale**) across both **hex** (`Bridge Ambush`) and **square** (`Vault Gambit`) boards.

## Design Pillars
1. **Zero-Guesswork Tactical Clarity:** Reachable move tiles (blue), attackable foes (red), spell targets (school-colored), live lethal/damage previews, and unit HP/Shield/Action pips communicate every option at a glance.
2. **Terrain Matters:** Rivers and Obsidian Pillars block movement; the Stone Bridge grants `+2 DEF` and drives the hold objective; Highground grants `+2 ATK`; Forests provide cover; Charge Runes award `+1 Energy`; Ember Grates deal hazard burn.
3. **Three Distinct Spell Schools:**
   - **Pyre:** High-impact ranged fire damage (`Ember Lance`, `Flare Spark`).
   - **Bastion:** Protective shields (`Iron Aegis`) that absorb incoming damage.
   - **Gale:** Tactical dash-repositioning (`Gale Step`) with adjacent wind splash damage.

## Core Loop & Controls
- **Left-Click:** Select an ally unit, move to a highlighted blue tile, strike a red enemy, or cast a selected spell.
- **Keys `1`–`4`:** Toggle spell cards from the hand dock (`Right-Click` or `Esc` cancels targeting).
- **`Space`:** End Player Turn and run the animated Enemy AI turn.
- **`Tab`:** Switch between **Bridge Ambush (Hex)** and **Vault Gambit (Square)**.
- **`R`:** Reload data & reset the current board · **`\` / `F10`:** Save playtest capture to Mise Maker.
