import React, { useState } from 'react';
import type { CommandResult, StudioConfig } from '../shared/types.ts';
import type { BevyRemoteApi } from './useBevyRemote.ts';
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
  onOpenHotkeys,
  onRunAction,
  runningAction,
  lastToast,
  onDismissToast,
  children,
}) => {
  const [copied, setCopied] = useState(false);
  const [toolFbOpen, setToolFbOpen] = useState(false);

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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Top Studio Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '7px 12px',
          background: 'var(--bg-panel)',
          borderBottom: '1px solid var(--border-subtle)',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ fontSize: 14, letterSpacing: '0.02em' }}>
            <span style={{ color: 'var(--accent)' }}>◆</span> {config.title}
          </strong>
          <span className="pill pill-unreviewed" style={{ fontSize: 10 }}>
            {config.genre}
          </span>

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
                background: bevyApi.connected ? 'var(--status-approved)' : '#525b6e',
                display: 'inline-block',
              }}
            />
            {bevyApi.connected ? 'Bevy Live' : 'Bevy Offline'}
          </button>
        </div>

        {/* Allowlisted Safe Local Command Bar + AGY Handoff */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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
            {runningAction === 'capture-views' ? 'Capturing…' : 'Capture Bevy Views'}
          </button>

          <div style={{ width: 1, height: 18, background: 'var(--border-subtle)', margin: '0 2px' }} />

          <button
            className={toolFbOpen || ledgerApi.ledger.tool_feedback.trim() ? 'active' : ''}
            onClick={() => setToolFbOpen((v) => !v)}
            title="Leave feedback about the Director's Console tool itself"
          >
            Tool Feedback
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

      {/* Optional Tool Feedback Drawer */}
      {toolFbOpen && (
        <div
          style={{
            padding: '8px 12px',
            background: 'var(--bg-elevated)',
            borderBottom: '1px solid var(--border-strong)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <span style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 600, whiteSpace: 'nowrap' }}>
            Review Tool Feedback:
          </span>
          <input
            type="text"
            value={ledgerApi.ledger.tool_feedback}
            onChange={(e) => void ledgerApi.setToolFeedback(e.target.value)}
            placeholder="Suggest improvements to the Director's Console UI, hotkeys, or inspectors (auto-saved)..."
            style={{ flex: 1 }}
          />
          <button onClick={() => setToolFbOpen(false)}>Done</button>
        </div>
      )}

      {/* Main Tab Workspace */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>{children}</div>

      {/* Live Local Command Output Toast */}
      {lastToast && (
        <div
          style={{
            position: 'fixed',
            right: 16,
            bottom: 16,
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
