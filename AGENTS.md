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
Never commit game-specific assets or game logic into `mise-maker` outside the seven bundled demo fixtures under `examples/` (TypeScript + Phaser `cinder-hop` & full-scale 2D JRPG `ashenvale-chronicles`, TypeScript + Three.js `sunstone-keep`, C# + MonoGame `hexbound`, Rust + Bevy `lantern-ward`, Unity 6 C# `driftline`, Godot 4 GDScript `ember-vale`).

## 3. Example Microgame World & Asset Parity (Zero Drift)
Every flagship demo under `examples/` must pass Mise Maker's stack-aware parity auditor (`studio/server/sceneParity.ts`, enforced in `studio/server/examples.test.ts` and `verify` / `parity-audit`):
- **Single Source of Truth for Worlds:** Never hardcode static walls, towers, arch lintels, lights, NPCs, or level spawns in runtime source files—author them in `data/scenes/*.json`, `data/levels/*.json`, or `data/boards/*.json` so **World & Scene** matches the live game 1:1. Annotate purely ephemeral VFX or base floor paving helpers with `// @mise-fx`, `// @mise-floor`, or `// @mise-decor`.
- **Real Playable Assets Under `assets/`:** Every playable visual, audio, and 3D asset must exist as a real file under `assets/` (tracked in `assets/provenance.json` + `assets/CREDITS.md`) rather than inline-only procedural code, so the **Assets** tab exposes every modality for audition and review.

## 4. Studio UI Color System (Semantic Tokens Only)
Mise Maker uses a strict semantic palette defined in `studio/src/design/tokens.css` (supporting both **Matte Slate** dark mode and **Poster Light** mode). **Always default to neutral chrome unless a specific semantic meaning below applies — never invent ad-hoc blue/cyan highlights:**
- **Neutral (`--bg-elevated`, `--surface-tint`, `--text-primary` / `--text-secondary` / `--text-muted`, `--border-subtle`):** Default for all chrome, secondary/utility controls (`Open ↗`, `Undo`, `Redo`, `Fit`, `Settings`), telemetry readouts (`Scene`, `Pos`), and unselected buttons.
- **Canary Gold (`--accent` / `--accent-text` / `--accent-soft` / `--accent-border`, `--status-edit`):** Primary CTAs (`▶ Play`, `Save*`, `+ Add`), active tool/view/tab toggles (`Move (W)`, `WYSIWYG`, active sidebar/drawer state), and **Needs Edit / Open for Agent** review verdicts & badges. *(Always use `--accent-text` for text on light/soft backgrounds so Poster Light mode stays WCAG-accessible.)*
- **Emerald Green (`--status-approved`):** **Approved** verdicts, healthy/connected live status dots, passing smoke checks, and transient save/action success messages (`Saved`, `Data reloaded`).
- **Signal Red (`--status-redo`):** **Redo** verdicts, **Stop / Delete / Destructive** actions (`■ Stop`, `Delete`), and errors/failing checks.
- **Blueprint Teal / Cyan (`--accent-cyan` / `--status-rereview`):** **STRICTLY reserved for the Agent / MCP loop and 3D Z-axis:**
  1. **Ready for Re-Verify** (`re-review`) verdicts, badges, and `AgentFixBanner`.
  2. **Agent / MCP Connected** status & MCP connection setup panels.
  3. **External File Changed** (agent-modified file reload) banners.
  4. 3D/2D Z-axis & camera viewport helper overlays (`Game Camera` frustum).
  - **NEVER** use `--accent-cyan` (or hardcoded blue hexes) for generic buttons (`Open ↗`), telemetry/coordinate readouts, onboarding counters, or save confirmation messages.
- **Muted Slate (`--status-deferred`, `--status-unreviewed`):** Deferred, unreviewed, or disabled states.

## 5. Honest Live Controls & Capability Gating
- Never fabricate default `capabilities` in `POST /api/game/live-state` (`studio/server/index.ts`) or `LiveControlsMenu.tsx`. If a game connects with telemetry only (`capabilities: []` or omitted), `LiveControlsMenu` must stay hidden rather than showing unbound buttons.
- Both `LiveControlsMenu` and `dispatchLiveRpcUnified` must gate every live control command against the running game's explicitly advertised `capabilities`. Starter templates (`studio/server/projects.ts`) and bundled examples must only advertise capabilities they actually handle.

## 6. Keep Technical Documentation In Sync (`docs/`)
User-facing technical documentation lives under `docs/` (`docs/README.md`, `getting-started/`, `workspaces/`, `architecture/`, `integrations/`, `reference/`). Keep it permanently synchronized as development continues:

1. **Auto-Generated Reference Docs (`npm run docs:generate`):** Whenever you add, rename, or change anything in `studio/src/shared/capabilities.ts`, `studio/src/tabs/registry.ts`, `studio/server/mcpServer.ts`, or HTTP/SSE routes in `studio/server/index.ts`, run `npm run docs:generate` to refresh `docs/reference/capabilities.md`, `docs/reference/mcp-reference.md`, and `docs/reference/api-routes.md`. `studio/server/docsSync.test.ts` runs inside `npm test` and fails if generated docs are stale, relative links/anchors are broken, or built-in tabs/demos are undocumented.
2. **Narrative Documentation Update Matrix:** When changing behavior, architecture, or user-visible workflows, update the corresponding handbook page in the same commit:
   - **Process launcher, ports, project discovery, cache:** `docs/architecture/system-overview.md`
   - **SSE channels, localhost CORS, live controls, Bevy/Unity bridges:** `docs/architecture/realtime-and-live-bridge.md` & `docs/integrations/engines.md`
   - **Data formats, `data_codec`, `dataFields`, `sceneModel`, `sceneParity`:** `docs/architecture/data-and-parity.md`
   - **Review ledger, asset scanner, captures/video/crops, `ProjectActivityStore`:** `docs/architecture/review-and-capture-engine.md`
   - **Custom tabs `esbuild` runtime, `@mise-maker/sdk` shim, `mcpReadiness`:** `docs/architecture/custom-tabs-runtime.md` & `docs/workspaces/custom-tabs.md`
   - **MCP transport/tools/resources/prompts or anti-drift checks:** `docs/architecture/mcp-and-anti-drift.md` & `docs/integrations/agents.md`
   - **File slots, allowlisted actions, CORS/security boundaries:** `docs/architecture/security-and-boundaries.md`
   - **Core workspaces, Review Queue, or Starter Labs UI/workflows:** `docs/workspaces/core-workspaces.md`, `docs/workspaces/review-queue.md`, or `docs/workspaces/starter-labs.md`
   - **`studio.config.json`, `pipeline.config.json`, ledger, or capture schemas:** `docs/reference/config-and-files.md`
   - **Bundled demos under `examples/`:** `docs/getting-started/mental-model.md` (and `README.md` / `ARCHITECTURE.md`)
3. **Publish-Ready Markdown & `docs/agent/` Isolation:** Write pure GitHub Flavored Markdown with Mermaid diagrams and relative `.md` links so `docs/` renders cleanly on GitHub and stays ready for static-site publishing (VitePress / Starlight). Never place user handbook pages inside `docs/agent/`—that folder is strictly reserved for terse LLM contract docs served over MCP (`mise-maker://docs/<filename>`).
