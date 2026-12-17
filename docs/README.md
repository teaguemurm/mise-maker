# Mise Maker — Technical Documentation

Welcome to the in-depth technical documentation for **Mise Maker**, a local, harness-agnostic, AI-extensible game studio companion for agent-native game development.

This handbook explains **what Mise Maker does** (every workspace, workflow, and integration) and **how it does it** (process architecture, live protocols, data/parity engines, review ledger persistence, custom-tab compilation, MCP server, and security boundaries).

> **Looking for LLM / Coding-Agent contract prompts?** Machine-oriented agent specs live separately under [`docs/agent/`](agent/WORKFLOW.md) and are served verbatim over MCP via `mise-maker://docs/<filename>`.

---

## Documentation Map

### 1. Getting Started
- **[Mental Model & Core Loop](getting-started/mental-model.md)** — The Two-Repo Boundary, the Human ↔ Agent closed loop, why agents can never self-approve verdicts, and the 6 bundled demos feature map.
- **[Setup & Daily Workflows](getting-started/setup-and-workflows.md)** — Installation, ports, zero-project Welcome Launcher boot, creating/attaching projects, and closed-loop MCP vs. clipboard workflows.

### 2. Practical Tutorials
- **[Practical Tutorials Index](tutorials/README.md)** — Short, hands-on 8–10 minute guides organized by user action, impact, and optional **Under the hood** technical deep dives:
  - **[1. Your First Closed-Loop Fix](tutorials/01-first-closed-loop-fix.md)** (`sunstone-keep` — playtest captures, drag-crop projection, and human sign-off)
  - **[2. Live 3D Scene Editing & Spatial Pins](tutorials/02-live-3d-scene-and-pins.md)** (`sunstone-keep` — `W`/`E`/`R` live SSE transforms, non-destructive saves, and 3D pins)
  - **[3. Asset Triage, Options & Safe Overrides](tutorials/03-asset-triage-options-and-overrides.md)** (`cinder-hop` — Option Contact Sheet, **Replace File…** + **Undo**, and SHA-256 re-review)
  - **[4. Build a Custom Tab with Agent Discovery](tutorials/04-custom-tabs-with-agent-discovery.md)** (`hexbound` — `.mise-maker/tabs/*.tsx`, hot-reload, and `_<slug>.mcp.ts`)
  - **[5. Attach an Existing Game Incrementally](tutorials/05-attach-existing-game.md)** (Your repo — 3-tier adoption from zero-code attach to live bridge)

### 3. Workspaces
- **[Workspaces Overview](workspaces/README.md)** — The 3-layer workspace system (Core Workspaces, Optional Starter Labs, Custom Tabs), shared UI primitives, keyboard grammar, and semantic color system.
- **[Core Workspaces](workspaces/core-workspaces.md)** — Deep dive into **Home**, **Review & Notes**, **Assets**, **Tuning** (+ Data Fields), **World & Scene**, **Captures** (images + video clips), **Performance**, and **Settings**.
- **[Human ↔ Agent Review Queue](workspaces/review-queue.md)** — The dual-column Review Queue drawer, verdict lifecycle, `agent_fix` summaries, verification captures, and smoke-check gating.
- **[Optional Starter Labs](workspaces/starter-labs.md)** — **Design Audit**, **Balance & Curves**, **Simulations**, **Narrative Graph**, **2D Sprite Lab**, and **Action & Feel Lab**.
- **[Per-Game Custom Tabs](workspaces/custom-tabs.md)** — Building game-specific tools in `.mise-maker/tabs/*.tsx` with `@mise-maker/sdk`, `tabMeta.mcp`, and `_<id>.mcp.ts` summary companions.

### 4. Under the Hood
- **[System Overview & Process Topology](architecture/system-overview.md)** — Vite UI (`5173`), Node Sidecar (`4174`), detached POSIX game process manager, toolchain preflight, and zero-project launcher state.
- **[Real-Time Sync & Live Engine Bridge](architecture/realtime-and-live-bridge.md)** — All 8 SSE channels, localhost CORS ingest, honest capability-gated Live Controls, live scene sync, Bevy Remote (`bevy_remote`), and Unity Editor bridge.
- **[Data Formats, Scene Model & Parity Engine](architecture/data-and-parity.md)** — Schema-agnostic JSON/TOML/YAML editing, Rust `data_codec` RON delegation, `dataFields` smart widgets, unified 2D/3D `sceneModel`, and `sceneParity` static auditing.
- **[Review Ledger, Asset Scanner & Capture Projection](architecture/review-and-capture-engine.md)** — Atomic `review_ledger.json` writes, SHA-256 auto `re-review`, capture sessions/crops/video markers, screen-to-world coordinate projection, and `ProjectActivityStore`.
- **[Custom Tabs Runtime & Compiler](architecture/custom-tabs-runtime.md)** — On-demand `esbuild` bundling, `@mise-maker/sdk` externalization shim, SSE hot-reload, `CustomTabBoundary` runtime error reporting, and MCP readiness evaluation.
- **[Bundled MCP Server & Anti-Drift Architecture](architecture/mcp-and-anti-drift.md)** — Zero-dependency JSON-RPC 2.0 MCP server (Streamable HTTP + `stdio` offline fallback), multimodal inline crops, and `capabilities.ts` anti-drift enforcement.
- **[Security & Trust Boundaries](architecture/security-and-boundaries.md)** — Allowlisted file slots, path-traversal defense, hardcoded allowlisted actions, localhost CORS rules, and the human-only approval gate.

### 5. Integrations
- **[Game Engines & Stacks](integrations/engines.md)** — Integration comparison matrix and hook points for **Phaser 3**, **Three.js**, **MonoGame**, **Bevy**, **Unity**, and custom engines.
- **[Coding Agents & Harnesses](integrations/agents.md)** — Connecting **Claude Code**, **Cursor**, **Codex**, and **Antigravity** over Streamable HTTP MCP, `stdio`, or zero-setup clipboard prompts.

### 6. Technical Reference
- **[Capabilities & Single-Source Registry](reference/capabilities.md)** *(auto-generated)* — Built-in tabs, all 16 ledger sections, allowlisted actions, and `@mise-maker/sdk` exports.
- **[Bundled MCP Server Reference](reference/mcp-reference.md)** *(auto-generated)* — All 16 MCP tools with input schemas, resources, resource templates, and workflow prompts.
- **[Sidecar HTTP & SSE API Reference](reference/api-routes.md)** *(auto-generated)* — Complete catalog of all sidecar HTTP endpoints, SSE streams, and localhost CORS routes.
- **[Configuration & On-Disk File Contracts](reference/config-and-files.md)** — Field-by-field schemas for `studio.config.json`, `pipeline.config.json`, `docs/review_ledger.json`, `docs/captures/*.meta.json`, `docs/perf/*.json`, `assets/provenance.json`, and `~/.cache/mise-maker/`.

---

## Quick Routing Table

| If you want to understand… | Start here |
| :--- | :--- |
| How to try core features hands-on in 8–10 minutes | [Practical Tutorials](tutorials/README.md) |
| How Mise stays out of my game's runtime dependencies | [Mental Model](getting-started/mental-model.md) |
| How playtest screenshots map to exact game world coordinates | [Review & Capture Engine](architecture/review-and-capture-engine.md) |
| Why World & Scene edits update a running game in real time | [Real-Time Sync & Live Engine Bridge](architecture/realtime-and-live-bridge.md) |
| How coding agents read visual crops and mark bugs addressed | [Bundled MCP Server & Anti-Drift](architecture/mcp-and-anti-drift.md) |
| How `.mise-maker/tabs/*.tsx` compile and hot-reload without restarting | [Custom Tabs Runtime](architecture/custom-tabs-runtime.md) |
| Every HTTP route, MCP tool parameter, and `studio.config.json` field | [Reference](reference/capabilities.md) |

---

## Keeping These Docs Accurate

Reference files under `docs/reference/` (`capabilities.md`, `mcp-reference.md`, `api-routes.md`) are generated automatically from live source code via:

```bash
npm run docs:generate
npm run docs:check
```

`studio/server/docsSync.test.ts` runs inside `npm test` to enforce that generated references are never stale, all relative Markdown links and anchors resolve, and every built-in workspace and bundled demo remains documented.
