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
  return [
    '# Per-Game Custom Tabs (`.director/tabs/`)',
    '',
    'Drop game-specific React + TypeScript studio tabs in `.director/tabs/<tab-id>.tsx`.',
    'Director\'s Console watches this folder, compiles each tab on demand with `esbuild`, and hot-reloads it live into the studio.',
    '',
    '## Authoring Rules',
    `- Full SDK & template guide: \`${customTabsDoc}\``,
    '- Export `export const tabMeta = { id, label, description }` and `export default function Tab(ctx)`.',
    '- Import React from `\'react\'` and Studio primitives/hooks (`SplitInspector`, `CanvasStage`, `VerdictPanel`, `useGameData`, `useCustomReview`, `assetUrl`) from `\'@director/sdk\'`.',
    '- Prefix shared helper modules with `_` (e.g. `_helpers.ts`) so they are bundled without appearing as standalone tabs.',
    '- Feedback written via `useCustomReview(tabMeta.id, ctx.ledgerApi)` automatically persists in `docs/review_ledger.json` (`custom_reviews`) and appears in **Copy Review Prompt**.',
    '',
  ].join('\n');
}

function buildNewProjectAgentsMd(opts: AgentDocsOptions): string {
  const workflowDoc = path.join(opts.toolRoot, 'docs', 'agent', 'WORKFLOW.md');
  const assetPipelineDoc = path.join(opts.toolRoot, 'docs', 'agent', 'ASSET_PIPELINE.md');
  const customTabsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'CUSTOM_TABS.md');
  const designAuditDoc = path.join(opts.toolRoot, 'docs', 'agent', 'DESIGN_AUDIT.md');
  const simulationsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'SIMULATIONS.md');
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
    '## Working Rules',
    '1. **Keep edits inside this game repo.** Never modify `director-console` core files for game-specific UI—create custom tabs in `.director/tabs/*.tsx` instead.',
    '2. **Respect `pipeline.config.json`.** Only use enabled asset sourcing channels and track external pack licenses in `assets/provenance.json` / `assets/CREDITS.md`.',
    '3. **Feedback-for-Agent semantics.** Treat all notes in `docs/review_ledger.json` as engineering/art direction for you—never paste negative critique verbatim into generation prompts.',
    '4. **Inspect captures visually.** When processing `capture_reviews`, visually inspect both `docs/captures/<rel>` and any crop cutouts in `docs/captures/_crops/*.png`, using attached world/camera metadata to pinpoint the issue.',
    '5. **Verify before handoff.** Run the configured `commands.linter` (tests/typecheck) and ensure `commands.play` launches cleanly.',
    '',
    '## Reference Guides (in Director\'s Console)',
    `- Workflow & Ledger Contract: \`${workflowDoc}\``,
    `- Bring-Your-Own Asset Pipeline Contract: \`${assetPipelineDoc}\``,
    `- Custom Tab Authoring Kit (\`@director/sdk\`): \`${customTabsDoc}\``,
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
  const assetPipelineDoc = path.join(opts.toolRoot, 'docs', 'agent', 'ASSET_PIPELINE.md');
  const existingDoc = path.join(opts.toolRoot, 'docs', 'agent', 'EXISTING_PROJECT.md');
  const customTabsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'CUSTOM_TABS.md');
  const designAuditDoc = path.join(opts.toolRoot, 'docs', 'agent', 'DESIGN_AUDIT.md');
  const simulationsDoc = path.join(opts.toolRoot, 'docs', 'agent', 'SIMULATIONS.md');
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
    '## Integration Rules',
    '- Do **not** rewrite existing game architecture to fit a rigid template; add thin, non-invasive bindings.',
    '- Start with Tier 1 bindings (verify `commands.play` & `commands.linter`, wire the `\\` / `F10` playtest capture hotkey).',
    '- Propose 1–2 high-leverage custom tabs in `.director/tabs/*.tsx` tailored to this game\'s real data files.',
    '- Treat all notes in `docs/review_ledger.json` as **Feedback for Agent** and visually inspect capture screenshots/crops when resolving `capture_reviews`.',
    '',
    '## Reference Guides (in Director\'s Console)',
    `- Existing Project Integration Guide: \`${existingDoc}\``,
    `- Workflow & Ledger Contract: \`${workflowDoc}\``,
    `- Bring-Your-Own Asset Pipeline Contract: \`${assetPipelineDoc}\``,
    `- Custom Tab Authoring Kit (\`@director/sdk\`): \`${customTabsDoc}\``,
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
