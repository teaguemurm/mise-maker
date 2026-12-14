# Per-Game Custom Tabs (`.mise-maker/tabs/`)

Drop game-specific React + TypeScript tabs in `.mise-maker/tabs/<tab-id>.tsx`. Mise Maker compiles them on demand with `esbuild`, hot-reloads them live, and exposes them via MCP (`mise-maker://custom-tabs/<tab-id>`).

## Rules
- Guide & live SDK exports: `mise-maker://sdk/custom-tabs` or section index `mise-maker://docs/index` (local: `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/CUSTOM_TABS.md`, `MCP.md`).
- Import only `'react'` and `'@mise-maker/sdk'`. Prefix shared helpers with `_` (e.g. `_helpers.ts`).
- Export `tabMeta` (with `id`, `label`, `description`, and `tabMeta.mcp`: `{ whenToUse, dataFiles, reviewKeys, suggestedActions, llmGuidance }`) and `export default function Tab(ctx)`.
- Persist feedback via `useCustomReview(tabMeta.id, ctx.ledgerApi)` (`docs/review_ledger.json` → `custom_reviews`).
- Optional computed MCP metrics: add `.mise-maker/tabs/_<tab-id>.mcp.ts` exporting `export async function summarize(ctx)`.
- Verify zero compile/runtime errors and `mcpReadiness.ready === true` via `custom_tabs_inspect`.
