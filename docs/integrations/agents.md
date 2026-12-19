# Coding Agents & Harnesses

Mise Maker is **harness-agnostic**: it works identically with **Claude Code**, **Cursor**, **Codex**, **Antigravity**, or any other MCP-capable or prompt-driven coding agent.

---

## 1. Streamable HTTP MCP *(Recommended — Zero Extra Processes)*

Whenever `npm start` or `mise-maker open` is running, the local MCP server is automatically live at:

```text
http://127.0.0.1:4174/mcp
```

*(Also proxied via Vite at `http://127.0.0.1:5173/mcp`. If an agent opens a game repo while Mise Maker is offline or pointed at another project, it can run `mise-maker open -d --no-open` — or `npm run mise -- -d --no-open` in Node games — to start or switch the Studio sidecar in the background, and `mise-maker stop` / `mise-maker status` to manage it.)*

### Quick Setup Snippets

One-click copy buttons are always available inside the **Quickstart** drawer, **Settings (`,`)**, and the **Create New Game / Attach Existing Project** completion step (`studio/src/shared/mcpSnippets.ts`):

- **Claude Code:**
  ```bash
  claude mcp add --transport http mise-maker http://127.0.0.1:4174/mcp
  ```
- **Cursor (`.cursor/mcp.json`):**
  ```json
  {
    "mcpServers": {
      "mise-maker": {
        "url": "http://127.0.0.1:4174/mcp"
      }
    }
  }
  ```
- **Codex (`~/.codex/config.toml`):**
  ```toml
  [mcp_servers.mise-maker]
  url = "http://127.0.0.1:4174/mcp"
  ```
- **Antigravity:** Point an HTTP MCP entry at `http://127.0.0.1:4174/mcp`.

As soon as the client completes an MCP handshake, Mise Maker's live MCP status indicators (in **Home**, **Review & Notes**, **Review Queue**, **Quickstart**, and **Settings**) transition to cyan **`● Agent Connected`** (backed by `GET /api/mcp/status`).

### Running Multiple Projects in Parallel

You can run separate coding agents on different games against one running Mise Maker sidecar without them fighting over the active UI project:
- **Project-Pinned HTTP MCP:** Toggle **Pin to project** in the MCP connect panel (or append `?gameDir=<encoded-path>` to `http://127.0.0.1:4174/mcp`, or send `X-Mise-Game-Dir`). The session stays scoped to that game's review queue, assets, captures, and data without switching the active Studio tab.
- **Per-Call `gameDir` Override:** `review_get_queue` and `review_mark_addressed` accept an optional `gameDir` parameter and always return `project: { project, title, gameDir }`.
- **Live Controls Stay Active-Project Safe:** `game_control`, `capture_snap`, `game_live_rpc`, and `run_studio_action` reject background-pinned requests (`409`) so an agent in Game B cannot stop or restart Game A while you playtest it—call `mise_switch_project({ gameDir })` first when switching the live game.

---

## 2. Standalone `stdio` MCP Transport (Online Proxy + Offline Fallback)

For harnesses that require a `stdio` command or for working when the Studio UI is closed:

```bash
npm --prefix /path/to/mise-maker run --silent mcp -- --game-dir /path/to/your-game
```

How `studio/server/mcp.ts` behaves at runtime:
- **When Studio Sidecar (`:4174`) is running:** Transparently proxies tool/resource calls to the live sidecar with `X-Mise-Game-Dir` set to `--game-dir`—keeping the session pinned to its own project without hijacking the active Studio UI project—and reports `stdio` activity against that project via `/api/mcp/activity`.
- **When Studio Sidecar is offline:** Falls back to a **read-only disk backend** against `--game-dir`, letting the agent still read `studio.config.json`, `docs/review_ledger.json`, `data/`, `docs/captures/`, `docs/perf/`, `docs/simulations/`, and `docs/agent/*.md`.

---

## 3. Zero-Setup Clipboard Fallback

If you don't want to configure MCP at all:
1. Open **Review & Notes (`Q`)** or the top-right **Review Queue** drawer.
2. Optionally arm **Playtest after fixes**, then click **Copy for Agent**.
3. Mise Maker compiles every open item from `docs/review_ledger.json`—including crop PNG paths, projected world coordinates, asset verdicts, and notes—into a single structured Markdown prompt you can paste into any chat or IDE agent.

---

## 4. What Agents Should Read & Call

For the complete auto-generated catalog of all **16 tools**, **resources**, and **4 workflow prompts** (`process_review_queue`, `author_custom_tab`, `run_design_audit`, `triage_performance`), see the **[Bundled MCP Server Reference](../reference/mcp-reference.md)** and [`docs/agent/MCP.md`](../../docs/agent/MCP.md).

### Token-Efficient Agent Tips

- **Patch instead of rewriting data files:** Use `game_data({ operation: "read", path, select: "enemies[0]" })` to inspect a subtree and `game_data({ operation: "patch", path, ops: [{ path: "enemies[0].hp", value: 45 }] })` for targeted edits (RON files still round-trip through `data_codec`).
- **Batch queue sign-off:** Pass `items: [...]` (up to 25 items) to `review_mark_addressed` with `runVerify: true` so smoke verification runs once after all fixes.
- **Read only the doc slice you need:** Inspect `mise-maker://docs/index` and fetch a single heading via `mise-maker://docs/<FILE>.md#<slug>` (for example, `mise-maker://docs/CUSTOM_TABS.md#recipe-a`).
- **Opt into full payloads on demand:** Trimmed tool responses always include an `omitted` map naming the exact flag (`verbose: true`, `format: "raw"`, `section: "full"`, `includeOk: true`, `includeResolved: true`, `fullOutput: true`) when you need the unfiltered dump.
