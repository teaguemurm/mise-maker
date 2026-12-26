# System Overview & Process Topology

Mise Maker is built as a **100% Node.js (≥ 22.6)** local web application paired with an embedded HTTP/SSE/MCP sidecar. There is no native desktop shell, no database daemon, and no mandatory Python runtime—all persistent state lives as human-readable files inside the target game repository and `~/.cache/mise-maker/`.

---

## Process & Port Topology

When you run `npm start`, [`studio/server/dev-runner.ts`](../../studio/server/dev-runner.ts) verifies the Node version, checks port availability (gracefully detecting an already-running healthy Mise sidecar via `GET /api/health`), and spawns two coordinated local child processes:

```mermaid
flowchart TB
    Runner["dev-runner.ts (npm start)"]
    Runner --> UI["Vite Dev Server<br/>127.0.0.1:5173 (VITE_PORT)<br/>React 19 + Three.js"]
    Runner --> Sidecar["Node Sidecar (--watch-path)<br/>127.0.0.1:4174 (STUDIO_API_PORT)<br/>studio/server/index.ts"]

    Browser["Developer Browser"] <-->|"UI + /api/* & /mcp proxy"| UI
    UI <-->|"HTTP + SSE proxy"| Sidecar

    Agent["Coding Agent<br/>(Claude Code / Cursor / Codex / Antigravity)"] <-->|"Streamable HTTP /mcp<br/>or stdio proxy (npm run mcp)"| Sidecar

    Sidecar <-->|"POSIX spawn (gameProcess.ts)<br/>CORS POST/SSE · bevy_remote (:15702)"| Game["Running Game Process<br/>(Phaser / Three / MonoGame / Bevy / Unity)"]

    Sidecar <-->|"Atomic file I/O & fs.watch"| Repo["&lt;game-dir&gt;/<br/>studio.config.json · data/ · assets/ · docs/"]
    Sidecar <-->|"projects.json & activity/*.json"| Cache["~/.cache/mise-maker/"]
```

### Key Runtime Characteristics

1. **Zero-Build Server Execution, Static Production UI & Ordered Startup:** Both `dev-runner.ts` and `index.ts` execute TypeScript directly via Node 22.6+'s `--experimental-strip-types`. When launched via `mise-maker` / `mise-maker open` and a fresh `studio/dist/` production build exists (and neither `--dev` nor a separate `--ui-port` was requested), the sidecar serves the built SPA directly on `http://127.0.0.1:4174/` via [`studio/server/staticUi.ts`](../../studio/server/staticUi.ts) with zero Vite child process or `--watch` supervisor. When developing Mise Maker (`npm run dev`, `mise-maker open --dev`, or before `npm run build`), `dev-runner.ts` runs `--watch-path=server --watch-path=src/shared` on macOS/Windows, waits for `GET /api/health` on the sidecar before spawning Vite on `5173`, and converts upstream proxy disconnect errors into structured `503` JSON responses.
2. **Customizable Ports:** Set `STUDIO_API_PORT` (default `4174`) and `VITE_PORT` (default `5173`) to run isolated instances—for example, Playwright E2E tests run on `4274` / `5273` so they never collide with a live studio session.
3. **Zero-Project Launcher Boot (`ctx = null`):** If no active game is resolved at startup (or `--launcher` / `MISE_MAKER_LAUNCHER_MODE=1` is passed), the sidecar boots cleanly with `ctx = null`. Project-independent endpoints (`/api/health`, `/api/mcp/status`, `/api/capabilities`, `/api/system/*`, `/api/projects/*`) remain live so the UI renders the **Welcome Launcher** and can create, attach, or switch projects at runtime without restarting the server.
4. **Dynamic Project Switching (`POST /api/projects/switch`):** Switching projects tears down old file watchers (`fs.watch` on captures, perf, simulations, design, custom tabs), stops any managed game process, rebinds `ResolvedStudioContext` (`studio/server/config.ts`), updates `lastGameDir` in `~/.cache/mise-maker/projects.json`, and broadcasts `notifications/resources/list_changed` to connected MCP clients.

---

## Managed Game Process (`studio/server/gameProcess.ts`)

Clicking **▶ Play** (`POST /api/game/start`) or calling MCP `game_control({ action: "start" })` runs `studio.config.json` → `commands.play` inside a **detached POSIX process group** (`detached: true` on macOS/Linux):

- **Clean Tree Teardown:** Stopping (`POST /api/game/stop`) or restarting sends `SIGTERM` (and escalates to `SIGKILL` if needed) to the entire process group (`-pid`) so child processes like Vite dev servers, `cargo run` game binaries, or `dotnet run` apps never linger as orphans.
- **500-Line Timestamped Ring Buffer:** Captures `stdout`, `stderr`, `system` lifecycle events, and forwarded web-game `browser` errors (`POST /api/game/logs/ingest`) with monotonic cursor IDs (`since`) and severity levels (`info` / `warn` / `error`).
- **Toolchain Preflight (`studio/server/toolchains.ts`):** Before launching, `GET /api/game/preflight` probes installed toolchains (`node`, `dotnet`, `cargo`, `godot`, Unity Editor) and checks if project dependencies need opt-in installation (`POST /api/game/setup` / `POST /api/game/install`).

---

## Local Cache Layout (`~/.cache/mise-maker/`)

Controlled by `MISE_MAKER_CACHE` (default `~/.cache/mise-maker/`, created with owner-only `0700` permissions on POSIX):
- `install.json` — Local `toolRoot` & `nodeBin` pointer written by `npm run setup`, `npm start`, and the `mise-maker` CLI so `.mise-maker/launch.mjs` works from any game repo without committing machine-specific paths.
- `runtime-<apiPort>.json` — Active Studio runner PID, child process-group PIDs (`sidecarPid`, `uiPid`), ports, mode (`detached` vs. foreground), and log path tracked by `dev-runner.ts` so `mise-maker status`, `mise-maker stop`, and `mise-maker restart` tear down the runner, `--watch` sidecar, and Vite UI cleanly without orphaning port `5173`.
- `projects.json` — Known project paths, `lastGameDir`, and user-hidden project directories.
- `activity/<sha256-16>.json` — Per-project `ProjectActivityStore` feed (up to 80 coalesced events + `lastSeenAt` cursor for the **Home** workspace).
- `studio.log` (or `studio-<apiPort>.log` for non-default ports) — Background stdout/stderr log written when `mise-maker open -d` launches Studio detached (viewable via `mise-maker logs`).
