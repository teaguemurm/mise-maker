import React, { useMemo, useState } from 'react';
import { useProjectOverview } from '../design/useProjectOverview.ts';
import type { InboxItem } from '../shared/reviewQueue.ts';
import type { ProjectActivityEvent, TabNavigationFilter } from '../shared/types.ts';
import { resolveActiveTabs, type StudioTabContext } from './registry.ts';

type ActivityFilter = 'all' | 'agent' | 'files' | 'checks';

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
  customTabsApi,
  mcpStatusApi,
  updateTabsConfig,
  onSelectTab,
  onNavigate,
}) => {
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedErrorTabId, setCopiedErrorTabId] = useState<string | null>(null);
  const [enablingLab, setEnablingLab] = useState<string | null>(null);
  const [expandedChangeGroups, setExpandedChangeGroups] = useState<Record<string, boolean>>({});
  const [showAllInGroup, setShowAllInGroup] = useState<Record<string, boolean>>({});

  const { overview, refresh, markSeen } = useProjectOverview({
    ledgerStamp: ledgerApi.ledger.updated_at,
    mcpRequests: mcpStatusApi?.status?.totalRequests,
  });

  const navigate = (tabId: string, targetKey?: string, opts?: { filter?: TabNavigationFilter }) => {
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

  // Group modified git files by destination Studio workspace with quiet delta counts
  const changeGroups = useMemo(() => {
    const files = overview?.changes.files || [];
    const byGroup = new Map<
      string,
      {
        key: string;
        tabId?: string;
        label: string;
        files: typeof files;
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
  }, [overview?.changes.files, customTabsApi?.tabs, inbox.reVerify, brokenCustomTabs]);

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
  const totalFilesModified = overview?.changes.files.length || 0;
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

  const handleApprove = async (item: InboxItem, archive = false) => {
    setBusyUid(item.uid);
    try {
      await ledgerApi.approveInboxItem(item, archive ? { archive: true } : undefined);
      await refresh();
    } finally {
      setBusyUid(null);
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
    } finally {
      setEnablingLab(null);
    }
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

  return (
    <div data-testid="project-home-tab" className="home-scroll">
      <div className="home-inner">
        {/* Quiet Header + Signature Human Quality Gate Bar */}
        <header
          style={{
            paddingBottom: 20,
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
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
                <span style={{ color: openAgentCount > 0 ? 'var(--accent-text)' : 'var(--text-muted)' }}>
                  {openAgentCount} open for agent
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 32, minWidth: 0 }}>
            {/* 1. Ready to Verify */}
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
                            {item.agentFix?.summary || item.note || 'File changed since last approval — ready for re-verification.'}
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
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
                          {item.section === 'capture_reviews' || item.section === 'capture_annotation' ? (
                            <>
                              <button
                                type="button"
                                className="btn-approve"
                                disabled={busyUid === item.uid}
                                onClick={() => void handleApprove(item, true)}
                                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                              >
                                Resolve &amp; Archive
                              </button>
                              <button
                                type="button"
                                disabled={busyUid === item.uid}
                                onClick={() => void handleApprove(item, false)}
                                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                              >
                                Resolve
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn-approve"
                              disabled={busyUid === item.uid}
                              onClick={() => void handleApprove(item)}
                              style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                            >
                              Approve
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
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 2. Recent Activity */}
            <section data-testid="home-activity-feed" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span className="section-heading">Recent activity</span>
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
                      padding: '16px 0',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                      {activityFilter === 'all'
                        ? 'No agent or studio activity recorded for this project yet.'
                        : 'No matching events in this filter.'}
                    </span>
                    {activityFilter === 'all' && !mcpConnected && (
                      <button
                        type="button"
                        onClick={() => onSelectTab('pipeline')}
                        style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                      >
                        Connect MCP agent
                      </button>
                    )}
                  </div>
                ) : (
                  filteredActivity.slice(0, 12).map((ev) => {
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
                        <span style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0, flex: 1 }}>
                          <span
                            style={{
                              width: 6,
                              height: 6,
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
                                fontSize: 12.5,
                                fontWeight: 500,
                                color: 'var(--text-primary)',
                              }}
                            >
                              {ev.title}
                            </span>
                            <span
                              style={{
                                display: 'block',
                                fontSize: 12,
                                color: 'var(--text-tertiary)',
                                marginTop: 2,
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
                        <span style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>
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
                            style={{ alignItems: 'flex-start' }}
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
                              gap: 12,
                              padding: '9px 8px',
                            }}
                          >
                            {rowContent}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* 3. Working Tree Changes & Recent Commits */}
            <section data-testid="home-changes-section" style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
              <div>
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
                  <span className="section-heading">Working tree changes</span>
                  <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {totalFilesModified === 0
                      ? 'Clean'
                      : `${totalFilesModified} ${totalFilesModified === 1 ? 'file' : 'files'}${
                          formatDeltaSummary(totalWaveDeltas) ? ` · ${formatDeltaSummary(totalWaveDeltas)}` : ''
                        }`}
                  </span>
                </div>

                {changeGroups.length === 0 ? (
                  <div style={{ padding: '12px 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                    Working tree is clean.
                  </div>
                ) : (
                  <div>
                    {changeGroups.map((group) => {
                      const isExpanded =
                        expandedChangeGroups[group.key] !== undefined
                          ? expandedChangeGroups[group.key]
                          : group.files.length <= 6;
                      const showingAll = Boolean(showAllInGroup[group.key]);
                      const visibleFiles = showingAll ? group.files : group.files.slice(0, 24);
                      const supportsGitFilter =
                        group.tabId === 'assets' || group.tabId === 'tuning' || group.tabId === 'levels';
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
                                onClick={() =>
                                  navigate(
                                    group.tabId!,
                                    undefined,
                                    supportsGitFilter ? { filter: 'git_changed' } : undefined
                                  )
                                }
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

              {commits.length > 0 && (
                <div>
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
                    <span className="section-heading">Recent commits</span>
                    {overview?.changes.branch && (
                      <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {overview.changes.branch}
                      </span>
                    )}
                  </div>
                  <div>
                    {commits.slice(0, 6).map((c) => (
                      <div
                        key={c.sha}
                        className="home-row"
                        style={{
                          padding: '8px 0',
                          display: 'flex',
                          alignItems: 'baseline',
                          justifyContent: 'space-between',
                          gap: 12,
                          fontSize: 12,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, flex: 1 }}>
                          <span className="mono" style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                            {c.shortSha}
                          </span>
                          {c.isNew && (
                            <span
                              className="badge-neutral"
                              style={{ padding: '1px 6px', color: 'var(--text-primary)' }}
                            >
                              New
                            </span>
                          )}
                          <span
                            style={{
                              color: 'var(--text-secondary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {c.subject}
                          </span>
                        </div>
                        <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                          {c.author}, {formatRelativeTime(c.at)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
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
              <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
                {activeWorkspaces.map((tab) => {
                  const badge = tab.badgeCount(ledgerApi);
                  return (
                    <div key={tab.id} className="home-row">
                      <button
                        type="button"
                        data-testid={`home-workspace-link-${tab.id}`}
                        className="home-link-row"
                        onClick={() => navigate(tab.id)}
                      >
                        <span style={{ minWidth: 0, flex: 1 }}>
                          <span style={{ display: 'block', fontSize: 12.5, fontWeight: 500, color: 'var(--text-primary)' }}>
                            {tab.label}
                          </span>
                          <span
                            style={{
                              display: 'block',
                              fontSize: 12,
                              color: 'var(--text-tertiary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {describeWorkspace(tab.id)}
                          </span>
                        </span>
                        {badge > 0 ? (
                          <span className="pill pill-edit num" style={{ padding: '1px 7px' }}>
                            {badge}
                          </span>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--text-muted)', flexShrink: 0 }}>Open</span>
                        )}
                      </button>
                    </div>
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
      </div>
    </div>
  );
};
