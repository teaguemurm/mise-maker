import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ChangesSummary, FeedbackCommitRef, OverviewCommitSummary } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { type LedgerStateCache, readLedgerSync } from './ledger.ts';

const execFileAsync = promisify(execFile);

export interface FileTargetClassification {
  bucket: string;
  tabId?: string;
  targetKey?: string;
}

export function classifyFileTarget(relPath: string): FileTargetClassification {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (norm.startsWith('assets/')) {
    return { bucket: 'assets', tabId: 'assets', targetKey: norm.slice('assets/'.length) };
  }
  if (norm.startsWith('data/')) {
    const underData = norm.slice('data/'.length);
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
  if (norm.startsWith('docs/captures/')) {
    return { bucket: 'docs', tabId: 'captures', targetKey: norm.slice('docs/captures/'.length) };
  }
  if (norm.startsWith('docs/perf/')) {
    return { bucket: 'docs', tabId: 'performance', targetKey: norm.slice('docs/perf/'.length) };
  }
  if (norm.startsWith('docs/simulations/')) {
    return { bucket: 'docs', tabId: 'simulations', targetKey: norm.slice('docs/simulations/'.length) };
  }
  if (norm === 'docs/GAME_DESIGN.md' || norm === 'docs/design_audit.json') {
    return { bucket: 'docs', tabId: 'design', targetKey: norm };
  }
  const customTabMatch = norm.match(/^\.mise-maker\/tabs\/([a-z0-9][a-z0-9-_]*)\.[tj]sx?$/i);
  if (customTabMatch) {
    return { bucket: 'other', tabId: customTabMatch[1], targetKey: norm };
  }
  if (norm.startsWith('crates/') || norm.startsWith('src/')) {
    return { bucket: 'code' };
  }
  if (norm.startsWith('docs/') || norm.endsWith('.md')) {
    return { bucket: 'docs' };
  }
  return { bucket: 'other' };
}

export async function getRecentGitCommits(
  gameDir: string,
  limit = 8,
  lastSeenAt?: string | null
): Promise<OverviewCommitSummary[]> {
  try {
    const out = await execFileAsync(
      'git',
      ['-C', gameDir, 'log', `-n`, String(Math.max(1, limit)), '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s'],
      { timeout: 3000 }
    );
    const seenMs = lastSeenAt ? Date.parse(lastSeenAt) : NaN;
    const commits: OverviewCommitSummary[] = [];
    for (const rawLine of out.stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const [sha, shortSha, author, at, subject] = line.split('\x1f');
      if (!sha || !shortSha) continue;
      const atMs = Date.parse(at || '');
      const isNew = Number.isFinite(seenMs) && Number.isFinite(atMs) ? atMs > seenMs : false;
      commits.push({
        sha,
        shortSha,
        author: author || 'Unknown',
        at: at || '',
        subject: subject || '',
        isNew,
      });
    }
    return commits;
  } catch {
    return [];
  }
}

export async function isGitWorkingTreeClean(gameDir: string): Promise<boolean> {
  try {
    const out = await execFileAsync('git', ['-C', gameDir, 'status', '--porcelain'], {
      timeout: 3000,
    });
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
  if (!cleanRef || !/^[a-zA-Z0-9._/^~-]+$/.test(cleanRef)) {
    return null;
  }
  try {
    const out = await execFileAsync(
      'git',
      ['-C', gameDir, 'log', '-1', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s', cleanRef],
      { timeout: 3000 }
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
    const branchOut = await execFileAsync('git', ['-C', ctx.gameDir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      timeout: 3000,
    });
    isGitRepo = true;
    branch = branchOut.stdout.trim();

    const statusOut = await execFileAsync('git', ['-C', ctx.gameDir, 'status', '--porcelain'], {
      timeout: 3000,
    });
    for (const rawLine of statusOut.stdout.split('\n')) {
      if (rawLine.length < 4) continue;
      const st = rawLine.slice(0, 2).trim() || 'M';
      let p = rawLine.slice(3).trim();
      if (p.includes(' -> ')) p = p.split(' -> ')[1].trim();
      p = p.replace(/^"|"$/g, '');
      if (p) {
        const target = classifyFileTarget(p);
        files.push({
          status: st,
          path: p,
          bucket: target.bucket,
          ...(target.tabId ? { tabId: target.tabId } : {}),
          ...(target.targetKey ? { targetKey: target.targetKey } : {}),
        });
      }
    }

    const diffOut = await execFileAsync('git', ['-C', ctx.gameDir, 'diff', '--stat'], {
      timeout: 3000,
    });
    diffStat = diffOut.stdout.trim();
  } catch {
    isGitRepo = false;
  }

  const reReview = items.filter((i) => i.status === 're-review').length;
  const queuedAssets = items.filter((i) => i.status === 'redo' || i.status === 'edit').length;
  const openPins = (ledger.level_pins || []).filter((p) => p.status === 'open').length;
  const entityReviews = Object.values(ledger.level_entity_reviews || {}).filter(
    (v) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
  ).length;
  const animReviews = Object.values(ledger.animation_reviews || {}).filter(
    (v) => v.status === 'redo' || v.status === 'edit'
  ).length;
  const combatReviews = Object.values(ledger.combat_reviews || {}).filter(
    (v) => v.status === 'redo' || v.status === 'edit'
  ).length;
  let openCaptureIssues = 0;
  for (const rev of Object.values(ledger.capture_reviews || {})) {
    const openAnns = (rev.annotations || []).filter((a) => a.status === 'open').length;
    if (openAnns > 0) {
      openCaptureIssues += openAnns;
    } else if (rev.status === 'redo' || rev.status === 'edit') {
      openCaptureIssues += 1;
    }
  }
  const dataReviews = Object.values(ledger.data_reviews || {}).filter(
    (v) => v.status === 'redo' || v.status === 'edit'
  ).length;
  const designReviews = Object.values(ledger.design_reviews || {}).filter(
    (v) => v.status === 'redo' || v.status === 'edit'
  ).length;
  const simulationReviews = Object.values(ledger.simulation_reviews || {}).filter(
    (v) => v.status === 'redo' || v.status === 'edit' || v.note?.trim()
  ).length;
  const narrativeReviews = Object.values(ledger.narrative_reviews || {}).filter(
    (v) => v.status === 'redo' || v.status === 'edit' || v.note?.trim()
  ).length;
  const perfReviews = Object.values(ledger.perf_reviews || {}).filter(
    (v) => v.status === 'redo' || v.status === 'edit' || v.note?.trim()
  ).length;
  let customReviews = 0;
  for (const section of Object.values(ledger.custom_reviews || {})) {
    for (const v of Object.values(section || {})) {
      if (v.status === 'redo' || v.status === 'edit' || v.note?.trim()) {
        customReviews += 1;
      }
    }
  }
  const hasGeneralFeedback =
    Boolean(ledger.general_feedback?.trim()) ||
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
