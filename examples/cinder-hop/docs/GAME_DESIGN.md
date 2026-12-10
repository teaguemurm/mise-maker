# Cinder Hop — Game Design Document

## Target Feeling & Vision
**Cinder Hop** is a snappy, 60-second precision action-platformer slice built exclusively with **CC0 1.0 Open-Source** art and audio. Every jump should feel crisp and forgiving (generous coyote time + jump buffering), and every encounter with an Ash Patrol knight should reward reading its windup telegraph with either a quick dash-through or an Ember Blade counter.

## Design Pillars
1. **Snappy Platforming Feel:** High-acceleration ground control, faster fall gravity than rise gravity, and clear 3-tile spike gaps verifiable via the Jump-Arc Clearance Ruler.
2. **Readable Micro-Combat:** One crisp melee combo + one ranged Spark Bolt against a clearly telegraphed patrolling foe.
3. **100% Open-Source Cohesion:** Zero proprietary or AI-generated assets — everything sourced from Kenney CC0 packs with full `provenance.json` and `CREDITS.md` attribution.

## Core Loop & Controls
- **Move:** `A`/`D` or `←`/`→`
- **Jump:** `W`, `↑`, or `Space`
- **Dash:** `Shift` or `K`
- **Melee Slash:** `J` or `Z` · **Spark Bolt (Ranged):** `L` or `X`
- **Hot-Reload Tuned Data:** `R` · **Playtest Capture:** `\` (silent) or `F10` (pause)

## Current Milestone & Focus
- Lock in Stage 01 jump clearance and Ash Patrol windup timing before expanding to a 5-stage gauntlet.

## Parking Lot
- Wall-slide & wall-jump extension for vertical tower rooms.
- Double-jump ember relic pickup.
