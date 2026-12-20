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

export function buildMiseMakerReadme(_toolRoot?: string): string {
  return [
    '# Per-Game Custom Tabs (`.mise-maker/tabs/`)',
    '',
    'Drop game-specific React + TypeScript tabs in `.mise-maker/tabs/<tab-id>.tsx`. Mise Maker compiles them on demand with `esbuild`, hot-reloads them live, and exposes them via MCP (`mise-maker://custom-tabs/<tab-id>`).',
    '',
    '## Rules',
    '- Guide & live SDK exports: `mise-maker://sdk/custom-tabs` or section index `mise-maker://docs/index` (offline fallback: `docs/agent/CUSTOM_TABS.md`, `MCP.md` in your Mise Maker install).',
    '- Import only `\'react\'` and `\'@mise-maker/sdk\'`. Prefix shared helpers with `_` (e.g. `_helpers.ts`).',
    '- Export `tabMeta` (with `id`, `label`, `description`, and `tabMeta.mcp`: `{ whenToUse, dataFiles, reviewKeys, suggestedActions, llmGuidance }`) and `export default function Tab(ctx)`.',
    '- Persist feedback via `useCustomReview(tabMeta.id, ctx.ledgerApi)` (`docs/review_ledger.json` → `custom_reviews`).',
    '- Optional computed MCP metrics: add `.mise-maker/tabs/_<tab-id>.mcp.ts` exporting `export async function summarize(ctx)`.',
    '- Verify zero compile/runtime errors and `mcpReadiness.ready === true` via `custom_tabs_inspect`.',
    '',
  ].join('\n');
}

export function buildMiseLaunchShim(): string {
  return [
    "import { spawn } from 'node:child_process';",
    "import fs from 'node:fs';",
    "import os from 'node:os';",
    "import path from 'node:path';",
    '',
    'const extraArgs = process.argv.slice(2);',
    "const subcommands = new Set(['open', 'stop', 'status', 'logs', 'restart', 'help', '--help', '-h', '--version', '-v']);",
    "const args = extraArgs[0] && subcommands.has(extraArgs[0]) ? extraArgs : ['open', ...extraArgs];",
    '',
    'function run(cmd, cmdArgs, opts = {}) {',
    '  return new Promise((resolve) => {',
    "    const child = spawn(cmd, cmdArgs, { stdio: 'inherit', ...opts });",
    '    const forwardSignal = (sig) => {',
    '      if (child.exitCode === null && child.signalCode === null) {',
    '        try { child.kill(sig); } catch {}',
    '      }',
    '    };',
    "    const onSigint = () => forwardSignal('SIGINT');",
    "    const onSigterm = () => forwardSignal('SIGTERM');",
    "    process.on('SIGINT', onSigint);",
    "    process.on('SIGTERM', onSigterm);",
    '    const cleanup = () => {',
    "      process.off('SIGINT', onSigint);",
    "      process.off('SIGTERM', onSigterm);",
    '    };',
    "    child.on('error', (error) => { cleanup(); resolve({ error, code: 1 }); });",
    "    child.on('exit', (code, signal) => {",
    '      cleanup();',
    "      if (signal === 'SIGINT' || signal === 'SIGTERM') { resolve({ code: 0 }); return; }",
    '      resolve({ code: code ?? 0 });',
    '    });',
    '  });',
    '}',
    '',
    'const cacheRoot = process.env.MISE_MAKER_CACHE',
    "  ? path.resolve(process.env.MISE_MAKER_CACHE.replace(/^~(?=[/\\\\]|$)/, os.homedir()))",
    "  : path.join(os.homedir(), '.cache', 'mise-maker');",
    "const pointerPath = path.join(cacheRoot, 'install.json');",
    'if (fs.existsSync(pointerPath)) {',
    '  try {',
    "    const { toolRoot } = JSON.parse(fs.readFileSync(pointerPath, 'utf-8'));",
    "    const cliPath = path.join(String(toolRoot || ''), 'bin', 'mise-maker.mjs');",
    '    if (fs.existsSync(cliPath)) {',
    '      const res = await run(process.execPath, [cliPath, ...args]);',
    '      process.exit(res.code ?? 0);',
    '    }',
    '  } catch {',
    '    // fall through to PATH lookup',
    '  }',
    '}',
    '',
    "if (process.platform !== 'win32') {",
    "  const onPath = await run('mise-maker', args);",
    "  if (!onPath.error || onPath.error.code !== 'ENOENT') {",
    '    process.exit(onPath.code ?? 0);',
    '  }',
    '} else {',
    '  const comspec = process.env.ComSpec;',
    "  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);",
    "  for (const dir of pathEntries) {",
    "    const mjsCandidate = path.join(dir, 'node_modules', 'mise-maker', 'bin', 'mise-maker.mjs');",
    '    if (fs.existsSync(mjsCandidate)) {',
    '      const res = await run(process.execPath, [mjsCandidate, ...args]);',
    '      process.exit(res.code ?? 0);',
    '    }',
    "    const cmdCandidate = path.join(dir, 'mise-maker.cmd');",
    '    if (comspec && fs.existsSync(cmdCandidate)) {',
    "      const quote = (s) => (/\\s|[&|<>^()!;,=\"]/.test(s) ? `\"${String(s).replace(/\"/g, '\"\"')}\"` : String(s));",
    '      const cmdLine = [cmdCandidate, ...args].map(quote).join(\' \');',
    "      const res = await run(comspec, ['/d', '/s', '/c', `\"${cmdLine}\"`], { windowsVerbatimArguments: true });",
    '      process.exit(res.code ?? 0);',
    '    }',
    '  }',
    '}',
    '',
    'console.error(',
    "  \"[mise-maker] Mise Maker CLI not found. Clone mise-maker and run 'npm run setup' (or 'npm start' once).\"",
    ');',
    'process.exit(1);',
    '',
  ].join('\n');
}

export function buildNewProjectAgentsMd(opts: AgentDocsOptions): string {
  const stackFile = stackGuideFilename(opts.engine);
  const isNodeEngine =
    opts.engine === 'web' || opts.engine === 'phaser' || opts.engine === 'three';

  const lines: string[] = [
    `# ${opts.title} — Agent Guide`,
    '',
    'Paired with **Mise Maker** (local studio for review, tuning, captures, and custom game tabs).',
    '',
    '## Key Files',
    '- `studio.config.json` / `pipeline.config.json` — studio tabs, play/lint commands, asset sourcing rules.',
    '- `docs/GAME_DESIGN.md` — living design doc · `docs/review_ledger.json` — unified review queue.',
    `- \`${opts.assetsDir}/\` — playable assets (replace in place for SHA-256 tracking) · \`${opts.dataDir}/\` — declarative \`${opts.dataFormat.toUpperCase()}\` data.`,
    '- `docs/captures/<session>/` — playtest PNGs, `.meta.json`, and `_crops/*.png`.',
    '- `.mise-maker/tabs/*.tsx` — per-game custom tabs · `.mise-maker/data-fields.json` — optional field bindings.',
  ];

  if (opts.localLibraryPath?.trim()) {
    lines.push(
      `- **Local Asset Library:** \`${opts.localLibraryPath.trim()}\` (catalog: \`docs/local_asset_inventory.json\` — reuse before sourcing externally).`
    );
  }

  lines.push(
    '',
    '## Mise Maker MCP (Preferred)',
    `- **Launch / Switch Studio:** Run \`${isNodeEngine ? 'npm run mise -- -d --no-open' : 'mise-maker open -d --no-open'}\` (background) or \`${isNodeEngine ? 'npm run mise' : 'mise-maker open'}\` (foreground) if \`http://127.0.0.1:4174/api/health\` is offline or on another game.`,
    '- Endpoint: `http://127.0.0.1:4174/mcp` (`stdio`: `npm run mcp`). Loop: `mise_status` → `review_get_queue` → inspect (`review_inspect_capture`, `game_data` `select`/`patch`, `pipeline_get_rules`, `performance_inspect`, `custom_tabs_inspect`) → verify → batch `review_mark_addressed`.',
    '- **External/chat work:** Split into 1 atomic `review_mark_addressed` item per verifiable change in `items[]` (never one big note)—route edits to `assets`, `data_reviews`, `level_entity_reviews`, or `custom_reviews`, and split code/VFX/UI into separate `general_notes` (`note`, `category`, `summary`, optional `scope`/`levelId`/`verifyHint`/`verificationCapture`). Honor `playtestAfterFixes: true`. **Never approve human verdicts.** Fallback: `docs/review_ledger.json`.',
    '',
    '## Working Rules',
    '1. **Keep edits inside this game repo.** Put game-specific UI in `.mise-maker/tabs/*.tsx`, never in `mise-maker` core.',
    '2. **MCP-ready custom tabs.** Populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `reviewKeys`, `suggestedActions`, `llmGuidance`), add `_<slug>.mcp.ts` (`summarize(ctx)`) if helpful, and verify via `custom_tabs_inspect`.',
    '3. **Obey `pipeline.config.json` & store real assets.** Keep playable visual/audio/3D files under `assets/` (no inline-only audio synths with 0 audio files) and log licenses in `assets/provenance.json` / `assets/CREDITS.md`.',
    '4. **Data-driven worlds (zero parity drift).** Put static geometry/entities in `data/` rather than runtime code (annotate ephemeral helpers `// @mise-fx`, `// @mise-floor`, `// @mise-decor`). Enforced by `verify` / `parity-audit`.',
    '5. **Feedback-for-Agent.** Translate review notes into concrete code/data/positive asset specs—never paste negative critique verbatim into generation prompts.',
    '6. **Visual capture review.** Inspect captures + `_crops/*.png` + camera/world metadata via `review_inspect_capture`.',
    '7. **Verify & sync.** Run `verify` / `parity-audit` and clear `mise_status.studioDrift`.',
    '',
    '## Reference Docs (On Demand)',
    '- Browse sections first via `mise-maker://docs/index` (read single sections with `#<slug>`; offline fallback: `docs/agent/` in your Mise Maker install).',
    `- Core: \`mise-maker://docs/WORKFLOW.md\`, \`mise-maker://docs/MCP.md\`, \`mise-maker://docs/ASSET_PIPELINE.md\`, \`mise-maker://sdk/custom-tabs\` (\`CUSTOM_TABS.md\`), \`mise-maker://docs/DATA_FIELDS.md\`, \`mise-maker://docs/PERFORMANCE.md\`.`,
    `- Optional labs: \`DESIGN_AUDIT.md\`, \`SIMULATIONS.md\`, \`ACTION_FEEL.md\`, \`NARRATIVE.md\`, \`WORLD_GRID.md\`${stackFile ? ` · Stack: \`mise-maker://docs/${stackFile}\`` : ''}.`,
    ''
  );

  return lines.join('\n');
}

export function buildAttachGuideMd(opts: AgentDocsOptions): string {
  const stackFile = stackGuideFilename(opts.engine);

  const lines: string[] = [
    `# ${opts.title} — Mise Maker Integration`,
    '',
    'Connected to **Mise Maker** via `studio.config.json` and `pipeline.config.json`.',
    '',
    '## Active Paths',
    `- **Assets / Data:** \`${opts.assetsDir}/\` · \`${opts.dataDir}/\` (\`${opts.dataFormat.toUpperCase()}\`)`,
    '- **Captures & Ledger:** `docs/captures/<session>/` (`_crops/*.png`) · `docs/review_ledger.json`',
    '- **Custom Tabs & Field Bindings:** `.mise-maker/tabs/*.tsx` · `.mise-maker/data-fields.json`',
  ];

  if (opts.localLibraryPath?.trim()) {
    lines.push(
      `- **Local Asset Library:** \`${opts.localLibraryPath.trim()}\` (inventory: \`docs/local_asset_inventory.json\`)`
    );
  }

  lines.push(
    '',
    '## Integration & MCP Rules',
    '- **Launch / Switch Studio:** Run `mise-maker open -d --no-open` (or `node .mise-maker/launch.mjs -d --no-open`, add `"mise": "node .mise-maker/launch.mjs"` in `package.json` for JS games) for background startup, or `mise-maker open` for foreground (`Ctrl+C` to stop), if `http://127.0.0.1:4174/api/health` is offline or on another game.',
    '- Keep integration thin and non-invasive—do not rewrite existing game architecture to fit a template.',
    '- MCP (`http://127.0.0.1:4174/mcp` or `stdio`): `mise_status`, `review_get_queue`, `review_inspect_capture`, `game_data` (`select`/`patch`), `asset_groups`, `asset_propose_options`, `custom_tabs_inspect`, `performance_inspect`, batch `review_mark_addressed`. For chat-driven work, split 1 atomic item per verifiable change in `items[]` (route to `assets`/`data_reviews`/`level_entity_reviews`/`custom_reviews`; split code/VFX/UI into separate `general_notes` with optional `verifyHint`/`scope`/`levelId`/`verificationCapture`). Honor `playtestAfterFixes: true`. **Never approve human verdicts.**',
    '- Start with Tier 1 bindings (`commands.play` / `commands.linter`, `\\` / `F10` capture hotkey), then propose 1–2 custom tabs with `tabMeta.mcp` (and optional `_<slug>.mcp.ts` `summarize(ctx)`) verified via `custom_tabs_inspect`.',
    '- Keep static world layout data-driven (`data/`) and real playable assets under `assets/` (`verify` / `parity-audit`). Clear `mise_status.studioDrift` after major features (data-fields, tabs, hot-reload, assetsIgnore). Treat ledger notes as Feedback for Agent and visually inspect capture crops.',
    '',
    '## Reference Docs (On Demand)',
    '- Section index: `mise-maker://docs/index` (read slices via `#<slug>`; offline fallback: `docs/agent/` in your Mise Maker install).',
    `- Key guides: \`mise-maker://docs/EXISTING_PROJECT.md\`, \`mise-maker://docs/WORKFLOW.md\`, \`mise-maker://docs/MCP.md\`, \`mise-maker://docs/ASSET_PIPELINE.md\`, \`mise-maker://sdk/custom-tabs\`, \`mise-maker://docs/DATA_FIELDS.md\`, \`mise-maker://docs/PERFORMANCE.md\`${stackFile ? `, \`mise-maker://docs/${stackFile}\`` : ''}.`,
    '- Optional labs: `DESIGN_AUDIT.md`, `SIMULATIONS.md`, `ACTION_FEEL.md`, `NARRATIVE.md`, `WORLD_GRID.md`.',
    ''
  );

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
  if (writeFileIfMissing(path.join(gameDir, '.mise-maker', 'launch.mjs'), buildMiseLaunchShim())) {
    created.push('.mise-maker/launch.mjs');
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
  if (writeFileIfMissing(path.join(gameDir, '.mise-maker', 'launch.mjs'), buildMiseLaunchShim())) {
    touched.push('.mise-maker/launch.mjs');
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
