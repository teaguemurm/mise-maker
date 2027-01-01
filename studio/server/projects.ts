import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { writeJsonAtomic } from './atomicFs.ts';
import {
  buildAttachIntegrationPrompt,
  buildKickoffPrompt,
  createDefaultProjectRequest,
  ENGINE_PRESETS,
  getDefaultTabsForEngine,
  modalityPoliciesEqual,
  resolveGenreSlug,
  resolveModalitySourcing,
  slugifyProjectName,
} from '../src/shared/projectPresets.ts';
import type {
  AttachProjectRequest,
  CreateProjectRequest,
  CreateProjectResponse,
  ImportedGddSummary,
  ImportedStarterAssetsSummary,
  InspectProjectResponse,
  ModalitySourcingPolicy,
  NewGameEngine,
  PipelineConfig,
  ProjectQueueSummary,
  ProjectSetupPromptPayload,
  ProjectsListPayload,
  ProjectSummary,
  ReferenceFileAttachment,
  RemoveProjectRequest,
  StudioConfig,
  UnattachedSiblingFolder,
} from '../src/shared/types.ts';
import { writeAttachProjectAgentDocs, writeNewProjectAgentDocs } from './agentDocs.ts';
import { importStarterAssetsIntoProject } from './assetSeedImport.ts';
import { scaffoldMinimalGodotStarter } from './godotTemplates.ts';
import {
  DEFAULT_CAPTURE_CONFIG,
  getProjectsRegistryPath,
  isBundledExampleDir,
  loadStudioContextForDir,
  normalizeTabsList,
  type ResolvedStudioContext,
  TOOL_ROOT,
} from './config.ts';
import { buildOpenReviewQueue, readLedgerReadOnlySync } from './ledger.ts';
import { scanLocalAssetLibrary } from './nodeAssetScanner.ts';
import { resolveContainedPath } from './security.ts';
import { DEFAULT_PIPELINE_CONFIG } from './pipeline.ts';
import { scaffoldUnityScripts } from './unityTemplates.ts';
import { pickViaXdgPortal } from './xdgPortal.ts';

const execFileAsync = promisify(execFile);
const VALID_SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
export const SETUP_PROMPT_REL_PATH = '.mise-maker/setup-prompt.md';

interface RegistryEntry {
  gameDir: string;
  lastOpenedAt: string;
}

interface ProjectsRegistry {
  lastGameDir?: string;
  defaultLocalLibraryPath?: string;
  hideDemos?: boolean;
  recent: RegistryEntry[];
  hidden?: string[];
}

export interface ProjectServiceOptions {
  toolRoot?: string;
  scanParentDir?: string;
  registryPath?: string;
  skipRegistryWrite?: boolean;
  apiPort?: number;
}

function resolveUserPath(raw: string): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return path.resolve(cleaned.replace(/^~(?=[/\\]|$)/, os.homedir()));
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
  pickViaPortal?: typeof pickViaXdgPortal;
}

export interface BrowseFsOptions {
  path?: string;
  includeFiles?: boolean;
  extensions?: string[];
  showHidden?: boolean;
  strict?: boolean;
}

export interface BrowseFsEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  size?: number;
  hasStudioConfig?: boolean;
}

export interface BrowseFsResult {
  ok: true;
  currentPath: string;
  parentPath: string | null;
  homePath: string;
  roots: Array<{ label: string; path: string }>;
  entries: BrowseFsEntry[];
  truncated: boolean;
}

const BROWSE_FS_MAX_ENTRIES = 1000;
const BROWSE_FS_MAX_CONFIG_CHECKS = 300;

/**
 * Lists directory metadata (never file contents) for the in-app folder/file browser
 * fallback when no native OS picker is available.
 */
export function browseFilesystem(opts: BrowseFsOptions = {}): BrowseFsResult {
  const rawPath = typeof opts.path === 'string' ? opts.path : '';
  if (rawPath.includes('\0')) {
    throw Object.assign(new Error('Invalid directory path.'), { statusCode: 400 });
  }

  let currentPath: string;
  if (opts.strict && rawPath.trim()) {
    const resolved = resolveUserPath(rawPath);
    if (!fs.existsSync(resolved)) {
      throw Object.assign(new Error(`Directory not found: ${resolved}`), { statusCode: 404 });
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(resolved);
    } catch (err) {
      throw Object.assign(
        new Error(`Cannot access directory "${resolved}": ${err instanceof Error ? err.message : String(err)}`),
        { statusCode: 403 }
      );
    }
    if (!st.isDirectory()) {
      throw Object.assign(new Error(`Not a directory: ${resolved}`), { statusCode: 400 });
    }
    currentPath = resolved;
  } else {
    currentPath = resolveExistingDirectoryHint(rawPath) || os.homedir();
  }

  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(currentPath, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EACCES' || code === 'EPERM') {
      throw Object.assign(new Error(`Permission denied reading "${currentPath}".`), { statusCode: 403 });
    }
    if (code === 'ENOENT') {
      throw Object.assign(new Error(`Directory not found: ${currentPath}`), { statusCode: 404 });
    }
    throw Object.assign(
      new Error(`Could not read directory "${currentPath}": ${err instanceof Error ? err.message : String(err)}`),
      { statusCode: 500 }
    );
  }

  const showHidden = Boolean(opts.showHidden);
  const includeFiles = Boolean(opts.includeFiles);
  const allowedExts = new Set(
    (opts.extensions || [])
      .map((e) => e.replace(/^\./, '').trim().toLowerCase())
      .filter((e) => /^[a-z0-9]+$/.test(e))
  );

  const dirs: BrowseFsEntry[] = [];
  const files: BrowseFsEntry[] = [];

  for (const ent of dirents) {
    const name = ent.name;
    if (!showHidden && name.startsWith('.')) continue;

    const fullPath = path.join(currentPath, name);
    let isDir = false;
    let isFile = false;
    let size: number | undefined;

    if (ent.isDirectory()) {
      isDir = true;
    } else if (ent.isFile()) {
      isFile = true;
    } else if (ent.isSymbolicLink()) {
      try {
        const st = fs.statSync(fullPath);
        if (st.isDirectory()) isDir = true;
        else if (st.isFile()) {
          isFile = true;
          size = st.size;
        }
      } catch {
        continue;
      }
    }

    if (isDir) {
      dirs.push({ name, path: fullPath, kind: 'dir' });
    } else if (isFile && includeFiles) {
      if (allowedExts.size > 0) {
        const ext = path.extname(name).replace(/^\./, '').toLowerCase();
        if (!allowedExts.has(ext)) continue;
      }
      if (size === undefined) {
        try {
          size = fs.statSync(fullPath).size;
        } catch {
          // leave size undefined if unreadable
        }
      }
      files.push({ name, path: fullPath, kind: 'file', size });
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const combined = [...dirs, ...files];
  const truncated = combined.length > BROWSE_FS_MAX_ENTRIES;
  const entries = truncated ? combined.slice(0, BROWSE_FS_MAX_ENTRIES) : combined;

  let checkedDirs = 0;
  for (const entry of entries) {
    if (entry.kind !== 'dir') continue;
    if (checkedDirs >= BROWSE_FS_MAX_CONFIG_CHECKS) break;
    checkedDirs++;
    try {
      if (fs.existsSync(path.join(entry.path, 'studio.config.json'))) {
        entry.hasStudioConfig = true;
      }
    } catch {
      // ignore stat failure
    }
  }

  const parsedParent = path.dirname(currentPath);
  const parentPath = parsedParent && parsedParent !== currentPath ? parsedParent : null;
  const homePath = os.homedir();
  const fsRoot = path.parse(currentPath).root || '/';

  const candidateRoots: Array<{ label: string; path: string }> = [
    { label: 'Home', path: homePath },
    { label: 'Projects', path: path.join(homePath, 'Projects') },
    { label: 'Desktop', path: path.join(homePath, 'Desktop') },
    { label: 'Documents', path: path.join(homePath, 'Documents') },
    { label: 'Downloads', path: path.join(homePath, 'Downloads') },
    { label: fsRoot === '/' ? 'Filesystem (/)' : fsRoot, path: fsRoot },
  ];

  const seenRoots = new Set<string>();
  const roots: Array<{ label: string; path: string }> = [];
  for (const r of candidateRoots) {
    const resolved = path.resolve(r.path);
    if (seenRoots.has(resolved)) continue;
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        seenRoots.add(resolved);
        roots.push({ label: r.label, path: resolved });
      }
    } catch {
      // skip inaccessible root shortcut
    }
  }

  return {
    ok: true,
    currentPath,
    parentPath,
    homePath,
    roots,
    entries,
    truncated,
  };
}

/**
 * Opens a native OS folder picker dialog (macOS Finder, Windows FolderBrowserDialog,
 * Linux zenity/kdialog/XDG Desktop Portal) and returns the selected absolute directory path.
 */
export interface PickFileOptions {
  prompt?: string;
  defaultPath?: string;
  extensions?: string[];
  multiple?: boolean;
}

export interface PickFileResult extends PickDirectoryResult {
  paths?: string[];
}

/**
 * Opens a native OS file picker dialog (e.g. for selecting one or more `.zip` asset packs on disk)
 * and returns the selected absolute file path(s).
 */
export async function pickFile(
  opts: PickFileOptions = {},
  deps: PickDirectoryDeps = {}
): Promise<PickFileResult> {
  const platform = deps.platform ?? process.platform;
  const run =
    deps.run ??
    ((cmd: string, args: string[], execOpts?: { env?: NodeJS.ProcessEnv }) =>
      execFileAsync(cmd, args, { env: execOpts?.env ?? process.env, maxBuffer: 1024 * 1024 }));

  const prompt = (opts.prompt || 'Select File').trim().slice(0, 160) || 'Select File';
  const startDir = resolveExistingDirectoryHint(opts.defaultPath);
  const multiple = Boolean(opts.multiple);
  const exts = (opts.extensions || ['zip'])
    .map((e) => e.replace(/^\./, '').trim().toLowerCase())
    .filter((e) => /^[a-z0-9]+$/.test(e));

  if (platform === 'darwin') {
    const typeClause = exts.length > 0 ? ` of type {${exts.map((e) => `"${e}"`).join(', ')}}` : '';
    const multiClause = multiple ? ' with multiple selections allowed' : '';
    const script = [
      'on run argv',
      '  set promptText to item 1 of argv',
      '  set startDir to item 2 of argv',
      '  activate',
      '  if startDir is not "" then',
      `    set chosen to choose file${typeClause} with prompt promptText default location (POSIX file startDir)${multiClause}`,
      '  else',
      `    set chosen to choose file${typeClause} with prompt promptText${multiClause}`,
      '  end if',
      ...(multiple
        ? [
            '  set outLines to {}',
            '  repeat with f in chosen',
            '    set end of outLines to POSIX path of f',
            '  end repeat',
            '  set AppleScript\'s text item delimiters to linefeed',
            '  return outLines as text',
          ]
        : ['  return POSIX path of chosen']),
      'end run',
    ].join('\n');
    try {
      const { stdout } = await run('osascript', ['-e', script, '--', prompt, startDir || '']);
      const paths = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((p) => path.resolve(p));
      if (paths.length === 0) return { ok: true, path: null, paths: [], cancelled: true };
      return { ok: true, path: paths[0], paths, cancelled: false };
    } catch (err) {
      const e = err as { stderr?: string; message?: string };
      const detail = `${e.stderr || ''} ${e.message || ''}`;
      if (detail.includes('-128') || /user cancel/i.test(detail)) {
        return { ok: true, path: null, paths: [], cancelled: true };
      }
      throw Object.assign(
        new Error(`Could not open macOS file picker: ${e.stderr?.trim() || e.message || String(err)}`),
        { statusCode: 500 }
      );
    }
  }

  if (platform === 'win32') {
    const filter =
      exts.length > 0
        ? `Archive Files (${exts.map((e) => `*.${e}`).join(';')})|${exts.map((e) => `*.${e}`).join(';')}|All Files (*.*)|*.*`
        : 'All Files (*.*)|*.*';
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
      '$dialog.Title = $env:DC_PICK_PROMPT',
      '$dialog.Filter = $env:DC_PICK_FILTER',
      ...(multiple ? ['$dialog.Multiselect = $true'] : []),
      'if ($env:DC_PICK_START) { $dialog.InitialDirectory = $env:DC_PICK_START }',
      ...(multiple
        ? ['if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.FileNames | ForEach-Object { Write-Output $_ } }']
        : ['if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.FileName }']),
    ].join('; ');
    try {
      const { stdout } = await run(
        'powershell.exe',
        ['-NoProfile', '-STA', '-Command', psScript],
        {
          env: {
            ...process.env,
            DC_PICK_PROMPT: prompt,
            DC_PICK_FILTER: filter,
            DC_PICK_START: startDir || '',
          },
        }
      );
      const paths = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((p) => path.resolve(p));
      if (paths.length === 0) return { ok: true, path: null, paths: [], cancelled: true };
      return { ok: true, path: paths[0], paths, cancelled: false };
    } catch (err) {
      const e = err as { stderr?: string; message?: string };
      throw Object.assign(
        new Error(`Could not open Windows file picker: ${e.stderr?.trim() || e.message || String(err)}`),
        { statusCode: 500 }
      );
    }
  }

  if (platform === 'linux') {
    const parseLines = (stdout: string): PickFileResult => {
      const paths = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((p) => path.resolve(p));
      if (paths.length === 0) return { ok: true, path: null, paths: [], cancelled: true };
      return { ok: true, path: paths[0], paths, cancelled: false };
    };

    const zenityArgs = ['--file-selection', `--title=${prompt}`];
    if (multiple) zenityArgs.push('--multiple', '--separator=\n');
    if (exts.length > 0) {
      zenityArgs.push(`--file-filter=${exts.map((e) => `*.${e}`).join(' ')}`);
    }
    if (startDir) {
      zenityArgs.push(`--filename=${startDir.endsWith('/') ? startDir : `${startDir}/`}`);
    }
    try {
      const { stdout } = await run('zenity', zenityArgs);
      return parseLines(stdout);
    } catch (err) {
      const e = err as { code?: number | string };
      if (e.code === 1) return { ok: true, path: null, paths: [], cancelled: true };
    }

    const kdialogArgs = [
      ...(multiple ? ['--multiple', '--separate-output'] : []),
      '--title',
      prompt,
      '--getopenfilename',
      startDir || os.homedir(),
      ...(exts.length > 0 ? [exts.map((e) => `*.${e}`).join(' ')] : []),
    ];
    try {
      const { stdout } = await run('kdialog', kdialogArgs);
      return parseLines(stdout);
    } catch (kErr) {
      const ke = kErr as { code?: number | string };
      if (ke.code === 1) return { ok: true, path: null, paths: [], cancelled: true };
    }

    try {
      const portalPick = deps.pickViaPortal ?? pickViaXdgPortal;
      return await portalPick({
        prompt,
        directory: false,
        multiple,
        defaultPath: startDir,
        extensions: exts,
      });
    } catch {
      throw Object.assign(
        new Error('No native Linux file picker available (tried zenity, kdialog, and XDG Desktop Portal).'),
        { statusCode: 501, code: 'NO_NATIVE_PICKER' }
      );
    }
  }

  throw Object.assign(new Error(`Native file picker is not supported on ${platform}.`), { statusCode: 501 });
}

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
    const parseDir = (stdout: string): PickDirectoryResult => {
      const picked = stdout.trim();
      if (!picked) return { ok: true, path: null, cancelled: true };
      return { ok: true, path: path.resolve(picked), cancelled: false };
    };

    const zenityArgs = ['--file-selection', '--directory', `--title=${prompt}`];
    if (startDir) {
      zenityArgs.push(`--filename=${startDir.endsWith('/') ? startDir : `${startDir}/`}`);
    }
    try {
      const { stdout } = await run('zenity', zenityArgs);
      return parseDir(stdout);
    } catch (err) {
      const e = err as { code?: number | string };
      if (e.code === 1) return { ok: true, path: null, cancelled: true };
    }

    try {
      const { stdout } = await run('kdialog', [
        '--getexistingdirectory',
        startDir || os.homedir(),
        '--title',
        prompt,
      ]);
      return parseDir(stdout);
    } catch (kErr) {
      const ke = kErr as { code?: number | string };
      if (ke.code === 1) return { ok: true, path: null, cancelled: true };
    }

    try {
      const portalPick = deps.pickViaPortal ?? pickViaXdgPortal;
      const result = await portalPick({
        prompt,
        directory: true,
        defaultPath: startDir,
      });
      return { ok: true, path: result.path, cancelled: result.cancelled };
    } catch {
      throw Object.assign(
        new Error('No native Linux folder picker available (tried zenity, kdialog, and XDG Desktop Portal).'),
        { statusCode: 501, code: 'NO_NATIVE_PICKER' }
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
      ...(typeof parsed.hideDemos === 'boolean' ? { hideDemos: parsed.hideDemos } : {}),
      recent,
      ...(hidden.length > 0 ? { hidden } : {}),
    };
  } catch {
    return { recent: [] };
  }
}

function writeRegistryAtomic(registryPath: string, data: ProjectsRegistry): void {
  writeJsonAtomic(registryPath, data, { dirMode: 0o700 });
}

export function recordProjectOpened(
  gameDir: string,
  opts: { registryPath?: string; setAsLast?: boolean; toolRoot?: string } = {}
): void {
  const registryPath = opts.registryPath || getProjectsRegistryPath();
  const toolRoot = opts.toolRoot || TOOL_ROOT;
  const resolved = canonicalDir(gameDir);
  const reg = readRegistry(registryPath);
  const now = new Date().toISOString();
  const filtered = reg.recent.filter((r) => canonicalDir(r.gameDir) !== resolved);
  const nextHidden = (reg.hidden || []).filter((h) => canonicalDir(h) !== resolved);
  // While demos are hidden, opening a demo should not hijack lastGameDir away from the user's project
  const skipLastForHiddenDemo = reg.hideDemos === true && isBundledExampleDir(resolved, toolRoot);
  const next: ProjectsRegistry = {
    lastGameDir: opts.setAsLast === false || skipLastForHiddenDemo ? reg.lastGameDir : resolved,
    defaultLocalLibraryPath: reg.defaultLocalLibraryPath,
    ...(typeof reg.hideDemos === 'boolean' ? { hideDemos: reg.hideDemos } : {}),
    recent: [{ gameDir: resolved, lastOpenedAt: now }, ...filtered].slice(0, 24),
    ...(nextHidden.length > 0 ? { hidden: nextHidden } : {}),
  };
  writeRegistryAtomic(registryPath, next);
}

export function setProjectsHideDemos(
  hideDemos: boolean,
  opts: ProjectServiceOptions = {}
): boolean {
  const registryPath = opts.registryPath || getProjectsRegistryPath();
  const toolRoot = opts.toolRoot || TOOL_ROOT;
  const reg = readRegistry(registryPath);
  let nextLast = reg.lastGameDir;
  if (hideDemos && nextLast && isBundledExampleDir(nextLast, toolRoot)) {
    const hiddenSet = new Set((reg.hidden || []).map((h) => canonicalDir(h)));
    const fallback = reg.recent.find((r) => {
      const canon = canonicalDir(r.gameDir);
      return (
        !hiddenSet.has(canon) &&
        !isBundledExampleDir(canon, toolRoot) &&
        fs.existsSync(path.join(canon, 'studio.config.json'))
      );
    });
    nextLast = fallback ? canonicalDir(fallback.gameDir) : undefined;
  }
  const next: ProjectsRegistry = {
    ...(nextLast ? { lastGameDir: nextLast } : {}),
    ...(reg.defaultLocalLibraryPath ? { defaultLocalLibraryPath: reg.defaultLocalLibraryPath } : {}),
    hideDemos: Boolean(hideDemos),
    recent: reg.recent,
    ...(reg.hidden && reg.hidden.length > 0 ? { hidden: reg.hidden } : {}),
  };
  writeRegistryAtomic(registryPath, next);
  return Boolean(hideDemos);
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
      ...(typeof reg.hideDemos === 'boolean' ? { hideDemos: reg.hideDemos } : {}),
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

function readProjectQueueSummary(gameDir: string, ledgerPathRel?: string): ProjectQueueSummary {
  const rel = typeof ledgerPathRel === 'string' && ledgerPathRel.trim() ? ledgerPathRel.trim() : 'docs/review_ledger.json';
  try {
    const ledgerPath = resolveContainedPath(gameDir, rel, {
      label: 'studio.config.json ledgerPath',
      mustExist: false,
    });
    if (!fs.existsSync(ledgerPath)) {
      return { reVerify: 0, forAgent: 0, total: 0 };
    }
    const ledger = readLedgerReadOnlySync(ledgerPath);
    const q = buildOpenReviewQueue(ledger, 'all', { includeReReview: false });
    const reVerify = q.awaiting_human_verification.total;
    const forAgent = q.totalOpenCount;
    return {
      reVerify,
      forAgent,
      total: reVerify + forAgent,
    };
  } catch {
    return { reVerify: 0, forAgent: 0, total: 0 };
  }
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
    const queue = readProjectQueueSummary(canon, parsed.ledgerPath);
    return {
      project,
      title: parsed.title || project,
      genre: parsed.genre || 'other',
      gameDir: canon,
      tabs: Array.isArray(parsed.tabs) && parsed.tabs.length > 0 ? parsed.tabs : ['assets', 'pipeline'],
      dataFormat: parsed.dataFormat === 'ron' ? 'ron' : 'json',
      active: canon === activeCanonical,
      lastOpenedAt: lastOpenedMap.get(canon),
      ...(isExample ? { isExample: true } : {}),
      ...(demoDirty ? { demoDirty: true } : {}),
      ...(parsed.demo ? { demo: parsed.demo } : {}),
      queue,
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

function isUnityProjectDir(dirPath: string): boolean {
  if (fs.existsSync(path.join(dirPath, 'ProjectSettings', 'ProjectVersion.txt'))) return true;
  if (
    fs.existsSync(path.join(dirPath, 'Assets')) &&
    fs.existsSync(path.join(dirPath, 'Packages', 'manifest.json'))
  ) {
    return true;
  }
  return false;
}

function readUnityEditorVersion(dirPath: string): string | undefined {
  try {
    const versionFile = path.join(dirPath, 'ProjectSettings', 'ProjectVersion.txt');
    if (!fs.existsSync(versionFile)) return undefined;
    const text = fs.readFileSync(versionFile, 'utf-8');
    const m = text.match(/^m_EditorVersion:\s*(.+)$/m);
    return m?.[1]?.trim() ? `Unity ${m[1].trim()}` : undefined;
  } catch {
    return undefined;
  }
}

function detectEngineForDir(dirPath: string): NewGameEngine {
  if (isUnityProjectDir(dirPath)) return 'unity';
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
    const unitySettings = path.join(dirPath, 'ProjectSettings', 'ProjectSettings.asset');
    if (fs.existsSync(unitySettings)) {
      const text = fs.readFileSync(unitySettings, 'utf-8');
      const m = text.match(/^\s*productName:\s*(.+)$/m);
      const raw = m?.[1]?.trim().replace(/^["']|["']$/g, '');
      if (raw && raw.length > 0 && raw !== 'New Unity Project') return raw;
    }
  } catch {
    // ignore
  }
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
  const skip = new Set([
    '.git',
    'node_modules',
    'target',
    '_staging',
    '.godot',
    'dist',
    'bin',
    'obj',
    'Obj',
    'Library',
    'Temp',
    'Logs',
    'UserSettings',
    'Builds',
  ]);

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
  if (isUnityProjectDir(dirPath)) return true;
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
    ...(typeof reg.hideDemos === 'boolean' ? { hideDemos: reg.hideDemos } : {}),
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
  const detectedEngineVersion = detectedEngine === 'unity' ? readUnityEditorVersion(gameDir) : undefined;

  const assetExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.glb', '.gltf', '.fbx', '.obj', '.ogg', '.wav', '.mp3', '.flac', '.m4a']);
  const dataExts = new Set(['.json', '.ron', '.toml', '.yaml', '.yml']);

  const assetsCandidates =
    detectedEngine === 'unity'
      ? ['Assets', 'Assets/Art', 'Assets/Audio', 'assets']
      : ['assets', 'Assets', 'public/assets', 'static/assets', 'res', 'public', 'resources', 'src/assets'];
  const existingAssetDirs = assetsCandidates.filter((rel) => {
    const full = path.join(gameDir, rel);
    return fs.existsSync(full) && fs.statSync(full).isDirectory();
  });
  const detectedAssetsDir =
    existingAssetDirs.find((rel) => countFilesBounded(path.join(gameDir, rel), assetExts, 1).count > 0) ||
    existingAssetDirs[0] ||
    (detectedEngine === 'unity' ? 'Assets' : 'assets');

  const dataCandidates =
    detectedEngine === 'unity'
      ? ['Assets/StreamingAssets', 'Assets/Resources', 'Assets/Data', 'data', 'config']
      : [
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

  const baseTabs = getDefaultTabsForEngine(detectedEngine);
  const detectedTabs: string[] = baseTabs.filter((t) => t !== 'captures' && t !== 'performance' && t !== 'pipeline');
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
    ...(detectedEngineVersion ? { detectedEngineVersion } : {}),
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

    const assetsDirClean = (String(rawReq.assetsDir || 'assets').trim() || 'assets').replace(/\\/g, '/').replace(/\/+$/, '');
    const studioObj: Partial<Omit<StudioConfig, 'gameDir'>> = {
      project: slug,
      title: String(rawReq.title || '').trim() || humanizeFolderName(path.basename(gameDir)),
      genre: String(rawReq.genre || 'other').trim() || 'other',
      engine: rawReq.engine,
      defaultLevel: 'default',
      assetsDir: assetsDirClean,
      dataDir: String(rawReq.dataDir || 'data').trim() || 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      stagingDir: `${assetsDirClean}/_staging`,
      ...(rawReq.engine === 'bevy' ? { bevyRemoteUrl: 'http://127.0.0.1:15702' } : {}),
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

    writeJsonAtomic(studioCfgPath, studioObj);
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
    writeJsonAtomic(pipelineCfgPath, pipelineObj);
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
    apiPort: opts.apiPort,
    createdFiles,
    localInventoryCreated,
  });

  if (rawReq.writeAgentDocs !== false) {
    const setupPromptPath = path.join(gameDir, SETUP_PROMPT_REL_PATH);
    if (!fs.existsSync(setupPromptPath)) {
      fs.mkdirSync(path.dirname(setupPromptPath), { recursive: true });
      fs.writeFileSync(setupPromptPath, integrationPrompt, 'utf-8');
      createdFiles.push(SETUP_PROMPT_REL_PATH);
    }
  }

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
  const hasSeedAssets = Boolean(
    (req.assetSourcePath || req.sourcing.local_library_path || '').trim() ||
      (req.assetSourcePaths && req.assetSourcePaths.some((p) => p.trim())) ||
      req.assetZipUpload ||
      (req.assetZipUploads && req.assetZipUploads.length > 0)
  );
  const strictOnly = Boolean(hasSeedAssets && req.strictProvidedAssetsOnly);
  const zeroPolicy: ModalitySourcingPolicy = {
    allow_open_source: false,
    allow_paid_packs: false,
    allow_ai_generation: false,
  };
  const visualPolicy = strictOnly ? zeroPolicy : resolveModalitySourcing(req.sourcing, 'visual');
  const audioPolicy = strictOnly ? zeroPolicy : resolveModalitySourcing(req.sourcing, 'audio');

  // Starter asset folders/.zips provided during creation are copied into the game folder — never stored as a live external link
  cfg.sourcing.local_library_path = '';
  cfg.sourcing.allow_local_library = false;
  cfg.sourcing.allow_open_source = visualPolicy.allow_open_source || audioPolicy.allow_open_source;
  cfg.sourcing.allow_paid_packs = visualPolicy.allow_paid_packs || audioPolicy.allow_paid_packs;
  cfg.sourcing.allow_ai_generation = visualPolicy.allow_ai_generation || audioPolicy.allow_ai_generation;
  if (!strictOnly && !modalityPoliciesEqual(visualPolicy, audioPolicy)) {
    cfg.sourcing.by_modality = { visual: visualPolicy, audio: audioPolicy };
  } else {
    delete cfg.sourcing.by_modality;
  }

  const explicitVisualTier = (req.defaultVisualTier || '').trim();
  const explicitAudioTier = (req.defaultAudioTier || '').trim();
  cfg.visual.default_tier = strictOnly
    ? ''
    : explicitVisualTier && explicitVisualTier !== 'tier0-local-library'
      ? explicitVisualTier
      : '';
  cfg.audio.default_tier = strictOnly
    ? ''
    : explicitAudioTier && explicitAudioTier !== 'tier0-local-library'
      ? explicitAudioTier
      : '';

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

  // Sync target_tiers.*.enabled with per-modality sourcing toggles so pipeline.config.json matches the wizard 1:1
  const usesPixelSheets = req.visualStyle === 'pixel-art';
  const syncTierEnabled = <T extends { enabled: boolean; kind?: string }>(
    tier: T,
    policy: ModalitySourcingPolicy
  ): T => {
    if (tier.kind === 'source_local') return { ...tier, enabled: Boolean(cfg.sourcing.allow_local_library) };
    if (tier.kind === 'source_open') return { ...tier, enabled: Boolean(policy.allow_open_source) };
    if (tier.kind === 'source_paid') return { ...tier, enabled: Boolean(policy.allow_paid_packs) };
    if (tier.kind === 'ai_gen') return { ...tier, enabled: Boolean(policy.allow_ai_generation) };
    return tier;
  };
  cfg.target_tiers.visual = cfg.target_tiers.visual.map((tier) => {
    const synced = syncTierEnabled(tier, visualPolicy);
    if (synced.value === 'pack-spritesheet' && !req.tabs.includes('sprites')) {
      return { ...synced, enabled: false };
    }
    if (synced.value === 'pixelize-cutout' && !usesPixelSheets && req.visualStyle !== 'stylized-2d') {
      return { ...synced, enabled: false };
    }
    return synced;
  });
  cfg.target_tiers.audio = cfg.target_tiers.audio.map((tier) => syncTierEnabled(tier, audioPolicy));
  cfg.target_tiers.model = cfg.target_tiers.model.map((tier) => syncTierEnabled(tier, visualPolicy));

  return cfg;
}

function buildStudioConfigFromRequest(
  req: CreateProjectRequest,
  slug: string
): Omit<StudioConfig, 'gameDir' | 'bevyRemoteUrl'> & { bevyRemoteUrl?: string } {
  const engine = ENGINE_PRESETS[req.engine] || ENGINE_PRESETS.custom;

  const commands: NonNullable<StudioConfig['commands']> = {};
  if (engine.playCmd) commands.play = [...engine.playCmd];
  if (engine.linterCmd) commands.linter = [...engine.linterCmd];
  if (req.engine === 'bevy' && req.enableCaptureViews && engine.captureViewsCmd) {
    commands.captureViews = [...engine.captureViewsCmd];
  }

  const dataFormat: 'ron' | 'json' = req.engine === 'bevy' && req.dataFormat === 'ron' ? 'ron' : 'json';

  const isUnity = req.engine === 'unity';
  const assetsDir = isUnity ? 'Assets' : 'assets';
  const dataDir = isUnity ? 'Assets/StreamingAssets' : 'data';
  const stagingDir = isUnity ? 'Assets/_Staging' : 'assets/_staging';
  const effectiveTabs = normalizeTabsList(
    req.tabs && req.tabs.length > 0 ? req.tabs : getDefaultTabsForEngine(req.engine)
  );

  const out: Omit<StudioConfig, 'gameDir' | 'bevyRemoteUrl'> & { bevyRemoteUrl?: string } = {
    project: slug,
    title: req.title.trim() || slug,
    genre: resolveGenreSlug(req),
    engine: req.engine,
    defaultLevel: 'default',
    assetsDir,
    dataDir,
    capturesDir: 'docs/captures',
    ledgerPath: 'docs/review_ledger.json',
    stagingDir,
    ...(req.engine === 'bevy' ? { bevyRemoteUrl: 'http://127.0.0.1:15702' } : {}),
    tabs: effectiveTabs,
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

function scaffoldMinimalWebStarter(
  targetDir: string,
  req: CreateProjectRequest,
  slug: string
): string[] {
  const created: string[] = [];
  const writeIfMissing = (rel: string, content: string) => {
    const full = path.join(targetDir, rel);
    if (fs.existsSync(full)) return;
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
    created.push(rel);
  };

  const isThree = req.engine === 'three';
  const pkg = {
    name: slug,
    private: true,
    version: '0.1.0',
    type: 'module',
    scripts: {
      dev: 'vite --host 127.0.0.1',
      build: 'tsc --noEmit && vite build',
      typecheck: 'tsc --noEmit',
      mise: 'node .mise-maker/launch.mjs',
    },
    dependencies: isThree ? { three: '^0.187.0' } : { phaser: '^3.88.2' },
    devDependencies: {
      ...(isThree ? { '@types/three': '^0.187.0' } : {}),
      typescript: '^5.8.2',
      vite: '^6.2.0',
    },
  };
  writeIfMissing('package.json', JSON.stringify(pkg, null, 2) + '\n');

  writeIfMissing(
    'tsconfig.json',
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          skipLibCheck: true,
        },
        include: ['src'],
      },
      null,
      2
    ) + '\n'
  );

  writeIfMissing(
    'vite.config.ts',
    `import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

function serveStudioDirsPlugin(): Plugin {
  return {
    name: 'mise-maker-static-dirs',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawPath = (req.url || '/').split('?')[0];
        let pathname: string;
        try {
          pathname = decodeURIComponent(rawPath);
        } catch {
          return next();
        }
        const subRoot = pathname.startsWith('/assets/')
          ? path.join(ROOT, 'assets')
          : pathname.startsWith('/data/')
            ? path.join(ROOT, 'data')
            : null;
        if (!subRoot) return next();
        const candidate = path.resolve(ROOT, pathname.replace(/^\\/+/, ''));
        if (!fs.existsSync(candidate) || !fs.existsSync(subRoot)) return next();
        let realRoot: string;
        let realFile: string;
        try {
          realRoot = fs.realpathSync(subRoot);
          realFile = fs.realpathSync(candidate);
        } catch {
          return next();
        }
        if (!realFile.startsWith(realRoot + path.sep) || !fs.statSync(realFile).isFile()) return next();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME[path.extname(realFile).toLowerCase()] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(realFile).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [serveStudioDirsPlugin()],
  server: { host: '127.0.0.1', port: 5175, strictPort: false },
});
`
  );

  const escapeHtml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const safeHtmlTitle = escapeHtml(req.title);
  const safeJsTitle = JSON.stringify(`${req.title} — Starter Ready (press \\ to capture)`);
  const safeJsSlug = JSON.stringify(slug);

  writeIfMissing(
    'index.html',
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeHtmlTitle}</title>
    <style>html,body,#app{margin:0;width:100%;height:100%;overflow:hidden;background:#0f172a;color:#f8fafc;font-family:system-ui,sans-serif;}</style>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`
  );

  writeIfMissing(
    'src/miseBridge.ts',
    `export interface MiseCheckpointDescriptor {
  id: string;
  label: string;
  scene?: string;
  description?: string;
}

export interface MiseSceneEvent {
  type: 'transform' | 'data_saved' | 'live_command' | 'capture_config';
  file?: string;
  entityId?: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  method?: string;
  params?: Record<string, unknown>;
  capture?: { silentHotkey?: string; pauseHotkey?: string; includeUi?: boolean };
}

function decodeBootJumpParam(): Record<string, unknown> | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('mise_jump');
    if (!raw) return null;
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

interface MiseBrowserBridgeModule {
  captureAndUpload: (opts: {
    apiUrl: string;
    canvas?: HTMLCanvasElement | null;
    renderFrame?: () => void;
    captureBasePng?: () => string | Promise<string>;
    namePrefix?: string;
    project?: string;
    paused?: boolean;
    source?: 'hotkey' | 'studio';
    includeUi?: boolean;
    getMeta?: () => Record<string, unknown>;
    showPopup?: boolean;
  }) => Promise<{ ok: boolean; rel?: string; error?: string }>;
  fetchCaptureConfig: (apiUrl: string) => Promise<{
    silentHotkey: string;
    pauseHotkey: string;
    includeUi: boolean;
  }>;
}

const DEFAULT_API = 'http://127.0.0.1:4174';

export function attachMiseBridge(opts: {
  project: string;
  engine: 'three' | 'phaser';
  apiUrl?: string;
  canvas?: HTMLCanvasElement | null;
  renderFrame?: () => void;
  capturePng: () => string | Promise<string>;
  getMeta: () => Record<string, unknown>;
  getLiveState?: () => Record<string, unknown>;
  checkpoints?: MiseCheckpointDescriptor[];
  onVerifyJump?: (target: Record<string, unknown>) => void;
  onSceneEvent?: (ev: MiseSceneEvent) => void;
}) {
  const resolveApiUrl = () => {
    try {
      const param = new URLSearchParams(window.location.search).get('miseApi');
      if (param && /^https?:\\/\\/(127\\.0\\.0\\.1|localhost)(:\\d+)?$/i.test(param.trim())) {
        return param.trim().replace(/\\/+$/, '');
      }
    } catch {}
    return DEFAULT_API;
  };
  const API = (opts.apiUrl || resolveApiUrl()).replace(/\\/+$/, '');
  const bootJump = decodeBootJumpParam();
  let consumedBootJump = Boolean(bootJump && opts.onVerifyJump);
  let captureCfg = { silentHotkey: 'Backslash', pauseHotkey: 'F10', includeUi: true };
  let helperPromise: Promise<MiseBrowserBridgeModule | null> | null = null;

  const loadHelper = (): Promise<MiseBrowserBridgeModule | null> => {
    if (!helperPromise) {
      helperPromise = (import(/* @vite-ignore */ \`\${API}/api/bridge/browser.js\`) as Promise<MiseBrowserBridgeModule>).catch(
        () => {
          helperPromise = null;
          return null;
        }
      );
    }
    return helperPromise;
  };

  const syncCaptureConfig = () => {
    void loadHelper().then(async (helper) => {
      if (!helper) return;
      const cfg = await helper.fetchCaptureConfig(API);
      captureCfg = {
        silentHotkey: cfg.silentHotkey || 'Backslash',
        pauseHotkey: cfg.pauseHotkey || 'F10',
        includeUi: cfg.includeUi !== false,
      };
    });
  };
  syncCaptureConfig();

  const sendCapture = async (
    paused: boolean,
    overrideOpts?: { source?: 'hotkey' | 'studio'; namePrefix?: string; includeUi?: boolean }
  ) => {
    const includeUi =
      typeof overrideOpts?.includeUi === 'boolean' ? overrideOpts.includeUi : captureCfg.includeUi;
    const helper = await loadHelper();
    if (helper) {
      await helper.captureAndUpload({
        apiUrl: API,
        canvas: opts.canvas,
        renderFrame: opts.renderFrame,
        captureBasePng: opts.capturePng,
        namePrefix: overrideOpts?.namePrefix || opts.project,
        project: opts.project,
        paused,
        source: overrideOpts?.source || 'hotkey',
        includeUi,
        getMeta: opts.getMeta,
        showPopup: true,
      });
      return;
    }
    const pngBase64 = await opts.capturePng();
    if (!pngBase64) return;
    await fetch(\`\${API}/api/captures/ingest\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pngBase64,
        namePrefix: overrideOpts?.namePrefix || opts.project,
        project: opts.project,
        meta: {
          captured_at: new Date().toISOString(),
          source: overrideOpts?.source || 'hotkey',
          paused_on_capture: paused,
          ...opts.getMeta(),
        },
      }),
    }).catch(() => {});
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (e.code === captureCfg.silentHotkey) {
      e.preventDefault();
      void sendCapture(false, { source: 'hotkey' });
    } else if (e.code === captureCfg.pauseHotkey) {
      e.preventDefault();
      void sendCapture(true, { source: 'hotkey' });
    }
  };
  window.addEventListener('keydown', onKey);
  const pushState = () => {
    if (!opts.getLiveState) return;
    const rawState = opts.getLiveState();
    const rawCaps = Array.isArray(rawState.capabilities) ? (rawState.capabilities as string[]) : [];
    const capabilities =
      opts.onVerifyJump && !rawCaps.includes('jump_to')
        ? [...rawCaps, 'jump_to']
        : rawCaps;
    void fetch(\`\${API}/api/game/live-state\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: opts.project,
        engine: opts.engine,
        ...rawState,
        capabilities,
        ...(opts.checkpoints?.length ? { checkpoints: opts.checkpoints } : {}),
        ...(consumedBootJump ? { consumed_boot_jump: true } : {}),
      }),
    }).catch(() => {});
  };
  if (bootJump && opts.onVerifyJump) {
    queueMicrotask(() => opts.onVerifyJump?.(bootJump));
  }
  const es = typeof EventSource !== 'undefined' ? new EventSource(\`\${API}/api/scene/events\`) : null;
  if (es) {
    es.onopen = () => {
      pushState();
      syncCaptureConfig();
    };
    es.onmessage = (raw) => {
      try {
        const msg = JSON.parse(raw.data) as MiseSceneEvent;
        if (msg.type === 'capture_config' && msg.capture) {
          if (typeof msg.capture.silentHotkey === 'string') captureCfg.silentHotkey = msg.capture.silentHotkey;
          if (typeof msg.capture.pauseHotkey === 'string') captureCfg.pauseHotkey = msg.capture.pauseHotkey;
          if (typeof msg.capture.includeUi === 'boolean') captureCfg.includeUi = msg.capture.includeUi;
        }
        if (msg.type === 'live_command' && msg.method === 'mise/snap_capture') {
          void sendCapture(Boolean(msg.params?.pause), {
            source: 'studio',
            namePrefix: typeof msg.params?.namePrefix === 'string' ? msg.params.namePrefix : undefined,
            includeUi: typeof msg.params?.includeUi === 'boolean' ? msg.params.includeUi : undefined,
          });
        } else if (msg.type === 'live_command' && msg.method === 'mise/jump_to' && opts.onVerifyJump) {
          opts.onVerifyJump(msg.params || {});
          pushState();
        }
        opts.onSceneEvent?.(msg);
      } catch {}
    };
  }
  const hb = opts.getLiveState ? window.setInterval(pushState, 4000) : null;
  pushState();
  return {
    capture: sendCapture,
    dispose: () => {
      window.removeEventListener('keydown', onKey);
      if (hb !== null) window.clearInterval(hb);
      es?.close();
    },
  };
}
`
  );

  if (isThree) {
    writeIfMissing(
      'data/scenes/starter.json',
      JSON.stringify(
        {
          id: 'starter',
          name: `${req.title} — Starter Scene`,
          dimension: '3d',
          unitSize: 1,
          rotationUnit: 'deg',
          objects: [
            { id: 'player_spawn', label: 'Player Start', kind: 'player', shape: 'spawn', position: [0, 0, 2], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#58d1eb' },
            { id: 'center_block', label: 'Center Block', kind: 'architecture', shape: 'box', position: [0, 0, -2], rotation: [0, 0, 0], scale: [2, 1, 2], color: '#c7b89e' },
            { id: 'key_light', label: 'Warm Key Light', kind: 'light', shape: 'light', position: [5, 8, 5], color: '#fff1d0', lightIntensity: 2 },
          ],
        },
        null,
        2
      ) + '\n'
    );
    writeIfMissing(
      'src/main.ts',
      `import * as THREE from 'three';
import { attachMiseBridge } from './miseBridge';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
document.getElementById('app')!.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#132238');
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(0, 6, 9);
camera.lookAt(0, 0, 0);

scene.add(new THREE.HemisphereLight('#c7e0ff', '#1e293b', 1)); // @mise-floor
const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), new THREE.MeshStandardMaterial({ color: '#334155' })); // @mise-floor
floor.rotation.x = -Math.PI / 2;
scene.add(floor);

const world = new THREE.Group();
scene.add(world);

async function rebuildScene() {
  world.clear();
  const data = await fetch('/data/scenes/starter.json', { cache: 'no-store' }).then((r) => r.json());
  for (const o of data.objects || []) {
    if (o.kind === 'light') {
      const l = new THREE.PointLight(o.color || '#ffffff', (o.lightIntensity || 2) * 5);
      l.position.set(o.position[0], o.position[1], o.position[2]);
      world.add(l);
      continue;
    }
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: o.color || '#58d1eb' })); // @mise-decor
    m.position.set(o.position[0], (o.position[1] || 0) + 0.5, o.position[2]);
    if (o.scale) m.scale.set(o.scale[0], o.scale[1], o.scale[2]);
    world.add(m);
  }
}

attachMiseBridge({
  project: ${safeJsSlug},
  engine: 'three',
  canvas: renderer.domElement,
  renderFrame: () => renderer.render(scene, camera),
  capturePng: () => { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
  getMeta: () => ({ level_id: 'starter', camera: { position: camera.position.toArray(), fov: camera.fov }, viewport: { width: window.innerWidth, height: window.innerHeight } }),
  getLiveState: () => ({ level_id: 'starter', paused: false, show_gizmos: false, god_mode: false, capabilities: ['reload_data'] }),
  onSceneEvent: (ev) => {
    if (ev.type === 'data_saved' || (ev.type === 'live_command' && ev.method === 'mise/reload_data')) void rebuildScene();
  },
});

void rebuildScene();
(function loop() { requestAnimationFrame(loop); renderer.render(scene, camera); })();
`
    );
  } else {
    writeIfMissing(
      'data/scenes/starter.json',
      JSON.stringify(
        {
          id: 'starter',
          name: `${req.title} — Starter Scene`,
          dimension: '2d',
          unitSize: 32,
          objects: [
            { id: 'player_spawn', label: 'Player Start', kind: 'player', position: [240, 240], color: '#58d1eb' },
          ],
        },
        null,
        2
      ) + '\n'
    );
    if (req.tabs.includes('narrative')) {
      writeIfMissing(
        'data/dialogue/intro.json',
        JSON.stringify(
          {
            id: 'intro',
            title: `${req.title} — Opening Scene`,
            start: 'opening',
            nodes: [
              {
                id: 'opening',
                speaker: 'Narrator',
                text: `Welcome to ${req.title}. Edit this dialogue live in Mise Maker's Narrative Graph.`,
                choices: [{ text: 'Begin journey', next: 'end_intro' }],
              },
              { id: 'end_intro', speaker: 'Narrator', text: 'Your story starts here.', end: true },
            ],
          },
          null,
          2
        ) + '\n'
      );
    }
    writeIfMissing(
      'src/main.ts',
      `import Phaser from 'phaser';
import { attachMiseBridge } from './miseBridge';

class StarterScene extends Phaser.Scene {
  create() {
    this.add.text(32, 32, ${safeJsTitle}, { color: '#f8fafc', fontSize: '18px' });
  }
}

const game = new Phaser.Game({
  type: Phaser.CANVAS,
  parent: 'app',
  width: 960,
  height: 540,
  backgroundColor: '#132238',
  scene: [StarterScene],
});

attachMiseBridge({
  project: ${safeJsSlug},
  engine: 'phaser',
  canvas: game.canvas,
  capturePng: () =>
    new Promise((resolve) => {
      if (game.renderer && typeof game.renderer.snapshot === 'function') {
        game.renderer.snapshot((img) => resolve(img instanceof HTMLImageElement ? img.src : ''));
      } else {
        resolve(game.canvas ? game.canvas.toDataURL('image/png') : '');
      }
    }),
  getMeta: () => ({ level_id: 'starter', camera: { x: 480, y: 270, zoom: 1 }, viewport: { width: 960, height: 540 } }),
  getLiveState: () => ({ level_id: 'starter', paused: false, show_gizmos: false, god_mode: false, capabilities: [] }),
});
`
    );
  }

  return created;
}

const MAX_GDD_FILE_BYTES = 20 * 1024 * 1024;
const MARKDOWN_GDD_EXTS = new Set(['.md', '.markdown', '.txt']);

function importGddIntoProject(
  targetDir: string,
  req: CreateProjectRequest
): ImportedGddSummary | null {
  let originalName = '';
  let buf: Buffer | null = null;

  if (req.gddUpload && typeof req.gddUpload.name === 'string' && typeof req.gddUpload.dataBase64 === 'string') {
    originalName = path.basename(req.gddUpload.name).trim();
    const stripped = req.gddUpload.dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
    const decoded = Buffer.from(stripped, 'base64');
    if (decoded.length === 0) {
      throw Object.assign(new Error('Uploaded GDD file is empty.'), { statusCode: 400 });
    }
    if (decoded.length > MAX_GDD_FILE_BYTES) {
      throw Object.assign(new Error('Uploaded GDD file exceeds the 20 MB size limit.'), { statusCode: 400 });
    }
    buf = decoded;
  } else if (typeof req.gddSourcePath === 'string' && req.gddSourcePath.trim()) {
    const resolved = resolveUserPath(req.gddSourcePath.trim());
    if (!fs.existsSync(resolved)) {
      throw Object.assign(new Error(`GDD file not found: ${resolved}`), { statusCode: 400 });
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      throw Object.assign(new Error(`GDD path must point to a file, not a folder: ${resolved}`), { statusCode: 400 });
    }
    if (stat.size === 0) {
      throw Object.assign(new Error(`GDD file is empty: ${resolved}`), { statusCode: 400 });
    }
    if (stat.size > MAX_GDD_FILE_BYTES) {
      throw Object.assign(new Error(`GDD file exceeds the 20 MB size limit: ${resolved}`), { statusCode: 400 });
    }
    originalName = path.basename(resolved);
    buf = fs.readFileSync(resolved);
  }

  if (!buf || !originalName) return null;

  const ext = path.extname(originalName).toLowerCase();
  const isMarkdownLike = MARKDOWN_GDD_EXTS.has(ext);
  let rel: string;
  let destPath: string;

  if (isMarkdownLike) {
    rel = 'docs/GAME_DESIGN.md';
    destPath = path.join(targetDir, 'docs', 'GAME_DESIGN.md');
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
  } else {
    const safeName =
      originalName.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '') || `game_design${ext || '.bin'}`;
    rel = `docs/gdd/${safeName}`;
    destPath = path.join(targetDir, 'docs', 'gdd', safeName);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
  }

  fs.writeFileSync(destPath, buf);
  return {
    rel,
    originalName,
    kind: isMarkdownLike ? 'markdown' : 'document',
    sizeBytes: buf.length,
  };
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

  const studioConfigObj = buildStudioConfigFromRequest(req, slug);
  const createdFiles: string[] = [];
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(path.join(targetDir, studioConfigObj.assetsDir), { recursive: true });
  fs.mkdirSync(path.join(targetDir, studioConfigObj.dataDir), { recursive: true });
  fs.mkdirSync(path.join(targetDir, 'docs', 'captures'), { recursive: true });
  createdFiles.push(`${studioConfigObj.assetsDir}/`, `${studioConfigObj.dataDir}/`, 'docs/captures/');

  fs.writeFileSync(studioCfgPath, JSON.stringify(studioConfigObj, null, 2) + '\n', 'utf-8');
  createdFiles.push('studio.config.json');

  if (req.scaffoldStarter && (req.engine === 'three' || req.engine === 'phaser')) {
    const starterCreated = scaffoldMinimalWebStarter(targetDir, req, slug);
    createdFiles.push(...starterCreated);
  } else if (req.scaffoldStarter && req.engine === 'unity') {
    const unityCreated = scaffoldUnityScripts(targetDir, {
      projectSlug: slug,
      dataDir: studioConfigObj.dataDir,
      bridge: true,
      tuningSync: false,
      sceneSync: true,
      logStream: true,
    });
    createdFiles.push(...unityCreated.created);
  } else if (req.scaffoldStarter && req.engine === 'godot') {
    const godotCreated = scaffoldMinimalGodotStarter(targetDir, req, slug);
    createdFiles.push(...godotCreated);
  }

  const pipelineCfgPath = path.join(targetDir, 'pipeline.config.json');
  if (!fs.existsSync(pipelineCfgPath)) {
    const pipelineObj = buildPipelineConfigFromRequest(req);
    fs.writeFileSync(pipelineCfgPath, JSON.stringify(pipelineObj, null, 2) + '\n', 'utf-8');
    createdFiles.push('pipeline.config.json');
  }

  const gitignorePath = path.join(targetDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    const engine = ENGINE_PRESETS[req.engine] || ENGINE_PRESETS.custom;
    const stagingGi = `${(studioConfigObj.assetsDir || 'assets').replace(/\\/g, '/').replace(/\/+$/, '')}/_staging/`;
    const giLines = [
      '# OS & temporary files',
      '.DS_Store',
      '*.tmp',
      stagingGi,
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

  // Copy optional Game Design Doc (GDD) directly into the new project (self-contained, no live link)
  const importedGdd = importGddIntoProject(targetDir, req);
  if (importedGdd) {
    createdFiles.push(importedGdd.rel);
  }

  // Copy starter assets from optional folders and/or .zips directly into <targetDir>/<assetsDir>/ (never a live external link)
  const seedSourcePath = (req.assetSourcePath || req.sourcing.local_library_path || '').trim();
  const importedAssets = importStarterAssetsIntoProject({
    targetDir,
    assetsDir: studioConfigObj.assetsDir,
    sourcePath: seedSourcePath || undefined,
    sourcePaths: req.assetSourcePaths,
    zipUpload: req.assetZipUpload,
    zipUploads: req.assetZipUploads,
  });
  if (importedAssets) {
    createdFiles.push('docs/imported_assets.json');
    if (importedAssets.copiedCount > 0) {
      createdFiles.push(...importedAssets.files.slice(0, 50));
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
    apiPort: opts.apiPort,
    savedReferenceFiles,
    importedAssets,
    importedGdd,
  });

  const setupPromptPath = path.join(targetDir, SETUP_PROMPT_REL_PATH);
  fs.mkdirSync(path.dirname(setupPromptPath), { recursive: true });
  fs.writeFileSync(setupPromptPath, kickoffPrompt, 'utf-8');
  createdFiles.push(SETUP_PROMPT_REL_PATH);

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
    importedAssets,
    importedGdd,
  };
}

export function getProjectSetupPrompt(
  ctx: ResolvedStudioContext,
  opts: { toolRoot?: string } = {}
): ProjectSetupPromptPayload {
  const savedFull = path.join(ctx.gameDir, SETUP_PROMPT_REL_PATH);
  if (fs.existsSync(savedFull)) {
    try {
      const stat = fs.statSync(savedFull);
      if (stat.isFile()) {
        const content = fs.readFileSync(savedFull, 'utf-8');
        if (content.trim().length > 0) {
          const kind: 'integration' | 'kickoff' = /^#\s+Mise Maker Integration:/m.test(content)
            ? 'integration'
            : 'kickoff';
          return {
            ok: true,
            prompt: content,
            source: 'saved',
            kind,
            savedPath: SETUP_PROMPT_REL_PATH,
            savedAt: stat.mtime.toISOString(),
          };
        }
      }
    } catch {
      // Fall through to dynamic reconstruction
    }
  }

  const toolRoot = canonicalDir(opts.toolRoot || TOOL_ROOT);
  const inspected = inspectExistingProject(ctx.gameDir, { toolRoot });

  let pipelineCfg: Partial<PipelineConfig> | null = null;
  const pipelineCfgPath = path.join(ctx.gameDir, 'pipeline.config.json');
  if (fs.existsSync(pipelineCfgPath)) {
    try {
      pipelineCfg = JSON.parse(fs.readFileSync(pipelineCfgPath, 'utf-8')) as Partial<PipelineConfig>;
    } catch {
      pipelineCfg = null;
    }
  }

  const isAttached = fs.existsSync(path.join(ctx.gameDir, 'docs', 'MISE_MAKER.md'));
  const localInventoryCreated = fs.existsSync(
    path.join(ctx.gameDir, 'docs', 'local_asset_inventory.json')
  );

  if (isAttached) {
    const engine: NewGameEngine = ctx.config.engine || inspected.detectedEngine || 'custom';
    const attachReq: AttachProjectRequest = {
      gameDir: ctx.gameDir,
      title: ctx.config.title,
      genre: ctx.config.genre || inspected.detectedGenre || 'other',
      engine,
      dataFormat: ctx.config.dataFormat || inspected.detectedDataFormat || 'json',
      assetsDir: ctx.config.assetsDir || inspected.detectedAssetsDir || 'assets',
      dataDir: ctx.config.dataDir || inspected.detectedDataDir || 'data',
      tabs: ctx.config.tabs,
      playCmd: ctx.config.commands?.play,
      localLibraryPath: pipelineCfg?.sourcing?.local_library_path || undefined,
    };
    const baselineFiles = [
      'studio.config.json',
      'pipeline.config.json',
      'docs/MISE_MAKER.md',
      '.mise-maker/README.md',
    ].filter((rel) => fs.existsSync(path.join(ctx.gameDir, rel)));

    const prompt = buildAttachIntegrationPrompt(attachReq, inspected, {
      gameDir: ctx.gameDir,
      toolRoot,
      apiPort: ctx.apiPort,
      createdFiles: baselineFiles,
      localInventoryCreated,
    });
    return {
      ok: true,
      prompt,
      source: 'reconstructed',
      kind: 'integration',
      savedPath: SETUP_PROMPT_REL_PATH,
      savedAt: null,
    };
  }

  const engine: NewGameEngine = ctx.config.engine || inspected.detectedEngine || 'custom';
  const req = createDefaultProjectRequest(path.dirname(ctx.gameDir));
  req.title = ctx.config.title;
  req.slug = ctx.config.project;
  req.genre = ctx.config.genre || 'custom';
  req.engine = engine;
  req.dataFormat = ctx.config.dataFormat || 'json';
  req.tabs = ctx.config.tabs;
  req.enableBevyRemote = Boolean(ctx.config.bevyRemoteUrl);
  req.enableCaptureViews = engine === 'bevy';

  if (pipelineCfg?.sourcing) {
    req.sourcing = {
      allow_local_library: Boolean(pipelineCfg.sourcing.allow_local_library),
      local_library_path: pipelineCfg.sourcing.local_library_path || '',
      allow_open_source: Boolean(pipelineCfg.sourcing.allow_open_source),
      allow_paid_packs: Boolean(pipelineCfg.sourcing.allow_paid_packs),
      allow_ai_generation: Boolean(pipelineCfg.sourcing.allow_ai_generation),
      ...(pipelineCfg.sourcing.by_modality ? { by_modality: pipelineCfg.sourcing.by_modality } : {}),
    };
  }
  if (pipelineCfg?.visual?.default_tier?.trim()) {
    req.defaultVisualTier = pipelineCfg.visual.default_tier.trim();
  }
  if (pipelineCfg?.audio?.default_tier?.trim()) {
    req.defaultAudioTier = pipelineCfg.audio.default_tier.trim();
  }

  let importedAssets: ImportedStarterAssetsSummary | null = null;
  const importedAssetsPath = path.join(ctx.gameDir, 'docs', 'imported_assets.json');
  if (fs.existsSync(importedAssetsPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(importedAssetsPath, 'utf-8')) as {
        source_kind?: string;
        source_label?: string;
        sourceKind?: string;
        sourceLabel?: string;
        copied_count?: number;
        copiedCount?: number;
        by_modality?: Partial<ImportedStarterAssetsSummary['byModality']>;
        files?: unknown;
      };
      const files = Array.isArray(raw.files)
        ? raw.files.filter((f): f is string => typeof f === 'string')
        : [];
      const copiedCount =
        typeof raw.copied_count === 'number'
          ? raw.copied_count
          : typeof raw.copiedCount === 'number'
            ? raw.copiedCount
            : files.length;
      const sourceLabel =
        typeof raw.source_label === 'string' && raw.source_label.trim()
          ? raw.source_label.trim()
          : typeof raw.sourceLabel === 'string' && raw.sourceLabel.trim()
            ? raw.sourceLabel.trim()
            : 'starter assets';
      const rawKind = raw.source_kind || raw.sourceKind;
      const sourceKind: ImportedStarterAssetsSummary['sourceKind'] =
        rawKind === 'zip' || rawKind === 'mixed' ? rawKind : 'folder';
      importedAssets = {
        sourceKind,
        sourceLabel,
        copiedCount,
        skippedCount: 0,
        totalBytes: 0,
        byModality: {
          visual: Number(raw.by_modality?.visual) || 0,
          audio: Number(raw.by_modality?.audio) || 0,
          model: Number(raw.by_modality?.model) || 0,
          other: Number(raw.by_modality?.other) || 0,
        },
        files,
      };
      if (copiedCount > 0) {
        req.strictProvidedAssetsOnly = Boolean(
          !req.sourcing.allow_open_source &&
            !req.sourcing.allow_paid_packs &&
            !req.sourcing.allow_ai_generation
        );
        req.styleExplicitlyChosen = false;
      }
    } catch {
      importedAssets = null;
    }
  }

  let importedGdd: ImportedGddSummary | null = null;
  const gddDir = path.join(ctx.gameDir, 'docs', 'gdd');
  if (fs.existsSync(gddDir)) {
    try {
      const entries = fs
        .readdirSync(gddDir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .sort((a, b) => a.name.localeCompare(b.name));
      if (entries.length > 0) {
        const first = entries[0].name;
        const stat = fs.statSync(path.join(gddDir, first));
        importedGdd = {
          rel: `docs/gdd/${first}`,
          originalName: first,
          kind: 'document',
          sizeBytes: stat.size,
        };
      }
    } catch {
      importedGdd = null;
    }
  }
  if (!importedGdd) {
    const gameDesignPath = path.join(ctx.gameDir, 'docs', 'GAME_DESIGN.md');
    if (fs.existsSync(gameDesignPath)) {
      try {
        const stat = fs.statSync(gameDesignPath);
        if (stat.isFile() && fs.readFileSync(gameDesignPath, 'utf-8').trim().length > 0) {
          importedGdd = {
            rel: 'docs/GAME_DESIGN.md',
            originalName: 'GAME_DESIGN.md',
            kind: 'markdown',
            sizeBytes: stat.size,
          };
        }
      } catch {
        importedGdd = null;
      }
    }
  }

  const savedReferenceFiles: Array<{ rel: string; note?: string }> = [];
  const refsDir = path.join(ctx.gameDir, 'docs', 'references');
  if (fs.existsSync(refsDir)) {
    try {
      const entries = fs
        .readdirSync(refsDir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        savedReferenceFiles.push({ rel: `docs/references/${entry.name}` });
      }
    } catch {
      // ignore unreadable references dir
    }
  }

  const prompt = buildKickoffPrompt(req, {
    gameDir: ctx.gameDir,
    toolRoot,
    apiPort: ctx.apiPort,
    savedReferenceFiles,
    localInventoryCreated,
    importedAssets,
    importedGdd,
  });

  return {
    ok: true,
    prompt,
    source: 'reconstructed',
    kind: 'kickoff',
    savedPath: SETUP_PROMPT_REL_PATH,
    savedAt: null,
  };
}
