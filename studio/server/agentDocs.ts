import fs from 'node:fs';
import path from 'node:path';
import { getStackGuideFilename } from '../src/shared/projectPresets.ts';
import type { NewGameEngine } from '../src/shared/types.ts';

const POINTER_START = '<!-- mise-maker:start -->';
const POINTER_END = '<!-- mise-maker:end -->';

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
  return getStackGuideFilename(engine);
}

function writeFileIfMissing(filePath: string, content: string): boolean {
  if (fs.existsSync(filePath)) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
  return true;
}

function buildMiseMakerReadme(toolRoot: string): string {
  const customTabsDoc = path.join(toolRoot, 'docs', 'agent', 'CUSTOM_TABS.md');
  const mcpDoc = path.join(toolRoot, 'docs', 'agent', 'MCP.md');
  return [
    '# Per-Game Custom Tabs (`.mise-maker/tabs/`)',
    '',
    'Drop game-specific React + TypeScript studio tabs in `.mise-maker/tabs/<tab-id>.tsx`.',
    'Mise Maker watches this folder, compiles each tab on demand with `esbuild`, hot-reloads it live into the studio, and automatically exposes it to connected LLMs via MCP (`mise-maker://custom-tabs/<tab-id>`).',
    '',
    '## Authoring & MCP Discovery Rules',
    `- Full SDK & template guide: MCP resource \`mise-maker://sdk/custom-tabs\` (or local \`${customTabsDoc}\`)`,
    `- Bundled MCP server guide: MCP resource \`mise-maker://docs/MCP.md\` (or local \`${mcpDoc}\`)`,
    '- Export `export const tabMeta = { id, label, description, mcp: { whenToUse, dataFiles, reviewKeys, suggestedActions, llmGuidance } }` and `export default function Tab(ctx)`.',
    '- Always populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`) whenever creating or updating a tab so the MCP server knows when to offer this tab to future LLM sessions.',
    '- Import React from `\'react\'` and Studio primitives/hooks (`SplitInspector`, `CanvasStage`, `VerdictPanel`, `useGameData`, `useCustomReview`, `assetUrl`) from `\'@mise-maker/sdk\'`.',
    '- Prefix shared helper modules with `_` (e.g. `_helpers.ts`) so they are bundled without appearing as standalone tabs.',
    '- Optional computed MCP metrics: add `.mise-maker/tabs/_<tab-id>.mcp.ts` exporting `export async function summarize(ctx)` if the tab computes domain outliers, curves, or health metrics that an LLM should inspect directly.',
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
  const dataFieldsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'DATA_FIELDS.md');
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
    'This game repository is paired with **Mise Maker** (a harness-agnostic local studio for review, tuning, playtest captures, and custom game tools).',
    '',
    '## Key Files & Contracts',
    '- `studio.config.json` — project paths, active tabs, capture hotkeys, and `play` / `linter` commands.',
    '- `pipeline.config.json` — asset sourcing rules, visual/audio style presets, and review tiers.',
    '- `docs/GAME_DESIGN.md` — living design doc (core loop, controls, readability, current milestone).',
    '- `docs/review_ledger.json` — unified review queue across assets, tuning, captures, and custom tabs.',
    `- \`${opts.assetsDir}/\` — game assets (replace revised files in place so SHA-256 tracking works).`,
    `- \`${opts.dataDir}/\` — declarative \`${opts.dataFormat.toUpperCase()}\` data edited live in Mise Maker.`,
    '- `docs/captures/<session>/` — playtest screenshots (`*.png`), optional `*.meta.json`, archived sessions (`_archive/`), and issue crops (`_crops/*.png`).',
    '- `.mise-maker/tabs/*.tsx` — per-game custom Mise Maker tabs hot-reloaded by the studio.',
    '- `.mise-maker/data-fields.json` — optional game-aware field bindings (cross-file dropdowns, asset pickers, ranges, enums) for **Tuning** and **World & Scene**.',
  ];

  if (opts.localLibraryPath?.trim()) {
    lines.push(
      `- **Local Asset Library:** \`${opts.localLibraryPath.trim()}\` (cataloged in \`docs/local_asset_inventory.json\` — reuse matching assets here before sourcing externally).`
    );
  }

  lines.push(
    '',
    '## Using Mise Maker MCP (Preferred When Connected)',
    'Mise Maker launches a local MCP server automatically with the web console (`http://127.0.0.1:4174/mcp`, or via `stdio` with `npm run mcp`). When connected:',
    '- Start sessions with `mise_status` to check the active project, open review counts, live perf/bridge status, and per-game custom tabs.',
    '- Pull open human feedback via `review_get_queue`, inspect cropped playtest captures + world metadata via `review_inspect_capture`, check runtime/browser errors via `game_control({ action: "logs" })`, inspect frame budgets via `performance_inspect`, and validate `data/` edits via `game_data`.',
    '- After verifying fixes (`run_studio_action`, `game_control`, or `capture_snap`), call `review_mark_addressed` with a concise fix summary. When writing a brand-new canonical asset straight to `assets/` (rather than staging multiple options with `asset_propose_options`), it lands in `unreviewed` unless you also call `review_mark_addressed({ section: "assets", key: "assets/<rel>", summary })` to move it to `re-review` (`To Verify`). Use `asset_groups` to organize assets into logical collections (e.g. `GunSFX`, `Character Models`, `Enemies`). **Never attempt to approve human verdicts**—approval stays strictly with the human.',
    '- If MCP is not connected, fall back cleanly to reading `docs/review_ledger.json` and pasted **Copy Review Prompt** instructions.',
    '',
    '## Working Rules',
    '1. **Keep edits inside this game repo.** Never modify `mise-maker` core files for game-specific UI—create custom tabs in `.mise-maker/tabs/*.tsx` instead.',
    '2. **Evaluate MCP discoverability on every custom tab.** Whenever you create or modify `.mise-maker/tabs/<slug>.tsx`, populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `reviewKeys`, `suggestedActions`, `llmGuidance`), optionally add `.mise-maker/tabs/_<slug>.mcp.ts` (`summarize(ctx)`) for computed domain metrics, and verify zero errors + `mcpReadiness.ready === true` via `custom_tabs_inspect`.',
    '3. **Respect `pipeline.config.json` & keep real assets under `assets/`.** Only use enabled asset sourcing channels, store playable visual/audio/3D files under `assets/` (never inline-only Web Audio synths with 0 audio files), and track external pack licenses in `assets/provenance.json` / `assets/CREDITS.md`.',
    '4. **Zero World-vs-Scene Drift (Data-Driven Worlds).** Author static world layout and placed entities (e.g. environment geometry, props, lights, characters, interactables, or objectives) in declarative `data/` files rather than hardcoding them in runtime code (annotate ephemeral VFX/base surface helpers `// @mise-fx`, `// @mise-floor`, or `// @mise-decor`). Both `verify` and `parity-audit` enforce this automatically.',
    '5. **Feedback-for-Agent semantics.** Treat all notes in `docs/review_ledger.json` as engineering/art direction for you—never paste negative critique verbatim into generation prompts.',
    '6. **Inspect captures visually.** When processing `capture_reviews`, visually inspect both `docs/captures/<rel>` and any crop cutouts in `docs/captures/_crops/*.png` (directly via `review_inspect_capture` when MCP is connected), using attached world/camera metadata to pinpoint the issue.',
    '7. **Verify before handoff.** Run `verify` / `parity-audit` (or `commands.linter`) and ensure `commands.play` launches cleanly with zero parity errors.',
    '',
    '## Reference Guides (Read via MCP Resources or Local Paths)',
    '*(If your agent workspace is sandboxed to this game repo, read these directly via the `mise-maker://` MCP resources.)*',
    `- Workflow & Ledger Contract: \`mise-maker://docs/WORKFLOW.md\` (local: \`${workflowDoc}\`)`,
    `- Local Bundled MCP Server Contract: \`mise-maker://docs/MCP.md\` (local: \`${mcpDoc}\`)`,
    `- Bring-Your-Own Asset Pipeline Contract: \`mise-maker://docs/ASSET_PIPELINE.md\` (local: \`${assetPipelineDoc}\`)`,
    `- Custom Tab Authoring Kit (\`@mise-maker/sdk\` & \`tabMeta.mcp\`): \`mise-maker://sdk/custom-tabs\` (local: \`${customTabsDoc}\`)`,
    `- Game-Aware Data Fields (\`.mise-maker/data-fields.json\`): \`mise-maker://docs/DATA_FIELDS.md\` (local: \`${dataFieldsDoc}\`)`,
    `- Performance Profiler & Asset Budgets Contract: \`mise-maker://docs/PERFORMANCE.md\` (local: \`${performanceDoc}\`)`,
    `- Optional Design Self-Analysis Contract: \`mise-maker://docs/DESIGN_AUDIT.md\` (local: \`${designAuditDoc}\`)`,
    `- Optional Lab Contracts: \`mise-maker://docs/SIMULATIONS.md\`, \`mise-maker://docs/ACTION_FEEL.md\`, \`mise-maker://docs/NARRATIVE.md\`, \`mise-maker://docs/WORLD_GRID.md\` (local: \`${simulationsDoc}\`, \`${actionFeelDoc}\`, \`${narrativeDoc}\`, \`${worldGridDoc}\`)`,
  );

  if (stackDoc && stackFile) {
    lines.push(`- Flagship Stack Blueprint (\`${opts.engine}\`): \`mise-maker://docs/${stackFile}\` (local: \`${stackDoc}\`)`);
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
  const dataFieldsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'DATA_FIELDS.md');
  const designAuditDoc = path.join(opts.toolRoot, 'docs', 'agent', 'DESIGN_AUDIT.md');
  const simulationsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'SIMULATIONS.md');
  const performanceDoc = path.join(opts.toolRoot, 'docs', 'agent', 'PERFORMANCE.md');
  const actionFeelDoc = path.join(opts.toolRoot, 'docs', 'agent', 'ACTION_FEEL.md');
  const narrativeDoc = path.join(opts.toolRoot, 'docs', 'agent', 'NARRATIVE.md');
  const worldGridDoc = path.join(opts.toolRoot, 'docs', 'agent', 'WORLD_GRID.md');
  const stackFile = stackGuideFilename(opts.engine);
  const stackDoc = stackFile ? path.join(opts.toolRoot, 'docs', 'agent', stackFile) : null;

  const lines: string[] = [
    `# ${opts.title} — Mise Maker Integration`,
    '',
    'This existing repository is connected to **Mise Maker** via `studio.config.json` and `pipeline.config.json`.',
    '',
    '## Active Paths',
    `- **Assets Directory:** \`${opts.assetsDir}/\``,
    `- **Data / Tuning Directory:** \`${opts.dataDir}/\``,
    '- **Playtest Captures:** `docs/captures/<session>/` (session PNGs + optional `.meta.json` + `_crops/*.png`)',
    '- **Unified Review Ledger:** `docs/review_ledger.json`',
    '- **Per-Game Custom Studio Tabs:** `.mise-maker/tabs/*.tsx`',
    '- **Game-Aware Data Field Bindings:** `.mise-maker/data-fields.json`',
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
    '- If connected to Mise Maker MCP (`http://127.0.0.1:4174/mcp` or `stdio`), use `mise_status`, `review_get_queue`, `review_inspect_capture`, `asset_groups`, `asset_propose_options`, `custom_tabs_inspect`, `performance_inspect`, and `review_mark_addressed` directly (never self-approving human verdicts). Remember that brand-new canonical files written straight to `assets/` land as `unreviewed` unless you transition them to `re-review` via `review_mark_addressed`.',
    '- Start with Tier 1 bindings (verify `commands.play` & `commands.linter`, wire the `\\` / `F10` playtest capture hotkey).',
    '- Propose 1–2 high-leverage custom tabs in `.mise-maker/tabs/*.tsx` tailored to this game\'s real data files. Populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `llmGuidance`) and optionally add `_<slug>.mcp.ts` (`summarize(ctx)`) + verify via `custom_tabs_inspect` so MCP automatically offers them to future sessions.',
    '- Keep static world geometry/entities data-driven (`data/`) and real playable visual/audio/3D assets under `assets/` so **World & Scene** and **Assets** match the running game (enforced automatically by `verify` / `parity-audit`).',
    '- Treat all notes in `docs/review_ledger.json` as **Feedback for Agent** and visually inspect capture screenshots/crops when resolving `capture_reviews`.',
    '',
    '## Reference Guides (Read via MCP Resources or Local Paths)',
    '*(If your agent workspace is sandboxed to this game repo, read these directly via the `mise-maker://` MCP resources.)*',
    `- Existing Project Integration Guide: \`mise-maker://docs/EXISTING_PROJECT.md\` (local: \`${existingDoc}\`)`,
    `- Workflow & Ledger Contract: \`mise-maker://docs/WORKFLOW.md\` (local: \`${workflowDoc}\`)`,
    `- Local Bundled MCP Server Contract: \`mise-maker://docs/MCP.md\` (local: \`${mcpDoc}\`)`,
    `- Bring-Your-Own Asset Pipeline Contract: \`mise-maker://docs/ASSET_PIPELINE.md\` (local: \`${assetPipelineDoc}\`)`,
    `- Custom Tab Authoring Kit (\`@mise-maker/sdk\` & \`tabMeta.mcp\`): \`mise-maker://sdk/custom-tabs\` (local: \`${customTabsDoc}\`)`,
    `- Game-Aware Data Fields (\`.mise-maker/data-fields.json\`): \`mise-maker://docs/DATA_FIELDS.md\` (local: \`${dataFieldsDoc}\`)`,
    `- Performance Profiler & Asset Budgets Contract: \`mise-maker://docs/PERFORMANCE.md\` (local: \`${performanceDoc}\`)`,
    `- Optional Design Self-Analysis Contract: \`mise-maker://docs/DESIGN_AUDIT.md\` (local: \`${designAuditDoc}\`)`,
    `- Optional Lab Contracts: \`mise-maker://docs/SIMULATIONS.md\`, \`mise-maker://docs/ACTION_FEEL.md\`, \`mise-maker://docs/NARRATIVE.md\`, \`mise-maker://docs/WORLD_GRID.md\` (local: \`${simulationsDoc}\`, \`${actionFeelDoc}\`, \`${narrativeDoc}\`, \`${worldGridDoc}\`)`,
  );

  if (stackDoc && stackFile) {
    lines.push(`- Flagship Stack Blueprint (\`${opts.engine}\`): \`mise-maker://docs/${stackFile}\` (local: \`${stackDoc}\`)`);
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
    'See @AGENTS.md for the full project architecture, Mise Maker workflow, and custom tab rules.',
    '',
  ].join('\n');
  if (writeFileIfMissing(path.join(gameDir, 'CLAUDE.md'), claudeShim)) {
    created.push('CLAUDE.md');
  }

  fs.mkdirSync(path.join(gameDir, '.mise-maker', 'tabs'), { recursive: true });
  if (writeFileIfMissing(path.join(gameDir, '.mise-maker', 'README.md'), buildMiseMakerReadme(opts.toolRoot))) {
    created.push('.mise-maker/README.md');
  }

  return created;
}

export function writeAttachProjectAgentDocs(gameDir: string, opts: AgentDocsOptions): string[] {
  const touched: string[] = [];

  if (writeFileIfMissing(path.join(gameDir, 'docs', 'MISE_MAKER.md'), buildAttachGuideMd(opts))) {
    touched.push('docs/MISE_MAKER.md');
  }

  fs.mkdirSync(path.join(gameDir, '.mise-maker', 'tabs'), { recursive: true });
  if (writeFileIfMissing(path.join(gameDir, '.mise-maker', 'README.md'), buildMiseMakerReadme(opts.toolRoot))) {
    touched.push('.mise-maker/README.md');
  }

  if (opts.appendHarnessPointers !== false) {
    const agentsBlock = [
      '## Mise Maker',
      '',
      'This repository is connected to Mise Maker (`studio.config.json`).',
      'Read `docs/MISE_MAKER.md` for the review ledger (`docs/review_ledger.json`), playtest captures (`docs/captures/`), and per-game custom tab authoring (`.mise-maker/tabs/*.tsx`).',
    ].join('\n');

    const agentsRes = appendPointerBlockIdempotent(path.join(gameDir, 'AGENTS.md'), agentsBlock);
    if (agentsRes === 'created') touched.push('AGENTS.md');
    else if (agentsRes === 'appended') touched.push('AGENTS.md (updated)');

    const claudeBlock = [
      '## Mise Maker',
      '',
      'See @docs/MISE_MAKER.md for Mise Maker review queue, capture hotkeys, and custom tabs (`.mise-maker/tabs/*.tsx`).',
    ].join('\n');

    const claudeRes = appendPointerBlockIdempotent(path.join(gameDir, 'CLAUDE.md'), claudeBlock);
    if (claudeRes === 'created') touched.push('CLAUDE.md');
    else if (claudeRes === 'appended') touched.push('CLAUDE.md (updated)');
  }

  return touched;
}
