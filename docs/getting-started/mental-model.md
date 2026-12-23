# Mental Model & Core Loop

Mise Maker is a **local studio companion** for agent-native game development. Rather than acting as a monolithic engine or forcing proprietary runtime plugins into your game, it runs alongside your game repository as an inspectable web console, local API sidecar, and bundled MCP server.

> **Why *Mise*?** From theatre and cinema's ***mise-en-scène*** ("placing on stage")—everything arranged inside the frame: spatial composition, lighting, sound, timing, and feel. Coding agents can set the stage fast, while Mise Maker keeps you in the director's booth to frame the shot, audition takes, and call the final cut.

---

## 1. The Two-Repo Boundary

Mise Maker enforces a strict separation between **the studio tool** and **your game**:

```mermaid
flowchart LR
    subgraph Tool["mise-maker (Tool Repo — 100% Node.js)"]
        UI["Web Studio UI<br/>React + Vite (:5173)"]
        API["Local Sidecar + MCP<br/>Node ≥ 22.6 (:4174)"]
        UI <--> API
    end

    subgraph Game["&lt;your-game&gt;/ (Pure Game Repo)"]
        CFG["studio.config.json<br/>pipeline.config.json"]
        DATA["data/ (JSON, RON, TOML, YAML)"]
        ASSETS["assets/ + provenance.json"]
        DOCS["docs/review_ledger.json<br/>docs/captures/ · docs/perf/"]
        TABS[".mise-maker/tabs/*.tsx"]
        CODE["Game Source Code<br/>(Phaser / Three / MonoGame / Bevy / Unity)"]
    end

    API -- "Reads & writes<br/>declaratively" --> CFG
    API -- "Inspects, edits<br/>& validates" --> DATA
    API -- "Streams &<br/>SHA-256 scans" --> ASSETS
    API -- "Persists verdicts<br/>& captures" --> DOCS
    API -- "Compiles on demand<br/>(esbuild)" --> TABS
    API -- "Spawns commands.play<br/>/ live bridge" --> CODE
```

- **Your game repo stays 100% pure:** No Mise Maker runtime library is compiled into your shipping game. Shipping builds never depend on Mise Maker.
- **`studio.config.json` is the contract:** A single declarative JSON file in your game root tells Mise Maker where `assets/`, `data/`, `docs/captures/`, and `docs/review_ledger.json` live, which workspaces are enabled, and which commands launch/verify the game.
- **Zero lock-in:** Everything Mise Maker produces (review notes, captures, performance snapshots, custom tabs, `assets/CREDITS.md`) lives as readable plain files inside your game repository.

---

## 2. The Human ↔ Agent Closed Loop

Modern AI coding agents can write game code and generate assets quickly, but they struggle with **spatial judgment, game feel, visual polish, and regression verification**. Mise Maker bridges that gap with a structured feedback loop centered on `docs/review_ledger.json`:

```mermaid
sequenceDiagram
    actor Human as Developer (Human)
    participant Game as Running Game
    participant Studio as Mise Maker<br/>Studio & Sidecar
    participant Agent as Coding Agent<br/>(MCP / Prompt)

    Human->>Studio: Click ▶ Play<br/>(spawns commands.play)
    Human->>Game: Playtest & press \ or F10
    Game->>Studio: Save PNG + .meta.json<br/>(disk watch or /api/captures/ingest)
    Studio-->>Human: Live SSE toast → open Captures
    Human->>Studio: Crop issue, leave note / pin /<br/>verdict (edit or redo)
    Studio->>Studio: Atomic write →<br/>review_ledger.json

    Human->>Agent: "Check Mise Maker for open<br/>review items and fix them"
    Agent->>Studio: MCP mise_status +<br/>review_get_queue
    Agent->>Studio: MCP review_inspect_capture<br/>(inline PNG crops + world_pos)
    Agent->>Game: Edit code / data/ / assets/
    Agent->>Studio: MCP run_studio_action("verify")<br/>& optional capture_snap
    Agent->>Studio: MCP review_mark_addressed<br/>(status → re-review)
    Studio-->>Human: Live SSE update →<br/>Cyan "N re-verify" badge

    Human->>Studio: Inspect fix summary &<br/>Before/After swipe
    alt Fix looks great
        Human->>Studio: Click Approve (status → approved)
    else Still needs work
        Human->>Studio: Click Send Back (status → edit / redo)
    end
```

### Why Agents Can Never Self-Approve

A foundational rule of Mise Maker is **Human Quality Gate integrity**:
- Coding agents calling `review_mark_addressed` (or `POST /api/ledger/agent-addressed`) can only record an `agent_fix` summary + optional `verification_capture` and transition an open item to **`re-review`** (cyan).
- The **`approved`** verdict (emerald) can **only** be written by human actions in the Studio UI.
- Furthermore, if an agent modifies a previously `approved` asset on disk, Mise Maker's SHA-256 asset scanner detects the hash change on rescan and automatically demotes that asset back to **`re-review`** so silent regressions never slip through.

---

## 3. "Feedback for Agent" Semantics

Every note field in Mise Maker is treated as **Feedback for Agent**—high-signal engineering critique from a human director to an AI implementer, *not* raw generation prompt text.

For example, if you annotate a cropped capture with *"Slash VFX spawns behind the knight when facing left, and knockback clips the player into the wall"*, the agent reads that alongside the `.meta.json` player facing state, entity list, and world coordinates, then translates it into concrete code/data edits (or positive regeneration briefs for assets).

---

## 4. Bundled Demos Feature Map

Mise Maker ships with **7 self-contained demo micro-games** under `examples/` (all resettable to defaults in one click via **↺ Reset Demo**). Each demo exercises a different engine stack, asset strategy, and slice of Mise Maker's capabilities:

| Demo (`examples/<dir>`) | Engine & Runtime | Asset Strategy | Primary Mise Maker Features Demonstrated |
| :--- | :--- | :--- | :--- |
| **`cinder-hop`** (*Cinder Hop*) | TypeScript + Phaser 3 (Vite) | 100% Open-Source CC0 | 2D Action-Platformer: 2D Sprite Lab, Action & Feel Lab (melee/ranged + jump/dash curves), 2D Tilemap entity editing + Jump Ruler + live SSE sync, Performance snapshots & live probe, staging seeds, `\` browser captures. |
| **`ashenvale-chronicles`** (*Ashenvale Chronicles*) | TypeScript + Phaser 3 (Vite) | Open-Source / Mixed | Full-scale 2D JRPG: multi-map World & Scene editing, Narrative Graph dialogue & quest branching, Balance & Curves RPG stat tables, 2D Sprite Lab, Performance monitoring, and `dataFields` smart tuning widgets. |
| **`sunstone-keep`** (*Sunstone Keep 3D*) | TypeScript + Three.js (Vite) | 100% Open-Source CC0 | Playable 3D low-poly courtyard diorama: 3D **World & Scene** editor (`W`/`E`/`R` transform gizmos, property inspector, live real-time SSE transform sync into the running 3D game window), interactive `.glb` asset inspection, and `\` captures. |
| **`hexbound`** (*Hexbound*) | C# + MonoGame (`.NET`) | 100% Generated | Turn-based hex tactics & deckbuilder: raw `assets/` + `data/` loading (no MGCB lock-in), live SSE unit sync, native `docs/captures/`, `dotnet test`, Balance & Curves outliers, Simulations Before/After diffing + `▶ Run Sim`, TOML tuning, and an MCP-ready custom tab (`.mise-maker/tabs/deck-curve.tsx` + `_deck-curve.mcp.ts`). |
| **`lantern-ward`** (*Lantern Ward*) | Rust + Bevy | Mixed CC0 + Generated + 3D | Top-down sanctuary mystery: Narrative Graph (with WIP linter warnings), Room Blueprint editing, native Bevy `\` captures + `--capture-views` + optional `bevy_remote` (`brp`), 3D `.glb` turntable + seamless audio loops, custom Design Audit rubric, and mixed `assets/provenance.json` / `CREDITS.md`. |
| **`driftline`** (*Driftline (Unity)*) | Unity 6 (`6000.3.10f1` C#) | 100% Open-Source CC0 (Kenney) | 3D Arcade Circuit Racer: **1-way Read-Only 3D Unity World Mirror** (`MiseSceneSync.cs` + Unity-native `(X, Y, Z)` 3D Spatial Pins & hierarchy metadata), interactive **Track Designer** custom tab (`.mise-maker/tabs/track-designer.tsx` + `_track-designer.mcp.ts`), two-way `ScriptableObject` vehicle handling tuning (`MiseTuningSync.cs`), `MiseBridge.cs` captures/perf, and `.meta`-safe Kenney `.glb`/`.fbx`/`.ogg` asset triage. |
| **`ember-vale`** (*Ember Vale 2.5D*) | Godot 4 (GDScript) | 100% Open-Source CC0 (Kenney) | 2.5D HD-2D Hybrid Courtyard: **Direct `.tscn` read-only scene parsing** (no mirror plugin needed; Kenney `.glb` courtyard + `Sprite3D` pixel-art billboards + `CanvasLayer` HUD), live-editable `data/scenes/encounters.json` synced via SSE, `addons/mise_maker/mise_bridge.gd` Autoload captures/perf/logs/remote controls, and `.import`/`.uid`-safe asset triage. |

All seven demos pass Mise Maker's stack-aware parity auditor ([`studio/server/sceneParity.ts`](../../studio/server/sceneParity.ts)) inside `npm test` (`studio/server/examples.test.ts`), and each demo ships pre-populated Home dailies (Human Quality Gate progress, **Ready to verify** & **Open for agent** items, General Feedback threads, seeded `.mise-maker/seed-activity.json` timelines, capture crops, and multi-option asset proposals) so every closed-loop workflow can be explored immediately.

---

## Next Steps

- Ready to run Mise Maker and connect an agent? Continue to **[Setup & Daily Workflows](setup-and-workflows.md)**.
- Want to explore each Studio workspace? Jump to **[Workspaces Overview](../workspaces/README.md)**.
- Want to see how the sidecar, SSE streams, and MCP server work internally? Jump to **[System Overview](../architecture/system-overview.md)**.
