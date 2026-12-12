import React, { useEffect, useState } from 'react';
import { formatReviewStatus } from '../shared/reviewLabels.ts';
import type { InboxItem } from '../shared/reviewQueue.ts';
import type { CommandResult } from '../shared/types.ts';
import { Disclosure } from './Disclosure.tsx';
import { MiseMascot } from './MiseMascot.tsx';
import { useHotkeys } from './useHotkeys.ts';
import type { ReviewLedgerApi } from './useReviewLedger.ts';

export interface ReviewInboxDrawerProps {
  open: boolean;
  onClose: () => void;
  ledgerApi: ReviewLedgerApi;
  onJumpToTab: (tabId: string) => void;
  onRunAction?: (action: string, params?: Record<string, unknown>) => Promise<CommandResult>;
  runningAction?: string | null;
}

type DrawerView = 're-verify' | 'agent';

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
  onJumpToTab,
  onRunAction,
  runningAction,
}) => {
  const [copied, setCopied] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const { ledger, inbox } = ledgerApi;
  const [view, setView] = useState<DrawerView>(inbox.counts.reVerify > 0 ? 're-verify' : 'agent');

  useEffect(() => {
    if (!open) return;
    if (inbox.counts.reVerify > 0) setView('re-verify');
    else setView('agent');
  }, [open, inbox.counts.reVerify]);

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
          width: 464,
          maxWidth: '94vw',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <MiseMascot mood={inbox.counts.total === 0 ? 'wrap' : 'inspect'} size={32} />
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 14 }}>Review Queue</strong>
              <div className="num" style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 2 }}>
                {inbox.counts.total === 0
                  ? 'All caught up — no open items or fixes waiting'
                  : `${inbox.counts.reVerify} ready to verify, ${inbox.counts.forAgent} open for agent`}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button className="primary" onClick={() => void handleCopy()}>
              {copied ? 'Copied' : 'Copy for Agent'}
            </button>
            <button className="ghost icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close Review Queue">
              ✕
            </button>
          </div>
        </div>

        {/* Smoke Check Status Bar */}
        {onRunAction && (
          <div
            data-testid="inbox-smoke-bar"
            style={{
              padding: '8px 16px',
              borderBottom: '1px solid var(--border-subtle)',
              background: 'var(--bg-base)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Smoke Check:</span>
              {lastVerify ? (
                <span
                  className={`pill ${lastVerify.ok ? 'pill-approved' : 'pill-redo'}`}
                  title={lastVerify.summary || lastVerify.command}
                >
                  {lastVerify.ok ? 'Passed' : `Failed (exit ${lastVerify.exit_code})`}
                </span>
              ) : (
                <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                  Not run yet
                </span>
              )}
              {lastVerify?.ran_at && (
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  {new Date(lastVerify.ran_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </div>
            <button
              type="button"
              className="ghost"
              disabled={runningAction !== null}
              onClick={async () => {
                await onRunAction('verify');
                await ledgerApi.refresh();
              }}
              style={{ fontSize: 11, padding: '3px 8px', flexShrink: 0 }}
              title="Run project commands.verify (falls back to commands.linter)"
            >
              {runningAction === 'verify' ? 'Running…' : '▶ Run Smoke Check'}
            </button>
          </div>
        )}

        {/* Two-Bucket Switcher */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 6,
            padding: '10px 16px',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <button
            type="button"
            data-testid="inbox-tab-reverify"
            className={view === 're-verify' ? 'active' : 'ghost'}
            onClick={() => setView('re-verify')}
            style={{
              justifyContent: 'center',
              gap: 6,
              padding: '7px 10px',
              fontSize: 12,
              borderColor:
                view === 're-verify' && inbox.counts.reVerify > 0 ? 'var(--accent-cyan-border)' : undefined,
            }}
          >
            <span>Ready to Re-Verify</span>
            <span
              className="pill"
              style={{
                padding: '1px 6px',
                fontSize: 10.5,
                background: inbox.counts.reVerify > 0 ? 'var(--accent-cyan-soft)' : 'var(--bg-elevated)',
                color: inbox.counts.reVerify > 0 ? 'var(--accent-cyan)' : 'var(--text-muted)',
              }}
            >
              {inbox.counts.reVerify}
            </span>
          </button>
          <button
            type="button"
            data-testid="inbox-tab-agent"
            className={view === 'agent' ? 'active' : 'ghost'}
            onClick={() => setView('agent')}
            style={{
              justifyContent: 'center',
              gap: 6,
              padding: '7px 10px',
              fontSize: 12,
            }}
          >
            <span>Open for Agent</span>
            <span className={`pill ${inbox.counts.forAgent > 0 ? 'pill-edit' : ''}`} style={{ padding: '1px 6px', fontSize: 10 }}>
              {inbox.counts.forAgent}
            </span>
          </button>
        </div>

        {/* Scrollable Content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {view === 're-verify' && (
            <>
              {inbox.reVerify.length === 0 ? (
                <div
                  style={{
                    padding: '20px 16px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-app)',
                    border: '1px dashed var(--border-strong)',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.5,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 16,
                  }}
                >
                  <MiseMascot mood="wrap" size={56} title="Mise enjoying an espresso break" />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <strong style={{ color: 'var(--text-primary)', fontSize: 13 }}>No fixes waiting for sign-off</strong>
                    <div style={{ color: 'var(--text-secondary)' }}>
                      When your coding agent marks an item fixed or updates an approved file on disk, it lands here for your final approval.
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToTab('captures');
                          onClose();
                        }}
                        style={{ fontSize: 12, padding: '5px 10px' }}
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
                        style={{ fontSize: 12, padding: '5px 10px' }}
                      >
                        Browse Assets
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                reVerifyGroups.map((group) => (
                  <div key={`${group.tabId}:${group.label}`} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="section-heading num" style={{ color: 'var(--accent-cyan)' }}>
                        {group.label} ({group.items.length})
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        style={{ fontSize: 11.5, padding: '4px 8px' }}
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
                            border: '1px solid var(--accent-cyan-border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <span className="mono" style={{ fontSize: 12, fontWeight: 600, overflowWrap: 'anywhere' }}>
                              {item.title}
                            </span>
                            <span className="pill pill-re-review">
                              Ready to verify
                            </span>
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
                                color: 'var(--text-primary)',
                                background: 'var(--accent-cyan-soft)',
                                borderLeft: '2px solid var(--accent-cyan)',
                                padding: '6px 8px',
                                borderRadius: 'var(--radius-xs)',
                                lineHeight: 1.45,
                              }}
                            >
                              <strong style={{ color: 'var(--accent-cyan)', fontSize: 11 }}>Agent fix: </strong>
                              {item.agentFix.summary}
                            </div>
                          ) : (
                            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                              Asset file updated on disk — check the changes before approving.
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
                              <div className="img-frame" style={{ width: 48, height: 30, flexShrink: 0 }}>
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
                                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {item.agentFix.verification_capture}
                                </div>
                                <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                                  Verification capture attached
                                </div>
                              </div>
                              <button
                                type="button"
                                className="ghost"
                                style={{ fontSize: 11, padding: '4px 8px', color: 'var(--accent-cyan)' }}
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
                              style={{ fontSize: 11.5, padding: '4px 8px', color: 'var(--accent-text)' }}
                            >
                              Re-open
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
            </>
          )}

          {view === 'agent' && (
            <>
              {inbox.forAgent.length === 0 ? (
                <div
                  style={{
                    padding: '20px 16px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-app)',
                    border: '1px dashed var(--border-strong)',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.5,
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 16,
                  }}
                >
                  <MiseMascot mood="wrap" size={56} title="Mise enjoying an espresso break" />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <strong style={{ color: 'var(--text-primary)', fontSize: 13 }}>No open items for your agent</strong>
                    <div style={{ color: 'var(--text-secondary)' }}>
                      Crop a playtest issue in <strong>Captures</strong>, flag an asset to edit or replace, or leave a note
                      in <strong>Tuning</strong> or <strong>Performance</strong> to add work to this queue.
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToTab('captures');
                          onClose();
                        }}
                        style={{ fontSize: 12, padding: '5px 10px' }}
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
                        style={{ fontSize: 12, padding: '5px 10px' }}
                      >
                        Browse Assets
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                agentGroups.map((group) => (
                  <div key={`${group.tabId}:${group.label}`} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="section-heading num">
                        {group.label} ({group.items.length})
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        style={{ fontSize: 11.5, padding: '4px 8px' }}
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
                          padding: '8px 12px',
                          background: 'var(--bg-elevated)',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <span className="mono" style={{ fontSize: 12, fontWeight: 500, overflowWrap: 'anywhere' }}>
                            {item.title}
                          </span>
                          <span className={`pill pill-${item.status === 'open' ? 'edit' : item.status}`}>
                            {formatReviewStatus(item.status)}
                          </span>
                        </div>
                        {item.note && (
                          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                            {item.note}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ))
              )}
            </>
          )}

          {/* General Notes & Studio UI Feedback cleanly tucked below */}
          <div
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <Disclosure
              title={`General Game Notes${ledger.general_feedback?.trim() ? ' (active)' : ''}`}
              defaultOpen={Boolean(ledger.general_feedback?.trim())}
            >
              <textarea
                rows={3}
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
