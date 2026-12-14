# Ashenvale Chronicles — Agent Guide

Paired with **Mise Maker** (local studio for review, tuning, captures, and custom game tabs).

## Key Files
- `studio.config.json` / `pipeline.config.json` — studio tabs, play/lint commands, asset sourcing rules.
- `docs/GAME_DESIGN.md` — living design doc · `docs/review_ledger.json` — unified review queue.
- `assets/` — playable assets (replace in place for SHA-256 tracking) · `data/` — declarative `JSON` data.
- `docs/captures/<session>/` — playtest PNGs, `.meta.json`, and `_crops/*.png`.
- `.mise-maker/tabs/*.tsx` — per-game custom tabs · `.mise-maker/data-fields.json` — optional field bindings.

## Mise Maker MCP (Preferred)
- Endpoint: `http://127.0.0.1:4174/mcp` (or `stdio` via `npm run mcp`). Follow server instructions: `mise_status` → `review_get_queue` → inspect (`review_inspect_capture`, `game_data` `select`/`patch`, `pipeline_get_rules`, `performance_inspect`, `custom_tabs_inspect`) → verify → batch `review_mark_addressed`.
- New canonical files written straight to `assets/` land as `unreviewed` unless moved to `re-review` via `review_mark_addressed` (or staged via `asset_propose_options`). **Never approve human verdicts.** Offline fallback: read `docs/review_ledger.json`.

## Working Rules
1. **Keep edits inside this game repo.** Put game-specific UI in `.mise-maker/tabs/*.tsx`, never in `mise-maker` core.
2. **MCP-ready custom tabs.** Populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `reviewKeys`, `suggestedActions`, `llmGuidance`), add `_<slug>.mcp.ts` (`summarize(ctx)`) if helpful, and verify via `custom_tabs_inspect`.
3. **Obey `pipeline.config.json` & store real assets.** Keep playable visual/audio/3D files under `assets/` (no inline-only audio synths with 0 audio files) and log licenses in `assets/provenance.json` / `assets/CREDITS.md`.
4. **Data-driven worlds (zero parity drift).** Put static geometry/entities in `data/` rather than runtime code (annotate ephemeral helpers `// @mise-fx`, `// @mise-floor`, `// @mise-decor`). Enforced by `verify` / `parity-audit`.
5. **Feedback-for-Agent.** Translate review notes into concrete code/data/positive asset specs—never paste negative critique verbatim into generation prompts.
6. **Visual capture review.** Inspect captures + `_crops/*.png` + camera/world metadata via `review_inspect_capture`.
7. **Verify before handoff.** Run `verify` / `parity-audit` (or `commands.linter`) and ensure `commands.play` launches cleanly.

## Reference Docs (On Demand)
- Browse sections first via `mise-maker://docs/index` (read single sections with `#<slug>`; local dir: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/`).
- Core: `mise-maker://docs/WORKFLOW.md`, `mise-maker://docs/MCP.md`, `mise-maker://docs/ASSET_PIPELINE.md`, `mise-maker://sdk/custom-tabs` (`CUSTOM_TABS.md`), `mise-maker://docs/DATA_FIELDS.md`, `mise-maker://docs/PERFORMANCE.md`.
- Optional labs: `DESIGN_AUDIT.md`, `SIMULATIONS.md`, `ACTION_FEEL.md`, `NARRATIVE.md`, `WORLD_GRID.md`.
