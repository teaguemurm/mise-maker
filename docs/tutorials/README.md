# Practical Tutorials

Learn Mise Maker by doing. Each tutorial below takes **8–10 minutes** against one of the bundled demos under `examples/` (or your own repo) and focuses on **what you do** and **what impact it has**—with an optional collapsible **Under the hood** deep dive in every section whenever you want the technical mechanics.

> **Safe to experiment:** Every bundled demo restores to clean defaults in one click via **↺ Reset Demo** on the project card or switcher.

---

## Learning Path

| Tutorial | Time | Demo / Target | What You'll Learn |
| :--- | :--- | :--- | :--- |
| **[1. Your First Closed-Loop Fix](01-first-closed-loop-fix.md)** | 8 min | `sunstone-keep` *(or `cinder-hop`)* | Playtest `\` / `F10` captures, drag-crop bugs with world projection, hand off to an agent, and verify Before/After fixes without agent self-approval. |
| **[2. Live 3D Scene Editing & Spatial Pins](02-live-3d-scene-and-pins.md)** | 8 min | `sunstone-keep` *(+ Unity mirror note)* | Drag `W`/`E`/`R` 3D gizmos live in the running game, save non-destructively, and drop `(x, y, z)` Spatial Pins (`P`). |
| **[3. Asset Triage, Options & Safe Overrides](03-asset-triage-options-and-overrides.md)** | 8 min | `cinder-hop` | Audition staged agent options side-by-side (`1`–`9` vs `0`), swap files manually with **Replace File…** + **Undo**, and catch disk edits via SHA-256 re-review. |
| **[4. Build a Custom Tab with Agent Discovery](04-custom-tabs-with-agent-discovery.md)** | 10 min | `hexbound` | Use and create `.mise-maker/tabs/*.tsx` tools with `@mise-maker/sdk`, hot-reload in ~120 ms, and expose domain summaries via `_<slug>.mcp.ts`. |
| **[5. Attach an Existing Game Incrementally](05-attach-existing-game.md)** | 10 min | Your own repo | Connect any existing game repo non-destructively and adopt Mise Maker in 3 tiers: zero-code inspection → captures/logs → live sync. |

---

## Before You Start

1. Start Mise Maker from the `mise-maker` root:
   ```bash
   npm start
   ```
   *(Or open `http://127.0.0.1:5173` if it is already running.)*
2. **Choose your agent path** (both work in every tutorial):
   - **MCP Loop *(recommended)*:** Connect Claude Code, Cursor, Codex, or Antigravity to `http://127.0.0.1:4174/mcp` (see [Coding Agents & Harnesses](../integrations/agents.md)).
   - **Zero-setup fallback:** Use **Review Queue → Copy for Agent** to copy a structured Markdown brief into any chat UI.
