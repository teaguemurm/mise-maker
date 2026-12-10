# Director's Console — Repository Contributor & Agent Rules

This file governs edits inside the **`director-console` tool repository** itself (for game-repo rules, see `docs/agent/WORKFLOW.md`).

## 1. Keep the Bundled MCP Server Permanently In Sync (Anti-Drift Rule)
`studio/src/shared/capabilities.ts` is the **single source of truth** shared by the Web UI, Sidecar API, Custom Tab `@director/sdk` shim, and bundled MCP server (`studio/server/mcpServer.ts`).

Whenever you add, rename, or remove a capability in Director's Console:
1. **New Review Ledger Section (`ReviewLedger` / `studio/server/ledger.ts`):** Register it in `LEDGER_SIMPLE_SECTIONS` or `LEDGER_ALL_SECTIONS` in `studio/src/shared/capabilities.ts` so `buildOpenReviewQueue`, `markLedgerItemAddressed`, and MCP `review_get_queue` / `review_mark_addressed` expose it automatically.
2. **New Allowlisted Action (`studio/server/commands.ts`):** Register it in `ALLOWLISTED_STUDIO_ACTIONS` in `studio/src/shared/capabilities.ts` so MCP `run_studio_action` automatically exposes it.
3. **New `@director/sdk` Export (`studio/src/sdk/index.ts`):** Add it to `DIRECTOR_SDK_EXPORTS` in `studio/src/shared/capabilities.ts` so `customTabs.ts`'s esbuild shim and MCP `director://sdk/custom-tabs` stay identical.
4. **New Built-In Tab (`studio/src/tabs/registry.ts`):** Add it to `BUILTIN_TABS_META` in `studio/src/shared/capabilities.ts` (note: built-in tabs are feature-frozen after Performance — prefer per-game `.director/tabs/*.tsx` recipes).
5. **New Agent Contract Doc (`docs/agent/*.md`):** Automatically served via `director://docs/<filename>` by MCP — reference it in `agentDocs.ts` if new/attached games should know about it.
6. **Always run `npm test && npm run typecheck && npm run build`.** `studio/server/mcpSync.test.ts` enforces items 1–5 automatically and will fail if the MCP drifts.

## 2. Two-Repo Boundary
Never commit game-specific assets or game logic into `director-console` outside the three small zero-dependency demo fixtures under `examples/`.
