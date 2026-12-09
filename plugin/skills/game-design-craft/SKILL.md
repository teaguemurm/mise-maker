---
name: game-design-craft
description: >-
  Cross-project indie game design and production discipline. Use when designing
  or expanding game loops, handcrafted levels and secret areas, sidegrade loot
  or progression systems, diegetic UI/storytelling, or maintaining a living Game
  Design Document (GDD) and cohesive visual/audio asset pipeline across any game project.
---

# Game Design Craft (Cross-Project)

Design cohesive, tactile, memorable indie games anchored in deliberate player choices, readable spatial craft, and disciplined scope—avoiding generic stat-bloat, procedural filler, and disconnected "AI soup" presentation.

## 1. Living Design Document Discipline
- Maintain a single concise **Game Design Document** (e.g., `docs/GAME_DESIGN.md`) covering High Concept & Pillars, Core Loop, Controls, Combat/System Grammar, Loot/Progression, Worldbuilding, Art/Audio Pipeline, and Roadmap.
- **Zero Drift Rule:** Every major feature plan and implementation pass must review and update the GDD before completion so design intent and shipped code never diverge.
- Define **3–4 sharp Design Pillars** early and test every new feature against them; cut features that dilute a pillar rather than bolting on extra systems.

## 2. Handcrafted Spatial & Level Design
- **Interconnected Hub-and-Spoke Topology:** Anchor major areas around memorable landmarks branching into distinct wings that loop back via earned **one-way shortcuts** (gates, ladders, drop-downs, breakable walls).
- **Verticality Over Finicky Platforming:** Stack overlooks, balconies, ledges, and undercrofts so players preview lower spaces before descending and gain spatial mastery over time. Always design corridors, steps, and drop heights against explicit player physics metrics.
- **Layered Secret Discovery:** Make optional areas genuinely missable yet fair by telegraphing them through at least one of:
  - *Sightline teases* (visible locked caches or grates from the main path)
  - *Systemic verbs* (breakable masonry, distant switches, physics/kick/elemental interactions)
  - *Architectural tells* (mismatched seams, draft particles, environmental vignettes)
- **Diegetic Placement:** Stage rewards, pickups, and encounters inside believable world vignettes (altars, fallen explorers, weapon racks, ambush perches)—never randomly scattered on bare floors.

## 3. True Sidegrades & Readable Progression
- **Sidegrades Over Linear Power Creep:** Prefer items, weapons, and skills that change *how* the player fights or explores (defensive rules, reach, resource loops, status payoffs, mobility verbs) over flat "+5% damage" upgrades.
- **Respect Symmetry & Trade-Offs:** Give every archetype a clear mechanical identity and honest drawback (e.g., pure physical reliability/buffability vs. split-elemental penetration/status combos; parry-only high skill ceiling vs. stable guard).
- **Diegetic & Scannable Presentation:** Keep UI clean and jargon-free. Communicate feel and build consequences through unmistakable audio/visual feedback, coarse signifiers, and crisp 2–4 line evocative descriptions rather than walls of spreadsheet math.

## 4. Engine-Native Authoring
- Author levels, prefabs, UI screens, themes, and static data in the engine's native scene/resource formats (e.g., Godot `.tscn`/`.tres`, Unity prefabs/ScriptableObjects) rather than building static hierarchies procedurally in startup scripts.
- Keep everything visible, diffable, and Inspector-editable before pressing Play; reserve runtime spawning for genuinely dynamic entities (projectiles, VFX, drops, triggered encounters).

## 5. Cohesive Visual & Audio Production Discipline
- **Anti-Soup Cohesion:** Lock each biome/zone to a disciplined master palette, consistent texel density, flat evenly-lit albedo textures (letting real-time lighting do the shading), and deliberate post-grading.
- **Physical Dry-Foley Audio:** Design SFX around real-world physical materials (air, wood, bone, leather, steel) with zero unintended musical bleed so pitch-varied combat sounds tactile rather than tonal.
- **Reuse-First Catalog Check:** Before generating a new visual or audio asset, always search the shared asset archive/catalog (`catalog.json` / `drive_sync.py list --search ...`) to reuse existing or archived unused assets first.
- **Mandatory Human QA Gate:** Route every new or revised visual and audio asset batch through **`asset-review-gate`** (`asset_review.py`) to inspect scale, transparency, seams, audio transients, loop points, and pitch stability before marking work complete.
