import React, { useMemo, useRef, useState } from 'react';
import {
  ReviewInlineReplyComposer,
  ReviewReplyThread,
} from '../design/ReviewReplyComponents.tsx';
import { VerifyJumpButton } from '../design/VerifyJumpButton.tsx';
import { useProjectOverview } from '../design/useProjectOverview.ts';
import { copyToClipboard } from '../shared/clipboard.ts';
import type { InboxItem } from '../shared/reviewQueue.ts';
import { resolveEffectiveVerifyTarget } from '../shared/verifyTarget.ts';
import { buildStudioSyncPrompt } from '../shared/studioDriftPrompt.ts';
import type {
  OverviewChangedFile,
  ProjectActivityEvent,
  ReviewReply,
  StudioDriftItem,
  TabNavigationFilter,
} from '../shared/types.ts';
import { resolveActiveTabs, type StudioTabContext } from './registry.ts';
import { ChangeReportView } from './ChangeReportView.tsx';
import { HomeDecisionHero } from './HomeDecisionHero.tsx';

type ActivityFilter = 'all' | 'agent' | 'files' | 'checks';
type ChangesSourceFilter = 'all' | 'uncommitted' | 'commits';

const TAB_LABELS: Record<string, string> = {
  review: 'Review & Notes',
  assets: 'Assets',
  tuning: 'Tuning',
  levels: 'World & Scene',
  captures: 'Captures',
  performance: 'Performance',
  sprites: '2D Sprite Lab',
  combat: 'Action & Feel Lab',
  narrative: 'Narrative Graph',
  simulations: 'Simulations',
  balance: 'Balance & Curves',
  design: 'Design Audit',
};

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 14) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

function matchesActivityFilter(ev: ProjectActivityEvent, filter: ActivityFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'agent') return ev.kind === 'agent_fix' || ev.kind === 'mcp_tool' || ev.kind === 'capture_added';
  if (filter === 'files') return ev.kind === 'file_changed';
  if (filter === 'checks') return ev.kind === 'verify_run';
  return true;
}

function resolveInboxTargetKey(item: InboxItem): string | undefined {
  if (item.section === 'capture_reviews' || item.section === 'capture_annotation') {
    const rel = item.captureRel || item.key;
    if (rel && item.annotation?.id) return `${rel}::ann::${item.annotation.id}`;
    return rel;
  }
  if (item.section === 'general_notes') {
    return item.generalNote?.level_id || undefined;
  }
  if (item.section === 'level_pins') {
    return item.pin?.level || item.key;
  }
  return item.key || undefined;
}

export const ProjectHomeTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  gameProcApi,
  customTabsApi,
  mcpStatusApi,
  updateTabsConfig,
  updateAssetsIgnoreConfig,
  onSelectTab,
  onNavigate,
}) => {
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const [changesFilter, setChangesFilter] = useState<ChangesSourceFilter>('all');
  const [homeView, setHomeView] = useState<'overview' | 'changes'>('overview');
  const [showAllActivity, setShowAllActivity] = useState(false);
  const [showFoldedHome, setShowFoldedHome] = useState(false);
  const [driftExpanded, setDriftExpanded] = useState(true);
  const [syncDrawerOpen, setSyncDrawerOpen] = useState(false);
  const [copiedSyncPrompt, setCopiedSyncPrompt] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [replyingUid, setReplyingUid] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [confirmApproveDraftUid, setConfirmApproveDraftUid] = useState<string | null>(null);
  const [deletingReplyId, setDeletingReplyId] = useState<string | null>(null);
  const [busyAssetKey, setBusyAssetKey] = useState<string | null>(null);
  const [busyDriftId, setBusyDriftId] = useState<string | null>(null);
  const [promotingNewAssets, setPromotingNewAssets] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedErrorTabId, setCopiedErrorTabId] = useState<string | null>(null);
  const [enablingLab, setEnablingLab] = useState<string | null>(null);
  const [expandedChangeGroups, setExpandedChangeGroups] = useState<Record<string, boolean>>({});
  const [expandedCommits, setExpandedCommits] = useState<Record<string, boolean>>({});
  const [showAllInGroup, setShowAllInGroup] = useState<Record<string, boolean>>({});
  const [homeToast, setHomeToast] = useState<{ msg: string; onUndo?: () => void } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const changesSectionRef = useRef<HTMLElement | null>(null);

  const dismissToast = () => {
    setHomeToast(null);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  };

  const showToast = (msg: string, onUndo?: () => void) => {
    setHomeToast({ msg, onUndo });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setHomeToast(null);
      toastTimerRef.current = null;
    }, onUndo ? 10000 : 2800);
  };

  const { overview, loading: overviewLoading, refresh, markSeen } = useProjectOverview({
    ledgerStamp: ledgerApi.ledger.updated_at,
    mcpRequests: mcpStatusApi?.status?.totalRequests,
  });

  const navigate = (
    tabId: string,
    targetKey?: string,
    opts?: { filter?: TabNavigationFilter; paths?: string[] }
  ) => {
    if (onNavigate) {
      onNavigate(tabId, targetKey, opts);
    } else {
      onSelectTab(tabId);
    }
  };

  const { inbox, ledger } = ledgerApi;
  const mcpStatus = mcpStatusApi?.status || null;
  const mcpConnected = Boolean(mcpStatus?.connected);
  const mcpClientName = mcpStatus?.lastClient?.name || 'Agent connected';
  const decisionTriage = overview?.decisionTriage || null;
  const decisionEnabled = Boolean(decisionTriage && decisionTriage.mode !== 'off');
  const decisionSpotlightCount =
    decisionTriage?.result?.groupVerdicts.filter((g) => g.display === 'spotlight').length || 0;
  const decisionFoldedCount =
    decisionTriage?.result?.groupVerdicts.filter((g) => g.display === 'fold_plumbing').length || 0;

  const activeWorkspaces = useMemo(() => {
    const resolved = resolveActiveTabs(config, customTabsApi?.tabs || []);
    return resolved.filter((t) => t.id !== 'home' && !t.isSettings);
  }, [config, customTabsApi?.tabs]);

  // Broken custom tabs (compile or runtime errors) surfaced cleanly on Home
  const brokenCustomTabs = useMemo(
    () =>
      (customTabsApi?.manifests || []).filter((m) =>
        Boolean(m.compileError || m.runtimeError?.message)
      ),
    [customTabsApi?.manifests]
  );

  // Group changed files by destination Studio workspace (supports both merged Since Check-In & Uncommitted views)
  const buildChangeGroups = (files: OverviewChangedFile[]) => {
    const byGroup = new Map<
      string,
      {
        key: string;
        tabId?: string;
        label: string;
        files: OverviewChangedFile[];
        added: number;
        modified: number;
        deleted: number;
        reVerifyCount: number;
        hasError: boolean;
      }
    >();
    const reVerifyAssets = new Set(
      inbox.reVerify.filter((it) => it.section === 'assets').map((it) => it.key)
    );
    const brokenIds = new Set(brokenCustomTabs.map((t) => t.id));

    for (const f of files) {
      const tabId = f.tabId;
      const key = tabId || (f.bucket === 'code' ? '__code__' : '__other__');
      const customMatch = customTabsApi?.tabs.find((t) => t.id === tabId);
      const label =
        (tabId && (TAB_LABELS[tabId] || customMatch?.label || tabId)) ||
        (f.bucket === 'code' ? 'Game code' : f.bucket === 'docs' ? 'Docs' : 'Project files');
      const existing = byGroup.get(key) || {
        key,
        tabId,
        label,
        files: [],
        added: 0,
        modified: 0,
        deleted: 0,
        reVerifyCount: 0,
        hasError: Boolean(tabId && brokenIds.has(tabId)),
      };
      existing.files.push(f);
      if (f.status === '??' || f.status === 'A') existing.added += 1;
      else if (f.status === 'D') existing.deleted += 1;
      else existing.modified += 1;
      if (tabId === 'assets' && f.targetKey && reVerifyAssets.has(`assets/${f.targetKey}`)) {
        existing.reVerifyCount += 1;
      }
      byGroup.set(key, existing);
    }
    return Array.from(byGroup.values());
  };

  const sinceCheckIn = overview?.sinceCheckIn;
  const driftItems = overview?.studioDrift?.items || [];
  const driftCount = driftItems.length;

  const groupVerdictByKey = useMemo(() => {
    const map = new Map<string, { display: 'spotlight' | 'standard' | 'fold_plumbing'; confidence: number }>();
    for (const v of decisionTriage?.result?.groupVerdicts || []) {
      map.set(v.key, { display: v.display, confidence: v.confidence });
    }
    return map;
  }, [decisionTriage?.result?.groupVerdicts]);

  const commitVerdictBySha = useMemo(() => {
    const map = new Map<string, { display: 'spotlight' | 'standard' | 'fold_plumbing'; confidence: number }>();
    for (const v of decisionTriage?.result?.commitVerdicts || []) {
      map.set(v.sha, { display: v.display, confidence: v.confidence });
    }
    return map;
  }, [decisionTriage?.result?.commitVerdicts]);

  const uncommittedFiles = overview?.changes.files || [];
  const mergedSinceFiles = sinceCheckIn?.files || uncommittedFiles;
  const activeChangeFiles =
    changesFilter === 'uncommitted' ? uncommittedFiles : mergedSinceFiles;

  const changeGroups = useMemo(
    () => buildChangeGroups(activeChangeFiles),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeChangeFiles, customTabsApi?.tabs, inbox.reVerify, brokenCustomTabs]
  );

  const newAssetsSinceCheckIn = sinceCheckIn?.newAssets || [];
  const unreviewedNewAssets = useMemo(
    () =>
      newAssetsSinceCheckIn.filter((a) => {
        const liveStatus = (ledger.assets?.[a.key] as Record<string, unknown> | undefined)?.status;
        return (typeof liveStatus === 'string' && liveStatus ? liveStatus : a.status) === 'unreviewed';
      }),
    [newAssetsSinceCheckIn, ledger.assets]
  );
  const windowCommits = useMemo(() => {
    const all = overview?.recentCommits || [];
    if (!sinceCheckIn) return all.slice(0, 6);
    if (sinceCheckIn.usedFallbackWindow) return all.slice(0, Math.max(sinceCheckIn.commitCount, 5));
    const newer = all.filter((c) => c.isNew);
    return newer.length > 0 ? newer : all.slice(0, 5);
  }, [overview?.recentCommits, sinceCheckIn]);

  const gameRunning = gameProcApi?.status.state === 'running';
  const changedPathsByTab = useMemo(() => {
    const map: Record<string, string[]> = {};
    const addPath = (tabId: string | undefined, p: string) => {
      if (!tabId || !p) return;
      if (!map[tabId]) map[tabId] = [];
      if (!map[tabId].includes(p)) map[tabId].push(p);
    };
    for (const g of changeGroups) {
      for (const f of g.files) addPath(g.tabId, f.path);
    }
    for (const g of decisionTriage?.baseline.groups || []) {
      for (const f of g.files) addPath(g.tabId, f.path);
    }
    return map;
  }, [changeGroups, decisionTriage?.baseline.groups]);

  const handlePlayOrCapture = () => {
    if (!gameRunning && gameProcApi?.start && Array.isArray(config.commands?.play) && config.commands.play.length > 0) {
      void gameProcApi.start();
      showToast('Launching game for playtest…');
    } else {
      navigate('captures');
    }
  };

  const decisionSyncNote = decisionTriage?.result?.signals.needsStudioSync.triggered
    ? `Change triage flagged likely new data files, assets, or systems (${Math.round(decisionTriage.result.signals.needsStudioSync.prob * 100)}% probability) that may need Studio bindings or tabs.`
    : undefined;

  const syncPromptMarkdown = useMemo(
    () =>
      buildStudioSyncPrompt({
        projectTitle: config.title,
        drift: overview?.studioDrift || { items: [], updatedAt: '' },
        sinceCheckIn,
        recentCommits: overview?.recentCommits || [],
        decisionSyncNote,
      }),
    [config.title, overview?.studioDrift, sinceCheckIn, overview?.recentCommits, decisionSyncNote]
  );

  const totalWaveDeltas = useMemo(() => {
    let added = 0;
    let modified = 0;
    let deleted = 0;
    for (const g of changeGroups) {
      added += g.added;
      modified += g.modified;
      deleted += g.deleted;
    }
    return { added, modified, deleted };
  }, [changeGroups]);

  const formatDeltaSummary = (d: { added: number; modified: number; deleted: number }) => {
    const parts: string[] = [];
    if (d.added > 0) parts.push(`${d.added} new`);
    if (d.modified > 0) parts.push(`${d.modified} modified`);
    if (d.deleted > 0) parts.push(`${d.deleted} deleted`);
    return parts.join(', ');
  };

  const handleCopyTabError = async (tab: (typeof brokenCustomTabs)[number]) => {
    const kind = tab.compileError ? 'compile' : 'runtime';
    const message = tab.compileError || tab.runtimeError?.message || 'Unknown error';
    const prompt = [
      `Please fix the ${kind} error in my custom Mise Maker tab \`${tab.file}\` (tab id: \`${tab.id}\`):`,
      '',
      '```',
      message,
      '```',
      '',
      'Keep imports restricted to `react` and `@mise-maker/sdk` (see `docs/agent/CUSTOM_TABS.md`).',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = prompt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopiedErrorTabId(tab.id);
    window.setTimeout(() => setCopiedErrorTabId((cur) => (cur === tab.id ? null : cur)), 1800);
  };

  // Group open-for-agent summary text by section label
  const openForAgentSummary = useMemo(() => {
    if (inbox.forAgent.length === 0) return '';
    const counts = new Map<string, number>();
    for (const it of inbox.forAgent) {
      counts.set(it.sectionLabel, (counts.get(it.sectionLabel) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([label, n]) => `${n} in ${label}`)
      .join(', ');
  }, [inbox.forAgent]);

  const filteredActivity = useMemo(
    () => (overview?.activity || []).filter((ev) => matchesActivityFilter(ev, activityFilter)),
    [overview?.activity, activityFilter]
  );

  const commits = overview?.recentCommits || [];
  const hasNewCommits = commits.some((c) => c.isNew);
  const latestCapture = overview?.latestCaptures[0] || null;

  // Human Quality Gate progress math
  const assetsTotal = overview?.counts.assetsTotal ?? ledgerApi.items.length;
  const assetsApproved =
    overview?.counts.assetsApproved ?? ledgerApi.items.filter((i) => i.status === 'approved').length;
  const ignoredAssets = overview?.counts.ignoredAssets ?? 0;
  const reVerifyCount = inbox.counts.reVerify;
  const openAgentCount = inbox.counts.forAgent;
  const gateDenominator = Math.max(1, assetsTotal + Math.max(0, reVerifyCount + openAgentCount - (assetsTotal - assetsApproved)));
  const approvedPct = Math.min(100, Math.round((assetsApproved / gateDenominator) * 100));
  const reVerifyPct = Math.min(100 - approvedPct, Math.round((reVerifyCount / gateDenominator) * 100));
  const openAgentPct = Math.min(100 - approvedPct - reVerifyPct, Math.round((openAgentCount / gateDenominator) * 100));

  const handleApprove = async (item: InboxItem) => {
    setConfirmApproveDraftUid((cur) => (cur === item.uid ? null : cur));
    setBusyUid(item.uid);
    try {
      const res = await ledgerApi.approveInboxItem(item);
      if (replyingUid === item.uid) {
        setReplyingUid(null);
        setReplyDraft('');
      }
      await refresh();
      if (res.autoArchived) {
        showToast('Resolved — all issues clear, capture archived');
      }
    } finally {
      setBusyUid(null);
    }
  };

  const handleSubmitReply = async (item: InboxItem) => {
    const text = replyDraft.trim();
    if (!text) return;
    setBusyUid(item.uid);
    try {
      const res = await ledgerApi.replyToInboxItem(item, text, { reopen: true });
      if (res) {
        setReplyingUid(null);
        setReplyDraft('');
        await refresh();
        showToast('Replied & sent back to Agent Review', () => {
          void ledgerApi
            .deleteInboxItemReply(item, res.reply.id, {
              restoreReReview: true,
              previousStatus: res.previousStatus,
            })
            .then(() => refresh());
        });
      }
    } finally {
      setBusyUid(null);
    }
  };

  const handleSendBackWithoutNote = async (item: InboxItem) => {
    setBusyUid(item.uid);
    try {
      await ledgerApi.reopenInboxItem(item);
      setReplyingUid(null);
      setReplyDraft('');
      await refresh();
      showToast('Sent back to Agent Review — previous agent reply preserved');
    } finally {
      setBusyUid(null);
    }
  };

  const handleDeleteReply = async (item: InboxItem, reply: ReviewReply) => {
    setDeletingReplyId(reply.id);
    try {
      const removed = await ledgerApi.deleteInboxItemReply(item, reply.id);
      if (removed) {
        await refresh();
        showToast('Deleted comment', () => {
          void ledgerApi
            .replyToInboxItem(item, removed.text, {
              reopen: false,
              replyId: removed.id,
              at: removed.at,
              author: removed.author,
            })
            .then(() => refresh());
        });
      }
    } finally {
      setDeletingReplyId(null);
    }
  };

  const handleCopyForAgent = async () => {
    const md = ledgerApi.buildReviewPromptMarkdown();
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = md;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  const handleEnableSuggestedLab = async (tabId: string) => {
    setEnablingLab(tabId);
    try {
      const next = Array.from(new Set([...(config.tabs || []), tabId]));
      await updateTabsConfig(next);
      await refresh();
    } catch (err) {
      showToast(`Could not enable lab: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setEnablingLab(null);
    }
  };

  const handleDriftAction = async (item: StudioDriftItem) => {
    const act = item.action;
    if (!act) return;
    if (act.kind === 'assets_ignore') {
      if (!updateAssetsIgnoreConfig) {
        navigate('pipeline', 'assets-ignore');
        return;
      }
      const prevPatterns = config.assetsIgnore || [];
      if (prevPatterns.includes(act.pattern)) return;
      setBusyDriftId(item.id);
      try {
        await updateAssetsIgnoreConfig([...prevPatterns, act.pattern]);
        await ledgerApi.refresh();
        await refresh();
        showToast(`Excluded ${act.pattern} (${act.fileCount.toLocaleString()} files)`, () => {
          void updateAssetsIgnoreConfig(prevPatterns)
            .then(async () => {
              await ledgerApi.refresh();
              await refresh();
              showToast(`Restored ${act.pattern}`);
            })
            .catch((err) => {
              showToast(`Undo failed: ${err instanceof Error ? err.message : String(err)}`);
            });
        });
      } catch (err) {
        showToast(`Could not update exclusions: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setBusyDriftId(null);
      }
      return;
    }
    if (act.kind === 'navigate') {
      navigate(act.tabId, act.targetKey, act.filter ? { filter: act.filter } : undefined);
      return;
    }
    if (act.kind === 'view_commits') {
      setChangesFilter('commits');
      changesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handlePromoteNewAssets = async () => {
    const keys = unreviewedNewAssets.map((a) => a.key);
    if (keys.length === 0) return;
    setPromotingNewAssets(true);
    try {
      const res = await ledgerApi.batchSetAssetStatus(keys, 're-review');
      if (res.updatedKeys.length > 0) {
        await refresh();
        showToast(`Promoted ${res.updatedKeys.length} new ${res.updatedKeys.length === 1 ? 'asset' : 'assets'} to Ready to verify`, () => {
          void ledgerApi.batchSetAssetStatus(res.updatedKeys, 'unreviewed').then(() => refresh());
        });
      }
    } finally {
      setPromotingNewAssets(false);
    }
  };

  const handlePromoteSingleAsset = async (asset: { key: string; rel: string }) => {
    setBusyAssetKey(asset.key);
    try {
      const res = await ledgerApi.batchSetAssetStatus([asset.key], 're-review');
      if (res.updatedKeys.length > 0) {
        await refresh();
        const fileName = asset.rel.split('/').pop() || asset.rel;
        showToast(`Promoted ${fileName} to Ready to verify`, () => {
          void ledgerApi.batchSetAssetStatus(res.updatedKeys, 'unreviewed').then(() => refresh());
        });
      }
    } finally {
      setBusyAssetKey(null);
    }
  };

  const handleReturnAssetToNew = async (item: InboxItem) => {
    setBusyUid(item.uid);
    try {
      const res = await ledgerApi.batchSetAssetStatus([item.key], 'unreviewed');
      if (res.updatedKeys.length > 0) {
        await refresh();
        const fileName = item.key.split('/').pop() || item.key;
        showToast(`Returned ${fileName} to unreviewed`, () => {
          void ledgerApi.batchSetAssetStatus(res.updatedKeys, 're-review').then(() => refresh());
        });
      }
    } finally {
      setBusyUid(null);
    }
  };

  const handleCopySyncPrompt = async () => {
    await copyToClipboard(syncPromptMarkdown);
    setCopiedSyncPrompt(true);
    showToast('Copied Studio Sync Prompt to clipboard');
    window.setTimeout(() => setCopiedSyncPrompt(false), 1800);
  };

  const describeWorkspace = (tabId: string): string => {
    if (tabId === 'review') {
      if (reVerifyCount > 0) return `${reVerifyCount} ready to verify · ${openAgentCount} open`;
      if (openAgentCount > 0) return `${openAgentCount} open for agent`;
      const noteCount = (ledger.general_notes || []).length;
      return noteCount > 0 ? `${noteCount} notes in delivery log` : 'Queue & delivery log';
    }
    if (tabId === 'assets') {
      const grp = changeGroups.find((g) => g.tabId === 'assets');
      if (assetsTotal === 0) return 'No assets scanned yet';
      if (grp && grp.added > 0) return `${assetsApproved} of ${assetsTotal} approved · ${grp.added} new`;
      return `${assetsApproved} of ${assetsTotal} approved`;
    }
    if (tabId === 'levels') {
      const n = overview?.counts.scenes ?? 0;
      const grp = changeGroups.find((g) => g.tabId === 'levels');
      if (grp) return formatDeltaSummary(grp) || `${grp.files.length} changed`;
      return n > 0 ? `${n} ${n === 1 ? 'scene' : 'scenes'}` : 'Scene editor';
    }
    if (tabId === 'tuning') {
      const n = overview?.counts.dataFiles ?? 0;
      const grp = changeGroups.find((g) => g.tabId === 'tuning');
      if (grp) return formatDeltaSummary(grp) || `${grp.files.length} changed`;
      return n > 0 ? `${n} data ${n === 1 ? 'file' : 'files'}` : 'Data inspector';
    }
    if (tabId === 'captures') {
      if (latestCapture) return `Latest shot ${formatRelativeTime(latestCapture.capturedAt)}`;
      const n = overview?.counts.captures ?? 0;
      return n > 0 ? `${n} ${n === 1 ? 'capture' : 'captures'}` : 'Playtest inbox';
    }
    if (tabId === 'performance') return 'Frame timing and budgets';
    if (tabId === 'narrative') return 'Dialogue and quest graph';
    if (tabId === 'sprites') return 'Sprite frames and hitboxes';
    if (tabId === 'combat') return 'Timing and feel curves';
    if (tabId === 'simulations') return 'Monte Carlo snapshots';
    if (tabId === 'balance') return 'Cross-record curves';
    if (tabId === 'design') return 'Living GDD and rubric';
    return 'Custom project tab';
  };

  const describeWorkspaceChip = (tabId: string): string => {
    const grp = changeGroups.find((g) => g.tabId === tabId);
    if (grp) {
      if (grp.added > 0) return `+${grp.added}`;
      return `~${grp.files.length}`;
    }
    if (tabId === 'assets' && assetsTotal > 0) return `${assetsApproved}/${assetsTotal}`;
    if (tabId === 'captures') return String(overview?.counts.captures ?? 0);
    if (tabId === 'levels') return String(overview?.counts.scenes ?? 0);
    if (tabId === 'tuning') return String(overview?.counts.dataFiles ?? 0);
    return '';
  };

  return (
    <div data-testid="project-home-tab" className="home-scroll">
      <div className="home-inner">
        {/* Quiet Header + Signature Human Quality Gate Bar */}
        <header
          style={{
            paddingBottom: 14,
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <h1
                style={{
                  margin: 0,
                  fontSize: 'var(--text-lg)',
                  fontWeight: 600,
                  letterSpacing: '-0.02em',
                  color: 'var(--text-primary)',
                }}
              >
                {config.title}
              </h1>
              {overview?.changes.branch && (
                <span className="badge-neutral mono">{overview.changes.branch}</span>
              )}
              {decisionEnabled && (
                <div className="seg-track" role="tablist" aria-label="Home view">
                  <button
                    type="button"
                    role="tab"
                    data-testid="home-view-overview-btn"
                    aria-selected={homeView === 'overview'}
                    className="seg-btn"
                    data-active={homeView === 'overview' ? 'true' : 'false'}
                    onClick={() => setHomeView('overview')}
                  >
                    Overview
                  </button>
                  <button
                    type="button"
                    role="tab"
                    data-testid="home-view-changes-btn"
                    aria-selected={homeView === 'changes'}
                    className="seg-btn"
                    data-active={homeView === 'changes' ? 'true' : 'false'}
                    onClick={() => setHomeView('changes')}
                  >
                    Change Report
                    {decisionSpotlightCount > 0 ? ` · ${decisionSpotlightCount}` : ''}
                  </button>
                </div>
              )}
              <span
                className="badge-neutral"
                data-testid="home-mcp-badge"
                title={mcpConnected ? `MCP agent active (${mcpClientName})` : 'No active MCP agent session'}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: mcpConnected ? 'var(--accent-cyan)' : 'var(--status-idle-dot)',
                    flexShrink: 0,
                  }}
                />
                <span>{mcpConnected ? mcpClientName : 'MCP idle'}</span>
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="home-open-review-btn"
                className={reVerifyCount > 0 ? 'primary' : ''}
                onClick={() => navigate('review')}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                Open Review &amp; Notes{reVerifyCount > 0 ? ` (${reVerifyCount})` : ''}
              </button>
              <button
                type="button"
                data-testid="home-mark-seen-btn"
                className="ghost"
                onClick={() => void markSeen()}
                title="Update your check-in timestamp for git commits"
                style={{ height: 28, padding: '0 8px', fontSize: 12 }}
              >
                {hasNewCommits ? 'Mark seen' : 'Check in'}
              </button>
            </div>
          </div>

          {/* Two-Bucket Human Quality Gate (sole focal accent for Blueprint Teal) */}
          <div data-testid="home-quality-gate" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                <span className="section-heading">Review status</span>
                {ignoredAssets > 0 && (
                  <button
                    type="button"
                    data-testid="home-ignored-assets-btn"
                    onClick={() => navigate('pipeline', 'assets-ignore')}
                    title="Excluded by studio.config.json assetsIgnore — click to manage in Settings"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      fontSize: 12,
                      color: 'var(--text-muted)',
                      cursor: 'pointer',
                    }}
                  >
                    {ignoredAssets.toLocaleString()} ignored
                  </button>
                )}
              </div>
              <div className="num" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
                <span style={{ color: 'var(--status-approved)' }}>{assetsApproved} approved</span>
                <span
                  style={{
                    color: reVerifyCount > 0 ? 'var(--accent-cyan)' : 'var(--text-muted)',
                    fontWeight: reVerifyCount > 0 ? 600 : 400,
                  }}
                >
                  {reVerifyCount} ready to verify
                </span>
                <span style={{ color: openAgentCount > 0 ? 'var(--accent-text)' : driftCount > 0 ? 'var(--accent-text)' : 'var(--text-muted)' }}>
                  {openAgentCount > 0
                    ? `${openAgentCount} open for agent`
                    : driftCount > 0
                      ? `${driftCount} sync ${driftCount === 1 ? 'gap' : 'gaps'}`
                      : '0 open for agent'}
                </span>
              </div>
            </div>
            <div
              style={{
                height: 6,
                width: '100%',
                borderRadius: 999,
                overflow: 'hidden',
                display: 'flex',
                background: 'var(--surface-tint)',
              }}
            >
              {approvedPct > 0 && (
                <div style={{ width: `${approvedPct}%`, background: 'var(--status-approved)' }} />
              )}
              {reVerifyPct > 0 && (
                <div style={{ width: `${reVerifyPct}%`, background: 'var(--accent-cyan)' }} />
              )}
              {openAgentPct > 0 && (
                <div style={{ width: `${openAgentPct}%`, background: 'var(--accent)' }} />
              )}
            </div>
          </div>
        </header>

        {decisionEnabled && decisionTriage && homeView === 'changes' ? (
          <ChangeReportView
            triage={decisionTriage}
            recentCommits={overview?.recentCommits || []}
            onRefreshOverview={refresh}
            onRefreshLedger={ledgerApi.refresh}
            onNavigate={navigate}
            onOpenSettings={() => navigate('pipeline')}
            onOpenSyncPrompt={() => {
              setHomeView('overview');
              setSyncDrawerOpen(true);
            }}
            onPlayOrCapture={handlePlayOrCapture}
            gameRunning={gameRunning}
            changedPathsByTab={changedPathsByTab}
            onToast={(msg) => showToast(msg)}
          />
        ) : (
          <>
        {/* Quiet Custom Tab Error Callout (only shown when a custom tab fails to compile or render) */}
        {brokenCustomTabs.length > 0 && (
          <section data-testid="home-custom-tab-errors" className="home-tab-error-callout">
            {brokenCustomTabs.map((tab) => {
              const firstLine = (tab.compileError || tab.runtimeError?.message || 'Unknown error').split('\n')[0];
              return (
                <div
                  key={tab.id}
                  data-testid={`home-custom-tab-error-${tab.id}`}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                        {tab.label} {tab.compileError ? 'failed to compile' : 'failed to render'}
                      </span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {tab.file}
                      </span>
                    </div>
                    <p
                      style={{
                        margin: '2px 0 0',
                        fontSize: 12,
                        color: 'var(--text-tertiary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        maxWidth: '72ch',
                      }}
                    >
                      {firstLine}
                    </p>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => void handleCopyTabError(tab)}
                      style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                    >
                      {copiedErrorTabId === tab.id ? 'Copied' : 'Copy error'}
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(tab.id)}
                      style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                    >
                      Inspect
                    </button>
                  </div>
                </div>
              );
            })}
          </section>
        )}

        <div className="home-feed-grid">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
            {/* 1. Ready to Verify — leads when sign-offs wait, or shows calm All Clear when clean */}
            {(inbox.reVerify.length > 0 ||
              (mergedSinceFiles.length === 0 &&
                (decisionTriage?.baseline.totalChangedFiles || 0) === 0 &&
                driftCount === 0)) && (
            <section data-testid="home-reverify-section">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  justifyContent: 'space-between',
                  gap: 8,
                  paddingBottom: 8,
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                  <span className="section-heading">Ready to verify</span>
                  <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {reVerifyCount}
                  </span>
                </div>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => navigate('review')}
                  style={{ height: 24, padding: '0 6px', fontSize: 12 }}
                >
                  View all in Review &amp; Notes →
                </button>
              </div>

              {inbox.reVerify.length === 0 ? (
                <div
                  style={{
                    padding: '16px 0',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    {openAgentCount > 0 ? (
                      <>
                        <strong style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                          Nothing waiting for your sign-off.
                        </strong>{' '}
                        {openAgentCount} open {openAgentCount === 1 ? 'item is' : 'items are'} queued for your coding agent.
                      </>
                    ) : (
                      <>
                        <strong style={{ color: 'var(--status-approved)', fontWeight: 600 }}>All fixes signed off.</strong>{' '}
                        Press Play to test the latest build or open Captures to annotate a new frame.
                      </>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => navigate('captures')}
                    style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                  >
                    Open Captures
                  </button>
                </div>
              ) : (
                <div>
                  {inbox.reVerify.map((item) => {
                    const targetKey = resolveInboxTargetKey(item);
                    return (
                      <div
                        key={item.uid}
                        data-testid={`home-reverify-item-${item.key}`}
                        className="home-row"
                        style={{
                          padding: '14px 0',
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 12,
                        }}
                      >
                        <div style={{ minWidth: 0, flex: '1 1 280px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <span
                              className={item.isPathTitle ? 'mono' : undefined}
                              style={{
                                fontSize: 12,
                                fontWeight: 600,
                                color: 'var(--text-primary)',
                                overflowWrap: 'anywhere',
                                wordBreak: 'break-word',
                                maxWidth: '100%',
                              }}
                            >
                              {item.title}
                            </span>
                            {item.source === 'agent' && item.sectionLabel !== 'Agent Delivery' && (
                              <span className="pill pill-re-review">Agent delivery</span>
                            )}
                            <span className="badge-neutral">{item.sectionLabel}</span>
                            {item.agentFix?.verification_capture && (
                              <span className="badge-neutral">Verification shot</span>
                            )}
                            {item.agentFix?.addressed_at && (
                              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                {formatRelativeTime(item.agentFix.addressed_at)}
                              </span>
                            )}
                          </div>
                          <p
                            style={{
                              margin: 0,
                              fontSize: 12.5,
                              color: 'var(--text-secondary)',
                              maxWidth: '66ch',
                              lineHeight: 1.45,
                            }}
                          >
                            {item.agentFix?.summary ||
                              item.note ||
                              (item.section === 'assets' &&
                              !((ledger.assets?.[item.key] as Record<string, unknown> | undefined)?.previous_notes as unknown[] | undefined)?.length
                                ? 'New asset — ready for verification.'
                                : 'File changed since last approval — ready for re-verification.')}
                          </p>
                          {item.agentFix?.verify_hint && (
                            <p
                              style={{
                                margin: 0,
                                fontSize: 11.5,
                                color: 'var(--text-tertiary)',
                                maxWidth: '66ch',
                                lineHeight: 1.4,
                              }}
                            >
                              <strong style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Verify: </strong>
                              {item.agentFix.verify_hint}
                            </p>
                          )}
                          {(() => {
                            const eff = resolveEffectiveVerifyTarget({
                              agentFix: item.agentFix,
                              pin: item.pin,
                            });
                            if (!eff) return null;
                            return (
                              <div style={{ marginTop: 2 }}>
                                <VerifyJumpButton
                                  target={eff.target}
                                  origin={eff.origin}
                                  reviewUid={item.uid}
                                  bevyApi={bevyApi}
                                  gameProcApi={gameProcApi}
                                  engine={config.engine}
                                  hasPlayCommand={Boolean(config.commands?.play?.length)}
                                  compact
                                />
                              </div>
                            );
                          })()}
                          {(item.previousAgentFixes?.length || item.replies?.length) ? (
                            <div style={{ marginTop: 4, maxWidth: '66ch' }}>
                              <ReviewReplyThread
                                previousAgentFixes={item.previousAgentFixes}
                                replies={item.replies}
                                compact
                                deletingReplyId={deletingReplyId}
                                onDeleteReply={(rep) => void handleDeleteReply(item, rep)}
                              />
                            </div>
                          ) : null}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
                          {confirmApproveDraftUid === item.uid && replyingUid === item.uid && replyDraft.trim().length > 0 ? (
                            <>
                              <button
                                type="button"
                                className="ghost"
                                disabled={busyUid === item.uid}
                                onClick={() => setConfirmApproveDraftUid(null)}
                                style={{ height: 28, padding: '0 8px', fontSize: 12 }}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                className="ghost"
                                disabled={busyUid === item.uid}
                                onClick={() => {
                                  setConfirmApproveDraftUid(null);
                                  void handleSubmitReply(item);
                                }}
                                style={{
                                  height: 28,
                                  padding: '0 10px',
                                  fontSize: 12,
                                  border: '1px solid var(--accent-border)',
                                  background: 'var(--accent-soft)',
                                  color: 'var(--accent-text)',
                                }}
                              >
                                Send Reply Instead
                              </button>
                              <button
                                type="button"
                                className="btn-approve"
                                disabled={busyUid === item.uid}
                                onClick={() => void handleApprove(item)}
                                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                              >
                                {item.section === 'capture_reviews' || item.section === 'capture_annotation'
                                  ? 'Discard & Resolve'
                                  : 'Discard & Approve'}
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn-approve"
                                disabled={busyUid === item.uid}
                                onClick={() => {
                                  if (replyingUid === item.uid && replyDraft.trim().length > 0) {
                                    setConfirmApproveDraftUid(item.uid);
                                    return;
                                  }
                                  if (replyingUid === item.uid) {
                                    setReplyingUid(null);
                                    setReplyDraft('');
                                  }
                                  void handleApprove(item);
                                }}
                                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                              >
                                {busyUid === item.uid
                                  ? item.section === 'capture_reviews' || item.section === 'capture_annotation'
                                    ? 'Resolving…'
                                    : 'Approving…'
                                  : item.section === 'capture_reviews' || item.section === 'capture_annotation'
                                    ? 'Resolve'
                                    : 'Approve'}
                              </button>
                              {replyingUid !== item.uid && (
                                <button
                                  type="button"
                                  className="ghost"
                                  data-testid={`home-reverify-reply-${item.key}`}
                                  disabled={busyUid === item.uid}
                                  onClick={() => {
                                    setConfirmApproveDraftUid(null);
                                    setReplyingUid(item.uid);
                                    setReplyDraft('');
                                  }}
                                  style={{ height: 28, padding: '0 8px', fontSize: 12, color: 'var(--accent-text)' }}
                                >
                                  Reply
                                </button>
                              )}
                            </>
                          )}
                          {item.section === 'assets' &&
                            !item.agentFix &&
                            !((ledger.assets?.[item.key] as Record<string, unknown> | undefined)?.previous_notes as unknown[] | undefined)?.length && (
                              <button
                                type="button"
                                className="ghost"
                                data-testid={`home-reverify-return-${item.key}`}
                                disabled={busyUid === item.uid}
                                onClick={() => void handleReturnAssetToNew(item)}
                                style={{ height: 28, padding: '0 8px', fontSize: 12 }}
                              >
                                Return to New
                              </button>
                            )}
                          <button
                            type="button"
                            onClick={() => {
                              if (item.section === 'general_notes') {
                                navigate('review', item.key);
                              } else {
                                navigate(item.tabId, targetKey);
                              }
                            }}
                            style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                          >
                            Inspect
                          </button>
                        </div>

                        {replyingUid === item.uid && (
                          <div style={{ flexBasis: '100%', marginTop: 4 }}>
                            <ReviewInlineReplyComposer
                              mode="reverify"
                              value={replyDraft}
                              onChange={setReplyDraft}
                              busy={busyUid === item.uid}
                              inputTestId={`home-reverify-reply-input-${item.key}`}
                              submitTestId={`home-reverify-reply-submit-${item.key}`}
                              bareSendBackTestId={`home-reverify-sendback-bare-${item.key}`}
                              onSubmit={() => void handleSubmitReply(item)}
                              onCancel={() => {
                                setReplyingUid(null);
                                setReplyDraft('');
                              }}
                              onSendBackWithoutNote={() => void handleSendBackWithoutNote(item)}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
            )}

            {/* 2. What Changed / Since Last Check-In (Promoted above Recent Activity) */}
            <section
              ref={changesSectionRef}
              data-testid="home-changes-section"
              style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              {decisionEnabled &&
                decisionTriage &&
                (decisionTriage.baseline.totalChangedFiles > 0 ||
                  decisionTriage.result ||
                  decisionTriage.error) && (
                  <HomeDecisionHero
                    triage={decisionTriage}
                    spotlightCount={decisionSpotlightCount}
                    foldedCount={decisionFoldedCount}
                    onRefreshOverview={refresh}
                    onRefreshLedger={ledgerApi.refresh}
                    onNavigate={navigate}
                    onOpenFullReport={() => setHomeView('changes')}
                    onOpenSettings={() => navigate('pipeline')}
                    onOpenSyncPrompt={() => setSyncDrawerOpen(true)}
                    onPlayOrCapture={handlePlayOrCapture}
                    gameRunning={gameRunning}
                    changedPathsByTab={changedPathsByTab}
                    onToast={(msg) => showToast(msg)}
                  />
                )}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                  <span className="section-heading">Since last check-in</span>
                  <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {!overview && overviewLoading
                      ? 'Checking changes…'
                      : uncommittedFiles.length === 0 && (sinceCheckIn?.commitCount || 0) === 0
                        ? 'Clean · 0 new changes'
                        : uncommittedFiles.length === 0
                          ? `Clean working tree · ${sinceCheckIn?.commitCount || 0} ${sinceCheckIn?.commitCount === 1 ? 'commit' : 'commits'} · ${mergedSinceFiles.length} ${mergedSinceFiles.length === 1 ? 'file' : 'files'}`
                          : `${uncommittedFiles.length} uncommitted${(sinceCheckIn?.commitCount || 0) > 0 ? ` · ${sinceCheckIn?.commitCount} ${sinceCheckIn?.commitCount === 1 ? 'commit' : 'commits'}` : ''}${formatDeltaSummary(totalWaveDeltas) ? ` · ${formatDeltaSummary(totalWaveDeltas)}` : ''}`}
                  </span>
                </div>
                <div className="seg-track" role="tablist" aria-label="Filter change source">
                  {(
                    [
                      ['all', 'All changes'],
                      ['uncommitted', `Uncommitted (${uncommittedFiles.length})`],
                      ['commits', `Commits (${windowCommits.length})`],
                    ] as Array<[ChangesSourceFilter, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      data-testid={`home-changes-filter-${id}`}
                      aria-selected={changesFilter === id}
                      className="seg-btn"
                      data-active={changesFilter === id ? 'true' : 'false'}
                      onClick={() => setChangesFilter(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Dedicated New Playable Assets Strip (without auto-polluting Ready to verify) */}
              {newAssetsSinceCheckIn.length > 0 && (
                <div data-testid="home-new-assets-strip" className="home-new-assets-strip">
                  {unreviewedNewAssets.length === 0 ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className="pill pill-re-review num">
                          {newAssetsSinceCheckIn.length} new {newAssetsSinceCheckIn.length === 1 ? 'asset' : 'assets'} queued
                        </span>
                        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          All newly added playable assets are tracked for review.
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() =>
                          navigate('assets', undefined, {
                            filter: 'since_checkin',
                            paths: newAssetsSinceCheckIn.map((a) => a.key),
                          })
                        }
                        style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                      >
                        Review in Assets →
                      </button>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                              New playable assets since check-in
                            </span>
                            <span className="badge-neutral num">
                              {unreviewedNewAssets.length} {unreviewedNewAssets.length === 1 ? 'file' : 'files'}
                            </span>
                            <span className="badge-neutral">unreviewed</span>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                            Added on disk without an agent delivery — promote to Ready to verify or inspect directly.
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            data-testid="home-promote-new-assets-btn"
                            disabled={promotingNewAssets}
                            onClick={() => void handlePromoteNewAssets()}
                            style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                          >
                            {promotingNewAssets
                              ? 'Promoting…'
                              : `Promote to Verify (${unreviewedNewAssets.length})`}
                          </button>
                          <button
                            type="button"
                            data-testid="home-review-new-assets-btn"
                            className="ghost"
                            onClick={() =>
                              navigate('assets', undefined, {
                                filter: 'since_checkin',
                                paths: newAssetsSinceCheckIn.map((a) => a.key),
                              })
                            }
                            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                          >
                            Review in Assets →
                          </button>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflowX: 'auto', padding: '4px 2px 2px' }}>
                        {unreviewedNewAssets.slice(0, 6).map((a) => {
                          const encodedRel = a.rel.split('/').map(encodeURIComponent).join('/');
                          return (
                            <div key={a.key} className="home-asset-tile-wrap">
                              <button
                                type="button"
                                className="home-asset-tile"
                                title={a.key}
                                onClick={() => navigate('assets', a.key)}
                              >
                                {a.modality === 'visual' ? (
                                  <img
                                    src={`/api/files/asset/${encodedRel}`}
                                    alt={a.rel}
                                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                  />
                                ) : (
                                  <span className="mono">{(a.ext || a.modality).toUpperCase().slice(0, 4)}</span>
                                )}
                              </button>
                              <button
                                type="button"
                                className="home-asset-tile-promote"
                                data-testid={`home-promote-single-asset-${a.rel}`}
                                title={`Promote ${a.rel} to Ready to verify`}
                                aria-label={`Promote ${a.rel} to Ready to verify`}
                                disabled={promotingNewAssets || busyAssetKey === a.key}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handlePromoteSingleAsset(a);
                                }}
                              >
                                +
                              </button>
                            </div>
                          );
                        })}
                        {unreviewedNewAssets.length > 6 && (
                          <button
                            type="button"
                            className="ghost"
                            onClick={() =>
                              navigate('assets', undefined, {
                                filter: 'since_checkin',
                                paths: newAssetsSinceCheckIn.map((a) => a.key),
                              })
                            }
                            style={{
                              height: 44,
                              padding: '0 12px',
                              fontSize: 12,
                              border: '1px dashed var(--border-strong)',
                              flexShrink: 0,
                            }}
                          >
                            +{unreviewedNewAssets.length - 6} more
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
                {changesFilter === 'commits' ? (
                  windowCommits.length === 0 ? (
                    <div style={{ padding: '12px 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                      No commits found.
                    </div>
                  ) : (
                    <div>
                      {[...windowCommits]
                        .filter((c) => {
                          if (!decisionEnabled || !decisionTriage?.result) return true;
                          return commitVerdictBySha.get(c.sha)?.display !== 'fold_plumbing';
                        })
                        .sort((a, b) => {
                          if (!decisionEnabled || !decisionTriage?.result) return 0;
                          const rank = { spotlight: 0, standard: 1, fold_plumbing: 2 } as const;
                          const va = commitVerdictBySha.get(a.sha);
                          const vb = commitVerdictBySha.get(b.sha);
                          return (rank[va?.display || 'standard'] - rank[vb?.display || 'standard']) || ((vb?.confidence || 0) - (va?.confidence || 0));
                        })
                        .map((c) => {
                        const isExpanded = Boolean(expandedCommits[c.sha]);
                        const cFiles = c.files || [];
                        const cVerdict = decisionEnabled ? commitVerdictBySha.get(c.sha) : undefined;
                        return (
                          <div
                            key={c.sha}
                            data-testid={`home-commit-row-${c.shortSha}`}
                            className="home-row"
                            style={{ padding: '10px 0' }}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedCommits((prev) => ({ ...prev, [c.sha]: !isExpanded }))
                              }
                              style={{
                                width: '100%',
                                background: 'transparent',
                                border: 'none',
                                padding: 0,
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 8,
                                cursor: 'pointer',
                                textAlign: 'left',
                              }}
                            >
                              <span aria-hidden="true" style={{ fontSize: 11, color: 'var(--text-muted)', width: 12, marginTop: 3 }}>
                                {isExpanded ? '▾' : '▸'}
                              </span>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 }}>
                                  <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                    {c.shortSha}
                                  </span>
                                  <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                                    {c.subject}
                                  </span>
                                  {cVerdict?.display === 'spotlight' && (
                                    <span className="pill pill-edit num" style={{ padding: '1px 6px' }}>
                                      Spotlight · {Math.round(cVerdict.confidence * 100)}%
                                    </span>
                                  )}
                                  {c.isNew && (
                                    <span className="badge-neutral" style={{ padding: '1px 6px' }}>
                                      New
                                    </span>
                                  )}
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4 }}>
                                  <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                                    {c.author} · {formatRelativeTime(c.at)}
                                    {(c.filesTotal ?? cFiles.length) > 0
                                      ? ` · ${c.filesTotal ?? cFiles.length} ${(c.filesTotal ?? cFiles.length) === 1 ? 'file' : 'files'}`
                                      : ''}
                                  </span>
                                  {(c.workspaces || []).map((w) => (
                                    <span key={w} className="badge-neutral">
                                      {w}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            </button>
                            {isExpanded && cFiles.length > 0 && (
                              <div style={{ padding: '6px 0 0 20px', display: 'flex', flexDirection: 'column', gap: 1 }}>
                                {cFiles.map((f) => {
                                  const isNew = f.status === 'A' || f.status === '??';
                                  const isDel = f.status === 'D';
                                  const glyph = isNew ? '+' : isDel ? '−' : '~';
                                  const glyphColor = isNew
                                    ? 'var(--status-approved)'
                                    : isDel
                                      ? 'var(--status-redo)'
                                      : 'var(--accent-text)';
                                  return (
                                    <button
                                      key={`${c.sha}-${f.status}-${f.path}`}
                                      type="button"
                                      className="home-file-row"
                                      disabled={!f.tabId}
                                      onClick={() => f.tabId && navigate(f.tabId, f.targetKey)}
                                      title={f.path}
                                    >
                                      <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                        <span className="mono" style={{ fontSize: 11.5, fontWeight: 600, color: glyphColor, width: 12, textAlign: 'center', flexShrink: 0 }}>
                                          {glyph}
                                        </span>
                                        <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                          {f.targetKey || f.path}
                                        </span>
                                      </span>
                                      {f.tabId && (
                                        <span style={{ fontSize: 11.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                                          {TAB_LABELS[f.tabId] || f.tabId} →
                                        </span>
                                      )}
                                    </button>
                                  );
                                })}
                                {(c.filesTotal ?? cFiles.length) > cFiles.length && (
                                  <span style={{ padding: '2px 8px', fontSize: 11.5, color: 'var(--text-muted)' }}>
                                    Showing {cFiles.length} of {c.filesTotal} files
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : changeGroups.length === 0 ? (
                  <div style={{ padding: '14px 0', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                      {changesFilter === 'uncommitted' && (sinceCheckIn?.commitCount || 0) > 0 ? (
                        <>
                          Working tree is clean —{' '}
                          <strong style={{ color: 'var(--text-primary)' }}>
                            {sinceCheckIn?.commitCount} {sinceCheckIn?.commitCount === 1 ? 'commit' : 'commits'}
                          </strong>{' '}
                          since check-in are still tracked under <strong>All changes</strong>.
                        </>
                      ) : (
                        'Working tree is clean — no changes since your last check-in.'
                      )}
                    </span>
                    {changesFilter === 'uncommitted' && (sinceCheckIn?.commitCount || 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => setChangesFilter('all')}
                        style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                      >
                        Show all changes
                      </button>
                    )}
                  </div>
                ) : (
                  <div>
                    {[...changeGroups]
                      .filter((g) => {
                        if (!decisionEnabled || !decisionTriage?.result) return true;
                        const k = g.tabId || g.key;
                        return groupVerdictByKey.get(k)?.display !== 'fold_plumbing';
                      })
                      .sort((a, b) => {
                        if (!decisionEnabled || !decisionTriage?.result) return 0;
                        const rank = { spotlight: 0, standard: 1, fold_plumbing: 2 } as const;
                        const va = groupVerdictByKey.get(a.tabId || a.key);
                        const vb = groupVerdictByKey.get(b.tabId || b.key);
                        return (rank[va?.display || 'standard'] - rank[vb?.display || 'standard']) || ((vb?.confidence || 0) - (va?.confidence || 0));
                      })
                      .map((group) => {
                      const isExpanded =
                        expandedChangeGroups[group.key] !== undefined
                          ? expandedChangeGroups[group.key]
                          : group.files.length <= 6;
                      const showingAll = Boolean(showAllInGroup[group.key]);
                      const visibleFiles = showingAll ? group.files : group.files.slice(0, 24);
                      const useSinceCheckInFilter =
                        changesFilter === 'all' &&
                        (group.tabId === 'assets' || group.tabId === 'tuning');
                      const supportsGitFilter =
                        changesFilter === 'uncommitted' &&
                        (group.tabId === 'assets' || group.tabId === 'tuning' || group.tabId === 'levels');
                      const ctaLabel =
                        group.tabId === 'assets'
                          ? 'Review changed →'
                          : group.tabId === 'levels'
                            ? 'Inspect scenes →'
                            : group.tabId === 'tuning'
                              ? 'Filter changed →'
                              : 'Open →';

                      return (
                        <div
                          key={group.key}
                          data-testid={`home-change-group-${group.key}`}
                          className="home-row"
                          style={{ padding: '10px 0', display: 'flex', flexDirection: 'column', gap: 6 }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedChangeGroups((prev) => ({
                                  ...prev,
                                  [group.key]: !isExpanded,
                                }))
                              }
                              style={{
                                display: 'flex',
                                alignItems: 'baseline',
                                gap: 8,
                                minWidth: 0,
                                background: 'transparent',
                                border: 'none',
                                padding: 0,
                                cursor: 'pointer',
                                textAlign: 'left',
                                flexWrap: 'wrap',
                              }}
                            >
                              <span
                                aria-hidden="true"
                                style={{ fontSize: 11, color: 'var(--text-muted)', width: 12, flexShrink: 0 }}
                              >
                                {isExpanded ? '▾' : '▸'}
                              </span>
                              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                                {group.label}
                              </span>
                              <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                                {formatDeltaSummary(group) || `${group.files.length} changed`}
                              </span>
                              {group.reVerifyCount > 0 && (
                                <span className="num" style={{ fontSize: 12, fontWeight: 500, color: 'var(--accent-cyan)' }}>
                                  · {group.reVerifyCount} to verify
                                </span>
                              )}
                              {group.hasError && (
                                <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--status-redo)' }}>
                                  · error
                                </span>
                              )}
                            </button>
                            {group.tabId && (
                              <button
                                type="button"
                                data-testid={`home-change-open-${group.key}`}
                                className="ghost"
                                onClick={() => {
                                  if (useSinceCheckInFilter) {
                                    navigate(group.tabId!, undefined, {
                                      filter: 'since_checkin',
                                      paths: group.files.map((f) => f.targetKey || f.path),
                                    });
                                  } else {
                                    navigate(
                                      group.tabId!,
                                      undefined,
                                      supportsGitFilter ? { filter: 'git_changed' } : undefined
                                    );
                                  }
                                }}
                                style={{ height: 24, padding: '0 6px', fontSize: 12, flexShrink: 0 }}
                              >
                                {ctaLabel}
                              </button>
                            )}
                          </div>

                          {isExpanded && (
                            <div style={{ paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 1 }}>
                              {visibleFiles.map((f) => {
                                const isNew = f.status === 'A' || f.status === '??';
                                const isDel = f.status === 'D';
                                const glyph = isNew ? '+' : isDel ? '−' : '~';
                                const glyphColor = isNew
                                  ? 'var(--status-approved)'
                                  : isDel
                                    ? 'var(--status-redo)'
                                    : 'var(--accent-text)';
                                return (
                                  <button
                                    key={`${f.status}-${f.path}`}
                                    type="button"
                                    className="home-file-row"
                                    disabled={!f.tabId}
                                    onClick={() => f.tabId && navigate(f.tabId, f.targetKey)}
                                    title={f.path}
                                  >
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                      <span
                                        className="mono"
                                        style={{
                                          fontSize: 11.5,
                                          fontWeight: 600,
                                          color: glyphColor,
                                          width: 12,
                                          textAlign: 'center',
                                          flexShrink: 0,
                                        }}
                                      >
                                        {glyph}
                                      </span>
                                      <span
                                        className="mono"
                                        style={{
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap',
                                        }}
                                      >
                                        {f.targetKey || f.path}
                                      </span>
                                    </span>
                                  </button>
                                );
                              })}
                              {group.files.length > visibleFiles.length && (
                                <button
                                  type="button"
                                  className="ghost"
                                  onClick={() =>
                                    setShowAllInGroup((prev) => ({ ...prev, [group.key]: true }))
                                  }
                                  style={{
                                    alignSelf: 'flex-start',
                                    height: 24,
                                    padding: '0 8px',
                                    fontSize: 11.5,
                                    color: 'var(--text-muted)',
                                    marginTop: 2,
                                  }}
                                >
                                  Show all {group.files.length} files
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Folded Plumbing & Housekeeping Drawer (rank & fold — never erase) */}
              {decisionEnabled && decisionTriage?.result && (() => {
                const foldedGroups =
                  changesFilter === 'commits'
                    ? []
                    : changeGroups.filter(
                        (g) => groupVerdictByKey.get(g.tabId || g.key)?.display === 'fold_plumbing'
                      );
                const foldedCommits =
                  changesFilter === 'commits'
                    ? windowCommits.filter(
                        (c) => commitVerdictBySha.get(c.sha)?.display === 'fold_plumbing'
                      )
                    : [];
                const totalFolded = foldedGroups.length + foldedCommits.length;
                if (totalFolded === 0) return null;
                return (
                  <div data-testid="home-folded-plumbing" className="decision-folded-drawer">
                    <button
                      type="button"
                      onClick={() => setShowFoldedHome((v) => !v)}
                      style={{
                        width: '100%',
                        padding: '8px 12px',
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-tertiary)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        cursor: 'pointer',
                        fontSize: 12,
                      }}
                    >
                      <span>
                        {showFoldedHome ? '▾' : '▸'} Folded plumbing &amp; housekeeping ({totalFolded})
                      </span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
                        {showFoldedHome ? 'Collapse' : 'Expand'}
                      </span>
                    </button>
                    {showFoldedHome && (
                      <div style={{ padding: '4px 12px 10px', borderTop: '1px solid var(--border-subtle)', fontSize: 12, color: 'var(--text-tertiary)' }}>
                        {foldedGroups.map((g) => (
                          <div key={g.key} style={{ padding: '5px 0', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <span>{g.label} ({g.files.length} files)</span>
                            <span className="badge-neutral num">
                              Plumbing · {Math.round((groupVerdictByKey.get(g.tabId || g.key)?.confidence || 0) * 100)}%
                            </span>
                          </div>
                        ))}
                        {foldedCommits.map((c) => (
                          <div key={c.sha} style={{ padding: '5px 0', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <span className="mono">{c.shortSha} · {c.subject}</span>
                            <span className="badge-neutral num">
                              Plumbing · {Math.round((commitVerdictBySha.get(c.sha)?.confidence || 0) * 100)}%
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </section>

            {/* 3. Studio Sync Gaps (Directly under Changes) */}
            {driftCount > 0 && (
              <section data-testid="home-studio-drift" className="home-drift-callout" aria-label="Studio sync needed">
                <div
                  style={{
                    padding: '10px 14px',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    borderBottom: driftExpanded ? '1px solid var(--border-subtle)' : 'none',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setDriftExpanded((v) => !v)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      cursor: 'pointer',
                      textAlign: 'left',
                      color: 'var(--text-primary)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{ fontSize: 12, lineHeight: 1, color: 'var(--text-tertiary)', width: 12, flexShrink: 0, textAlign: 'center' }}
                    >
                      {driftExpanded ? '▾' : '▸'}
                    </span>
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>Studio sync needed</span>
                    <span className="pill pill-edit num">
                      {driftCount} {driftCount === 1 ? 'gap' : 'gaps'}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      Changes landed outside current Mise bindings
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="home-sync-prompt-btn"
                    className="primary"
                    onClick={() => setSyncDrawerOpen(true)}
                    style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                  >
                    Copy sync prompt
                  </button>
                </div>
                {driftExpanded && (
                  <div>
                    {driftItems.map((item) => {
                      const kindLabel =
                        item.kind === 'noisy-asset-folder'
                          ? 'Noisy folder'
                          : item.kind === 'data-field-range-clip'
                            ? 'Schema drift'
                            : item.kind === 'data-field-enum-missing'
                              ? 'Missing enum'
                              : item.kind === 'uncovered-data-file'
                                ? 'Uncovered data'
                                : 'Unlogged commits';
                      const isPrimaryIgnore = item.action?.kind === 'assets_ignore';
                      return (
                        <div
                          key={item.id}
                          data-testid={`home-drift-item-${item.id}`}
                          className="home-row"
                          style={{
                            padding: '10px 14px',
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                          }}
                        >
                          <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                                {item.title}
                              </span>
                              <span className="badge-neutral">{kindLabel}</span>
                            </div>
                            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
                              {item.detail}
                            </p>
                          </div>
                          {item.action && (
                            <button
                              type="button"
                              data-testid={`home-drift-action-${item.id}`}
                              className={isPrimaryIgnore ? 'primary' : ''}
                              disabled={busyDriftId === item.id}
                              onClick={() => void handleDriftAction(item)}
                              style={{ height: 26, padding: '0 10px', fontSize: 12, flexShrink: 0 }}
                            >
                              {busyDriftId === item.id ? 'Working…' : item.action.label}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* 4. Demoted Recent Activity Log (Quiet card below changes & drift) */}
            <section data-testid="home-activity-feed" className="home-activity-card">
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="section-heading">Recent activity</span>
                  <span className="badge-neutral num">{filteredActivity.length}</span>
                </div>
                <div className="seg-track" role="tablist" aria-label="Filter recent activity">
                  {(
                    [
                      ['all', 'All'],
                      ['agent', 'Agent'],
                      ['files', 'Files'],
                      ['checks', 'Checks'],
                    ] as Array<[ActivityFilter, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={activityFilter === id}
                      className="seg-btn"
                      data-active={activityFilter === id ? 'true' : 'false'}
                      onClick={() => setActivityFilter(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
                {filteredActivity.length === 0 ? (
                  <div
                    style={{
                      padding: '12px 0 4px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      {activityFilter === 'all'
                        ? 'No agent or studio activity recorded for this project yet.'
                        : 'No matching events in this filter.'}
                    </span>
                    {activityFilter === 'all' && !mcpConnected && (
                      <button
                        type="button"
                        onClick={() => onSelectTab('pipeline')}
                        style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                      >
                        Connect MCP agent
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {(showAllActivity ? filteredActivity.slice(0, 20) : filteredActivity.slice(0, 5)).map((ev) => {
                      const dotColor =
                        ev.status === 'error'
                          ? 'var(--status-redo)'
                          : ev.kind === 'verify_run' && ev.status === 'ok'
                            ? 'var(--status-approved)'
                            : ev.actor.kind === 'human'
                              ? 'var(--accent)'
                              : 'var(--text-muted)';
                      const clickable = Boolean(ev.tabId);
                      const rowContent = (
                        <>
                          <span style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: 1 }}>
                            <span
                              style={{
                                width: 5,
                                height: 5,
                                borderRadius: '50%',
                                background: dotColor,
                                marginTop: 6,
                                flexShrink: 0,
                              }}
                            />
                            <span style={{ minWidth: 0, flex: 1 }}>
                              <span
                                style={{
                                  display: 'block',
                                  fontSize: 12,
                                  fontWeight: 500,
                                  color: 'var(--text-primary)',
                                }}
                              >
                                {ev.title}
                              </span>
                              <span
                                style={{
                                  display: 'block',
                                  fontSize: 11.5,
                                  color: 'var(--text-tertiary)',
                                  marginTop: 1,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                <span style={{ color: 'var(--text-secondary)' }}>{ev.actor.name}</span>
                                {ev.detail ? ` — ${ev.detail}` : ''}
                              </span>
                            </span>
                          </span>
                          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                            {formatRelativeTime(ev.at)}
                          </span>
                        </>
                      );

                      return (
                        <div key={ev.id} className="home-row">
                          {clickable ? (
                            <button
                              type="button"
                              className="home-link-row"
                              style={{ alignItems: 'flex-start', padding: '7px 6px' }}
                              onClick={() => navigate(ev.tabId!, ev.targetKey)}
                            >
                              {rowContent}
                            </button>
                          ) : (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                justifyContent: 'space-between',
                                gap: 10,
                                padding: '7px 6px',
                              }}
                            >
                              {rowContent}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {filteredActivity.length > 5 && (
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => setShowAllActivity((v) => !v)}
                        style={{ height: 26, padding: '0 8px', fontSize: 11.5, marginTop: 4 }}
                      >
                        {showAllActivity
                          ? 'Show fewer events'
                          : `Show all ${Math.min(filteredActivity.length, 20)} events`}
                      </button>
                    )}
                  </>
                )}
              </div>
            </section>
          </div>

          {/* Slim Right Index Shelf */}
          <aside className="home-shelf">
            {/* Latest Playtest Frame + Smoke Check */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <span className="section-heading">Latest frame</span>
              {latestCapture ? (
                <button
                  type="button"
                  onClick={() => navigate('captures', latestCapture.rel)}
                  style={{
                    padding: 0,
                    border: 'none',
                    background: 'transparent',
                    textAlign: 'left',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    width: '100%',
                  }}
                >
                  <div
                    className="img-frame"
                    style={{
                      position: 'relative',
                      width: '100%',
                      height: 132,
                      background: 'var(--bg-input)',
                      overflow: 'hidden',
                    }}
                  >
                    {/\.(mp4|webm|mov)$/i.test(latestCapture.rel) ? (
                      <>
                        <video
                          src={latestCapture.url}
                          muted
                          preload="metadata"
                          playsInline
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', pointerEvents: 'none' }}
                        />
                        <span
                          style={{
                            position: 'absolute',
                            top: 6,
                            left: 6,
                            fontSize: 9.5,
                            fontWeight: 600,
                            padding: '1px 6px',
                            borderRadius: 4,
                            background: 'rgba(20, 19, 18, 0.88)',
                            color: '#f4efe6',
                          }}
                        >
                          ▶ VIDEO
                        </span>
                      </>
                    ) : (
                      <img
                        src={latestCapture.url}
                        alt={latestCapture.rel}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                    )}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 12,
                      width: '100%',
                    }}
                  >
                    <span
                      className="mono"
                      style={{
                        color: 'var(--text-secondary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {latestCapture.rel.split('/').pop()}
                    </span>
                    <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                      {formatRelativeTime(latestCapture.capturedAt)}
                    </span>
                  </div>
                </button>
              ) : (
                <div
                  style={{
                    padding: '14px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                    fontSize: 12,
                    color: 'var(--text-tertiary)',
                    lineHeight: 1.45,
                  }}
                >
                  No playtest captures yet. Launch Play and press <span className="kbd">\</span> to snap a frame.
                </div>
              )}
            </div>

            {/* Open for Agent Handoff */}
            {openAgentCount > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className="section-heading">Open for agent</span>
                  <span className="pill pill-edit num">{openAgentCount}</span>
                </div>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
                  {openForAgentSummary}
                </p>
                <button
                  type="button"
                  className="primary"
                  onClick={() => void handleCopyForAgent()}
                  style={{ width: '100%', height: 30, fontSize: 12, justifyContent: 'center' }}
                >
                  {copiedPrompt ? 'Copied' : 'Copy for Agent'}
                </button>
                <button
                  type="button"
                  data-testid="home-review-agent-queue-btn"
                  onClick={() => navigate('review', 'agent')}
                  style={{ width: '100%', height: 28, fontSize: 12, justifyContent: 'center' }}
                >
                  Review &amp; comment →
                </button>
              </div>
            )}

            {/* Workspaces Jump List */}
            <div data-testid="home-workspace-list" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <span className="section-heading">Workspaces</span>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => onSelectTab('pipeline')}
                  style={{ height: 24, padding: '0 6px', fontSize: 12 }}
                >
                  Manage
                </button>
              </div>
              <div className="home-workspace-grid">
                {activeWorkspaces.map((tab) => {
                  const badge = tab.badgeCount(ledgerApi);
                  const chipMeta = describeWorkspaceChip(tab.id);
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      data-testid={`home-workspace-link-${tab.id}`}
                      className="home-workspace-chip"
                      title={describeWorkspace(tab.id)}
                      onClick={() => navigate(tab.id)}
                    >
                      <span className="chip-label">{tab.label}</span>
                      {badge > 0 ? (
                        <span className="pill pill-edit num" style={{ padding: '0 5px', fontSize: 11 }}>
                          {badge}
                        </span>
                      ) : chipMeta ? (
                        <span
                          className="num"
                          style={{
                            fontSize: 11,
                            color: chipMeta.startsWith('+') ? 'var(--accent-text)' : 'var(--text-muted)',
                            flexShrink: 0,
                          }}
                        >
                          {chipMeta}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Suggested Lab Discovery Hints */}
            {(overview?.suggestedLabs || []).map((hint) => (
              <div
                key={hint.tabId}
                data-testid={`home-suggested-lab-${hint.tabId}`}
                style={{
                  padding: 12,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                    Enable {hint.label}?
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {hint.reason}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={enablingLab === hint.tabId}
                  onClick={() => void handleEnableSuggestedLab(hint.tabId)}
                  style={{ height: 28, padding: '0 10px', fontSize: 12, flexShrink: 0 }}
                >
                  {enablingLab === hint.tabId ? 'Enabling…' : 'Enable'}
                </button>
              </div>
            ))}
          </aside>
        </div>
          </>
        )}
      </div>

      {/* Inspectable Studio Sync Prompt Drawer */}
      {syncDrawerOpen && (
        <div
          className="home-sync-drawer-scrim"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSyncDrawerOpen(false);
          }}
        >
          <div
            data-testid="home-sync-prompt-drawer"
            className="home-sync-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Studio Sync Prompt"
          >
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                  Studio Sync Prompt
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  Generated deterministically from live drift and commits since check-in
                </div>
              </div>
              <button
                type="button"
                className="ghost"
                aria-label="Close drawer"
                onClick={() => setSyncDrawerOpen(false)}
                style={{ height: 28, padding: '0 8px' }}
              >
                ×
              </button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 18px' }}>
              <pre
                className="mono"
                style={{
                  margin: 0,
                  padding: 14,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  fontSize: 12,
                  lineHeight: 1.55,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {syncPromptMarkdown}
              </pre>
            </div>
            <div
              style={{
                padding: '12px 18px',
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                background: 'var(--bg-app)',
              }}
            >
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Also surfaced in MCP <span className="mono">mise_status</span> &amp; <span className="mono">parity-audit</span>
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" onClick={() => setSyncDrawerOpen(false)} style={{ height: 28, fontSize: 12 }}>
                  Close
                </button>
                <button
                  type="button"
                  data-testid="home-sync-prompt-copy-btn"
                  className="primary"
                  onClick={() => void handleCopySyncPrompt()}
                  style={{ height: 28, fontSize: 12 }}
                >
                  {copiedSyncPrompt ? 'Copied' : 'Copy Markdown'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Action Confirmation Toast (with optional Undo) */}
      {homeToast && (
        <div data-testid="home-toast" className="home-toast" role="status" aria-live="polite">
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--status-approved)', flexShrink: 0 }} />
          <span>{homeToast.msg}</span>
          {homeToast.onUndo && (
            <button
              type="button"
              data-testid="home-toast-undo-btn"
              onClick={() => {
                const fn = homeToast.onUndo;
                dismissToast();
                fn?.();
              }}
              style={{ height: 22, padding: '0 8px', fontSize: 11.5 }}
            >
              Undo
            </button>
          )}
          <button
            type="button"
            className="ghost"
            data-testid="home-toast-dismiss-btn"
            aria-label="Dismiss notification"
            onClick={dismissToast}
            style={{ height: 22, width: 22, padding: 0, justifyContent: 'center', fontSize: 14, lineHeight: 1 }}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
};
