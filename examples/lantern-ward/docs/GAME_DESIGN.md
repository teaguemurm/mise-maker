# Lantern Ward — Game Design Document

## Target Feeling & Vision
**Lantern Ward** is an atmospheric stealth-mystery dungeon slice built in **Rust + Bevy**, showcasing a **Mixed Asset Pipeline**: Kenney CC0 *Tiny Dungeon* stonework & sprites, *RPG Audio* SFX, and a CC0 3D *Mini Dungeon* `.glb` relic mesh harmonized with 64×64 pixelized character portraits (`mara_innkeeper.png`, transparent `relic_lantern.png`) and seamless-loop crypt ambience.

## Design Pillars
1. **Two Ways Into Every Vault:** Players can either sneak across the Outer Nave for the Warden's Signet and earn Mara's Cellar Key to open the iron portcullis gate, or stay undetected and learn Mara's quiet hint about the shimmering cracked east wall.
2. **Choice-Driven Clue Tracking:** World flags (`has_signet`, `alerted_guards`, `knows_secret_wall`, `has_cellar_key`) dynamically filter Mara's interactive portrait dialogue branches and environmental tells.
3. **Atmospheric Lighting & Readable Stealth:** Soft radial torch glow, a hoodable personal lantern (`Shift` / `Q`), translucent guard vision cones, and floating `[E]` contextual prompts make every interaction immediately clear.

## Core Loop & Controls
- **Move:** `W`/`A`/`S`/`D` or Arrow Keys
- **Interact / Talk / Inspect:** `E` or `Space`
- **Dialogue Choice:** `1`–`4` or `Up`/`Down` + `Enter` (`Esc` to close)
- **Hood Lantern (Stealth):** Hold `Shift` or toggle `Q` (halves guard detection range)
- **Hot-Reload & Reset:** `R` · **Playtest Capture:** `\` or `F10`

## Current Milestone & Focus
- Dual vault routes (Council's Trust & Whisper of the Cracked Stone), interactive Mara portrait dialogue, guard vision stealth, shimmering secret wall, and ambient/SFX audio are playable end-to-end.
- Keep `crypt_seal.json` narrative linter WIP warnings available as the Studio Narrative Linter demonstration fixture.
