import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CaptureHotkeyConfig, StudioConfig } from '../src/shared/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_ROOT = path.resolve(__dirname, '..');
export const TOOL_ROOT = path.resolve(STUDIO_ROOT, '..');

export interface ResolvedStudioContext {
  toolRoot: string;
  gameDir: string;
  config: StudioConfig;
  assetsDir: string;
  dataDir: string;
  capturesDir: string;
  ledgerPath: string;
  rawDir: string | null;
  stagingDir: string | null;
  previewDir: string;
  apiPort: number;
}

function parseArgValue(argv: string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return undefined;
}

export function getAssetCacheRoot(): string {
  return process.env.DUNGEON_ASSET_CACHE
    ? path.resolve(process.env.DUNGEON_ASSET_CACHE.replace(/^~(?=\/|$)/, os.homedir()))
    : path.join(os.homedir(), '.cache', 'dungeon-assets');
}

export function getProjectsRegistryPath(): string {
  return path.join(getAssetCacheRoot(), 'projects.json');
}

function readLastSavedGameDir(): string | null {
  try {
    const regPath = getProjectsRegistryPath();
    if (!fs.existsSync(regPath)) return null;
    const raw = JSON.parse(fs.readFileSync(regPath, 'utf-8')) as { lastGameDir?: unknown };
    if (typeof raw.lastGameDir === 'string' && raw.lastGameDir.trim()) {
      const candidate = path.resolve(raw.lastGameDir);
      if (fs.existsSync(path.join(candidate, 'studio.config.json'))) {
        return candidate;
      }
    }
  } catch {
    // ignore corrupt cache file
  }
  return null;
}

function findFirstSiblingGameDir(): string | null {
  const parentDir = path.resolve(TOOL_ROOT, '..');
  if (!fs.existsSync(parentDir)) return null;
  try {
    const entries = fs.readdirSync(parentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const candidate = path.join(parentDir, ent.name);
      if (candidate === TOOL_ROOT) continue;
      if (fs.existsSync(path.join(candidate, 'studio.config.json'))) {
        return candidate;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function resolveGameDir(argv: string[] = process.argv.slice(2)): string {
  const fromArg = parseArgValue(argv, '--game-dir');
  const raw = fromArg || process.env.STUDIO_GAME_DIR;
  if (raw) {
    return path.resolve(raw.replace(/^~(?=\/|$)/, os.homedir()));
  }
  // Prefer last active project selected in the Studio switcher
  const lastSaved = readLastSavedGameDir();
  if (lastSaved) {
    return lastSaved;
  }
  // Friendly fallback: check sibling ../cindervault if present
  const sibling = path.resolve(TOOL_ROOT, '..', 'cindervault');
  if (fs.existsSync(path.join(sibling, 'studio.config.json'))) {
    return sibling;
  }
  // Otherwise pick the first sibling folder with studio.config.json
  const firstSibling = findFirstSiblingGameDir();
  if (firstSibling) {
    return firstSibling;
  }
  throw new Error(
    'No game directory specified. Pass --game-dir <path> or set STUDIO_GAME_DIR=<path>.'
  );
}

export const CORE_TAB_IDS = ['assets', 'tuning', 'captures', 'pipeline'] as const;
export const OPTIONAL_LAB_TAB_IDS = ['sprites', 'levels', 'combat'] as const;
const ALL_VALID_TAB_IDS = new Set<string>([...CORE_TAB_IDS, ...OPTIONAL_LAB_TAB_IDS]);

export function normalizeTabsList(rawTabs?: unknown): string[] {
  const ordered: string[] = ['assets', 'tuning'];
  const requested = new Set<string>(
    Array.isArray(rawTabs)
      ? rawTabs.filter((t): t is string => typeof t === 'string' && ALL_VALID_TAB_IDS.has(t))
      : []
  );
  for (const lab of OPTIONAL_LAB_TAB_IDS) {
    if (requested.has(lab)) ordered.push(lab);
  }
  ordered.push('captures', 'pipeline');
  return ordered;
}

export function updateTabsConfigAtomic(
  ctx: ResolvedStudioContext,
  requestedTabs: string[]
): string[] {
  const cfgPath = path.join(ctx.gameDir, 'studio.config.json');
  const raw = fs.existsSync(cfgPath)
    ? (JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Record<string, unknown>)
    : {};
  const normalized = normalizeTabsList(requestedTabs);
  raw.tabs = normalized;
  const tmp = `${cfgPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, cfgPath);
  ctx.config.tabs = normalized;
  return normalized;
}

export const DEFAULT_CAPTURE_CONFIG: CaptureHotkeyConfig = {
  silentHotkey: 'Backslash',
  pauseHotkey: 'F10',
  autoFocusNew: true,
};

function normalizeCaptureConfig(raw?: Partial<CaptureHotkeyConfig>): CaptureHotkeyConfig {
  const silent =
    typeof raw?.silentHotkey === 'string' && raw.silentHotkey.trim()
      ? raw.silentHotkey.trim()
      : DEFAULT_CAPTURE_CONFIG.silentHotkey;
  const pause =
    typeof raw?.pauseHotkey === 'string' && raw.pauseHotkey.trim()
      ? raw.pauseHotkey.trim()
      : DEFAULT_CAPTURE_CONFIG.pauseHotkey;
  const autoFocusNew =
    typeof raw?.autoFocusNew === 'boolean'
      ? raw.autoFocusNew
      : DEFAULT_CAPTURE_CONFIG.autoFocusNew;
  return { silentHotkey: silent, pauseHotkey: pause, autoFocusNew };
}

export function updateCaptureConfigAtomic(
  ctx: ResolvedStudioContext,
  patch: Partial<CaptureHotkeyConfig>
): CaptureHotkeyConfig {
  const cfgPath = path.join(ctx.gameDir, 'studio.config.json');
  const raw = fs.existsSync(cfgPath)
    ? (JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Record<string, unknown>)
    : {};
  const merged = normalizeCaptureConfig({
    ...ctx.config.capture,
    ...patch,
  });
  raw.capture = merged;
  const tmp = `${cfgPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, cfgPath);
  ctx.config.capture = merged;
  return merged;
}

export function loadStudioContextForDir(gameDirInput: string, apiPort = 4174): ResolvedStudioContext {
  const resolvedInput = path.resolve(gameDirInput.replace(/^~(?=\/|$)/, os.homedir()));
  const gameDir = fs.existsSync(resolvedInput) ? fs.realpathSync(resolvedInput) : resolvedInput;
  const cfgPath = path.join(gameDir, 'studio.config.json');
  if (!fs.existsSync(cfgPath)) {
    throw Object.assign(new Error(`Missing studio.config.json at ${cfgPath}`), { statusCode: 404 });
  }
  const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<StudioConfig>;

  const config: StudioConfig = {
    project: parsed.project || path.basename(gameDir),
    title: parsed.title || parsed.project || path.basename(gameDir),
    genre: parsed.genre || '2d-action-roguelike',
    defaultLevel: parsed.defaultLevel || 'default',
    assetsDir: parsed.assetsDir || 'assets',
    dataDir: parsed.dataDir || 'data',
    capturesDir: parsed.capturesDir || 'docs/captures',
    ledgerPath: parsed.ledgerPath || 'docs/review_ledger.json',
    stagingDir: parsed.stagingDir || 'assets/_staging',
    bevyRemoteUrl: parsed.bevyRemoteUrl || 'http://127.0.0.1:15702',
    tabs:
      parsed.tabs && parsed.tabs.length > 0
        ? normalizeTabsList(parsed.tabs)
        : ['assets', 'tuning', 'sprites', 'levels', 'combat', 'captures', 'pipeline'],
    capture: normalizeCaptureConfig(parsed.capture),
    dataFormat: parsed.dataFormat || 'ron',
    codec: parsed.codec,
    commands: parsed.commands,
    gameDir,
  };

  const assetsDir = path.resolve(gameDir, config.assetsDir);
  const dataDir = path.resolve(gameDir, config.dataDir);
  const capturesDir = path.resolve(gameDir, config.capturesDir);
  const ledgerPath = path.resolve(gameDir, config.ledgerPath);
  const stagingCandidate = path.resolve(gameDir, config.stagingDir || 'assets/_staging');
  const stagingDir = fs.existsSync(stagingCandidate) ? stagingCandidate : null;

  const cacheRoot = getAssetCacheRoot();
  const rawCandidate = path.join(cacheRoot, 'raw', config.project, config.defaultLevel);
  const rawDir = fs.existsSync(rawCandidate) ? rawCandidate : null;

  const previewDir = path.join(os.tmpdir(), `director-console-previews-${config.project}`);
  fs.mkdirSync(previewDir, { recursive: true });
  fs.mkdirSync(capturesDir, { recursive: true });

  return {
    toolRoot: TOOL_ROOT,
    gameDir,
    config,
    assetsDir,
    dataDir,
    capturesDir,
    ledgerPath,
    rawDir,
    stagingDir,
    previewDir,
    apiPort,
  };
}

export function loadStudioContext(argv: string[] = process.argv.slice(2)): ResolvedStudioContext {
  const gameDir = resolveGameDir(argv);
  const apiPort = Number(parseArgValue(argv, '--api-port') || process.env.STUDIO_API_PORT || 4174);
  return loadStudioContextForDir(gameDir, apiPort);
}
