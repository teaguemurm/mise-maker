import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileBrowserModalHost } from './design/FileBrowserModal.tsx';
import { subscribeSse } from './design/sseHub.ts';
import { StudioShell } from './design/StudioShell.tsx';
import { TabErrorBoundary } from './design/TabErrorBoundary.tsx';
import { useBevyRemote } from './design/useBevyRemote.ts';
import { useCustomTabs } from './design/useCustomTabs.ts';
import { useGameProcess } from './design/useGameProcess.ts';
import { useHotkeys } from './design/useHotkeys.ts';
import { type McpStatusApi, useMcpStatus } from './design/useMcpStatus.ts';
import { type OnboardingApi, useOnboarding } from './design/useOnboarding.ts';
import { usePipelineConfig } from './design/usePipelineConfig.ts';
import { type ProjectsApi, useProjects } from './design/useProjects.ts';
import { useReviewLedger } from './design/useReviewLedger.ts';
import type { WizardStep } from './design/WelcomeSetupWizard.tsx';
import type { FeedbackCrashContext } from './shared/feedback.ts';
import type {
  CaptureHotkeyConfig,
  CommandResult,
  ProjectSummary,
  RemoveProjectResponse,
  ResetDemoResponse,
  StudioConfig,
  TabNavigationFilter,
  TabNavigationTarget,
} from './shared/types.ts';
import { resolveActiveTabs } from './tabs/registry.ts';

const AttachProjectModal = lazy(() =>
  import('./design/AttachProjectModal.tsx').then((m) => ({ default: m.AttachProjectModal }))
);
const FeedbackModal = lazy(() =>
  import('./design/FeedbackModal.tsx').then((m) => ({ default: m.FeedbackModal }))
);
const HotkeyHelpModal = lazy(() =>
  import('./design/HotkeyHelpModal.tsx').then((m) => ({ default: m.HotkeyHelpModal }))
);
const NewGameModal = lazy(() =>
  import('./design/NewGameModal.tsx').then((m) => ({ default: m.NewGameModal }))
);
const RemoveProjectModal = lazy(() =>
  import('./design/RemoveProjectModal.tsx').then((m) => ({ default: m.RemoveProjectModal }))
);
const ResetDemoModal = lazy(() =>
  import('./design/ResetDemoModal.tsx').then((m) => ({ default: m.ResetDemoModal }))
);
const WelcomeScreen = lazy(() =>
  import('./design/WelcomeScreen.tsx').then((m) => ({ default: m.WelcomeScreen }))
);

interface StudioWorkspaceProps {
  config: StudioConfig;
  projectsApi: ProjectsApi;
  mcpStatusApi: McpStatusApi;
  onboarding: OnboardingApi;
  modalOpen: boolean;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onReturnToLauncher: () => void;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onRequestRemoveProject: (project: ProjectSummary) => void;
  onRequestResetDemo: (project: ProjectSummary) => void;
  onOpenFeedback: (contextLabel: string, crash?: FeedbackCrashContext | null) => void;
  updateCaptureConfig: (patch: Partial<CaptureHotkeyConfig>) => Promise<void>;
  updateTabsConfig: (tabs: string[]) => Promise<void>;
  updateAssetsIgnoreConfig: (patterns: string[]) => Promise<{ assetsTotal?: number; ignoredAssets?: number }>;
}

const StudioWorkspace: React.FC<StudioWorkspaceProps> = ({
  config,
  projectsApi,
  mcpStatusApi,
  onboarding,
  modalOpen,
  onSwitchProject,
  onReturnToLauncher,
  onOpenNewGame,
  onOpenAttachProject,
  onRequestRemoveProject,
  onRequestResetDemo,
  onOpenFeedback,
  updateCaptureConfig,
  updateTabsConfig,
  updateAssetsIgnoreConfig,
}) => {
  const [activeTabId, setActiveTabId] = useState('home');
  const [navigationTarget, setNavigationTarget] = useState<TabNavigationTarget | null>(null);
  const [hotkeysOpen, setHotkeysOpen] = useState(false);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [lastToast, setLastToast] = useState<CommandResult | null>(null);
  const [captureToast, setCaptureToast] = useState<{ rel: string; ts: number } | null>(null);
  const lastCaptureToastRef = useRef<{ rel: string; at: number } | null>(null);

  const ledgerApi = useReviewLedger({ title: config.title, gameDir: config.gameDir });
  const bevyApi = useBevyRemote();
  const gameProcApi = useGameProcess();
  const pipelineApi = usePipelineConfig();
  const customTabsApi = useCustomTabs();
  const initialLedgerStampRef = useRef<string | null>(null);

  // Auto-detect onboarding progress from live studio state
  useEffect(() => {
    onboarding.markAutoSteps({ 'open-project': true });
    onboarding.completeWelcomeSetup();
  }, [onboarding.markAutoSteps, onboarding.completeWelcomeSetup]);

  useEffect(() => {
    if (gameProcApi.status.state === 'running' || bevyApi.connected) {
      onboarding.markAutoSteps({ 'play-game': true });
    }
  }, [gameProcApi.status.state, bevyApi.connected, onboarding.markAutoSteps]);

  useEffect(() => {
    if (activeTabId === 'review') {
      onboarding.markAutoSteps({ 'review-handoff': true });
    }
  }, [activeTabId, onboarding.markAutoSteps]);

  useEffect(() => {
    if (ledgerApi.loading) return;
    const stamp = ledgerApi.ledger.updated_at || '';
    if (initialLedgerStampRef.current === null) {
      initialLedgerStampRef.current = stamp;
      return;
    }
    if (stamp && stamp !== initialLedgerStampRef.current) {
      onboarding.markAutoSteps({ 'capture-and-annotate': true });
    }
  }, [ledgerApi.loading, ledgerApi.ledger.updated_at, onboarding.markAutoSteps]);

  // Global game-agnostic "Capture saved" popup listener across all Studio tabs & game engines
  useEffect(() => {
    const unsub = subscribeSse(
      '/api/captures/events',
      (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type?: string; rel?: string; ts?: number };
          if (msg.type !== 'added_or_updated' || !msg.rel) return;
          const cleanRel = String(msg.rel).replace(/\\/g, '/').replace(/^\/+/, '');
          if (!cleanRel || cleanRel.startsWith('_archive/') || cleanRel.startsWith('_crops/')) return;
          const now = Date.now();
          if (
            lastCaptureToastRef.current &&
            lastCaptureToastRef.current.rel === cleanRel &&
            now - lastCaptureToastRef.current.at < 2200
          ) {
            return;
          }
          lastCaptureToastRef.current = { rel: cleanRel, at: now };
          setCaptureToast({ rel: cleanRel, ts: msg.ts || now });
        } catch {
          // ignore malformed SSE payload
        }
      },
      'capture'
    );
    return unsub;
  }, []);

  const tabs = useMemo(
    () => resolveActiveTabs(config, customTabsApi.tabs),
    [config, customTabsApi.tabs]
  );
  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs[0],
    [tabs, activeTabId]
  );

  const runAction = useCallback(
    async (action: string, params: Record<string, unknown> = {}): Promise<CommandResult> => {
      setRunningAction(action);
      try {
        const resp = await fetch('/api/actions/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, params }),
        });
        if (!resp.ok) {
          const errBody = await resp.json().catch(() => ({})) as { error?: string; stderr?: string };
          const fail: CommandResult = {
            action,
            ok: false,
            exitCode: 1,
            stdout: '',
            stderr: errBody.stderr || errBody.error || `Action failed (HTTP ${resp.status})`,
            durationMs: 0,
          };
          setLastToast(fail);
          return fail;
        }
        const res = (await resp.json()) as CommandResult;
        setLastToast(res);
        if (action === 'rescan' || action === 'promote-seed' || action === 'rebuild-credits') {
          await ledgerApi.refresh();
        }
        return res;
      } catch (err) {
        const fail: CommandResult = {
          action,
          ok: false,
          exitCode: 1,
          stdout: '',
          stderr: err instanceof Error ? err.message : String(err),
          durationMs: 0,
        };
        setLastToast(fail);
        return fail;
      } finally {
        setRunningAction(null);
      }
    },
    [ledgerApi]
  );

  const globalHotkeys = useMemo(() => {
    const map: Record<string, () => void> = {
      '?': () => setHotkeysOpen((v) => !v),
    };
    tabs.forEach((tab) => {
      if (tab.shortcut) {
        map[tab.shortcut] = () => setActiveTabId(tab.id);
      }
    });
    return map;
  }, [tabs]);

  useHotkeys(globalHotkeys, !hotkeysOpen && !modalOpen);

  const handleNavigate = useCallback(
    (
      tabId: string,
      targetKey?: string,
      opts?: { filter?: TabNavigationFilter; paths?: string[] }
    ) => {
      setActiveTabId(tabId);
      const cleanKey = targetKey?.trim() || '';
      const cleanPaths = Array.isArray(opts?.paths)
        ? opts!.paths.map((p) => p.trim()).filter(Boolean)
        : undefined;
      if (cleanKey || opts?.filter || (cleanPaths && cleanPaths.length > 0)) {
        setNavigationTarget((prev) => ({
          tabId,
          key: cleanKey,
          ...(opts?.filter ? { filter: opts.filter } : {}),
          ...(cleanPaths && cleanPaths.length > 0 ? { paths: cleanPaths } : {}),
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      }
    },
    []
  );

  const ActiveComponent = activeTab.Component;

  return (
    <>
      <StudioShell
        config={config}
        tabs={tabs.map((t) => ({
          id: t.id,
          label: t.label,
          shortcut: t.shortcut,
          badgeCount: t.badgeCount(ledgerApi),
          badgeBreakdown: ledgerApi.getTabBadgeBreakdown(t.id),
          isSettings: t.isSettings,
          tier: t.tier,
          hasError: t.hasError,
          errorMessage: t.errorMessage,
        }))}
        activeTabId={activeTab.id}
        onSelectTab={setActiveTabId}
        onNavigate={handleNavigate}
        onHideTab={(tabId) => {
          const next = (config.tabs || []).filter((id) => id !== tabId);
          void updateTabsConfig(next).catch((err) => {
            console.warn('[Mise Maker] Failed to hide tab:', err);
          });
          if (activeTab.id === tabId) setActiveTabId('home');
        }}
        ledgerApi={ledgerApi}
        bevyApi={bevyApi}
        gameProcApi={gameProcApi}
        projectsApi={projectsApi}
        mcpStatusApi={mcpStatusApi}
        onboarding={onboarding}
        onSwitchProject={onSwitchProject}
        onReturnToLauncher={onReturnToLauncher}
        onOpenNewGame={onOpenNewGame}
        onOpenAttachProject={onOpenAttachProject}
        onRequestRemoveProject={onRequestRemoveProject}
        onRequestResetDemo={onRequestResetDemo}
        onOpenHotkeys={() => setHotkeysOpen(true)}
        onOpenFeedback={(contextLabel) => onOpenFeedback(contextLabel, null)}
        onRunAction={runAction}
        runningAction={runningAction}
        lastToast={lastToast}
        onDismissToast={() => setLastToast(null)}
        captureToast={captureToast}
        onDismissCaptureToast={() => setCaptureToast(null)}
      >
        <TabErrorBoundary
          resetKey={`${config.gameDir || config.project}:${activeTab.id}`}
          tabLabel={activeTab.label}
          fallbackLabel="Open Home"
          onFallback={() => setActiveTabId('home')}
          onReportBug={(crash) => onOpenFeedback(`Studio · Tab Crash (${crash.tabLabel})`, crash)}
        >
          <Suspense
            fallback={
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--text-muted)',
                  fontSize: 12.5,
                }}
              >
                Loading {activeTab.label}…
              </div>
            }
          >
            {projectsApi.switching ? (
              <div
                data-testid="project-switching-placeholder"
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--text-muted)',
                  fontSize: 12.5,
                }}
              >
                Switching project…
              </div>
            ) : (
              <ActiveComponent
                key={config.gameDir || config.project}
                config={config}
                ledgerApi={ledgerApi}
                bevyApi={bevyApi}
                gameProcApi={gameProcApi}
                pipelineApi={pipelineApi}
                customTabsApi={customTabsApi}
                mcpStatusApi={mcpStatusApi}
                toolRoot={projectsApi.toolRoot}
                runAction={runAction}
                updateCaptureConfig={updateCaptureConfig}
                updateTabsConfig={updateTabsConfig}
                updateAssetsIgnoreConfig={updateAssetsIgnoreConfig}
                onSelectTab={setActiveTabId}
                onNavigate={handleNavigate}
                navigationTarget={navigationTarget}
              />
            )}
          </Suspense>
        </TabErrorBoundary>
      </StudioShell>
      {hotkeysOpen && (
        <Suspense fallback={null}>
          <HotkeyHelpModal open={hotkeysOpen} onClose={() => setHotkeysOpen(false)} />
        </Suspense>
      )}
    </>
  );
};

const LAUNCHER_SESSION_KEY = 'mise-maker:launcher-open';

function readLauncherOpen(): boolean {
  try {
    return typeof window !== 'undefined' && window.sessionStorage.getItem(LAUNCHER_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function writeLauncherOpen(next: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      if (next) window.sessionStorage.setItem(LAUNCHER_SESSION_KEY, '1');
      else window.sessionStorage.removeItem(LAUNCHER_SESSION_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

export const App: React.FC = () => {
  const [config, setConfig] = useState<StudioConfig | null>(null);
  const [bootLoaded, setBootLoaded] = useState(false);
  const [newGameOpen, setNewGameOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachInitialPath, setAttachInitialPath] = useState<string | undefined>(undefined);
  const [removeTarget, setRemoveTarget] = useState<ProjectSummary | null>(null);
  const [resetDemoTarget, setResetDemoTarget] = useState<ProjectSummary | null>(null);
  const [feedbackState, setFeedbackState] = useState<{
    open: boolean;
    contextLabel: string;
    crash: FeedbackCrashContext | null;
  }>({ open: false, contextLabel: 'Studio', crash: null });
  const [workspaceResetNonce, setWorkspaceResetNonce] = useState(0);
  const [launcherOpen, setLauncherOpenState] = useState<boolean>(readLauncherOpen);
  const setLauncherOpen = useCallback((next: boolean) => {
    setLauncherOpenState(next);
    writeLauncherOpen(next);
  }, []);
  const [welcomeWizardStep, setWelcomeWizardStep] = useState<WizardStep>(1);
  const projectsApi = useProjects();
  const mcpStatusApi = useMcpStatus();
  const onboarding = useOnboarding();

  useEffect(() => {
    if (mcpStatusApi.status?.connected || mcpStatusApi.status?.everConnected) {
      onboarding.markAutoSteps({ 'connect-mcp': true });
    }
  }, [mcpStatusApi.status?.connected, mcpStatusApi.status?.everConnected, onboarding.markAutoSteps]);

  useEffect(() => {
    if (projectsApi.projects.some((p) => !p.isExample)) {
      onboarding.markAutoSteps({ 'own-project': true });
    }
  }, [projectsApi.projects, onboarding.markAutoSteps]);

  const configRef = useRef<StudioConfig | null>(null);
  configRef.current = config;
  const activeGameDirRef = useRef<string | null>(null);
  activeGameDirRef.current = config?.gameDir || null;
  const configSyncGenRef = useRef(0);
  const configSyncAbortRef = useRef<AbortController | null>(null);
  const refreshProjects = projectsApi.refresh;

  const syncConfigFromServer = useCallback(async (forceResetOnChange = false) => {
    configSyncAbortRef.current?.abort();
    const controller = new AbortController();
    configSyncAbortRef.current = controller;
    const gen = ++configSyncGenRef.current;
    const maxAttempts = forceResetOnChange ? 1 : 3;
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        let r: Response | null = null;
        try {
          r = await fetch('/api/config', { signal: controller.signal });
        } catch {
          if (controller.signal.aborted || gen !== configSyncGenRef.current) return;
          r = null;
        }
        if (controller.signal.aborted || gen !== configSyncGenRef.current) return;
        if (r && r.ok) {
          const payload = (await r.json()) as
            | StudioConfig
            | { active?: boolean; config?: StudioConfig | null }
            | null;
          if (controller.signal.aborted || gen !== configSyncGenRef.current) return;
          if (payload && 'active' in payload && payload.active === false) {
            if (activeGameDirRef.current !== null) {
              setWorkspaceResetNonce((n) => n + 1);
              setConfig(null);
              document.title = 'Mise Maker';
            } else if (!forceResetOnChange) {
              setConfig(null);
              document.title = 'Mise Maker';
            }
          } else if (payload && 'project' in payload) {
            const nextDir = payload.gameDir || null;
            const changed = activeGameDirRef.current !== nextDir;
            if (!forceResetOnChange || changed) {
              setConfig(payload);
              document.title = `${payload.title} — Mise Maker`;
            }
            if (forceResetOnChange && changed) {
              if (activeGameDirRef.current !== null) {
                setWorkspaceResetNonce((n) => n + 1);
              }
              void refreshProjects();
            }
          } else if (!forceResetOnChange) {
            setConfig(null);
            document.title = 'Mise Maker';
          }
          return;
        }
        const retryable = !r || r.status === 500 || r.status === 502 || r.status === 503 || r.status === 504;
        if (retryable && attempt < maxAttempts - 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 350 * (attempt + 1)));
          if (controller.signal.aborted || gen !== configSyncGenRef.current) return;
          continue;
        }
        if (!forceResetOnChange && !activeGameDirRef.current) {
          setConfig(null);
          document.title = 'Mise Maker';
        }
        return;
      }
    } catch {
      if (gen === configSyncGenRef.current && !activeGameDirRef.current) setConfig(null);
    } finally {
      if (gen === configSyncGenRef.current) setBootLoaded(true);
    }
  }, [refreshProjects]);

  useEffect(() => {
    void syncConfigFromServer(false);
    return () => {
      configSyncAbortRef.current?.abort();
      configSyncGenRef.current += 1;
    };
  }, [syncConfigFromServer]);

  // Keep UI in lockstep with the sidecar across --watch restarts, MCP project switches, or multi-tab switches
  // Stays active even on the Welcome screen (config === null) so MCP mise_switch_project updates the UI live.
  useEffect(() => {
    let disposed = false;
    const unsubscribe = subscribeSse('/api/ledger/events', (ev) => {
      if (disposed) return;
      try {
        const msg = JSON.parse(ev.data) as { type?: string; gameDir?: string | null };
        if (msg.type === 'connected' || msg.type === 'project_switched') {
          const serverDir = msg.gameDir ?? null;
          if (serverDir !== activeGameDirRef.current) {
            if (msg.type === 'project_switched' && serverDir) {
              setLauncherOpen(false);
            }
            void syncConfigFromServer(true);
          }
        }
      } catch {
        // ignore malformed event
      }
    });
    const onFocus = () => {
      if (!disposed) void syncConfigFromServer(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      disposed = true;
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [syncConfigFromServer, setLauncherOpen]);

  const updateCaptureConfig = useCallback(async (patch: Partial<CaptureHotkeyConfig>) => {
    const targetDir = projectsApi.activeGameDir;
    setConfig((prev) =>
      prev
        ? {
            ...prev,
            capture: {
              ...prev.capture,
              ...patch,
            },
          }
        : prev
    );
    try {
      const resp = await fetch('/api/config/capture', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (resp.ok && projectsApi.activeGameDir === targetDir) {
        const data = (await resp.json()) as { config?: StudioConfig; capture?: CaptureHotkeyConfig };
        if (data.config) setConfig(data.config);
        else if (data.capture) setConfig((prev) => (prev ? { ...prev, capture: data.capture! } : prev));
      }
    } catch {
      // keep optimistic update
    }
  }, [projectsApi.activeGameDir]);

  const updateTabsConfig = useCallback(async (tabs: string[]) => {
    const targetDir = projectsApi.activeGameDir;
    const previousTabs = configRef.current?.tabs ?? null;
    setConfig((prev) => (prev ? { ...prev, tabs } : prev));
    const rollback = () => {
      if (previousTabs && projectsApi.activeGameDir === targetDir) {
        setConfig((prev) => (prev ? { ...prev, tabs: previousTabs } : prev));
      }
    };
    let resp: Response;
    try {
      resp = await fetch('/api/config/tabs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs }),
      });
    } catch (err) {
      rollback();
      throw err;
    }
    if (!resp.ok) {
      rollback();
      const errText = await resp.text().catch(() => resp.statusText);
      throw new Error(errText || `HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as { config?: StudioConfig; tabs?: string[] };
    if (projectsApi.activeGameDir !== targetDir) return;
    if (data.config) setConfig(data.config);
    else if (data.tabs) setConfig((prev) => (prev ? { ...prev, tabs: data.tabs! } : prev));
  }, [projectsApi.activeGameDir]);

  const updateAssetsIgnoreConfig = useCallback(async (patterns: string[]) => {
    const targetDir = projectsApi.activeGameDir;
    const resp = await fetch('/api/config/assets-ignore', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetsIgnore: patterns }),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => resp.statusText);
      throw new Error(errText || `HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      config?: StudioConfig;
      assetsIgnore?: string[];
      counts?: { assetsTotal?: number; ignoredAssets?: number };
    };
    if (projectsApi.activeGameDir === targetDir) {
      if (data.config) setConfig(data.config);
      else if (data.assetsIgnore) {
        setConfig((prev) =>
          prev
            ? {
                ...prev,
                assetsIgnore: data.assetsIgnore!.length > 0 ? data.assetsIgnore : undefined,
              }
            : prev
        );
      }
    }
    return data.counts || {};
  }, [projectsApi.activeGameDir]);

  const handleSwitchProject = useCallback(
    async (gameDir: string) => {
      configSyncAbortRef.current?.abort();
      configSyncGenRef.current += 1;
      const nextCfg = await projectsApi.switchProject(gameDir);
      if (nextCfg) {
        configSyncGenRef.current += 1;
        // Keep the inline NewGameModal mounted through Step 4 even when booting from zero-project launcher mode
        if (newGameOpen && !config) setLauncherOpen(true);
        else if (!newGameOpen) setLauncherOpen(false);
        setConfig(nextCfg);
        document.title = `${nextCfg.title} — Mise Maker`;
      }
    },
    [projectsApi, newGameOpen, config, setLauncherOpen]
  );

  const handleStartGuidedDemo = useCallback(
    async (project: ProjectSummary) => {
      onboarding.completeWelcomeSetup();
      onboarding.openDrawer();
      await handleSwitchProject(project.gameDir);
    },
    [onboarding, handleSwitchProject]
  );

  const handleAttachedProject = useCallback(
    (nextCfg: StudioConfig) => {
      configSyncAbortRef.current?.abort();
      configSyncGenRef.current += 1;
      // Keep the inline AttachProjectModal mounted while it shows the post-attach Integration Prompt
      if (attachOpen && !config) setLauncherOpen(true);
      else if (!attachOpen) setLauncherOpen(false);
      setConfig(nextCfg);
      document.title = `${nextCfg.title} — Mise Maker`;
    },
    [attachOpen, config, setLauncherOpen]
  );

  const handleRemovedProject = useCallback((res: RemoveProjectResponse) => {
    if (res.wasActive) {
      configSyncAbortRef.current?.abort();
      configSyncGenRef.current += 1;
      setLauncherOpen(false);
      setConfig(res.config);
      document.title = res.config ? `${res.config.title} — Mise Maker` : "Mise Maker";
    }
  }, [setLauncherOpen]);

  const handleResetDemo = useCallback((res: ResetDemoResponse) => {
    if (res.wasActive && res.config) {
      configSyncAbortRef.current?.abort();
      configSyncGenRef.current += 1;
      setConfig(res.config);
      setWorkspaceResetNonce((n) => n + 1);
    }
  }, []);

  const handleOpenNewGame = useCallback(() => {
    onboarding.closeDrawer();
    setAttachOpen(false);
    setNewGameOpen(true);
  }, [onboarding]);

  const handleOpenAttachProject = useCallback(
    (initialPath?: string) => {
      onboarding.closeDrawer();
      setNewGameOpen(false);
      setAttachInitialPath(typeof initialPath === 'string' ? initialPath : undefined);
      setAttachOpen(true);
    },
    [onboarding]
  );

  const workspaceKey = config ? `${config.gameDir || config.project}::${workspaceResetNonce}` : 'launcher';
  const welcomeBackLabel = onboarding.state.welcomeSetupCompleted ? '← Dashboard' : '← Back to Setup';

  return (
    <>
      {!bootLoaded ? (
        <div
          style={{
            minHeight: '100vh',
            background: 'var(--bg-base)',
            color: 'var(--text-muted)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 13,
          }}
        >
          Loading Mise Maker…
        </div>
      ) : config && !launcherOpen ? (
        <StudioWorkspace
          key={workspaceKey}
          config={config}
          projectsApi={projectsApi}
          mcpStatusApi={mcpStatusApi}
          onboarding={onboarding}
          modalOpen={newGameOpen || attachOpen || Boolean(removeTarget) || Boolean(resetDemoTarget) || feedbackState.open}
          onSwitchProject={handleSwitchProject}
          onReturnToLauncher={() => setLauncherOpen(true)}
          onOpenNewGame={handleOpenNewGame}
          onOpenAttachProject={handleOpenAttachProject}
          onRequestRemoveProject={(p) => {
            onboarding.closeDrawer();
            setRemoveTarget(p);
          }}
          onRequestResetDemo={(p) => {
            onboarding.closeDrawer();
            setResetDemoTarget(p);
          }}
          onOpenFeedback={(contextLabel, crash = null) =>
            setFeedbackState({ open: true, contextLabel, crash })
          }
          updateCaptureConfig={updateCaptureConfig}
          updateTabsConfig={updateTabsConfig}
          updateAssetsIgnoreConfig={updateAssetsIgnoreConfig}
        />
      ) : newGameOpen ? (
        <Suspense fallback={null}>
          <NewGameModal
            open
            inline
            backLabel={welcomeBackLabel}
            onClose={() => {
              setNewGameOpen(false);
              if (config) setLauncherOpen(false);
            }}
            projectsApi={projectsApi}
            mcpStatusApi={mcpStatusApi}
            toolRoot={projectsApi.toolRoot}
            activeGameDir={config?.gameDir || projectsApi.activeGameDir}
            onSwitchProject={handleSwitchProject}
          />
        </Suspense>
      ) : attachOpen ? (
        <Suspense fallback={null}>
          <AttachProjectModal
            open
            inline
            backLabel={welcomeBackLabel}
            initialPath={attachInitialPath}
            onClose={() => {
              setAttachOpen(false);
              setAttachInitialPath(undefined);
              if (config) setLauncherOpen(false);
            }}
            projectsApi={projectsApi}
            mcpStatusApi={mcpStatusApi}
            toolRoot={projectsApi.toolRoot}
            onSwitchProject={handleSwitchProject}
            onAttached={handleAttachedProject}
          />
        </Suspense>
      ) : (
        <Suspense
          fallback={
            <div
              style={{
                minHeight: '100vh',
                background: 'var(--bg-base)',
                color: 'var(--text-muted)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 13,
              }}
            >
              Loading Mise Maker…
            </div>
          }
        >
          <WelcomeScreen
            projectsApi={projectsApi}
            onboarding={onboarding}
            wizardStep={welcomeWizardStep}
            onWizardStepChange={setWelcomeWizardStep}
            onOpenNewGame={handleOpenNewGame}
            onOpenAttachProject={handleOpenAttachProject}
            onSwitchProject={handleSwitchProject}
            onStartGuidedDemo={handleStartGuidedDemo}
            onRequestRemoveProject={(p) => setRemoveTarget(p)}
            onRequestResetDemo={(p) => setResetDemoTarget(p)}
            onOpenFeedback={() =>
              setFeedbackState({ open: true, contextLabel: 'Studio · Welcome Launcher', crash: null })
            }
          />
        </Suspense>
      )}
      {config && !launcherOpen && newGameOpen && (
        <Suspense fallback={null}>
          <NewGameModal
            open={newGameOpen}
            onClose={() => setNewGameOpen(false)}
            projectsApi={projectsApi}
            mcpStatusApi={mcpStatusApi}
            toolRoot={projectsApi.toolRoot}
            activeGameDir={config.gameDir || projectsApi.activeGameDir}
            onSwitchProject={handleSwitchProject}
          />
        </Suspense>
      )}
      {config && !launcherOpen && attachOpen && (
        <Suspense fallback={null}>
          <AttachProjectModal
            open={attachOpen}
            initialPath={attachInitialPath}
            onClose={() => {
              setAttachOpen(false);
              setAttachInitialPath(undefined);
            }}
            projectsApi={projectsApi}
            mcpStatusApi={mcpStatusApi}
            toolRoot={projectsApi.toolRoot}
            onSwitchProject={handleSwitchProject}
            onAttached={handleAttachedProject}
          />
        </Suspense>
      )}
      {removeTarget && (
        <Suspense fallback={null}>
          <RemoveProjectModal
            project={removeTarget}
            onClose={() => setRemoveTarget(null)}
            projectsApi={projectsApi}
            onRemoved={handleRemovedProject}
          />
        </Suspense>
      )}
      {resetDemoTarget && (
        <Suspense fallback={null}>
          <ResetDemoModal
            project={resetDemoTarget}
            onClose={() => setResetDemoTarget(null)}
            projectsApi={projectsApi}
            onReset={handleResetDemo}
          />
        </Suspense>
      )}
      {feedbackState.open && (
        <Suspense fallback={null}>
          <FeedbackModal
            open={feedbackState.open}
            contextLabel={feedbackState.contextLabel}
            crash={feedbackState.crash}
            onClose={() => setFeedbackState((prev) => ({ ...prev, open: false, crash: null }))}
          />
        </Suspense>
      )}
      <FileBrowserModalHost />
    </>
  );
};
