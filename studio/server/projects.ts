import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildAttachIntegrationPrompt,
  buildKickoffPrompt,
  ENGINE_PRESETS,
  resolveGenreSlug,
  slugifyProjectName,
} from '../src/shared/projectPresets.ts';
import type {
  AttachProjectRequest,
  CreateProjectRequest,
  CreateProjectResponse,
  InspectProjectResponse,
  NewGameEngine,
  PipelineConfig,
  ProjectsListPayload,
  ProjectSummary,
  ReferenceFileAttachment,
  RemoveProjectRequest,
  StudioConfig,
  UnattachedSiblingFolder,
} from '../src/shared/types.ts';
import { writeAttachProjectAgentDocs, writeNewProjectAgentDocs } from './agentDocs.ts';
import {
  DEFAULT_CAPTURE_CONFIG,
  getProjectsRegistryPath,
  loadStudioContextForDir,
  normalizeTabsList,
  TOOL_ROOT,
} from './config.ts';
import { scanLocalAssetLibrary } from './nodeAssetScanner.ts';
import { DEFAULT_PIPELINE_CONFIG } from './pipeline.ts';

const execFileAsync = promisify(execFile);
const VALID_SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

interface RegistryEntry {
  gameDir: string;
  lastOpenedAt: string;
}

interface ProjectsRegistry {
  lastGameDir?: string;
  defaultLocalLibraryPath?: string;
  recent: RegistryEntry[];
  hidden?: string[];
}

export interface ProjectServiceOptions {
  toolRoot?: string;
  scanParentDir?: string;
  registryPath?: string;
  skipRegistryWrite?: boolean;
}

function resolveUserPath(raw: string): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return path.resolve(cleaned.replace(/^~(?=\/|$)/, os.homedir()));
}

function resolveExistingDirectoryHint(raw?: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  const resolved = resolveUserPath(trimmed);
  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
    const parent = path.dirname(resolved);
    if (parent && parent !== resolved && fs.existsSync(parent) && fs.statSync(parent).isDirectory()) {
      return parent;
    }
  } catch {
    // ignore unreadable hint
  }
  return null;
}

export interface PickDirectoryOptions {
  prompt?: string;
  defaultPath?: string;
}

export interface PickDirectoryResult {
  ok: true;
  path: string | null;
  cancelled: boolean;
}

export interface PickDirectoryDeps {
  platform?: NodeJS.Platform;
  run?: (
    cmd: string,
    args: string[],
    opts?: { env?: NodeJS.ProcessEnv }
  ) => Promise<{ stdout: string; stderr: string }>;
}

/**
 * Opens a native OS folder picker dialog (macOS Finder, Windows FolderBrowserDialog,
 * Linux zenity/kdialog) and returns the selected absolute directory path.
 */
export async function pickDirectory(
  opts: PickDirectoryOptions = {},
  deps: PickDirectoryDeps = {}
): Promise<PickDirectoryResult> {
  const platform = deps.platform ?? process.platform;
  const run =
    deps.run ??
    ((cmd: string, args: string[], execOpts?: { env?: NodeJS.ProcessEnv }) =>
      execFileAsync(cmd, args, { env: execOpts?.env ?? process.env, maxBuffer: 1024 * 1024 }));

  const prompt = (opts.prompt || 'Select Folder').trim().slice(0, 160) || 'Select Folder';
  const startDir = resolveExistingDirectoryHint(opts.defaultPath);

  if (platform === 'darwin') {
    const script = [
      'on run argv',
      '  set promptText to item 1 of argv',
      '  set startDir to item 2 of argv',
      '  activate',
      '  if startDir is not "" then',
      '    set chosen to choose folder with prompt promptText default location (POSIX file startDir)',
      '  else',
      '    set chosen to choose folder with prompt promptText',
      '  end if',
      '  return POSIX path of chosen',
      'end run',
    ].join('\n');
    try {
      const { stdout } = await run('osascript', ['-e', script, '--', prompt, startDir || '']);
      const picked = stdout.trim();
      if (!picked) return { ok: true, path: null, cancelled: true };
      return { ok: true, path: path.resolve(picked), cancelled: false };
    } catch (err) {
      const e = err as { stderr?: string; message?: string; code?: number | string };
      const detail = `${e.stderr || ''} ${e.message || ''}`;
      if (detail.includes('-128') || /user cancel/i.test(detail)) {
        return { ok: true, path: null, cancelled: true };
      }
      throw Object.assign(
        new Error(`Could not open macOS folder picker: ${e.stderr?.trim() || e.message || String(err)}`),
        { statusCode: 500 }
      );
    }
  }

  if (platform === 'win32') {
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dialog.Description = $env:DC_PICK_PROMPT',
      'if ($env:DC_PICK_START) { $dialog.SelectedPath = $env:DC_PICK_START }',
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }',
    ].join('; ');
    try {
      const { stdout } = await run(
        'powershell.exe',
        ['-NoProfile', '-STA', '-Command', psScript],
        {
          env: {
            ...process.env,
            DC_PICK_PROMPT: prompt,
            DC_PICK_START: startDir || '',
          },
        }
      );
      const picked = stdout.trim();
      if (!picked) return { ok: true, path: null, cancelled: true };
      return { ok: true, path: path.resolve(picked), cancelled: false };
    } catch (err) {
      const e = err as { stderr?: string; message?: string };
      throw Object.assign(
        new Error(`Could not open Windows folder picker: ${e.stderr?.trim() || e.message || String(err)}`),
        { statusCode: 500 }
      );
    }
  }

  if (platform === 'linux') {
    const zenityArgs = ['--file-selection', '--directory', `--title=${prompt}`];
    if (startDir) {
      zenityArgs.push(`--filename=${startDir.endsWith('/') ? startDir : `${startDir}/`}`);
    }
    try {
      const { stdout } = await run('zenity', zenityArgs);
      const picked = stdout.trim();
      if (!picked) return { ok: true, path: null, cancelled: true };
      return { ok: true, path: path.resolve(picked), cancelled: false };
    } catch (err) {
      const e = err as { code?: number | string; stderr?: string; message?: string };
      if (e.code === 1) {
        return { ok: true, path: null, cancelled: true };
      }
      if (e.code === 'ENOENT') {
        try {
          const { stdout } = await run('kdialog', [
            '--getexistingdirectory',
            startDir || os.homedir(),
            '--title',
            prompt,
          ]);
          const picked = stdout.trim();
          if (!picked) return { ok: true, path: null, cancelled: true };
          return { ok: true, path: path.resolve(picked), cancelled: false };
        } catch (kErr) {
          const ke = kErr as { code?: number | string; stderr?: string; message?: string };
          if (ke.code === 1) {
            return { ok: true, path: null, cancelled: true };
          }
          if (ke.code === 'ENOENT') {
            throw Object.assign(
              new Error('Native folder picker requires zenity or kdialog on Linux. Paste the folder path instead.'),
              { statusCode: 501 }
            );
          }
          throw Object.assign(
            new Error(`Could not open Linux folder picker: ${ke.stderr?.trim() || ke.message || String(kErr)}`),
            { statusCode: 500 }
          );
        }
      }
      throw Object.assign(
        new Error(`Could not open Linux folder picker: ${e.stderr?.trim() || e.message || String(err)}`),
        { statusCode: 500 }
      );
    }
  }

  throw Object.assign(
    new Error(`Native folder picker is not supported on platform "${platform}". Paste the folder path instead.`),
    { statusCode: 501 }
  );
}

function canonicalDir(dirPath: string): string {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

function readRegistry(registryPath: string): ProjectsRegistry {
  if (!fs.existsSync(registryPath)) {
    return { recent: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(registryPath, 'utf-8')) as Partial<ProjectsRegistry>;
    const recent = Array.isArray(parsed.recent)
      ? parsed.recent.filter(
          (r): r is RegistryEntry =>
            Boolean(r) && typeof r.gameDir === 'string' && typeof r.lastOpenedAt === 'string'
        )
      : [];
    const hidden = Array.isArray(parsed.hidden)
      ? Array.from(
          new Set(
            parsed.hidden
              .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
              .map((h) => canonicalDir(h))
          )
        )
      : [];
    return {
      lastGameDir: typeof parsed.lastGameDir === 'string' ? parsed.lastGameDir : undefined,
      defaultLocalLibraryPath:
        typeof parsed.defaultLocalLibraryPath === 'string' ? parsed.defaultLocalLibraryPath : undefined,
      recent,
      ...(hidden.length > 0 ? { hidden } : {}),
    };
  } catch {
    return { recent: [] };
  }
}

function writeRegistryAtomic(registryPath: string, data: ProjectsRegistry): void {
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  const tmp = `${registryPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, registryPath);
}

export function recordProjectOpened(
  gameDir: string,
  opts: { registryPath?: string; setAsLast?: boolean } = {}
): void {
  const registryPath = opts.registryPath || getProjectsRegistryPath();
  const resolved = canonicalDir(gameDir);
  const reg = readRegistry(registryPath);
  const now = new Date().toISOString();
  const filtered = reg.recent.filter((r) => canonicalDir(r.gameDir) !== resolved);
  const nextHidden = (reg.hidden || []).filter((h) => canonicalDir(h) !== resolved);
  const next: ProjectsRegistry = {
    lastGameDir: opts.setAsLast === false ? reg.lastGameDir : resolved,
    defaultLocalLibraryPath: reg.defaultLocalLibraryPath,
    recent: [{ gameDir: resolved, lastOpenedAt: now }, ...filtered].slice(0, 24),
    ...(nextHidden.length > 0 ? { hidden: nextHidden } : {}),
  };
  writeRegistryAtomic(registryPath, next);
}

export function removeProjectFromConsole(
  rawReq: RemoveProjectRequest,
  opts: ProjectServiceOptions = {}
): {
  ok: true;
  gameDir: string;
  deletedFiles: string[];
} {
  const rawDir = String(rawReq.gameDir || '').trim();
  if (!rawDir) {
    throw Object.assign(new Error('Missing gameDir'), { statusCode: 400 });
  }
  const toolRoot = canonicalDir(opts.toolRoot || TOOL_ROOT);
  const target = canonicalDir(resolveUserPath(rawDir));
  if (target === toolRoot) {
    throw Object.assign(new Error('Cannot remove the mise-maker repository.'), { statusCode: 400 });
  }
  const examplesDir = path.join(toolRoot, 'examples');
  const examplesRoot = fs.existsSync(examplesDir) ? canonicalDir(examplesDir) : undefined;
  if (examplesRoot && (target === examplesRoot || target.startsWith(examplesRoot + path.sep))) {
    throw Object.assign(new Error('Bundled demo games cannot be removed.'), { statusCode: 400 });
  }

  const deletedFiles: string[] = [];
  if (rawReq.deleteStudioConfig) {
    const cfgPath = path.join(target, 'studio.config.json');
    if (fs.existsSync(cfgPath) && fs.statSync(cfgPath).isFile()) {
      fs.unlinkSync(cfgPath);
      deletedFiles.push('studio.config.json');
    }
  }

  if (!opts.skipRegistryWrite) {
    const registryPath = opts.registryPath || getProjectsRegistryPath();
    const reg = readRegistry(registryPath);
    const nextRecent = reg.recent.filter((r) => canonicalDir(r.gameDir) !== target);
    const prevHidden = (reg.hidden || []).map((h) => canonicalDir(h));
    const nextHidden = rawReq.deleteStudioConfig
      ? prevHidden.filter((h) => h !== target)
      : Array.from(new Set([...prevHidden, target]));
    const nextLast =
      reg.lastGameDir && canonicalDir(reg.lastGameDir) === target ? undefined : reg.lastGameDir;
    const next: ProjectsRegistry = {
      ...(nextLast ? { lastGameDir: nextLast } : {}),
      ...(reg.defaultLocalLibraryPath ? { defaultLocalLibraryPath: reg.defaultLocalLibraryPath } : {}),
      recent: nextRecent,
      ...(nextHidden.length > 0 ? { hidden: nextHidden } : {}),
    };
    writeRegistryAtomic(registryPath, next);
  }

  return {
    ok: true,
    gameDir: target,
    deletedFiles,
  };
}

export function rememberDefaultLocalLibraryPath(
  libraryPath: string,
  opts: { registryPath?: string } = {}
): void {
  const trimmed = libraryPath.trim();
  if (!trimmed) return;
  const registryPath = opts.registryPath || getProjectsRegistryPath();
  const reg = readRegistry(registryPath);
  const next: ProjectsRegistry = {
    ...reg,
    defaultLocalLibraryPath: trimmed,
  };
  writeRegistryAtomic(registryPath, next);
}

function getDirtyExampleSlugs(toolRoot: string): Set<string> {
  const dirty = new Set<string>();
  if (!fs.existsSync(path.join(toolRoot, '.git'))) return dirty;
  try {
    const out = execFileSync('git', ['-C', toolRoot, 'status', '--porcelain', '--', 'examples'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const rawLine of out.split('\n')) {
      if (!rawLine.trim()) continue;
      // Porcelain v1: XY <path> (or XY <orig> -> <new>)
      const pathPart = rawLine.slice(3).trim().replace(/^"|"$/g, '');
      const targets = pathPart.includes(' -> ') ? pathPart.split(' -> ') : [pathPart];
      for (const rel of targets) {
        const clean = rel.replace(/^"|"$/g, '');
        const match = clean.match(/^examples\/([^/]+)(?:\/|$)/);
        if (match?.[1]) dirty.add(match[1]);
      }
    }
  } catch {
    // non-fatal if git unavailable or repo not initialized
  }
  return dirty;
}

export function resetBundledDemo(
  gameDirRaw: string,
  opts: ProjectServiceOptions = {}
): { ok: true; gameDir: string; slug: string } {
  const toolRoot = canonicalDir(opts.toolRoot || TOOL_ROOT);
  const resolved = resolveUserPath(gameDirRaw || '');
  if (!resolved) {
    throw Object.assign(new Error('gameDir is required.'), { statusCode: 400 });
  }
  const canon = canonicalDir(resolved);
  const examplesDir = path.join(toolRoot, 'examples');
  const examplesRoot = fs.existsSync(examplesDir) ? canonicalDir(examplesDir) : null;
  if (!examplesRoot || !canon.startsWith(examplesRoot + path.sep)) {
    throw Object.assign(
      new Error('Only bundled demo microgames under examples/ can be reset. User game repositories are never modified.'),
      { statusCode: 400 }
    );
  }
  const relFromExamples = path.relative(examplesRoot, canon);
  if (!relFromExamples || relFromExamples.includes(path.sep) || relFromExamples.startsWith('.')) {
    throw Object.assign(new Error('Target must be a bundled demo directory directly under examples/.'), {
      statusCode: 400,
    });
  }
  if (!fs.existsSync(path.join(toolRoot, '.git'))) {
    throw Object.assign(
      new Error('Reset Demo requires a git checkout of mise-maker (.git directory not found).'),
      { statusCode: 501 }
    );
  }
  const relTarget = path.posix.join('examples', relFromExamples);
  try {
    // Restore tracked files and remove untracked non-ignored files (preserves gitignored node_modules/bin/obj/target caches)
    execFileSync('git', ['-C', toolRoot, 'checkout', 'HEAD', '--', relTarget], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    execFileSync('git', ['-C', toolRoot, 'clean', '-fd', '--', relTarget], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const e = err as { stderr?: Buffer | string; message?: string };
    const detail = e.stderr ? String(e.stderr).trim() : e.message || String(err);
    throw Object.assign(new Error(`Failed to reset bundled demo '${relFromExamples}': ${detail}`), {
      statusCode: 500,
    });
  }
  return { ok: true, gameDir: canon, slug: relFromExamples };
}

function readProjectSummary(
  gameDir: string,
  activeCanonical: string,
  lastOpenedMap: Map<string, string>,
  examplesRoot?: string,
  dirtyExampleSlugs?: Set<string>
): ProjectSummary | null {
  const cfgPath = path.join(gameDir, 'studio.config.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<StudioConfig>;
    const canon = canonicalDir(gameDir);
    const project = parsed.project || path.basename(gameDir);
    const isExample = Boolean(
      examplesRoot && (canon === examplesRoot || canon.startsWith(examplesRoot + path.sep))
    );
    const demoDirty = Boolean(isExample && dirtyExampleSlugs?.has(path.basename(canon)));
    return {
      project,
      title: parsed.title || project,
      genre: parsed.genre || '2d-action-roguelike',
      gameDir: canon,
      tabs: Array.isArray(parsed.tabs) && parsed.tabs.length > 0 ? parsed.tabs : ['assets', 'pipeline'],
      dataFormat: parsed.dataFormat === 'json' ? 'json' : 'ron',
      active: canon === activeCanonical,
      lastOpenedAt: lastOpenedMap.get(canon),
      ...(isExample ? { isExample: true } : {}),
      ...(demoDirty ? { demoDirty: true } : {}),
      ...(parsed.demo ? { demo: parsed.demo } : {}),
    };
  } catch {
    return null;
  }
}

function hasMonoGameCsproj(dirPath: string): boolean {
  const inspectDir = (target: string, depth: number): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isFile() && ent.name.toLowerCase().endsWith('.csproj')) {
        try {
          const text = fs.readFileSync(path.join(target, ent.name), 'utf-8');
          if (/monogame/i.test(text)) return true;
        } catch {
          // ignore unreadable csproj
        }
      } else if (depth === 0 && ent.isDirectory() && !['node_modules', 'bin', 'obj', 'target', 'dist'].includes(ent.name)) {
        if (inspectDir(path.join(target, ent.name), 1)) return true;
      }
    }
    return false;
  };
  return inspectDir(dirPath, 0);
}

function detectEngineForDir(dirPath: string): NewGameEngine {
  if (fs.existsSync(path.join(dirPath, 'Cargo.toml'))) return 'bevy';
  if (fs.existsSync(path.join(dirPath, 'project.godot'))) return 'godot';
  if (hasMonoGameCsproj(dirPath)) return 'monogame';
  const pkgPath = path.join(dirPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = { ...pkg.devDependencies, ...pkg.dependencies };
      if (deps.phaser) {
        return 'phaser';
      }
      if (deps.three || deps['@react-three/fiber']) {
        return 'three';
      }
    } catch {
      // ignore malformed package.json
    }
    return 'web';
  }
  return 'custom';
}

function humanizeFolderName(name: string): string {
  return name
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim() || 'Untitled Game';
}

function detectTitleForDir(dirPath: string): string {
  const folderName = path.basename(dirPath);
  try {
    const godotPath = path.join(dirPath, 'project.godot');
    if (fs.existsSync(godotPath)) {
      const text = fs.readFileSync(godotPath, 'utf-8');
      const m = text.match(/^config\/name="([^"]+)"/m);
      if (m?.[1]?.trim()) return m[1].trim();
    }
  } catch {
    // ignore
  }
  try {
    const pkgPath = path.join(dirPath, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { name?: string };
      if (parsed.name && typeof parsed.name === 'string' && parsed.name.trim()) {
        return humanizeFolderName(parsed.name.replace(/^@[^/]+\//, ''));
      }
    }
  } catch {
    // ignore
  }
  return humanizeFolderName(folderName);
}

function hasAnyFilesInDir(dirPath: string): boolean {
  if (!fs.existsSync(dirPath)) return false;
  try {
    return fs.readdirSync(dirPath).some((f) => !f.startsWith('.'));
  } catch {
    return false;
  }
}

function countFilesBounded(dirPath: string, exts?: Set<string>, limit = 250): { count: number; hasRon: boolean } {
  let count = 0;
  let hasRon = false;
  if (!fs.existsSync(dirPath)) return { count, hasRon };
  const skip = new Set(['.git', 'node_modules', 'target', '_staging', '.godot', 'dist', 'bin', 'obj']);

  const walk = (cur: string, depth: number) => {
    if (depth > 5 || count >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (count >= limit) return;
      if (ent.name.startsWith('.') || skip.has(ent.name)) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (ext === '.ron') hasRon = true;
        if (!exts || exts.has(ext)) count++;
      }
    }
  };
  walk(dirPath, 0);
  return { count, hasRon };
}

function isLikelyGameFolder(dirPath: string): boolean {
  const markers = ['Cargo.toml', 'package.json', 'project.godot', 'assets', 'data'];
  if (markers.some((m) => fs.existsSync(path.join(dirPath, m)))) return true;
  try {
    return fs.readdirSync(dirPath).some((name) => /\.(csproj|sln)$/i.test(name));
  } catch {
    return false;
  }
}

export function discoverProjects(
  activeGameDir: string | null,
  opts: ProjectServiceOptions = {}
): ProjectsListPayload {
  const toolRoot = opts.toolRoot || TOOL_ROOT;
  const defaultParentDir = opts.scanParentDir || path.resolve(toolRoot, '..');
  const registryPath = opts.registryPath || getProjectsRegistryPath();
  const activeCanonical = activeGameDir ? canonicalDir(activeGameDir) : '';

  const reg = readRegistry(registryPath);
  const hiddenSet = new Set((reg.hidden || []).map((h) => canonicalDir(h)));
  const lastOpenedMap = new Map<string, string>();
  for (const entry of reg.recent) {
    lastOpenedMap.set(canonicalDir(entry.gameDir), entry.lastOpenedAt);
  }

  const candidates = new Set<string>();
  if (activeCanonical) {
    candidates.add(activeCanonical);
  }
  const unattachedSiblings: UnattachedSiblingFolder[] = [];

  if (fs.existsSync(defaultParentDir)) {
    try {
      for (const ent of fs.readdirSync(defaultParentDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const full = path.join(defaultParentDir, ent.name);
        const canon = canonicalDir(full);
        if (canon === canonicalDir(toolRoot)) continue;
        if (fs.existsSync(path.join(full, 'studio.config.json'))) {
          if (!hiddenSet.has(canon)) {
            candidates.add(canon);
          }
        } else if (isLikelyGameFolder(full) && unattachedSiblings.length < 12) {
          unattachedSiblings.push({
            name: ent.name,
            gameDir: canon,
            detectedEngine: detectEngineForDir(full),
          });
        }
      }
    } catch {
      // ignore unreadable parent
    }
  }

  const examplesDir = path.join(toolRoot, 'examples');
  const examplesRoot = fs.existsSync(examplesDir) ? canonicalDir(examplesDir) : undefined;
  if (examplesRoot) {
    try {
      for (const ent of fs.readdirSync(examplesRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const full = path.join(examplesRoot, ent.name);
        if (fs.existsSync(path.join(full, 'studio.config.json'))) {
          candidates.add(canonicalDir(full));
        }
      }
    } catch {
      // ignore unreadable examples dir
    }
  }

  for (const entry of reg.recent) {
    const canon = canonicalDir(entry.gameDir);
    if (!hiddenSet.has(canon) && fs.existsSync(path.join(entry.gameDir, 'studio.config.json'))) {
      candidates.add(canon);
    }
  }

  const dirtyExampleSlugs = examplesRoot ? getDirtyExampleSlugs(toolRoot) : undefined;
  const projects: ProjectSummary[] = [];
  for (const dir of candidates) {
    const summary = readProjectSummary(dir, activeCanonical, lastOpenedMap, examplesRoot, dirtyExampleSlugs);
    if (summary) projects.push(summary);
  }

  projects.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (Boolean(a.isExample) !== Boolean(b.isExample)) return a.isExample ? 1 : -1;
    if (a.lastOpenedAt && b.lastOpenedAt && a.lastOpenedAt !== b.lastOpenedAt) {
      return b.lastOpenedAt.localeCompare(a.lastOpenedAt);
    }
    if (a.lastOpenedAt && !b.lastOpenedAt) return -1;
    if (!a.lastOpenedAt && b.lastOpenedAt) return 1;
    return a.title.localeCompare(b.title);
  });

  unattachedSiblings.sort((a, b) => a.name.localeCompare(b.name));

  return {
    activeGameDir: activeCanonical,
    defaultParentDir,
    defaultLocalLibraryPath: reg.defaultLocalLibraryPath || '',
    toolRoot,
    projects,
    unattachedSiblings,
  };
}

export function inspectExistingProject(
  gameDirRaw: string,
  opts: ProjectServiceOptions = {}
): InspectProjectResponse {
  const toolRoot = canonicalDir(opts.toolRoot || TOOL_ROOT);
  const resolved = resolveUserPath(gameDirRaw || '');
  const exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
  const gameDir = exists ? canonicalDir(resolved) : resolved;
  const isToolRoot = gameDir === toolRoot;
  const detectedSlug = slugifyProjectName(path.basename(gameDir));

  if (!exists) {
    return {
      ok: true,
      gameDir,
      exists: false,
      isToolRoot,
      hasStudioConfig: false,
      hasPipelineConfig: false,
      detectedTitle: humanizeFolderName(path.basename(gameDir)),
      detectedSlug,
      detectedEngine: 'custom',
      detectedGenre: 'other',
      detectedDataFormat: 'json',
      detectedAssetsDir: 'assets',
      detectedDataDir: 'data',
      detectedPlayCmd: [],
      detectedTabs: ['assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'],
      hasDataCodec: false,
      counts: { assetFiles: 0, dataFiles: 0 },
    };
  }

  const hasStudioConfig = fs.existsSync(path.join(gameDir, 'studio.config.json'));
  const hasPipelineConfig = fs.existsSync(path.join(gameDir, 'pipeline.config.json'));
  const detectedEngine = detectEngineForDir(gameDir);

  const assetExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.glb', '.gltf', '.ogg', '.wav', '.mp3', '.flac', '.m4a']);
  const dataExts = new Set(['.json', '.ron', '.toml', '.yaml', '.yml']);

  const assetsCandidates = ['assets', 'public/assets', 'static/assets', 'res', 'public', 'resources', 'src/assets'];
  const existingAssetDirs = assetsCandidates.filter((rel) => {
    const full = path.join(gameDir, rel);
    return fs.existsSync(full) && fs.statSync(full).isDirectory();
  });
  const detectedAssetsDir =
    existingAssetDirs.find((rel) => countFilesBounded(path.join(gameDir, rel), assetExts, 1).count > 0) ||
    existingAssetDirs[0] ||
    'assets';

  const dataCandidates = [
    'data',
    'config',
    'assets/data',
    'src/data',
    'src/config',
    'src/game/config',
    'src/game/data',
    'game/config',
    'game/data',
  ];
  const existingDataDirs = dataCandidates.filter((rel) => {
    const full = path.join(gameDir, rel);
    return fs.existsSync(full) && fs.statSync(full).isDirectory();
  });
  const detectedDataDir =
    existingDataDirs.find((rel) => countFilesBounded(path.join(gameDir, rel), dataExts, 1).count > 0) ||
    existingDataDirs[0] ||
    'data';

  const assetScan = countFilesBounded(path.join(gameDir, detectedAssetsDir), assetExts);
  const dataScan = countFilesBounded(path.join(gameDir, detectedDataDir), dataExts);

  const hasDataCodec =
    fs.existsSync(path.join(gameDir, 'target', 'debug', 'data_codec')) ||
    fs.existsSync(path.join(gameDir, 'crates', 'game_data', 'src', 'bin', 'data_codec.rs'));
  const detectedDataFormat: 'ron' | 'json' = dataScan.hasRon || hasDataCodec ? 'ron' : 'json';

  const detectedTabs: string[] = ['assets', 'tuning', 'levels'];
  if (hasAnyFilesInDir(path.join(gameDir, detectedDataDir, 'sprites'))) detectedTabs.push('sprites');
  if (hasAnyFilesInDir(path.join(gameDir, detectedDataDir, 'combat'))) detectedTabs.push('combat');
  detectedTabs.push('captures', 'performance', 'pipeline');

  let detectedPlayCmd = ENGINE_PRESETS[detectedEngine].playCmd
    ? [...ENGINE_PRESETS[detectedEngine].playCmd!]
    : [];
  if (detectedEngine === 'web' || detectedEngine === 'phaser' || detectedEngine === 'three') {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(gameDir, 'package.json'), 'utf-8')) as {
        scripts?: Record<string, string>;
      };
      if (pkg.scripts?.dev) {
        detectedPlayCmd =
          detectedEngine === 'phaser' || detectedEngine === 'three'
            ? ['npm', 'run', 'dev', '--', '--port', '5175']
            : ['npm', 'run', 'dev'];
      } else if (pkg.scripts?.start) {
        detectedPlayCmd = ['npm', 'start'];
      } else {
        detectedPlayCmd = [];
      }
    } catch {
      // keep preset default
    }
  }

  let detectedTitle = detectTitleForDir(gameDir);
  let detectedGenre = detectedTabs.includes('combat')
    ? '2d-action-roguelike'
    : detectedTabs.includes('sprites')
      ? '2d-platformer'
      : 'other';

  if (hasStudioConfig) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(gameDir, 'studio.config.json'), 'utf-8')
      ) as Partial<StudioConfig>;
      if (parsed.title) detectedTitle = parsed.title;
      if (parsed.genre) detectedGenre = parsed.genre;
    } catch {
      // ignore malformed existing config
    }
  }

  return {
    ok: true,
    gameDir,
    exists: true,
    isToolRoot,
    hasStudioConfig,
    hasPipelineConfig,
    detectedTitle,
    detectedSlug,
    detectedEngine,
    detectedGenre,
    detectedDataFormat,
    detectedAssetsDir,
    detectedDataDir,
    detectedPlayCmd,
    detectedTabs,
    hasDataCodec,
    counts: {
      assetFiles: assetScan.count,
      dataFiles: dataScan.count,
    },
  };
}

export function attachExistingProject(
  rawReq: AttachProjectRequest,
  opts: ProjectServiceOptions = {}
): {
  ok: true;
  gameDir: string;
  createdFiles: string[];
  config: StudioConfig;
  integrationPrompt: string;
} {
  const toolRoot = canonicalDir(opts.toolRoot || TOOL_ROOT);
  const resolved = resolveUserPath(rawReq.gameDir || '');
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw Object.assign(new Error(`Folder does not exist: ${resolved}`), { statusCode: 404 });
  }
  const gameDir = canonicalDir(resolved);
  if (gameDir === toolRoot) {
    throw Object.assign(new Error('Cannot attach the mise-maker tool repository itself.'), {
      statusCode: 400,
    });
  }

  const inspected = inspectExistingProject(gameDir, opts);
  const createdFiles: string[] = [];
  const studioCfgPath = path.join(gameDir, 'studio.config.json');
  const pipelineCfgPath = path.join(gameDir, 'pipeline.config.json');
  const capturesDir = path.join(gameDir, 'docs', 'captures');
  const localLibPath = (rawReq.localLibraryPath || '').trim();

  if (!fs.existsSync(capturesDir)) {
    fs.mkdirSync(capturesDir, { recursive: true });
    createdFiles.push('docs/captures/');
  }

  // Strictly non-destructive: never overwrite an existing studio.config.json
  if (!fs.existsSync(studioCfgPath)) {
    const slug = slugifyProjectName(path.basename(gameDir));
    const engine = ENGINE_PRESETS[rawReq.engine] || ENGINE_PRESETS.custom;
    const playCmd =
      Array.isArray(rawReq.playCmd) && rawReq.playCmd.length > 0
        ? rawReq.playCmd.map((s) => String(s).trim()).filter(Boolean)
        : engine.playCmd
          ? [...engine.playCmd]
          : [];
    const commands: NonNullable<StudioConfig['commands']> = {};
    if (playCmd.length > 0) commands.play = playCmd;
    if (engine.linterCmd) commands.linter = [...engine.linterCmd];

    const hasDataCodec =
      fs.existsSync(path.join(gameDir, 'target', 'debug', 'data_codec')) ||
      fs.existsSync(path.join(gameDir, 'crates', 'game_data', 'src', 'bin', 'data_codec.rs'));

    const studioObj: Omit<StudioConfig, 'gameDir'> = {
      project: slug,
      title: String(rawReq.title || '').trim() || humanizeFolderName(path.basename(gameDir)),
      genre: String(rawReq.genre || 'other').trim() || 'other',
      defaultLevel: 'default',
      assetsDir: String(rawReq.assetsDir || 'assets').trim() || 'assets',
      dataDir: String(rawReq.dataDir || 'data').trim() || 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      stagingDir: 'assets/_staging',
      bevyRemoteUrl: 'http://127.0.0.1:15702',
      tabs: normalizeTabsList(rawReq.tabs),
      capture: { ...DEFAULT_CAPTURE_CONFIG },
      dataFormat: rawReq.dataFormat === 'ron' ? 'ron' : 'json',
      ...(Object.keys(commands).length > 0 ? { commands } : {}),
      ...(rawReq.engine === 'bevy' && rawReq.dataFormat === 'ron' && hasDataCodec
        ? {
            codec: {
              bin: 'target/debug/data_codec',
              buildCmd: ['cargo', 'build', '-p', 'game_data', '--bin', 'data_codec'],
            },
          }
        : {}),
    };

    const tmp = `${studioCfgPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(studioObj, null, 2) + '\n', 'utf-8');
    fs.renameSync(tmp, studioCfgPath);
    createdFiles.push('studio.config.json');
  }

  if (rawReq.createPipelineConfig !== false && !fs.existsSync(pipelineCfgPath)) {
    const pipelineObj = structuredClone(DEFAULT_PIPELINE_CONFIG);
    if (localLibPath) {
      pipelineObj.sourcing.allow_local_library = true;
      pipelineObj.sourcing.local_library_path = localLibPath;
      pipelineObj.visual.default_tier = 'tier0-local-library';
      pipelineObj.audio.default_tier = 'tier0-local-library';
    }
    const tmp = `${pipelineCfgPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(pipelineObj, null, 2) + '\n', 'utf-8');
    fs.renameSync(tmp, pipelineCfgPath);
    createdFiles.push('pipeline.config.json');
  }

  let localInventoryCreated = false;
  if (localLibPath) {
    try {
      scanLocalAssetLibrary(localLibPath, path.join(gameDir, 'docs', 'local_asset_inventory.json'));
      createdFiles.push('docs/local_asset_inventory.json');
      localInventoryCreated = true;
    } catch {
      // Non-fatal if library path isn't reachable yet
    }
    if (!opts.skipRegistryWrite) {
      try {
        rememberDefaultLocalLibraryPath(localLibPath, { registryPath: opts.registryPath });
      } catch {
        // non-fatal
      }
    }
  }

  const resolvedCtx = loadStudioContextForDir(gameDir);

  if (rawReq.writeAgentDocs !== false) {
    const docFiles = writeAttachProjectAgentDocs(gameDir, {
      title: resolvedCtx.config.title,
      genre: resolvedCtx.config.genre,
      engine: rawReq.engine,
      dataFormat: resolvedCtx.config.dataFormat,
      assetsDir: resolvedCtx.config.assetsDir,
      dataDir: resolvedCtx.config.dataDir,
      toolRoot,
      localLibraryPath: localLibPath || undefined,
      appendHarnessPointers: rawReq.appendHarnessPointers !== false,
    });
    createdFiles.push(...docFiles);
  }

  if (!opts.skipRegistryWrite) {
    recordProjectOpened(resolvedCtx.gameDir, {
      registryPath: opts.registryPath,
      setAsLast: true,
    });
  }

  const integrationPrompt = buildAttachIntegrationPrompt(rawReq, inspected, {
    gameDir: resolvedCtx.gameDir,
    toolRoot,
    createdFiles,
    localInventoryCreated,
  });

  return {
    ok: true,
    gameDir: resolvedCtx.gameDir,
    createdFiles,
    config: resolvedCtx.config,
    integrationPrompt,
  };
}

function buildPipelineConfigFromRequest(req: CreateProjectRequest): PipelineConfig {
  const cfg = structuredClone(DEFAULT_PIPELINE_CONFIG);
  const localLibPath = (req.sourcing.local_library_path || '').trim();
  cfg.sourcing.local_library_path = localLibPath;
  cfg.sourcing.allow_local_library = Boolean(req.sourcing.allow_local_library && localLibPath);
  cfg.sourcing.allow_drive_reuse = Boolean(req.sourcing.allow_drive_reuse);
  cfg.sourcing.allow_open_source = Boolean(req.sourcing.allow_open_source);
  cfg.sourcing.allow_paid_packs = Boolean(req.sourcing.allow_paid_packs);
  cfg.sourcing.allow_ai_generation = Boolean(req.sourcing.allow_ai_generation);
  cfg.sourcing.sync_to_drive = Boolean(req.sourcing.sync_to_drive && req.sourcing.allow_drive_reuse);

  cfg.visual.default_tier = req.defaultVisualTier || 'tier0-opensource';
  cfg.audio.default_tier = req.defaultAudioTier || 'tier0-opensource';

  if (req.visualStyle === 'pixel-art') {
    cfg.visual.style_prefix = 'crisp pixel art, clean silhouette, flat albedo';
    cfg.visual.pixelize.size = 64;
    cfg.visual.pixelize.colors = 16;
    cfg.visual.pixelize.auto_cutout_bg = true;
  } else if (req.visualStyle === 'stylized-2d') {
    cfg.visual.style_prefix = 'clean stylized 2D game art, crisp silhouette, readable colors';
    cfg.visual.pixelize.size = 256;
    cfg.visual.pixelize.colors = 64;
    cfg.visual.pixelize.auto_cutout_bg = true;
  } else if (req.visualStyle === 'lowpoly-3d') {
    cfg.visual.style_prefix = 'stylized low-poly 3D game asset, clean topology, readable silhouette';
  } else if (req.visualStyle === 'other') {
    cfg.visual.style_prefix = (req.customVisualStyle || '').trim();
  } else {
    cfg.visual.style_prefix = 'minimalist geometric game art, high contrast, clean shapes';
  }

  // Tidy finishing tiers for styles that don't use pixel art sprite sheets
  const usesPixelSheets = req.visualStyle === 'pixel-art';
  cfg.target_tiers.visual = cfg.target_tiers.visual.map((tier) => {
    if (tier.value === 'pack-spritesheet' && !req.tabs.includes('sprites')) {
      return { ...tier, enabled: false };
    }
    if (tier.value === 'pixelize-cutout' && !usesPixelSheets && req.visualStyle !== 'stylized-2d') {
      return { ...tier, enabled: false };
    }
    return tier;
  });

  return cfg;
}

function buildStudioConfigFromRequest(req: CreateProjectRequest, slug: string): Omit<StudioConfig, 'gameDir'> {
  const engine = ENGINE_PRESETS[req.engine] || ENGINE_PRESETS.custom;
  const tabs = normalizeTabsList(req.tabs);

  const commands: NonNullable<StudioConfig['commands']> = {};
  if (engine.playCmd) commands.play = [...engine.playCmd];
  if (engine.linterCmd) commands.linter = [...engine.linterCmd];
  if (req.engine === 'bevy' && req.enableCaptureViews && engine.captureViewsCmd) {
    commands.captureViews = [...engine.captureViewsCmd];
  }

  const dataFormat: 'ron' | 'json' = req.engine === 'bevy' && req.dataFormat === 'ron' ? 'ron' : 'json';

  const out: Omit<StudioConfig, 'gameDir'> = {
    project: slug,
    title: req.title.trim() || slug,
    genre: resolveGenreSlug(req),
    defaultLevel: 'default',
    assetsDir: 'assets',
    dataDir: 'data',
    capturesDir: 'docs/captures',
    ledgerPath: 'docs/review_ledger.json',
    stagingDir: 'assets/_staging',
    bevyRemoteUrl: 'http://127.0.0.1:15702',
    tabs,
    capture: { ...DEFAULT_CAPTURE_CONFIG },
    dataFormat,
    ...(Object.keys(commands).length > 0 ? { commands } : {}),
  };

  if (req.engine === 'bevy' && dataFormat === 'ron') {
    out.codec = {
      bin: 'target/debug/data_codec',
      buildCmd: ['cargo', 'build', '-p', 'game_data', '--bin', 'data_codec'],
    };
  }

  return out;
}

export async function createNewProject(
  rawReq: CreateProjectRequest,
  opts: ProjectServiceOptions = {}
): Promise<CreateProjectResponse> {
  const toolRoot = opts.toolRoot || TOOL_ROOT;
  const title = String(rawReq.title || '').trim();
  const slug = String(rawReq.slug || '').trim() || slugifyProjectName(title);

  if (!title) {
    throw Object.assign(new Error('Project title is required.'), { statusCode: 400 });
  }
  if (!VALID_SLUG_RE.test(slug)) {
    throw Object.assign(
      new Error('Folder slug must be lowercase letters, numbers, hyphens, or underscores (1-64 chars).'),
      { statusCode: 400 }
    );
  }

  const parentDirRaw = String(rawReq.parentDir || '').trim() || path.resolve(toolRoot, '..');
  const parentDir = resolveUserPath(parentDirRaw);
  const targetDir = path.join(parentDir, slug);

  if (canonicalDir(targetDir) === canonicalDir(toolRoot)) {
    throw Object.assign(new Error('Cannot create a game directly inside the mise-maker repo.'), {
      statusCode: 400,
    });
  }

  const studioCfgPath = path.join(targetDir, 'studio.config.json');
  if (fs.existsSync(studioCfgPath)) {
    throw Object.assign(
      new Error(`A project already exists at ${targetDir} (studio.config.json found).`),
      { statusCode: 409 }
    );
  }

  const req: CreateProjectRequest = {
    ...rawReq,
    title,
    slug,
    parentDir,
  };

  const createdFiles: string[] = [];
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'docs', 'captures'), { recursive: true });
  createdFiles.push('assets/', 'data/', 'docs/captures/');

  const studioConfigObj = buildStudioConfigFromRequest(req, slug);
  fs.writeFileSync(studioCfgPath, JSON.stringify(studioConfigObj, null, 2) + '\n', 'utf-8');
  createdFiles.push('studio.config.json');

  const pipelineCfgPath = path.join(targetDir, 'pipeline.config.json');
  if (!fs.existsSync(pipelineCfgPath)) {
    const pipelineObj = buildPipelineConfigFromRequest(req);
    fs.writeFileSync(pipelineCfgPath, JSON.stringify(pipelineObj, null, 2) + '\n', 'utf-8');
    createdFiles.push('pipeline.config.json');
  }

  const gitignorePath = path.join(targetDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    const engine = ENGINE_PRESETS[req.engine] || ENGINE_PRESETS.custom;
    const giLines = [
      '# OS & temporary files',
      '.DS_Store',
      '*.tmp',
      'assets/_staging/',
      ...(engine.gitignoreLines.length > 0 ? ['', `# ${engine.label}`, ...engine.gitignoreLines] : []),
      '',
    ];
    fs.writeFileSync(gitignorePath, giLines.join('\n'), 'utf-8');
    createdFiles.push('.gitignore');
  }

  const MAX_REF_FILE_BYTES = 15 * 1024 * 1024;
  const savedReferenceFiles: Array<{ rel: string; note?: string }> = [];
  const rawFiles: ReferenceFileAttachment[] = Array.isArray(req.referenceFiles) ? req.referenceFiles : [];
  if (rawFiles.length > 0) {
    const refsDir = path.join(targetDir, 'docs', 'references');
    fs.mkdirSync(refsDir, { recursive: true });
    const usedNames = new Set<string>();
    for (const file of rawFiles) {
      if (!file || typeof file.name !== 'string' || typeof file.dataBase64 !== 'string') continue;
      const base = path.basename(file.name).replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '');
      if (!base) continue;
      const ext = path.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      let candidate = base;
      let suffix = 2;
      while (usedNames.has(candidate.toLowerCase()) || fs.existsSync(path.join(refsDir, candidate))) {
        candidate = `${stem}_${suffix++}${ext}`;
      }
      const stripped = file.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
      const buf = Buffer.from(stripped, 'base64');
      if (buf.length === 0 || buf.length > MAX_REF_FILE_BYTES) continue;
      fs.writeFileSync(path.join(refsDir, candidate), buf);
      usedNames.add(candidate.toLowerCase());
      const rel = `docs/references/${candidate}`;
      savedReferenceFiles.push({ rel, note: file.note });
      createdFiles.push(rel);
    }
  }

  const validLinks = (req.referenceLinks || []).filter(
    (l) => l && typeof l.urlOrTitle === 'string' && l.urlOrTitle.trim().length > 0
  );
  if (validLinks.length > 0 || savedReferenceFiles.length > 0) {
    const refMdLines: string[] = [
      `# ${req.title} — Reference Material & Inspirations`,
      '',
    ];
    if (validLinks.length > 0) {
      refMdLines.push('## Links & Inspirations');
      for (const l of validLinks) {
        const note = l.note?.trim() ? ` — ${l.note.trim()}` : '';
        refMdLines.push(`- ${l.urlOrTitle.trim()}${note}`);
      }
      refMdLines.push('');
    }
    if (savedReferenceFiles.length > 0) {
      refMdLines.push('## Attached Files');
      for (const f of savedReferenceFiles) {
        const note = f.note?.trim() ? ` — ${f.note.trim()}` : '';
        refMdLines.push(`- \`${f.rel}\`${note}`);
      }
      refMdLines.push('');
    }
    fs.writeFileSync(path.join(targetDir, 'docs', 'REFERENCES.md'), refMdLines.join('\n'), 'utf-8');
    createdFiles.push('docs/REFERENCES.md');
  }

  const localLibPath = (req.sourcing.local_library_path || '').trim();
  let localInventoryCreated = false;
  if (req.sourcing.allow_local_library && localLibPath) {
    try {
      scanLocalAssetLibrary(localLibPath, path.join(targetDir, 'docs', 'local_asset_inventory.json'));
      createdFiles.push('docs/local_asset_inventory.json');
      localInventoryCreated = true;
    } catch {
      // Non-fatal if library path isn't reachable yet
    }
    if (!opts.skipRegistryWrite) {
      try {
        rememberDefaultLocalLibraryPath(localLibPath, { registryPath: opts.registryPath });
      } catch {
        // non-fatal
      }
    }
  }

  const agentDocFiles = writeNewProjectAgentDocs(targetDir, {
    title: studioConfigObj.title,
    genre: studioConfigObj.genre,
    engine: req.engine,
    dataFormat: studioConfigObj.dataFormat,
    assetsDir: studioConfigObj.assetsDir,
    dataDir: studioConfigObj.dataDir,
    toolRoot,
    localLibraryPath: req.sourcing.allow_local_library ? localLibPath : undefined,
  });
  createdFiles.push(...agentDocFiles);

  let gitInitialized = false;
  if (req.initGit && !fs.existsSync(path.join(targetDir, '.git'))) {
    try {
      await execFileAsync('git', ['init'], { cwd: targetDir });
      gitInitialized = true;
    } catch {
      // git unavailable — non-fatal
      gitInitialized = false;
    }
  }

  const resolvedCtx = loadStudioContextForDir(targetDir);
  if (!opts.skipRegistryWrite) {
    recordProjectOpened(resolvedCtx.gameDir, {
      registryPath: opts.registryPath,
      setAsLast: false,
    });
  }

  const kickoffPrompt = buildKickoffPrompt(req, {
    gameDir: resolvedCtx.gameDir,
    toolRoot,
    savedReferenceFiles,
    localInventoryCreated,
  });

  const project: ProjectSummary = {
    project: resolvedCtx.config.project,
    title: resolvedCtx.config.title,
    genre: resolvedCtx.config.genre,
    gameDir: resolvedCtx.gameDir,
    tabs: resolvedCtx.config.tabs,
    dataFormat: resolvedCtx.config.dataFormat,
    active: false,
    lastOpenedAt: new Date().toISOString(),
  };

  return {
    ok: true,
    project,
    config: resolvedCtx.config,
    createdFiles,
    gitInitialized,
    kickoffPrompt,
  };
}
