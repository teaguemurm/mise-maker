# Security & Trust Boundaries

Because Mise Maker runs locally on a developer's machine, reads/writes files inside a game repository, spawns build/play commands, and exposes an HTTP + MCP interface to AI coding agents, it enforces explicit **defense-in-depth trust boundaries** at every layer (`studio/server/security.ts`, `studio/server/index.ts`, `studio/server/mcpProtocol.ts`, `studio/server/files.ts`, `studio/server/config.ts`).

---

## 1. Localhost-Only Binding, DNS Rebinding Defense & CSRF / CORS Guards

- **Loopback Binding:** Both the Vite UI (`127.0.0.1:5173`) and the Node sidecar (`127.0.0.1:4174`) bind exclusively to `127.0.0.1`, never `0.0.0.0`.
- **`Host`, `Origin`, and `Sec-Fetch-Site` Validation (`validateLoopbackRequest` in `studio/server/security.ts`):** Every HTTP request to both `/api/*` and `/mcp` must pass three checks before route dispatch:
  1. `Host` must be a loopback host (`127.0.0.1`, `localhost`, or `[::1]` with an optional valid port) — returning `403` otherwise to block **DNS rebinding**.
  2. Any request carrying an `Origin` header must match a loopback HTTP(S) origin (`http(s)://127.0.0.1|localhost|[::1][:port]`) — returning `403` for external websites, `null`, or `file://` origins.
  3. Cross-site mutating requests (and `/mcp`) with `Sec-Fetch-Site: cross-site` and no `Origin` header are rejected (`403`).
- **Simple-Request CSRF Defense & Body Size Caps:**
  - `readJsonBody` (`studio/server/index.ts`) requires `Content-Type: application/json` (or `+json`) whenever a request carries a non-empty body (`415 Unsupported Media Type` for `text/plain` or form-encoded payloads) and enforces a default **2 MiB** cap (with explicit higher caps only on media/archive upload routes, returning `413 Payload Too Large`).
  - `POST /mcp` (`studio/server/mcpProtocol.ts`) enforces `Content-Type: application/json` (`415`), a **4 MiB** body limit (`413`), TTL/LRU session pruning, and returns `404` when an unrecognized/expired `Mcp-Session-Id` is presented.
- **Strict Localhost CORS (Zero Wildcard `*`):** `applyLocalhostCors` reflects only loopback `Origin` headers (never `Access-Control-Allow-Origin: *`) on the browser-game bridge endpoints (`/api/bridge/browser.js`, `/api/config/capture`, `/api/captures/ingest`, `/api/captures/ingest-media`, `/api/perf/ingest`, `/api/game/logs/ingest`, `/api/game/live-state`, `/api/scene/events`, `/api/scene/live-transform`), SSE streams (`/api/ledger/events`, `/api/game/logs/events`, `/api/scene/events`), and `/mcp`.
- **Baseline Response Headers (`applyBaselineSecurityHeaders`):** Every sidecar and MCP response includes `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Frame-Options: SAMEORIGIN`.

---

## 2. Allowlisted File Slots, SVG Sandbox CSP & Symlink Containment

- **Allowlisted File Streaming (`studio/server/files.ts`):** `GET /api/files/:slot/:relPath*` never serves arbitrary filesystem paths. Every request passes through `resolveSafeFile()`:
  1. Rejects null bytes (`\0`) and empty paths (`400`).
  2. Requires `:slot` to be one of **5 hardcoded slots**: `asset`, `raw`, `staging`, `capture`, `preview` (`403` otherwise).
  3. Canonicalizes the slot root with `fs.realpathSync(root)` and verifies lexical and `fs.realpathSync` containment — blocking `../` traversal and symlink escapes (`403`).
  4. Serves allowed MIME types with HTTP `206 Partial Content` `Range` support, `X-Content-Type-Options: nosniff`, and a sandboxed `Content-Security-Policy` (`default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox` for `.svg`, `default-src 'none'; sandbox` for all other files) to prevent stored XSS when opening `.svg` assets directly.
- **Uniform Symlink & Containment Defense (`resolveContainedPath`):** The same lexical + `realpathSync` + existing-ancestor symlink checks are enforced across:
  - `studio.config.json` path fields (`assetsDir`, `dataDir`, `capturesDir`, `ledgerPath`, `stagingDir`, and `codec.bin` in `config.ts` / `gameData.ts`), plus slug sanitization on `project` and `defaultLevel` for cache/preview paths.
  - Per-project MCP/HTTP scoping (`X-Mise-Game-Dir` header or `?gameDir=` query parameter): rejects null bytes (`400`), missing/non-directory paths (`404`/`400`), and directories lacking a valid `studio.config.json`; restricts background-pinned calls to an explicit allowlist (`isBackgroundSafeRoute`) so live process controls and UI-scoped mutations fail closed (`409`).
  - Tuning & schema reads/writes (`gameData.ts`), simulation snapshots (`simulations.ts`), performance snapshots (`perf.ts`), and browser asset uploads (`POST /api/assets/upload`).
  - Capture session IDs (`captures.ts`) and custom tab slugs (`customTabs.ts`), which also enforce strict regex allowlists (`SESSION_ID_RE`, `VALID_TAB_ID_RE`) and reject `..` and reserved directories (`_crops`, `_archive`).
- **In-App Directory Metadata Browser (`POST /api/system/browse-fs`):** Loopback-only, non-CORS endpoint powering the in-app folder/file picker fallback when no native OS picker (`zenity`, `kdialog`, or XDG Desktop Portal `org.freedesktop.portal.FileChooser`) is available. It rejects null bytes (`400`), returns only directory entry metadata (`name`, `path`, `kind`, `size`, `hasStudioConfig` capped at 1,000 entries), and never reads or returns file contents.

---

## 3. Hardcoded Allowlisted Studio Actions (`studio/server/commands.ts`)

Neither the browser UI (`POST /api/actions/run`) nor MCP (`run_studio_action`) can pass arbitrary shell commands or shell strings:
- Only the **9 hardcoded action IDs** registered in `ALLOWLISTED_STUDIO_ACTIONS` (`rescan`, `verify`, `parity-audit`, `linter`, `capture-views`, `rebuild-credits`, `promote-seed`, `simulate`, `benchmark`) are accepted.
- External commands are read exclusively from the repository's own `studio.config.json` (`commands.*`) as argv arrays (`spawn(cmd[0], cmd.slice(1))`)—avoiding shell interpolation.
- Numeric/string parameters (`seeds`, `durationS`, `label`, `candidateRel`, `targetRel`) are validated and clamped inside `commands.ts`.
- Subprocess actions (`verify`, `linter`, `capture-views`, `simulate`, `benchmark`) enforce a 5-minute timeout, 512 KiB tail output cap, and per-`(gameDir, action)` fail-fast concurrency locking (`409 Conflict` if the same action is already running for that project).

---

## 4. Safe Live RPC Prefix Filtering & Loopback SSRF Defense

- **Unified RPC Allowlist (`ALLOWED_LIVE_RPC_PREFIXES` in `studio/server/security.ts`):** Both MCP `game_live_rpc` (`mcpServer.ts`) and HTTP `POST /api/bevy/rpc` (`index.ts`) enforce that the RPC method starts with `mise/`, `bevy/query`, `bevy/get`, or `bevy/list` (`403` otherwise).
- **Capability Gating:** Live control commands are gated against the running game's explicitly advertised `capabilities[]` (never fabricated defaults).
- **Loopback-Only `bevyRemoteUrl` (`validateLoopbackHttpUrl`):** Both `loadStudioContextForDir` (`config.ts`) and `callBevyRemote` (`bevyProxy.ts`) restrict `bevyRemoteUrl` to loopback `http://` / `https://` hosts (`127.0.0.1`, `localhost`, `[::1]`) without embedded credentials, preventing SSRF against LAN or cloud metadata endpoints.

---

## 5. Non-Destructive Attachment & Human-Only Approval

- **Non-Destructive Existing-Project Attachment (`agentDocs.ts`, `projects.ts`):** Attaching an existing game repo never overwrites existing `CLAUDE.md` or `AGENTS.md` files; it writes Mise Maker guidance into `docs/MISE_MAKER.md` and only appends guarded `<!-- mise-maker:start -->` blocks when opted in.
- **Human Quality Gate (`ledger.ts`, `mcpServer.ts`):** Agents can move open review items to `re-review` with `agent_fix` evidence, but **only human UI actions can write `approved`**. Modified approved assets automatically revert to `re-review` via SHA-256 verification.

---

## 6. Redacted Diagnostics & Zero-Telemetry Feedback (`GET /api/diagnostics`)

- **Loopback-Only, Non-CORS Endpoint:** `GET /api/diagnostics` returns only non-sensitive environment metadata (Mise Maker version, OS/arch/Node version, active stack & tab counts, demo slug when inside `examples/`, MCP session count/transport, and game process state/error count). It never returns absolute filesystem paths, usernames, environment variables, or private project names/titles.
- **Explicit User-Triggered Reporting:** Feedback links (`studio/src/shared/feedback.ts`) open an external pre-filled Google Form or GitHub Issue in a new browser tab strictly on explicit user click—Mise Maker performs zero background telemetry or outbound HTTP calls from the sidecar. Stack redaction covers POSIX and Windows (backslash and forward-slash) user paths, and GitHub Issue URLs enforce `MAX_GITHUB_URL_LENGTH` across both bug and feature templates.

## 7. Wave 3 Boundary & Integrity Controls

- **Prototype-Pollution Defense (`assertSafeObjectKey` / `hasOwn`):** All dynamic ledger, narrative layout, and provenance keys reject `__proto__`, `constructor`, `prototype`, empty strings, and NUL bytes, and verify ownership via `Object.prototype.hasOwnProperty.call`.
- **Normalized Cross-Site GET Blocking:** `validateLoopbackRequest` normalizes `req.url` via `new URL(...)` (returning HTTP `400` on malformed URLs) and blocks `Sec-Fetch-Site: cross-site` across all `/mcp` and `/api/*` routes.
- **Symlink Write Containment & Deduplicated Corrupt-JSON Quarantine:** Asset promotion, capture writes/archives, design doc paths, narrative layout, and Unity scaffolding all resolve through `resolveContainedPath(..., { rejectSymlinkLeaf: true })`. `readJsonOrQuarantine` writes a single content-hashed `.corrupt.<sha8>` backup per distinct corrupt payload and rejects root JSON arrays for plain-object files.
- **Subprocess, Archive & ReDoS Guards:** `resolveGitCommitRef` rejects leading `-` flags and passes `--end-of-options`; `assetSeedImport.ts` inspects OS fallback ZIP listings (`tar -tvf` / `unzip -Zl`) for symlinks and cumulative uncompressed size; glob and data-field matchers use linear-time/memoized matching.
- **Static Production UI CSP & Owner-Only Cache Permissions:** Prebuilt `studio/dist/` assets served by `staticUi.ts` enforce `resolveContainedPath` symlink/traversal containment and emit a strict `Content-Security-Policy` on HTML responses; `~/.cache/mise-maker/` and preview temp directories enforce `0700` on POSIX, with `0600` pre-rename permissions on `runtime-*.json`, `decision-settings.json`, and `voice-settings.json`.
