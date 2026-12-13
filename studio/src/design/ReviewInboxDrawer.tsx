import React, { useState } from 'react';
import { formatReviewStatus } from '../shared/reviewLabels.ts';
import type { InboxItem } from '../shared/reviewQueue.ts';
import type { CommandResult } from '../shared/types.ts';
import { Disclosure } from './Disclosure.tsx';
import { MiseMascot } from './MiseMascot.tsx';
import { useHotkeys } from './useHotkeys.ts';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { ReviewLedgerApi } from './useReviewLedger.ts';

export interface ReviewInboxDrawerProps {
  open: boolean;
  onClose: () => void;
  ledgerApi: ReviewLedgerApi;
  mcpStatusApi?: McpStatusApi;
  onJumpToTab: (tabId: string) => void;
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

export const ReviewInboxDrawer: React.FC<ReviewInboxDrawerProps> = ({
  open,
  onClose,
  ledgerApi,
  mcpStatusApi,
  onJumpToTab,
  onRunAction,
  runningAction,
}) => {
  const [copied, setCopied] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const { ledger, inbox } = ledgerApi;

  useHotkeys({ Escape: onClose }, open);
  if (!open) return null;

  const handleCopy = async () => {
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
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleApprove = async (item: InboxItem) => {
    setBusyUid(item.uid);
    try {
      await ledgerApi.approveInboxItem(item);
    } finally {
      setBusyUid(null);
    }
  };

  const handleReopen = async (item: InboxItem) => {
    setBusyUid(item.uid);
    try {
      await ledgerApi.reopenInboxItem(item);
    } finally {
      setBusyUid(null);
    }
  };

  const lastVerify = ledger.last_verify;
  const reVerifyGroups = groupBySection(inbox.reVerify);
  const agentGroups = groupBySection(inbox.forAgent);
  const mcpConnected = Boolean(mcpStatusApi?.status?.connected);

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
          width: 780,
          maxWidth: '96vw',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Drawer Header */}
        <div
          style={{
            padding: '14px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <MiseMascot mood={inbox.counts.total === 0 ? 'wrap' : 'inspect'} size={32} />
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 14 }}>Review Queue</strong>
              <div className="num" style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 2 }}>
                {inbox.counts.total === 0
                  ? 'All caught up — no items waiting on you or your agent'
                  : `${inbox.counts.reVerify} waiting for your sign-off · ${inbox.counts.forAgent} queued for agent`}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {onRunAction && (
              <div
                data-testid="inbox-smoke-bar"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  paddingRight: 8,
                  borderRight: '1px solid var(--border-subtle)',
                }}
              >
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Smoke check:</span>
                {lastVerify ? (
                  <span
                    className={`pill ${lastVerify.ok ? 'pill-approved' : 'pill-redo'}`}
                    title={lastVerify.summary || lastVerify.command}
                  >
                    {lastVerify.ok ? 'Passed' : `Failed (exit ${lastVerify.exit_code})`}
                  </span>
                ) : (
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>Not run</span>
                )}
                <button
                  type="button"
                  className="ghost"
                  disabled={runningAction !== null}
                  onClick={async () => {
                    await onRunAction('verify');
                    await ledgerApi.refresh();
                  }}
                  style={{ fontSize: 11, padding: '3px 8px' }}
                  title="Run project commands.verify (falls back to commands.linter)"
                >
                  {runningAction === 'verify' ? 'Running…' : '▶ Run Smoke Check'}
                </button>
              </div>
            )}
            <button className="ghost icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close Review Queue">
              ✕
            </button>
          </div>
        </div>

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
                padding: '10px 16px',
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

            <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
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
                    When your coding agent marks an item fixed or updates an approved file on disk, it appears here for your final approval.
                  </div>
                </div>
              ) : (
                reVerifyGroups.map((group) => (
                  <div key={`${group.tabId}:${group.label}`} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="section-heading num">
                        {group.label} ({group.items.length})
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        style={{ fontSize: 11, padding: '2px 7px' }}
                        onClick={() => {
                          onJumpToTab(group.tabId);
                          onClose();
                        }}
                      >
                        Open Tab
                      </button>
                    </div>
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
                            <span
                              className="mono"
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
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              {item.optionCount && item.optionCount > 0 && (
                                <span className="badge-neutral num">
                                  {item.optionCount} option{item.optionCount === 1 ? '' : 's'}
                                </span>
                              )}
                              <span className="pill pill-re-review">Ready to verify</span>
                            </div>
                          </div>

                          {item.note && (
                            <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                              <strong>Your note:</strong> {item.note}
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
                              <strong style={{ color: 'var(--text-primary)', fontSize: 11.5 }}>Agent fix: </strong>
                              {item.agentFix.summary}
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
                                    fontSize: 10.5,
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
                                style={{ fontSize: 11, padding: '3px 7px' }}
                                onClick={() => {
                                  onJumpToTab('captures');
                                  onClose();
                                }}
                              >
                                Compare
                              </button>
                            </div>
                          )}

                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 2 }}>
                            <button
                              type="button"
                              className="ghost"
                              disabled={busy}
                              onClick={() => {
                                onJumpToTab(item.tabId);
                                onClose();
                              }}
                              style={{ fontSize: 11.5, padding: '4px 8px' }}
                            >
                              Inspect
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              disabled={busy}
                              onClick={() => void handleReopen(item)}
                              style={{ fontSize: 11.5, padding: '4px 8px' }}
                            >
                              Send back
                            </button>
                            <button
                              type="button"
                              className="btn-approve"
                              disabled={busy}
                              onClick={() => void handleApprove(item)}
                              style={{ fontSize: 11.5, padding: '4px 10px' }}
                            >
                              {busy ? 'Saving…' : 'Approve ✓'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))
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
                padding: '10px 16px',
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
                {mcpStatusApi && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      color: 'var(--text-tertiary)',
                    }}
                    title={mcpConnected ? 'Agent connected via local MCP' : 'MCP ready — or copy prompt below'}
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: mcpConnected ? 'var(--status-approved)' : 'var(--status-idle-dot)',
                      }}
                    />
                    {mcpConnected ? 'MCP live' : 'MCP idle'}
                  </span>
                )}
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

            <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {inbox.forAgent.length === 0 ? (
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
                    Crop an issue in <strong>Captures</strong>, flag an asset to edit or replace, or leave a note in{' '}
                    <strong>Tuning</strong> or <strong>Performance</strong> to queue work here.
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                    <button
                      type="button"
                      onClick={() => {
                        onJumpToTab('captures');
                        onClose();
                      }}
                      style={{ fontSize: 11.5, padding: '4px 9px' }}
                    >
                      Open Captures
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => {
                        onJumpToTab('assets');
                        onClose();
                      }}
                      style={{ fontSize: 11.5, padding: '4px 9px' }}
                    >
                      Browse Assets
                    </button>
                  </div>
                </div>
              ) : (
                agentGroups.map((group) => (
                  <div key={`${group.tabId}:${group.label}`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="section-heading num">
                        {group.label} ({group.items.length})
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        style={{ fontSize: 11, padding: '2px 7px' }}
                        onClick={() => {
                          onJumpToTab(group.tabId);
                          onClose();
                        }}
                      >
                        Open Tab
                      </button>
                    </div>
                    {group.items.map((item) => (
                      <div
                        key={item.uid}
                        style={{
                          padding: '9px 12px',
                          background: 'var(--bg-elevated)',
                          borderRadius: 'var(--radius-sm)',
                          boxShadow: 'var(--shadow-card)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, minWidth: 0 }}>
                          <span
                            className="mono"
                            title={item.title}
                            style={{
                              fontSize: 12,
                              fontWeight: 500,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {item.title}
                          </span>
                          <span className={`pill pill-${item.status === 'open' ? 'edit' : item.status}`} style={{ flexShrink: 0 }}>
                            {formatReviewStatus(item.status)}
                          </span>
                        </div>
                        {item.note && (
                          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4, lineHeight: 1.45 }}>
                            {item.note}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        {/* Quiet Footer Notes */}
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
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
            <Disclosure
              title={`General Game Notes${ledger.general_feedback?.trim() ? ' (active)' : ''}`}
              defaultOpen={Boolean(ledger.general_feedback?.trim())}
            >
              <textarea
                rows={2}
                value={ledger.general_feedback || ''}
                onChange={(e) => void ledgerApi.setGeneralFeedback(e.target.value)}
                placeholder="High-level playtest thoughts, feel, pacing, or ideas across the whole game…"
                style={{ width: '100%', marginTop: 6 }}
              />
            </Disclosure>

            <Disclosure
              title={`Studio UI Feedback (optional)${ledger.tool_feedback?.trim() ? ' (active)' : ''}`}
              defaultOpen={false}
            >
              <textarea
                rows={2}
                value={ledger.tool_feedback || ''}
                onChange={(e) => void ledgerApi.setToolFeedback(e.target.value)}
                placeholder="Suggestions to improve the studio interface itself…"
                style={{ width: '100%', marginTop: 6 }}
              />
            </Disclosure>
          </div>
        </div>
      </div>
    </div>
  );
};
