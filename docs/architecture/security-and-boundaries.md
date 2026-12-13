# Security & Trust Boundaries

Because Mise Maker runs locally on a developer's machine, reads/writes files inside a game repository, spawns build/play commands, and exposes an HTTP + MCP interface to AI coding agents, it enforces explicit **defense-in-depth trust boundaries** at every layer.

---

## 1. Localhost-Only Binding & CORS Allowlist

- **Loopback Binding:** Both the Vite UI (`127.0.0.1:5173`) and the Node sidecar (`127.0.0.1:4174`) bind exclusively to `127.0.0.1`, never `0.0.0.0`.
- **Strict Localhost CORS (`applyLocalhostCors` in `studio/server/index.ts`):** Only requests whose `Origin` is a loopback address (`localhost` / `127.0.0.1`) receive CORS headers, and **only** on the 7 browser-game bridge endpoints (`/api/captures/ingest`, `/api/captures/ingest-media`, `/api/perf/ingest`, `/api/game/logs/ingest`, `/api/game/live-state`, `/api/scene/events`, `/api/scene/live-transform`). Arbitrary external websites cannot call project-switching, file-reading, ledger-writing, or action-running endpoints.

---

## 2. Allowlisted File Slots & Path-Traversal Defense (`studio/server/files.ts`)

`GET /api/files/:slot/:relPath*` never serves arbitrary filesystem paths. Every request passes through `resolveSafeFile()`:

1. Rejects null bytes (`\0`) and empty paths (`400`).
2. Requires `:slot` to be one of **5 hardcoded slots**: `asset`, `raw`, `staging`, `capture`, `preview` (`403` otherwise).
3. Canonicalizes the slot root with `fs.realpathSync(root)` and resolves the target path against it.
4. Verifies `candidate === resolvedRoot || candidate.startsWith(resolvedRoot + path.sep)`—blocking `../` traversal and symlink escapes (`403`).
5. Serves allowed MIME types with full HTTP `206 Partial Content` `Range` support for instant audio/video scrubbing.

Capture session IDs (`captures.ts`) and custom tab slugs (`customTabs.ts`) enforce strict regex allowlists (`SESSION_ID_RE`, `VALID_TAB_ID_RE`) and reject `..` and reserved directories (`_crops`, `_archive`).

---

## 3. Hardcoded Allowlisted Studio Actions (`studio/server/commands.ts`)

Neither the browser UI (`POST /api/actions/run`) nor MCP (`run_studio_action`) can pass arbitrary shell commands or shell strings:
- Only the **9 hardcoded action IDs** registered in `ALLOWLISTED_STUDIO_ACTIONS` (`rescan`, `verify`, `parity-audit`, `linter`, `capture-views`, `rebuild-credits`, `promote-seed`, `simulate`, `benchmark`) are accepted.
- External commands are read exclusively from the repository's own `studio.config.json` (`commands.*`) as argv arrays (`spawn(cmd[0], cmd.slice(1))`)—avoiding shell interpolation.
- Numeric/string parameters (`seeds`, `durationS`, `label`, `candidateRel`, `targetRel`) are validated and clamped inside `commands.ts`.

---

## 4. Safe Live RPC Prefix Filtering (`studio/server/mcpServer.ts`)

When an agent calls MCP `game_live_rpc`, `mcpServer.ts` enforces:
1. The method name must match `ALLOWED_LIVE_RPC_PREFIXES`: `mise/`, `bevy/query`, `bevy/get`, or `bevy/list`.
2. For live controls, the command is gated against the running game's explicitly advertised `capabilities[]` (never fabricated defaults).

---

## 5. Non-Destructive Attachment & Human-Only Approval

- **Non-Destructive Existing-Project Attachment (`agentDocs.ts`, `projects.ts`):** Attaching an existing game repo never overwrites existing `CLAUDE.md` or `AGENTS.md` files; it writes Mise Maker guidance into `docs/MISE_MAKER.md` and only appends guarded `<!-- mise-maker:start -->` blocks when opted in.
- **Human Quality Gate (`ledger.ts`, `mcpServer.ts`):** Agents can move open review items to `re-review` with `agent_fix` evidence, but **only human UI actions can write `approved`**. Modified approved assets automatically revert to `re-review` via SHA-256 verification.
