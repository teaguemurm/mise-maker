import React, { useMemo, useState } from 'react';
import { useProjectOverview } from '../design/useProjectOverview.ts';
import { GENERAL_NOTE_CATEGORIES, type InboxItem } from '../shared/reviewQueue.ts';
import type {
  FeedbackCommitRef,
  GeneralFeedbackNote,
  OverviewCommitSummary,
  ProjectActivityEvent,
} from '../shared/types.ts';
import { resolveActiveTabs, type StudioTabContext } from './registry.ts';

type ActivityFilter = 'all' | 'agent' | 'files' | 'checks';
type HomeSubView = 'overview' | 'feedback';
type FeedbackStatusFilter = 'all' | 'open' | 're-review' | 'approved';

function findSuggestedCommitForNote(
  note: GeneralFeedbackNote,
  commits: OverviewCommitSummary[]
): FeedbackCommitRef | null {
  if (note.commit || commits.length === 0) return null;
  const startIso = note.created_at || note.updated_at;
  const endIso = note.approved_at || note.agent_fix?.addressed_at || note.updated_at;
  const startMs = Date.parse(startIso || '');
  const endMs = Date.parse(endIso || '');
  if (!Number.isFinite(startMs)) return null;
  const windowEnd = (Number.isFinite(endMs) ? Math.max(startMs, endMs) : startMs) + 30 * 60 * 1000;
  const match = commits.find((c) => {
    const cMs = Date.parse(c.at || '');
    return Number.isFinite(cMs) && cMs >= startMs - 60 * 1000 && cMs <= windowEnd;
  });
  if (!match) return null;
  return {
    sha: match.sha,
    shortSha: match.shortSha,
    subject: match.subject,
    author: match.author,
    at: match.at,
  };
}

const TAB_LABELS: Record<string, string> = {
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

function formatGenreLabel(raw?: string): string {
  if (!raw) return '';
  const upper = new Set(['2d', '2.5d', '3d', 'rpg', 'fps', 'rts', 'ui']);
  return raw
    .split('-')
    .map((w) => (upper.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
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
    return item.captureRel || item.key;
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
  runAction,
  updateTabsConfig,
  onSelectTab,
  onNavigate,
}) => {
  const [homeView, setHomeView] = useState<HomeSubView>('overview');
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackStatusFilter>('all');
  const [feedbackSearch, setFeedbackSearch] = useState('');
  const [newNoteCategory, setNewNoteCategory] = useState<string>(GENERAL_NOTE_CATEGORIES[0]);
  const [newNoteDraft, setNewNoteDraft] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [replyingNoteId, setReplyingNoteId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [linkingCommitNoteId, setLinkingCommitNoteId] = useState<string | null>(null);
  const [confirmRemoveNoteId, setConfirmRemoveNoteId] = useState<string | null>(null);
  const [feedbackUndo, setFeedbackUndo] = useState<{
    label: string;
    snapshot: GeneralFeedbackNote;
  } | null>(null);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [runningSmoke, setRunningSmoke] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [enablingLab, setEnablingLab] = useState<string | null>(null);

  const { overview, refresh, markSeen } = useProjectOverview({
    ledgerStamp: ledgerApi.ledger.updated_at,
    mcpRequests: mcpStatusApi?.status?.totalRequests,
  });

  const navigate = (tabId: string, targetKey?: string) => {
    if (onNavigate) {
      onNavigate(tabId, targetKey);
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

  // Group modified git files by destination Studio workspace
  const changeGroups = useMemo(() => {
    const files = overview?.changes.files || [];
    const byGroup = new Map<
      string,
      { key: string; tabId?: string; label: string; files: typeof files }
    >();
    for (const f of files) {
      const tabId = f.tabId;
      const key = tabId || (f.bucket === 'code' ? '__code__' : '__other__');
      const customMatch = customTabsApi?.tabs.find((t) => t.id === tabId);
      const label =
        (tabId && (TAB_LABELS[tabId] || customMatch?.label || tabId)) ||
        (f.bucket === 'code' ? 'Game code' : f.bucket === 'docs' ? 'Docs' : 'Project files');
      const existing = byGroup.get(key) || { key, tabId, label, files: [] };
      existing.files.push(f);
      byGroup.set(key, existing);
    }
    return Array.from(byGroup.values());
  }, [overview?.changes.files, customTabsApi?.tabs]);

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
  const lastVerify = ledger.last_verify;

  const allGeneralNotes = useMemo(
    () => (Array.isArray(ledger.general_notes) ? ledger.general_notes.filter(Boolean) : []),
    [ledger.general_notes]
  );
  const feedbackCounts = useMemo(
    () => ({
      all: allGeneralNotes.length,
      open: allGeneralNotes.filter((n) => n.status === 'open' && !n.agent_fix?.summary).length,
      reReview: allGeneralNotes.filter(
        (n) => n.status !== 'approved' && (n.status === 're-review' || Boolean(n.agent_fix?.summary))
      ).length,
      approved: allGeneralNotes.filter((n) => n.status === 'approved').length,
    }),
    [allGeneralNotes]
  );
  const filteredGeneralNotes = useMemo(() => {
    const q = feedbackSearch.trim().toLowerCase();
    return allGeneralNotes.filter((n) => {
      const isReReview = n.status !== 'approved' && (n.status === 're-review' || Boolean(n.agent_fix?.summary));
      if (feedbackFilter === 'open' && (n.status !== 'open' || isReReview)) return false;
      if (feedbackFilter === 're-review' && !isReReview) return false;
      if (feedbackFilter === 'approved' && n.status !== 'approved') return false;
      if (!q) return true;
      const hay = [
        n.category,
        n.note,
        n.agent_fix?.summary || '',
        ...(n.previous_agent_fixes || []).map((f) => `${f.summary} ${f.commit?.shortSha || ''} ${f.commit?.subject || ''}`),
        ...(n.replies || []).map((r) => r.text),
        n.commit ? `${n.commit.sha} ${n.commit.shortSha} ${n.commit.subject}` : '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [allGeneralNotes, feedbackFilter, feedbackSearch]);

  const handleAddFeedbackNote = async () => {
    const text = newNoteDraft.trim();
    if (!text || addingNote) return;
    setAddingNote(true);
    try {
      const created = await ledgerApi.saveGeneralNote({
        scope: 'game',
        category: newNoteCategory,
        note: text,
        status: 'open',
      });
      if (created) {
        setNewNoteDraft('');
      }
    } finally {
      setAddingNote(false);
    }
  };

  const handleNoteStatusChange = async (
    note: GeneralFeedbackNote,
    nextStatus: 'open' | 'approved',
    label: string
  ) => {
    setBusyUid(note.id);
    const snap: GeneralFeedbackNote = JSON.parse(JSON.stringify(note));
    try {
      await ledgerApi.saveGeneralNote({ id: note.id, status: nextStatus });
      setFeedbackUndo({ label, snapshot: snap });
      await refresh();
    } finally {
      setBusyUid(null);
    }
  };

  const handleSubmitNoteReply = async (note: GeneralFeedbackNote) => {
    const text = replyDraft.trim();
    if (!text) return;
    setBusyUid(note.id);
    const snap: GeneralFeedbackNote = JSON.parse(JSON.stringify(note));
    try {
      await ledgerApi.saveGeneralNote({ id: note.id, replyText: text });
      setFeedbackUndo({ label: 'Added follow-up reply and re-opened note', snapshot: snap });
      setReplyingNoteId(null);
      setReplyDraft('');
      await refresh();
    } finally {
      setBusyUid(null);
    }
  };

  const handleUndoFeedbackNote = async () => {
    if (!feedbackUndo) return;
    const snap = feedbackUndo.snapshot;
    setFeedbackUndo(null);
    await ledgerApi.restoreGeneralNoteState({ id: snap.id, snapshot: snap });
    await refresh();
  };

  const handleLinkNoteCommit = async (note: GeneralFeedbackNote, commit: FeedbackCommitRef | null) => {
    setBusyUid(note.id);
    try {
      await ledgerApi.saveGeneralNote({ id: note.id, commit });
    } finally {
      setBusyUid(null);
    }
  };

  const handleRemoveFeedbackNote = async (noteId: string) => {
    setBusyUid(noteId);
    try {
      await ledgerApi.removeGeneralNote(noteId);
      setConfirmRemoveNoteId((cur) => (cur === noteId ? null : cur));
    } finally {
      setBusyUid(null);
    }
  };

  // Human Quality Gate progress math
  const assetsTotal = overview?.counts.assetsTotal ?? ledgerApi.items.length;
  const assetsApproved =
    overview?.counts.assetsApproved ?? ledgerApi.items.filter((i) => i.status === 'approved').length;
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

  const handleRunSmoke = async () => {
    setRunningSmoke(true);
    try {
      await runAction('verify');
      await ledgerApi.refresh();
      await refresh();
    } finally {
      setRunningSmoke(false);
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
    if (tabId === 'assets') {
      return assetsTotal > 0 ? `${assetsApproved} of ${assetsTotal} approved` : 'No assets scanned yet';
    }
    if (tabId === 'levels') {
      const n = overview?.counts.scenes ?? 0;
      const mod = changeGroups.find((g) => g.tabId === 'levels')?.files.length || 0;
      if (mod > 0) return `${mod} ${mod === 1 ? 'scene' : 'scenes'} modified`;
      return n > 0 ? `${n} ${n === 1 ? 'scene' : 'scenes'}` : 'Scene editor';
    }
    if (tabId === 'tuning') {
      const n = overview?.counts.dataFiles ?? 0;
      const mod = changeGroups.find((g) => g.tabId === 'tuning')?.files.length || 0;
      if (mod > 0) return `${mod} data ${mod === 1 ? 'file' : 'files'} modified`;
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
              {(config.engine === 'unity' || config.engine === 'godot' || config.genre) && (
                <span className="badge-neutral">
                  {config.engine === 'unity'
                    ? 'Unity (C#)'
                    : config.engine === 'godot'
                      ? 'Godot 4'
                      : formatGenreLabel(config.genre)}
                </span>
              )}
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
              <div className="seg-track" role="tablist" aria-label="Home workspace view">
                <button
                  type="button"
                  role="tab"
                  data-testid="home-subtab-overview"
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
                  data-testid="home-subtab-feedback"
                  aria-selected={homeView === 'feedback'}
                  className="seg-btn"
                  data-active={homeView === 'feedback' ? 'true' : 'false'}
                  onClick={() => setHomeView('feedback')}
                >
                  General Feedback
                  {feedbackCounts.all > 0 && (
                    <span className="num" style={{ marginLeft: 5, color: 'var(--text-tertiary)' }}>
                      {feedbackCounts.all}
                    </span>
                  )}
                </button>
              </div>
              <button
                type="button"
                data-testid="home-smoke-btn"
                disabled={runningSmoke}
                onClick={() => void handleRunSmoke()}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                {runningSmoke ? 'Running…' : 'Run smoke check'}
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
              <span className="section-heading">Human quality gate</span>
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

        {homeView === 'feedback' ? (
          <div data-testid="home-feedback-view" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {/* Quick-Add Composer */}
            <div
              data-testid="home-feedback-composer"
              style={{
                padding: 14,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="section-heading">Add General Feedback</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Kept permanently with agent replies and linked commits
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <select
                  data-testid="home-feedback-category"
                  aria-label="General feedback category"
                  value={newNoteCategory}
                  onChange={(e) => setNewNoteCategory(e.target.value)}
                  style={{ width: 120, flexShrink: 0, fontSize: 12, padding: '5px 24px 5px 8px' }}
                >
                  {GENERAL_NOTE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  data-testid="home-feedback-input"
                  value={newNoteDraft}
                  onChange={(e) => setNewNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleAddFeedbackNote();
                    }
                  }}
                  placeholder="Describe a gameplay change, UI tweak, or bug for the agent…"
                  style={{ flex: 1, minWidth: 220, fontSize: 12, padding: '6px 9px' }}
                />
                <button
                  type="button"
                  data-testid="home-feedback-add-btn"
                  className="primary"
                  disabled={!newNoteDraft.trim() || addingNote}
                  onClick={() => void handleAddFeedbackNote()}
                  style={{ height: 30, padding: '0 12px', fontSize: 12, flexShrink: 0 }}
                >
                  {addingNote ? 'Adding…' : 'Add'}
                </button>
              </div>
            </div>

            {/* Inline Undo Bar */}
            {feedbackUndo && (
              <div
                data-testid="home-feedback-undo-bar"
                style={{
                  padding: '8px 12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-strong)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{feedbackUndo.label}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    data-testid="home-feedback-undo-btn"
                    onClick={() => void handleUndoFeedbackNote()}
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      padding: '3px 10px',
                      background: 'var(--accent-soft)',
                      borderColor: 'var(--accent-border)',
                      color: 'var(--accent-text)',
                    }}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    aria-label="Dismiss undo notice"
                    onClick={() => setFeedbackUndo(null)}
                    style={{ fontSize: 11, padding: '2px 5px', color: 'var(--text-muted)' }}
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}

            {/* Filter & Search Bar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div className="seg-track" role="tablist" aria-label="Filter general feedback">
                {(
                  [
                    ['all', `All (${feedbackCounts.all})`],
                    ['open', `Open (${feedbackCounts.open})`],
                    ['re-review', `Ready to verify (${feedbackCounts.reReview})`],
                    ['approved', `Approved (${feedbackCounts.approved})`],
                  ] as Array<[FeedbackStatusFilter, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    data-testid={`home-feedback-filter-${id}`}
                    aria-selected={feedbackFilter === id}
                    className="seg-btn"
                    data-active={feedbackFilter === id ? 'true' : 'false'}
                    onClick={() => setFeedbackFilter(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <input
                type="search"
                data-testid="home-feedback-search"
                value={feedbackSearch}
                onChange={(e) => setFeedbackSearch(e.target.value)}
                placeholder="Search feedback, agent replies, or commits…"
                style={{ width: 260, maxWidth: '100%', fontSize: 12, padding: '5px 9px' }}
              />
            </div>

            {/* Persistent Feedback Cards */}
            {filteredGeneralNotes.length === 0 ? (
              <div
                style={{
                  padding: '22px 16px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px dashed var(--border-strong)',
                  fontSize: 12.5,
                  color: 'var(--text-tertiary)',
                  lineHeight: 1.5,
                }}
              >
                {allGeneralNotes.length === 0
                  ? 'No general feedback recorded yet. Add a note above or in the Review Queue to start tracking work and commits.'
                  : 'No feedback notes match the current filter.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {filteredGeneralNotes.map((note) => {
                  const isReReview =
                    note.status !== 'approved' && (note.status === 're-review' || Boolean(note.agent_fix?.summary));
                  const statusPillClass =
                    note.status === 'approved'
                      ? 'pill-approved'
                      : isReReview
                        ? 'pill-re-review'
                        : 'pill-edit';
                  const statusLabel =
                    note.status === 'approved'
                      ? 'Approved'
                      : isReReview
                        ? 'Ready to verify'
                        : 'Open';
                  const suggestedCommit = findSuggestedCommitForNote(note, commits);
                  const busy = busyUid === note.id;
                  const confirmingRemove = confirmRemoveNoteId === note.id;
                  const isReplying = replyingNoteId === note.id;

                  return (
                    <div
                      key={note.id}
                      data-testid={`home-feedback-card-${note.id}`}
                      style={{
                        padding: 14,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-elevated)',
                        boxShadow: 'var(--shadow-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      {/* Header: Category, Status, Commit Link, Time */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span className="badge-neutral">{note.category || 'Gameplay'}</span>
                          <span className={`pill ${statusPillClass}`}>{statusLabel}</span>
                          {note.scope === 'level' && note.level_id && (
                            <span className="badge-neutral mono">{note.level_id}</span>
                          )}
                          {note.commit ? (
                            <span
                              data-testid={`home-feedback-commit-${note.id}`}
                              className="badge-neutral mono"
                              title={`${note.commit.sha}${note.commit.subject ? ` — ${note.commit.subject}` : ''}`}
                              style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}
                            >
                              <span>
                                {note.commit.shortSha}
                                {note.commit.subject ? ` · ${note.commit.subject}` : ''}
                              </span>
                              <button
                                type="button"
                                className="ghost"
                                disabled={busy}
                                aria-label="Unlink commit"
                                title="Unlink commit"
                                onClick={() => void handleLinkNoteCommit(note, null)}
                                style={{ padding: '0 2px', marginLeft: 2, fontSize: 10, color: 'var(--text-muted)' }}
                              >
                                ✕
                              </button>
                            </span>
                          ) : note.status === 'approved' || isReReview ? (
                            <>
                              {suggestedCommit && (
                                <button
                                  type="button"
                                  className="ghost"
                                  data-testid={`home-feedback-suggest-commit-${note.id}`}
                                  disabled={busy}
                                  onClick={() => void handleLinkNoteCommit(note, suggestedCommit)}
                                  title={`Pin commit ${suggestedCommit.shortSha}: ${suggestedCommit.subject}`}
                                  style={{
                                    fontSize: 11,
                                    padding: '2px 7px',
                                    border: '1px solid var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  <span className="mono">{suggestedCommit.shortSha}</span> · Pin suggested
                                </button>
                              )}
                              {commits.length > 0 &&
                                (linkingCommitNoteId === note.id ? (
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <select
                                      autoFocus
                                      data-testid={`home-feedback-link-commit-${note.id}`}
                                      aria-label="Link git commit"
                                      disabled={busy}
                                      value=""
                                      onBlur={() => setLinkingCommitNoteId(null)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') setLinkingCommitNoteId(null);
                                      }}
                                      onChange={(e) => {
                                        const picked = commits.find((c) => c.sha === e.target.value);
                                        setLinkingCommitNoteId(null);
                                        if (!picked) return;
                                        void handleLinkNoteCommit(note, {
                                          sha: picked.sha,
                                          shortSha: picked.shortSha,
                                          subject: picked.subject,
                                          author: picked.author,
                                          at: picked.at,
                                        });
                                      }}
                                      style={{
                                        fontSize: 11,
                                        padding: '2px 22px 2px 7px',
                                        color: 'var(--text-primary)',
                                        maxWidth: 210,
                                      }}
                                    >
                                      <option value="">Choose commit…</option>
                                      {commits.map((c) => (
                                        <option key={c.sha} value={c.sha}>
                                          {c.shortSha} — {c.subject.slice(0, 48)}
                                        </option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      className="ghost"
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => setLinkingCommitNoteId(null)}
                                      style={{ fontSize: 10.5, padding: '1px 5px', color: 'var(--text-muted)' }}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    className="ghost"
                                    data-testid={`home-feedback-link-commit-btn-${note.id}`}
                                    disabled={busy}
                                    onClick={() => setLinkingCommitNoteId(note.id)}
                                    style={{
                                      fontSize: 11,
                                      padding: '2px 6px',
                                      color: 'var(--text-muted)',
                                    }}
                                  >
                                    + Link commit
                                  </button>
                                ))}
                            </>
                          ) : null}
                        </div>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                          {note.status === 'approved' && note.approved_at
                            ? `Approved ${formatRelativeTime(note.approved_at)}`
                            : formatRelativeTime(note.created_at || note.updated_at)}
                        </span>
                      </div>

                      {/* Original Request */}
                      <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                        {note.note}
                      </div>

                      {/* Active Ready to Verify Agent Fix */}
                      {isReReview && note.agent_fix?.summary && (
                        <div
                          style={{
                            padding: '9px 11px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--accent-cyan-soft)',
                            border: '1px solid var(--accent-cyan-border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className="pill pill-re-review">Ready to verify</span>
                              {note.agent_fix.addressed_at && (
                                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                                  {formatRelativeTime(note.agent_fix.addressed_at)}
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <button
                                type="button"
                                className="ghost"
                                disabled={busy}
                                onClick={() =>
                                  void handleNoteStatusChange(
                                    note,
                                    'open',
                                    'Sent back to Agent Queue — previous agent reply preserved'
                                  )
                                }
                                style={{ fontSize: 11.5, padding: '3px 8px', color: 'var(--accent-text)' }}
                              >
                                Send back
                              </button>
                              <button
                                type="button"
                                className="btn-approve"
                                disabled={busy}
                                onClick={() =>
                                  void handleNoteStatusChange(
                                    note,
                                    'approved',
                                    'Approved feedback note (kept in history)'
                                  )
                                }
                                style={{ fontSize: 11.5, padding: '3px 10px' }}
                              >
                                Approve
                              </button>
                            </div>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                            <strong style={{ color: 'var(--accent-cyan)', fontSize: 11.5 }}>Agent fix: </strong>
                            {note.agent_fix.summary}
                          </div>
                        </div>
                      )}

                      {/* Preserved Agent Implementation / Previous Agent Replies */}
                      {note.previous_agent_fixes && note.previous_agent_fixes.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {note.previous_agent_fixes.map((fx, idx) => (
                            <div
                              key={`${fx.addressed_at}-${idx}`}
                              data-testid={`home-feedback-prev-fix-${note.id}-${idx}`}
                              style={{
                                padding: '8px 10px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--bg-input)',
                                border: '1px solid var(--border-subtle)',
                                borderLeft: '2px solid var(--accent-cyan-border)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                                  {note.status === 'approved' ? 'Agent implementation' : 'Previous agent reply'}
                                </span>
                                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                                  {fx.commit ? `${fx.commit.shortSha} · ` : ''}
                                  {formatRelativeTime(fx.addressed_at)}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                                {fx.summary}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Human Follow-up Replies */}
                      {note.replies && note.replies.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {note.replies.map((rep) => (
                            <div
                              key={rep.id}
                              style={{
                                padding: '7px 10px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--bg-panel)',
                                border: '1px solid var(--border-subtle)',
                                borderLeft: '2px solid var(--accent-border)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 3,
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-text)' }}>
                                  Follow-up note
                                </span>
                                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                                  {formatRelativeTime(rep.at)}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                                {rep.text}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Inline Reply Composer */}
                      {isReplying && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2 }}>
                          <textarea
                            rows={2}
                            autoFocus
                            data-testid={`home-feedback-reply-input-${note.id}`}
                            value={replyDraft}
                            onChange={(e) => setReplyDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                void handleSubmitNoteReply(note);
                              } else if (e.key === 'Escape') {
                                setReplyingNoteId(null);
                                setReplyDraft('');
                              }
                            }}
                            placeholder="Write a follow-up note (moves this item back to Open for the agent)…"
                            style={{ width: '100%', fontSize: 12, resize: 'vertical' }}
                          />
                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => {
                                setReplyingNoteId(null);
                                setReplyDraft('');
                              }}
                              style={{ fontSize: 11.5, padding: '4px 9px' }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="primary"
                              data-testid={`home-feedback-reply-submit-${note.id}`}
                              disabled={!replyDraft.trim() || busy}
                              onClick={() => void handleSubmitNoteReply(note)}
                              style={{ fontSize: 11.5, padding: '4px 10px' }}
                            >
                              Reply &amp; Re-open
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Footer Actions */}
                      <div className="review-card-actions">
                        {confirmingRemove ? (
                          <>
                            <button
                              type="button"
                              className="ghost"
                              disabled={busy}
                              onClick={() => setConfirmRemoveNoteId(null)}
                              style={{ fontSize: 11.5, padding: '4px 9px' }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="btn-danger"
                              disabled={busy}
                              onClick={() => void handleRemoveFeedbackNote(note.id)}
                              style={{ fontSize: 11.5, padding: '4px 10px' }}
                            >
                              Confirm remove
                            </button>
                          </>
                        ) : (
                          <>
                            {note.status === 'approved' && (
                              <button
                                type="button"
                                className="ghost"
                                data-testid={`home-feedback-reopen-${note.id}`}
                                disabled={busy}
                                onClick={() =>
                                  void handleNoteStatusChange(note, 'open', 'Re-opened feedback note')
                                }
                                style={{ fontSize: 11.5, padding: '4px 9px' }}
                              >
                                Re-open
                              </button>
                            )}
                            {!isReplying && (
                              <button
                                type="button"
                                className="ghost"
                                data-testid={`home-feedback-reply-btn-${note.id}`}
                                disabled={busy}
                                onClick={() => {
                                  setReplyingNoteId(note.id);
                                  setReplyDraft('');
                                }}
                                style={{ fontSize: 11.5, padding: '4px 9px', color: 'var(--accent-text)' }}
                              >
                                {note.status === 'approved' ? 'Reply & Re-open' : 'Reply'}
                              </button>
                            )}
                            {note.status === 'open' && !isReReview && (
                              <button
                                type="button"
                                className="ghost"
                                disabled={busy}
                                onClick={() =>
                                  void handleNoteStatusChange(
                                    note,
                                    'approved',
                                    'Approved feedback note (kept in history)'
                                  )
                                }
                                style={{ fontSize: 11.5, padding: '4px 9px', color: 'var(--status-approved)' }}
                              >
                                Approve
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn-remove-ghost"
                              disabled={busy}
                              onClick={() => setConfirmRemoveNoteId(note.id)}
                              style={{ fontSize: 11.5, padding: '4px 9px' }}
                            >
                              Remove
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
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
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  Sign off or inspect in context
                </span>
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
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                            <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
                              {item.title}
                            </span>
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
                                setHomeView('feedback');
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

            {/* 3. Changed Files by Workspace & Recent Commits */}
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
                  <span className="section-heading">Changed files by workspace</span>
                  <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {totalFilesModified === 0 ? 'Clean' : `${totalFilesModified} modified`}
                  </span>
                </div>

                {changeGroups.length === 0 ? (
                  <div style={{ padding: '12px 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                    Working tree is clean.
                  </div>
                ) : (
                  <div>
                    {changeGroups.map((group) => (
                      <div
                        key={group.key}
                        className="home-row"
                        style={{ padding: '10px 0', display: 'flex', flexDirection: 'column', gap: 8 }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                            {group.label}{' '}
                            <span className="num" style={{ fontWeight: 400, color: 'var(--text-tertiary)', marginLeft: 4 }}>
                              {group.files.length}
                            </span>
                          </span>
                          {group.tabId && (
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => navigate(group.tabId!)}
                              style={{ height: 24, padding: '0 6px', fontSize: 12 }}
                            >
                              Open
                            </button>
                          )}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {group.files.slice(0, 12).map((f) => (
                            <button
                              key={`${f.status}-${f.path}`}
                              type="button"
                              className="home-file-chip mono"
                              disabled={!f.tabId}
                              onClick={() => f.tabId && navigate(f.tabId, f.targetKey)}
                              title={f.path}
                            >
                              <span
                                style={{
                                  fontWeight: 600,
                                  color: f.status === 'A' || f.status === '??' ? 'var(--status-approved)' : 'var(--accent-text)',
                                }}
                              >
                                {f.status}
                              </span>
                              <span>{f.targetKey || f.path}</span>
                            </button>
                          ))}
                          {group.files.length > 12 && (
                            <span style={{ fontSize: 12, color: 'var(--text-muted)', alignSelf: 'center' }}>
                              +{group.files.length - 12} more
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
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

              <div
                style={{
                  paddingTop: 10,
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <span style={{ color: 'var(--text-tertiary)' }}>Smoke check</span>
                {lastVerify ? (
                  <span
                    className={`pill ${lastVerify.ok ? 'pill-approved' : 'pill-redo'}`}
                    title={lastVerify.summary || lastVerify.command}
                  >
                    {lastVerify.ok
                      ? `Passed${lastVerify.ran_at ? `, ${formatRelativeTime(lastVerify.ran_at)}` : ''}`
                      : `Failed (exit ${lastVerify.exit_code})`}
                  </span>
                ) : (
                  <span style={{ color: 'var(--text-muted)' }}>Not run yet</span>
                )}
              </div>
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
        )}
      </div>
    </div>
  );
};
