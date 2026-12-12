# Ashenvale Chronicles — Agent Guide

This game repository is paired with **Mise Maker** (a harness-agnostic local studio for review, tuning, playtest captures, and custom game tools).

## Key Files & Contracts
- `studio.config.json` — project paths, active tabs, capture hotkeys, and `play` / `linter` commands.
- `pipeline.config.json` — asset sourcing rules, visual/audio style presets, and review tiers.
- `docs/GAME_DESIGN.md` — living design doc (core loop, controls, readability, current milestone).
- `docs/review_ledger.json` — unified review queue across assets, tuning, captures, and custom tabs.
- `assets/` — game assets (replace revised files in place so SHA-256 tracking works).
- `data/` — declarative `JSON` data edited live in Mise Maker.
- `docs/captures/<session>/` — playtest screenshots (`*.png`), optional `*.meta.json`, archived sessions (`_archive/`), and issue crops (`_crops/*.png`).
- `.mise-maker/tabs/*.tsx` — per-game custom Mise Maker tabs hot-reloaded by the studio.
- `.mise-maker/data-fields.json` — optional game-aware field bindings (cross-file dropdowns, asset pickers, ranges, enums) for **Tuning** and **World & Scene**.

## Using Mise Maker MCP (Preferred When Connected)
Mise Maker launches a local MCP server automatically with the web console (`http://127.0.0.1:4174/mcp`, or via `stdio` with `npm run mcp`). When connected:
- Start sessions with `mise_status` to check the active project, open review counts, live perf/bridge status, and per-game custom tabs.
- Pull open human feedback via `review_get_queue`, inspect cropped playtest captures + world metadata via `review_inspect_capture`, check runtime/browser errors via `game_control({ action: "logs" })`, inspect frame budgets via `performance_inspect`, and validate `data/` edits via `game_data`.
- After verifying fixes (`run_studio_action`, `game_control`, or `capture_snap`), call `review_mark_addressed` with a concise fix summary. **Never attempt to approve human verdicts**—approval stays strictly with the human.
- If MCP is not connected, fall back cleanly to reading `docs/review_ledger.json` and pasted **Copy Review Prompt** instructions.

## Working Rules
1. **Keep edits inside this game repo.** Never modify `mise-maker` core files for game-specific UI—create custom tabs in `.mise-maker/tabs/*.tsx` instead.
2. **Evaluate MCP discoverability on every custom tab.** Whenever you create or modify `.mise-maker/tabs/<slug>.tsx`, populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `reviewKeys`, `suggestedActions`, `llmGuidance`), optionally add `.mise-maker/tabs/_<slug>.mcp.ts` (`summarize(ctx)`) for computed domain metrics, and verify zero errors + `mcpReadiness.ready === true` via `custom_tabs_inspect`.
3. **Respect `pipeline.config.json` & keep real assets under `assets/`.** Only use enabled asset sourcing channels, store playable visual/audio/3D files under `assets/` (never inline-only Web Audio synths with 0 audio files), and track external pack licenses in `assets/provenance.json` / `assets/CREDITS.md`.
4. **Zero World-vs-Scene Drift (Data-Driven Worlds).** Author static world layout and placed entities (e.g. environment geometry, props, lights, characters, interactables, or objectives) in declarative `data/` files rather than hardcoding them in runtime code (annotate ephemeral VFX/base surface helpers `// @mise-fx`, `// @mise-floor`, or `// @mise-decor`). Both `verify` and `parity-audit` enforce this automatically.
5. **Feedback-for-Agent semantics.** Treat all notes in `docs/review_ledger.json` as engineering/art direction for you—never paste negative critique verbatim into generation prompts.
6. **Inspect captures visually.** When processing `capture_reviews`, visually inspect both `docs/captures/<rel>` and any crop cutouts in `docs/captures/_crops/*.png` (directly via `review_inspect_capture` when MCP is connected), using attached world/camera metadata to pinpoint the issue.
7. **Verify before handoff.** Run `verify` / `parity-audit` (or `commands.linter`) and ensure `commands.play` launches cleanly with zero parity errors.

## Reference Guides (Read via MCP Resources or Local Paths)
*(If your agent workspace is sandboxed to this game repo, read these directly via the `mise-maker://` MCP resources.)*
- Workflow & Ledger Contract: `mise-maker://docs/WORKFLOW.md` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/WORKFLOW.md`)
- Local Bundled MCP Server Contract: `mise-maker://docs/MCP.md` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/MCP.md`)
- Bring-Your-Own Asset Pipeline Contract: `mise-maker://docs/ASSET_PIPELINE.md` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/ASSET_PIPELINE.md`)
- Custom Tab Authoring Kit (`@mise-maker/sdk` & `tabMeta.mcp`): `mise-maker://sdk/custom-tabs` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/CUSTOM_TABS.md`)
- Game-Aware Data Fields (`.mise-maker/data-fields.json`): `mise-maker://docs/DATA_FIELDS.md` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/DATA_FIELDS.md`)
- Performance Profiler & Asset Budgets Contract: `mise-maker://docs/PERFORMANCE.md` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/PERFORMANCE.md`)
- Optional Design Self-Analysis Contract: `mise-maker://docs/DESIGN_AUDIT.md` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/DESIGN_AUDIT.md`)
- Optional Lab Contracts: `mise-maker://docs/SIMULATIONS.md`, `mise-maker://docs/ACTION_FEEL.md`, `mise-maker://docs/NARRATIVE.md`, `mise-maker://docs/WORLD_GRID.md` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/SIMULATIONS.md`, `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/ACTION_FEEL.md`, `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/NARRATIVE.md`, `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/WORLD_GRID.md`)
- Flagship Stack Blueprint (`phaser`): `mise-maker://docs/STACK_PHASER.md` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/STACK_PHASER.md`)
