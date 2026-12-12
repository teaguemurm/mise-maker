import React, { useEffect, useState } from 'react';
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
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 460,
          maxWidth: '94vw',
          height: '100%',
          background: 'var(--bg-panel)',
          borderLeft: '1px solid var(--border-strong)',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '14px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <MiseMascot mood={inbox.counts.total === 0 ? 'wrap' : 'inspect'} size={32} />
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 14 }}>Human ↔ Agent Review Queue</strong>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                {inbox.counts.total === 0
                  ? 'All caught up — no open items or pending re-verifications'
                  : `${inbox.counts.reVerify} ready for your re-verify · ${inbox.counts.forAgent} open for agent`}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button className="primary" onClick={() => void handleCopy()}>
              {copied ? 'Copied!' : 'Copy for Agent'}
            </button>
            <button className="ghost" onClick={onClose} title="Close (Esc)" aria-label="Close Review Queue">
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
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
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
                    padding: '22px 16px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-elevated)',
                    border: '1px dashed var(--border-strong)',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.5,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                  }}
                >
                  <MiseMascot mood="wrap" size={64} title="Mise enjoying an espresso break" />
                  <div>
                    <strong style={{ color: 'var(--text-primary)' }}>No fixes waiting for your sign-off.</strong>
                    <div style={{ color: 'var(--text-muted)', marginTop: 4 }}>
                      When your coding agent fixes an item and calls MCP <span className="mono">review_mark_addressed</span>{' '}
                      (or modifies an approved asset on disk), it lands here for your final approval. Agents can never self-approve.
                    </div>
                  </div>
                </div>
              ) : (
                reVerifyGroups.map((group) => (
                  <div key={`${group.tabId}:${group.label}`} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 11, color: 'var(--accent-cyan)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                        {group.label} ({group.items.length})
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        style={{ fontSize: 11, padding: '2px 6px' }}
                        onClick={() => {
                          onJumpToTab(group.tabId);
                          onClose();
                        }}
                      >
                        Open Tab →
                      </button>
                    </div>
                    {group.items.map((item) => {
                      const busy = busyUid === item.uid;
                      return (
                        <div
                          key={item.uid}
                          data-testid={`reverify-item-${item.uid}`}
                          style={{
                            padding: '10px 11px',
                            background: 'var(--bg-elevated)',
                            borderRadius: 'var(--radius-md)',
                            border: '1px solid rgba(88, 209, 235, 0.35)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <span className="mono" style={{ fontSize: 11.5, fontWeight: 600, overflowWrap: 'anywhere' }}>
                              {item.title}
                            </span>
                            <span
                              className="pill"
                              style={{
                                background: 'rgba(88, 209, 235, 0.18)',
                                color: 'var(--accent-cyan)',
                                fontSize: 10,
                                flexShrink: 0,
                              }}
                            >
                              re-review
                            </span>
                          </div>

                          {item.note && (
                            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                              <strong>Your note:</strong> {item.note}
                            </div>
                          )}

                          {item.agentFix?.summary ? (
                            <div
                              style={{
                                fontSize: 11.5,
                                color: 'var(--text-primary)',
                                background: 'rgba(88, 209, 235, 0.08)',
                                borderLeft: '2px solid var(--accent-cyan)',
                                padding: '5px 8px',
                                borderRadius: 4,
                                lineHeight: 1.45,
                              }}
                            >
                              <strong style={{ color: 'var(--accent-cyan)', fontSize: 10.5 }}>Agent Fix: </strong>
                              {item.agentFix.summary}
                            </div>
                          ) : (
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                              Asset file updated on disk (SHA-256 changed) — verify before approving.
                            </div>
                          )}

                          {item.agentFix?.verification_capture && (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                padding: '4px 6px',
                                borderRadius: 4,
                                background: 'var(--bg-panel)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              <img
                                src={`/api/files/capture/${item.agentFix.verification_capture.split('/').map(encodeURIComponent).join('/')}`}
                                alt={item.agentFix.verification_capture}
                                style={{
                                  width: 48,
                                  height: 30,
                                  objectFit: 'cover',
                                  borderRadius: 3,
                                  background: '#000',
                                }}
                              />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {item.agentFix.verification_capture}
                                </div>
                                <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                                  Verification capture attached
                                </div>
                              </div>
                              <button
                                type="button"
                                className="ghost"
                                style={{ fontSize: 10.5, padding: '2px 7px', color: 'var(--accent-cyan)' }}
                                onClick={() => {
                                  onJumpToTab('captures');
                                  onClose();
                                }}
                              >
                                Compare →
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
                              style={{ fontSize: 11, padding: '3px 8px' }}
                            >
                              Inspect
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              disabled={busy}
                              onClick={() => void handleReopen(item)}
                              style={{ fontSize: 11, padding: '3px 8px', color: 'var(--status-edit)' }}
                            >
                              Re-open
                            </button>
                            <button
                              type="button"
                              className="primary"
                              disabled={busy}
                              onClick={() => void handleApprove(item)}
                              style={{
                                fontSize: 11,
                                padding: '3px 10px',
                                background: 'var(--status-approved)',
                                borderColor: 'var(--status-approved)',
                                color: 'var(--status-approved-ink)',
                              }}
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
                    padding: '22px 16px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-elevated)',
                    border: '1px dashed var(--border-strong)',
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.5,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                  }}
                >
                  <MiseMascot mood="wrap" size={64} title="Mise enjoying an espresso break" />
                  <div>
                    <strong style={{ color: 'var(--text-primary)' }}>No open items waiting on your coding agent.</strong>
                    <div style={{ color: 'var(--text-muted)', marginTop: 4 }}>
                      Crop a playtest issue in <strong>Captures</strong>, mark an asset <em>Edit/Redo</em>, or leave a note
                      in <strong>Tuning</strong>, <strong>Performance</strong>, or any custom tab to queue work for MCP{' '}
                      <span className="mono">review_get_queue</span>.
                    </div>
                  </div>
                </div>
              ) : (
                agentGroups.map((group) => (
                  <div key={`${group.tabId}:${group.label}`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
                        {group.label} ({group.items.length})
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        style={{ fontSize: 11, padding: '2px 6px' }}
                        onClick={() => {
                          onJumpToTab(group.tabId);
                          onClose();
                        }}
                      >
                        Open →
                      </button>
                    </div>
                    {group.items.map((item) => (
                      <div
                        key={item.uid}
                        style={{
                          padding: '8px 10px',
                          background: 'var(--bg-elevated)',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                          <span className="mono" style={{ fontSize: 11.5, fontWeight: 500, overflowWrap: 'anywhere' }}>
                            {item.title}
                          </span>
                          <span className={`pill pill-${item.status === 'open' ? 'edit' : item.status}`}>
                            {item.status}
                          </span>
                        </div>
                        {item.note && (
                          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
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

          {/* General Notes & Console UI Feedback cleanly tucked below */}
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
              title={`Console UI Feedback (optional)${ledger.tool_feedback?.trim() ? ' (active)' : ''}`}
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
