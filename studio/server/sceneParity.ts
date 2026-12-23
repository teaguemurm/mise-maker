import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedStudioContext } from './config.ts';
import { scanAssetsNode } from './nodeAssetScanner.ts';
import { inspectExistingProject } from './projects.ts';
import { detectStudioDrift } from './studioDrift.ts';

export type ParitySeverity = 'error' | 'warn';

export interface ParityIssue {
  code:
    | 'data-missing-asset'
    | 'code-missing-asset'
    | 'inline-only-audio'
    | 'hardcoded-scene-entity'
    | 'data-field-range-clip'
    | 'data-field-enum-missing'
    | 'noisy-asset-folder'
    | 'uncovered-data-file';
  severity: ParitySeverity;
  file: string;
  line?: number;
  message: string;
  hint: string;
}

export interface ParityAuditReport {
  stack: string;
  ok: boolean;
  checkedDataFiles: number;
  checkedSourceFiles: number;
  assetCounts: { total: number; visual: number; audio: number; model: number };
  errors: ParityIssue[];
  warnings: ParityIssue[];
}

const ASSET_REF_KEYS = new Set([
  'asset',
  'texture',
  'floor_texture',
  'icon_texture',
  'sprite_texture',
  'icon',
  'audio',
  'model',
  'mesh',
]);

const ASSET_EXT_RE = /\.(png|jpg|jpeg|webp|svg|gif|wav|ogg|mp3|flac|m4a|glb|gltf|fbx|obj)$/i;
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'target',
  'bin',
  'obj',
  'Obj',
  'Library',
  'Temp',
  'Logs',
  'UserSettings',
  'Builds',
  'Build',
  '.git',
  '.vite',
  '__pycache__',
  'tests',
  '.godot',
]);
const OPT_OUT_RE = /@mise-(fx|floor|decor|allow-inline)\b/i;

function walkFiles(dir: string, exts: Set<string>, out: string[] = [], depth = 0, maxFiles = 2000): string[] {
  if (depth > 6 || out.length >= maxFiles || !fs.existsSync(dir)) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (out.length >= maxFiles) break;
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walkFiles(full, exts, out, depth + 1, maxFiles);
    } else if (ent.isFile() && exts.has(path.extname(ent.name).toLowerCase())) {
      out.push(full);
    }
  }
  if (depth === 0) out.sort();
  return out;
}

function normalizeAssetRel(raw: string): string {
  return raw
    .trim()
    .replace(/^\/+/, '')
    .replace(/^assets\//i, '')
    .replace(/\\/g, '/');
}

function hasOptOut(lines: string[], idx: number): boolean {
  for (let i = Math.max(0, idx - 3); i <= Math.min(lines.length - 1, idx + 1); i++) {
    if (OPT_OUT_RE.test(lines[i])) return true;
  }
  return false;
}

function collectDataAssetRefs(
  node: unknown,
  found: Array<{ key: string; value: string }>
): void {
  if (Array.isArray(node)) {
    for (const item of node) collectDataAssetRefs(item, found);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (typeof v === 'string' && ASSET_REF_KEYS.has(k.toLowerCase()) && ASSET_EXT_RE.test(v.trim())) {
      found.push({ key: k, value: v.trim() });
    } else if (v && typeof v === 'object') {
      collectDataAssetRefs(v, found);
    }
  }
}

function detectStack(ctx: ResolvedStudioContext, sourceFiles: string[]): string {
  const configured = ctx.config.demo?.stack;
  if (configured) return configured;
  try {
    const rawCfg = JSON.parse(fs.readFileSync(path.join(ctx.gameDir, 'studio.config.json'), 'utf-8')) as {
      demo?: { stack?: string };
    };
    if (rawCfg.demo?.stack) return rawCfg.demo.stack;
  } catch {
    // ignore missing/invalid config
  }
  try {
    const detected = inspectExistingProject(ctx.gameDir).detectedEngine;
    if (detected && detected !== 'custom') return detected;
  } catch {
    // ignore
  }
  if (sourceFiles.some((f) => f.endsWith('.rs'))) return 'bevy';
  if (sourceFiles.some((f) => f.endsWith('.gd')) || fs.existsSync(path.join(ctx.gameDir, 'project.godot'))) return 'godot';
  if (sourceFiles.some((f) => f.endsWith('.cs'))) return 'monogame';
  for (const sf of sourceFiles) {
    try {
      const sample = fs.readFileSync(sf, 'utf-8');
      if (/\bTHREE\./.test(sample) || /from\s+['"]three['"]/.test(sample)) return 'three';
      if (/\bPhaser\./.test(sample) || /from\s+['"]phaser['"]/.test(sample)) return 'phaser';
    } catch {
      // ignore
    }
  }
  return 'generic';
}

/**
 * Stack-aware Data-Driven World & Asset Parity Auditor.
 * Ensures World & Scene data files, source code, and assets/ stay strictly in sync.
 */
export function auditProjectParity(ctx: ResolvedStudioContext): ParityAuditReport {
  const srcDir = path.join(ctx.gameDir, 'src');
  const scriptsDir = path.join(ctx.gameDir, 'scripts');
  const unityScriptsDir = path.join(ctx.gameDir, 'Assets', 'Scripts');
  const sourceFiles = [
    ...walkFiles(srcDir, new Set(['.ts', '.tsx', '.js', '.mjs', '.rs', '.cs', '.gd'])),
    ...walkFiles(scriptsDir, new Set(['.gd'])),
    ...walkFiles(unityScriptsDir, new Set(['.cs'])),
  ];
  const stack = detectStack(ctx, sourceFiles);
  const errors: ParityIssue[] = [];
  const warnings: ParityIssue[] = [];

  // 1. Scan real assets on disk
  const { ledger, items } = scanAssetsNode(ctx);
  const assetCounts = { total: items.length, visual: 0, audio: 0, model: 0 };
  for (const it of items) {
    if (it.modality === 'visual') assetCounts.visual++;
    else if (it.modality === 'audio') assetCounts.audio++;
    else if (it.modality === 'model') assetCounts.model++;
  }

  // 2. Check all JSON/TMJ data files for missing asset references
  const dataFiles = walkFiles(ctx.dataDir, new Set(['.json', '.tmj']));
  const hasSceneOrLevelData = dataFiles.some((f) =>
    /(scenes|levels|boards|maps|stages)[/\\]/i.test(path.relative(ctx.gameDir, f))
  );

  for (const df of dataFiles) {
    const relFile = path.relative(ctx.gameDir, df).replace(/\\/g, '/');
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(df, 'utf-8'));
    } catch {
      continue;
    }
    const refs: Array<{ key: string; value: string }> = [];
    collectDataAssetRefs(parsed, refs);
    for (const ref of refs) {
      const relAsset = normalizeAssetRel(ref.value);
      const diskPath = path.join(ctx.assetsDir, relAsset);
      if (!fs.existsSync(diskPath)) {
        errors.push({
          code: 'data-missing-asset',
          severity: 'error',
          file: relFile,
          message: `Data field "${ref.key}" references missing asset "${ref.value}".`,
          hint: `Place the file at assets/${relAsset} or update ${relFile}.`,
        });
      }
    }
  }

  // 3. Scan game source files for asset parity & stack-specific anti-hardcoding rules
  let usesInlineOscillator = false;
  let inlineOscFile = '';
  let inlineOscLine = 0;

  for (const sf of sourceFiles) {
    const relFile = path.relative(ctx.gameDir, sf).replace(/\\/g, '/');
    const raw = fs.readFileSync(sf, 'utf-8');
    const lines = raw.split(/\r?\n/);

    // Check inline-only Web Audio synthesis
    for (let i = 0; i < lines.length; i++) {
      if (/\bcreateOscillator\s*\(/.test(lines[i]) && !hasOptOut(lines, i)) {
        usesInlineOscillator = true;
        if (!inlineOscFile) {
          inlineOscFile = relFile;
          inlineOscLine = i + 1;
        }
      }
    }

    // Check literal asset loader strings exist on disk under assets/
    const loaderRegexes = [
      /loadGlb\(\s*['"]([^'"]+)['"]\s*\)/g,
      /asset_server\.load\(\s*"([^"]+)"\s*\)/g,
      /this\.load\.(?:image|audio|spritesheet)\([^,]+,\s*['"]([^'"]+)['"]/g,
      /['"]res:\/\/assets\/([^'"]+\.(?:png|jpg|jpeg|webp|wav|ogg|mp3|glb|gltf|fbx|obj))['"]/gi,
      /['"]\/assets\/([^'"]+\.(?:png|jpg|jpeg|webp|wav|ogg|mp3|glb|gltf))['"]/gi,
      /['"]((?:audio|units|cards|textures|portraits|models|sprites)\/[^'"]+\.(?:png|jpg|jpeg|webp|wav|ogg|mp3|glb|gltf))['"]/gi,
    ];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim().startsWith('//') || line.trim().startsWith('*') || line.trim().startsWith('#')) continue;
      for (const re of loaderRegexes) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(line)) !== null) {
          const candidate = m[1];
          if (!candidate || candidate.includes('${') || candidate.includes('{')) continue;
          const relAsset = normalizeAssetRel(candidate);
          const diskPath = path.join(ctx.assetsDir, relAsset);
          if (!fs.existsSync(diskPath)) {
            errors.push({
              code: 'code-missing-asset',
              severity: 'error',
              file: relFile,
              line: i + 1,
              message: `Source code loads missing asset "${candidate}".`,
              hint: `Ensure assets/${relAsset} exists on disk so the game and Assets tab stay in sync.`,
            });
          }
        }
      }
    }

    // Stack-specific World & Scene anti-hardcoding checks (when scene/level data exists)
    if (hasSceneOrLevelData) {
      if (stack === 'three' && relFile.endsWith('.ts') && !relFile.endsWith('miseBridge.ts')) {
        // Track whether we are inside rebuildScene (the scene JSON builder loop)
        let inRebuildScene = false;
        let braceDepth = 0;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const trimmed = line.trim();
          if (
            /async\s+function\s+(?:rebuildScene|loadScene)\b|function\s+(?:rebuildScene|loadScene)\b|@mise-scene-loader/.test(
              line
            )
          ) {
            inRebuildScene = true;
            braceDepth = 0;
          }
          if (inRebuildScene) {
            for (const ch of line) {
              if (ch === '{') braceDepth++;
              else if (ch === '}') braceDepth--;
            }
            if (braceDepth <= 0 && line.includes('}')) inRebuildScene = false;
          }
          if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

          if (!inRebuildScene && !hasOptOut(lines, i)) {
            if (/new\s+THREE\.(BoxGeometry|CylinderGeometry|PointLight)\s*\(/.test(line)) {
              errors.push({
                code: 'hardcoded-scene-entity',
                severity: 'error',
                file: relFile,
                line: i + 1,
                message: `Hardcoded Three.js world geometry/light outside rebuildScene() — invisible in Mise Maker's World & Scene tab.`,
                hint: `Move static architecture/lights into data/scenes/*.json, or annotate pure VFX/floor helpers with // @mise-fx or // @mise-floor.`,
              });
            }
          }
        }
      }

      if (stack === 'bevy' && relFile.endsWith('.rs') && !relFile.endsWith('mise_bridge.rs')) {
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const trimmed = line.trim();
          if (trimmed.startsWith('//')) continue;
          if (!hasOptOut(lines, i) && /\bto_world\(\s*\d+(?:\.\d+)?\s*,\s*\d+(?:\.\d+)?\s*\)/.test(line)) {
            errors.push({
              code: 'hardcoded-scene-entity',
              severity: 'error',
              file: relFile,
              line: i + 1,
              message: `Hardcoded numeric to_world(...) placement in Bevy code — invisible in Mise Maker's World & Scene blueprint.`,
              hint: `Author rooms, NPCs, props, and spawns in data/levels/*.json, or annotate purely cosmetic floor trim with // @mise-decor.`,
            });
          }
        }
      }

      if (stack === 'monogame' && relFile.endsWith('.cs') && !relFile.endsWith('DataModels.cs')) {
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const trimmed = line.trim();
          if (trimmed.startsWith('//')) continue;
          if (!hasOptOut(lines, i) && /\bnew\s+(BoardEntityDef|BoardTileDef|BoardObjectiveDef)\s*\{/.test(line)) {
            errors.push({
              code: 'hardcoded-scene-entity',
              severity: 'error',
              file: relFile,
              line: i + 1,
              message: `Hardcoded tactical board entity/tile in C# source — invisible in Mise Maker's World & Scene editor.`,
              hint: `Author all board tiles, units, and objectives in data/boards/*.json.`,
            });
          }
        }
      }
    }
  }

  if (usesInlineOscillator && assetCounts.audio === 0) {
    errors.push({
      code: 'inline-only-audio',
      severity: 'error',
      file: inlineOscFile,
      line: inlineOscLine,
      message: `Game synthesizes Web Audio inline with 0 audio files in assets/ — nothing appears under Audio in the Assets tab.`,
      hint: `Add real .ogg/.wav sound files under assets/audio/ (logged in assets/provenance.json) and play them from code.`,
    });
  }

function collectCustomTabDataFilesSync(gameDir: string): { hasCustomTabs: boolean; dataFiles: string[] } {
  const tabsDir = path.join(gameDir, '.mise-maker', 'tabs');
  if (!fs.existsSync(tabsDir)) return { hasCustomTabs: false, dataFiles: [] };
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(tabsDir, { withFileTypes: true });
  } catch {
    return { hasCustomTabs: false, dataFiles: [] };
  }
  let hasCustomTabs = false;
  const files = new Set<string>();
  for (const ent of entries) {
    if (!ent.isFile() || ent.name.startsWith('_') || ent.name.startsWith('.')) continue;
    if (!/\.(tsx|ts|jsx|js)$/i.test(ent.name)) continue;
    hasCustomTabs = true;
    try {
      const src = fs.readFileSync(path.join(tabsDir, ent.name), 'utf-8');
      for (const m of src.matchAll(/\buseGameData(?:\s*<[^>]*>)?\s*\(\s*(['"`])([^'"`]+)\1/g)) {
        if (m[2]?.trim()) files.add(m[2].trim());
      }
      const dfMatch = src.match(/\bdataFiles\s*:\s*\[([\s\S]*?)\]/);
      if (dfMatch?.[1]) {
        for (const m of dfMatch[1].matchAll(/(['"`])([^'"`]+)\1/g)) {
          if (m[2]?.trim()) files.add(m[2].trim());
        }
      }
    } catch {
      // ignore unreadable tab
    }
  }
  return { hasCustomTabs, dataFiles: Array.from(files) };
}

  // 4. Append warning-only Studio Drift checks (never fails parity.ok)
  const assetsLabel = (ctx.config.assetsDir || 'assets').replace(/\\/g, '/').replace(/\/+$/, '');
  const dataLabel = (ctx.config.dataDir || 'data').replace(/\\/g, '/').replace(/\/+$/, '');
  const customTabCoverage = collectCustomTabDataFilesSync(ctx.gameDir);
  const driftReport = detectStudioDrift(ctx, { ledger, items, waveformCache: new Map() }, {
    hasCustomTabs: customTabCoverage.hasCustomTabs,
    customTabDataFiles: customTabCoverage.dataFiles,
  });
  for (const d of driftReport.items) {
    if (
      d.kind === 'data-field-range-clip' ||
      d.kind === 'data-field-enum-missing' ||
      d.kind === 'noisy-asset-folder' ||
      d.kind === 'uncovered-data-file'
    ) {
      warnings.push({
        code: d.kind,
        severity: 'warn',
        file:
          d.kind === 'noisy-asset-folder'
            ? `${assetsLabel}/${d.targetKey || ''}`
            : `${dataLabel}/${d.targetKey || ''}`,
        message: `${d.title} — ${d.detail}`,
        hint:
          d.kind === 'noisy-asset-folder' && d.action?.kind === 'assets_ignore'
            ? `Add "${d.action.pattern}" to studio.config.json#assetsIgnore to hide raw source packs.`
            : d.kind === 'uncovered-data-file'
              ? `Add bindings in .mise-maker/data-fields.json or a custom tab under .mise-maker/tabs/.`
              : `Update .mise-maker/data-fields.json to match live values in ${dataLabel}/.`,
      });
    }
  }

  return {
    stack,
    ok: errors.length === 0,
    checkedDataFiles: dataFiles.length,
    checkedSourceFiles: sourceFiles.length,
    assetCounts,
    errors,
    warnings,
  };
}

export function formatParityReport(report: ParityAuditReport): string {
  const header = `[Parity Audit · ${report.stack}] ${report.ok ? 'PASS' : `FAIL (${report.errors.length} error${report.errors.length === 1 ? '' : 's'})`} — ${report.checkedDataFiles} data files, ${report.checkedSourceFiles} source files, ${report.assetCounts.total} assets (${report.assetCounts.visual} visual, ${report.assetCounts.audio} audio, ${report.assetCounts.model} model)`;
  if (report.errors.length === 0 && report.warnings.length === 0) {
    return header;
  }
  const lines = [header];
  for (const issue of [...report.errors, ...report.warnings]) {
    const loc = issue.line ? `${issue.file}:${issue.line}` : issue.file;
    lines.push(`  - [${issue.severity.toUpperCase()} ${issue.code}] ${loc}: ${issue.message}`);
    lines.push(`    Hint: ${issue.hint}`);
  }
  return lines.join('\n');
}
