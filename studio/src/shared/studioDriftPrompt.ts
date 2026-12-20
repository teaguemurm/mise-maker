import type {
  OverviewCommitSummary,
  SinceCheckInSummary,
  StudioDriftReport,
} from './types.ts';

export interface BuildStudioSyncPromptInput {
  projectTitle: string;
  drift: StudioDriftReport;
  sinceCheckIn?: SinceCheckInSummary;
  recentCommits?: OverviewCommitSummary[];
  decisionSyncNote?: string;
}

/**
 * Pure client+server formatter producing a surgical Markdown handoff prompt
 * from live Studio Drift findings and commits since last check-in.
 */
export function buildStudioSyncPrompt(input: BuildStudioSyncPromptInput): string {
  const { projectTitle, drift, sinceCheckIn, recentCommits = [], decisionSyncNote } = input;
  const lines: string[] = [
    `# Sync Mise Maker Studio with Recent Changes (\`${projectTitle}\`)`,
    '',
    'Mise Maker detected drift between recent game changes and your Studio configuration.',
    'Please update only this game repo (do not modify `mise-maker` core):',
    '',
  ];

  if (drift.items.length > 0 || decisionSyncNote) {
    lines.push('## Detected Drift');
    if (decisionSyncNote) {
      lines.push(`- **Change triage signal:** ${decisionSyncNote}`);
    }
    for (const item of drift.items) {
      if (item.kind === 'noisy-asset-folder' && item.action?.kind === 'assets_ignore') {
        lines.push(
          `- **Exclude raw vendor pack:** Add \`"${item.action.pattern}"\` to \`studio.config.json#assetsIgnore\` (${item.title}).`
        );
      } else if (item.kind === 'data-field-range-clip') {
        lines.push(`- **Fix clipped slider bounds:** ${item.title} — ${item.detail}`);
      } else if (item.kind === 'data-field-enum-missing') {
        lines.push(`- **Add missing enum options:** ${item.title} — ${item.detail}`);
      } else if (item.kind === 'uncovered-data-file') {
        lines.push(
          `- **Cover new data file:** ${item.title} — add \`.mise-maker/data-fields.json\` bindings and/or a custom tab (\`.mise-maker/tabs/*.tsx\`) and ensure runtime hot-reload covers it.`
        );
      } else if (item.kind === 'unlogged-feature-commits') {
        lines.push(`- **Log review deliveries:** ${item.title} — split distinct verifiable changes into atomic \`review_mark_addressed({ items: [...] })\` entries.`);
      } else {
        lines.push(`- **${item.title}:** ${item.detail}`);
      }
    }
    lines.push('');
  }

  const unloggedSet = new Set(sinceCheckIn?.unloggedCommitShas || []);
  const relevantCommits =
    unloggedSet.size > 0
      ? recentCommits.filter((c) => unloggedSet.has(c.shortSha))
      : recentCommits.filter((c) => c.isNew).slice(0, 6);

  if (relevantCommits.length > 0) {
    lines.push('## Recent Commits to Cover');
    for (const c of relevantCommits) {
      lines.push(`- \`${c.shortSha}\` — ${c.subject}`);
    }
    lines.push('');
  }

  const newAssetCount = sinceCheckIn?.newAssets?.length || 0;
  if (newAssetCount > 0) {
    lines.push(
      `## New Playable Assets (${newAssetCount})`,
      ...sinceCheckIn!.newAssets
        .slice(0, 12)
        .map((a) => `- \`${a.key}\` (${a.status})`),
      ...(newAssetCount > 12 ? [`- …and ${newAssetCount - 12} more`] : []),
      ''
    );
  }

  lines.push(
    '## Verify When Done',
    '- Call `custom_tabs_inspect` if any custom tab was added or edited.',
    '- Call `run_studio_action({ action: "parity-audit" })` to confirm zero drift warnings remain.'
  );

  return lines.join('\n');
}
