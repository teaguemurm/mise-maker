# Security Policy

## Local-First Security Model

Mise Maker is designed as a **local developer workstation companion** — it runs an HTTP/SSE sidecar, an MCP server, and a managed game process launcher on your machine. Its core security boundaries are documented in detail in [docs/architecture/security-and-boundaries.md](docs/architecture/security-and-boundaries.md):

- **Loopback-Only Binding:** Both the Vite UI (`127.0.0.1:5173`) and the Node sidecar (`127.0.0.1:4174`, including `/mcp`) bind strictly to `127.0.0.1`, never `0.0.0.0`.
- **Strict Localhost CORS:** Cross-origin headers are only emitted for loopback origins (`localhost` / `127.0.0.1`) and exclusively on the 7 browser-game bridge routes (`/api/captures/ingest`, `/api/captures/ingest-media`, `/api/perf/ingest`, `/api/game/logs/ingest`, `/api/game/live-state`, `/api/scene/events`, `/api/scene/live-transform`). Project-switching, ledger-writing, file-reading, and action endpoints do not allow cross-origin calls.
- **Allowlisted File Slots & Path Confinement:** File serving and writes resolve canonical real paths (`fs.realpathSync`) strictly inside allowlisted project roots and reject `..` traversal or symlink escapes.
- **Allowlisted Actions Only:** `POST /api/commands/:action` and MCP `run_studio_action` execute only hardcoded action IDs configured in `studio.config.json` — never arbitrary shell strings from request bodies.
- **Human Quality Gate Integrity:** Coding agents connected via MCP can move items to `re-review` (`review_mark_addressed`), but are strictly prevented from self-approving human verdicts.

> [!NOTE]
> Because `studio.config.json` defines commands (`commands.play`, `commands.linter`, `commands.verify`, etc.) that Mise Maker executes when you click **Play** or run actions, only open game repositories you trust — the same trust model as opening a project in an IDE or running `npm run dev`.

---

## Reporting a Vulnerability

If you discover a security vulnerability (such as path traversal, CORS bypass, arbitrary command injection, or unintended exposure beyond loopback), **please do not open a public GitHub issue**.

Instead:
1. Report it privately using **GitHub Security Advisories** (`Security` → `Advisories` → `Report a vulnerability` on [teaguemurm/mise-maker](https://github.com/teaguemurm/mise-maker/security/advisories)).
2. Include a clear description of the issue, affected file paths/endpoints, reproduction steps, and any suggested mitigation.

We will acknowledge reports promptly and coordinate a fix before public disclosure.
