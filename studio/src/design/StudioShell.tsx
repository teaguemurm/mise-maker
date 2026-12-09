import React, { useEffect, useRef, useState } from 'react';
import type { CommandResult, StudioConfig } from '../shared/types.ts';
import { ProjectSwitcher } from './ProjectSwitcher.tsx';
import { ReviewInboxDrawer } from './ReviewInboxDrawer.tsx';
import type { BevyRemoteApi } from './useBevyRemote.ts';
import type { GameProcessApi } from './useGameProcess.ts';
import type { ProjectsApi } from './useProjects.ts';
import type { ReviewLedgerApi } from './useReviewLedger.ts';

export interface TabSummary {
  id: string;
  label: string;
  shortcut: string;
  badgeCount: number;
  isSettings?: boolean;
}

export interface StudioShellProps {
  config: StudioConfig;
  tabs: TabSummary[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  gameProcApi: GameProcessApi;
  projectsApi: ProjectsApi;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onOpenHotkeys: () => void;
  onRunAction: (action: string, params?: Record<string, unknown>) => Promise<CommandResult>;
  runningAction: string | null;
  lastToast: CommandResult | null;
  onDismissToast: () => void;
  children: React.ReactNode;
}

const RailIcon: React.FC<{ id: string }> = ({ id }) => {
  const common = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  if (id === 'assets') {
    return (
      <svg {...common}>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </svg>
    );
  }
  if (id === 'tuning') {
    return (
      <svg {...common}>
        <line x1="4" y1="6" x2="20" y2="6" />
        <circle cx="9" cy="6" r="2" fill="#0d0f14" />
        <line x1="4" y1="12" x2="20" y2="12" />
        <circle cx="15" cy="12" r="2" fill="#0d0f14" />
        <line x1="4" y1="18" x2="20" y2="18" />
        <circle cx="10" cy="18" r="2" fill="#0d0f14" />
      </svg>
    );
  }
  if (id === 'design') {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="9" />
        <polygon points="15.5,8.5 13.5,13.5 8.5,15.5 10.5,10.5" />
      </svg>
    );
  }
  if (id === 'sprites') {
    return (
      <svg {...common}>
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <polygon points="10,9 16,12 10,15" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (id === 'levels') {
    return (
      <svg {...common}>
        <polygon points="3,6 9,3 15,6 21,3 21,18 15,21 9,18 3,21" />
        <line x1="9" y1="3" x2="9" y2="18" />
        <line x1="15" y1="6" x2="15" y2="21" />
      </svg>
    );
  }
  if (id === 'combat') {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="9" />
        <polyline points="12,7 12,12 15.5,14" />
      </svg>
    );
  }
  if (id === 'captures') {
    return (
      <svg {...common}>
        <path d="M6 2v4M2 6h4" />
        <path d="M18 22v-4M22 18h-4" />
        <rect x="6" y="6" width="12" height="12" rx="1.5" />
        <circle cx="12" cy="12" r="2.5" />
      </svg>
    );
  }
  if (id === 'pipeline') {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="9" />
    </svg>
  );
};

function formatGenreLabel(raw: string): string {
  return raw
    .split('-')
    .map((w) => (w.toLowerCase() === '2d' || w.toLowerCase() === '3d' ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export const StudioShell: React.FC<StudioShellProps> = ({
  config,
  tabs,
  activeTabId,
  onSelectTab,
  ledgerApi,
  bevyApi,
  gameProcApi,
  projectsApi,
  onSwitchProject,
  onOpenNewGame,
  onOpenAttachProject,
  onOpenHotkeys,
  onRunAction,
  runningAction,
  lastToast,
  onDismissToast,
  children,
}) => {
  const [inboxOpen, setInboxOpen] = useState(false);
  const [bottomPanel, setBottomPanel] = useState<'none' | 'logs' | 'changes'>('none');
  const [toastExpanded, setToastExpanded] = useState(false);
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const prevErrCountRef = useRef(0);

  const gState = gameProcApi.status.state;
  const isRunning = gState === 'running' || gState === 'starting';

  useEffect(() => {
    if (gameProcApi.status.errorCount > prevErrCountRef.current) {
      setBottomPanel('logs');
    }
    prevErrCountRef.current = gameProcApi.status.errorCount;
  }, [gameProcApi.status.errorCount]);

  useEffect(() => {
    if (bottomPanel === 'logs') {
      logEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [bottomPanel, gameProcApi.status.logs.length]);

  useEffect(() => {
    if (lastToast && !lastToast.ok) {
      setToastExpanded(true);
    }
  }, [lastToast]);

  const primaryTabs = tabs.filter((t) => !t.isSettings);
  const settingsTab = tabs.find((t) => t.isSettings);
  const activeTab = tabs.find((t) => t.id === activeTabId);

  const totalQueueCount =
    ledgerApi.badges.assets +
    ledgerApi.badges.tuning +
    ledgerApi.badges.design +
    ledgerApi.badges.sprites +
    ledgerApi.badges.levels +
    ledgerApi.badges.combat +
    ledgerApi.badges.captures;

  const changedFileCount = gameProcApi.changes?.files.length || 0;

  return (
    <div style={{ display: 'flex', height: '100%', width: '100%', overflow: 'hidden' }}>
      {/* Slim Left Icon Rail (54px) */}
      <aside
        style={{
          width: 54,
          background: '#0d0f14',
          borderRight: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 0',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
          <div
            title={`${config.title} — Creative Studio`}
            style={{
              width: 30,
              height: 30,
              borderRadius: 7,
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
              fontSize: 15,
              marginBottom: 8,
            }}
          >
            ◆
          </div>

          {primaryTabs.map((tab) => {
            const active = tab.id === activeTabId;
            return (
              <button
                key={tab.id}
                onClick={() => onSelectTab(tab.id)}
                title={`${tab.label} (${tab.shortcut})`}
                className="ghost"
                style={{
                  position: 'relative',
                  width: 38,
                  height: 38,
                  padding: 0,
                  justifyContent: 'center',
                  borderRadius: 8,
                  background: active ? 'var(--bg-elevated)' : 'transparent',
                  color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                  borderColor: active ? 'var(--border-strong)' : 'transparent',
                }}
              >
                <RailIcon id={tab.id} />
                {tab.badgeCount > 0 && (
                  <span
                    style={{
                      position: 'absolute',
                      top: 4,
                      right: 4,
                      minWidth: 14,
                      height: 14,
                      padding: '0 3px',
                      borderRadius: 999,
                      background: 'var(--accent)',
                      color: '#0b0d10',
                      fontSize: 9,
                      fontWeight: 700,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {tab.badgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
          {settingsTab && (
            <button
              onClick={() => onSelectTab(settingsTab.id)}
              title={`Settings (${settingsTab.shortcut})`}
              className="ghost"
              style={{
                width: 38,
                height: 38,
                padding: 0,
                justifyContent: 'center',
                borderRadius: 8,
                background: activeTabId === settingsTab.id ? 'var(--bg-elevated)' : 'transparent',
                color: activeTabId === settingsTab.id ? 'var(--text-primary)' : 'var(--text-muted)',
                borderColor: activeTabId === settingsTab.id ? 'var(--border-strong)' : 'transparent',
              }}
            >
              <RailIcon id="pipeline" />
            </button>
          )}
          <button
            onClick={onOpenHotkeys}
            title="Keyboard Shortcuts (?)"
            className="ghost"
            style={{
              width: 34,
              height: 34,
              padding: 0,
              justifyContent: 'center',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            ?
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Ultra-Quiet Top Bar (44px, 3 elements only) */}
        <header
          style={{
            height: 44,
            padding: '0 16px',
            background: 'var(--bg-panel)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <ProjectSwitcher
              config={config}
              projectsApi={projectsApi}
              onSwitchProject={onSwitchProject}
              onOpenNewGame={onOpenNewGame}
              onOpenAttachProject={onOpenAttachProject}
            />
            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>/</span>
            <span style={{ color: 'var(--text-secondary)', fontSize: 13, fontWeight: 500 }}>
              {activeTab?.label || 'Studio'}
            </span>
            <span style={{ color: 'var(--text-muted)', fontSize: 11, marginLeft: 4 }}>
              {formatGenreLabel(config.genre)}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* Primary Play / Stop Control */}
            {!isRunning ? (
              <button
                className="primary"
                disabled={gameProcApi.busy}
                onClick={() => void gameProcApi.start()}
                title="Launch playable game window"
                style={{ padding: '5px 12px', fontSize: 12 }}
              >
                ▶ Play
              </button>
            ) : (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '2px 4px',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11,
                    padding: '0 6px',
                    color: bevyApi.connected ? 'var(--status-approved)' : 'var(--status-edit)',
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: bevyApi.connected ? 'var(--status-approved)' : 'var(--status-edit)',
                    }}
                  />
                  {bevyApi.connected ? 'Live' : 'Starting…'}
                </span>
                <button
                  className="ghost"
                  disabled={gameProcApi.busy}
                  onClick={() => void gameProcApi.restart()}
                  title="Restart game"
                  style={{ padding: '3px 6px', fontSize: 12 }}
                >
                  ↻
                </button>
                <button
                  className="ghost"
                  disabled={gameProcApi.busy}
                  onClick={() => void gameProcApi.stop()}
                  title="Stop game"
                  style={{ padding: '3px 7px', fontSize: 12, color: 'var(--status-redo)' }}
                >
                  ■ Stop
                </button>
              </div>
            )}

            {/* Review Queue Button */}
            <button
              onClick={() => setInboxOpen(true)}
              style={{ padding: '5px 11px', fontSize: 12 }}
              title="Open Review Queue & General Notes"
            >
              <span>Review Queue</span>
              {totalQueueCount > 0 && (
                <span className="pill pill-edit" style={{ padding: '1px 6px', fontSize: 10 }}>
                  {totalQueueCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Active Workspace */}
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>{children}</div>

        {/* Collapsible Bottom Drawer (Logs or Changes) */}
        {bottomPanel === 'logs' && (
          <div
            style={{
              height: 195,
              borderTop: '1px solid var(--border-strong)',
              background: '#0a0c10',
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
                <strong>Game Output</strong>
                <span className="mono" style={{ color: 'var(--text-muted)' }}>
                  {gState}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="ghost" onClick={() => void gameProcApi.clearLogs()} style={{ padding: '2px 7px', fontSize: 11 }}>
                  Clear
                </button>
                <button className="ghost" onClick={() => setBottomPanel('none')} style={{ padding: '2px 7px', fontSize: 11 }}>
                  ✕
                </button>
              </div>
            </div>
            <div
              className="mono"
              style={{ flex: 1, overflowY: 'auto', padding: '6px 12px', fontSize: 11, lineHeight: 1.45 }}
            >
              {gameProcApi.status.logs.length === 0 ? (
                <div style={{ color: 'var(--text-muted)' }}>
                  Press Play to launch the game and stream live output here.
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
                          : '#aeb8ca',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    <span style={{ color: '#525b6e', marginRight: 8 }}>{line.ts}</span>
                    {line.text}
                  </div>
                ))
              )}
              <div ref={logEndRef} />
            </div>
          </div>
        )}

        {bottomPanel === 'changes' && (
          <div
            style={{
              maxHeight: 190,
              borderTop: '1px solid var(--border-strong)',
              background: '#0e1117',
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
                padding: '6px 12px',
                background: 'var(--bg-panel)',
                borderBottom: '1px solid var(--border-subtle)',
                fontSize: 11,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong>Project Changes {gameProcApi.changes?.branch ? `(${gameProcApi.changes.branch})` : ''}</strong>
                {gameProcApi.changes && (
                  <span style={{ color: 'var(--text-muted)' }}>
                    {gameProcApi.changes.ledgerCounts.reReview} ready for re-review ·{' '}
                    {gameProcApi.changes.files.length} modified files
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="ghost" onClick={() => void gameProcApi.refreshChanges()} style={{ padding: '2px 7px', fontSize: 11 }}>
                  Refresh
                </button>
                <button className="ghost" onClick={() => setBottomPanel('none')} style={{ padding: '2px 7px', fontSize: 11 }}>
                  ✕
                </button>
              </div>
            </div>
            <div style={{ padding: '8px 12px', overflowY: 'auto' }}>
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
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Working tree is clean.</div>
              )}
            </div>
          </div>
        )}

        {/* Quiet Bottom Status Bar (28px) */}
        <footer
          style={{
            height: 28,
            padding: '0 10px',
            background: '#0d0f14',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
            color: 'var(--text-muted)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              className="ghost"
              onClick={() => void bevyApi.pollNow()}
              title={`Live game link (${bevyApi.url})`}
              style={{ padding: '2px 6px', fontSize: 11, color: bevyApi.connected ? 'var(--status-approved)' : 'var(--text-muted)' }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: bevyApi.connected ? 'var(--status-approved)' : '#4c5568',
                }}
              />
              {bevyApi.connected ? 'Live' : 'Idle'}
            </button>

            <button
              className={bottomPanel === 'logs' ? 'active' : 'ghost'}
              onClick={() => setBottomPanel((p) => (p === 'logs' ? 'none' : 'logs'))}
              style={{ padding: '2px 7px', fontSize: 11 }}
            >
              Logs
              {gameProcApi.status.errorCount > 0 && (
                <span style={{ color: 'var(--status-redo)', fontWeight: 700 }}>
                  ({gameProcApi.status.errorCount})
                </span>
              )}
            </button>

            <button
              className={bottomPanel === 'changes' ? 'active' : 'ghost'}
              onClick={() => {
                const next = bottomPanel === 'changes' ? 'none' : 'changes';
                setBottomPanel(next);
                if (next === 'changes') void gameProcApi.refreshChanges();
              }}
              style={{ padding: '2px 7px', fontSize: 11 }}
            >
              Changes{changedFileCount > 0 ? ` (${changedFileCount})` : ''}
            </button>

            {lastToast && (
              <button
                className="ghost"
                onClick={() => setToastExpanded((v) => !v)}
                style={{
                  padding: '2px 7px',
                  fontSize: 11,
                  color: lastToast.ok ? 'var(--status-approved)' : 'var(--status-redo)',
                }}
              >
                {lastToast.ok ? '✓' : '✕'} {lastToast.action} ({lastToast.durationMs}ms)
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <button
              className="ghost"
              disabled={runningAction !== null}
              onClick={() => void onRunAction('linter')}
              style={{ padding: '2px 7px', fontSize: 11 }}
            >
              {runningAction === 'linter' ? 'Checking…' : 'Run Checks'}
            </button>
            <button
              className="ghost"
              disabled={runningAction !== null}
              onClick={() => void onRunAction('capture-views')}
              style={{ padding: '2px 7px', fontSize: 11 }}
            >
              {runningAction === 'capture-views' ? 'Capturing…' : 'Take Screenshots'}
            </button>
            <button
              className="ghost"
              disabled={runningAction !== null}
              onClick={() => void onRunAction('rescan')}
              style={{ padding: '2px 7px', fontSize: 11 }}
            >
              {runningAction === 'rescan' ? 'Refreshing…' : 'Refresh Files'}
            </button>
          </div>
        </footer>
      </div>

      {/* Expandable Action Output Popover (only when clicked or on failure) */}
      {lastToast && toastExpanded && (
        <div
          style={{
            position: 'fixed',
            left: 66,
            bottom: 36,
            zIndex: 80,
            width: 460,
            maxWidth: '90vw',
            background: 'var(--bg-panel)',
            border: `1px solid ${lastToast.ok ? 'var(--border-strong)' : 'var(--status-redo)'}`,
            borderRadius: 'var(--radius-md)',
            padding: 12,
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <strong style={{ fontSize: 12, color: lastToast.ok ? 'var(--status-approved)' : 'var(--status-redo)' }}>
              {lastToast.ok ? '✓' : '✕'} {lastToast.action} ({lastToast.durationMs}ms)
            </strong>
            <div style={{ display: 'flex', gap: 4 }}>
              <button className="ghost" onClick={() => setToastExpanded(false)} style={{ padding: '2px 6px', fontSize: 11 }}>
                Hide
              </button>
              <button className="ghost" onClick={onDismissToast} style={{ padding: '2px 6px', fontSize: 11 }}>
                ✕
              </button>
            </div>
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

      {/* Slide-Over Review Queue Inbox */}
      <ReviewInboxDrawer
        open={inboxOpen}
        onClose={() => setInboxOpen(false)}
        ledgerApi={ledgerApi}
        onJumpToTab={onSelectTab}
      />
    </div>
  );
};
