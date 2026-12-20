import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  ChangesSummary,
  FeedbackCommitRef,
  OverviewChangedFile,
  OverviewCommitSummary,
  ProjectActivityEvent,
  SinceCheckInNewAsset,
  SinceCheckInSummary,
} from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { type LedgerStateCache, readLedgerSync } from './ledger.ts';
import { classifyModality, matchesAssetIgnore } from './nodeAssetScanner.ts';

const execFileAsync = promisify(execFile);

const GIT_MAX_BUFFER = 10 * 1024 * 1024;
const MAX_COMMIT_FILES = 250;
const FALLBACK_WINDOW_MS = 72 * 60 * 60 * 1000;
const FALLBACK_MAX_COMMITS = 5;

const WORKSPACE_LABEL_BY_TAB: Record<string, string> = {
  assets: 'Assets',
  tuning: 'Tuning',
  levels: 'World & Scene',
  captures: 'Captures',
  performance: 'Performance',
  design: 'Design Audit',
  simulations: 'Simulations',
  narrative: 'Narrative',
  sprites: '2D Sprite Lab',
  combat: 'Action & Feel Lab',
};

function labelForTarget(target: FileTargetClassification, relPath: string): string | null {
  if (target.tabId) {
    if (WORKSPACE_LABEL_BY_TAB[target.tabId]) return WORKSPACE_LABEL_BY_TAB[target.tabId];
    if (/^\.mise-maker\/tabs\//i.test(relPath)) return 'Custom Tabs';
    return target.tabId;
  }
  if (target.bucket === 'code') return 'Game code';
  return null;
}

function isAddedStatus(status: string): boolean {
  return status === 'A' || status === '??';
}

export interface FileTargetClassification {
  bucket: string;
  tabId?: string;
  targetKey?: string;
}

export interface ClassifyTargetDirs {
  assetsDir?: string;
  dataDir?: string;
  stagingDir?: string;
  assetsIgnore?: string[];
}

const CODE_EXT_RE = /\.(cs|gd|gdshader|ts|tsx|js|jsx|mjs|cjs|rs|shader|hlsl|cginc|glsl|wgsl|py)$/i;
const NON_MEDIA_ENGINE_EXT_RE = /\.(unity|prefab|mat|asset|controller|anim|overridecontroller|physicsmaterial|physicmaterial|tscn|tres|scene|asmdef|asmref|cs|gd|gdshader|shader|hlsl|cginc|meta|import|uid)$/i;

function normalizeDirPrefix(raw: string | undefined, fallback: string): string {
  const clean = (raw || fallback).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  return clean || fallback;
}

export function isIgnoredEngineSidecar(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lower = norm.toLowerCase();
  if (/\.meta$/i.test(lower)) return true;
  if (/\.(import|uid)$/i.test(lower)) return true;
  if (/(?:^|\/)_meshes(?:\/|$)/i.test(lower)) return true;
  if (/(?:^|\/)_staging(?:\/|$)/i.test(lower)) return true;
  if (/(?:^|\/)\.godot(?:\/|$)/i.test(lower)) return true;
  if (/^(library|temp|logs|obj|dist|node_modules|target|build|builds|out)\//i.test(lower)) return true;
  return false;
}

function isUnderStagingDir(relPath: string, stagingDir?: string): boolean {
  if (!stagingDir) return false;
  const cleanStaging = normalizeDirPrefix(stagingDir, '').toLowerCase();
  if (!cleanStaging) return false;
  const normLower = relPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  return normLower === cleanStaging || normLower.startsWith(`${cleanStaging}/`);
}

export function classifyFileTarget(relPath: string, dirs?: ClassifyTargetDirs): FileTargetClassification {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lower = norm.toLowerCase();

  if (isIgnoredEngineSidecar(norm) || isUnderStagingDir(norm, dirs?.stagingDir)) {
    return { bucket: 'other' };
  }

  const assetsDir = normalizeDirPrefix(dirs?.assetsDir, 'assets');
  const dataDir = normalizeDirPrefix(dirs?.dataDir, 'data');
  const assetsPrefix = `${assetsDir.toLowerCase()}/`;
  const dataPrefix = `${dataDir.toLowerCase()}/`;

  // 1. Check dataDir BEFORE assetsDir (handles Unity's nested Assets/StreamingAssets inside Assets)
  if (lower.startsWith(dataPrefix)) {
    const underData = norm.slice(dataPrefix.length);
    if (/^(scenes|levels|maps|boards)\//i.test(underData)) {
      return { bucket: 'data', tabId: 'levels', targetKey: norm };
    }
    if (/^(dialogue|narrative|quests)\//i.test(underData)) {
      return { bucket: 'data', tabId: 'narrative', targetKey: underData };
    }
    if (/^sprites\//i.test(underData)) {
      return { bucket: 'data', tabId: 'sprites', targetKey: underData };
    }
    if (/^combat\//i.test(underData) || /^movement\.(json|ron|toml|ya?ml)$/i.test(underData)) {
      return { bucket: 'data', tabId: 'combat', targetKey: underData };
    }
    return { bucket: 'data', tabId: 'tuning', targetKey: underData };
  }

  // 2. Check captures, perf, simulations, design, custom tabs before generic assetsDir
  if (lower.startsWith('docs/captures/')) {
    return { bucket: 'docs', tabId: 'captures', targetKey: norm.slice('docs/captures/'.length) };
  }
  if (lower.startsWith('docs/perf/')) {
    return { bucket: 'docs', tabId: 'performance', targetKey: norm.slice('docs/perf/'.length) };
  }
  if (lower.startsWith('docs/simulations/')) {
    return { bucket: 'docs', tabId: 'simulations', targetKey: norm.slice('docs/simulations/'.length) };
  }
  if (lower === 'docs/game_design.md' || lower === 'docs/design_audit.json') {
    return { bucket: 'docs', tabId: 'design', targetKey: norm };
  }
  const customTabMatch = norm.match(/^\.mise-maker\/tabs\/([a-z0-9][a-z0-9-_]*)\.[tj]sx?$/i);
  if (customTabMatch) {
    return { bucket: 'other', tabId: customTabMatch[1], targetKey: norm };
  }

  // 3. Check code files & code directories BEFORE assetsDir (handles Unity Assets/Scripts/*.cs)
  if (
    lower.startsWith('crates/') ||
    lower.startsWith('src/') ||
    lower.startsWith('scripts/') ||
    lower.startsWith('assets/scripts/') ||
    (CODE_EXT_RE.test(lower) && !lower.startsWith('.mise-maker/'))
  ) {
    return { bucket: 'code' };
  }

  // 4. Check playable assets under assetsDir (skip non-media engine files like .unity/.prefab/.mat/.tscn)
  if (lower.endsWith('.asset') && (lower.startsWith('assets/data/') || lower.includes('/data/'))) {
    return { bucket: 'data', tabId: 'tuning', targetKey: norm };
  }
  if (lower.endsWith('.unity') && (lower.startsWith('assets/scenes/') || lower.includes('/scenes/'))) {
    return { bucket: 'data', tabId: 'levels', targetKey: norm };
  }
  if (lower.startsWith(assetsPrefix)) {
    const ext = path.posix.extname(norm).toLowerCase();
    if (classifyModality(ext) || !NON_MEDIA_ENGINE_EXT_RE.test(lower)) {
      return { bucket: 'assets', tabId: 'assets', targetKey: norm.slice(assetsPrefix.length) };
    }
    return { bucket: 'other' };
  }

  if (lower.startsWith('docs/') || lower.endsWith('.md')) {
    return { bucket: 'docs' };
  }
  return { bucket: 'other' };
}

export async function getRecentGitCommits(
  gameDir: string,
  limit = 8,
  lastSeenAt?: string | null,
  dirs?: ClassifyTargetDirs
): Promise<OverviewCommitSummary[]> {
  try {
    let repoPrefix = '';
    try {
      const prefOut = await execFileAsync('git', ['-C', gameDir, 'rev-parse', '--show-prefix'], {
        timeout: 3000,
        maxBuffer: GIT_MAX_BUFFER,
      });
      repoPrefix = prefOut.stdout.trim().replace(/\\/g, '/');
    } catch {
      repoPrefix = '';
    }

    const out = await execFileAsync(
      'git',
      [
        '-C',
        gameDir,
        '-c',
        'core.quotepath=false',
        'log',
        '-n',
        String(Math.max(1, limit)),
        '--name-status',
        '--format=COMMIT%x1f%H%x1f%h%x1f%an%x1f%aI%x1f%s',
        '--',
        '.',
      ],
      { timeout: 4000, maxBuffer: GIT_MAX_BUFFER }
    );
    const seenMs = lastSeenAt ? Date.parse(lastSeenAt) : NaN;
    const commits: OverviewCommitSummary[] = [];
    let current: {
      sha: string;
      shortSha: string;
      author: string;
      at: string;
      subject: string;
      isNew: boolean;
      files: OverviewChangedFile[];
      filesTotal: number;
      workspaces: Set<string>;
    } | null = null;

    const flushCurrent = () => {
      if (!current) return;
      commits.push({
        sha: current.sha,
        shortSha: current.shortSha,
        author: current.author,
        at: current.at,
        subject: current.subject,
        isNew: current.isNew,
        files: current.files,
        filesTotal: current.filesTotal,
        workspaces: Array.from(current.workspaces),
      });
      current = null;
    };

    for (const rawLine of out.stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('COMMIT\x1f')) {
        flushCurrent();
        const [, sha, shortSha, author, at, subject] = line.split('\x1f');
        if (!sha || !shortSha) continue;
        const atMs = Date.parse(at || '');
        const isNew = Number.isFinite(seenMs) && Number.isFinite(atMs) ? atMs > seenMs : false;
        current = {
          sha,
          shortSha,
          author: author || 'Unknown',
          at: at || '',
          subject: subject || '',
          isNew,
          files: [],
          filesTotal: 0,
          workspaces: new Set(),
        };
        continue;
      }

      if (!current) continue;
      const parts = line.split('\t');
      if (parts.length < 2) continue;
      const rawStatus = parts[0].trim();
      const statusChar = rawStatus.charAt(0).toUpperCase() || 'M';
      let relPath = (statusChar === 'R' || statusChar === 'C' ? parts[parts.length - 1] : parts[1])
        .trim()
        .replace(/^"|"$/g, '')
        .replace(/\\/g, '/');
      if (repoPrefix && relPath.startsWith(repoPrefix)) {
        relPath = relPath.slice(repoPrefix.length);
      }
      if (!relPath || isIgnoredEngineSidecar(relPath) || isUnderStagingDir(relPath, dirs?.stagingDir)) continue;

      const target = classifyFileTarget(relPath, dirs);
      if (
        target.bucket === 'assets' &&
        target.targetKey &&
        dirs?.assetsIgnore &&
        dirs.assetsIgnore.length > 0 &&
        matchesAssetIgnore(target.targetKey, dirs.assetsIgnore, false)
      ) {
        continue;
      }
      const wsLabel = labelForTarget(target, relPath);
      if (wsLabel) current.workspaces.add(wsLabel);
      current.filesTotal += 1;
      if (current.files.length < MAX_COMMIT_FILES) {
        current.files.push({
          status: statusChar,
          path: relPath,
          bucket: target.bucket,
          ...(target.tabId ? { tabId: target.tabId } : {}),
          ...(target.targetKey ? { targetKey: target.targetKey } : {}),
          source: 'commit',
        });
      }
    }
    flushCurrent();
    return commits;
  } catch {
    return [];
  }
}

export function buildSinceCheckInSummary(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache,
  changes: ChangesSummary,
  recentCommits: OverviewCommitSummary[],
  lastSeenAt: string | null,
  activityEvents?: ProjectActivityEvent[]
): SinceCheckInSummary {
  const seenMs = lastSeenAt ? Date.parse(lastSeenAt) : NaN;
  const hasSeenTimestamp = Number.isFinite(seenMs);
  let usedFallbackWindow = false;
  let windowCommits: OverviewCommitSummary[];
  let effectiveSinceMs = seenMs;

  if (hasSeenTimestamp) {
    windowCommits = recentCommits.filter((c) => c.isNew);
  } else {
    usedFallbackWindow = true;
    const cutoff = Date.now() - FALLBACK_WINDOW_MS;
    windowCommits = recentCommits
      .filter((c) => {
        const atMs = Date.parse(c.at || '');
        return Number.isFinite(atMs) && atMs >= cutoff;
      })
      .slice(0, FALLBACK_MAX_COMMITS);
    if (windowCommits.length > 0) {
      const oldestMs = Math.min(
        ...windowCommits.map((c) => Date.parse(c.at || '')).filter((n) => Number.isFinite(n))
      );
      effectiveSinceMs = Number.isFinite(oldestMs) ? oldestMs : cutoff;
    } else {
      effectiveSinceMs = cutoff;
    }
  }

  const ignorePatterns = ctx.config.assetsIgnore;
  const assetsDirNorm = normalizeDirPrefix(ctx.config.assetsDir, 'assets');
  const assetsPrefixLower = `${assetsDirNorm.toLowerCase()}/`;
  const targetDirs: ClassifyTargetDirs = {
    assetsDir: ctx.config.assetsDir,
    dataDir: ctx.config.dataDir,
    stagingDir: ctx.config.stagingDir,
  };
  const shouldIgnoreAsset = (p: string): boolean => {
    const norm = p.replace(/\\/g, '/').replace(/^\/+/, '');
    if (isIgnoredEngineSidecar(norm) || isUnderStagingDir(norm, ctx.config.stagingDir)) return true;
    if (!norm.toLowerCase().startsWith(assetsPrefixLower)) return false;
    const rel = norm.slice(assetsPrefixLower.length);
    return matchesAssetIgnore(rel, ignorePatterns, false);
  };

  const merged = new Map<string, OverviewChangedFile & { _commitShas: Set<string> }>();
  const upsert = (file: OverviewChangedFile, origin: 'working_tree' | 'commit', commitSha?: string) => {
    const normPath = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normPath || shouldIgnoreAsset(normPath)) return;
    const target = file.tabId || file.targetKey ? file : { ...file, ...classifyFileTarget(normPath, targetDirs) };
    const existing = merged.get(normPath);
    if (!existing) {
      const shas = new Set<string>();
      if (commitSha) shas.add(commitSha);
      merged.set(normPath, {
        status: target.status,
        path: normPath,
        bucket: target.bucket,
        ...(target.tabId ? { tabId: target.tabId } : {}),
        ...(target.targetKey ? { targetKey: target.targetKey } : {}),
        source: origin,
        commitCount: origin === 'commit' ? 1 : 0,
        _commitShas: shas,
      });
      return;
    }
    if (origin === 'working_tree') {
      existing.source = existing.source === 'commit' ? 'both' : existing.source;
    } else if (origin === 'commit') {
      existing.source = existing.source === 'working_tree' ? 'both' : existing.source;
      if (commitSha) {
        existing._commitShas.add(commitSha);
        existing.commitCount = existing._commitShas.size;
      }
    }
    // Preserve added status if added in either working tree or commit
    if (isAddedStatus(target.status) && !isAddedStatus(existing.status)) {
      existing.status = target.status;
    }
  };

  for (const wf of changes.files || []) {
    upsert(wf, 'working_tree');
  }
  for (const commit of windowCommits) {
    for (const cf of commit.files || []) {
      upsert(cf, 'commit', commit.sha);
    }
  }

  const files: OverviewChangedFile[] = Array.from(merged.values()).map(({ _commitShas, commitCount, ...rest }) => ({
    ...rest,
    ...(commitCount && commitCount > 0 ? { commitCount } : {}),
  }));

  // Map cache items for fast new-asset lookup (match configured assetsDir prefix)
  const assetByKey = new Map(cache.items.map((it) => [it.key, it]));
  const assetByRel = new Map(cache.items.map((it) => [it.rel, it]));
  const newAssets: SinceCheckInNewAsset[] = [];
  for (const f of files) {
    if (f.bucket !== 'assets' || !isAddedStatus(f.status)) continue;
    const rel = f.targetKey || (f.path.toLowerCase().startsWith(assetsPrefixLower) ? f.path.slice(assetsPrefixLower.length) : f.path);
    const key = `assets/${rel}`;
    const item = assetByKey.get(key) || assetByRel.get(rel);
    if (!item) continue;
    if (/(?:^|\/)_staging(?:\/|$)/i.test(item.rel) || isUnderStagingDir(f.path, ctx.config.stagingDir)) continue;
    newAssets.push({
      key: item.key,
      rel: item.rel,
      modality: item.modality,
      ext: path.posix.extname(item.rel).replace(/^\./, '').toLowerCase() || String(item.meta?.ext || ''),
      status: item.status,
      sizeBytes: Number(item.meta?.size_bytes || 0),
      source: f.source || 'working_tree',
    });
  }

  // Unlogged feature commits: commits touching >=3 files or adding assets/data with 0 agent_fix events in window
  const hasRecentAgentFix =
    Array.isArray(activityEvents) &&
    activityEvents.some((ev) => {
      if (ev.kind !== 'agent_fix') return false;
      const evMs = Date.parse(ev.at || '');
      return Number.isFinite(evMs) && Number.isFinite(effectiveSinceMs) ? evMs >= effectiveSinceMs : false;
    });

  let hasLedgerFixInWindow = hasRecentAgentFix;
  if (!hasLedgerFixInWindow && cache.ledger) {
    const checkAddressedAt = (raw: unknown): boolean => {
      if (!raw || typeof raw !== 'object') return false;
      const af = (raw as Record<string, unknown>).agent_fix as Record<string, unknown> | undefined;
      if (!af || typeof af.addressed_at !== 'string') return false;
      const ms = Date.parse(af.addressed_at);
      return Number.isFinite(ms) && Number.isFinite(effectiveSinceMs) && ms >= effectiveSinceMs;
    };
    for (const v of Object.values(cache.ledger.assets || {})) {
      if (checkAddressedAt(v)) {
        hasLedgerFixInWindow = true;
        break;
      }
    }
    if (!hasLedgerFixInWindow) {
      for (const n of cache.ledger.general_notes || []) {
        if (checkAddressedAt(n)) {
          hasLedgerFixInWindow = true;
          break;
        }
      }
    }
  }

  const unloggedCommitShas: string[] = [];
  if (!hasLedgerFixInWindow) {
    for (const c of windowCommits) {
      const totalFiles = c.filesTotal ?? c.files?.length ?? 0;
      const addedAssetOrData = (c.files || []).some(
        (f) => isAddedStatus(f.status) && (f.bucket === 'assets' || f.bucket === 'data')
      );
      if (totalFiles >= 3 || addedAssetOrData) {
        unloggedCommitShas.push(c.shortSha);
      }
    }
  }

  return {
    sinceAt: hasSeenTimestamp ? lastSeenAt : null,
    usedFallbackWindow,
    commitCount: windowCommits.length,
    uncommittedCount: changes.files.length,
    files,
    newAssets,
    unloggedCommitShas,
  };
}

export async function isGitWorkingTreeClean(gameDir: string): Promise<boolean> {
  try {
    const out = await execFileAsync(
      'git',
      ['-C', gameDir, '-c', 'core.quotepath=false', 'status', '--porcelain', '--', '.'],
      { timeout: 3000, maxBuffer: GIT_MAX_BUFFER }
    );
    return out.stdout.trim().length === 0;
  } catch {
    return false;
  }
}

export async function resolveGitCommitRef(
  gameDir: string,
  ref = 'HEAD'
): Promise<FeedbackCommitRef | null> {
  const cleanRef = String(ref || 'HEAD').trim();
  if (!cleanRef || !/^[a-zA-Z0-9][a-zA-Z0-9._/^~-]*$/.test(cleanRef)) {
    return null;
  }
  try {
    const out = await execFileAsync(
      'git',
      ['-C', gameDir, 'log', '-1', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s', '--end-of-options', cleanRef],
      { timeout: 3000, maxBuffer: GIT_MAX_BUFFER }
    );
    const line = out.stdout.trim();
    if (!line) return null;
    const [sha, shortSha, author, at, subject] = line.split('\x1f');
    if (!sha || !shortSha) return null;
    return {
      sha,
      shortSha,
      subject: subject || '',
      ...(author ? { author } : {}),
      ...(at ? { at } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Resolves a git commit reference for `review_mark_addressed`:
 * - If an explicit commit SHA/ref was supplied, resolves it directly.
 * - Otherwise, only auto-attaches HEAD when the working tree is clean so
 *   dirty uncommitted edits are never misattributed to an older unrelated commit.
 */
export async function resolveAddressedCommit(
  gameDir: string,
  explicitCommit?: string
): Promise<FeedbackCommitRef | undefined> {
  const trimmed = typeof explicitCommit === 'string' ? explicitCommit.trim() : '';
  if (trimmed) {
    return (await resolveGitCommitRef(gameDir, trimmed)) || undefined;
  }
  const clean = await isGitWorkingTreeClean(gameDir);
  if (!clean) return undefined;
  return (await resolveGitCommitRef(gameDir, 'HEAD')) || undefined;
}

export async function getChangesSummary(
  ctx: ResolvedStudioContext,
  cache: LedgerStateCache
): Promise<ChangesSummary> {
  const ledger = readLedgerSync(ctx.ledgerPath);
  const items = cache.items;

  let isGitRepo = false;
  let branch = '';
  const files: ChangesSummary['files'] = [];
  let diffStat = '';

  try {
    const insideOut = await execFileAsync('git', ['-C', ctx.gameDir, 'rev-parse', '--is-inside-work-tree'], {
      timeout: 3000,
      maxBuffer: GIT_MAX_BUFFER,
    });
    if (insideOut.stdout.trim() === 'true') {
      isGitRepo = true;
      try {
        const branchOut = await execFileAsync('git', ['-C', ctx.gameDir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
          timeout: 3000,
          maxBuffer: GIT_MAX_BUFFER,
        });
        branch = branchOut.stdout.trim();
      } catch {
        // Fresh `git init` with unborn HEAD
        try {
          const symOut = await execFileAsync('git', ['-C', ctx.gameDir, 'symbolic-ref', '--short', 'HEAD'], {
            timeout: 3000,
            maxBuffer: GIT_MAX_BUFFER,
          });
          branch = symOut.stdout.trim();
        } catch {
          branch = '';
        }
      }

      let repoPrefix = '';
      try {
        const prefOut = await execFileAsync('git', ['-C', ctx.gameDir, 'rev-parse', '--show-prefix'], {
          timeout: 3000,
          maxBuffer: GIT_MAX_BUFFER,
        });
        repoPrefix = prefOut.stdout.trim().replace(/\\/g, '/');
      } catch {
        repoPrefix = '';
      }

      const statusOut = await execFileAsync(
        'git',
        ['-C', ctx.gameDir, '-c', 'core.quotepath=false', 'status', '--porcelain', '-uall', '--', '.'],
        { timeout: 3000, maxBuffer: GIT_MAX_BUFFER }
      );
      for (const rawLine of statusOut.stdout.split('\n')) {
        if (rawLine.length < 4) continue;
        const st = rawLine.slice(0, 2).trim() || 'M';
        let p = rawLine.slice(3).trim();
        if (p.includes(' -> ')) p = p.split(' -> ')[1].trim();
        p = p.replace(/^"|"$/g, '').replace(/\\/g, '/');
        if (repoPrefix && p.startsWith(repoPrefix)) {
          p = p.slice(repoPrefix.length);
        }
        if (p && !isIgnoredEngineSidecar(p) && !isUnderStagingDir(p, ctx.config.stagingDir)) {
          const target = classifyFileTarget(p, {
            assetsDir: ctx.config.assetsDir,
            dataDir: ctx.config.dataDir,
            stagingDir: ctx.config.stagingDir,
          });
          files.push({
            status: st,
            path: p,
            bucket: target.bucket,
            ...(target.tabId ? { tabId: target.tabId } : {}),
            ...(target.targetKey ? { targetKey: target.targetKey } : {}),
          });
        }
      }

      const diffOut = await execFileAsync('git', ['-C', ctx.gameDir, 'diff', '--stat', '--', '.'], {
        timeout: 3000,
        maxBuffer: GIT_MAX_BUFFER,
      });
      diffStat = diffOut.stdout.trim();
    }
  } catch {
    isGitRepo = false;
  }

  const isActionableSimple = (v: { status?: string; note?: string }) =>
    v.status === 'redo' || v.status === 'edit' || (v.status === 'unreviewed' && Boolean(v.note?.trim()));

  const reReview = items.filter((i) => i.status === 're-review').length;
  const queuedAssets = items.filter((i) => i.status === 'redo' || i.status === 'edit').length;
  const openPins = (ledger.level_pins || []).filter((p) => p.status === 'open').length;
  const entityReviews = Object.values(ledger.level_entity_reviews || {}).filter(isActionableSimple).length;
  const animReviews = Object.values(ledger.animation_reviews || {}).filter(isActionableSimple).length;
  const combatReviews = Object.values(ledger.combat_reviews || {}).filter(isActionableSimple).length;
  let openCaptureIssues = 0;
  for (const rev of Object.values(ledger.capture_reviews || {})) {
    const openAnns = (rev.annotations || []).filter((a) => a.status === 'open').length;
    if (openAnns > 0) {
      openCaptureIssues += openAnns;
    } else if (rev.status === 'redo' || rev.status === 'edit') {
      openCaptureIssues += 1;
    }
  }
  const dataReviews = Object.values(ledger.data_reviews || {}).filter(isActionableSimple).length;
  const designReviews = Object.values(ledger.design_reviews || {}).filter(isActionableSimple).length;
  const simulationReviews = Object.values(ledger.simulation_reviews || {}).filter(isActionableSimple).length;
  const narrativeReviews = Object.values(ledger.narrative_reviews || {}).filter(isActionableSimple).length;
  const perfReviews = Object.values(ledger.perf_reviews || {}).filter(isActionableSimple).length;
  let customReviews = 0;
  for (const section of Object.values(ledger.custom_reviews || {})) {
    for (const v of Object.values(section || {})) {
      if (isActionableSimple(v)) {
        customReviews += 1;
      }
    }
  }
  const hasGeneralFeedback =
    Boolean(ledger.general_feedback?.trim()) ||
    (ledger.general_notes || []).some((n) => n.status === 'open' || n.status === 're-review') ||
    Object.values(ledger.level_general_feedback || {}).some((t) => Boolean(t?.trim()));

  return {
    isGitRepo,
    branch,
    files,
    diffStat,
    ledgerCounts: {
      reReview,
      queuedAssets,
      openPins,
      entityReviews,
      animReviews,
      combatReviews,
      openCaptureIssues,
      dataReviews,
      designReviews,
      simulationReviews,
      narrativeReviews,
      perfReviews,
      customReviews,
      hasGeneralFeedback,
    },
    updatedAt: new Date().toISOString(),
  };
}
