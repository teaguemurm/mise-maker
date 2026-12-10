import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ChangesSummary } from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import { type LedgerStateCache, readLedgerSync } from './ledger.ts';

const execFileAsync = promisify(execFile);

function classifyBucket(relPath: string): string {
  if (relPath.startsWith('data/')) return 'data';
  if (relPath.startsWith('assets/')) return 'assets';
  if (relPath.startsWith('crates/') || relPath.startsWith('src/')) return 'code';
  if (relPath.startsWith('docs/') || relPath.endsWith('.md')) return 'docs';
  return 'other';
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
      if (p) files.push({ status: st, path: p, bucket: classifyBucket(p) });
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
