import React, { useEffect, useRef, useState } from 'react';
import type { CommandResult, StudioConfig } from '../shared/types.ts';
import type { BevyRemoteApi } from './useBevyRemote.ts';
import type { GameProcessApi } from './useGameProcess.ts';
import type { ReviewLedgerApi } from './useReviewLedger.ts';

export interface TabSummary {
  id: string;
  label: string;
  shortcut: string;
  badgeCount: number;
}

export interface StudioShellProps {
  config: StudioConfig;
  tabs: TabSummary[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  gameProcApi: GameProcessApi;
  onOpenHotkeys: () => void;
  onRunAction: (action: string, params?: Record<string, unknown>) => Promise<CommandResult>;
  runningAction: string | null;
  lastToast: CommandResult | null;
  onDismissToast: () => void;
  children: React.ReactNode;
}

export const StudioShell: React.FC<StudioShellProps> = ({
  config,
  tabs,
  activeTabId,
  onSelectTab,
  ledgerApi,
  bevyApi,
  gameProcApi,
  onOpenHotkeys,
  onRunAction,
  runningAction,
  lastToast,
  onDismissToast,
  children,
}) => {
  const [copied, setCopied] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const prevErrCountRef = useRef(0);

  const gState = gameProcApi.status.state;
  const isRunning = gState === 'running' || gState === 'starting';

  // Auto-open log drawer if a new build/shader error appears
  useEffect(() => {
    if (gameProcApi.status.errorCount > prevErrCountRef.current) {
      setLogsOpen(true);
    }
    prevErrCountRef.current = gameProcApi.status.errorCount;
  }, [gameProcApi.status.errorCount]);

  useEffect(() => {
    if (logsOpen) {
      logEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [logsOpen, gameProcApi.status.logs.length]);

  const handleCopyPrompt = async () => {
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

  const hasNotes =
    Boolean(ledgerApi.ledger.tool_feedback?.trim()) ||
    Boolean(ledgerApi.ledger.general_feedback?.trim());
  const changedFileCount = gameProcApi.changes?.files.length || 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Top Studio Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '7px 12px',
          background: 'var(--bg-panel)',
          borderBottom: '1px solid var(--border-subtle)',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 14, letterSpacing: '0.02em' }}>
            <span style={{ color: 'var(--accent)' }}>◆</span> {config.title}
          </strong>
          <span className="pill pill-unreviewed" style={{ fontSize: 10 }}>
            {config.genre}
          </span>

          {/* Play / Stop / Restart Managed Game Controls */}
          {!isRunning ? (
            <button
              className="primary"
              disabled={gameProcApi.busy}
              onClick={() => void gameProcApi.start()}
              title={`Launch game (${gameProcApi.status.command || 'cargo run -p game_app'})`}
              style={{ padding: '4px 10px', fontSize: 12 }}
            >
              ▶ Play Game
            </button>
          ) : (
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <button
                disabled={gameProcApi.busy}
                onClick={() => void gameProcApi.stop()}
                title="Stop running game process"
                style={{
                  padding: '4px 9px',
                  fontSize: 12,
                  borderColor: 'rgba(248, 81, 73, 0.45)',
                  color: 'var(--status-redo)',
                }}
              >
                ■ Stop
              </button>
              <button
                disabled={gameProcApi.busy}
                onClick={() => void gameProcApi.restart()}
                title="Rebuild & restart game process"
                style={{ padding: '4px 8px', fontSize: 12 }}
              >
                ↻ Restart
              </button>
            </div>
          )}

          {/* Live Bevy Connection Pill */}
          <button
            onClick={() => void bevyApi.pollNow()}
            title={`Bevy Remote Protocol (${bevyApi.url}) — click to poll`}
            style={{
              padding: '3px 8px',
              fontSize: 11,
              borderColor: bevyApi.connected ? 'rgba(63,185,80,0.45)' : 'var(--border-subtle)',
              color: bevyApi.connected ? 'var(--status-approved)' : 'var(--text-muted)',
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: bevyApi.connected
                  ? 'var(--status-approved)'
                  : gState === 'starting'
                  ? 'var(--status-edit)'
                  : '#525b6e',
                display: 'inline-block',
              }}
            />
            {bevyApi.connected ? 'Bevy Live' : gState === 'starting' ? 'Building…' : 'Bevy Offline'}
          </button>

          <button
            className={logsOpen ? 'active' : ''}
            onClick={() => setLogsOpen((v) => !v)}
            title="Toggle live Game & Build Log drawer"
            style={{ padding: '3px 8px', fontSize: 11 }}
          >
            Logs
            {gameProcApi.status.errorCount > 0 && (
              <span className="pill pill-redo" style={{ padding: '0 5px', fontSize: 9 }}>
                {gameProcApi.status.errorCount} err
              </span>
            )}
          </button>
        </div>

        {/* Allowlisted Safe Local Command Bar + Change Tracker + AGY Handoff */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            className={changesOpen ? 'active' : ''}
            onClick={() => {
              const next = !changesOpen;
              setChangesOpen(next);
              if (next) void gameProcApi.refreshChanges();
            }}
            title="Inspect git changes & review queue summary"
          >
            Changes
            {changedFileCount > 0 && (
              <span className="pill pill-re-review" style={{ padding: '0 5px', fontSize: 9 }}>
                {changedFileCount}
              </span>
            )}
          </button>

          <button
            disabled={runningAction !== null}
            onClick={() => void onRunAction('rescan')}
            title="Rescan game assets & refresh SHA-256 hashes"
          >
            {runningAction === 'rescan' ? 'Scanning…' : 'Rescan Disk'}
          </button>
          <button
            disabled={runningAction !== null}
            onClick={() => void onRunAction('linter')}
            title="Run Rust spatial & gameplay linters (cargo test -p game_data)"
          >
            {runningAction === 'linter' ? 'Linting…' : 'Run Linters'}
          </button>
          <button
            disabled={runningAction !== null}
            onClick={() => void onRunAction('capture-views')}
            title="Render multi-angle Metal screenshots via --capture-views"
          >
            {runningAction === 'capture-views' ? 'Capturing…' : 'Capture Views'}
          </button>

          <div style={{ width: 1, height: 18, background: 'var(--border-subtle)', margin: '0 2px' }} />

          <button
            className={feedbackOpen || hasNotes ? 'active' : ''}
            onClick={() => setFeedbackOpen((v) => !v)}
            title="General Game Feedback & Review Tool Feedback"
          >
            Feedback
          </button>
          <button className="primary" onClick={() => void handleCopyPrompt()}>
            {copied ? 'Copied Markdown!' : 'Copy Review Prompt'}
          </button>
          <button onClick={onOpenHotkeys} title="Keyboard shortcuts (?)">
            <span className="kbd">?</span>
          </button>
        </div>
      </header>

      {/* Genre-Adaptive Tab Bar */}
      <nav
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '0 12px',
          background: '#101319',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <button
              key={tab.id}
              onClick={() => onSelectTab(tab.id)}
              style={{
                border: 'none',
                borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent',
                borderRadius: 0,
                background: 'transparent',
                padding: '8px 12px',
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontWeight: active ? 600 : 500,
              }}
            >
              <span className="kbd">{tab.shortcut}</span>
              <span>{tab.label}</span>
              {tab.badgeCount > 0 && (
                <span className="pill pill-edit" style={{ padding: '1px 6px', fontSize: 10 }}>
                  {tab.badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* General Game Feedback + Review Tool Feedback Drawer */}
      {feedbackOpen && (
        <div
          style={{
            padding: '10px 12px',
            background: 'var(--bg-elevated)',
            borderBottom: '1px solid var(--border-strong)',
            display: 'grid',
            gridTemplateColumns: '1fr 1fr auto',
            gap: 10,
            alignItems: 'start',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600, textTransform: 'uppercase' }}>
              General Game Feedback (auto-saved)
            </span>
            <textarea
              rows={2}
              value={ledgerApi.ledger.general_feedback || ''}
              onChange={(e) => void ledgerApi.setGeneralFeedback(e.target.value)}
              placeholder="Macro playtest notes, game feel, pacing, ideas not tied to a single asset or entity…"
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--accent-cyan)', fontWeight: 600, textTransform: 'uppercase' }}>
              Director&apos;s Console Tool Feedback (auto-saved)
            </span>
            <textarea
              rows={2}
              value={ledgerApi.ledger.tool_feedback || ''}
              onChange={(e) => void ledgerApi.setToolFeedback(e.target.value)}
              placeholder="Improvements or bugs in the Director's Console UI, hotkeys, or inspectors…"
            />
          </label>
          <button onClick={() => setFeedbackOpen(false)} style={{ marginTop: 18 }}>
            Close
          </button>
        </div>
      )}

      {/* Changes Since Last Commit / Review Digest Drawer */}
      {changesOpen && (
        <div
          style={{
            padding: '10px 14px',
            background: '#121620',
            borderBottom: '1px solid var(--border-strong)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            maxHeight: 220,
            overflowY: 'auto',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 12 }}>
                Workspace Changes {gameProcApi.changes?.branch ? `(${gameProcApi.changes.branch})` : ''}
              </strong>
              {gameProcApi.changes && (
                <>
                  <span className="pill pill-re-review">
                    {gameProcApi.changes.ledgerCounts.reReview} re-review
                  </span>
                  <span className="pill pill-edit">
                    {gameProcApi.changes.ledgerCounts.queuedAssets} assets queued
                  </span>
                  <span className="pill pill-edit">
                    {gameProcApi.changes.ledgerCounts.openPins} pins •{' '}
                    {gameProcApi.changes.ledgerCounts.entityReviews} entity notes
                  </span>
                </>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button onClick={() => void gameProcApi.refreshChanges()} style={{ fontSize: 11, padding: '2px 7px' }}>
                Refresh
              </button>
              <button onClick={() => setChangesOpen(false)} style={{ fontSize: 11, padding: '2px 7px' }}>
                Close
              </button>
            </div>
          </div>

          {gameProcApi.changes && gameProcApi.changes.files.length > 0 ? (
            <div className="mono" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
              {gameProcApi.changes.files.map((f) => (
                <span
                  key={`${f.status}-${f.path}`}
                  style={{
                    padding: '2px 7px',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 4,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <strong style={{ color: 'var(--accent)' }}>{f.status}</strong> {f.path}
                </span>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Working tree clean — no uncommitted file changes in {config.project}.
            </div>
          )}
        </div>
      )}

      {/* Main Tab Workspace */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>{children}</div>

      {/* Collapsible Live Game & Build Log Drawer */}
      {logsOpen && (
        <div
          style={{
            height: 210,
            borderTop: '1px solid var(--border-strong)',
            background: '#0b0d12',
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '5px 12px',
              background: 'var(--bg-panel)',
              borderBottom: '1px solid var(--border-subtle)',
              fontSize: 11,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong>Game &amp; Build Log</strong>
              <span className="mono" style={{ color: 'var(--text-muted)' }}>
                state: {gState} {gameProcApi.status.pid ? `(pid ${gameProcApi.status.pid})` : ''}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button onClick={() => void gameProcApi.clearLogs()} style={{ padding: '2px 7px', fontSize: 11 }}>
                Clear
              </button>
              <button onClick={() => setLogsOpen(false)} style={{ padding: '2px 7px', fontSize: 11 }}>
                Hide
              </button>
            </div>
          </div>
          <div
            className="mono"
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '6px 12px',
              fontSize: 11,
              lineHeight: 1.45,
            }}
          >
            {gameProcApi.status.logs.length === 0 ? (
              <div style={{ color: 'var(--text-muted)' }}>
                Click &ldquo;▶ Play Game&rdquo; in the top bar to build &amp; launch the native Bevy window with live logs.
              </div>
            ) : (
              gameProcApi.status.logs.map((line) => (
                <div
                  key={line.id}
                  style={{
                    color:
                      line.level === 'error'
                        ? '#ff7b72'
                        : line.level === 'warn'
                        ? '#e3b341'
                        : line.stream === 'system'
                        ? '#58d1eb'
                        : '#b7c2d6',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  <span style={{ color: '#586278', marginRight: 8 }}>{line.ts}</span>
                  {line.text}
                </div>
              ))
            )}
            <div ref={logEndRef} />
          </div>
        </div>
      )}

      {/* Live Local Command Output Toast */}
      {lastToast && (
        <div
          style={{
            position: 'fixed',
            right: 16,
            bottom: logsOpen ? 226 : 16,
            zIndex: 80,
            width: 440,
            maxWidth: '92vw',
            background: 'var(--bg-panel)',
            border: `1px solid ${lastToast.ok ? 'var(--status-approved)' : 'var(--status-redo)'}`,
            borderRadius: 'var(--radius-md)',
            padding: 12,
            boxShadow: '0 14px 36px rgba(0,0,0,0.6)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <strong style={{ color: lastToast.ok ? 'var(--status-approved)' : 'var(--status-redo)' }}>
              {lastToast.ok ? '✓' : '✕'} Action: {lastToast.action} ({lastToast.durationMs}ms)
            </strong>
            <button onClick={onDismissToast} style={{ padding: '2px 7px', fontSize: 11 }}>
              Dismiss
            </button>
          </div>
          <pre
            className="mono"
            style={{
              margin: 0,
              maxHeight: 160,
              overflow: 'auto',
              fontSize: 11,
              whiteSpace: 'pre-wrap',
              color: 'var(--text-secondary)',
              background: 'var(--bg-input)',
              padding: 8,
              borderRadius: 'var(--radius-sm)',
            }}
          >
            {[lastToast.stdout, lastToast.stderr].filter(Boolean).join('\n') || '(no output)'}
          </pre>
        </div>
      )}
    </div>
  );
};
