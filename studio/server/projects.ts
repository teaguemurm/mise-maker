import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildKickoffPrompt,
  ENGINE_PRESETS,
  slugifyProjectName,
} from '../src/shared/projectPresets.ts';
import type {
  CreateProjectRequest,
  CreateProjectResponse,
  PipelineConfig,
  ProjectsListPayload,
  ProjectSummary,
  StudioConfig,
} from '../src/shared/types.ts';
import {
  DEFAULT_CAPTURE_CONFIG,
  getProjectsRegistryPath,
  loadStudioContextForDir,
  TOOL_ROOT,
} from './config.ts';
import { DEFAULT_PIPELINE_CONFIG } from './pipeline.ts';

const execFileAsync = promisify(execFile);
const VALID_SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

interface RegistryEntry {
  gameDir: string;
  lastOpenedAt: string;
}

interface ProjectsRegistry {
  lastGameDir?: string;
  recent: RegistryEntry[];
}

export interface ProjectServiceOptions {
  toolRoot?: string;
  scanParentDir?: string;
  registryPath?: string;
  skipRegistryWrite?: boolean;
}

function resolveUserPath(raw: string): string {
  return path.resolve(raw.trim().replace(/^~(?=\/|$)/, os.homedir()));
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
    return {
      lastGameDir: typeof parsed.lastGameDir === 'string' ? parsed.lastGameDir : undefined,
      recent,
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
  const next: ProjectsRegistry = {
    lastGameDir: opts.setAsLast === false ? reg.lastGameDir : resolved,
    recent: [{ gameDir: resolved, lastOpenedAt: now }, ...filtered].slice(0, 24),
  };
  writeRegistryAtomic(registryPath, next);
}

function readProjectSummary(
  gameDir: string,
  activeCanonical: string,
  lastOpenedMap: Map<string, string>
): ProjectSummary | null {
  const cfgPath = path.join(gameDir, 'studio.config.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<StudioConfig>;
    const canon = canonicalDir(gameDir);
    const project = parsed.project || path.basename(gameDir);
    return {
      project,
      title: parsed.title || project,
      genre: parsed.genre || '2d-action-roguelike',
      gameDir: canon,
      tabs: Array.isArray(parsed.tabs) && parsed.tabs.length > 0 ? parsed.tabs : ['assets', 'pipeline'],
      dataFormat: parsed.dataFormat === 'json' ? 'json' : 'ron',
      active: canon === activeCanonical,
      lastOpenedAt: lastOpenedMap.get(canon),
    };
  } catch {
    return null;
  }
}

export function discoverProjects(
  activeGameDir: string,
  opts: ProjectServiceOptions = {}
): ProjectsListPayload {
  const toolRoot = opts.toolRoot || TOOL_ROOT;
  const defaultParentDir = opts.scanParentDir || path.resolve(toolRoot, '..');
  const registryPath = opts.registryPath || getProjectsRegistryPath();
  const activeCanonical = canonicalDir(activeGameDir);

  const reg = readRegistry(registryPath);
  const lastOpenedMap = new Map<string, string>();
  for (const entry of reg.recent) {
    lastOpenedMap.set(canonicalDir(entry.gameDir), entry.lastOpenedAt);
  }

  const candidates = new Set<string>();
  candidates.add(activeCanonical);

  if (fs.existsSync(defaultParentDir)) {
    try {
      for (const ent of fs.readdirSync(defaultParentDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const full = path.join(defaultParentDir, ent.name);
        if (canonicalDir(full) === canonicalDir(toolRoot)) continue;
        if (fs.existsSync(path.join(full, 'studio.config.json'))) {
          candidates.add(canonicalDir(full));
        }
      }
    } catch {
      // ignore unreadable parent
    }
  }

  for (const entry of reg.recent) {
    if (fs.existsSync(path.join(entry.gameDir, 'studio.config.json'))) {
      candidates.add(canonicalDir(entry.gameDir));
    }
  }

  const projects: ProjectSummary[] = [];
  for (const dir of candidates) {
    const summary = readProjectSummary(dir, activeCanonical, lastOpenedMap);
    if (summary) projects.push(summary);
  }

  projects.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.lastOpenedAt && b.lastOpenedAt && a.lastOpenedAt !== b.lastOpenedAt) {
      return b.lastOpenedAt.localeCompare(a.lastOpenedAt);
    }
    if (a.lastOpenedAt && !b.lastOpenedAt) return -1;
    if (!a.lastOpenedAt && b.lastOpenedAt) return 1;
    return a.title.localeCompare(b.title);
  });

  return {
    activeGameDir: activeCanonical,
    defaultParentDir,
    toolRoot,
    projects,
  };
}

function buildPipelineConfigFromRequest(req: CreateProjectRequest): PipelineConfig {
  const cfg = structuredClone(DEFAULT_PIPELINE_CONFIG);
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
  const tabsSet = new Set<string>(['assets']);
  for (const t of req.tabs || []) {
    if (['assets', 'sprites', 'levels', 'combat', 'captures', 'pipeline'].includes(t)) {
      tabsSet.add(t);
    }
  }
  tabsSet.add('captures');
  tabsSet.add('pipeline');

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
    genre: (req.genre || 'custom').trim(),
    defaultLevel: 'default',
    assetsDir: 'assets',
    dataDir: 'data',
    capturesDir: 'docs/captures',
    ledgerPath: 'docs/review_ledger.json',
    stagingDir: 'assets/_staging',
    bevyRemoteUrl: 'http://127.0.0.1:15702',
    tabs: Array.from(tabsSet),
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
    throw Object.assign(new Error('Cannot create a game directly inside the director-console repo.'), {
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
  fs.mkdirSync(path.join(targetDir, 'docs', 'captures'), { recursive: true });
  createdFiles.push('assets/', 'docs/captures/');

  if (req.tabs.some((t) => t === 'sprites' || t === 'levels' || t === 'combat')) {
    fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
    createdFiles.push('data/');
  }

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
