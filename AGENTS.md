# Mise Maker — Repository Contributor & Agent Rules

This file governs edits inside the **`mise-maker` tool repository** itself (for game-repo rules, see `docs/agent/WORKFLOW.md`).

## 1. Keep the Bundled MCP Server Permanently In Sync (Anti-Drift Rule)
`studio/src/shared/capabilities.ts` is the **single source of truth** shared by the Web UI, Sidecar API, Custom Tab `@mise-maker/sdk` shim, and bundled MCP server (`studio/server/mcpServer.ts`).

Whenever you add, rename, or remove a capability in Mise Maker:
1. **New Review Ledger Section (`ReviewLedger` / `studio/server/ledger.ts`):** Register it in `LEDGER_SIMPLE_SECTIONS` or `LEDGER_ALL_SECTIONS` in `studio/src/shared/capabilities.ts` so `buildOpenReviewQueue`, `markLedgerItemAddressed`, and MCP `review_get_queue` / `review_mark_addressed` expose it automatically.
2. **New Allowlisted Action (`studio/server/commands.ts`):** Register it in `ALLOWLISTED_STUDIO_ACTIONS` in `studio/src/shared/capabilities.ts` so MCP `run_studio_action` automatically exposes it.
3. **New `@mise-maker/sdk` Export (`studio/src/sdk/index.ts`):** Add it to `MISE_MAKER_SDK_EXPORTS` in `studio/src/shared/capabilities.ts` so `customTabs.ts`'s esbuild shim and MCP `mise-maker://sdk/custom-tabs` stay identical.
4. **New Built-In Tab (`studio/src/tabs/registry.ts`):** Add it to `BUILTIN_TABS_META` in `studio/src/shared/capabilities.ts` (note: built-in tabs are feature-frozen after Performance — prefer per-game `.mise-maker/tabs/*.tsx` recipes).
5. **New Agent Contract Doc (`docs/agent/*.md`):** Automatically served via `mise-maker://docs/<filename>` by MCP — reference it in `agentDocs.ts` if new/attached games should know about it.
6. **Always run `npm test && npm run typecheck && npm run build` (and `npm run test:e2e` for UI/workflow changes).** `studio/server/mcpSync.test.ts` enforces items 1–5 automatically, `studio/server/e2e.test.ts` verifies the full spawned sidecar + SSE + MCP process loop, and `studio/e2e/*.spec.ts` runs real Chromium Playwright E2E journeys against isolated ports (`4274`/`5273`).

## 2. Two-Repo Boundary
Never commit game-specific assets or game logic into `mise-maker` outside the five bundled demo fixtures under `examples/` (TypeScript + Phaser `cinder-hop` & full-scale 2D JRPG `ashenvale-chronicles`, TypeScript + Three.js `sunstone-keep`, C# + MonoGame `hexbound`, Rust + Bevy `lantern-ward`).

## 3. Example Microgame World & Asset Parity (Zero Drift)
Every flagship demo under `examples/` must pass Mise Maker's stack-aware parity auditor (`studio/server/sceneParity.ts`, enforced in `studio/server/examples.test.ts` and `verify` / `parity-audit`):
- **Single Source of Truth for Worlds:** Never hardcode static walls, towers, arch lintels, lights, NPCs, or level spawns in runtime source files—author them in `data/scenes/*.json`, `data/levels/*.json`, or `data/boards/*.json` so **World & Scene** matches the live game 1:1. Annotate purely ephemeral VFX or base floor paving helpers with `// @mise-fx`, `// @mise-floor`, or `// @mise-decor`.
- **Real Playable Assets Under `assets/`:** Every playable visual, audio, and 3D asset must exist as a real file under `assets/` (tracked in `assets/provenance.json` + `assets/CREDITS.md`) rather than inline-only procedural code, so the **Assets** tab exposes every modality for audition and review.
