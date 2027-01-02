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

1. **`mise_status`** — Compact active project summary (tabs, non-zero open counts, bounded git changes, non-empty `sinceCheckIn` & `studioDrift` alerts, live perf brief, custom tabs + MCP readiness, plus `playtestAfterFixes: true` when armed; pass `verbose: true` for full `studio.config.json` & git diff). Check `studioDrift` after major feature work to refresh `data-fields.json`, custom tabs, `assetsIgnore`, and `review_mark_addressed` deliveries.
2. **`review_get_queue`** — Open actionable items from `docs/review_ledger.json` (filterable by section; excludes `re-review` by default; includes `playtestAfterFixes: true` + `playtestGuidance` when the human armed **Playtest after fixes**, and `discussCount` + `discussGuidance` when any open note or capture review carries `intent: "discuss"`—spar in chat and propose options before editing those items).
3. **`review_inspect_capture`** — Enriched `.meta.json` (`git`, `logs_tail`, `world_pos`/`world_pos_3d`, `ui_hits`) + inline 960px annotated overview PNG, baked `#N` cutouts, and attached reference images (pass `includeResolved: true` or `all: true` to expand).
4. **Apply fixes inside the game repo:**
   - Use **`game_data`** (`list`, `read` with optional `select` path or `format: "raw"`, `patch` with `ops[]` for targeted edits, or `write`). Prefer `patch` over `write` so you don't resend entire files (RON still validates through `data_codec`).
   - Check **`pipeline_get_rules`** (defaults to compact `summary` with all sourcing flags & license constraints; pass `section: "visual" | "audio" | "tiers" | "provenance" | "full"` for deeper slices).
   - Check **`performance_inspect`** (`view: "budgets"` returns flagged assets only by default; pass `includeOk: true` or `limit` as needed) and **`simulations_inspect`** for before/after diffs.
5. **Verify:** Run **`run_studio_action`** (`verify`, `linter`, `rescan`, `simulate`, `benchmark`, `capture-views`; pass `fullOutput: true` if capped logs need full output), **`game_control`** (`start`/`restart`/`logs`), or **`capture_snap`** (judgment-based—use when visual proof helps, or when `playtestAfterFixes: true`).
6. **`review_mark_addressed`** — Record fix summaries (+ optional `verifyHint` *"how to verify"* cue) and move items to `re-review` (single item or batch `items[]` up to 25 with `runVerify: true` running once at the end). For chat-requested work outside the queue, **split distinct verifiable changes into separate `items[]` entries** rather than one big general note: route file/entity edits natively (`assets` for `assets/<rel>`, `data_reviews` for `<rel>` or `<rel>::<recordId>`, `level_entity_reviews` for `<sceneId>::<kind>::<id>`, `custom_reviews` for `tabId`+`key`), and log remaining code/VFX/UI/gameplay work as separate atomic `general_notes` deliveries (omitting `key`, passing `note`, `summary`, optional `category`, `scope`/`levelId`, `verifyHint`, `verificationCapture`, `commit`). **Agents can never set `approved`**—human approval stays in Mise Maker.
7. **`asset_groups` & `asset_propose_options`** — List/filter assets (`limit` default 100) or organize virtual groups in `docs/review_ledger.json`; use `asset_propose_options` to pitch 1–12 staged takes in `assets/_staging/`.

---

## 3. Token-Efficient Shaping Conventions

All 16 tool schemas are returned verbatim via `tools/list`. Default responses use compact JSON, omit empty/zero noise, and include an `omitted` map naming the exact parameter that restores trimmed fields:
- `mise_status` → `verbose: true`
- `game_data` (`read`) → `format: "raw"`, `select: "<dot.or[bracket].path>"`
- `pipeline_get_rules` → `section: "visual" | "audio" | "tiers" | "provenance" | "full"`
- `performance_inspect` (`view: "budgets"`) → `includeOk: true`, `limit: <n>`
- `review_inspect_capture` → `includeResolved: true`, `all: true`
- `custom_tabs_inspect` (list) → `includeSdkExports: true`
- `asset_groups` (`list`) → `limit: <n>` (or filter by `group`/`modality`/`status`)
- `run_studio_action` → `fullOutput: true`

---

## 4. Resources & Prompts

- **Resources:**
  - `mise-maker://docs/index` — Compact table of contents (headings, `#slug`s, approx tokens) for all `docs/agent/*.md` guides.
  - `mise-maker://docs/<filename>` or `mise-maker://docs/<filename>#<slug>` — Full contract doc or a single heading slice (e.g. `mise-maker://docs/CUSTOM_TABS.md#recipe-a`).
  - `mise-maker://capabilities`, `mise-maker://project/config`, `mise-maker://project/gdd`, `mise-maker://review/open`, `mise-maker://sdk/custom-tabs`.
  - `mise-maker://custom-tabs/<tabId>` — Auto-registered per `.mise-maker/tabs/*.tsx` file (emits `notifications/resources/list_changed` on save).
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
