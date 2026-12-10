import fs from 'node:fs';
import path from 'node:path';
import type { NewGameEngine } from '../src/shared/types.ts';

const POINTER_START = '<!-- director-console:start -->';
const POINTER_END = '<!-- director-console:end -->';

export interface AgentDocsOptions {
  title: string;
  genre: string;
  engine: NewGameEngine;
  dataFormat: 'ron' | 'json';
  assetsDir: string;
  dataDir: string;
  toolRoot: string;
  localLibraryPath?: string;
  appendHarnessPointers?: boolean;
}

function stackGuideFilename(engine: NewGameEngine): string | null {
  if (engine === 'phaser') return 'STACK_PHASER.md';
  if (engine === 'bevy') return 'STACK_BEVY.md';
  return null;
}

function writeFileIfMissing(filePath: string, content: string): boolean {
  if (fs.existsSync(filePath)) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
  return true;
}

function buildDirectorReadme(toolRoot: string): string {
  const customTabsDoc = path.join(toolRoot, 'docs', 'agent', 'CUSTOM_TABS.md');
  const mcpDoc = path.join(toolRoot, 'docs', 'agent', 'MCP.md');
  return [
    '# Per-Game Custom Tabs (`.director/tabs/`)',
    '',
    'Drop game-specific React + TypeScript studio tabs in `.director/tabs/<tab-id>.tsx`.',
    'Director\'s Console watches this folder, compiles each tab on demand with `esbuild`, hot-reloads it live into the studio, and automatically exposes it to connected LLMs via MCP (`director://custom-tabs/<tab-id>`).',
    '',
    '## Authoring & MCP Discovery Rules',
    `- Full SDK & template guide: \`${customTabsDoc}\``,
    `- Bundled MCP server guide: \`${mcpDoc}\``,
    '- Export `export const tabMeta = { id, label, description, mcp: { whenToUse, dataFiles, reviewKeys, suggestedActions, llmGuidance } }` and `export default function Tab(ctx)`.',
    '- Always populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`) whenever creating or updating a tab so the MCP server knows when to offer this tab to future LLM sessions.',
    '- Import React from `\'react\'` and Studio primitives/hooks (`SplitInspector`, `CanvasStage`, `VerdictPanel`, `useGameData`, `useCustomReview`, `assetUrl`) from `\'@director/sdk\'`.',
    '- Prefix shared helper modules with `_` (e.g. `_helpers.ts`) so they are bundled without appearing as standalone tabs.',
    '- Optional computed MCP metrics: add `.director/tabs/_<tab-id>.mcp.ts` exporting `export async function summarize(ctx)` if the tab computes domain outliers, curves, or health metrics that an LLM should inspect directly.',
    '- Feedback written via `useCustomReview(tabMeta.id, ctx.ledgerApi)` automatically persists in `docs/review_ledger.json` (`custom_reviews`), surfaces in MCP (`review_get_queue`), and appears in **Copy Review Prompt**.',
    '- After creating or editing a tab, verify zero compile/runtime errors and `mcpReadiness.ready === true` via the MCP tool `custom_tabs_inspect` (or `GET http://127.0.0.1:4174/api/custom-tabs`).',
    '',
  ].join('\n');
}

function buildNewProjectAgentsMd(opts: AgentDocsOptions): string {
  const workflowDoc = path.join(opts.toolRoot, 'docs', 'agent', 'WORKFLOW.md');
  const mcpDoc = path.join(opts.toolRoot, 'docs', 'agent', 'MCP.md');
  const assetPipelineDoc = path.join(opts.toolRoot, 'docs', 'agent', 'ASSET_PIPELINE.md');
  const customTabsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'CUSTOM_TABS.md');
  const designAuditDoc = path.join(opts.toolRoot, 'docs', 'agent', 'DESIGN_AUDIT.md');
  const simulationsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'SIMULATIONS.md');
  const performanceDoc = path.join(opts.toolRoot, 'docs', 'agent', 'PERFORMANCE.md');
  const actionFeelDoc = path.join(opts.toolRoot, 'docs', 'agent', 'ACTION_FEEL.md');
  const narrativeDoc = path.join(opts.toolRoot, 'docs', 'agent', 'NARRATIVE.md');
  const worldGridDoc = path.join(opts.toolRoot, 'docs', 'agent', 'WORLD_GRID.md');
  const stackFile = stackGuideFilename(opts.engine);
  const stackDoc = stackFile ? path.join(opts.toolRoot, 'docs', 'agent', stackFile) : null;

  const lines: string[] = [
    `# ${opts.title} — Agent Guide`,
    '',
    'This game repository is paired with **Director\'s Console** (a harness-agnostic local studio for review, tuning, playtest captures, and custom game tools).',
    '',
    '## Key Files & Contracts',
    '- `studio.config.json` — project paths, active tabs, capture hotkeys, and `play` / `linter` commands.',
    '- `pipeline.config.json` — asset sourcing rules, visual/audio style presets, and review tiers.',
    '- `docs/GAME_DESIGN.md` — living design doc (core loop, controls, readability, current milestone).',
    '- `docs/review_ledger.json` — unified review queue across assets, tuning, captures, and custom tabs.',
    `- \`${opts.assetsDir}/\` — game assets (replace revised files in place so SHA-256 tracking works).`,
    `- \`${opts.dataDir}/\` — declarative \`${opts.dataFormat.toUpperCase()}\` data edited live in Director's Console.`,
    '- `docs/captures/` — playtest screenshots (`*.png`), optional `*.meta.json`, and issue crops (`_crops/*.png`).',
    '- `.director/tabs/*.tsx` — per-game custom Director\'s Console tabs hot-reloaded by the studio.',
  ];

  if (opts.localLibraryPath?.trim()) {
    lines.push(
      `- **Local Asset Library:** \`${opts.localLibraryPath.trim()}\` (cataloged in \`docs/local_asset_inventory.json\` — reuse matching assets here before sourcing externally).`
    );
  }

  lines.push(
    '',
    '## Using Director\'s Console MCP (Preferred When Connected)',
    'Director\'s Console launches a local MCP server automatically with the web console (`http://127.0.0.1:4174/mcp`, or via `stdio` with `npm run mcp`). When connected:',
    '- Start sessions with `director_status` to check the active project, open review counts, live perf/bridge status, and per-game custom tabs.',
    '- Pull open human feedback via `review_get_queue`, inspect cropped playtest captures + world metadata via `review_inspect_capture`, inspect frame budgets via `performance_inspect`, and validate `data/` edits via `game_data`.',
    '- After verifying fixes (`run_studio_action`, `game_control`, or `capture_snap`), call `review_mark_addressed` with a concise fix summary. **Never attempt to approve human verdicts**—approval stays strictly with the human.',
    '- If MCP is not connected, fall back cleanly to reading `docs/review_ledger.json` and pasted **Copy Review Prompt** instructions.',
    '',
    '## Working Rules',
    '1. **Keep edits inside this game repo.** Never modify `director-console` core files for game-specific UI—create custom tabs in `.director/tabs/*.tsx` instead.',
    '2. **Evaluate MCP discoverability on every custom tab.** Whenever you create or modify `.director/tabs/<slug>.tsx`, populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `reviewKeys`, `suggestedActions`, `llmGuidance`), optionally add `.director/tabs/_<slug>.mcp.ts` (`summarize(ctx)`) for computed domain metrics, and verify zero errors + `mcpReadiness.ready === true` via `custom_tabs_inspect`.',
    '3. **Respect `pipeline.config.json`.** Only use enabled asset sourcing channels and track external pack licenses in `assets/provenance.json` / `assets/CREDITS.md`.',
    '4. **Feedback-for-Agent semantics.** Treat all notes in `docs/review_ledger.json` as engineering/art direction for you—never paste negative critique verbatim into generation prompts.',
    '5. **Inspect captures visually.** When processing `capture_reviews`, visually inspect both `docs/captures/<rel>` and any crop cutouts in `docs/captures/_crops/*.png` (directly via `review_inspect_capture` when MCP is connected), using attached world/camera metadata to pinpoint the issue.',
    '6. **Verify before handoff.** Run the configured `commands.linter` (tests/typecheck) and ensure `commands.play` launches cleanly.',
    '',
    '## Reference Guides (in Director\'s Console)',
    `- Workflow & Ledger Contract: \`${workflowDoc}\``,
    `- Local Bundled MCP Server Contract: \`${mcpDoc}\``,
    `- Bring-Your-Own Asset Pipeline Contract: \`${assetPipelineDoc}\``,
    `- Custom Tab Authoring Kit (\`@director/sdk\` & \`tabMeta.mcp\`): \`${customTabsDoc}\``,
    `- Performance Profiler & Asset Budgets Contract: \`${performanceDoc}\``,
    `- Optional Design Self-Analysis Contract: \`${designAuditDoc}\``,
    `- Optional Lab Contracts: \`${simulationsDoc}\`, \`${actionFeelDoc}\`, \`${narrativeDoc}\`, \`${worldGridDoc}\``,
  );

  if (stackDoc) {
    lines.push(`- Flagship Stack Blueprint (\`${opts.engine}\`): \`${stackDoc}\``);
  }

  lines.push('');
  return lines.join('\n');
}

function buildAttachGuideMd(opts: AgentDocsOptions): string {
  const workflowDoc = path.join(opts.toolRoot, 'docs', 'agent', 'WORKFLOW.md');
  const mcpDoc = path.join(opts.toolRoot, 'docs', 'agent', 'MCP.md');
  const assetPipelineDoc = path.join(opts.toolRoot, 'docs', 'agent', 'ASSET_PIPELINE.md');
  const existingDoc = path.join(opts.toolRoot, 'docs', 'agent', 'EXISTING_PROJECT.md');
  const customTabsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'CUSTOM_TABS.md');
  const designAuditDoc = path.join(opts.toolRoot, 'docs', 'agent', 'DESIGN_AUDIT.md');
  const simulationsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'SIMULATIONS.md');
  const performanceDoc = path.join(opts.toolRoot, 'docs', 'agent', 'PERFORMANCE.md');
  const actionFeelDoc = path.join(opts.toolRoot, 'docs', 'agent', 'ACTION_FEEL.md');
  const narrativeDoc = path.join(opts.toolRoot, 'docs', 'agent', 'NARRATIVE.md');
  const worldGridDoc = path.join(opts.toolRoot, 'docs', 'agent', 'WORLD_GRID.md');
  const stackFile = stackGuideFilename(opts.engine);
  const stackDoc = stackFile ? path.join(opts.toolRoot, 'docs', 'agent', stackFile) : null;

  const lines: string[] = [
    `# ${opts.title} — Director's Console Integration`,
    '',
    'This existing repository is connected to **Director\'s Console** via `studio.config.json` and `pipeline.config.json`.',
    '',
    '## Active Paths',
    `- **Assets Directory:** \`${opts.assetsDir}/\``,
    `- **Data / Tuning Directory:** \`${opts.dataDir}/\``,
    '- **Playtest Captures:** `docs/captures/` (PNG + optional `.meta.json` + `_crops/*.png`)',
    '- **Unified Review Ledger:** `docs/review_ledger.json`',
    '- **Per-Game Custom Studio Tabs:** `.director/tabs/*.tsx`',
  ];

  if (opts.localLibraryPath?.trim()) {
    lines.push(
      `- **Local Asset Library:** \`${opts.localLibraryPath.trim()}\` (inventory in \`docs/local_asset_inventory.json\`)`
    );
  }

  lines.push(
    '',
    '## Integration & MCP Rules',
    '- Do **not** rewrite existing game architecture to fit a rigid template; add thin, non-invasive bindings.',
    '- If connected to Director\'s Console MCP (`http://127.0.0.1:4174/mcp` or `stdio`), use `director_status`, `review_get_queue`, `review_inspect_capture`, `custom_tabs_inspect`, `performance_inspect`, and `review_mark_addressed` directly (never self-approving human verdicts).',
    '- Start with Tier 1 bindings (verify `commands.play` & `commands.linter`, wire the `\\` / `F10` playtest capture hotkey).',
    '- Propose 1–2 high-leverage custom tabs in `.director/tabs/*.tsx` tailored to this game\'s real data files. Populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`) and optionally add `_<slug>.mcp.ts` (`summarize(ctx)`) + verify via `custom_tabs_inspect` so MCP automatically offers them to future sessions.',
    '- Treat all notes in `docs/review_ledger.json` as **Feedback for Agent** and visually inspect capture screenshots/crops when resolving `capture_reviews`.',
    '',
    '## Reference Guides (in Director\'s Console)',
    `- Existing Project Integration Guide: \`${existingDoc}\``,
    `- Workflow & Ledger Contract: \`${workflowDoc}\``,
    `- Local Bundled MCP Server Contract: \`${mcpDoc}\``,
    `- Bring-Your-Own Asset Pipeline Contract: \`${assetPipelineDoc}\``,
    `- Custom Tab Authoring Kit (\`@director/sdk\` & \`tabMeta.mcp\`): \`${customTabsDoc}\``,
    `- Performance Profiler & Asset Budgets Contract: \`${performanceDoc}\``,
    `- Optional Design Self-Analysis Contract: \`${designAuditDoc}\``,
    `- Optional Lab Contracts: \`${simulationsDoc}\`, \`${actionFeelDoc}\`, \`${narrativeDoc}\`, \`${worldGridDoc}\``,
  );

  if (stackDoc) {
    lines.push(`- Flagship Stack Blueprint (\`${opts.engine}\`): \`${stackDoc}\``);
  }

  lines.push('');
  return lines.join('\n');
}

function appendPointerBlockIdempotent(filePath: string, blockBody: string): 'created' | 'appended' | 'unchanged' {
  const fullBlock = `${POINTER_START}\n${blockBody.trim()}\n${POINTER_END}\n`;
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, fullBlock, 'utf-8');
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf-8');
  if (existing.includes(POINTER_START) && existing.includes(POINTER_END)) {
    return 'unchanged';
  }
  const separator = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  fs.writeFileSync(filePath, `${existing}${separator}${fullBlock}`, 'utf-8');
  return 'appended';
}

export function writeNewProjectAgentDocs(gameDir: string, opts: AgentDocsOptions): string[] {
  const created: string[] = [];

  if (writeFileIfMissing(path.join(gameDir, 'AGENTS.md'), buildNewProjectAgentsMd(opts))) {
    created.push('AGENTS.md');
  }

  const claudeShim = [
    '# Claude Code Instructions',
    '',
    'See @AGENTS.md for the full project architecture, Director\'s Console workflow, and custom tab rules.',
    '',
  ].join('\n');
  if (writeFileIfMissing(path.join(gameDir, 'CLAUDE.md'), claudeShim)) {
    created.push('CLAUDE.md');
  }

  fs.mkdirSync(path.join(gameDir, '.director', 'tabs'), { recursive: true });
  if (writeFileIfMissing(path.join(gameDir, '.director', 'README.md'), buildDirectorReadme(opts.toolRoot))) {
    created.push('.director/README.md');
  }

  return created;
}

export function writeAttachProjectAgentDocs(gameDir: string, opts: AgentDocsOptions): string[] {
  const touched: string[] = [];

  if (writeFileIfMissing(path.join(gameDir, 'docs', 'DIRECTOR_CONSOLE.md'), buildAttachGuideMd(opts))) {
    touched.push('docs/DIRECTOR_CONSOLE.md');
  }

  fs.mkdirSync(path.join(gameDir, '.director', 'tabs'), { recursive: true });
  if (writeFileIfMissing(path.join(gameDir, '.director', 'README.md'), buildDirectorReadme(opts.toolRoot))) {
    touched.push('.director/README.md');
  }

  if (opts.appendHarnessPointers !== false) {
    const agentsBlock = [
      '## Director\'s Console',
      '',
      'This repository is connected to Director\'s Console (`studio.config.json`).',
      'Read `docs/DIRECTOR_CONSOLE.md` for the review ledger (`docs/review_ledger.json`), playtest captures (`docs/captures/`), and per-game custom tab authoring (`.director/tabs/*.tsx`).',
    ].join('\n');

    const agentsRes = appendPointerBlockIdempotent(path.join(gameDir, 'AGENTS.md'), agentsBlock);
    if (agentsRes === 'created') touched.push('AGENTS.md');
    else if (agentsRes === 'appended') touched.push('AGENTS.md (updated)');

    const claudeBlock = [
      '## Director\'s Console',
      '',
      'See @docs/DIRECTOR_CONSOLE.md for Director\'s Console review queue, capture hotkeys, and custom tabs (`.director/tabs/*.tsx`).',
    ].join('\n');

    const claudeRes = appendPointerBlockIdempotent(path.join(gameDir, 'CLAUDE.md'), claudeBlock);
    if (claudeRes === 'created') touched.push('CLAUDE.md');
    else if (claudeRes === 'appended') touched.push('CLAUDE.md (updated)');
  }

  return touched;
}
