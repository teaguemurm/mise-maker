import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../shared/clipboard.ts';
import type { TabBadgeBreakdown } from '../shared/reviewQueue.ts';
import type { CommandResult, ProjectSummary, StudioConfig } from '../shared/types.ts';
import { ContextMenu, useContextMenu } from './ContextMenu.tsx';
import { LiveControlsMenu } from './LiveControlsMenu.tsx';
import { MiseMascot } from './MiseMascot.tsx';
import { MiseWordmark } from './MiseWordmark.tsx';
import { ProjectSwitcher } from './ProjectSwitcher.tsx';
import type { BevyRemoteApi } from './useBevyRemote.ts';
import type { GameProcessApi } from './useGameProcess.ts';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { OnboardingApi } from './useOnboarding.ts';
import type { ProjectsApi } from './useProjects.ts';
import type { ReviewLedgerApi } from './useReviewLedger.ts';
import { useTheme } from './useTheme.ts';

const OnboardingDrawer = lazy(() =>
  import('./OnboardingDrawer.tsx').then((m) => ({ default: m.OnboardingDrawer }))
);
const ReviewInboxDrawer = lazy(() =>
  import('./ReviewInboxDrawer.tsx').then((m) => ({ default: m.ReviewInboxDrawer }))
);

export interface TabSummary {
  id: string;
  label: string;
  shortcut: string;
  badgeCount: number;
  badgeBreakdown?: TabBadgeBreakdown;
  isSettings?: boolean;
  tier?: 'core' | 'lab' | 'custom';
  hasError?: boolean;
  errorMessage?: string;
}

export interface StudioShellProps {
  config: StudioConfig;
  tabs: TabSummary[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onNavigate?: (tabId: string, key?: string) => void;
  onHideTab?: (id: string) => void;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  gameProcApi: GameProcessApi;
  projectsApi: ProjectsApi;
  mcpStatusApi: McpStatusApi;
  onboarding: OnboardingApi;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onReturnToLauncher?: () => void;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onRequestRemoveProject: (project: ProjectSummary) => void;
  onRequestResetDemo?: (project: ProjectSummary) => void;
  onOpenHotkeys: () => void;
  onOpenFeedback?: (contextLabel: string) => void;
  onRunAction: (action: string, params?: Record<string, unknown>) => Promise<CommandResult>;
  runningAction: string | null;
  lastToast: CommandResult | null;
  onDismissToast: () => void;
  captureToast?: { rel: string; ts: number } | null;
  onDismissCaptureToast?: () => void;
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
  if (id === 'home') {
    return (
      <svg {...common}>
        <path d="M3 10.5L12 3l9 7.5" />
        <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
      </svg>
    );
  }
  if (id === 'review') {
    return (
      <svg {...common}>
        <rect x="4" y="3" width="16" height="18" rx="2" />
        <path d="M8 8h8" />
        <path d="M8 12h8" />
        <path d="M8 16h5" />
      </svg>
    );
  }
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
        <circle cx="9" cy="6" r="2" fill="var(--bg-rail)" />
        <line x1="4" y1="12" x2="20" y2="12" />
        <circle cx="15" cy="12" r="2" fill="var(--bg-rail)" />
        <line x1="4" y1="18" x2="20" y2="18" />
        <circle cx="10" cy="18" r="2" fill="var(--bg-rail)" />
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
  if (id === 'balance') {
    return (
      <svg {...common}>
        <polyline points="4,19 4,5" />
        <polyline points="4,19 20,19" />
        <circle cx="9" cy="14" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="13.5" cy="10.5" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="18" cy="7.5" r="1.6" fill="currentColor" stroke="none" />
        <path d="M8.5 14.5L13.5 10.5L18 7.5" opacity="0.55" />
      </svg>
    );
  }
  if (id === 'simulations') {
    return (
      <svg {...common}>
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <circle cx="8.5" cy="8.5" r="1.3" fill="currentColor" stroke="none" />
        <circle cx="15.5" cy="8.5" r="1.3" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
        <circle cx="8.5" cy="15.5" r="1.3" fill="currentColor" stroke="none" />
        <circle cx="15.5" cy="15.5" r="1.3" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (id === 'narrative') {
    return (
      <svg {...common}>
        <circle cx="6" cy="12" r="2.5" />
        <circle cx="18" cy="6.5" r="2.5" />
        <circle cx="18" cy="17.5" r="2.5" />
        <path d="M8.5 11L15.5 7.5" />
        <path d="M8.5 13L15.5 16.5" />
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
  if (id === 'performance') {
    return (
      <svg {...common}>
        <polyline points="2,13 6,13 9,5 13,19 16,10 18,13 22,13" />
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
  // Custom per-game tab icon (sparkle / module diamond)
  return (
    <svg {...common}>
      <path d="M12 3l2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z" />
    </svg>
  );
};

function isLikelyWebPlayCmd(cmd?: string[]): boolean {
  if (!cmd || cmd.length === 0) return false;
  const bin = cmd[0].toLowerCase();
  const joined = cmd.join(' ').toLowerCase();
  return (
    bin === 'node' ||
    bin === 'npm' ||
    bin === 'pnpm' ||
    bin === 'yarn' ||
    bin === 'bun' ||
    bin === 'npx' ||
    bin === 'vite' ||
    joined.includes('http.server') ||
    joined.includes('play.mjs')
  );
}

const ACTION_LABELS: Record<string, { ok: string; fail: string }> = {
  linter: { ok: 'Checks passed', fail: 'Checks failed' },
  verify: { ok: 'Smoke check passed', fail: 'Smoke check failed' },
  'capture-views': { ok: 'Screenshots captured', fail: 'Screenshot capture failed' },
  rescan: { ok: 'Files refreshed', fail: 'File refresh failed' },
};

function formatToastActionLabel(action: string, ok: boolean): string {
  const entry = ACTION_LABELS[action];
  if (entry) return ok ? entry.ok : entry.fail;
  return action;
}

const RAIL_STORAGE_KEY = 'mise-maker:rail-collapsed';

export const StudioShell: React.FC<StudioShellProps> = ({
  config,
  tabs,
  activeTabId,
  onSelectTab,
  onNavigate,
  onHideTab,
  ledgerApi,
  bevyApi,
  gameProcApi,
  projectsApi,
  mcpStatusApi,
  onboarding,
  onSwitchProject,
  onReturnToLauncher,
  onOpenNewGame,
  onOpenAttachProject,
  onRequestRemoveProject,
  onRequestResetDemo,
  onOpenHotkeys,
  onOpenFeedback,
  onRunAction,
  runningAction,
  lastToast,
  onDismissToast,
  captureToast,
  onDismissCaptureToast,
  children,
}) => {
  const [captureToastHovered, setCaptureToastHovered] = useState(false);

  useEffect(() => {
    if (!captureToast || captureToastHovered || !onDismissCaptureToast) return;
    const timer = window.setTimeout(() => {
      onDismissCaptureToast();
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [captureToast, captureToastHovered, onDismissCaptureToast]);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [bottomPanel, setBottomPanel] = useState<'none' | 'logs' | 'changes'>('none');
  const [logLevelFilter, setLogLevelFilter] = useState<'all' | 'error' | 'warn' | 'info' | 'unity' | 'godot'>('all');
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [logScaffoldMsg, setLogScaffoldMsg] = useState('');
  const [scaffoldingLogs, setScaffoldingLogs] = useState(false);
  const [toastExpanded, setToastExpanded] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(RAIL_STORAGE_KEY);
      if (saved === '1') return true;
      if (saved === '0') return false;
    } catch {
      // ignore storage restrictions
    }
    return typeof window !== 'undefined' && window.innerWidth <= 1100;
  });
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const prevErrCountRef = useRef(0);
  const pendingPopupRef = useRef<Window | null>(null);
  const ctxMenu = useContextMenu();
  const { isLight, toggleTheme } = useTheme();

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 1100px)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setRailCollapsed(true);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const toggleRail = () => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(RAIL_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  const gState = gameProcApi.status.state;
  const isRunning = gState === 'running' || gState === 'starting';
  const gameUrl = gameProcApi.status.url || null;
  const preflight = gameProcApi.status.preflight;
  const isEditorManaged = preflight?.status === 'editor-managed';
  const isUnityProject = config.engine === 'unity';
  const isGodotProject = config.engine === 'godot';
  const [copiedSetupCmd, setCopiedSetupCmd] = useState(false);
  const [openingUnity, setOpeningUnity] = useState(false);
  const [unityLaunchNotice, setUnityLaunchNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [openingGodot, setOpeningGodot] = useState(false);

  const handleOpenInGodot = async () => {
    setOpeningGodot(true);
    setUnityLaunchNotice(null);
    try {
      const res = await fetch('/api/godot/open-editor', { method: 'POST' });
      const data = (await res.json()) as { ok?: boolean; action?: string; message?: string };
      const text = data.message || (data.ok ? 'Switched to Godot Editor.' : 'Could not open Godot Editor.');
      setUnityLaunchNotice({ ok: Boolean(data.ok), text });
      window.setTimeout(() => {
        setUnityLaunchNotice((prev) => (prev?.text === text ? null : prev));
      }, data.ok ? 4000 : 7000);
    } catch (err) {
      setUnityLaunchNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to reach sidecar to open Godot Editor.',
      });
    } finally {
      setOpeningGodot(false);
    }
  };

  const handleOpenInUnity = async () => {
    setOpeningUnity(true);
    setUnityLaunchNotice(null);
    try {
      const res = await fetch('/api/unity/open-editor', { method: 'POST' });
      const data = (await res.json()) as { ok?: boolean; action?: string; message?: string };
      const text = data.message || (data.ok ? 'Switched to Unity Editor.' : 'Could not open Unity Editor.');
      setUnityLaunchNotice({ ok: Boolean(data.ok), text });
      window.setTimeout(() => {
        setUnityLaunchNotice((prev) => (prev?.text === text ? null : prev));
      }, data.ok ? 4000 : 7000);
    } catch (err) {
      setUnityLaunchNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to reach sidecar to open Unity Editor.',
      });
    } finally {
      setOpeningUnity(false);
    }
  };

  const handleRunSetup = async () => {
    if (!preflight?.setupCmd?.length) return;
    if (preflight.setupMode === 'runtime-install') {
      const ok = window.confirm(
        `Run "${preflight.setupCmd.join(' ')}" to install ${preflight.runtimeLabel}?\n\nYou can also cancel and run it manually in your terminal.`
      );
      if (!ok) return;
    }
    setBottomPanel('logs');
    await gameProcApi.runSetup(preflight.setupMode);
  };

  const handleCopySetupCmd = async (cmdText: string) => {
    const ok = await copyToClipboard(cmdText);
    if (ok) {
      setCopiedSetupCmd(true);
      window.setTimeout(() => setCopiedSetupCmd(false), 1600);
    }
  };

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

  useEffect(() => {
    return () => {
      if (pendingPopupRef.current && !pendingPopupRef.current.closed) {
        pendingPopupRef.current.close();
      }
      pendingPopupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (isSafeHttpUrl(gameUrl) && pendingPopupRef.current && !pendingPopupRef.current.closed) {
      pendingPopupRef.current.location.href = gameUrl;
      pendingPopupRef.current = null;
    }
  }, [gameUrl]);

  useEffect(() => {
    if ((gState === 'exited' || gState === 'stopped') && pendingPopupRef.current) {
      if (!pendingPopupRef.current.closed) pendingPopupRef.current.close();
      pendingPopupRef.current = null;
    }
  }, [gState]);

  const handlePlay = async () => {
    setBottomPanel('logs');
    let popup: Window | null = null;
    if (isLikelyWebPlayCmd(config.commands?.play)) {
      popup = window.open('', '_blank');
      if (popup) {
        try {
          popup.document.title = `Launching ${config.title}…`;
          popup.document.body.style.cssText =
            'margin:0;height:100vh;background:#141312;color:#f4efe6;display:flex;align-items:center;justify-content:center;font-family:"IBM Plex Sans",-apple-system,system-ui,sans-serif;font-size:14px;';
          popup.document.body.textContent = `Launching ${config.title}…`;
        } catch {
          // ignore cross-origin or restricted doc
        }
        pendingPopupRef.current = popup;
      }
    }
    try {
      const next = await gameProcApi.start();
      if (next?.url && isSafeHttpUrl(next.url)) {
        if (popup && !popup.closed) {
          popup.location.href = next.url;
          pendingPopupRef.current = null;
        } else {
          window.open(next.url, '_blank', 'noopener,noreferrer');
        }
      } else if (!next || next.state === 'exited' || next.state === 'stopped') {
        if (popup && !popup.closed) popup.close();
        pendingPopupRef.current = null;
        setBottomPanel('logs');
      }
    } catch {
      if (popup && !popup.closed) popup.close();
      pendingPopupRef.current = null;
      setBottomPanel('logs');
    }
  };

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

  const agentQueueCount = ledgerApi.inbox.counts.forAgent;
  const reVerifyCount = ledgerApi.inbox.counts.reVerify;
  const totalQueueCount = ledgerApi.inbox.counts.total;

  const changedFileCount = gameProcApi.changes?.files.length || 0;

  return (
    <div style={{ display: 'flex', height: '100%', width: '100%', overflow: 'hidden' }}>
      {/* Collapsible Left Navigation Sidebar (232px expanded, 56px icon rail collapsed — unified with stage canvas) */}
      <aside
        style={{
          width: railCollapsed ? 56 : 232,
          background: 'var(--bg-rail)',
          borderRight: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: railCollapsed ? 'center' : 'stretch',
          justifyContent: 'space-between',
          padding: railCollapsed ? '12px 0' : '12px 8px',
          flexShrink: 0,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: railCollapsed ? 'center' : 'stretch',
            gap: 4,
            minHeight: 0,
            overflowY: 'auto',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: railCollapsed ? 'center' : 'space-between',
              gap: 6,
              padding: railCollapsed ? '0 0 8px' : '0 4px 10px',
            }}
          >
            <button
              type="button"
              className="ghost"
              data-testid="rail-home-btn"
              onClick={onReturnToLauncher}
              title="Return to Welcome Launcher"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                minWidth: 0,
                padding: '2px 4px',
                border: 'none',
                background: 'transparent',
                cursor: onReturnToLauncher ? 'pointer' : 'default',
              }}
            >
              <MiseMascot mood={isRunning ? 'live' : 'default'} size={30} />
              {!railCollapsed && (
                <MiseWordmark
                  variant="rail"
                  subtitle={isRunning ? '● Live' : undefined}
                  subtitleColor={isRunning ? 'var(--status-redo)' : undefined}
                />
              )}
            </button>
            {!railCollapsed && (
              <button
                className="ghost icon-btn"
                onClick={toggleRail}
                title="Collapse sidebar to icons"
                aria-label="Collapse sidebar to icons"
                style={{ fontSize: 12, flexShrink: 0 }}
              >
                «
              </button>
            )}
          </div>

          {primaryTabs.map((tab) => {
            const active = tab.id === activeTabId;
            const bd = tab.badgeBreakdown || { reVerify: 0, forAgent: tab.badgeCount, total: tab.badgeCount };
            const hasVerify = bd.reVerify > 0;
            const hasAgent = bd.forAgent > 0;
            const badgeTooltipParts: string[] = [];
            if (hasVerify) badgeTooltipParts.push(`${bd.reVerify} ready for your sign-off`);
            if (hasAgent) badgeTooltipParts.push(`${bd.forAgent} queued for agent`);
            const tabTitle = [
              tab.shortcut ? `${tab.label} (${tab.shortcut})` : tab.label,
              badgeTooltipParts.length > 0 ? badgeTooltipParts.join(' · ') : null,
            ]
              .filter(Boolean)
              .join(' — ');
            return (
              <React.Fragment key={tab.id}>
              <button
                data-testid={`rail-tab-${tab.id}`}
                onClick={() => onSelectTab(tab.id)}
                onContextMenu={(e) =>
                  ctxMenu.openMenu(
                    e,
                    [
                      ...(tab.id !== activeTabId
                        ? [
                            {
                              id: 'open-tab',
                              label: `Switch to ${tab.label}`,
                              shortcut: tab.shortcut || undefined,
                              onSelect: () => onSelectTab(tab.id),
                            },
                          ]
                        : []),
                      ...(tab.tier === 'lab' && onHideTab
                        ? [
                            {
                              id: 'hide-tab',
                              label: `Hide "${tab.label}" Tab`,
                              danger: true,
                              separatorBefore: tab.id !== activeTabId,
                              onSelect: () => onHideTab(tab.id),
                            },
                          ]
                        : []),
                      {
                        id: 'toggle-rail',
                        label: railCollapsed ? 'Expand Sidebar (Show Labels)' : 'Collapse Sidebar to Icons',
                        separatorBefore: true,
                        onSelect: toggleRail,
                      },
                      ...(settingsTab
                        ? [
                            {
                              id: 'workspace-settings',
                              label: 'Manage Workspace Modules…',
                              onSelect: () => onSelectTab(settingsTab.id),
                            },
                          ]
                        : []),
                    ],
                    tab.label
                  )
                }
                title={tabTitle}
                className="rail-tab"
                data-active={active ? 'true' : 'false'}
                data-collapsed={railCollapsed ? 'true' : 'false'}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    minWidth: 0,
                    color: active ? 'var(--text-primary)' : 'var(--text-tertiary)',
                  }}
                >
                  <span style={{ display: 'inline-flex', flexShrink: 0 }}>
                    <RailIcon id={tab.id} />
                  </span>
                  {!railCollapsed && (
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: active ? 600 : 500,
                        color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {tab.label}
                    </span>
                  )}
                </span>

                {railCollapsed ? (
                  tab.hasError ? (
                    <span
                      data-testid={`rail-error-dot-${tab.id}`}
                      title={tab.errorMessage ? `Tab error: ${tab.errorMessage.split('\n')[0]}` : 'Tab has an error'}
                      style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: 'var(--status-redo)',
                      }}
                    />
                  ) : bd.total > 0 && (
                    <span
                      className="num"
                      title={badgeTooltipParts.join(' · ')}
                      style={{
                        position: 'absolute',
                        top: 4,
                        right: 4,
                        minWidth: 14,
                        height: 14,
                        padding: '0 3px',
                        borderRadius: 999,
                        background: 'var(--bg-elevated)',
                        border: `1px solid ${hasVerify ? 'var(--accent-cyan-border)' : 'var(--border-strong)'}`,
                        color: 'var(--text-primary)',
                        fontSize: 9.5,
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {bd.total}
                    </span>
                  )
                ) : (
                  (tab.shortcut || bd.total > 0 || tab.hasError) && (
                    <span className="rail-tab-meta">
                      {tab.shortcut && (
                        <span className="kbd rail-tab-kbd" aria-hidden="true">
                          {tab.shortcut}
                        </span>
                      )}
                      {tab.hasError && (
                        <span
                          data-testid={`rail-error-dot-${tab.id}`}
                          title={tab.errorMessage ? `Tab error: ${tab.errorMessage.split('\n')[0]}` : 'Tab has an error'}
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            background: 'var(--status-redo)',
                            flexShrink: 0,
                          }}
                        />
                      )}
                      {bd.total > 0 && (
                        <span
                          className="badge-neutral num"
                          data-testid={`rail-badge-${tab.id}`}
                          title={badgeTooltipParts.join(' · ')}
                          style={{
                            padding: '1px 6px',
                            fontSize: 11,
                            gap: 4,
                            flexShrink: 0,
                          }}
                        >
                          {hasVerify && (
                            <span
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: '50%',
                                background: 'var(--accent-cyan)',
                                flexShrink: 0,
                              }}
                            />
                          )}
                          {hasVerify && (
                            <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{bd.reVerify}</span>
                          )}
                          {hasVerify && hasAgent && <span style={{ color: 'var(--text-muted)' }}>·</span>}
                          {hasAgent && !hasVerify && (
                            <span
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: '50%',
                                background: 'var(--accent)',
                                flexShrink: 0,
                              }}
                            />
                          )}
                          {hasAgent && (
                            <span style={{ color: hasVerify ? 'var(--text-tertiary)' : 'var(--text-secondary)' }}>
                              {bd.forAgent}
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  )
                )}
              </button>
              {tab.id === 'review' && (
                <div
                  aria-hidden="true"
                  style={{
                    width: railCollapsed ? 28 : '100%',
                    height: 1,
                    background: 'var(--border-subtle)',
                    margin: '4px 0',
                    flexShrink: 0,
                  }}
                />
              )}
              </React.Fragment>
            );
          })}
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: railCollapsed ? 'center' : 'stretch',
            gap: 4,
            paddingTop: 8,
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          {settingsTab && (
            <button
              data-testid={`rail-tab-${settingsTab.id}`}
              onClick={() => onSelectTab(settingsTab.id)}
              title={`Settings (${settingsTab.shortcut})`}
              className="rail-tab"
              data-active={activeTabId === settingsTab.id ? 'true' : 'false'}
              data-collapsed={railCollapsed ? 'true' : 'false'}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <RailIcon id="pipeline" />
                {!railCollapsed && (
                  <span style={{ fontSize: 13, color: activeTabId === settingsTab.id ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                    Settings
                  </span>
                )}
              </span>
              {!railCollapsed && settingsTab.shortcut && (
                <span className="kbd rail-tab-kbd" aria-hidden="true">
                  {settingsTab.shortcut}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            data-testid="theme-toggle-btn"
            onClick={toggleTheme}
            title={isLight ? 'Switch to Matte Slate (Dark)' : 'Switch to Poster Light (Light)'}
            className="ghost"
            style={{
              width: railCollapsed ? 34 : '100%',
              height: 32,
              padding: railCollapsed ? 0 : '0 9px',
              justifyContent: railCollapsed ? 'center' : 'space-between',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 500,
              color: 'var(--text-muted)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <span style={{ width: 18, display: 'inline-flex', justifyContent: 'center' }}>
                {isLight ? (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                  </svg>
                ) : (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                  </svg>
                )}
              </span>
              {!railCollapsed && (
                <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>
                  {isLight ? 'Matte Slate' : 'Poster Light'}
                </span>
              )}
            </span>
          </button>
          <button
            type="button"
            data-testid="rail-quickstart-btn"
            onClick={() => {
              if (!onboarding.state.drawerOpen) setInboxOpen(false);
              onboarding.toggleDrawer();
            }}
            title={`Quickstart Guide (${onboarding.progress.completed}/${onboarding.progress.total})`}
            className="ghost"
            style={{
              width: railCollapsed ? 34 : '100%',
              height: 32,
              padding: railCollapsed ? 0 : '0 9px',
              justifyContent: railCollapsed ? 'center' : 'space-between',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 500,
              background: onboarding.state.drawerOpen ? 'var(--accent-soft)' : 'transparent',
              borderColor: onboarding.state.drawerOpen ? 'var(--accent-border)' : 'transparent',
              color: onboarding.state.drawerOpen ? 'var(--accent-text)' : 'var(--text-muted)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <span style={{ width: 18, display: 'inline-flex', justifyContent: 'center' }}>
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="9" />
                  <polygon points="15.5,8.5 13.5,13.5 8.5,15.5 10.5,10.5" />
                </svg>
              </span>
              {!railCollapsed && (
                <span
                  style={{
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: onboarding.state.drawerOpen ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  Quickstart
                </span>
              )}
            </span>
            {!railCollapsed && (
              <span
                className="mono"
                style={{
                  fontSize: 10,
                  color: onboarding.progress.allDone ? 'var(--status-approved)' : 'var(--text-muted)',
                  opacity: 0.9,
                }}
              >
                {onboarding.progress.allDone ? '✓' : `${onboarding.progress.completed}/${onboarding.progress.total}`}
              </span>
            )}
          </button>
          <button
            onClick={onOpenHotkeys}
            title="Keyboard Shortcuts (?)"
            className="ghost"
            style={{
              width: railCollapsed ? 34 : '100%',
              height: 32,
              padding: railCollapsed ? 0 : '0 9px',
              justifyContent: railCollapsed ? 'center' : 'space-between',
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--text-muted)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <span style={{ width: 18, textAlign: 'center', display: 'inline-block' }}>?</span>
              {!railCollapsed && <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>Shortcuts</span>}
            </span>
          </button>
          {onOpenFeedback && (
            <button
              type="button"
              data-testid="rail-feedback-btn"
              onClick={() => onOpenFeedback(`Studio · ${activeTab?.label || activeTabId}`)}
              title="Send Mise Maker Feedback or Report a Bug"
              className="ghost"
              style={{
                width: railCollapsed ? 34 : '100%',
                height: 32,
                padding: railCollapsed ? 0 : '0 9px',
                justifyContent: railCollapsed ? 'center' : 'space-between',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 500,
                color: 'var(--text-muted)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                <span style={{ width: 18, display: 'inline-flex', justifyContent: 'center' }}>
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                  </svg>
                </span>
                {!railCollapsed && <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>Feedback</span>}
              </span>
            </button>
          )}
          {railCollapsed && (
            <button
              className="ghost"
              onClick={toggleRail}
              title="Expand sidebar with labels"
              style={{
                width: 34,
                height: 28,
                padding: 0,
                justifyContent: 'center',
                borderRadius: 8,
                fontSize: 12,
                color: 'var(--text-muted)',
              }}
            >
              »
            </button>
          )}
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
              onReturnToLauncher={onReturnToLauncher}
              onOpenNewGame={onOpenNewGame}
              onOpenAttachProject={onOpenAttachProject}
              onRequestRemoveProject={onRequestRemoveProject}
              onRequestResetDemo={onRequestResetDemo}
            />
            <span style={{ color: 'var(--text-muted)', fontSize: 12, flexShrink: 0 }}>/</span>
            <span
              style={{
                color: 'var(--text-secondary)',
                fontSize: 13,
                fontWeight: 500,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {activeTab?.label || 'Studio'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {/* Primary Play / Stop / Editor-Managed Control */}
            {isEditorManaged ? (
              isUnityProject ? (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, position: 'relative' }}>
                  <button
                    type="button"
                    data-testid="topbar-editor-managed-badge"
                    className={bevyApi.connected ? 'ghost' : 'primary'}
                    disabled={openingUnity}
                    onClick={() => void handleOpenInUnity()}
                    title={
                      bevyApi.connected
                        ? `Switch to Unity Editor — Play Mode live${bevyApi.snapshot?.level_id ? ` (${bevyApi.snapshot.level_id})` : ''}`
                        : 'Switch to Unity Editor if open, or launch this project in Unity'
                    }
                    style={{
                      height: 28,
                      padding: '0 11px',
                      fontSize: 12,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      ...(bevyApi.connected
                        ? {
                            background: 'var(--bg-elevated)',
                            border: '1px solid var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }
                        : {}),
                    }}
                  >
                    {bevyApi.connected && (
                      <span
                        data-testid="topbar-editor-live-dot"
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: 99,
                          background: 'var(--status-approved)',
                          flexShrink: 0,
                        }}
                      />
                    )}
                    <span>
                      {openingUnity
                        ? 'Opening Unity…'
                        : bevyApi.connected
                          ? 'Unity Editor · Live'
                          : 'Open in Unity'}
                    </span>
                    <span style={{ fontSize: 11, opacity: 0.78 }}>↗</span>
                  </button>
                  {unityLaunchNotice && (
                    <div
                      role="status"
                      style={{
                        position: 'absolute',
                        top: 'calc(100% + 6px)',
                        right: 0,
                        zIndex: 60,
                        minWidth: 260,
                        maxWidth: 360,
                        padding: '8px 11px',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-elevated)',
                        border: `1px solid ${unityLaunchNotice.ok ? 'var(--status-approved)' : 'var(--status-redo)'}`,
                        boxShadow: 'var(--shadow-popover)',
                        fontSize: 12,
                        lineHeight: 1.45,
                        color: 'var(--text-primary)',
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span>{unityLaunchNotice.text}</span>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => setUnityLaunchNotice(null)}
                        aria-label="Dismiss Unity launch message"
                        style={{ padding: '0 4px', fontSize: 11, lineHeight: 1, flexShrink: 0 }}
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <span
                  data-testid="topbar-editor-managed-badge"
                  className="badge-neutral"
                  title={
                    bevyApi.connected
                      ? `Connected to ${preflight?.runtimeLabel || 'Editor'} Play Mode${bevyApi.snapshot?.level_id ? ` (${bevyApi.snapshot.level_id})` : ''} — remote Snap Now & live telemetry active.`
                      : preflight?.detail || 'Launch this game directly from its engine editor'
                  }
                  style={{
                    height: 28,
                    padding: '0 10px',
                    fontSize: 12,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  {bevyApi.connected && (
                    <span
                      data-testid="topbar-editor-live-dot"
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 99,
                        background: 'var(--status-approved)',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span>
                    {preflight?.runtimeLabel || 'Editor Play'}
                    {bevyApi.connected ? ' · Live' : ''}
                  </span>
                </span>
              )
            ) : !isRunning ? (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  data-testid="topbar-play-btn"
                  className="primary"
                  disabled={gameProcApi.busy}
                  onClick={() => void handlePlay()}
                  title={
                    preflight?.status === 'missing-runtime' || preflight?.status === 'missing-deps'
                      ? preflight.title
                      : 'Launch playable game'
                  }
                  style={{ padding: '4px 12px', fontSize: 12.5, height: 28 }}
                >
                  <span style={{ display: 'inline-block', transform: 'translateX(1px)', fontSize: 10 }}>▶</span>
                  <span>Play</span>
                </button>
                {isGodotProject && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', position: 'relative' }}>
                    <button
                      type="button"
                      data-testid="topbar-open-godot-btn"
                      className="ghost"
                      disabled={openingGodot}
                      onClick={() => void handleOpenInGodot()}
                      title="Open this project in Godot Editor (or focus running editor)"
                      style={{
                        height: 28,
                        padding: '0 10px',
                        fontSize: 12,
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-primary)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <span>{openingGodot ? 'Opening…' : 'Open in Godot'}</span>
                      <span style={{ fontSize: 11, opacity: 0.78 }}>↗</span>
                    </button>
                    {unityLaunchNotice && (
                      <div
                        role="status"
                        style={{
                          position: 'absolute',
                          top: 'calc(100% + 6px)',
                          right: 0,
                          zIndex: 60,
                          minWidth: 240,
                          maxWidth: 340,
                          padding: '8px 11px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-elevated)',
                          border: `1px solid ${unityLaunchNotice.ok ? 'var(--border-subtle)' : 'var(--status-redo)'}`,
                          boxShadow: '0 8px 24px rgba(0,0,0,0.28)',
                          fontSize: 11.5,
                          color: unityLaunchNotice.ok ? 'var(--text-primary)' : 'var(--status-redo)',
                        }}
                      >
                        {unityLaunchNotice.text}
                      </div>
                    )}
                  </div>
                )}
              </div>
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
                {gState === 'starting' && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      padding: '0 6px',
                      color: 'var(--status-edit)',
                    }}
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: 'var(--status-edit)',
                      }}
                    />
                    Starting…
                  </span>
                )}
                {isSafeHttpUrl(gameUrl) && (
                  <a
                    href={gameUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`Open ${gameUrl} in a new tab`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      padding: '3px 7px',
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      textDecoration: 'none',
                      borderRadius: 4,
                      background: 'var(--surface-tint)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    Open ↗
                  </a>
                )}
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
                  onClick={() => {
                    void gameProcApi.stop().then(() => {
                      void bevyApi.pollNow();
                    });
                  }}
                  title="Stop game"
                  style={{ padding: '3px 7px', fontSize: 12, color: 'var(--status-redo)' }}
                >
                  ■ Stop
                </button>
              </div>
            )}

            {/* Tab-Agnostic Live Runtime Controls */}
            <LiveControlsMenu
              bevyApi={bevyApi}
              isGameRunning={isRunning}
              busy={gameProcApi.busy}
              onPlay={() => void handlePlay()}
            />

            {/* Review Queue Button (Quiet neutral chrome with tiny semantic count chips) */}
            <button
              data-testid="topbar-review-queue-btn"
              onClick={() => {
                onboarding.closeDrawer();
                onboarding.markAutoSteps({ 'review-handoff': true });
                setInboxOpen(true);
              }}
              style={{
                padding: '4px 10px',
                height: 28,
                fontSize: 12,
                gap: 6,
              }}
              title="Open Review Queue — Your Review (sign-off) & Agent Queue"
            >
              <span>Review Queue</span>
              {reVerifyCount > 0 && (
                <span
                  data-testid="reverify-badge"
                  className="badge-neutral num"
                  title={`${reVerifyCount} ready for your sign-off`}
                  style={{ padding: '1px 6px', fontSize: 10.5, gap: 4 }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: 'var(--accent-cyan)',
                    }}
                  />
                  <span>{reVerifyCount} to verify</span>
                </span>
              )}
              {agentQueueCount > 0 && (
                <span
                  data-testid="agent-queue-badge"
                  className="badge-neutral num"
                  title={`${agentQueueCount} queued for your coding agent`}
                  style={{ padding: '1px 6px', fontSize: 10.5, gap: 4 }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: 'var(--accent)',
                    }}
                  />
                  <span>{agentQueueCount} for agent</span>
                </span>
              )}
              {totalQueueCount === 0 && (
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                  0
                </span>
              )}
            </button>
          </div>
        </header>

        {/* Active Workspace */}
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>{children}</div>

        {/* Collapsible Bottom Drawer (Logs or Changes) */}
        {bottomPanel === 'logs' && (() => {
          const allLogs = gameProcApi.status.logs;
          const errCount = allLogs.filter((l) => l.level === 'error').length;
          const warnCount = allLogs.filter((l) => l.level === 'warn').length;
          const infoCount = allLogs.filter((l) => l.level === 'info').length;
          const unityCount = allLogs.filter((l) => l.stream === 'unity').length;
          const godotCount = allLogs.filter((l) => l.stream === 'godot').length;
          const isUnityProj = config?.engine === 'unity';
          const isGodotProj = config?.engine === 'godot';
          const visibleLogs =
            logLevelFilter === 'all'
              ? allLogs
              : logLevelFilter === 'unity'
                ? allLogs.filter((l) => l.stream === 'unity')
                : logLevelFilter === 'godot'
                  ? allLogs.filter((l) => l.stream === 'godot')
                  : allLogs.filter((l) => l.level === logLevelFilter);

          const handleCopyLogs = async () => {
            try {
              const text = visibleLogs.map((l) => `${l.ts} [${l.level}/${l.stream}] ${l.text}`).join('\n');
              await navigator.clipboard.writeText(text);
              setCopiedLogs(true);
              window.setTimeout(() => setCopiedLogs(false), 1600);
            } catch {
              // ignore clipboard errors
            }
          };

          const handleScaffoldLogStream = async () => {
            setScaffoldingLogs(true);
            setLogScaffoldMsg('');
            try {
              const resp = await fetch('/api/unity/scaffold-bridge', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ bridge: false, logStream: true }),
              });
              const data = (await resp.json()) as { created?: string[]; skipped?: string[]; error?: string };
              if (resp.ok) {
                if (data.created && data.created.length > 0) {
                  setLogScaffoldMsg(`Created ${data.created.join(', ')} — focus Unity Editor to start streaming logs.`);
                } else {
                  setLogScaffoldMsg('MiseLogStream.cs is already installed — open or focus Unity Editor to stream logs.');
                }
              } else {
                setLogScaffoldMsg(data.error || 'Failed to scaffold MiseLogStream.cs');
              }
            } catch (err) {
              setLogScaffoldMsg(err instanceof Error ? err.message : 'Failed to scaffold MiseLogStream.cs');
            } finally {
              setScaffoldingLogs(false);
            }
          };

          return (
          <div
            data-testid="game-logs-drawer"
            style={{
              height: 210,
              borderTop: '1px solid var(--border-strong)',
              background: 'var(--bg-terminal)',
              color: 'var(--text-terminal)',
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
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong>{isUnityProj ? 'Unity & Game Logs' : 'Game Output'}</strong>
                <span className="mono" style={{ color: 'var(--text-muted)' }}>
                  {isUnityProj && allLogs.some((l) => l.stream === 'unity') ? 'unity stream' : gState}
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 4 }}>
                  <button
                    type="button"
                    data-testid="logs-filter-all"
                    className={logLevelFilter === 'all' ? 'active' : 'ghost'}
                    onClick={() => setLogLevelFilter('all')}
                    style={{ padding: '1px 6px', fontSize: 10.5 }}
                  >
                    All ({allLogs.length})
                  </button>
                  <button
                    type="button"
                    data-testid="logs-filter-error"
                    className={logLevelFilter === 'error' ? 'active' : 'ghost'}
                    onClick={() => setLogLevelFilter('error')}
                    style={{
                      padding: '1px 6px',
                      fontSize: 10.5,
                      color: errCount > 0 && logLevelFilter !== 'error' ? 'var(--status-redo)' : undefined,
                    }}
                  >
                    Errors ({errCount})
                  </button>
                  <button
                    type="button"
                    data-testid="logs-filter-warn"
                    className={logLevelFilter === 'warn' ? 'active' : 'ghost'}
                    onClick={() => setLogLevelFilter('warn')}
                    style={{
                      padding: '1px 6px',
                      fontSize: 10.5,
                      color: warnCount > 0 && logLevelFilter !== 'warn' ? 'var(--accent-text)' : undefined,
                    }}
                  >
                    Warnings ({warnCount})
                  </button>
                  <button
                    type="button"
                    data-testid="logs-filter-info"
                    className={logLevelFilter === 'info' ? 'active' : 'ghost'}
                    onClick={() => setLogLevelFilter('info')}
                    style={{ padding: '1px 6px', fontSize: 10.5 }}
                  >
                    Info ({infoCount})
                  </button>
                  {isUnityProj && (
                    <button
                      type="button"
                      data-testid="logs-filter-unity"
                      className={logLevelFilter === 'unity' ? 'active' : 'ghost'}
                      onClick={() => setLogLevelFilter('unity')}
                      style={{ padding: '1px 6px', fontSize: 10.5 }}
                    >
                      Unity ({unityCount})
                    </button>
                  )}
                  {isGodotProj && (
                    <button
                      type="button"
                      data-testid="logs-filter-godot"
                      className={logLevelFilter === 'godot' ? 'active' : 'ghost'}
                      onClick={() => setLogLevelFilter('godot')}
                      style={{ padding: '1px 6px', fontSize: 10.5 }}
                    >
                      Godot ({godotCount})
                    </button>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {(gameProcApi.status.needsInstall || preflight?.status === 'missing-deps') && preflight?.setupCmd && (
                  <button
                    className="primary"
                    disabled={gameProcApi.busy}
                    onClick={() => void handleRunSetup()}
                    style={{ padding: '2px 8px', fontSize: 11 }}
                  >
                    {gameProcApi.busy ? 'Running Setup…' : preflight.setupLabel || 'Install Dependencies'}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="logs-copy-btn"
                  className="ghost"
                  disabled={visibleLogs.length === 0}
                  onClick={() => void handleCopyLogs()}
                  style={{ padding: '2px 7px', fontSize: 11 }}
                >
                  {copiedLogs ? 'Copied ✓' : 'Copy'}
                </button>
                <button className="ghost" onClick={() => void gameProcApi.clearLogs()} style={{ padding: '2px 7px', fontSize: 11 }}>
                  Clear
                </button>
                <button className="ghost" onClick={() => setBottomPanel('none')} style={{ padding: '2px 7px', fontSize: 11 }}>
                  ✕
                </button>
              </div>
            </div>
            {preflight && (preflight.status === 'missing-runtime' || preflight.status === 'missing-deps') && (
              <div
                data-testid="game-preflight-banner"
                style={{
                  padding: '8px 12px',
                  background: 'var(--bg-elevated)',
                  borderBottom: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                  fontSize: 11.5,
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ color: 'var(--text-primary)' }}>{preflight.title}</strong>
                    <span className="badge-neutral" style={{ fontSize: 10.5 }}>
                      All Studio tabs still work
                    </span>
                  </div>
                  <span style={{ color: 'var(--text-secondary)' }}>{preflight.detail}</span>
                  {preflight.installHintCmd && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                      <code
                        className="mono"
                        style={{
                          padding: '2px 7px',
                          borderRadius: 'var(--radius-xs)',
                          background: 'var(--bg-input)',
                          border: '1px solid var(--border-subtle)',
                          fontSize: 11,
                          color: 'var(--text-primary)',
                        }}
                      >
                        {preflight.installHintCmd}
                      </code>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => void handleCopySetupCmd(preflight.installHintCmd!)}
                        style={{ padding: '2px 7px', fontSize: 11 }}
                      >
                        {copiedSetupCmd ? 'Copied ✓' : 'Copy'}
                      </button>
                      {isSafeHttpUrl(preflight.docsUrl) && (
                        <a
                          href={preflight.docsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ fontSize: 11, color: 'var(--text-secondary)', textDecoration: 'underline' }}
                        >
                          Download ↗
                        </a>
                      )}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  {preflight.setupCmd && (
                    <button
                      type="button"
                      data-testid="preflight-run-setup-btn"
                      className="primary"
                      disabled={gameProcApi.busy}
                      onClick={() => void handleRunSetup()}
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                    >
                      {gameProcApi.busy ? 'Running…' : preflight.setupLabel || 'Run Setup Command'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="ghost"
                    disabled={gameProcApi.busy}
                    onClick={() => void gameProcApi.refreshPreflight()}
                    style={{ padding: '4px 8px', fontSize: 11.5, border: '1px solid var(--border-subtle)' }}
                  >
                    Re-check
                  </button>
                </div>
              </div>
            )}
            <div
              className="mono"
              style={{ flex: 1, overflowY: 'auto', padding: '6px 12px', fontSize: 11, lineHeight: 1.45 }}
            >
              {visibleLogs.length === 0 ? (
                <div style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span>
                    {allLogs.length > 0
                      ? `No ${logLevelFilter} logs yet.`
                      : isUnityProj
                        ? 'Waiting for Unity logs — open the project in Unity Editor (with MiseLogStream.cs) or enter Play Mode to stream logs live here.'
                        : 'Press Play to launch the game and stream live output here.'}
                  </span>
                  {allLogs.length === 0 && isUnityProj && (
                    <button
                      type="button"
                      data-testid="logs-scaffold-unity-btn"
                      className="ghost"
                      disabled={scaffoldingLogs}
                      onClick={() => void handleScaffoldLogStream()}
                      style={{ padding: '2px 8px', fontSize: 10.5, border: '1px solid var(--border-subtle)', color: 'var(--text-terminal)' }}
                    >
                      {scaffoldingLogs ? 'Scaffolding…' : 'Scaffold MiseLogStream.cs'}
                    </button>
                  )}
                  {logScaffoldMsg && <span style={{ color: 'var(--status-approved)' }}>{logScaffoldMsg}</span>}
                </div>
              ) : (
                visibleLogs.map((line) => (
                  <div
                    key={line.id}
                    data-testid={`log-line-${line.stream}`}
                    style={{
                      color:
                        line.level === 'error'
                          ? 'var(--log-error)'
                          : line.level === 'warn'
                          ? 'var(--log-warn)'
                          : line.stream === 'system'
                          ? 'var(--log-system)'
                          : 'var(--text-terminal)',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    <span style={{ color: 'var(--text-terminal-ts)', marginRight: 8 }}>{line.ts}</span>
                    {line.stream === 'browser' && (
                      <span
                        style={{
                          color: 'var(--log-browser)',
                          background: 'var(--log-browser-soft)',
                          borderRadius: 4,
                          padding: '0 4px',
                          marginRight: 6,
                          fontSize: 10,
                        }}
                      >
                        browser
                      </span>
                    )}
                    {line.stream === 'unity' && (
                      <span
                        style={{
                          color: 'var(--log-unity)',
                          background: 'var(--log-unity-soft)',
                          borderRadius: 4,
                          padding: '0 4px',
                          marginRight: 6,
                          fontSize: 10,
                        }}
                      >
                        unity
                      </span>
                    )}
                    {line.stream === 'godot' && (
                      <span
                        style={{
                          color: 'var(--text-secondary)',
                          background: 'var(--surface-tint)',
                          borderRadius: 4,
                          padding: '0 4px',
                          marginRight: 6,
                          fontSize: 10,
                        }}
                      >
                        godot
                      </span>
                    )}
                    {line.text}
                  </div>
                ))
              )}
              <div ref={logEndRef} />
            </div>
          </div>
          );
        })()}

        {bottomPanel === 'changes' && (
          <div
            style={{
              maxHeight: 190,
              borderTop: '1px solid var(--border-strong)',
              background: 'var(--bg-app)',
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
                  <span className="num" style={{ color: 'var(--text-tertiary)' }}>
                    {gameProcApi.changes.ledgerCounts.reReview} ready to verify,{' '}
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
                      <strong style={{ color: 'var(--accent-text)' }}>{f.status}</strong> {f.path}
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
            background: 'var(--bg-rail)',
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
                  background: bevyApi.connected ? 'var(--status-approved)' : 'var(--status-idle-dot)',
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
                className="ghost num"
                onClick={() => setToastExpanded((v) => !v)}
                style={{
                  padding: '2px 8px',
                  fontSize: 11,
                  color: lastToast.ok ? 'var(--status-approved)' : 'var(--status-redo)',
                }}
              >
                {lastToast.ok ? '✓' : '✕'} {formatToastActionLabel(lastToast.action, lastToast.ok)} ({lastToast.durationMs}ms)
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

      {/* Global Game-Agnostic "Capture saved" Toast Popup (all engines & tabs) */}
      {captureToast && (
        <div
          data-testid="studio-capture-toast"
          role="status"
          aria-live="polite"
          onMouseEnter={() => setCaptureToastHovered(true)}
          onMouseLeave={() => setCaptureToastHovered(false)}
          style={{
            position: 'fixed',
            right: 16,
            bottom: 38,
            zIndex: 85,
            width: 348,
            maxWidth: 'calc(100vw - 32px)',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-md)',
            padding: '10px 12px',
            boxShadow: 'var(--shadow-popover)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div
            className="img-frame"
            style={{
              width: 60,
              height: 38,
              flexShrink: 0,
              background: 'var(--bg-input)',
              overflow: 'hidden',
              borderRadius: 'var(--radius-sm)',
            }}
          >
            {/\.(mp4|webm|mov)$/i.test(captureToast.rel) ? (
              <video
                src={`/api/files/capture/${captureToast.rel.split('/').map(encodeURIComponent).join('/')}?t=${captureToast.ts}`}
                muted
                preload="metadata"
                playsInline
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', pointerEvents: 'none' }}
              />
            ) : (
              <img
                src={`/api/files/capture/${captureToast.rel.split('/').map(encodeURIComponent).join('/')}?t=${captureToast.ts}`}
                alt={captureToast.rel}
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: 'var(--status-approved)',
                  flexShrink: 0,
                }}
              />
              <strong style={{ fontSize: 12, color: 'var(--text-primary)' }}>Capture saved</strong>
            </div>
            <span
              className="mono"
              title={captureToast.rel}
              style={{
                fontSize: 10.5,
                color: 'var(--text-tertiary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {captureToast.rel.split('/').pop()}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="studio-capture-toast-inspect"
              onClick={() => {
                const rel = captureToast.rel;
                onDismissCaptureToast?.();
                onNavigate?.('captures', rel);
              }}
              style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
            >
              Inspect →
            </button>
            <button
              type="button"
              className="ghost"
              aria-label="Dismiss capture notification"
              onClick={() => onDismissCaptureToast?.()}
              style={{ padding: '2px 5px', fontSize: 11, color: 'var(--text-muted)' }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Expandable Action Output Popover (only when clicked or on failure) */}
      {lastToast && toastExpanded && (
        <div
          style={{
            position: 'fixed',
            right: 16,
            bottom: captureToast ? 108 : 38,
            zIndex: 80,
            width: lastToast.ok ? 348 : 440,
            maxWidth: 'calc(100vw - 32px)',
            background: 'var(--bg-elevated)',
            border: `1px solid ${lastToast.ok ? 'var(--border-strong)' : 'var(--status-redo-border)'}`,
            borderRadius: 'var(--radius-md)',
            padding: 12,
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <MiseMascot mood={lastToast.ok ? 'approve' : 'alarm'} size={26} />
              <strong className="num" style={{ fontSize: 12, color: lastToast.ok ? 'var(--status-approved)' : 'var(--status-redo)' }}>
                {lastToast.ok ? '✓' : '✕'} {formatToastActionLabel(lastToast.action, lastToast.ok)} ({lastToast.durationMs}ms)
              </strong>
            </div>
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

      {/* Non-Blocking Quickstart Drawer & First-Visit Floating Pill */}
      {(onboarding.state.drawerOpen || (!onboarding.state.workspacePromptDismissed && !onboarding.progress.allDone)) && (
        <Suspense fallback={null}>
          <OnboardingDrawer
            config={config}
            toolRoot={projectsApi.toolRoot}
            onboarding={onboarding}
            mcpStatusApi={mcpStatusApi}
            isGameRunning={isRunning}
            hasCaptureToast={Boolean(captureToast)}
            onPlayGame={handlePlay}
            onOpenUnityEditor={isUnityProject ? () => void handleOpenInUnity() : undefined}
            openingUnity={openingUnity}
            onSelectTab={onSelectTab}
            onOpenReviewQueue={() => {
              onboarding.closeDrawer();
              onboarding.markAutoSteps({ 'review-handoff': true });
              setInboxOpen(true);
            }}
            onOpenNewGame={onOpenNewGame}
            onOpenAttachProject={onOpenAttachProject}
            onOpenHotkeys={onOpenHotkeys}
          />
        </Suspense>
      )}

      {/* Dual-Column Review Queue Slide-Over Drawer */}
      {inboxOpen && (
        <Suspense fallback={null}>
          <ReviewInboxDrawer
            open={inboxOpen}
            onClose={() => setInboxOpen(false)}
            ledgerApi={ledgerApi}
            mcpStatusApi={mcpStatusApi}
            onJumpToTab={onSelectTab}
            onNavigate={onNavigate}
            onOpenFullReview={() => {
              setInboxOpen(false);
              onSelectTab('review');
            }}
            onRunAction={onRunAction}
            runningAction={runningAction}
          />
        </Suspense>
      )}
      <ContextMenu {...ctxMenu.menuProps} />
    </div>
  );
};
