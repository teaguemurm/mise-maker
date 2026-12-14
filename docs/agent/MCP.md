# Mise Maker — Local Bundled MCP Server (`mise-maker-mcp`)

Mise Maker ships a zero-dependency **Model Context Protocol (MCP)** server that launches automatically with the web console (`npm start`) and also runs standalone over `stdio` (`npm run mcp`).

It connects **Claude Code**, **Cursor**, **Codex**, **Antigravity**, or any MCP-capable agent directly to your active game studio — eliminating clipboard round-trips while keeping **Copy Review Prompt** available as a zero-setup fallback.

---

## 1. Connecting Your Agent

### Option A: Streamable HTTP *(Auto-Launched with `npm start` — Recommended)*
Whenever Mise Maker is running (`npm start`), MCP Streamable HTTP is already live at:
```
http://127.0.0.1:4174/mcp
```
*(Also proxied at `http://127.0.0.1:5173/mcp` through Vite.)*

- **Claude Code:**
  ```bash
  claude mcp add --transport http mise-maker http://127.0.0.1:4174/mcp
  ```
- **Codex (`~/.codex/config.toml`):**
  ```toml
  [mcp_servers.mise-maker]
  url = "http://127.0.0.1:4174/mcp"
  ```
- **Cursor / Antigravity / generic HTTP MCP config:**
  ```json
  {
    "mcpServers": {
      "mise-maker": {
        "url": "http://127.0.0.1:4174/mcp"
      }
    }
  }
  ```

### Option B: Stdio CLI *(Works Even When Sidecar Is Offline for Read-Only Inspection)*
For clients that prefer `stdio` (`command` + `args`), point at `studio/server/mcp.ts`:
```json
{
  "mcpServers": {
    "mise-maker": {
      "command": "node",
      "args": [
        "--experimental-strip-types",
        "/path/to/mise-maker/studio/server/mcp.ts",
        "--game-dir",
        "/path/to/your-game"
      ]
    }
  }
}
```
- When Mise Maker is running (`127.0.0.1:4174`), `stdio` proxies to the live sidecar so edits, rescans, and captures broadcast live into the browser UI over SSE.
- When the sidecar is offline and `--game-dir` (or `STUDIO_GAME_DIR`) is provided, read-only tools (`mise_status`, `review_get_queue`, `custom_tabs_inspect`, `game_data`, `simulations_inspect`, `performance_inspect`, `pipeline_get_rules`) gracefully fall back to reading disk directly.

---

## 2. Standard Agent Loop (Human Taste Stays the Gate)

1. **`mise_status`** — Confirm the active project, enabled modules, open review counts, live perf/bridge status, and **all per-game custom tabs** (including their `whenToUse` hints).
2. **`review_get_queue`** — Fetch all open actionable items across `docs/review_ledger.json` (filterable by section: `assets`, `captures`, `tuning`, `design`, `simulations`, `narrative`, `perf`, `sprites`, `combat`, `levels`, `custom`, `general`).
3. **`review_inspect_capture`** — For visual/playtest bugs, receive `.meta.json` (`camera`, `viewport`, `world_pos`, `player`, `nearby_entities`) **plus inline PNG images** of cropped cutouts and/or full frames.
4. **Apply fixes inside the game repo:**
   - Use **`game_data`** for schema-validated reads/writes under `data/` (validates Bevy RON through `data_codec`).
   - Check **`pipeline_get_rules`** before sourcing/generating assets so you obey `allow_ai_generation` and local library reuse rules.
   - Check **`performance_inspect`** / **`simulations_inspect`** for before/after diffs.
5. **Verify:** Run **`run_studio_action`** (`linter`, `rescan`, `simulate`, `benchmark`, `capture-views`), **`game_control`** (`start`/`restart`/`logs`), or **`capture_snap`** (with optional saved `camera` pose for visual verification).
6. **`review_mark_addressed`** — Record a concise `summary` (and optional `verificationCapture`). Eligible items (`assets`—including newly written canonical `assets/...` files transitioning `unreviewed` → `re-review`—`capture_reviews` whole-frame or per-`annotationId`, `general_notes`, `level_pins`, `custom_reviews`, and all `*_reviews`) move to `re-review`. **Agents can never set `approved`**—human approval always stays in Mise Maker.
7. **`asset_groups` & `asset_propose_options`** — Use `asset_groups` to list assets (sorted by date/name/type/size with `git_changed` flags) and organize them into virtual groups (`GunSFX`, `Character Models`, `Enemies`) without moving files on disk; use `asset_propose_options` when pitching 1–12 staged takes in `assets/_staging/`.

---

## 3. Tool Reference (16 Focused Tools)

| Group | Tool | Purpose |
|---|---|---|
| **Context** | `mise_status` | Active project, tabs, custom-tab summary, badge counts, git changes, game process & perf brief. |
| **Context** | `mise_switch_project` | List discovered projects or switch the sidecar to a specific `gameDir`. |
| **Review** | `review_get_queue` | Open Agent Queue items from `docs/review_ledger.json` (excludes `re-review` by default and reports `awaiting_human_verification`; pass `include_re_review: true` if needed). |
| **Review** | `review_inspect_capture` | Capture `.meta.json` + inline PNG `image` blocks for crop cutouts and full frames. |
| **Review** | `review_mark_addressed` | Attach `agent_fix` summary + optional verification capture and move items (`assets` including newly added canonical files, `capture_reviews` whole-frame or `annotationId`, `general_notes`, `level_pins`, `custom_reviews`, `*_reviews`) → `re-review` (never `approved`). |
| **Review** | `asset_propose_options` | Stage 1–12 candidate options in `assets/_staging/` (with labels, notes, sources, optional `group` & provenance) for an existing or brand-new asset slot and transition to `re-review` for human selection. |
| **Review** | `asset_groups` | List assets (with modified dates, `git_changed` flags, and groups) or `assign` / `rename` / `ungroup` virtual asset collections (`GunSFX`, `Character Models`, `Enemies`) in `docs/review_ledger.json`. |
| **Runtime** | `game_control` | `start \| stop \| restart \| status \| logs` on the managed game process (supports `level` & `stream` filters, including `stream="browser"` for forwarded web-game runtime/asset errors). |
| **Runtime** | `capture_snap` | Live verification screenshot (optional target `camera` pose) returned inline as PNG. |
| **Runtime** | `game_live_rpc` | Scoped proxy for `mise/*` and `bevy/query\|get\|list` live runtime RPCs. |
| **Runtime** | `run_studio_action` | Allowlisted studio actions (`rescan`, `linter`, `simulate`, `benchmark`, `capture-views`, `promote-seed`, `rebuild-credits`, `verify`, `parity-audit`). |
| **Data & Perf** | `game_data` | List, read, or write `data/**/*.{json,ron,toml,yaml}` (with RON codec validation). |
| **Data & Perf** | `simulations_inspect` | List/read `docs/simulations/*.json` or diff two runs before/after tuning. |
| **Data & Perf** | `performance_inspect` | Inspect `docs/perf/*.json` runs (summary/phases/zones/hitches/alerts), before/after diffs, live telemetry buffer, asset/VRAM budgets, and process RSS/CPU. |
| **Custom Tabs** | `custom_tabs_inspect` | Inspect `.mise-maker/tabs/*.tsx`, `esbuild` compile errors, browser runtime errors, `mcpReadiness` score, `custom_reviews`, and optional `_<id>.mcp.ts` computed summaries. |
| **Pipeline** | `pipeline_get_rules` | Read `pipeline.config.json`, `assets/provenance.json`, and `docs/local_asset_inventory.json` summary. |

---

## 4. Resources & Prompts

- **Resources:**
  - `mise-maker://capabilities` — Live single-source capability manifest.
  - `mise-maker://project/config` — Active `studio.config.json` + `pipeline.config.json`.
  - `mise-maker://project/gdd` — Active `docs/GAME_DESIGN.md`.
  - `mise-maker://review/open` — Compact open review queue JSON.
  - `mise-maker://sdk/custom-tabs` — `CUSTOM_TABS.md` + exact live `@mise-maker/sdk` export list.
  - `mise-maker://docs/<filename>` — Any contract doc in `docs/agent/*.md`.
  - `mise-maker://custom-tabs/<tabId>` — **Auto-registered per `.mise-maker/tabs/*.tsx` file** (emits `notifications/resources/list_changed` on file save!).
- **Prompts:** `process_review_queue`, `author_custom_tab`, `run_design_audit`, `triage_performance`.

---

## 5. Custom Tab MCP Evaluation Contract

Whenever creating or updating a per-game custom tab in `<game-dir>/.mise-maker/tabs/<slug>.tsx`:
1. Populate `tabMeta.mcp`:
   ```ts
   export const tabMeta = {
     id: 'deck-curve',
     label: 'Deck Curve',
     description: 'Card cost curve & power-per-energy outlier analyzer.',
     mcp: {
       whenToUse: 'Use when balancing card costs, auditing outliers, or resolving Deck Curve feedback.',
       dataFiles: ['cards.json'],
       reviewKeys: 'Card IDs in custom_reviews["deck-curve"].',
       suggestedActions: ['simulate', 'linter'],
       llmGuidance: 'Avoid cards exceeding 1.35x average power/cost without a clear downside.',
     },
   };
   ```
2. Optionally add a pure-TS computed summary companion at `.mise-maker/tabs/_<slug>.mcp.ts` exporting `export async function summarize(ctx) { ... }` (receiving `{ gameDir, dataDir, tabId, listDataFiles, readData, customReviews, ledger }`) so LLMs can query computed domain metrics directly via MCP.
3. Always call `custom_tabs_inspect({ tabId: "<slug>", includeSummary: true })` to verify zero compile/runtime errors and `mcpReadiness.ready === true`.
