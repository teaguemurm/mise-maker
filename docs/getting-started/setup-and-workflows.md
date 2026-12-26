# Setup & Daily Workflows

This guide covers installing Mise Maker, how it discovers and launches game projects, and the two primary human ↔ agent workflows.

---

## 1. Prerequisites & First Launch

**Prerequisite:** Node.js **≥ 22.6** (used for built-in TypeScript stripping via `--experimental-strip-types` and the native `node:test` runner — zero Python or mandatory plugin dependencies).

```bash
git clone https://github.com/teaguemurm/mise-maker.git
cd mise-maker
npm run setup
npm start
```

`npm start` launches `studio/server/dev-runner.ts`, which spawns two coordinated local services:

| Service | Default URL | Role |
| :--- | :--- | :--- |
| **Web Studio UI (Vite)** | `http://127.0.0.1:5173` | React 19 UI; proxies `/api/*` and `/mcp` to the sidecar. |
| **Local Sidecar API** | `http://127.0.0.1:4174` | Node HTTP/SSE server managing files, ledger, captures, live bridge, and game process. |
| **Bundled MCP Server (HTTP)** | `http://127.0.0.1:4174/mcp` | Auto-mounted Streamable HTTP MCP endpoint (also reachable at `5173/mcp`). |

### Targeting a Specific Project at Startup

Mise Maker resolves the active game directory in strict priority order (`studio/server/config.ts` → `tryResolveGameDir`):

1. **Launcher override:** `--launcher` flag or `MISE_MAKER_LAUNCHER_MODE=1` forces zero-project **Welcome Launcher** boot (`ctx = null`).
2. **Explicit CLI / env target:** `--game-dir /path/to/game` or `STUDIO_GAME_DIR=/path/to/game`.
3. **Last active project:** `lastGameDir` persisted in `~/.cache/mise-maker/projects.json` (skipping any directories in `hidden`, and skipping bundled demos under `examples/` when `hideDemos` is enabled).
4. **First sibling auto-discovery:** Scans parent directory (`../`) for the first sibling folder containing `studio.config.json`.
5. **Zero-project boot:** If none exist, the sidecar boots cleanly with `ctx = null` and opens the **Welcome Launcher**, where you can launch any bundled demo, create a new game, or attach an existing repo.

```bash
# From inside any game repo (runs attached in the foreground; press Ctrl+C to stop,
# or pass -d / --detach for background startup and --no-open for headless agents):
mise-maker open
mise-maker open -d --no-open
mise-maker status
mise-maker logs -f
mise-maker stop
mise-maker restart

# Or in Node/JS games (uses .mise-maker/launch.mjs without hardcoded paths):
npm run mise
npm run mise -- -d --no-open
npm run mise -- stop

# Or launch directly from the mise-maker repo:
npm --prefix studio run dev -- --game-dir /path/to/your-game
# or via environment variable
STUDIO_GAME_DIR=/path/to/your-game npm start

# Standalone stdio MCP transport (for agents that prefer stdio)
npm run mcp -- --game-dir /path/to/your-game
```

---

## 2. Creating vs. Attaching a Game

### Create New Game (`POST /api/projects/create`)
From the **Welcome Launcher** or **Project Switcher**, pick a stack (**TypeScript + Phaser**, **TypeScript + Three.js**, **C# + MonoGame**, **Rust + Bevy**, **Unity**, **Godot 4**, or **Custom**), optionally copy starter asset `.zip` archives or folders into the new project, and toggle **Visuals** and **Audio** sourcing independently (Open-Source/CC0, Paid Packs, AI Generation — written to `pipeline.config.json`, including `sourcing.by_modality.{visual,audio}` when they differ). Mise Maker scaffolds:
- `studio.config.json` & `pipeline.config.json`
- `AGENTS.md`, `CLAUDE.md`, and `.mise-maker/README.md` (via `studio/server/agentDocs.ts`)
- Starter `data/`, `assets/`, and runnable game template
- A tailored **Kickoff Prompt** for your coding agent

### Attach Existing Project (`POST /api/projects/attach`)
Point at any existing game repository. Mise Maker inspects the directory (`POST /api/projects/inspect`) to auto-detect engine, assets, and data folders **non-destructively**:
- Never overwrites existing `CLAUDE.md` or `AGENTS.md` files (appends only a guarded `<!-- mise-maker:start --> ... <!-- mise-maker:end -->` pointer if opted in).
- Writes `studio.config.json`, `pipeline.config.json`, and `docs/MISE_MAKER.md`.
- Generates a tiered **Integration Prompt** explaining how to wire optional hooks (captures, live telemetry, World & Scene parity) incrementally.

---

## 3. Daily Workflows

### Workflow A — Closed-Loop MCP Iteration *(Recommended)*

Best for day-to-day development with **Claude Code**, **Cursor**, **Codex**, or **Antigravity**:

1. **Connect MCP once:** Copy a one-click config from the **Quickstart** drawer, **Settings (`,`)**, or the **Create / Attach Project** handoff screen — for example:
   ```bash
   claude mcp add --transport http mise-maker http://127.0.0.1:4174/mcp
   ```
   The live MCP status indicator in **Home**, **Review & Notes**, **Review Queue**, **Quickstart**, and **Settings** flips to cyan **Agent Connected** as soon as the agent handshakes.
2. **Playtest & triage:** Click **▶ Play** in the top bar (or **Open in Unity ↗** for Unity projects). While playing, press `\` (silent capture) or `F10` (pause + capture) for a UI-included screenshot — click **Inspect →** on the **"Capture saved"** popup to drag-crop bugs in **Captures**, adjust entities or drop spatial pins in **World & Scene**, tune values in **Tuning**, mark assets in **Assets** (`A`/`E`/`R`/`D`), or add general notes in **Review & Notes (`Q`)**.
3. **Hand off with one sentence:** Optionally arm **Playtest after fixes** in **Review & Notes (`Q`)** (or the top-bar **Review Queue** drawer), then tell your coding agent:
   > *"Check Mise Maker for open review items and fix them."*
4. **Agent closes the loop over MCP:**
   - Calls `mise_status` and `review_get_queue` to read all open items (including `playtestAfterFixes` when armed).
   - Calls `review_inspect_capture` to view cropped PNGs inline with `.meta.json` world coordinates and nearby entities.
   - Checks `game_control({ action: "logs" })` for runtime or forwarded browser errors.
   - Edits game code or `data/` files (using `game_data` when validated RON writes are needed).
   - Runs `run_studio_action({ action: "verify" })` (smoke check + parity audit) and optionally `capture_snap` for a post-fix screenshot.
   - Calls `review_mark_addressed` with a concise fix summary, transitioning each item to **`re-review`**.
5. **Re-verify & sign off:** Studio updates live over SSE with a cyan **`N to verify`** badge on **Review & Notes (`Q`)** and the top-bar **Review Queue**. Review the fix summary (and Before/After capture comparison) in **Review & Notes**, **Review Queue**, or **Home**, then click **Approve** or **Reply** (`Reply & Send Back` with context, or `Send back without note`). You can also leave threaded **`Comment`** notes on any open item in **Agent Review**.

### Workflow B — Zero-Setup Clipboard Prompt Fallback

Prefer not to configure MCP? Mise Maker compiles the exact same structured review queue into a ready-to-paste Markdown prompt:

1. Leave feedback across **Review & Notes (`Q`)**, **Captures**, **Assets**, **Tuning**, **World & Scene**, **Performance**, or custom tabs.
2. Open **Review & Notes (`Q`)** or the top-right **Review Queue** drawer, optionally arm **Playtest after fixes**, and click **Copy for Agent**.
3. Paste into any coding agent or chat UI. Mise Maker includes every open crop path, world coordinate, verdict, and note from `docs/review_ledger.json`.
4. After the agent applies fixes, run **Verify** / playtest and mark items **Approved**.

---

## 4. Testing & Verifying Mise Maker Itself

When contributing to the `mise-maker` repository itself:

```bash
# Unit tests, MCP tests, anti-drift guards (mcpSync + docsSync), and Tier 1 process E2E
npm test

# TypeScript check + production Vite build
npm run typecheck && npm run build

# Regenerate / check auto-generated reference docs
npm run docs:generate && npm run docs:check

# Tier 2 real Chromium Playwright E2E (isolated ports 4274/5273, never mutates examples/)
npm run test:e2e
```

---

## Next Steps

- Ready to try the features hands-on in 8–10 minutes? Start with **[Practical Tutorials](../tutorials/README.md)**.
