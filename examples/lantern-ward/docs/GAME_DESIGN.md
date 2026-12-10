# Lantern Ward — Game Design Document

## Target Feeling & Vision
**Lantern Ward** is an atmospheric micro-mystery dungeon slice showcasing a **Mixed Asset Pipeline**: Kenney CC0 *Tiny Dungeon* tiles, *RPG Audio* SFX, and a CC0 3D *Mini Dungeon* `.glb` relic mesh harmonized with in-house generated 64×64 pixelized character portraits (`tools/pixelize.py`) and procedural DSP seamless-loop crypt ambience.

## Design Pillars
1. **Two Ways Into Every Vault:** Players can either earn Mara's trust with the Warden's Signet to unlock the iron gate, or stay quiet and discover the cracked secret wall.
2. **Choice-Driven Clue Tracking:** World flags (`has_signet`, `alerted_guards`, `knows_secret_wall`, `has_cellar_key`) immediately reshape dialogue branches.
3. **Anti-Soup Mixed Cohesion:** Third-party CC0 tiles and generated hero portraits share a tight 24-color palette and moody amber/teal lighting.

## Core Loop & Controls
- **Move:** `W`/`A`/`S`/`D` or Arrow Keys
- **Interact / Talk / Inspect:** `E` or `Space`
- **Hot-Reload Live Data:** `R` · **Playtest Capture:** `\` or `F10`

## Current Milestone & Focus
- Finish wiring the `crypt_seal.json` quest endings (resolve the 3 Narrative Linter warnings) and tune guard patrol sightlines in the Outer Nave.

## Parking Lot
- Dynamic lantern oil meter that rewards stealth over brute force.
- Second sanctuary floor beneath the Inner Relic Vault.
