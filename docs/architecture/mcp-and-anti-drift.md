# Bundled MCP Server & Anti-Drift Architecture

Mise Maker embeds a **zero-dependency JSON-RPC 2.0 MCP server** directly inside its Node sidecar—no third-party MCP framework, no extra daemon to install, and no drift between Studio features and what coding agents can see.

---

## 1. Dual-Transport MCP Design

```mermaid
flowchart LR
    subgraph Clients["MCP Clients"]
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
    OfflineBE -.->|"Reads config, ledger, data, captures"| Disk["<game-dir>/"]
```

- **Protocol Layer (`studio/server/mcpProtocol.ts`):** Implements MCP protocol versions `2025-03-26` and `2024-11-05`, session management, Streamable HTTP (`GET`/`POST`/`DELETE /mcp`) + SSE notification broadcast (`notifications/resources/list_changed`), `stdio` newline-delimited JSON-RPC, and live client activity telemetry (`GET /api/mcp/status`, `POST /api/mcp/activity`) powering the cyan **`● Agent Connected`** top-bar indicator.
- **Tool, Resource & Prompt Layer (`studio/server/mcpServer.ts`):** Registers **14 curated tools**, **5 static resources**, **2 resource templates**, **all `docs/agent/*.md` files**, **dynamic per-game `mise-maker://custom-tabs/<id>` resources**, and **4 workflow prompts**. See the auto-generated [MCP Reference](../reference/mcp-reference.md) for exact schemas.
- **Online Proxy + Offline Fallback (`studio/server/mcpBackend.ts`, `studio/server/mcp.ts`):**
  - When `npm start` is running, the sidecar serves `/mcp` directly against live in-memory state (process logs, live telemetry, SSE broadcast).
  - When an agent launches `npm run mcp -- --game-dir /path/to/game` over `stdio`, it checks if the live sidecar is reachable and proxies calls to it; if the Studio is closed, it degrades cleanly to a **read-only disk fallback** so agents can still inspect `studio.config.json`, `docs/review_ledger.json`, `data/`, and captures offline.

---

## 2. Multimodal Capture Inspection & Approval Guardrails

Two MCP design choices are critical to agent reliability:
1. **Inline Visual Evidence (`review_inspect_capture`):** Rather than returning only file paths that some agents forget to read, `review_inspect_capture` encodes cropped issue cutouts (`docs/captures/_crops/*.png`) and/or full captures as base64 MCP `image` content blocks right alongside `.meta.json` (`world_pos`, `camera`, `player`, `nearby_entities`, `repro`).
2. **Structural Human-Only Approval (`review_mark_addressed`):** Calling `review_mark_addressed` routes through `POST /api/ledger/agent-addressed`, which writes `agent_fix` and sets `status: "re-review"`. There is no MCP tool or parameter capable of setting `status: "approved"`.

---

## 3. The Single-Source Anti-Drift System

A recurring pitfall in developer tools is silent drift between the UI, backend API, SDK, MCP server, and documentation. Mise Maker prevents this structurally via [`studio/src/shared/capabilities.ts`](../../studio/src/shared/capabilities.ts) and two automated test suites that run on every `npm test`:

| Drift Guard Suite | What It Verifies Automatically |
| :--- | :--- |
| **`studio/server/mcpSync.test.ts`** | • Every key in `defaultLedger()` matches `LEDGER_ALL_SECTIONS`.<br>• Every `action === '...'` branch in `commands.ts` matches `ALLOWLISTED_STUDIO_ACTIONS`.<br>• Every export on `window.__MISE_MAKER_SDK__` in `studio/src/sdk/index.ts` matches `MISE_MAKER_SDK_EXPORTS`.<br>• Every tab in `TAB_REGISTRY` (`registry.ts`) matches `BUILTIN_TABS_META`.<br>• Core & stack blueprints exist in `docs/agent/*.md`. |
| **`studio/server/docsSync.test.ts`** | • Generated reference docs (`docs/reference/capabilities.md`, `mcp-reference.md`, `api-routes.md`) match `scripts/generate-docs.mts` byte-for-byte.<br>• All relative Markdown links and `#heading` anchors across `README.md`, `ARCHITECTURE.md`, and `docs/**/*.md` resolve.<br>• Every built-in tab in `BUILTIN_TABS_META` and every bundled demo in `examples/` is documented.<br>• `docs/agent/` MCP discovery stays isolated from human handbook directories. |

Any pull request or agent edit that adds a new ledger section, allowlisted action, SDK export, tab, MCP tool, or sidecar HTTP route without updating `capabilities.ts` and running `npm run docs:generate` immediately fails `npm test`.
