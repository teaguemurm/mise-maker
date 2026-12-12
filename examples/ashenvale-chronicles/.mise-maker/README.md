# Per-Game Custom Tabs (`.mise-maker/tabs/`)

Drop game-specific React + TypeScript studio tabs in `.mise-maker/tabs/<tab-id>.tsx`.
Mise Maker watches this folder, compiles each tab on demand with `esbuild`, hot-reloads it live into the studio, and automatically exposes it to connected LLMs via MCP (`mise-maker://custom-tabs/<tab-id>`).

## Authoring & MCP Discovery Rules
- Full SDK & template guide: MCP resource `mise-maker://sdk/custom-tabs` (or local `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/CUSTOM_TABS.md`)
- Bundled MCP server guide: MCP resource `mise-maker://docs/MCP.md` (or local `/Users/teaguemm/Documents/Programming/mise-maker/docs/agent/MCP.md`)
- Export `export const tabMeta = { id, label, description, mcp: { whenToUse, dataFiles, reviewKeys, suggestedActions, llmGuidance } }` and `export default function Tab(ctx)`.
- Always populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`) whenever creating or updating a tab so the MCP server knows when to offer this tab to future LLM sessions.
- Import React from `'react'` and Studio primitives/hooks (`SplitInspector`, `CanvasStage`, `VerdictPanel`, `useGameData`, `useCustomReview`, `assetUrl`) from `'@mise-maker/sdk'`.
- Prefix shared helper modules with `_` (e.g. `_helpers.ts`) so they are bundled without appearing as standalone tabs.
- Optional computed MCP metrics: add `.mise-maker/tabs/_<tab-id>.mcp.ts` exporting `export async function summarize(ctx)` if the tab computes domain outliers, curves, or health metrics that an LLM should inspect directly.
- Feedback written via `useCustomReview(tabMeta.id, ctx.ledgerApi)` automatically persists in `docs/review_ledger.json` (`custom_reviews`), surfaces in MCP (`review_get_queue`), and appears in **Copy Review Prompt**.
- After creating or editing a tab, verify zero compile/runtime errors and `mcpReadiness.ready === true` via the MCP tool `custom_tabs_inspect` (or `GET http://127.0.0.1:4174/api/custom-tabs`).
