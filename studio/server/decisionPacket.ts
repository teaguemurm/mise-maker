import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  DecisionBaselineDeltaGroup,
  DecisionBaselineSummary,
  OverviewCommitSummary,
  StudioDriftReport,
} from '../src/shared/types.ts';
import type { ResolvedStudioContext } from './config.ts';
import type { LedgerStateCache } from './ledger.ts';

const execFileAsync = promisify(execFile);

export const RUBRIC_VERSION = 'v2';
const MAX_PACKET_CHARS = 12_000;
const MAX_DIFF_CHARS = 7_500;
const MAX_GROUPS = 8;
const MAX_COMMITS = 8;
const MAX_OPEN_ITEMS = 15;
const TEXT_EXT_RE =
  /\.(json|ron|toml|ya?ml|ts|tsx|js|jsx|mjs|cjs|cs|rs|gd|lua|py|md|txt|css|html|glsl|wgsl|hlsl|shader|asset|prefab|unity|tmj|ldtk|tscn|tres|cfg|ini)$/i;
const VALID_SHA_RE = /^[0-9a-f]{7,40}$/i;

export interface DecisionOpenItemRef {
  uid: string;
  section: string;
  key: string;
  title: string;
  tabId: string;
  note: string;
  annotationId?: string;
  customTabId?: string;
  latestReply?: string;
}

export interface DecisionTabRef {
  id: string;
  label: string;
}

export interface ChangeDecisionPacket {
  fingerprint: string;
  model: string;
  rubricVersion: string;
  input: string;
  groups: Array<DecisionBaselineDeltaGroup & { slotId: string }>;
  commits: Array<OverviewCommitSummary & { slotId: string }>;
  openItems: Array<DecisionOpenItemRef & { slotId: string }>;
  activeTabs: DecisionTabRef[];
  baseline: DecisionBaselineSummary;
}

export function computePacketFingerprint(parts: {
  model: string;
  rubricVersion: string;
  baselineCapturedAt: string | null;
  baselineReason: string;
  groups: DecisionBaselineDeltaGroup[];
  commitShas: string[];
  openItemUids: string[];
  activeTabIds: string[];
}): string {
  const hash = crypto.createHash('sha256');
  const fileEntries = parts.groups
    .flatMap((g) => g.files.map((f) => `${f.status}:${f.path}:${f.sizeBytes ?? 0}:${f.mtimeMs ?? 0}`))
    .sort();
  hash.update(
    JSON.stringify({
      model: parts.model,
      rubricVersion: parts.rubricVersion,
      baselineCapturedAt: parts.baselineCapturedAt,
      baselineReason: parts.baselineReason,
      files: fileEntries,
      commits: [...parts.commitShas].sort(),
      openItems: [...parts.openItemUids].sort(),
      tabs: [...parts.activeTabIds].sort(),
    })
  );
  return hash.digest('hex').slice(0, 16);
}

async function readOptionalGitDiffExcerpts(
  gameDir: string,
  samplePaths: string[],
  maxChars: number,
  baselineHeadSha?: string | null,
  addedTextPaths: string[] = []
): Promise<string> {
  if (samplePaths.length === 0 || maxChars <= 0) return '';
  let diffOut = '';
  const cleanPaths = samplePaths.slice(0, 12);
  const hasValidSha = Boolean(baselineHeadSha && VALID_SHA_RE.test(baselineHeadSha));
  const diffArgs = hasValidSha
    ? ['-C', gameDir, 'diff', baselineHeadSha!, '--unified=1', '--no-color', '--', ...cleanPaths]
    : ['-C', gameDir, 'diff', '--unified=1', '--no-color', '--', ...cleanPaths];
  try {
    const res = await execFileAsync('git', diffArgs, {
      timeout: 3000,
      maxBuffer: 2 * 1024 * 1024,
    });
    diffOut = res.stdout.trim();
  } catch {
    if (hasValidSha) {
      try {
        const fallback = await execFileAsync(
          'git',
          ['-C', gameDir, 'diff', '--unified=1', '--no-color', '--', ...cleanPaths],
          { timeout: 3000, maxBuffer: 2 * 1024 * 1024 }
        );
        diffOut = fallback.stdout.trim();
      } catch {
        diffOut = '';
      }
    }
  }

  // Append compact previews for newly added untracked text files absent from `git diff`
  const parts: string[] = [];
  if (diffOut) parts.push(diffOut);
  let used = diffOut.length;

  for (const rel of addedTextPaths) {
    if (used >= maxChars) break;
    const norm = rel.replace(/\\/g, '/');
    if (diffOut.includes(`+++ b/${norm}`) || diffOut.includes(`diff --git a/${norm}`)) {
      continue;
    }
    const abs = path.join(gameDir, norm);
    try {
      const raw = fs.readFileSync(abs, 'utf-8');
      const body = raw
        .slice(0, 1500)
        .split(/\r?\n/)
        .map((l) => `+${l}`)
        .join('\n');
      const block = `--- /dev/null\n+++ b/${norm}\n${body}`;
      if (used + block.length + 2 > maxChars) {
        const remaining = maxChars - used - 2;
        if (remaining > 80) {
          parts.push(`${block.slice(0, remaining)}\n…[new file truncated]`);
          used = maxChars;
        }
        break;
      }
      parts.push(block);
      used += block.length + 2;
    } catch {
      // ignore unreadable file
    }
  }

  const combined = parts.join('\n\n').trim();
  if (!combined) return '';
  return combined.length > maxChars ? `${combined.slice(0, maxChars)}\n…[diff truncated]` : combined;
}

async function resolveCommitsSinceHeadSha(
  gameDir: string,
  headSha: string
): Promise<Set<string> | null> {
  if (!VALID_SHA_RE.test(headSha)) return null;
  try {
    const res = await execFileAsync(
      'git',
      ['-C', gameDir, 'rev-list', `--max-count=${MAX_COMMITS}`, `${headSha}..HEAD`],
      { timeout: 2000, maxBuffer: 256 * 1024 }
    );
    const shas = res.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return new Set(shas);
  } catch {
    return null;
  }
}

function summarizeJsonForExcerpt(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 2000) {
    try {
      const compact = JSON.stringify(JSON.parse(trimmed));
      return compact.length > 600 ? `${compact.slice(0, 600)}…` : compact;
    } catch {
      return trimmed.slice(0, 400).replace(/\s+/g, ' ');
    }
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const keys = Object.keys(obj).slice(0, 16);
      const samples: string[] = [];
      for (const k of keys) {
        const v = obj[k];
        if (Array.isArray(v) && v.length > 0 && v[0] && typeof v[0] === 'object') {
          const ids = v
            .slice(0, 6)
            .map((item) => {
              const rec = item as Record<string, unknown>;
              return String(rec.id ?? rec.name ?? rec.title ?? rec.key ?? '').trim();
            })
            .filter(Boolean);
          if (ids.length > 0) {
            samples.push(`${k}[${v.length}]: ${ids.join(', ')}`);
          }
        }
      }
      return samples.length > 0
        ? `JSON keys: ${keys.join(', ')} | ${samples.slice(0, 3).join('; ')}`
        : `JSON keys: ${keys.join(', ')}`;
    }
    if (Array.isArray(parsed)) {
      const ids = parsed
        .slice(0, 8)
        .map((item) => {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            return String(rec.id ?? rec.name ?? rec.title ?? rec.key ?? '').trim();
          }
          return '';
        })
        .filter(Boolean);
      return ids.length > 0
        ? `JSON array (${parsed.length} items): ${ids.join(', ')}`
        : `JSON array (${parsed.length} items)`;
    }
  } catch {
    return trimmed.slice(0, 220).replace(/\s+/g, ' ');
  }
  return '';
}

function readDiskExcerpts(
  gameDir: string,
  groups: DecisionBaselineDeltaGroup[],
  maxChars: number
): string {
  const lines: string[] = [];
  let used = 0;
  for (const grp of groups) {
    for (const file of grp.files) {
      if (file.status === 'deleted') continue;
      if (!TEXT_EXT_RE.test(file.path)) continue;
      if (used >= maxChars) return lines.join('\n');
      const abs = path.join(gameDir, file.path);
      try {
        const raw = fs.readFileSync(abs, 'utf-8');
        let snippet = '';
        if (/\.json$/i.test(file.path)) {
          snippet = summarizeJsonForExcerpt(raw);
        } else {
          snippet = raw
            .split('\n')
            .slice(0, 12)
            .join('\n')
            .slice(0, 280);
        }
        const entry = `- ${file.path}: ${snippet}`;
        if (used + entry.length > maxChars) break;
        lines.push(entry);
        used += entry.length + 1;
      } catch {
        // ignore unreadable files
      }
    }
  }
  return lines.join('\n');
}

export async function buildChangeDecisionPacket(
  ctx: ResolvedStudioContext,
  _cache: LedgerStateCache,
  inputs: {
    baselineDelta: DecisionBaselineSummary;
    recentCommits?: OverviewCommitSummary[];
    studioDrift?: StudioDriftReport;
    openItems: DecisionOpenItemRef[];
    activeTabs: DecisionTabRef[];
    model: string;
    includeExcerpts?: boolean;
  }
): Promise<ChangeDecisionPacket> {
  const groups = inputs.baselineDelta.groups.slice(0, MAX_GROUPS).map((g, i) => ({
    ...g,
    slotId: `G${i}`,
  }));
  const baselineMs = inputs.baselineDelta.capturedAt
    ? Date.parse(inputs.baselineDelta.capturedAt)
    : NaN;
  const revListShas =
    inputs.baselineDelta.gitAvailable && inputs.baselineDelta.headSha
      ? await resolveCommitsSinceHeadSha(ctx.gameDir, inputs.baselineDelta.headSha)
      : null;
  const recentCommits = (inputs.recentCommits || [])
    .filter((c) => {
      if (revListShas) {
        return revListShas.has(c.sha);
      }
      if (!Number.isFinite(baselineMs)) return true;
      const atMs = Date.parse(c.at || '');
      return !Number.isFinite(atMs) || atMs >= baselineMs - 2000;
    })
    .slice(0, MAX_COMMITS)
    .map((c, i) => ({ ...c, slotId: `C${i}` }));
  const openItems = inputs.openItems.slice(0, MAX_OPEN_ITEMS).map((it, i) => ({
    ...it,
    slotId: `O${i}`,
  }));

  const fingerprint = computePacketFingerprint({
    model: inputs.model,
    rubricVersion: RUBRIC_VERSION,
    baselineCapturedAt: inputs.baselineDelta.capturedAt,
    baselineReason: inputs.baselineDelta.reason,
    groups: inputs.baselineDelta.groups,
    commitShas: recentCommits.map((c) => c.sha),
    openItemUids: openItems.map((it) => it.uid),
    activeTabIds: inputs.activeTabs.map((t) => t.id),
  });

  const sections: string[] = [];
  sections.push(
    `PROJECT: ${ctx.config.title} (${ctx.config.genre || 'game'})`,
    `ACTIVE WORKSPACES: ${inputs.activeTabs.map((t) => `${t.id} (${t.label})`).join(', ')}`,
    `BASELINE: reason=${inputs.baselineDelta.reason}, hasBaseline=${inputs.baselineDelta.hasBaseline}, capturedAt=${inputs.baselineDelta.capturedAt || 'none'}, totalChangedFiles=${inputs.baselineDelta.totalChangedFiles}`
  );

  if (groups.length > 0) {
    sections.push('\nCHANGED WORKSPACE GROUPS:');
    for (const g of groups) {
      const sample = g.files
        .slice(0, 8)
        .map((f) => `${f.status === 'added' ? '+' : f.status === 'deleted' ? '-' : '~'}${f.path}`)
        .join(', ');
      const extra = g.files.length > 8 ? ` (+${g.files.length - 8} more)` : '';
      sections.push(
        `[${g.slotId}] ${g.label} (key=${g.key}, total=${g.files.length}, +${g.added} ~${g.modified} -${g.deleted}): ${sample}${extra}`
      );
    }
  } else {
    sections.push('\nCHANGED WORKSPACE GROUPS: none');
  }

  if (recentCommits.length > 0) {
    sections.push('\nOPTIONAL GIT COMMITS IN WINDOW:');
    for (const c of recentCommits) {
      sections.push(
        `[${c.slotId}] ${c.shortSha} "${c.subject}" (${c.filesTotal ?? c.files?.length ?? 0} files, workspaces=${(c.workspaces || []).join('/') || 'none'})`
      );
    }
  }

  const driftItems = inputs.studioDrift?.items || [];
  if (driftItems.length > 0) {
    sections.push('\nDETECTED STUDIO DRIFT:');
    for (const d of driftItems.slice(0, 8)) {
      sections.push(`- ${d.kind}: ${d.title}`);
    }
  }

  if (openItems.length > 0) {
    sections.push('\nOPEN REVIEW QUEUE ITEMS:');
    for (const it of openItems) {
      const noteSnippet = (it.note || '').replace(/\s+/g, ' ').slice(0, 120);
      const replySnippet = (it.latestReply || '').replace(/\s+/g, ' ').slice(0, 140);
      sections.push(
        `[${it.slotId}] (${it.section}) ${it.title}${noteSnippet ? ` — "${noteSnippet}"` : ''}${replySnippet ? ` | latest reply: "${replySnippet}"` : ''}`
      );
    }
  }

  if (inputs.includeExcerpts !== false && groups.length > 0) {
    const textFiles = groups
      .flatMap((g) => g.files)
      .filter((f) => f.status !== 'deleted' && TEXT_EXT_RE.test(f.path));
    const textPaths = textFiles.map((f) => f.path);
    const addedTextPaths = textFiles.filter((f) => f.status === 'added').map((f) => f.path);
    let excerpt = '';
    if (inputs.baselineDelta.gitAvailable && textPaths.length > 0) {
      excerpt = await readOptionalGitDiffExcerpts(
        ctx.gameDir,
        textPaths,
        MAX_DIFF_CHARS,
        inputs.baselineDelta.headSha,
        addedTextPaths
      );
    }
    if (!excerpt) {
      excerpt = readDiskExcerpts(ctx.gameDir, groups, Math.min(3_200, MAX_DIFF_CHARS));
    }
    if (excerpt) {
      sections.push('\nBOUNDED CHANGE EXCERPTS:', excerpt);
    }
  }

  let input = sections.join('\n');
  if (input.length > MAX_PACKET_CHARS) {
    input = `${input.slice(0, MAX_PACKET_CHARS)}\n…[packet truncated]`;
  }

  return {
    fingerprint,
    model: inputs.model,
    rubricVersion: RUBRIC_VERSION,
    input,
    groups,
    commits: recentCommits,
    openItems,
    activeTabs: inputs.activeTabs,
    baseline: inputs.baselineDelta,
  };
}

export async function buildSingleCommitReplayPacket(
  ctx: ResolvedStudioContext,
  commitSha: string,
  activeTabs: DecisionTabRef[],
  model: string
): Promise<{
  sha: string;
  shortSha: string;
  subject: string;
  filesCount: number;
  packet: ChangeDecisionPacket;
}> {
  const showMeta = await execFileAsync(
    'git',
    ['-C', ctx.gameDir, 'show', '--no-color', '--stat', '--format=%H%x1f%h%x1f%aI%x1f%s', '--unified=1', commitSha],
    { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }
  );
  const lines = showMeta.stdout.split('\n');
  const header = lines.shift() || '';
  const [sha, shortSha, at, subject] = header.split('\x1f');
  const bodyRaw = lines.join('\n').trim();
  const body = bodyRaw.length > 9_000 ? `${bodyRaw.slice(0, 9_000)}\n…[truncated]` : bodyRaw;

  const filesOut = await execFileAsync(
    'git',
    ['-C', ctx.gameDir, 'diff-tree', '--no-commit-id', '--name-status', '-r', commitSha],
    { timeout: 4000, maxBuffer: 2 * 1024 * 1024 }
  );
  const fileLines = filesOut.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const syntheticGroup: DecisionBaselineDeltaGroup = {
    id: 'G0',
    key: 'commit',
    label: `Commit ${shortSha || commitSha.slice(0, 7)}`,
    files: fileLines.slice(0, 80).map((l) => {
      const [rawStatus, p] = l.split('\t');
      const status =
        rawStatus?.startsWith('A') ? 'added' : rawStatus?.startsWith('D') ? 'deleted' : 'modified';
      return { path: p || l, status, bucket: 'other' };
    }),
    added: fileLines.filter((l) => l.startsWith('A')).length,
    modified: fileLines.filter((l) => !l.startsWith('A') && !l.startsWith('D')).length,
    deleted: fileLines.filter((l) => l.startsWith('D')).length,
  };

  const baseline: DecisionBaselineSummary = {
    hasBaseline: true,
    capturedAt: at || null,
    reason: 'manual_checkin',
    headSha: sha || commitSha,
    totalChangedFiles: fileLines.length,
    groups: [syntheticGroup],
    gitAvailable: true,
  };

  const commit: OverviewCommitSummary & { slotId: string } = {
    sha: sha || commitSha,
    shortSha: shortSha || commitSha.slice(0, 7),
    author: '',
    at: at || '',
    subject: subject || '',
    isNew: true,
    files: [],
    filesTotal: fileLines.length,
    workspaces: [],
    slotId: 'C0',
  };

  const input = [
    `PROJECT: ${ctx.config.title} (${ctx.config.genre || 'game'})`,
    `ACTIVE WORKSPACES: ${activeTabs.map((t) => `${t.id} (${t.label})`).join(', ')}`,
    `COMMIT REPLAY: ${commit.shortSha} "${commit.subject}" (${fileLines.length} files)`,
    body,
  ].join('\n');

  return {
    sha: commit.sha,
    shortSha: commit.shortSha,
    subject: commit.subject,
    filesCount: fileLines.length,
    packet: {
      fingerprint: crypto.createHash('sha256').update(`${model}:${RUBRIC_VERSION}:${commit.sha}`).digest('hex').slice(0, 16),
      model,
      rubricVersion: RUBRIC_VERSION,
      input: input.slice(0, MAX_PACKET_CHARS),
      groups: [{ ...syntheticGroup, slotId: 'G0' }],
      commits: [commit],
      openItems: [],
      activeTabs,
      baseline,
    },
  };
}
