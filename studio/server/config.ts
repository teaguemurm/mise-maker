import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CaptureHotkeyConfig, StudioConfig } from '../src/shared/types.ts';
import { ensurePrivateDir, expandTilde, readJsonOrQuarantine, writeJsonAtomic } from './atomicFs.ts';
import { parseValidPort } from './processUtils.ts';
import {
  resolveContainedPath,
  sanitizePathSlug,
  validateLoopbackHttpUrl,
} from './security.ts';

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
  if (process.env.MISE_MAKER_CACHE) {
    return path.resolve(process.env.MISE_MAKER_CACHE.replace(/^~(?=\/|$)/, os.homedir()));
  }
  return path.join(os.homedir(), '.cache', 'mise-maker');
}

export function ensureAssetCacheRoot(): string {
  const root = getAssetCacheRoot();
  ensurePrivateDir(root);
  return root;
}

export function getProjectsRegistryPath(): string {
  return path.join(getAssetCacheRoot(), 'projects.json');
}

export function getInstallPointerPath(): string {
  return path.join(getAssetCacheRoot(), 'install.json');
}

export function getRuntimeStatePath(apiPort = 4174): string {
  return path.join(getAssetCacheRoot(), `runtime-${apiPort}.json`);
}

export function getStudioLogPath(apiPort = 4174): string {
  return path.join(
    getAssetCacheRoot(),
    apiPort === 4174 ? 'studio.log' : `studio-${apiPort}.log`
  );
}

export interface StudioRuntimeState {
  pid: number;
  sidecarPid?: number;
  uiPid?: number;
  apiPort: number;
  uiPort: number;
  detached: boolean;
  logPath?: string;
  startedAt: string;
}

export function writeRuntimeState(
  state: StudioRuntimeState,
  runtimePath: string = getRuntimeStatePath(state.apiPort)
): void {
  try {
    writeJsonAtomic(runtimePath, state, { mode: 0o600, dirMode: 0o700 });
  } catch {
    // Non-fatal if cache dir is not writable
  }
}

export function readRuntimeState(
  apiPort = 4174,
  runtimePath: string = getRuntimeStatePath(apiPort)
): StudioRuntimeState | null {
  try {
    if (!fs.existsSync(runtimePath)) return null;
    const raw = JSON.parse(fs.readFileSync(runtimePath, 'utf-8')) as Partial<StudioRuntimeState>;
    if (
      typeof raw.pid !== 'number' ||
      !Number.isInteger(raw.pid) ||
      raw.pid <= 0 ||
      typeof raw.apiPort !== 'number' ||
      typeof raw.uiPort !== 'number'
    ) {
      return null;
    }
    const sidecarPid =
      typeof raw.sidecarPid === 'number' && Number.isInteger(raw.sidecarPid) && raw.sidecarPid > 0
        ? raw.sidecarPid
        : undefined;
    const uiPid =
      typeof raw.uiPid === 'number' && Number.isInteger(raw.uiPid) && raw.uiPid > 0
        ? raw.uiPid
        : undefined;
    return {
      pid: raw.pid,
      ...(sidecarPid ? { sidecarPid } : {}),
      ...(uiPid ? { uiPid } : {}),
      apiPort: raw.apiPort,
      uiPort: raw.uiPort,
      detached: Boolean(raw.detached),
      ...(typeof raw.logPath === 'string' && raw.logPath.trim() ? { logPath: raw.logPath } : {}),
      startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    };
  } catch {
    return null;
  }
}

export function clearRuntimeState(
  apiPort = 4174,
  expectedPid?: number,
  runtimePath: string = getRuntimeStatePath(apiPort)
): void {
  try {
    if (!fs.existsSync(runtimePath)) return;
    if (expectedPid !== undefined) {
      const current = readRuntimeState(apiPort, runtimePath);
      if (current && current.pid !== expectedPid) return;
    }
    fs.unlinkSync(runtimePath);
  } catch {
    // ignore cleanup failure
  }
}

export interface InstallPointer {
  toolRoot: string;
  nodeBin: string;
  updatedAt: string;
}

export function writeInstallPointer(
  toolRoot: string = TOOL_ROOT,
  pointerPath: string = getInstallPointerPath()
): void {
  try {
    const payload: InstallPointer = {
      toolRoot: canonicalPathSafe(toolRoot),
      nodeBin: process.execPath,
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(pointerPath, payload, { dirMode: 0o700 });
  } catch {
    // Non-fatal if cache dir is not writable
  }
}

export function readInstallPointer(
  pointerPath: string = getInstallPointerPath()
): InstallPointer | null {
  try {
    if (!fs.existsSync(pointerPath)) return null;
    const raw = JSON.parse(fs.readFileSync(pointerPath, 'utf-8')) as Partial<InstallPointer>;
    if (typeof raw.toolRoot !== 'string' || !raw.toolRoot.trim()) return null;
    return {
      toolRoot: raw.toolRoot,
      nodeBin: typeof raw.nodeBin === 'string' && raw.nodeBin.trim() ? raw.nodeBin : process.execPath,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    };
  } catch {
    return null;
  }
}

function canonicalPathSafe(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export interface ResolveGameDirOptions {
  registryPath?: string;
  toolRoot?: string;
  scanParentDir?: string;
}

export function isBundledExampleDir(dirPath: string, toolRoot: string = TOOL_ROOT): boolean {
  const examplesDir = path.join(toolRoot, 'examples');
  if (!fs.existsSync(examplesDir)) return false;
  const examplesRoot = canonicalPathSafe(examplesDir);
  const canon = canonicalPathSafe(dirPath);
  return canon === examplesRoot || canon.startsWith(examplesRoot + path.sep);
}

function readHiddenGameDirs(registryPath?: string): Set<string> {
  const hidden = new Set<string>();
  try {
    const regPath = registryPath || getProjectsRegistryPath();
    if (!fs.existsSync(regPath)) return hidden;
    const raw = JSON.parse(fs.readFileSync(regPath, 'utf-8')) as { hidden?: unknown };
    if (Array.isArray(raw.hidden)) {
      for (const entry of raw.hidden) {
        if (typeof entry === 'string' && entry.trim()) {
          hidden.add(canonicalPathSafe(entry));
        }
      }
    }
  } catch {
    // ignore corrupt cache file
  }
  return hidden;
}

function readLastSavedGameDir(opts: ResolveGameDirOptions = {}): string | null {
  const toolRoot = opts.toolRoot || TOOL_ROOT;
  try {
    const regPath = opts.registryPath || getProjectsRegistryPath();
    if (!fs.existsSync(regPath)) return null;
    const raw = JSON.parse(fs.readFileSync(regPath, 'utf-8')) as {
      lastGameDir?: unknown;
      hideDemos?: unknown;
      recent?: Array<{ gameDir?: unknown }>;
    };
    const hideDemos = raw.hideDemos === true;
    const hidden = readHiddenGameDirs(regPath);
    const isValidCandidate = (rawPath: unknown): string | null => {
      if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
      const candidate = canonicalPathSafe(rawPath);
      if (hidden.has(candidate)) return null;
      if (hideDemos && isBundledExampleDir(candidate, toolRoot)) return null;
      if (!fs.existsSync(path.join(candidate, 'studio.config.json'))) return null;
      return candidate;
    };
    const direct = isValidCandidate(raw.lastGameDir);
    if (direct) return direct;
    // If lastGameDir pointed to a bundled demo while demos are hidden, fall back to the most recent non-demo project
    if (
      hideDemos &&
      typeof raw.lastGameDir === 'string' &&
      raw.lastGameDir.trim() &&
      isBundledExampleDir(raw.lastGameDir, toolRoot) &&
      Array.isArray(raw.recent)
    ) {
      for (const entry of raw.recent) {
        const candidate = isValidCandidate(entry?.gameDir);
        if (candidate) return candidate;
      }
    }
  } catch {
    // ignore corrupt cache file
  }
  return null;
}

function findFirstSiblingGameDir(opts: ResolveGameDirOptions = {}): string | null {
  const toolRoot = opts.toolRoot || TOOL_ROOT;
  const parentDir = opts.scanParentDir || path.resolve(toolRoot, '..');
  if (!fs.existsSync(parentDir)) return null;
  const hidden = readHiddenGameDirs(opts.registryPath);
  try {
    const entries = fs.readdirSync(parentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const candidate = canonicalPathSafe(path.join(parentDir, ent.name));
      if (candidate === canonicalPathSafe(toolRoot)) continue;
      if (hidden.has(candidate)) continue;
      if (fs.existsSync(path.join(candidate, 'studio.config.json'))) {
        return candidate;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function tryResolveGameDir(
  argv: string[] = process.argv.slice(2),
  opts: ResolveGameDirOptions = {}
): string | null {
  if (process.env.MISE_MAKER_LAUNCHER_MODE === '1' || argv.includes('--launcher')) {
    return null;
  }
  const fromArg = parseArgValue(argv, '--game-dir');
  const raw = fromArg || process.env.STUDIO_GAME_DIR;
  if (raw) {
    return path.resolve(raw.replace(/^~(?=\/|$)/, os.homedir()));
  }
  // Prefer last active project selected in the Studio switcher
  const lastSaved = readLastSavedGameDir(opts);
  if (lastSaved) {
    return lastSaved;
  }
  // Otherwise pick the first sibling folder with studio.config.json
  const firstSibling = findFirstSiblingGameDir(opts);
  if (firstSibling) {
    return firstSibling;
  }
  return null;
}

export const CORE_TAB_IDS = ['assets', 'tuning', 'captures', 'performance', 'pipeline'] as const;
export const OPTIONAL_LAB_TAB_IDS = ['design', 'balance', 'simulations', 'narrative', 'sprites', 'levels', 'combat'] as const;
const CORE_TAB_SET = new Set<string>(CORE_TAB_IDS);
const OPTIONAL_LAB_SET = new Set<string>(OPTIONAL_LAB_TAB_IDS);
const CUSTOM_TAB_ID_RE = /^[a-z0-9][a-z0-9-_]{0,48}$/;

export function normalizeTabsList(rawTabs?: unknown): string[] {
  const ordered: string[] = ['assets', 'tuning'];
  const requestedList = Array.isArray(rawTabs)
    ? rawTabs.filter((t): t is string => typeof t === 'string')
    : [];
  const requestedSet = new Set<string>(requestedList);
  for (const lab of OPTIONAL_LAB_TAB_IDS) {
    if (requestedSet.has(lab)) ordered.push(lab);
  }
  // Preserve valid custom tab slugs (e.g. from <game-dir>/.mise-maker/tabs/*.tsx)
  const seenCustom = new Set<string>();
  for (const id of requestedList) {
    if (CORE_TAB_SET.has(id) || OPTIONAL_LAB_SET.has(id)) continue;
    if (CUSTOM_TAB_ID_RE.test(id) && !seenCustom.has(id)) {
      seenCustom.add(id);
      ordered.push(id);
    }
  }
  ordered.push('captures', 'performance', 'pipeline');
  return ordered;
}

export function normalizeAssetsIgnore(raw?: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const cleaned = entry
      .trim()
      .replace(/\\/g, '/')
      .replace(/^(?:\.\/)+/, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');
    if (!cleaned || cleaned.length > 200) continue;
    if (cleaned.split('/').some((seg) => seg === '..')) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= 64) break;
    }
  }
  return out;
}

function readStudioConfigRaw(cfgPath: string): Record<string, unknown> {
  return readJsonOrQuarantine<Record<string, unknown>>(cfgPath, () => ({}), 'studio.config.json');
}

export function updateAssetsIgnoreAtomic(
  ctx: ResolvedStudioContext,
  patterns: string[]
): string[] {
  const cfgPath = path.join(ctx.gameDir, 'studio.config.json');
  const raw = readStudioConfigRaw(cfgPath);
  const normalized = normalizeAssetsIgnore(patterns);
  if (normalized.length > 0) {
    raw.assetsIgnore = normalized;
  } else {
    delete raw.assetsIgnore;
  }
  writeJsonAtomic(cfgPath, raw);
  if (normalized.length > 0) {
    ctx.config.assetsIgnore = normalized;
  } else {
    delete ctx.config.assetsIgnore;
  }
  return normalized;
}

export function updateTabsConfigAtomic(
  ctx: ResolvedStudioContext,
  requestedTabs: string[]
): string[] {
  const cfgPath = path.join(ctx.gameDir, 'studio.config.json');
  const raw = readStudioConfigRaw(cfgPath);
  const normalized = normalizeTabsList(requestedTabs);
  raw.tabs = normalized;
  writeJsonAtomic(cfgPath, raw);
  ctx.config.tabs = normalized;
  return normalized;
}

export const DEFAULT_CAPTURE_CONFIG: CaptureHotkeyConfig = {
  silentHotkey: 'Backslash',
  pauseHotkey: 'F10',
  autoFocusNew: true,
  includeUi: true,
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
  const includeUi =
    typeof raw?.includeUi === 'boolean'
      ? raw.includeUi
      : DEFAULT_CAPTURE_CONFIG.includeUi !== false;
  const watchDir = typeof raw?.watchDir === 'string' ? raw.watchDir.trim() : '';
  if (watchDir.includes('\0')) {
    throw Object.assign(new Error('Invalid watchDir: contains NUL byte'), { statusCode: 400 });
  }
  return watchDir
    ? { silentHotkey: silent, pauseHotkey: pause, autoFocusNew, includeUi, watchDir }
    : { silentHotkey: silent, pauseHotkey: pause, autoFocusNew, includeUi };
}

export function updateCaptureConfigAtomic(
  ctx: ResolvedStudioContext,
  patch: Partial<CaptureHotkeyConfig>
): CaptureHotkeyConfig {
  const cfgPath = path.join(ctx.gameDir, 'studio.config.json');
  const raw = readStudioConfigRaw(cfgPath);
  const merged = normalizeCaptureConfig({
    ...ctx.config.capture,
    ...patch,
  });
  raw.capture = merged;
  writeJsonAtomic(cfgPath, raw);
  ctx.config.capture = merged;
  return merged;
}

export function loadStudioContextForDir(gameDirInput: string, apiPort = 4174): ResolvedStudioContext {
  const resolvedInput = path.resolve(expandTilde(gameDirInput));
  const gameDir = fs.existsSync(resolvedInput) ? fs.realpathSync(resolvedInput) : resolvedInput;
  const cfgPath = path.join(gameDir, 'studio.config.json');
  if (!fs.existsSync(cfgPath)) {
    throw Object.assign(new Error(`Missing studio.config.json at ${cfgPath}`), { statusCode: 404 });
  }
  let parsed: Partial<StudioConfig>;
  try {
    parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<StudioConfig>;
  } catch (err) {
    throw Object.assign(
      new Error(`Invalid JSON in studio.config.json: ${err instanceof Error ? err.message : String(err)}`),
      { statusCode: 400 }
    );
  }

  const inferredEngine =
    parsed.engine ||
    (fs.existsSync(path.join(gameDir, 'ProjectSettings', 'ProjectVersion.txt')) ||
    (fs.existsSync(path.join(gameDir, 'Assets')) && fs.existsSync(path.join(gameDir, 'Packages', 'manifest.json')))
      ? 'unity'
      : fs.existsSync(path.join(gameDir, 'project.godot'))
        ? 'godot'
        : undefined);

  const rawBevyUrl =
    typeof parsed.bevyRemoteUrl === 'string' ? parsed.bevyRemoteUrl.trim() : undefined;
  const bevyRemoteUrl =
    rawBevyUrl === ''
      ? ''
      : validateLoopbackHttpUrl(
          rawBevyUrl || 'http://127.0.0.1:15702',
          'studio.config.json bevyRemoteUrl'
        );

  const normalizedAssetsIgnore = normalizeAssetsIgnore(parsed.assetsIgnore);
  const config: StudioConfig = {
    project: parsed.project || path.basename(gameDir),
    title: parsed.title || parsed.project || path.basename(gameDir),
    genre: parsed.genre || '2d-action-roguelike',
    ...(inferredEngine ? { engine: inferredEngine } : {}),
    defaultLevel: parsed.defaultLevel || 'default',
    assetsDir: parsed.assetsDir || 'assets',
    ...(normalizedAssetsIgnore.length > 0 ? { assetsIgnore: normalizedAssetsIgnore } : {}),
    dataDir: parsed.dataDir || 'data',
    capturesDir: parsed.capturesDir || 'docs/captures',
    ledgerPath: parsed.ledgerPath || 'docs/review_ledger.json',
    stagingDir: parsed.stagingDir || 'assets/_staging',
    bevyRemoteUrl,
    tabs:
      parsed.tabs && parsed.tabs.length > 0
        ? normalizeTabsList(parsed.tabs)
        : normalizeTabsList(['sprites', 'levels', 'combat']),
    capture: normalizeCaptureConfig(parsed.capture),
    dataFormat: parsed.dataFormat || 'ron',
    codec: parsed.codec,
    commands: parsed.commands,
    gameDir,
  };

  const assetsDir = resolveContainedPath(gameDir, config.assetsDir, {
    label: 'studio.config.json assetsDir',
    allowRoot: true,
    statusCode: 400,
  });
  const dataDir = resolveContainedPath(gameDir, config.dataDir, {
    label: 'studio.config.json dataDir',
    allowRoot: true,
    statusCode: 400,
  });
  const capturesDir = resolveContainedPath(gameDir, config.capturesDir, {
    label: 'studio.config.json capturesDir',
    allowRoot: true,
    statusCode: 400,
  });
  const ledgerPath = resolveContainedPath(gameDir, config.ledgerPath, {
    label: 'studio.config.json ledgerPath',
    allowRoot: false,
    rejectSymlinkLeaf: true,
    statusCode: 400,
  });
  const stagingCandidate = resolveContainedPath(
    gameDir,
    config.stagingDir || 'assets/_staging',
    {
      label: 'studio.config.json stagingDir',
      allowRoot: true,
      statusCode: 400,
    }
  );
  const stagingDir = fs.existsSync(stagingCandidate) ? stagingCandidate : null;

  const safeProjectSlug = sanitizePathSlug(config.project, 'project');
  const safeLevelSlug = sanitizePathSlug(config.defaultLevel, 'default');
  const cacheRoot = getAssetCacheRoot();
  const rawCandidate = path.join(cacheRoot, 'raw', safeProjectSlug, safeLevelSlug);
  const rawDir = fs.existsSync(rawCandidate) ? rawCandidate : null;

  const previewDir = path.join(os.tmpdir(), `mise-maker-previews-${safeProjectSlug}`);
  try {
    ensurePrivateDir(previewDir);
  } catch {
    // Non-fatal if temp dir is unwritable
  }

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

export function getApiPort(argv: string[] = process.argv.slice(2)): number {
  return parseValidPort(
    parseArgValue(argv, '--api-port') || process.env.STUDIO_API_PORT,
    4174,
    'API port'
  );
}

export function tryLoadStudioContext(argv: string[] = process.argv.slice(2)): ResolvedStudioContext | null {
  const gameDir = tryResolveGameDir(argv);
  if (!gameDir) return null;
  const apiPort = getApiPort(argv);
  try {
    return loadStudioContextForDir(gameDir, apiPort);
  } catch {
    return null;
  }
}
