import React, { useEffect, useMemo, useState } from 'react';
import { useHotkeys } from '../design/useHotkeys.ts';
import { useProjectOverview } from '../design/useProjectOverview.ts';
import { formatCaptureStatus, formatReviewStatus } from '../shared/reviewLabels.ts';
import { GENERAL_NOTE_CATEGORIES, type InboxItem } from '../shared/reviewQueue.ts';
import type {
  FeedbackCommitRef,
  GeneralFeedbackNote,
  OverviewCommitSummary,
} from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

type NoteStatusFilter = 'all' | 're-review' | 'open' | 'approved';
type NoteOriginFilter = 'all' | 'agent' | 'human';

function captureFileUrl(rel: string): string {
  const encoded = rel
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `/api/files/capture/${encoded}`;
}

function isVideoRel(rel: string): boolean {
  return /\.(mp4|webm|mov)$/i.test(rel);
}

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

function groupBySection(items: InboxItem[]): Array<{ tabId: string; label: string; items: InboxItem[] }> {
  const map = new Map<string, { tabId: string; label: string; items: InboxItem[] }>();
  for (const item of items) {
    const key = `${item.tabId}:${item.sectionLabel}`;
    const group = map.get(key) || { tabId: item.tabId, label: item.sectionLabel, items: [] };
    group.items.push(item);
    map.set(key, group);
  }
  return Array.from(map.values());
}

function resolveTargetKey(item: InboxItem): string | undefined {
  if (item.section === 'capture_reviews' || item.section === 'capture_annotation') {
    return item.captureRel || item.key;
  }
  if (item.section === 'level_pins') {
    const lvl = item.pin?.level || item.key;
    if (lvl && item.pin?.id) return `${lvl}::pin::${item.pin.id}`;
    return lvl;
  }
  if (item.section === 'general_notes') {
    return item.generalNote?.level_id || item.key;
  }
  return item.key || undefined;
}

function isCaptureInboxItem(item: InboxItem): boolean {
  return item.section === 'capture_reviews' || item.section === 'capture_annotation';
}

export const ReviewNotesTab: React.FC<StudioTabContext> = ({
  ledgerApi,
  mcpStatusApi,
  onSelectTab,
  onNavigate,
  navigationTarget,
}) => {
  const [noteFilter, setNoteFilter] = useState<NoteStatusFilter>('all');
  const [originFilter, setOriginFilter] = useState<NoteOriginFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [newNoteCategory, setNewNoteCategory] = useState<string>(GENERAL_NOTE_CATEGORIES[0]);
  const [newNoteDraft, setNewNoteDraft] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [replyingNoteId, setReplyingNoteId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [linkingCommitNoteId, setLinkingCommitNoteId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [highlightedNoteId, setHighlightedNoteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [togglingPlaytest, setTogglingPlaytest] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const [lightboxRel, setLightboxRel] = useState<string | null>(null);
  const [undoEntry, setUndoEntry] = useState<{
    label: string;
    restore: () => Promise<void>;
  } | null>(null);

  const { overview, refresh: refreshOverview } = useProjectOverview({
    ledgerStamp: ledgerApi.ledger.updated_at,
    mcpRequests: mcpStatusApi?.status?.totalRequests,
  });

  useHotkeys(
    {
      Escape: () => {
        if (lightboxRel) setLightboxRel(null);
        else if (confirmRemoveId) setConfirmRemoveId(null);
      },
    },
    Boolean(lightboxRel || confirmRemoveId)
  );

  // Focus a specific note card when deep-linked from Home / Activity / Mini Queue
  useEffect(() => {
    if (!navigationTarget || navigationTarget.tabId !== 'review' || !navigationTarget.key) return;
    const targetId = navigationTarget.key;
    setNoteFilter('all');
    setOriginFilter('all');
    setSearchQuery('');
    setHighlightedNoteId(targetId);
    const timer = window.setTimeout(() => {
      const el = document.querySelector(`[data-testid="review-note-card-${targetId}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
    const clearHighlight = window.setTimeout(() => {
      setHighlightedNoteId((cur) => (cur === targetId ? null : cur));
    }, 2600);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(clearHighlight);
    };
  }, [navigationTarget?.nonce, navigationTarget?.tabId, navigationTarget?.key]);

  const navigate = (tabId: string, targetKey?: string) => {
    if (onNavigate) {
      onNavigate(tabId, targetKey);
    } else {
      onSelectTab(tabId);
    }
  };

  const { ledger, inbox } = ledgerApi;
  const commits = overview?.recentCommits || [];
  const mcpStatus = mcpStatusApi?.status || null;
  const mcpConnected = Boolean(mcpStatus?.connected);
  const mcpClientName = mcpStatus?.lastClient?.name || 'Agent connected';
  const playtestAfterFixes = Boolean(ledger.queue_preferences?.playtest_after_fixes);
  const legacyGeneralText = (ledger.general_feedback || '').trim();

  // Quality gate progress bar math (matching ProjectHomeTab)
  const assetsTotal = overview?.counts.assetsTotal ?? ledgerApi.items.length;
  const assetsApproved =
    overview?.counts.assetsApproved ?? ledgerApi.items.filter((i) => i.status === 'approved').length;
  const reVerifyCount = inbox.counts.reVerify;
  const openAgentCount = inbox.counts.forAgent;
  const gateDenominator = Math.max(
    1,
    assetsTotal + Math.max(0, reVerifyCount + openAgentCount - (assetsTotal - assetsApproved))
  );
  const approvedPct = Math.min(100, Math.round((assetsApproved / gateDenominator) * 100));
  const reVerifyPct = Math.min(100 - approvedPct, Math.round((reVerifyCount / gateDenominator) * 100));
  const openAgentPct = Math.min(100 - approvedPct - reVerifyPct, Math.round((openAgentCount / gateDenominator) * 100));

  const allGeneralNotes = useMemo(
    () => (Array.isArray(ledger.general_notes) ? ledger.general_notes.filter(Boolean) : []),
    [ledger.general_notes]
  );

  const noteCounts = useMemo(
    () => ({
      all: allGeneralNotes.length,
      open: allGeneralNotes.filter((n) => n.status === 'open' && !n.agent_fix?.summary).length,
      reReview: allGeneralNotes.filter(
        (n) => n.status !== 'approved' && (n.status === 're-review' || Boolean(n.agent_fix?.summary))
      ).length,
      approved: allGeneralNotes.filter((n) => n.status === 'approved').length,
      agent: allGeneralNotes.filter((n) => n.source === 'agent').length,
      human: allGeneralNotes.filter((n) => n.source !== 'agent').length,
    }),
    [allGeneralNotes]
  );

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allGeneralNotes.filter((n) => {
      const isReReview = n.status !== 'approved' && (n.status === 're-review' || Boolean(n.agent_fix?.summary));
      if (noteFilter === 'open' && (n.status !== 'open' || isReReview)) return false;
      if (noteFilter === 're-review' && !isReReview) return false;
      if (noteFilter === 'approved' && n.status !== 'approved') return false;
      const isAgent = n.source === 'agent';
      if (originFilter === 'agent' && !isAgent) return false;
      if (originFilter === 'human' && isAgent) return false;
      if (!q) return true;
      const hay = [
        n.category,
        n.note,
        n.agent_fix?.summary || '',
        n.agent_fix?.verification_capture || '',
        ...(n.previous_agent_fixes || []).map(
          (f) => `${f.summary} ${f.commit?.shortSha || ''} ${f.commit?.subject || ''}`
        ),
        ...(n.replies || []).map((r) => r.text),
        n.commit ? `${n.commit.sha} ${n.commit.shortSha} ${n.commit.subject}` : '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [allGeneralNotes, noteFilter, originFilter, searchQuery]);

  const agentGroups = useMemo(() => groupBySection(inbox.forAgent), [inbox.forAgent]);

  const buildUndoRestore = (item: InboxItem): (() => Promise<void>) | null => {
    if (item.section === 'capture_reviews') {
      const prev = ledger.capture_reviews?.[item.key];
      if (!prev) return null;
      const snap = JSON.parse(JSON.stringify(prev));
      return () =>
        ledgerApi.restoreCaptureState({
          rel: item.key,
          whole: {
            status: snap.status,
            tags: snap.tags,
            note: snap.note,
            agent_fix: snap.agent_fix ?? null,
            previous_agent_fixes: snap.previous_agent_fixes || [],
          },
        });
    }
    if (item.section === 'capture_annotation' && item.captureRel && item.annotation) {
      const snap = JSON.parse(JSON.stringify(item.annotation));
      const rel = item.captureRel;
      return () =>
        ledgerApi.restoreCaptureState({
          rel,
          annotationId: snap.id,
          annotation: {
            status: snap.status,
            note: snap.note,
            tags: snap.tags,
            category: snap.category,
            agent_fix: snap.agent_fix ?? null,
            previous_agent_fixes: snap.previous_agent_fixes || [],
          },
        });
    }
    if (item.section === 'general_notes' && item.generalNote) {
      const snap = JSON.parse(JSON.stringify(item.generalNote));
      return async () => {
        await ledgerApi.restoreGeneralNoteState({ id: snap.id, snapshot: snap });
      };
    }
    return null;
  };

  const handleApproveInbox = async (item: InboxItem, archive = false) => {
    const restoreFn = !archive ? buildUndoRestore(item) : null;
    setBusyId(item.uid);
    try {
      await ledgerApi.approveInboxItem(item, archive ? { archive: true } : undefined);
      if (restoreFn) {
        setUndoEntry({
          label: isCaptureInboxItem(item)
            ? `Resolved ${item.taskBadge || item.title}`
            : `Approved ${item.title}`,
          restore: restoreFn,
        });
      }
      await refreshOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleReopenInbox = async (item: InboxItem) => {
    const restoreFn = buildUndoRestore(item);
    setBusyId(item.uid);
    try {
      await ledgerApi.reopenInboxItem(item);
      if (restoreFn) {
        setUndoEntry({
          label: 'Sent back to Agent Queue — previous agent reply preserved',
          restore: restoreFn,
        });
      }
      await refreshOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleDismissInbox = async (item: InboxItem) => {
    setBusyId(item.uid);
    try {
      await ledgerApi.dismissInboxItem(item);
      setConfirmRemoveId((cur) => (cur === item.uid ? null : cur));
      await refreshOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleAddNote = async () => {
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
    setBusyId(note.id);
    const snap: GeneralFeedbackNote = JSON.parse(JSON.stringify(note));
    try {
      await ledgerApi.saveGeneralNote({ id: note.id, status: nextStatus });
      setUndoEntry({
        label,
        restore: async () => {
          await ledgerApi.restoreGeneralNoteState({ id: snap.id, snapshot: snap });
          await refreshOverview();
        },
      });
      await refreshOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitNoteReply = async (note: GeneralFeedbackNote) => {
    const text = replyDraft.trim();
    if (!text) return;
    setBusyId(note.id);
    const snap: GeneralFeedbackNote = JSON.parse(JSON.stringify(note));
    try {
      await ledgerApi.saveGeneralNote({ id: note.id, replyText: text });
      setUndoEntry({
        label: 'Added follow-up reply and re-opened note',
        restore: async () => {
          await ledgerApi.restoreGeneralNoteState({ id: snap.id, snapshot: snap });
          await refreshOverview();
        },
      });
      setReplyingNoteId(null);
      setReplyDraft('');
      await refreshOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleLinkNoteCommit = async (note: GeneralFeedbackNote, commit: FeedbackCommitRef | null) => {
    setBusyId(note.id);
    try {
      await ledgerApi.saveGeneralNote({ id: note.id, commit });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveNote = async (noteId: string) => {
    setBusyId(noteId);
    try {
      await ledgerApi.removeGeneralNote(noteId);
      setConfirmRemoveId((cur) => (cur === noteId ? null : cur));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunUndo = async () => {
    if (!undoEntry) return;
    const fn = undoEntry.restore;
    setUndoEntry(null);
    await fn();
  };

  const handleTogglePlaytest = async () => {
    if (togglingPlaytest) return;
    setTogglingPlaytest(true);
    try {
      await ledgerApi.setQueuePreferences({ playtest_after_fixes: !playtestAfterFixes });
    } finally {
      setTogglingPlaytest(false);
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

  const handleMigrateLegacyGeneral = async () => {
    if (!legacyGeneralText || migratingLegacy) return;
    setMigratingLegacy(true);
    try {
      await ledgerApi.saveGeneralNote({
        scope: 'game',
        category: 'Gameplay',
        note: legacyGeneralText,
        status: 'open',
      });
      await ledgerApi.setGeneralFeedback('');
    } finally {
      setMigratingLegacy(false);
    }
  };

  const renderCaptureThumb = (rel: string, width = 180, height = 104) => (
    <button
      type="button"
      data-testid={`review-verify-thumb-${rel}`}
      onClick={() => setLightboxRel(rel)}
      title={`Inspect verification capture: ${rel}`}
      style={{
        padding: 0,
        border: 'none',
        background: 'transparent',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        width,
        maxWidth: '100%',
        textAlign: 'left',
        flexShrink: 0,
      }}
    >
      <div
        className="img-frame"
        style={{
          position: 'relative',
          width: '100%',
          height,
          background: 'var(--bg-input)',
          overflow: 'hidden',
        }}
      >
        {isVideoRel(rel) ? (
          <video
            src={captureFileUrl(rel)}
            muted
            preload="metadata"
            playsInline
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', pointerEvents: 'none' }}
          />
        ) : (
          <img
            src={captureFileUrl(rel)}
            alt={rel}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        )}
        <span
          className="mono"
          style={{
            position: 'absolute',
            bottom: 5,
            right: 5,
            fontSize: 10,
            padding: '1px 6px',
            borderRadius: 4,
            background: 'rgba(20, 19, 18, 0.84)',
            color: '#f4efe6',
          }}
        >
          Verify shot ↗
        </span>
      </div>
      <span
        className="mono"
        style={{
          fontSize: 10.5,
          color: 'var(--text-tertiary)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          width: '100%',
        }}
      >
        {rel.split('/').pop()}
      </span>
    </button>
  );

  return (
    <div data-testid="review-notes-tab" className="home-scroll">
      <div className="review-desk-inner">
        {/* Header + Controls + Signature Quality Gate Bar */}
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
                Review &amp; Notes
              </h1>
              <span
                className="badge-neutral"
                data-testid="review-mcp-badge"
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

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                role="switch"
                aria-checked={playtestAfterFixes}
                data-testid="review-playtest-toggle"
                className={playtestAfterFixes ? 'active' : ''}
                disabled={togglingPlaytest}
                onClick={() => void handleTogglePlaytest()}
                title="When on, tells the coding agent (via MCP review_get_queue & Copy for Agent) to launch/verify the running build and check runtime logs after finishing fixes."
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: playtestAfterFixes ? 'var(--accent)' : 'var(--status-idle-dot)',
                    flexShrink: 0,
                  }}
                />
                <span>Playtest after fixes{playtestAfterFixes ? ': On' : ''}</span>
              </button>
              <button
                type="button"
                data-testid="review-copy-prompt-btn"
                className={openAgentCount > 0 ? 'primary' : ''}
                onClick={() => void handleCopyForAgent()}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                {copiedPrompt ? 'Copied prompt' : 'Copy for Agent'}
              </button>
            </div>
          </div>

          {/* Two-Bucket Human Quality Gate */}
          <div data-testid="review-quality-gate" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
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
              {approvedPct > 0 && <div style={{ width: `${approvedPct}%`, background: 'var(--status-approved)' }} />}
              {reVerifyPct > 0 && <div style={{ width: `${reVerifyPct}%`, background: 'var(--accent-cyan)' }} />}
              {openAgentPct > 0 && <div style={{ width: `${openAgentPct}%`, background: 'var(--accent)' }} />}
            </div>
          </div>
        </header>

        {/* Sticky Inline Undo Bar (always visible even when scrolled down) */}
        {undoEntry && (
          <div
            data-testid="review-undo-bar"
            style={{
              position: 'sticky',
              top: 8,
              zIndex: 20,
              padding: '8px 12px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-popover)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{undoEntry.label}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                data-testid="review-undo-btn"
                onClick={() => void handleRunUndo()}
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
                onClick={() => setUndoEntry(null)}
                style={{ fontSize: 11, padding: '2px 5px', color: 'var(--text-muted)' }}
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* Option A: Unified Director's Desk (Left: Actionable Queue · Right: Persistent Notes & Delivery Log) */}
        <div className="review-desk-grid">
          {/* LEFT COLUMN: ACTIONABLE QUEUE */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 28, minWidth: 0 }}>
            {/* 1. Ready to Verify */}
            <section data-testid="review-reverify-section" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="section-heading">Ready to verify</span>
                  <span className={`pill ${reVerifyCount > 0 ? 'pill-re-review' : 'pill-approved'} num`}>
                    {reVerifyCount}
                  </span>
                </div>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  Agent deliveries &amp; fixes awaiting sign-off
                </span>
              </div>

              {inbox.reVerify.length === 0 ? (
                <div
                  style={{
                    padding: '16px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    <strong style={{ color: 'var(--status-approved)', fontWeight: 600 }}>All caught up.</strong>{' '}
                    No agent deliveries or fixes waiting for sign-off.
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
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {inbox.reVerify.map((item) => {
                    const busy = busyId === item.uid;
                    const isAgentDelivery = item.generalNote?.source === 'agent';
                    const verifyRel = item.agentFix?.verification_capture;
                    const commitRef = item.agentFix?.commit || item.generalNote?.commit;
                    const isCapture = isCaptureInboxItem(item);
                    const targetKey = resolveTargetKey(item);

                    return (
                      <article
                        key={item.uid}
                        data-testid={`review-reverify-item-${item.uid}`}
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
                        {/* Meta row */}
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            {isAgentDelivery ? (
                              <span className="pill pill-re-review">Agent delivery</span>
                            ) : (
                              <span className="badge-neutral">{item.sectionLabel}</span>
                            )}
                            {item.taskBadge && <span className="badge-neutral">{item.taskBadge}</span>}
                            {commitRef && (
                              <span
                                className="badge-neutral mono"
                                title={`${commitRef.sha}${commitRef.subject ? ` — ${commitRef.subject}` : ''}`}
                              >
                                {commitRef.shortSha}
                              </span>
                            )}
                          </div>
                          {item.agentFix?.addressed_at && (
                            <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                              {formatRelativeTime(item.agentFix.addressed_at)}
                            </span>
                          )}
                        </div>

                        {/* Body (+ optional verification capture thumbnail) */}
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'flex-start',
                            gap: 14,
                          }}
                        >
                          <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div
                              className={item.isPathTitle ? 'mono' : ''}
                              title={item.title}
                              style={{
                                fontSize: 13,
                                fontWeight: 600,
                                color: 'var(--text-primary)',
                                lineHeight: 1.4,
                                ...(item.isPathTitle
                                  ? {
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }
                                  : { wordBreak: 'break-word' as const }),
                              }}
                            >
                              {item.title}
                            </div>
                            {!isAgentDelivery && item.note && (
                              <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                                {item.note}
                              </div>
                            )}
                            <div
                              style={{
                                padding: '8px 10px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--accent-cyan-soft)',
                                border: '1px solid var(--accent-cyan-border)',
                                fontSize: 12,
                                color: 'var(--text-primary)',
                                lineHeight: 1.5,
                              }}
                            >
                              <strong style={{ color: 'var(--accent-cyan)', fontSize: 11.5 }}>
                                {isAgentDelivery ? 'Agent summary: ' : 'Agent fix: '}
                              </strong>
                              {item.agentFix?.summary ||
                                'File changed since last approval — ready for re-verification.'}
                            </div>
                          </div>

                          {verifyRel && renderCaptureThumb(verifyRel, 188, 108)}
                        </div>

                        {/* Actions */}
                        <div className="review-card-actions" style={{ justifyContent: 'space-between' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            {item.section === 'general_notes' && item.generalNote ? (
                              <button
                                type="button"
                                className="ghost"
                                disabled={busy}
                                onClick={() => {
                                  const nid = item.generalNote!.id;
                                  setNoteFilter('all');
                                  setOriginFilter('all');
                                  setReplyingNoteId(nid);
                                  setReplyDraft('');
                                  setHighlightedNoteId(nid);
                                  window.setTimeout(() => {
                                    document
                                      .querySelector(`[data-testid="review-note-card-${nid}"]`)
                                      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                  }, 40);
                                }}
                                style={{ fontSize: 11.5, padding: '4px 8px' }}
                              >
                                Reply &amp; iterate
                              </button>
                            ) : item.tabId && item.tabId !== 'general' ? (
                              <button
                                type="button"
                                className="ghost"
                                disabled={busy}
                                onClick={() => navigate(item.tabId, targetKey)}
                                style={{ fontSize: 11.5, padding: '4px 8px' }}
                              >
                                Inspect in {item.sectionLabel} →
                              </button>
                            ) : null}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <button
                              type="button"
                              className="ghost"
                              disabled={busy}
                              onClick={() => void handleReopenInbox(item)}
                              style={{ fontSize: 11.5, padding: '4px 9px', color: 'var(--accent-text)' }}
                            >
                              Send back
                            </button>
                            {isCapture ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleApproveInbox(item, false)}
                                  style={{ fontSize: 11.5, padding: '4px 9px' }}
                                >
                                  Resolve
                                </button>
                                <button
                                  type="button"
                                  className="btn-approve"
                                  disabled={busy}
                                  onClick={() => void handleApproveInbox(item, true)}
                                  style={{ fontSize: 11.5, padding: '4px 10px' }}
                                >
                                  Resolve &amp; Archive
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="btn-approve"
                                disabled={busy}
                                onClick={() => void handleApproveInbox(item, false)}
                                style={{ fontSize: 11.5, padding: '4px 10px' }}
                              >
                                Approve
                              </button>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 2. Open for Agent */}
            <section data-testid="review-agent-section" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="section-heading">Open for agent</span>
                  <span className={`pill ${openAgentCount > 0 ? 'pill-edit' : 'pill-approved'} num`}>
                    {openAgentCount}
                  </span>
                </div>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  Across Assets, Captures, Tuning, World &amp; Notes
                </span>
              </div>

              {legacyGeneralText && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      Legacy general feedback note
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                      {legacyGeneralText}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={migratingLegacy}
                    onClick={() => void handleMigrateLegacyGeneral()}
                    style={{ fontSize: 11.5, padding: '4px 9px' }}
                  >
                    {migratingLegacy ? 'Converting…' : 'Convert to Note'}
                  </button>
                </div>
              )}

              {inbox.forAgent.length === 0 ? (
                <div style={{ padding: '10px 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                  Agent queue is clear — add a note on the right or annotate a capture/asset to queue work.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {agentGroups.map((group) => (
                    <div key={`${group.tabId}:${group.label}`} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span className="section-heading num">
                          {group.label} ({group.items.length})
                        </span>
                        {group.tabId && group.tabId !== 'general' && (
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => navigate(group.tabId)}
                            style={{ fontSize: 11, padding: '2px 7px' }}
                          >
                            Open tab →
                          </button>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {group.items.map((item) => {
                          const busy = busyId === item.uid;
                          const confirmingRemove = confirmRemoveId === item.uid;
                          const isCapture = isCaptureInboxItem(item);
                          const statusLabel = isCapture
                            ? formatCaptureStatus(item.status)
                            : formatReviewStatus(item.status);
                          const pillCls =
                            item.status === 'redo' ? 'pill-redo' : 'pill-edit';
                          const targetKey = resolveTargetKey(item);

                          return (
                            <article
                              key={item.uid}
                              data-testid={`review-agent-item-${item.uid}`}
                              style={{
                                padding: 12,
                                borderRadius: 'var(--radius-md)',
                                background: 'var(--bg-elevated)',
                                boxShadow: 'var(--shadow-card)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 6,
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                }}
                              >
                                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                  <span
                                    className={item.isPathTitle ? 'mono' : ''}
                                    style={{
                                      fontSize: 12.5,
                                      fontWeight: 600,
                                      color: 'var(--text-primary)',
                                      wordBreak: 'break-word',
                                    }}
                                  >
                                    {item.title}
                                  </span>
                                  {item.taskBadge && <span className="badge-neutral">{item.taskBadge}</span>}
                                  <span className={`pill ${pillCls}`}>{statusLabel}</span>
                                </div>
                              </div>

                              {item.note && (
                                <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                                  {item.note}
                                </div>
                              )}

                              <div className="review-card-actions">
                                {confirmingRemove ? (
                                  <>
                                    <button
                                      type="button"
                                      className="ghost"
                                      disabled={busy}
                                      onClick={() => setConfirmRemoveId(null)}
                                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-danger"
                                      disabled={busy}
                                      onClick={() => void handleDismissInbox(item)}
                                      style={{ fontSize: 11.5, padding: '3px 9px' }}
                                    >
                                      Confirm remove
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {item.tabId && item.tabId !== 'general' && (
                                      <button
                                        type="button"
                                        className="ghost"
                                        disabled={busy}
                                        onClick={() => navigate(item.tabId, targetKey)}
                                        style={{ fontSize: 11.5, padding: '3px 8px' }}
                                      >
                                        Inspect →
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn-remove-ghost"
                                      disabled={busy}
                                      onClick={() => setConfirmRemoveId(item.uid)}
                                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                                    >
                                      Remove
                                    </button>
                                  </>
                                )}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* RIGHT COLUMN: PERSISTENT NOTES & DELIVERY LOG */}
          <aside className="review-desk-log" data-testid="review-notes-log">
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <span className="section-heading">Notes &amp; delivery log</span>
              <span className="num" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                {filteredNotes.length} of {noteCounts.all}
              </span>
            </div>

            {/* Quick-Add Note Composer */}
            <div
              data-testid="review-note-composer"
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="section-heading">Add note for agent</span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Permanent history &amp; commits</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <input
                  type="text"
                  data-testid="review-note-input"
                  value={newNoteDraft}
                  onChange={(e) => setNewNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleAddNote();
                    }
                  }}
                  placeholder="Describe a visual tweak, gameplay change, or follow-up…"
                  style={{ width: '100%', fontSize: 12, padding: '6px 9px' }}
                />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <select
                    data-testid="review-note-category"
                    aria-label="General note category"
                    value={newNoteCategory}
                    onChange={(e) => setNewNoteCategory(e.target.value)}
                    style={{ width: 124, flexShrink: 0, fontSize: 12, padding: '4px 24px 4px 8px' }}
                  >
                    {GENERAL_NOTE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="review-note-add-btn"
                    className="primary"
                    disabled={!newNoteDraft.trim() || addingNote}
                    onClick={() => void handleAddNote()}
                    style={{ height: 28, padding: '0 12px', fontSize: 12, flexShrink: 0 }}
                  >
                    {addingNote ? 'Adding…' : 'Add note'}
                  </button>
                </div>
              </div>
            </div>

            {/* Filter & Search Controls */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <div className="seg-track" role="tablist" aria-label="Filter notes by status">
                  {(
                    [
                      ['all', `All (${noteCounts.all})`],
                      ['re-review', `Verify (${noteCounts.reReview})`],
                      ['open', `Open (${noteCounts.open})`],
                      ['approved', `Approved (${noteCounts.approved})`],
                    ] as Array<[NoteStatusFilter, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      data-testid={`review-notes-filter-${id}`}
                      aria-selected={noteFilter === id}
                      className="seg-btn"
                      data-active={noteFilter === id ? 'true' : 'false'}
                      onClick={() => setNoteFilter(id)}
                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="seg-track" role="tablist" aria-label="Filter notes by origin">
                  {(
                    [
                      ['all', 'Any'],
                      ['agent', `Agent (${noteCounts.agent})`],
                      ['human', `You (${noteCounts.human})`],
                    ] as Array<[NoteOriginFilter, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      data-testid={`review-notes-origin-${id}`}
                      aria-selected={originFilter === id}
                      className="seg-btn"
                      data-active={originFilter === id ? 'true' : 'false'}
                      onClick={() => setOriginFilter(id)}
                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <input
                type="search"
                data-testid="review-notes-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notes, agent summaries, or commits…"
                style={{ width: '100%', fontSize: 12, padding: '5px 9px' }}
              />
            </div>

            {/* Persistent Note & Delivery Cards */}
            {filteredNotes.length === 0 ? (
              <div
                style={{
                  padding: '20px 14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px dashed var(--border-strong)',
                  fontSize: 12,
                  color: 'var(--text-tertiary)',
                  lineHeight: 1.5,
                }}
              >
                {allGeneralNotes.length === 0
                  ? 'No notes or agent deliveries yet. Add a note above or let your coding agent log deliveries via MCP.'
                  : 'No notes match the current filter.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {filteredNotes.map((note) => {
                  const isReReview =
                    note.status !== 'approved' && (note.status === 're-review' || Boolean(note.agent_fix?.summary));
                  const isAgentOrigin = note.source === 'agent';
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
                  const busy = busyId === note.id;
                  const confirmingRemove = confirmRemoveId === note.id;
                  const isReplying = replyingNoteId === note.id;
                  const isHighlighted = highlightedNoteId === note.id;

                  return (
                    <article
                      key={note.id}
                      data-testid={`review-note-card-${note.id}`}
                      style={{
                        padding: 13,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-elevated)',
                        boxShadow: isHighlighted
                          ? '0 0 0 1.5px var(--accent-cyan), var(--shadow-card)'
                          : 'var(--shadow-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 9,
                      }}
                    >
                      {/* Header: Origin, Category, Status, Commit Link, Time */}
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, minWidth: 0 }}>
                          {isAgentOrigin ? (
                            <span className="pill pill-re-review" title="Logged proactively by coding agent via MCP">
                              Agent delivery
                            </span>
                          ) : (
                            <span className="badge-neutral">Your note</span>
                          )}
                          <span className="badge-neutral">{note.category || 'Gameplay'}</span>
                          <span className={`pill ${statusPillClass}`}>{statusLabel}</span>
                          {note.scope === 'level' && note.level_id && (
                            <span className="badge-neutral mono">{note.level_id}</span>
                          )}
                          {note.commit ? (
                            <span
                              data-testid={`review-note-commit-${note.id}`}
                              className="badge-neutral mono"
                              title={`${note.commit.sha}${note.commit.subject ? ` — ${note.commit.subject}` : ''}`}
                              style={{ maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis' }}
                            >
                              <span>{note.commit.shortSha}</span>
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
                                  disabled={busy}
                                  onClick={() => void handleLinkNoteCommit(note, suggestedCommit)}
                                  title={`Pin commit ${suggestedCommit.shortSha}: ${suggestedCommit.subject}`}
                                  style={{
                                    fontSize: 10.5,
                                    padding: '2px 6px',
                                    border: '1px solid var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  <span className="mono">{suggestedCommit.shortSha}</span> · Pin
                                </button>
                              )}
                              {commits.length > 0 &&
                                (linkingCommitNoteId === note.id ? (
                                  <select
                                    autoFocus
                                    aria-label="Link git commit"
                                    disabled={busy}
                                    value=""
                                    onBlur={() => setLinkingCommitNoteId(null)}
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
                                    style={{ fontSize: 11, padding: '2px 22px 2px 6px', maxWidth: 190 }}
                                  >
                                    <option value="">Choose commit…</option>
                                    {commits.map((c) => (
                                      <option key={c.sha} value={c.sha}>
                                        {c.shortSha} — {c.subject.slice(0, 40)}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <button
                                    type="button"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => setLinkingCommitNoteId(note.id)}
                                    style={{ fontSize: 10.5, padding: '2px 5px', color: 'var(--text-muted)' }}
                                  >
                                    + Commit
                                  </button>
                                ))}
                            </>
                          ) : null}
                        </div>

                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                          {note.status === 'approved' && note.approved_at
                            ? `Approved ${formatRelativeTime(note.approved_at)}`
                            : formatRelativeTime(note.created_at || note.updated_at)}
                        </span>
                      </div>

                      {/* Note headline / request */}
                      <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-primary)', lineHeight: 1.45 }}>
                        {note.note}
                      </div>

                      {/* Active Ready-to-Verify Agent Fix */}
                      {isReReview && note.agent_fix?.summary && (
                        <div
                          style={{
                            padding: '8px 10px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--accent-cyan-soft)',
                            border: '1px solid var(--accent-cyan-border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          <div style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.45 }}>
                            <strong style={{ color: 'var(--accent-cyan)', fontSize: 11.5 }}>
                              {isAgentOrigin ? 'Delivery summary: ' : 'Agent fix: '}
                            </strong>
                            {note.agent_fix.summary}
                          </div>
                          {note.agent_fix.verification_capture &&
                            renderCaptureThumb(note.agent_fix.verification_capture, 160, 92)}
                        </div>
                      )}

                      {/* Preserved Historical Agent Implementations */}
                      {note.previous_agent_fixes && note.previous_agent_fixes.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {note.previous_agent_fixes.map((fx, idx) => (
                            <div
                              key={`${fx.addressed_at}-${idx}`}
                              data-testid={`review-note-prev-fix-${note.id}-${idx}`}
                              style={{
                                padding: '7px 9px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--bg-input)',
                                border: '1px solid var(--border-subtle)',
                                borderLeft: '2px solid var(--accent-cyan-border)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 5,
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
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
                              {fx.verification_capture &&
                                renderCaptureThumb(fx.verification_capture, 148, 84)}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Follow-up Replies */}
                      {note.replies && note.replies.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {note.replies.map((rep) => (
                            <div
                              key={rep.id}
                              style={{
                                padding: '7px 9px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--bg-panel)',
                                border: '1px solid var(--border-subtle)',
                                borderLeft: '2px solid var(--accent-border)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 3,
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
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
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <textarea
                            rows={2}
                            autoFocus
                            data-testid={`review-note-reply-input-${note.id}`}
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
                              style={{ fontSize: 11.5, padding: '3px 8px' }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="primary"
                              data-testid={`review-note-reply-submit-${note.id}`}
                              disabled={!replyDraft.trim() || busy}
                              onClick={() => void handleSubmitNoteReply(note)}
                              style={{ fontSize: 11.5, padding: '3px 9px' }}
                            >
                              Reply &amp; Re-open
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Card Footer Actions */}
                      <div className="review-card-actions">
                        {confirmingRemove ? (
                          <>
                            <button
                              type="button"
                              className="ghost"
                              disabled={busy}
                              onClick={() => setConfirmRemoveId(null)}
                              style={{ fontSize: 11.5, padding: '3px 8px' }}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="btn-danger"
                              disabled={busy}
                              onClick={() => void handleRemoveNote(note.id)}
                              style={{ fontSize: 11.5, padding: '3px 9px' }}
                            >
                              Confirm remove
                            </button>
                          </>
                        ) : (
                          <>
                            {isReReview && (
                              <>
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
                                      'Approved note (kept in delivery log)'
                                    )
                                  }
                                  style={{ fontSize: 11.5, padding: '3px 9px' }}
                                >
                                  Approve
                                </button>
                              </>
                            )}
                            {note.status === 'approved' && (
                              <button
                                type="button"
                                className="ghost"
                                data-testid={`review-note-reopen-${note.id}`}
                                disabled={busy}
                                onClick={() =>
                                  void handleNoteStatusChange(note, 'open', 'Re-opened historical note for agent')
                                }
                                style={{ fontSize: 11.5, padding: '3px 8px' }}
                              >
                                Re-open
                              </button>
                            )}
                            {!isReplying && (
                              <button
                                type="button"
                                className="ghost"
                                data-testid={`review-note-reply-btn-${note.id}`}
                                disabled={busy}
                                onClick={() => {
                                  setReplyingNoteId(note.id);
                                  setReplyDraft('');
                                }}
                                style={{ fontSize: 11.5, padding: '3px 8px', color: 'var(--accent-text)' }}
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
                                    'Approved note (kept in delivery log)'
                                  )
                                }
                                style={{ fontSize: 11.5, padding: '3px 8px', color: 'var(--status-approved)' }}
                              >
                                Approve
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn-remove-ghost"
                              disabled={busy}
                              onClick={() => setConfirmRemoveId(note.id)}
                              style={{ fontSize: 11.5, padding: '3px 8px' }}
                            >
                              Remove
                            </button>
                          </>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </aside>
        </div>
      </div>

      {/* Verification Capture Lightbox */}
      {lightboxRel && (
        <div
          data-testid="review-capture-lightbox"
          onClick={() => setLightboxRel(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 95,
            background: 'var(--backdrop-scrim)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Verification capture preview"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(920px, 94vw)',
              maxHeight: '90vh',
              background: 'var(--bg-elevated)',
              borderRadius: 'var(--radius-lg)',
              boxShadow: 'var(--shadow-modal)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                padding: '12px 16px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {lightboxRel}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => {
                    const rel = lightboxRel;
                    setLightboxRel(null);
                    navigate('captures', rel);
                  }}
                  style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                >
                  Open in Captures →
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setLightboxRel(null)}
                  style={{ height: 28, padding: '0 8px', fontSize: 12 }}
                >
                  Close
                </button>
              </div>
            </div>
            <div
              style={{
                padding: 16,
                background: 'var(--bg-input)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'auto',
              }}
            >
              {isVideoRel(lightboxRel) ? (
                <video
                  src={captureFileUrl(lightboxRel)}
                  controls
                  autoPlay
                  muted
                  style={{ maxWidth: '100%', maxHeight: '74vh', borderRadius: 'var(--radius-sm)' }}
                />
              ) : (
                <img
                  src={captureFileUrl(lightboxRel)}
                  alt={lightboxRel}
                  style={{ maxWidth: '100%', maxHeight: '74vh', objectFit: 'contain', borderRadius: 'var(--radius-sm)' }}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
