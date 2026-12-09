import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StudioConfig } from '../src/shared/types.ts';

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

export function resolveGameDir(argv: string[] = process.argv.slice(2)): string {
  const fromArg = parseArgValue(argv, '--game-dir');
  const raw = fromArg || process.env.STUDIO_GAME_DIR;
  if (raw) {
    return path.resolve(raw.replace(/^~(?=\/|$)/, os.homedir()));
  }
  // Friendly fallback: check sibling ../cindervault if present
  const sibling = path.resolve(TOOL_ROOT, '..', 'cindervault');
  if (fs.existsSync(path.join(sibling, 'studio.config.json'))) {
    return sibling;
  }
  throw new Error(
    'No game directory specified. Pass --game-dir <path> or set STUDIO_GAME_DIR=<path>.'
  );
}

export function loadStudioContext(argv: string[] = process.argv.slice(2)): ResolvedStudioContext {
  const gameDir = resolveGameDir(argv);
  const cfgPath = path.join(gameDir, 'studio.config.json');
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`Missing studio.config.json at ${cfgPath}`);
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
    tabs: parsed.tabs && parsed.tabs.length > 0 ? parsed.tabs : ['assets', 'sprites', 'levels', 'combat'],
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

  const cacheRoot = process.env.DUNGEON_ASSET_CACHE
    ? path.resolve(process.env.DUNGEON_ASSET_CACHE.replace(/^~(?=\/|$)/, os.homedir()))
    : path.join(os.homedir(), '.cache', 'dungeon-assets');
  const rawCandidate = path.join(cacheRoot, 'raw', config.project, config.defaultLevel);
  const rawDir = fs.existsSync(rawCandidate) ? rawCandidate : null;

  const previewDir = path.join(os.tmpdir(), `director-console-previews-${config.project}`);
  fs.mkdirSync(previewDir, { recursive: true });
  fs.mkdirSync(capturesDir, { recursive: true });

  const apiPort = Number(parseArgValue(argv, '--api-port') || process.env.STUDIO_API_PORT || 4174);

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
