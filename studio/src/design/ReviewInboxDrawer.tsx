import React, { useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../shared/clipboard.ts';
import { formatCaptureStatus, formatReviewStatus } from '../shared/reviewLabels.ts';
import { GENERAL_NOTE_CATEGORIES, type InboxItem } from '../shared/reviewQueue.ts';
import type { CommandResult, FeedbackIntent, ReviewReply } from '../shared/types.ts';
import { DebouncedLedgerTextarea } from './DebouncedLedgerTextarea.tsx';
import { Disclosure } from './Disclosure.tsx';
import {
  FeedbackIntentBadge,
  FeedbackIntentToggle,
} from './FeedbackIntentToggle.tsx';
import { MiseMascot } from './MiseMascot.tsx';
import {
  ReviewInlineReplyComposer,
  ReviewReplyThread,
} from './ReviewReplyComponents.tsx';
import { useHotkeys } from './useHotkeys.ts';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { ReviewLedgerApi } from './useReviewLedger.ts';

export interface ReviewInboxDrawerProps {
  open: boolean;
  onClose: () => void;
  ledgerApi: ReviewLedgerApi;
  mcpStatusApi?: McpStatusApi;
  onJumpToTab: (tabId: string) => void;
  onNavigate?: (tabId: string, key?: string) => void;
  onOpenFullReview?: () => void;
  onRunAction?: (action: string, params?: Record<string, unknown>) => Promise<CommandResult>;
  runningAction?: string | null;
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
    const rel = item.captureRel || item.key;
    if (rel && item.annotation?.id) return `${rel}::ann::${item.annotation.id}`;
    return rel;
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

function canInspectItem(item: InboxItem): boolean {
  return Boolean(item.tabId);
}

function isCaptureInboxItem(item: InboxItem): boolean {
  return item.section === 'capture_reviews' || item.section === 'capture_annotation';
}

const COLLAPSED_GROUPS_STORAGE_KEY = 'mise-maker:review-queue-collapsed-groups';

function readCollapsedGroups(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_GROUPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const next: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (v === true) next[k] = true;
      }
      return next;
    }
  } catch {
    // ignore storage restrictions
  }
  return {};
}

interface QueueCategorySectionProps {
  column: 'reverify' | 'agent';
  group: { tabId: string; label: string; items: InboxItem[] };
  collapsed: boolean;
  onToggle: () => void;
  onOpenTab: (tabId: string) => void;
  children: React.ReactNode;
}

const QueueCategorySection: React.FC<QueueCategorySectionProps> = ({
  column,
  group,
  collapsed,
  onToggle,
  onOpenTab,
  children,
}) => {
  const [renderBody, setRenderBody] = useState(!collapsed);
  const [visualCollapsed, setVisualCollapsed] = useState(collapsed);
  const isFirstRenderRef = useRef(true);

  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    if (!collapsed) {
      setRenderBody(true);
      setVisualCollapsed(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisualCollapsed(false);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }
    setVisualCollapsed(true);
    const timer = window.setTimeout(() => {
      setRenderBody(false);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [collapsed]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="queue-category-header" data-collapsed={collapsed ? 'true' : 'false'}>
        <button
          type="button"
          className="ghost"
          data-testid={`inbox-category-toggle-${column}-${group.tabId}`}
          aria-expanded={!collapsed}
          onClick={onToggle}
          title={collapsed ? `Expand ${group.label}` : `Collapse ${group.label}`}
          style={{
            flex: 1,
            minWidth: 0,
            justifyContent: 'flex-start',
            padding: '2px 4px',
            marginLeft: -4,
            gap: 6,
            textAlign: 'left',
          }}
        >
          <span
            aria-hidden="true"
            className="queue-category-chevron"
            data-collapsed={collapsed ? 'true' : 'false'}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path
                d="M2.25 3.5L5 6.5L7.75 3.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span
            className="section-heading num"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {group.label} ({group.items.length})
          </span>
        </button>
        {group.tabId && group.tabId !== 'general' && (
          <button
            type="button"
            className="ghost"
            style={{ fontSize: 11, padding: '2px 7px', flexShrink: 0 }}
            onClick={() => onOpenTab(group.tabId)}
          >
            Open Tab
          </button>
        )}
      </div>
      {renderBody && (
        <div
          className="queue-category-collapse"
          data-collapsed={visualCollapsed ? 'true' : 'false'}
          onTransitionEnd={(e) => {
            if (e.target === e.currentTarget && e.propertyName === 'grid-template-rows' && collapsed) {
              setRenderBody(false);
            }
          }}
        >
          <div className="queue-category-collapse-inner">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 2 }}>{children}</div>
          </div>
        </div>
      )}
    </div>
  );
};

export const ReviewInboxDrawer: React.FC<ReviewInboxDrawerProps> = ({
  open,
  onClose,
  ledgerApi,
  mcpStatusApi,
  onJumpToTab,
  onNavigate,
  onOpenFullReview,
}) => {
  const [copied, setCopied] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [replyingUid, setReplyingUid] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [confirmApproveDraftUid, setConfirmApproveDraftUid] = useState<string | null>(null);
  const [deletingReplyId, setDeletingReplyId] = useState<string | null>(null);
  const [confirmRemoveUid, setConfirmRemoveUid] = useState<string | null>(null);
  const [noteCategory, setNoteCategory] = useState<string>(GENERAL_NOTE_CATEGORIES[0]);
  const [noteIntent, setNoteIntent] = useState<FeedbackIntent>('implement');
  const [noteDraft, setNoteDraft] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [togglingPlaytest, setTogglingPlaytest] = useState(false);
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(readCollapsedGroups);
  const [undoEntry, setUndoEntry] = useState<{
    label: string;
    restore: () => Promise<void>;
  } | null>(null);
  const { ledger, inbox } = ledgerApi;

  const toggleGroupCollapsed = (groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev };
      if (next[groupKey]) {
        delete next[groupKey];
      } else {
        next[groupKey] = true;
      }
      try {
        window.localStorage.setItem(COLLAPSED_GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  useHotkeys(
    {
      Escape: () => {
        if (replyingUid) {
          setReplyingUid(null);
          setReplyDraft('');
        } else if (confirmRemoveUid) {
          setConfirmRemoveUid(null);
        } else {
          onClose();
        }
      },
    },
    open
  );
  if (!open) return null;

  const jumpTo = (tabId: string, targetKey?: string) => {
    const resolvedTab = tabId === 'general' ? 'review' : tabId;
    if (onNavigate) {
      onNavigate(resolvedTab, targetKey);
    } else {
      onJumpToTab(resolvedTab);
    }
    onClose();
  };

  const handleOpenFull = () => {
    if (onOpenFullReview) {
      onOpenFullReview();
    } else {
      jumpTo('review');
    }
  };

  const playtestAfterFixes = Boolean(ledger.queue_preferences?.playtest_after_fixes);
  const handleTogglePlaytest = async () => {
    if (togglingPlaytest) return;
    setTogglingPlaytest(true);
    try {
      await ledgerApi.setQueuePreferences({ playtest_after_fixes: !playtestAfterFixes });
    } finally {
      setTogglingPlaytest(false);
    }
  };

  const handleCopy = async () => {
    const md = ledgerApi.buildReviewPromptMarkdown();
    await copyToClipboard(md);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const buildUndoRestore = (item: InboxItem): (() => Promise<void>) | null => {
    if (item.section === 'capture_reviews') {
      const prev = ledger.capture_reviews?.[item.key];
      if (!prev) return null;
      const snap = {
        ...prev,
        tags: [...(prev.tags || [])],
        ...(prev.agent_fix ? { agent_fix: { ...prev.agent_fix } } : {}),
        ...(prev.previous_agent_fixes?.length
          ? { previous_agent_fixes: prev.previous_agent_fixes.map((f) => ({ ...f })) }
          : {}),
      };
      return () =>
        ledgerApi.restoreCaptureState({
          rel: item.key,
          whole: {
            status: snap.status,
            tags: snap.tags,
            note: snap.note,
            agent_fix: snap.agent_fix ?? null,
            previous_agent_fixes: snap.previous_agent_fixes || [],
            replies: snap.replies || [],
          },
        });
    }
    if (item.section === 'capture_annotation' && item.captureRel && item.annotation) {
      const snap = {
        ...item.annotation,
        tags: [...(item.annotation.tags || [])],
        ...(item.annotation.agent_fix ? { agent_fix: { ...item.annotation.agent_fix } } : {}),
        ...(item.annotation.previous_agent_fixes?.length
          ? { previous_agent_fixes: item.annotation.previous_agent_fixes.map((f) => ({ ...f })) }
          : {}),
        ...(item.annotation.replies?.length
          ? { replies: item.annotation.replies.map((r) => ({ ...r })) }
          : {}),
      };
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
            replies: snap.replies || [],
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

  const handleApprove = async (item: InboxItem) => {
    const baseRestoreFn = buildUndoRestore(item);
    setConfirmApproveDraftUid((cur) => (cur === item.uid ? null : cur));
    setBusyUid(item.uid);
    try {
      const res = await ledgerApi.approveInboxItem(item);
      if (replyingUid === item.uid) {
        setReplyingUid(null);
        setReplyDraft('');
      }
      if (baseRestoreFn) {
        const restoreFn =
          res.autoArchived && res.archivedRel
            ? async () => {
                await ledgerApi.archiveCapture(res.archivedRel!, false);
                await baseRestoreFn();
              }
            : baseRestoreFn;
        setUndoEntry({
          label: isCaptureInboxItem(item)
            ? res.autoArchived
              ? `Resolved ${item.taskBadge || item.title} — capture archived`
              : `Resolved ${item.taskBadge || item.title}`
            : `Approved ${item.title}`,
          restore: restoreFn,
        });
      }
    } finally {
      setBusyUid(null);
    }
  };

  const handleReopen = async (item: InboxItem) => {
    const restoreFn = buildUndoRestore(item);
    setBusyUid(item.uid);
    try {
      await ledgerApi.reopenInboxItem(item);
      if (replyingUid === item.uid) {
        setReplyingUid(null);
        setReplyDraft('');
      }
      if (restoreFn) {
        setUndoEntry({
          label: `Sent back to Agent Queue — previous agent reply preserved`,
          restore: restoreFn,
        });
      }
    } finally {
      setBusyUid(null);
    }
  };

  const handleSubmitReply = async (item: InboxItem, reopen: boolean) => {
    const text = replyDraft.trim();
    if (!text) return;
    setBusyUid(item.uid);
    try {
      const res = await ledgerApi.replyToInboxItem(item, text, { reopen });
      if (!res) return;
      setReplyingUid(null);
      setReplyDraft('');
      setUndoEntry({
        label: reopen
          ? 'Replied & sent back to Agent Queue'
          : 'Added comment to Agent Queue item',
        restore: async () => {
          await ledgerApi.deleteInboxItemReply(item, res.reply.id, {
            restoreReReview: reopen,
            previousStatus: res.previousStatus,
          });
        },
      });
    } finally {
      setBusyUid(null);
    }
  };

  const handleDeleteReply = async (item: InboxItem, reply: ReviewReply) => {
    setDeletingReplyId(reply.id);
    try {
      const removed = await ledgerApi.deleteInboxItemReply(item, reply.id);
      if (!removed) return;
      setUndoEntry({
        label: 'Deleted comment',
        restore: async () => {
          await ledgerApi.replyToInboxItem(item, removed.text, {
            reopen: false,
            replyId: removed.id,
            at: removed.at,
            author: removed.author,
          });
        },
      });
    } finally {
      setDeletingReplyId(null);
    }
  };

  const handleRunUndo = async () => {
    if (!undoEntry) return;
    const fn = undoEntry.restore;
    setUndoEntry(null);
    await fn();
  };

  const handleDismiss = async (item: InboxItem) => {
    setBusyUid(item.uid);
    try {
      await ledgerApi.dismissInboxItem(item);
      setConfirmRemoveUid((cur) => (cur === item.uid ? null : cur));
    } finally {
      setBusyUid(null);
    }
  };

  const handleAddGeneralNote = async () => {
    const text = noteDraft.trim();
    if (!text || addingNote) return;
    setAddingNote(true);
    try {
      const created = await ledgerApi.saveGeneralNote({
        scope: 'game',
        category: noteCategory,
        note: text,
        intent: noteIntent,
        status: 'open',
      });
      if (created) {
        setNoteDraft('');
        setNoteIntent('implement');
      }
    } finally {
      setAddingNote(false);
    }
  };

  const handleMigrateLegacyGeneral = async () => {
    const legacy = (ledger.general_feedback || '').trim();
    if (!legacy || migratingLegacy) return;
    setMigratingLegacy(true);
    try {
      await ledgerApi.saveGeneralNote({
        scope: 'game',
        category: 'Gameplay',
        note: legacy,
        status: 'open',
      });
      await ledgerApi.setGeneralFeedback('');
    } finally {
      setMigratingLegacy(false);
    }
  };

  const reVerifyGroups = groupBySection(inbox.reVerify);
  const agentGroups = groupBySection(inbox.forAgent);
  const mcpConnected = Boolean(mcpStatusApi?.status?.connected);
  const mcpClientName = mcpStatusApi?.status?.lastClient?.name || 'MCP connected';
  const legacyGeneralText = (ledger.general_feedback || '').trim();

  return (
    <div
      data-testid="review-inbox-drawer"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 85,
        background: 'var(--backdrop-scrim)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Human to Agent Review Queue"
        className="drawer-surface"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 820,
          maxWidth: '96vw',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Dual-Column Review Queue Drawer Header */}
        <div
          style={{
            padding: '12px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <MiseMascot mood={inbox.counts.total === 0 ? 'wrap' : 'inspect'} size={28} />
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 13.5 }}>Review Queue</strong>
              <div className="num" style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 1 }}>
                {inbox.counts.total === 0
                  ? 'All caught up'
                  : `${inbox.counts.reVerify} ready to verify · ${inbox.counts.forAgent} open`}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="inbox-open-full-btn"
              onClick={handleOpenFull}
              style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
            >
              Open full page →
            </button>
            <button className="ghost icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close Review Queue">
              ✕
            </button>
          </div>
        </div>

        {/* Compact Top Controls Strip: MCP Connection Status + Playtest After Fixes Toggle */}
        <div
          data-testid="inbox-status-bar"
          style={{
            padding: '7px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-app)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <span
            data-testid="inbox-mcp-status"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              color: mcpConnected ? 'var(--text-secondary)' : 'var(--text-tertiary)',
              minWidth: 0,
            }}
            title={mcpConnected ? `Agent connected via local MCP (${mcpClientName})` : 'No active MCP agent session'}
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
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {mcpConnected ? mcpClientName : 'MCP idle'}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={playtestAfterFixes}
            data-testid="inbox-playtest-toggle"
            className={playtestAfterFixes ? 'active' : ''}
            disabled={togglingPlaytest}
            onClick={() => void handleTogglePlaytest()}
            title="Instruct the coding agent (via MCP & Copy for Agent) to launch/verify the running build after fixes"
            style={{ height: 24, padding: '0 8px', fontSize: 11, flexShrink: 0 }}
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
        </div>

        {/* Inline Undo Bar for Send back / Resolve / Approve */}
        {undoEntry && (
          <div
            data-testid="inbox-undo-bar"
            style={{
              padding: '8px 16px',
              background: 'var(--bg-elevated)',
              borderBottom: '1px solid var(--border-strong)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexShrink: 0,
            }}
          >
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{undoEntry.label}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                data-testid="inbox-undo-btn"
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

        {/* Side-by-Side Two-Column Split: Left = Your Review | Right = Agent Queue */}
        <div className="review-split-columns">
          {/* LEFT COLUMN: YOUR REVIEW (Human Sign-Off Only) */}
          <section
            data-testid="inbox-col-reverify"
            aria-label="Your Review — Ready to Sign Off"
            className="review-split-col"
          >
            <div
              style={{
                padding: '8px 16px',
                minHeight: 44,
                boxSizing: 'border-box',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--bg-app)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexShrink: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: 'var(--accent-cyan)',
                    flexShrink: 0,
                  }}
                />
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>Your Review</strong>
                <span
                  data-testid="inbox-count-reverify"
                  className={inbox.counts.reVerify > 0 ? 'pill pill-re-review' : 'badge-neutral'}
                  style={{ padding: '1px 7px', fontSize: 11 }}
                >
                  {inbox.counts.reVerify}
                </span>
              </div>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Ready to sign off</span>
            </div>

            <div className="review-split-col-body">
              {inbox.reVerify.length === 0 ? (
                <div
                  style={{
                    padding: '16px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-app)',
                    border: '1px dashed var(--border-strong)',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.5,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <strong style={{ color: 'var(--text-primary)', fontSize: 12.5 }}>
                    No fixes waiting for sign-off
                  </strong>
                  <div style={{ color: 'var(--text-tertiary)' }}>
                    When your coding agent marks a crop, whole-screenshot note, general feedback, or asset addressed, it
                    appears here for your final approval.
                  </div>
                </div>
              ) : (
                reVerifyGroups.map((group) => {
                  const groupKey = `reverify:${group.tabId}:${group.label}`;
                  return (
                    <QueueCategorySection
                      key={groupKey}
                      column="reverify"
                      group={group}
                      collapsed={Boolean(collapsedGroups[groupKey])}
                      onToggle={() => toggleGroupCollapsed(groupKey)}
                      onOpenTab={(tabId) => jumpTo(tabId)}
                    >
                      {group.items.map((item) => {
                      const busy = busyUid === item.uid;
                      return (
                        <div
                          key={item.uid}
                          data-testid={`reverify-item-${item.uid}`}
                          style={{
                            padding: 12,
                            background: 'var(--bg-elevated)',
                            borderRadius: 'var(--radius-md)',
                            boxShadow: 'var(--shadow-card)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                              {item.taskBadge && <span className="badge-neutral">{item.taskBadge}</span>}
                              <FeedbackIntentBadge intent={item.intent} compact />
                              <span
                                className={item.isPathTitle !== false ? 'mono' : undefined}
                                title={item.title}
                                style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  minWidth: 0,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {item.title}
                              </span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              {item.optionCount && item.optionCount > 0 && (
                                <span className="badge-neutral num">
                                  {item.optionCount} option{item.optionCount === 1 ? '' : 's'}
                                </span>
                              )}
                              <span className="pill pill-re-review">Ready to verify</span>
                            </div>
                          </div>

                          {item.note && item.source !== 'agent' && (
                            <div style={{ fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
                              <strong style={{ color: 'var(--text-secondary)' }}>Your note:</strong> {item.note}
                            </div>
                          )}

                          {item.agentFix?.summary ? (
                            <div
                              style={{
                                fontSize: 12,
                                color: 'var(--text-secondary)',
                                borderLeft: '2px solid var(--accent-cyan)',
                                padding: '2px 0 2px 10px',
                                lineHeight: 1.45,
                              }}
                            >
                              <strong style={{ color: 'var(--text-primary)', fontSize: 11.5 }}>
                                {item.source === 'agent' ? 'Delivery summary: ' : 'Agent fix: '}
                              </strong>
                              {item.agentFix.summary}
                              {item.agentFix.verify_hint && (
                                <div style={{ marginTop: 3, fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                                  <strong style={{ color: 'var(--text-secondary)', fontSize: 11 }}>
                                    Verify:{' '}
                                  </strong>
                                  {item.agentFix.verify_hint}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                              File changed on disk — check the update before approving.
                            </div>
                          )}

                          {item.agentFix?.verification_capture && (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                padding: '6px 8px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--bg-panel)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              <div className="img-frame" style={{ width: 44, height: 28, flexShrink: 0 }}>
                                <img
                                  src={`/api/files/capture/${item.agentFix.verification_capture.split('/').map(encodeURIComponent).join('/')}`}
                                  alt={item.agentFix.verification_capture}
                                  style={{
                                    width: '100%',
                                    height: '100%',
                                    objectFit: 'cover',
                                    display: 'block',
                                    background: '#000',
                                  }}
                                />
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div
                                  className="mono"
                                  style={{
                                    fontSize: 11,
                                    color: 'var(--text-secondary)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {item.agentFix.verification_capture}
                                </div>
                                <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                                  Verification capture attached
                                </div>
                              </div>
                              <button
                                type="button"
                                className="ghost"
                                style={{ fontSize: 11.5, padding: '4px 8px' }}
                                onClick={() => jumpTo('captures', item.agentFix?.verification_capture)}
                              >
                                Compare
                              </button>
                            </div>
                          )}

                          <ReviewReplyThread
                            previousAgentFixes={item.previousAgentFixes}
                            replies={item.replies}
                            compact
                            deletingReplyId={deletingReplyId}
                            onDeleteReply={(rep) => void handleDeleteReply(item, rep)}
                          />

                          {replyingUid === item.uid && (
                            <ReviewInlineReplyComposer
                              mode="reverify"
                              value={replyDraft}
                              onChange={setReplyDraft}
                              busy={busy}
                              inputTestId={`drawer-reverify-reply-input-${item.uid}`}
                              submitTestId={`drawer-reverify-reply-submit-${item.uid}`}
                              bareSendBackTestId={`drawer-reverify-sendback-bare-${item.uid}`}
                              onSubmit={() => void handleSubmitReply(item, true)}
                              onCancel={() => {
                                setConfirmApproveDraftUid((cur) => (cur === item.uid ? null : cur));
                                setReplyingUid(null);
                                setReplyDraft('');
                              }}
                              onSendBackWithoutNote={() => void handleReopen(item)}
                            />
                          )}

                          <div className="review-card-actions">
                            {canInspectItem(item) && (
                              <button
                                type="button"
                                className="ghost"
                                disabled={busy}
                                onClick={() => jumpTo(item.tabId, resolveTargetKey(item))}
                                style={{ fontSize: 11.5, padding: '4px 9px' }}
                              >
                                Inspect
                              </button>
                            )}
                            {confirmApproveDraftUid === item.uid && replyingUid === item.uid && replyDraft.trim().length > 0 ? (
                              <>
                                <button
                                  type="button"
                                  className="ghost"
                                  disabled={busy}
                                  onClick={() => setConfirmApproveDraftUid(null)}
                                  style={{ fontSize: 11.5, padding: '4px 8px' }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  className="ghost"
                                  disabled={busy}
                                  onClick={() => {
                                    setConfirmApproveDraftUid(null);
                                    void handleSubmitReply(item, true);
                                  }}
                                  style={{
                                    fontSize: 11.5,
                                    padding: '4px 9px',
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
                                  disabled={busy}
                                  onClick={() => void handleApprove(item)}
                                  style={{ fontSize: 11.5, padding: '4px 10px' }}
                                >
                                  {isCaptureInboxItem(item) ? 'Discard & Resolve' : 'Discard & Approve'}
                                </button>
                              </>
                            ) : (
                              <>
                                {replyingUid !== item.uid && (
                                  <button
                                    type="button"
                                    className="ghost"
                                    data-testid={`drawer-reverify-reply-btn-${item.uid}`}
                                    disabled={busy}
                                    onClick={() => {
                                      setConfirmApproveDraftUid(null);
                                      setReplyingUid(item.uid);
                                      setReplyDraft('');
                                    }}
                                    style={{ fontSize: 11.5, padding: '4px 9px', color: 'var(--accent-text)' }}
                                  >
                                    Reply
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn-approve"
                                  disabled={busy}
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
                                  style={{ fontSize: 11.5, padding: '4px 10px' }}
                                >
                                  {busy ? 'Saving…' : isCaptureInboxItem(item) ? 'Resolve' : 'Approve'}
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    </QueueCategorySection>
                  );
                })
              )}
            </div>
          </section>

          {/* RIGHT COLUMN: AGENT QUEUE (Waiting on Coding Agent) */}
          <section
            data-testid="inbox-col-agent"
            aria-label="Agent Queue — Waiting on Agent"
            className="review-split-col"
          >
            <div
              style={{
                padding: '8px 16px',
                minHeight: 44,
                boxSizing: 'border-box',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--bg-app)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
                flexShrink: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: 'var(--accent)',
                    flexShrink: 0,
                  }}
                />
                <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>Agent Queue</strong>
                <span
                  data-testid="inbox-count-agent"
                  className={inbox.counts.forAgent > 0 ? 'pill pill-edit' : 'badge-neutral'}
                  style={{ padding: '1px 7px', fontSize: 11 }}
                >
                  {inbox.counts.forAgent}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="inbox-copy-for-agent-btn"
                  className="primary"
                  onClick={() => void handleCopy()}
                  style={{ padding: '4px 10px', fontSize: 11.5 }}
                >
                  {copied ? 'Copied ✓' : 'Copy for Agent'}
                </button>
              </div>
            </div>

            {/* First-Class General Feedback Quick-Add Composer */}
            <div
              style={{
                padding: '12px 16px',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--bg-panel)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                flexShrink: 0,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="section-heading">Add General Feedback</span>
                <FeedbackIntentToggle
                  value={noteIntent}
                  onChange={setNoteIntent}
                  size="xs"
                  disabled={addingNote}
                  testIdPrefix="drawer-note-intent"
                />
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <select
                  data-testid="general-note-category"
                  aria-label="General feedback category"
                  value={noteCategory}
                  onChange={(e) => setNoteCategory(e.target.value)}
                  style={{ width: 108, flexShrink: 0, fontSize: 12, padding: '5px 24px 5px 8px' }}
                >
                  {GENERAL_NOTE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  data-testid="general-note-input"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleAddGeneralNote();
                    }
                  }}
                  placeholder={
                    noteIntent === 'discuss'
                      ? 'Issue or question to spar about first…'
                      : 'Note for the agent…'
                  }
                  style={{ flex: 1, minWidth: 0, fontSize: 12, padding: '5px 8px' }}
                />
                <button
                  type="button"
                  data-testid="general-note-add-btn"
                  className="primary"
                  disabled={!noteDraft.trim() || addingNote}
                  onClick={() => void handleAddGeneralNote()}
                  style={{ fontSize: 11.5, padding: '5px 10px', flexShrink: 0 }}
                >
                  {addingNote ? 'Adding…' : 'Add'}
                </button>
              </div>
            </div>

            <div className="review-split-col-body">
              {legacyGeneralText && (
                <div
                  data-testid="legacy-general-feedback-card"
                  style={{
                    padding: 12,
                    background: 'var(--bg-elevated)',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: 'var(--shadow-card)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span className="badge-neutral">Legacy General Note</span>
                    <span className="pill pill-edit">Needs edit</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    {legacyGeneralText}
                  </div>
                  <div className="review-card-actions">
                    <button
                      type="button"
                      className="btn-remove-ghost"
                      disabled={migratingLegacy}
                      onClick={() => void ledgerApi.setGeneralFeedback('')}
                      style={{ fontSize: 11.5, padding: '4px 9px' }}
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      disabled={migratingLegacy}
                      onClick={() => void handleMigrateLegacyGeneral()}
                      style={{ fontSize: 11.5, padding: '4px 9px' }}
                    >
                      {migratingLegacy ? 'Moving…' : 'Move to General Feedback'}
                    </button>
                  </div>
                </div>
              )}

              {inbox.forAgent.length === 0 && !legacyGeneralText ? (
                <div
                  style={{
                    padding: '16px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-app)',
                    border: '1px dashed var(--border-strong)',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.5,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <strong style={{ color: 'var(--text-primary)', fontSize: 12.5 }}>
                    No items waiting on your agent
                  </strong>
                  <div style={{ color: 'var(--text-tertiary)' }}>
                    Add general feedback above, crop regions or leave whole-frame notes in <strong>Captures</strong>, or
                    flag items in <strong>Assets</strong>, <strong>Tuning</strong>, or <strong>Performance</strong> to
                    queue work here.
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                    <button
                      type="button"
                      onClick={() => jumpTo('captures')}
                      style={{ fontSize: 11.5, padding: '4px 9px' }}
                    >
                      Open Captures
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => jumpTo('assets')}
                      style={{ fontSize: 11.5, padding: '4px 9px' }}
                    >
                      Browse Assets
                    </button>
                  </div>
                </div>
              ) : (
                agentGroups.map((group) => {
                  const groupKey = `agent:${group.tabId}:${group.label}`;
                  return (
                    <QueueCategorySection
                      key={groupKey}
                      column="agent"
                      group={group}
                      collapsed={Boolean(collapsedGroups[groupKey])}
                      onToggle={() => toggleGroupCollapsed(groupKey)}
                      onOpenTab={(tabId) => jumpTo(tabId)}
                    >
                      {group.items.map((item) => {
                      const busy = busyUid === item.uid;
                      const confirming = confirmRemoveUid === item.uid;
                      return (
                        <div
                          key={item.uid}
                          data-testid={`agent-item-${item.uid}`}
                          style={{
                            padding: 12,
                            background: 'var(--bg-elevated)',
                            borderRadius: 'var(--radius-md)',
                            boxShadow: 'var(--shadow-card)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                              {item.taskBadge && <span className="badge-neutral">{item.taskBadge}</span>}
                              <FeedbackIntentBadge intent={item.intent} compact />
                              <span
                                className={item.isPathTitle !== false ? 'mono' : undefined}
                                title={item.title}
                                style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  minWidth: 0,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {item.title}
                              </span>
                            </div>
                            <span
                              className={`pill pill-${item.status === 'open' ? 'edit' : item.status}`}
                              style={{ flexShrink: 0 }}
                            >
                              {isCaptureInboxItem(item)
                                ? formatCaptureStatus(item.status)
                                : formatReviewStatus(item.status)}
                            </span>
                          </div>

                          {item.note && (
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                              {item.note}
                            </div>
                          )}

                          <ReviewReplyThread
                            previousAgentFixes={item.previousAgentFixes}
                            replies={item.replies}
                            compact
                            deletingReplyId={deletingReplyId}
                            onDeleteReply={(rep) => void handleDeleteReply(item, rep)}
                          />

                          {replyingUid === item.uid && (
                            <ReviewInlineReplyComposer
                              mode="agent"
                              value={replyDraft}
                              onChange={setReplyDraft}
                              busy={busy}
                              inputTestId={`drawer-agent-comment-input-${item.uid}`}
                              submitTestId={`drawer-agent-comment-submit-${item.uid}`}
                              onSubmit={() => void handleSubmitReply(item, false)}
                              onCancel={() => {
                                setConfirmApproveDraftUid((cur) => (cur === item.uid ? null : cur));
                                setReplyingUid(null);
                                setReplyDraft('');
                              }}
                            />
                          )}

                          <div className="review-card-actions">
                            {confirming ? (
                              <>
                                <button
                                  type="button"
                                  className="ghost"
                                  disabled={busy}
                                  onClick={() => setConfirmRemoveUid(null)}
                                  style={{ fontSize: 11.5, padding: '4px 9px' }}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  data-testid={`agent-confirm-remove-btn-${item.uid}`}
                                  className="btn-danger"
                                  disabled={busy}
                                  onClick={() => void handleDismiss(item)}
                                  style={{ fontSize: 11.5, padding: '4px 10px' }}
                                >
                                  {busy ? 'Removing…' : 'Confirm remove'}
                                </button>
                              </>
                            ) : (
                              <>
                                {replyingUid !== item.uid && (
                                  <button
                                    type="button"
                                    className="ghost"
                                    data-testid={`drawer-agent-comment-btn-${item.uid}`}
                                    disabled={busy}
                                    onClick={() => {
                                      setReplyingUid(item.uid);
                                      setReplyDraft('');
                                    }}
                                    style={{ fontSize: 11.5, padding: '4px 9px', color: 'var(--accent-text)' }}
                                  >
                                    Comment{item.replies?.length ? ` (${item.replies.length})` : ''}
                                  </button>
                                )}
                                {canInspectItem(item) && (
                                  <button
                                    type="button"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => jumpTo(item.tabId, resolveTargetKey(item))}
                                    style={{ fontSize: 11.5, padding: '4px 9px' }}
                                  >
                                    Inspect
                                  </button>
                                )}
                                <button
                                  type="button"
                                  data-testid={`agent-remove-btn-${item.uid}`}
                                  className="btn-remove-ghost"
                                  disabled={busy}
                                  onClick={() => setConfirmRemoveUid(item.uid)}
                                  style={{ fontSize: 11.5, padding: '4px 9px' }}
                                  title="Remove this task from the Agent Queue (keeps game files and screenshots intact)"
                                >
                                  Remove
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    </QueueCategorySection>
                  );
                })
              )}
            </div>
          </section>
        </div>

        {/* Quiet Footer: Optional Studio UI Feedback */}
        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            padding: '10px 16px',
            background: 'var(--bg-app)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <Disclosure
            title={`Studio UI Feedback (optional)${ledger.tool_feedback?.trim() ? ' (active)' : ''}`}
            defaultOpen={false}
          >
            <DebouncedLedgerTextarea
              targetKey="studio-tool-feedback"
              rows={2}
              value={ledger.tool_feedback || ''}
              onCommit={(val) => void ledgerApi.setToolFeedback(val)}
              placeholder="Suggestions to improve the studio interface itself…"
              style={{ width: '100%', marginTop: 6 }}
            />
          </Disclosure>
        </div>
      </div>
    </div>
  );
};
