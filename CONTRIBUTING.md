# Contributing to Mise Maker

Thank you for your interest in contributing to **Mise Maker**! This repository contains the reusable, game-agnostic local Studio UI, sidecar API, bundled MCP server, and five reference micro-games under `examples/`.

---

## Prerequisites & Local Setup

- **Node.js ≥ 22.6** (uses built-in TypeScript stripping via `--experimental-strip-types` and `node:test`)

```bash
git clone https://github.com/teaguemurm/mise-maker.git
cd mise-maker
npm run setup
npm start
```

- Studio UI: `http://127.0.0.1:5173`
- Sidecar API: `http://127.0.0.1:4174`
- Bundled MCP endpoint: `http://127.0.0.1:4174/mcp`

---

## Core Architectural Rules

Contributors (human and AI coding agents alike — see also [AGENTS.md](AGENTS.md)) must maintain four repository invariants:

1. **Single Source of Truth (`studio/src/shared/capabilities.ts`):**
   - Any new review ledger section, allowlisted action, `@mise-maker/sdk` export, or built-in tab must be registered in `studio/src/shared/capabilities.ts` so the Web UI, Sidecar API, Custom Tabs shim, and MCP server stay permanently in sync.
   - Enforced automatically by `studio/server/mcpSync.test.ts`.
2. **Keep Generated Reference Docs Synchronized:**
   - Whenever you change capabilities, MCP tools/resources/prompts, or HTTP/SSE routes, run `npm run docs:generate` and update the relevant narrative pages in `docs/`.
   - Enforced automatically by `studio/server/docsSync.test.ts` (`npm run docs:check`).
3. **Two-Repo Boundary & Demo Parity:**
   - Keep `mise-maker` game-agnostic. Do not add game-specific logic or assets outside the bundled reference demos under `examples/`.
   - Demo fixtures under `examples/` must keep static world layout data-driven (`data/`) and store real playable assets under `assets/` with provenance (`assets/provenance.json` + `assets/CREDITS.md`).
4. **Semantic UI Color Tokens & Honest Live Capabilities:**
   - Use semantic tokens from `studio/src/design/tokens.css` (supporting both Matte Slate dark and Poster Light themes). Reserve Blueprint Teal (`--accent-cyan`) strictly for the Agent/MCP loop and 3D Z-axis overlays.
   - Never fabricate default game capabilities in live-state endpoints or controls; gate every live command against explicitly advertised game capabilities.

---

## Verification Before Opening a Pull Request

Run the core verification suite locally:

```bash
npm run docs:check
npm test
npm run typecheck
npm run build
```

For UI, routing, or workflow changes, also run the real-browser Playwright E2E suite (isolated ports `4274`/`5273`, never mutates `examples/`):

```bash
npm run e2e:install   # one-time Chromium download
npm run test:e2e
```

---

## Pull Requests & Licensing

- Keep pull requests focused and include a short summary of what changed and how you verified it.
- Never commit personal filesystem paths, API keys, or local `.env` files.
- By contributing to Mise Maker, you agree that your contributions will be licensed under the **[Apache License, Version 2.0](LICENSE)**.
