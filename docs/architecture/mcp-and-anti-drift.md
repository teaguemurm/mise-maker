# Bundled MCP Server & Anti-Drift Architecture

Mise Maker embeds a **zero-dependency JSON-RPC 2.0 MCP server** directly inside its Node sidecar—no third-party MCP framework, no extra daemon to install, and no drift between Studio features and what coding agents can see.

---

## 1. Dual-Transport MCP Design

```mermaid
flowchart TB
    subgraph Clients["MCP Clients"]
        direction LR
        HTTPClient["HTTP Agent<br/>(Claude Code / Cursor / Codex / Antigravity)"]
        StdioClient["stdio Agent<br/>(npm run mcp -- --game-dir ...)"]
    end

    subgraph Sidecar["Sidecar Process (:4174)"]
        Proto["McpProtocolServer<br/>(mcpProtocol.ts)"]
        Srv["createMiseMcpServer()<br/>(mcpServer.ts)"]
        LiveBE["Live Sidecar Backend<br/>(mcpBackend.ts)"]
        Proto --- Srv --- LiveBE
    end

    subgraph StdioProc["Standalone stdio Process (mcp.ts)"]
        StdioSrv["createMiseMcpServer()"]
        ProxyBE["HTTP Proxy Backend<br/>(when sidecar is online)"]
        OfflineBE["Read-Only Disk Backend<br/>(when sidecar is offline)"]
        StdioSrv --- ProxyBE
        StdioSrv --- OfflineBE
    end

    HTTPClient <-->|"Streamable HTTP<br/>http://127.0.0.1:4174/mcp"| Proto
    StdioClient <-->|"JSON-RPC over stdin/stdout"| StdioSrv
    ProxyBE -.->|"Forwards calls when :4174 responds"| Sidecar
    OfflineBE -.->|"Reads config, ledger, data, captures"| Disk["&lt;game-dir&gt;/"]
```

- **Protocol Layer (`studio/server/mcpProtocol.ts`):** Implements MCP protocol versions `2025-03-26` and `2024-11-05`, session management, Streamable HTTP (`GET`/`POST`/`DELETE /mcp`) + SSE notification broadcast (`notifications/resources/list_changed`), `stdio` newline-delimited JSON-RPC, and live client activity & session token/tool telemetry (`GET /api/mcp/status`, `POST /api/mcp/activity`) powering the cyan **`● Agent Connected`** indicators and session token/top-tool readout across **Home**, **Review & Notes**, **Review Queue**, **Quickstart**, and **Settings**.
- **Tool, Resource & Prompt Layer (`studio/server/mcpServer.ts`, `studio/server/mcpShape.ts`):** Registers **16 curated tools**, **6 static resources** (including `mise-maker://docs/index`), **3 resource templates** (including `#section` doc slicing), **all `docs/agent/*.md` files**, **dynamic per-game `mise-maker://custom-tabs/<id>` resources**, and **4 workflow prompts**. See the auto-generated [MCP Reference](../reference/mcp-reference.md) for exact schemas.
- **Online Proxy + Offline Fallback (`studio/server/mcpBackend.ts`, `studio/server/mcp.ts`):**
  - When `npm start` is running, the sidecar serves `/mcp` directly against live in-memory state (process logs, live telemetry, SSE broadcast).
  - **Concurrent-Safe Per-Project Scoping (`mcpContext.ts`):** Streamable HTTP sessions can pin to a project via `/mcp?gameDir=...` (or `X-Mise-Game-Dir`), `stdio --game-dir` forwards `X-Mise-Game-Dir` on every proxied call instead of silently calling `POST /api/projects/switch`, and `review_get_queue` / `review_mark_addressed` accept an optional per-call `gameDir` override. Background-pinned requests operate on an isolated LRU `LedgerStateCache` and emit `project_queue_updated` SSE events without hijacking the human's active Studio UI project, while live-process calls (`game_control`, `capture_snap`, `game_live_rpc`, `run_studio_action`) return HTTP `409` until the agent explicitly calls `mise_switch_project`.
  - When an agent launches `npm run mcp -- --game-dir /path/to/game` over `stdio` while Studio is closed, it degrades cleanly to a **read-only disk fallback** so agents can still inspect `studio.config.json`, `docs/review_ledger.json`, `data/`, and captures offline.

---

## 2. Multimodal Capture Inspection & Approval Guardrails

Two MCP design choices are critical to agent reliability:
1. **Inline Visual Evidence (`review_inspect_capture`):** Rather than returning only file paths that some agents forget to read, `review_inspect_capture` encodes cropped issue cutouts (`docs/captures/_crops/*.png`) and/or full captures as base64 MCP `image` content blocks right alongside `.meta.json` (`world_pos`, `camera`, `player`, `nearby_entities`, `repro`).
2. **Structural Human-Only Approval (`review_mark_addressed`):** Calling `review_mark_addressed` routes through `POST /api/ledger/agent-addressed`, which writes `agent_fix` and sets `status: "re-review"`. There is no MCP tool or parameter capable of setting `status: "approved"`.

---

## 3. Response Shaping & Token Budgets

All MCP payload shaping lives strictly in the **MCP presentation layer** (`studio/server/mcpServer.ts` + pure helpers in `studio/server/mcpShape.ts`). Sidecar HTTP routes, `McpBackend`, and Studio Web UI payloads remain unchanged.

- **Compact JSON & shallow envelope pruning:** Every MCP JSON tool/resource response is serialized without indentation, drops empty envelope fields (`null`, `""`, `[]`, zero counts), and **never** recursively strips nested `game_data` or review item payloads. `mise_status` likewise omits `sinceCheckIn`, `studioDrift`, and `changeTriage` when clean/off/L0 and emits compact summaries only when actionable (reading cached Decision Triage state read-only with zero live model calls).
- **Bounded defaults with `omitted` hints:** Large responses default to high-signal slices—e.g. `game_data` omits duplicate `rawText` and supports `select`/`patch`, `pipeline_get_rules` defaults to `section: "summary"`, `performance_inspect` (`budgets`) defaults to flagged items sorted critical-first (capped to 50), `asset_groups` (`list`) defaults to `limit: 100`, `review_inspect_capture` defaults to open annotations/crops only (preserving full-resolution screenshots for high-DPI/ultrawide monitors), and `run_studio_action` caps noisy command logs. Every trimmed response includes an `omitted` map pointing to the exact recovery parameter.
- **Batching & section-addressable docs:** `review_mark_addressed` accepts `items[]` (up to 25) with a single post-batch `runVerify`, and `mise-maker://docs/index` + `mise-maker://docs/<file>#<slug>` let agents load only the heading slice they need.
- **Automated token regression suite (`studio/server/mcpTokenBudget.test.ts`):** Runs inside `npm test` across all bundled demos to enforce token ceilings and verify that sourcing guardrails, open review notes, and nested empty game-data fields remain intact.

---

## 4. The Single-Source Anti-Drift System

A recurring pitfall in developer tools is silent drift between the UI, backend API, SDK, MCP server, and documentation. Mise Maker prevents this structurally via [`studio/src/shared/capabilities.ts`](../../studio/src/shared/capabilities.ts) and two automated test suites that run on every `npm test`:

| Drift Guard Suite | What It Verifies Automatically |
| :--- | :--- |
| **`studio/server/mcpSync.test.ts`** | • Every key in `defaultLedger()` matches `LEDGER_ALL_SECTIONS`.<br>• Every `action === '...'` branch in `commands.ts` matches `ALLOWLISTED_STUDIO_ACTIONS`.<br>• Every export on `window.__MISE_MAKER_SDK__` in `studio/src/sdk/index.ts` matches `MISE_MAKER_SDK_EXPORTS`.<br>• Every tab in `TAB_REGISTRY` (`registry.ts`) matches `BUILTIN_TABS_META`.<br>• Core & stack blueprints exist in `docs/agent/*.md`. |
| **`studio/server/docsSync.test.ts`** | • Generated reference docs (`docs/reference/capabilities.md`, `mcp-reference.md`, `api-routes.md`) match `scripts/generate-docs.mts` byte-for-byte.<br>• All relative Markdown links and `#heading` anchors across `README.md`, `ARCHITECTURE.md`, and `docs/**/*.md` resolve.<br>• Every built-in tab in `BUILTIN_TABS_META` and every bundled demo in `examples/` is documented.<br>• `docs/agent/` MCP discovery stays isolated from human handbook directories. |

Any pull request or agent edit that adds a new ledger section, allowlisted action, SDK export, tab, MCP tool, or sidecar HTTP route without updating `capabilities.ts` and running `npm run docs:generate` immediately fails `npm test`.
