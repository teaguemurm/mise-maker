# Custom Tabs Runtime & Compiler

Mise Maker allows any game repository to extend the Studio UI with arbitrary React + TypeScript workspaces under `<game-dir>/.mise-maker/tabs/*.tsx`—with **zero build configuration or `node_modules` inside the game repo**. This page explains how [`studio/server/customTabs.ts`](../../studio/server/customTabs.ts) compiles, serves, hot-reloads, isolates, and exposes custom tabs to coding agents.

---

## End-to-End Compilation & Hot-Reload Pipeline

```mermaid
flowchart TB
    File["&lt;game-dir&gt;/.mise-maker/tabs/deck-curve.tsx"] --> Watch["fs.watch + mtimeMs cache"]
    Watch --> Parse["Static AST/source scan:<br/>tabMeta.mcp, useGameData(),<br/>useCustomReview()"]
    Watch --> Build["esbuild on-demand bundle<br/>(externalize react & @mise-maker/sdk)"]
    Build -->|"ESM module"| Serve["GET /api/custom-tabs/deck-curve.js"]
    Serve -->|"Dynamic import()"| Boundary["Browser: CustomTabBoundary<br/>reads window.__MISE_MAKER_SDK__"]
    Boundary -->|"On runtime throw"| ErrApi["POST /api/custom-tabs/runtime-error"]
    ErrApi --> Mcp["MCP custom_tabs_inspect()<br/>(1-turn agent self-healing)"]
    Watch -->|"SSE /api/custom-tabs/events"| Boundary
    Watch -->|"notifications/resources/list_changed"| Mcp
```

---

## 1. File Discovery & Naming Rules

`customTabs.ts` scans `<game-dir>/.mise-maker/tabs/`:
- Accepts `.tsx`, `.ts`, `.jsx`, and `.js` files.
- Ignores dotfiles, `.d.ts`, `*.test.*`, and underscore-prefixed files (`_helper.ts`, `_<slug>.mcp.ts`).
- Derives the default slug from the filename (`VALID_TAB_ID_RE`: lowercase alphanumeric + `-`/`_`, max 48 chars) or uses `tabMeta.id` when exported.
- Caches compiled JavaScript in memory keyed by canonical file path + `mtimeMs`, recompiling only when the file changes.

---

## 2. On-Demand `esbuild` Bundling & the `@mise-maker/sdk` Shim

Custom tabs live in a separate repository from `mise-maker` and should not duplicate React or Studio UI bundles. Instead:
1. At Studio startup, [`studio/src/sdk/index.ts`](../../studio/src/sdk/index.ts) registers `React`, `jsxRuntime`, and every symbol listed in `MISE_MAKER_SDK_EXPORTS` onto `window.__MISE_MAKER_SDK__`.
2. When `customTabs.ts` invokes `esbuild`, an inline virtual plugin intercepts imports of `react`, `react/jsx-runtime`, and `@mise-maker/sdk` and rewrites them into destructured reads from `window.__MISE_MAKER_SDK__`, generated dynamically from `MISE_MAKER_SDK_EXPORTS` in [`studio/src/shared/capabilities.ts`](../../studio/src/shared/capabilities.ts).
3. `studio/server/mcpSync.test.ts` asserts that `window.__MISE_MAKER_SDK__` in `sdk/index.ts` and `MISE_MAKER_SDK_EXPORTS` in `capabilities.ts` remain 100% identical—so the esbuild shim, browser runtime, and MCP `mise-maker://sdk/custom-tabs` doc can never drift.
4. The compiled ESM bundle is served at `GET /api/custom-tabs/:id.js` and loaded dynamically in the browser.

---

## 3. Error Isolation & 1-Turn Agent Self-Healing

Custom tabs can fail in two places:
- **Compile-time errors (`esbuild`):** Captured in the tab manifest returned by `GET /api/custom-tabs` and MCP `custom_tabs_inspect`.
- **Runtime React errors:** Every custom tab renders inside `CustomTabBoundary` wrapped with `CustomTabLedgerContext.Provider` (so `useCustomReview(tabId)` resolves `ledgerApi` automatically even when the second argument is omitted). If the component throws, the boundary catches it cleanly (never crashing the rest of Mise Maker), shows a **Copy Error for Agent** card, and posts the stack/message (up to 4 KB) to `POST /api/custom-tabs/runtime-error`. Both `POST` and `DELETE /api/custom-tabs/runtime-error/:id` broadcast on `/api/custom-tabs/events` so a quiet Signal Red dot appears on the left rail tab and a neutral left-ruled callout surfaces on **Home** until the tab is fixed and hot-reloaded.

Because `custom_tabs_inspect` returns both compile errors and browser runtime errors, an agent authoring a custom tab can verify and self-heal broken tabs in a single turn.

---

## 4. `mcpReadiness` & `_<slug>.mcp.ts` Summary Companions

To ensure future agent sessions automatically discover and use custom tabs:
- **Static Inference:** Even if a tab omits `tabMeta.mcp`, `customTabs.ts` scans the source for `useGameData("...")` paths (`inferredDataFiles`) and `useCustomReview(...)` calls.
- **`mcpReadiness` Checklist:** Evaluates whether the tab has zero compile/runtime errors, declares `tabMeta.mcp.whenToUse`, declares or infers `dataFiles`, wires `useCustomReview`, and provides a `_<slug>.mcp.ts` companion where helpful.
- **esbuild Import Containment:** Both browser tab compilation and companion summaries use `createContainmentPlugin`, allowing only `react` / `@mise-maker/sdk` bare specifiers in browser tabs (`node:*` allowed in companions) and verifying every relative/absolute import via `resolveContainedPath(gameDir, ..., { rejectSymlinkLeaf: true })`.
- **Computed Summaries (`GET /api/custom-tabs/:id/mcp-summary`):** When `<game-dir>/.mise-maker/tabs/_<id>.mcp.ts` exists and exports `summarize(ctx)`, the sidecar bundles it on demand and executes it inside a short-lived `worker_threads` `Worker` (passing precomputed synchronous `listDataFiles()` and RPC-bridging async `readData(rel)`). Workers are forcefully terminated on completion or after the 5-second timeout, preventing permanent V8 ESM module leaks and event-loop freezes. Results are returned inside `custom_tabs_inspect({ includeSummary: true })` and `mise-maker://custom-tabs/<id>`.
