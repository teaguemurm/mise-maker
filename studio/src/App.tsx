import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AttachProjectModal } from './design/AttachProjectModal.tsx';
import { HotkeyHelpModal } from './design/HotkeyHelpModal.tsx';
import { NewGameModal } from './design/NewGameModal.tsx';
import { StudioShell } from './design/StudioShell.tsx';
import { useBevyRemote } from './design/useBevyRemote.ts';
import { useGameProcess } from './design/useGameProcess.ts';
import { useHotkeys } from './design/useHotkeys.ts';
import { usePipelineConfig } from './design/usePipelineConfig.ts';
import { type ProjectsApi, useProjects } from './design/useProjects.ts';
import { useReviewLedger } from './design/useReviewLedger.ts';
import type { CaptureHotkeyConfig, CommandResult, StudioConfig } from './shared/types.ts';
import { resolveActiveTabs } from './tabs/registry.ts';

const FALLBACK_CONFIG: StudioConfig = {
  project: 'loading',
  title: "Director's Console",
  genre: '2d-action-roguelike',
  defaultLevel: 'default',
  assetsDir: 'assets',
  dataDir: 'data',
  capturesDir: 'docs/captures',
  ledgerPath: 'docs/review_ledger.json',
  bevyRemoteUrl: 'http://127.0.0.1:15702',
  tabs: ['assets', 'tuning', 'sprites', 'levels', 'combat', 'captures', 'pipeline'],
  capture: {
    silentHotkey: 'Backslash',
    pauseHotkey: 'F10',
    autoFocusNew: true,
  },
  dataFormat: 'ron',
};

interface StudioWorkspaceProps {
  config: StudioConfig;
  projectsApi: ProjectsApi;
  modalOpen: boolean;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  updateCaptureConfig: (patch: Partial<CaptureHotkeyConfig>) => Promise<void>;
  updateTabsConfig: (tabs: string[]) => Promise<void>;
}

const StudioWorkspace: React.FC<StudioWorkspaceProps> = ({
  config,
  projectsApi,
  modalOpen,
  onSwitchProject,
  onOpenNewGame,
  onOpenAttachProject,
  updateCaptureConfig,
  updateTabsConfig,
}) => {
  const [activeTabId, setActiveTabId] = useState('assets');
  const [hotkeysOpen, setHotkeysOpen] = useState(false);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [lastToast, setLastToast] = useState<CommandResult | null>(null);

  const ledgerApi = useReviewLedger();
  const bevyApi = useBevyRemote();
  const gameProcApi = useGameProcess();
  const pipelineApi = usePipelineConfig();

  const tabs = useMemo(() => resolveActiveTabs(config), [config]);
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
        const res = (await resp.json()) as CommandResult;
        setLastToast(res);
        if (action === 'rescan' || action === 'promote-seed' || action === 'ingest-pack') {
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
      map[tab.shortcut] = () => setActiveTabId(tab.id);
    });
    return map;
  }, [tabs]);

  useHotkeys(globalHotkeys, !hotkeysOpen && !modalOpen);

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
          isSettings: t.isSettings,
        }))}
        activeTabId={activeTab.id}
        onSelectTab={setActiveTabId}
        ledgerApi={ledgerApi}
        bevyApi={bevyApi}
        gameProcApi={gameProcApi}
        projectsApi={projectsApi}
        onSwitchProject={onSwitchProject}
        onOpenNewGame={onOpenNewGame}
        onOpenAttachProject={onOpenAttachProject}
        onOpenHotkeys={() => setHotkeysOpen(true)}
        onRunAction={runAction}
        runningAction={runningAction}
        lastToast={lastToast}
        onDismissToast={() => setLastToast(null)}
      >
        <ActiveComponent
          config={config}
          ledgerApi={ledgerApi}
          bevyApi={bevyApi}
          pipelineApi={pipelineApi}
          runAction={runAction}
          updateCaptureConfig={updateCaptureConfig}
          updateTabsConfig={updateTabsConfig}
          onSelectTab={setActiveTabId}
        />
      </StudioShell>
      <HotkeyHelpModal open={hotkeysOpen} onClose={() => setHotkeysOpen(false)} />
    </>
  );
};

export const App: React.FC = () => {
  const [config, setConfig] = useState<StudioConfig>(FALLBACK_CONFIG);
  const [newGameOpen, setNewGameOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const projectsApi = useProjects();

  useEffect(() => {
    fetch('/api/config')
      .then((r) => (r.ok ? r.json() : FALLBACK_CONFIG))
      .then((cfg: StudioConfig) => {
        setConfig(cfg);
        document.title = `${cfg.title} — Director's Console`;
      })
      .catch(() => {});
  }, []);

  const updateCaptureConfig = useCallback(async (patch: Partial<CaptureHotkeyConfig>) => {
    setConfig((prev) => ({
      ...prev,
      capture: {
        ...prev.capture,
        ...patch,
      },
    }));
    try {
      const resp = await fetch('/api/config/capture', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { config?: StudioConfig; capture?: CaptureHotkeyConfig };
        if (data.config) setConfig(data.config);
        else if (data.capture) setConfig((prev) => ({ ...prev, capture: data.capture! }));
      }
    } catch {
      // keep optimistic update
    }
  }, []);

  const updateTabsConfig = useCallback(async (tabs: string[]) => {
    setConfig((prev) => ({
      ...prev,
      tabs,
    }));
    try {
      const resp = await fetch('/api/config/tabs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { config?: StudioConfig; tabs?: string[] };
        if (data.config) setConfig(data.config);
        else if (data.tabs) setConfig((prev) => ({ ...prev, tabs: data.tabs! }));
      }
    } catch {
      // keep optimistic update
    }
  }, []);

  const handleSwitchProject = useCallback(
    async (gameDir: string) => {
      const nextCfg = await projectsApi.switchProject(gameDir);
      if (nextCfg) {
        setConfig(nextCfg);
        document.title = `${nextCfg.title} — Director's Console`;
      }
    },
    [projectsApi]
  );

  const handleAttachedProject = useCallback((nextCfg: StudioConfig) => {
    setConfig(nextCfg);
    document.title = `${nextCfg.title} — Director's Console`;
  }, []);

  const workspaceKey = config.gameDir || config.project;

  return (
    <>
      <StudioWorkspace
        key={workspaceKey}
        config={config}
        projectsApi={projectsApi}
        modalOpen={newGameOpen || attachOpen}
        onSwitchProject={handleSwitchProject}
        onOpenNewGame={() => setNewGameOpen(true)}
        onOpenAttachProject={() => setAttachOpen(true)}
        updateCaptureConfig={updateCaptureConfig}
        updateTabsConfig={updateTabsConfig}
      />
      <NewGameModal
        open={newGameOpen}
        onClose={() => setNewGameOpen(false)}
        projectsApi={projectsApi}
        activeGameDir={config.gameDir || projectsApi.activeGameDir}
        onSwitchProject={handleSwitchProject}
      />
      <AttachProjectModal
        open={attachOpen}
        onClose={() => setAttachOpen(false)}
        projectsApi={projectsApi}
        onSwitchProject={handleSwitchProject}
        onAttached={handleAttachedProject}
      />
    </>
  );
};
