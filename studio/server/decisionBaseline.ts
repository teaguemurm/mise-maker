import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DecisionBaselineDeltaFile,
  DecisionBaselineDeltaGroup,
  DecisionBaselineReason,
  DecisionBaselineSummary,
} from '../src/shared/types.ts';
import { canonicalPath, writeJsonAtomic } from './atomicFs.ts';
import { classifyFileTarget, isIgnoredEngineSidecar } from './changes.ts';
import { getAssetCacheRoot, type ResolvedStudioContext } from './config.ts';
import type { LedgerStateCache } from './ledger.ts';
import { matchesAssetIgnore } from './nodeAssetScanner.ts';

export interface BaselineFileEntry {
  size: number;
  mtimeMs: number;
  sha256?: string;
  bucket: string;
  tabId?: string;
  targetKey?: string;
}

export interface ProjectChangeBaseline {
  version: 1;
  capturedAt: string;
  reason: Exclude<DecisionBaselineReason, 'fallback_window'>;
  headSha?: string | null;
  files: Record<string, BaselineFileEntry>;
}

const MAX_SCAN_FILES = 4000;
const FALLBACK_WINDOW_MS = 72 * 60 * 60 * 1000;

const SKIP_DIRS = new Set([
  '.git',
  '.godot',
  'node_modules',
  'library',
  'temp',
  'logs',
  'obj',
  'dist',
  'build',
  'builds',
  'out',
  'target',
  '_staging',
  '_meshes',
]);

const WORKSPACE_LABELS: Record<string, string> = {
  assets: 'Assets',
  tuning: 'Tuning',
  levels: 'World & Scene',
  captures: 'Captures',
  performance: 'Performance',
  design: 'Design Audit',
  simulations: 'Simulations',
  narrative: 'Narrative Graph',
  sprites: '2D Sprite Lab',
  combat: 'Action & Feel Lab',
  code: 'Game code',
  other: 'Project files',
};

export function projectHash(gameDir: string): string {
  return crypto
    .createHash('sha256')
    .update(canonicalPath(gameDir))
    .digest('hex')
    .slice(0, 16);
}

export function getDecisionCacheDir(): string {
  return path.join(getAssetCacheRoot(), 'decisions');
}

export function getBaselinePath(gameDir: string): string {
  return path.join(getDecisionCacheDir(), `${projectHash(gameDir)}.baseline.json`);
}

function toPosixRel(gameDir: string, absPath: string): string {
  return path.relative(gameDir, absPath).split(path.sep).join('/');
}

function normPrefix(raw: string | undefined, fallback: string): string {
  const clean = (raw || fallback).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  return clean || fallback;
}

function isUnderStaging(rel: string, stagingDir?: string): boolean {
  if (!stagingDir) return false;
  const clean = normPrefix(stagingDir, '').toLowerCase();
  if (!clean) return false;
  const lower = rel.toLowerCase();
  return lower === clean || lower.startsWith(`${clean}/`);
}

export function scanProjectFilesForBaseline(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): Record<string, BaselineFileEntry> {
  const gameDir = ctx.gameDir;
  const files: Record<string, BaselineFileEntry> = {};
  const assetHashByKey = new Map<string, string>();
  const assetStatusByRel = new Map<string, string>();
  for (const item of cache.items) {
    if (item.sha256) assetHashByKey.set(item.key, item.sha256);
    assetStatusByRel.set(item.rel, item.status);
  }

  const assetsPrefix = normPrefix(ctx.config.assetsDir, 'assets');
  const assetsPrefixLower = `${assetsPrefix.toLowerCase()}/`;
  const ignorePatterns = ctx.config.assetsIgnore || [];
  const targetDirs = {
    assetsDir: ctx.config.assetsDir,
    dataDir: ctx.config.dataDir,
    stagingDir: ctx.config.stagingDir,
    assetsIgnore: ignorePatterns,
  };

  let count = 0;
  const recordFile = (absPath: string, stat: fs.Stats) => {
    if (count >= MAX_SCAN_FILES) return;
    const rel = toPosixRel(gameDir, absPath);
    if (!rel || rel.startsWith('..')) return;
    if (files[rel]) return;
    if (isIgnoredEngineSidecar(rel) || isUnderStaging(rel, ctx.config.stagingDir)) return;
    if (rel === '.mise-maker/launch.mjs') return;

    const target = classifyFileTarget(rel, targetDirs);
    if (
      target.bucket === 'assets' &&
      target.targetKey &&
      ignorePatterns.length > 0 &&
      matchesAssetIgnore(target.targetKey, ignorePatterns, false)
    ) {
      return;
    }

    let sha256: string | undefined;
    if (rel.toLowerCase().startsWith(assetsPrefixLower)) {
      const assetRel = rel.slice(assetsPrefixLower.length);
      sha256 = assetHashByKey.get(`assets/${assetRel}`);
    }

    files[rel] = {
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      ...(sha256 ? { sha256 } : {}),
      bucket: target.bucket,
      ...(target.tabId ? { tabId: target.tabId } : {}),
      ...(target.targetKey ? { targetKey: target.targetKey } : {}),
    };
    count += 1;
  };

  const walkDir = (dirAbs: string, depth = 0) => {
    if (depth > 16 || count >= MAX_SCAN_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (count >= MAX_SCAN_FILES) break;
      const name = ent.name;
      if (name === '.DS_Store') continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(name.toLowerCase())) continue;
        const childAbs = path.join(dirAbs, name);
        const childRel = toPosixRel(gameDir, childAbs);
        if (isUnderStaging(childRel, ctx.config.stagingDir)) continue;
        if (childRel.toLowerCase().startsWith(assetsPrefixLower) && ignorePatterns.length > 0) {
          const assetRel = childRel.slice(assetsPrefixLower.length);
          if (matchesAssetIgnore(assetRel, ignorePatterns, true)) continue;
        }
        walkDir(childAbs, depth + 1);
      } else if (ent.isFile()) {
        const childAbs = path.join(dirAbs, name);
        try {
          const stat = fs.statSync(childAbs);
          recordFile(childAbs, stat);
        } catch {
          // ignore unreadable/transient file
        }
      }
    }
  };

  const rootDirs: string[] = [];
  const addDirIfExists = (abs: string | null | undefined) => {
    if (!abs) return;
    const resolved = path.resolve(abs);
    if (rootDirs.some((r) => r === resolved)) return;
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        rootDirs.push(resolved);
      }
    } catch {
      // ignore
    }
  };

  addDirIfExists(ctx.assetsDir);
  addDirIfExists(ctx.dataDir);
  addDirIfExists(path.join(gameDir, '.mise-maker'));
  for (const codeDir of ['src', 'scripts', 'crates', 'Assets/Scripts', 'Assets/Data', 'Assets/Scenes']) {
    addDirIfExists(path.join(gameDir, codeDir));
  }

  for (const dir of rootDirs) {
    walkDir(dir, 0);
  }

  // Also fingerprint depth-0 root-level code/project files (e.g. MonoGame Program.cs, Cargo.toml)
  try {
    const rootEntries = fs.readdirSync(gameDir, { withFileTypes: true });
    for (const ent of rootEntries) {
      if (count >= MAX_SCAN_FILES) break;
      if (!ent.isFile()) continue;
      if (ent.name.startsWith('.')) continue;
      if (!/\.(cs|ts|tsx|js|jsx|mjs|rs|gd|lua|py|csproj|toml|sln)$/i.test(ent.name)) continue;
      const abs = path.join(gameDir, ent.name);
      try {
        const stat = fs.statSync(abs);
        if (stat.isFile()) recordFile(abs, stat);
      } catch {
        // ignore unreadable root file
      }
    }
  } catch {
    // ignore unreadable root dir
  }

  for (const docRel of ['docs/GAME_DESIGN.md', 'docs/design_audit.json']) {
    const abs = path.join(gameDir, docRel);
    try {
      if (fs.existsSync(abs)) {
        const stat = fs.statSync(abs);
        if (stat.isFile()) recordFile(abs, stat);
      }
    } catch {
      // ignore
    }
  }

  return files;
}

export function readBaseline(gameDir: string): ProjectChangeBaseline | null {
  const filePath = getBaselinePath(gameDir);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<ProjectChangeBaseline>;
    if (!raw || typeof raw.capturedAt !== 'string' || !raw.files || typeof raw.files !== 'object') {
      return null;
    }
    const reason =
      raw.reason === 'queue_cleared' || raw.reason === 'manual_checkin' || raw.reason === 'initial'
        ? raw.reason
        : 'initial';
    return {
      version: 1,
      capturedAt: raw.capturedAt,
      reason,
      headSha: typeof raw.headSha === 'string' ? raw.headSha : null,
      files: raw.files as Record<string, BaselineFileEntry>,
    };
  } catch {
    return null;
  }
}

function resolveGitHeadShaSync(gameDir: string): string | null {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: gameDir,
      encoding: 'utf-8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

export function captureBaseline(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  reason: Exclude<DecisionBaselineReason, 'fallback_window'>,
  headSha?: string | null
): ProjectChangeBaseline {
  const resolvedHeadSha = headSha === undefined ? resolveGitHeadShaSync(ctx.gameDir) : headSha;
  const baseline: ProjectChangeBaseline = {
    version: 1,
    capturedAt: new Date().toISOString(),
    reason,
    ...(resolvedHeadSha ? { headSha: resolvedHeadSha } : {}),
    files: scanProjectFilesForBaseline(ctx, cache),
  };
  writeJsonAtomic(getBaselinePath(ctx.gameDir), baseline, { dirMode: 0o700 });
  return baseline;
}

function titleCaseSlug(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

function resolveGroupKeyAndLabel(
  file: DecisionBaselineDeltaFile,
  customTabLabels?: Record<string, string>
): {
  key: string;
  label: string;
  tabId?: string;
} {
  if (file.tabId) {
    if (/^\.mise-maker\/tabs\//i.test(file.path)) {
      const label = customTabLabels?.[file.tabId] || titleCaseSlug(file.tabId) || 'Custom Tab';
      return { key: `custom:${file.tabId}`, label, tabId: file.tabId };
    }
    return {
      key: file.tabId,
      label: WORKSPACE_LABELS[file.tabId] || file.tabId,
      tabId: file.tabId,
    };
  }
  if (file.bucket === 'code') {
    return { key: 'code', label: 'Game code' };
  }
  return { key: file.bucket || 'other', label: WORKSPACE_LABELS[file.bucket] || 'Project files' };
}

function groupDeltaFiles(
  files: DecisionBaselineDeltaFile[],
  customTabLabels?: Record<string, string>
): DecisionBaselineDeltaGroup[] {
  const byKey = new Map<string, Omit<DecisionBaselineDeltaGroup, 'id'>>();
  for (const file of files) {
    const info = resolveGroupKeyAndLabel(file, customTabLabels);
    let grp = byKey.get(info.key);
    if (!grp) {
      grp = {
        key: info.key,
        label: info.label,
        ...(info.tabId ? { tabId: info.tabId } : {}),
        files: [],
        added: 0,
        modified: 0,
        deleted: 0,
      };
      byKey.set(info.key, grp);
    }
    grp.files.push(file);
    if (file.status === 'added') grp.added += 1;
    else if (file.status === 'deleted') grp.deleted += 1;
    else grp.modified += 1;
  }

  return Array.from(byKey.values())
    .map((g) => ({
      ...g,
      files: g.files.sort((a, b) => a.path.localeCompare(b.path)),
    }))
    .sort((a, b) => b.files.length - a.files.length || a.label.localeCompare(b.label))
    .map((g, idx) => ({
      id: `G${idx}`,
      ...g,
    }));
}

export function computeBaselineDelta(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  opts?: {
    baseline?: ProjectChangeBaseline | null;
    fallbackSinceMs?: number | null;
    gitAvailable?: boolean;
    customTabLabels?: Record<string, string>;
  }
): DecisionBaselineSummary {
  const baseline = opts?.baseline !== undefined ? opts.baseline : readBaseline(ctx.gameDir);
  const current = scanProjectFilesForBaseline(ctx, cache);
  const gitAvailable = Boolean(opts?.gitAvailable);

  const deltaFiles: DecisionBaselineDeltaFile[] = [];

  if (baseline) {
    for (const [rel, cur] of Object.entries(current)) {
      const prev = baseline.files[rel];
      if (!prev) {
        deltaFiles.push({
          path: rel,
          status: 'added',
          bucket: cur.bucket,
          ...(cur.tabId ? { tabId: cur.tabId } : {}),
          ...(cur.targetKey ? { targetKey: cur.targetKey } : {}),
          sizeBytes: cur.size,
          mtimeMs: cur.mtimeMs,
        });
        continue;
      }
      const changed =
        (cur.sha256 && prev.sha256 && cur.sha256 !== prev.sha256) ||
        cur.size !== prev.size ||
        cur.mtimeMs !== prev.mtimeMs;
      if (changed) {
        deltaFiles.push({
          path: rel,
          status: 'modified',
          bucket: cur.bucket,
          ...(cur.tabId ? { tabId: cur.tabId } : {}),
          ...(cur.targetKey ? { targetKey: cur.targetKey } : {}),
          sizeBytes: cur.size,
          mtimeMs: cur.mtimeMs,
        });
      }
    }
    for (const [rel, prev] of Object.entries(baseline.files)) {
      if (current[rel]) continue;
      deltaFiles.push({
        path: rel,
        status: 'deleted',
        bucket: prev.bucket,
        ...(prev.tabId ? { tabId: prev.tabId } : {}),
        ...(prev.targetKey ? { targetKey: prev.targetKey } : {}),
      });
    }
    const groups = groupDeltaFiles(deltaFiles, opts?.customTabLabels);
    return {
      hasBaseline: true,
      capturedAt: baseline.capturedAt,
      reason: baseline.reason,
      headSha: baseline.headSha ?? null,
      totalChangedFiles: deltaFiles.length,
      groups,
      gitAvailable,
    };
  }

  // First visit fallback: files touched after lastSeenAt (or within last 72h)
  const cutoffMs =
    typeof opts?.fallbackSinceMs === 'number' && Number.isFinite(opts.fallbackSinceMs)
      ? opts.fallbackSinceMs
      : Date.now() - FALLBACK_WINDOW_MS;
  const assetStatusByRel = new Map(cache.items.map((i) => [i.rel, i.status]));
  const assetsPrefix = normPrefix(ctx.config.assetsDir, 'assets');
  const assetsPrefixLower = `${assetsPrefix.toLowerCase()}/`;

  for (const [rel, cur] of Object.entries(current)) {
    if (cur.mtimeMs <= cutoffMs) continue;
    let status: 'added' | 'modified' = 'modified';
    if (rel.toLowerCase().startsWith(assetsPrefixLower)) {
      const assetRel = rel.slice(assetsPrefixLower.length);
      if (assetStatusByRel.get(assetRel) === 'unreviewed') {
        status = 'added';
      }
    }
    deltaFiles.push({
      path: rel,
      status,
      bucket: cur.bucket,
      ...(cur.tabId ? { tabId: cur.tabId } : {}),
      ...(cur.targetKey ? { targetKey: cur.targetKey } : {}),
      sizeBytes: cur.size,
      mtimeMs: cur.mtimeMs,
    });
  }

  const groups = groupDeltaFiles(deltaFiles, opts?.customTabLabels);
  return {
    hasBaseline: false,
    capturedAt: new Date(cutoffMs).toISOString(),
    reason: 'fallback_window',
    headSha: null,
    totalChangedFiles: deltaFiles.length,
    groups,
    gitAvailable,
  };
}
