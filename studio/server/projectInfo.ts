import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ProjectInfoPayload, ProjectLanguageStat } from '../src/shared/types.ts';
import { listRichCaptures } from './captures.ts';
import { getChangesSummary, getRecentGitCommits } from './changes.ts';
import type { ResolvedStudioContext } from './config.ts';
import { listCustomTabs } from './customTabs.ts';
import { listAllTuningFiles } from './gameData.ts';
import { type LedgerStateCache, readLedgerSync, rescanAssets } from './ledger.ts';
import { readPipelinePayload } from './pipeline.ts';

const execFileAsync = promisify(execFile);

const MAX_SOURCE_FILES = 2500;
const MAX_WALK_DEPTH = 7;
const MAX_LINE_COUNT_BYTES = 1024 * 1024; // 1 MB per file cap for LOC counting

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'target',
  'library',
  'temp',
  'logs',
  'usersettings',
  'obj',
  'bin',
  'dist',
  'build',
  '.godot',
  '.mise-maker',
  '.vscode',
  '.idea',
  'packages',
  'playwright-report',
  'test-results',
]);

const EXT_TO_LANGUAGE: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.mts': 'TypeScript',
  '.cts': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.cs': 'C#',
  '.rs': 'Rust',
  '.gd': 'GDScript',
  '.wgsl': 'Shaders',
  '.glsl': 'Shaders',
  '.hlsl': 'Shaders',
  '.shader': 'Shaders',
  '.vert': 'Shaders',
  '.frag': 'Shaders',
  '.css': 'CSS',
};

const ENGINE_LABELS: Record<string, string> = {
  three: 'TypeScript + Three.js',
  phaser: 'TypeScript + Phaser 3',
  monogame: 'C# + MonoGame',
  bevy: 'Rust + Bevy',
  unity: 'Unity (C#)',
  godot: 'Godot 4',
  custom: 'Custom',
};

export function formatGenreLabel(raw?: string): string {
  if (!raw) return 'Other';
  const upper = new Set(['2d', '2.5d', '3d', 'rpg', 'fps', 'rts', 'ui']);
  return raw
    .split('-')
    .filter(Boolean)
    .map((w) => (upper.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/**
 * Strips any embedded user/token credentials from HTTP(S)/SSH/Git remote URLs
 * before exposing them in Studio UI.
 */
export function sanitizeGitRemoteUrl(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      parsed.username = '';
      parsed.password = '';
      return parsed.toString();
    } catch {
      return trimmed.replace(/\/\/[^/@]+@/, '//');
    }
  }
  // SCP-style git@host:org/repo.git — strip password if user:pass@host:...
  return trimmed.replace(/^([^:@/\s]+):[^@/\s]+@/, '$1@');
}

function detectManifestStack(ctx: ResolvedStudioContext): {
  engineVersion?: string;
  frameworks: string[];
} {
  const frameworks = new Set<string>();
  let engineVersion: string | undefined;
  const gameDir = ctx.gameDir;

  // 1. Node / package.json
  const pkgPath = path.join(gameDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      const cleanVer = (v?: string) => (v ? v.replace(/^[\^~>=<\s]+/, '') : '');
      if (deps.typescript) frameworks.add('TypeScript');
      if (deps.three) {
        frameworks.add('Three.js');
        if (!engineVersion) engineVersion = `three ${cleanVer(deps.three)}`;
      }
      if (deps.phaser) {
        frameworks.add('Phaser 3');
        if (!engineVersion) engineVersion = `phaser ${cleanVer(deps.phaser)}`;
      }
      if (deps['pixi.js']) {
        frameworks.add('PixiJS');
        if (!engineVersion) engineVersion = `pixi.js ${cleanVer(deps['pixi.js'])}`;
      }
      if (deps.vite) {
        frameworks.add('Vite');
        if (engineVersion) engineVersion = `${engineVersion} · Vite ${cleanVer(deps.vite)}`;
        else engineVersion = `Vite ${cleanVer(deps.vite)}`;
      }
      if (deps.react) frameworks.add('React');
    } catch {
      // ignore malformed package.json
    }
  }

  // 2. Rust / Cargo.toml
  const cargoPath = path.join(gameDir, 'Cargo.toml');
  if (fs.existsSync(cargoPath)) {
    try {
      const cargo = fs.readFileSync(cargoPath, 'utf-8');
      frameworks.add('Rust');
      const bevyMatch = cargo.match(/bevy\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/);
      if (bevyMatch) {
        frameworks.add('Bevy');
        engineVersion = `bevy ${bevyMatch[1] || bevyMatch[2]}`;
      }
    } catch {
      // ignore read errors
    }
  }

  // 3. Unity / ProjectSettings/ProjectVersion.txt
  const unityVerPath = path.join(gameDir, 'ProjectSettings', 'ProjectVersion.txt');
  if (fs.existsSync(unityVerPath)) {
    try {
      const raw = fs.readFileSync(unityVerPath, 'utf-8');
      const m = raw.match(/m_EditorVersion:\s*([^\r\n]+)/);
      frameworks.add('Unity');
      frameworks.add('C#');
      if (m?.[1]) engineVersion = `Unity ${m[1].trim()}`;
    } catch {
      // ignore
    }
  }

  // 4. Godot / project.godot
  const godotPath = path.join(gameDir, 'project.godot');
  if (fs.existsSync(godotPath)) {
    frameworks.add('Godot 4');
    frameworks.add('GDScript');
  }

  // 5. C# / MonoGame (.csproj in root)
  try {
    const csproj = fs.readdirSync(gameDir).find((f) => f.endsWith('.csproj'));
    if (csproj) {
      const xml = fs.readFileSync(path.join(gameDir, csproj), 'utf-8');
      frameworks.add('C# (.NET)');
      if (/MonoGame/i.test(xml)) frameworks.add('MonoGame');
      const tfm = xml.match(/<TargetFramework>([^<]+)<\/TargetFramework>/i);
      if (tfm?.[1] && !engineVersion) engineVersion = tfm[1].trim();
    }
  } catch {
    // ignore
  }

  return { engineVersion, frameworks: Array.from(frameworks) };
}

function scanSourceFootprint(ctx: ResolvedStudioContext): {
  sourceFiles: number;
  sourceLines: number;
  sourceBytes: number;
  sourceTruncated: boolean;
  languages: ProjectLanguageStat[];
} {
  const byLang = new Map<string, ProjectLanguageStat>();
  let sourceFiles = 0;
  let sourceLines = 0;
  let sourceBytes = 0;
  let sourceTruncated = false;

  const isUnity = ctx.config.engine === 'unity';
  const assetsRootAbs = path.resolve(ctx.assetsDir);
  const capturesRootAbs = path.resolve(ctx.capturesDir);

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_WALK_DEPTH || sourceTruncated) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of entries) {
      if (sourceTruncated) return;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        const lower = ent.name.toLowerCase();
        if (SKIP_DIRS.has(lower)) continue;
        if (full === capturesRootAbs) continue;
        if (!isUnity && full === assetsRootAbs) continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        const lang = EXT_TO_LANGUAGE[ext];
        if (!lang) continue;
        if (sourceFiles >= MAX_SOURCE_FILES) {
          sourceTruncated = true;
          return;
        }
        let size = 0;
        let lines = 0;
        try {
          const st = fs.statSync(full);
          size = st.size;
          if (size > 0 && size <= MAX_LINE_COUNT_BYTES) {
            const text = fs.readFileSync(full, 'utf-8');
            lines = text.length === 0 ? 0 : text.split(/\r?\n/).length;
          }
        } catch {
          continue;
        }
        sourceFiles += 1;
        sourceLines += lines;
        sourceBytes += size;
        const cur = byLang.get(lang) || { language: lang, files: 0, lines: 0, bytes: 0 };
        cur.files += 1;
        cur.lines += lines;
        cur.bytes += size;
        byLang.set(lang, cur);
      }
    }
  };

  walk(ctx.gameDir, 0);
  const languages = Array.from(byLang.values()).sort((a, b) => b.lines - a.lines || b.bytes - a.bytes);
  return { sourceFiles, sourceLines, sourceBytes, sourceTruncated, languages };
}

async function readExtraGitStats(gameDir: string): Promise<{
  remoteUrl: string | null;
  commitCount: number | null;
  ahead: number | null;
  behind: number | null;
}> {
  const runGit = async (args: string[]): Promise<string | null> => {
    try {
      const out = await execFileAsync('git', ['-C', gameDir, ...args], { timeout: 2500 });
      return out.stdout.trim();
    } catch {
      return null;
    }
  };

  const [rawRemote, rawCount, rawAheadBehind] = await Promise.all([
    runGit(['remote', 'get-url', 'origin']),
    runGit(['rev-list', '--count', 'HEAD']),
    runGit(['rev-list', '--left-right', '--count', '@{u}...HEAD']),
  ]);

  const commitCount = rawCount && /^\d+$/.test(rawCount) ? Number(rawCount) : null;
  let behind: number | null = null;
  let ahead: number | null = null;
  if (rawAheadBehind) {
    const parts = rawAheadBehind.split(/\s+/);
    if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
      behind = Number(parts[0]);
      ahead = Number(parts[1]);
    }
  }
  return {
    remoteUrl: sanitizeGitRemoteUrl(rawRemote),
    commitCount,
    ahead,
    behind,
  };
}

export async function collectProjectInfo(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): Promise<ProjectInfoPayload> {
  if (cache.items.length === 0) {
    await rescanAssets(ctx, cache);
  } else {
    cache.ledger = readLedgerSync(ctx.ledgerPath);
  }

  const [changes, recentCommits, customTabsRes] = await Promise.all([
    getChangesSummary(ctx, cache),
    getRecentGitCommits(ctx.gameDir, 8, null, {
      assetsDir: ctx.config.assetsDir,
      dataDir: ctx.config.dataDir,
      stagingDir: ctx.config.stagingDir,
      assetsIgnore: ctx.config.assetsIgnore,
    }),
    listCustomTabs(ctx),
  ]);

  const extraGit = changes.isGitRepo
    ? await readExtraGitStats(ctx.gameDir)
    : { remoteUrl: null, commitCount: null, ahead: null, behind: null };

  const manifestStack = detectManifestStack(ctx);
  const sourceStats = scanSourceFootprint(ctx);

  const byModality: Record<'visual' | 'audio' | 'model', { count: number; bytes: number }> = {
    visual: { count: 0, bytes: 0 },
    audio: { count: 0, bytes: 0 },
    model: { count: 0, bytes: 0 },
  };
  let assetsApproved = 0;
  let assetsTotalBytes = 0;
  for (const item of cache.items) {
    if (item.status === 'approved') assetsApproved += 1;
    const bytes = Number(item.meta?.size_bytes || 0);
    assetsTotalBytes += bytes;
    if (item.modality === 'visual' || item.modality === 'audio' || item.modality === 'model') {
      byModality[item.modality].count += 1;
      byModality[item.modality].bytes += bytes;
    }
  }

  const allDataFiles = listAllTuningFiles(ctx);
  const sceneFiles = allDataFiles.filter((f) => /^(scenes|levels|maps|boards)\//i.test(f.rel));
  const allCaptures = listRichCaptures(ctx, cache.ledger, { includeArchived: true });
  const capturesBytes = allCaptures.reduce((sum, cap) => sum + (Number(cap.sizeBytes) || 0), 0);

  const commands = Object.entries(ctx.config.commands || {})
    .filter(([, cmd]) => Array.isArray(cmd) && cmd.length > 0)
    .map(([id, cmd]) => ({ id, command: (cmd as string[]).join(' ') }));

  let localLibraryPath: string | undefined;
  try {
    const pipeline = readPipelinePayload(ctx);
    const rawLib = pipeline.config.sourcing.local_library_path?.trim();
    if (rawLib) localLibraryPath = rawLib;
  } catch {
    // optional
  }

  const rawEngine = (ctx.config.engine || '').toLowerCase();
  const inferredEngine =
    rawEngine && rawEngine !== 'custom'
      ? rawEngine
      : manifestStack.frameworks.includes('Unity')
        ? 'unity'
        : manifestStack.frameworks.includes('Godot 4')
          ? 'godot'
          : manifestStack.frameworks.includes('Bevy')
            ? 'bevy'
            : manifestStack.frameworks.includes('MonoGame')
              ? 'monogame'
              : manifestStack.frameworks.includes('Three.js')
                ? 'three'
                : manifestStack.frameworks.includes('Phaser 3')
                  ? 'phaser'
                  : 'custom';
  const engineKey = inferredEngine;

  return {
    stack: {
      title: ctx.config.title,
      project: ctx.config.project,
      engine: engineKey,
      engineLabel: ENGINE_LABELS[engineKey] || formatGenreLabel(engineKey),
      ...(manifestStack.engineVersion ? { engineVersion: manifestStack.engineVersion } : {}),
      genre: ctx.config.genre || 'other',
      genreLabel: formatGenreLabel(ctx.config.genre),
      dataFormat: (ctx.config.dataFormat || 'json').toUpperCase(),
      frameworks: manifestStack.frameworks,
      commands,
    },
    footprint: {
      sourceFiles: sourceStats.sourceFiles,
      sourceLines: sourceStats.sourceLines,
      sourceBytes: sourceStats.sourceBytes,
      sourceTruncated: sourceStats.sourceTruncated,
      languages: sourceStats.languages,
      assets: {
        total: cache.items.length,
        approved: assetsApproved,
        totalBytes: assetsTotalBytes,
        byModality,
      },
      dataFiles: allDataFiles.length,
      scenes: sceneFiles.length,
      capturesCount: allCaptures.length,
      capturesBytes,
      customTabsCount: customTabsRes.tabs.length,
      customTabLabels: customTabsRes.tabs.map((t) => t.label || t.id),
    },
    git: {
      isGitRepo: changes.isGitRepo,
      branch: changes.branch || '',
      remoteUrl: extraGit.remoteUrl,
      commitCount: extraGit.commitCount,
      dirtyCount: changes.files.length,
      diffStat: changes.diffStat || '',
      ahead: extraGit.ahead,
      behind: extraGit.behind,
      recentCommits,
    },
    paths: {
      gameDir: ctx.gameDir,
      assetsDir: ctx.config.assetsDir,
      dataDir: ctx.config.dataDir,
      capturesDir: ctx.config.capturesDir,
      ledgerPath: ctx.config.ledgerPath,
      ...(localLibraryPath ? { localLibraryPath } : {}),
    },
    updatedAt: new Date().toISOString(),
  };
}
