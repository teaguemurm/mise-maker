import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { HotkeyHelpModal } from './design/HotkeyHelpModal.tsx';
import { StudioShell } from './design/StudioShell.tsx';
import { useBevyRemote } from './design/useBevyRemote.ts';
import { useGameProcess } from './design/useGameProcess.ts';
import { useHotkeys } from './design/useHotkeys.ts';
import { usePipelineConfig } from './design/usePipelineConfig.ts';
import { useReviewLedger } from './design/useReviewLedger.ts';
import type { CommandResult, StudioConfig } from './shared/types.ts';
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
  tabs: ['assets', 'sprites', 'levels', 'combat'],
  dataFormat: 'ron',
};

export const App: React.FC = () => {
  const [config, setConfig] = useState<StudioConfig>(FALLBACK_CONFIG);
  const [activeTabId, setActiveTabId] = useState('assets');
  const [hotkeysOpen, setHotkeysOpen] = useState(false);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [lastToast, setLastToast] = useState<CommandResult | null>(null);

  const ledgerApi = useReviewLedger();
  const bevyApi = useBevyRemote();
  const gameProcApi = useGameProcess();
  const pipelineApi = usePipelineConfig();

  useEffect(() => {
    fetch('/api/config')
      .then((r) => (r.ok ? r.json() : FALLBACK_CONFIG))
      .then((cfg: StudioConfig) => {
        setConfig(cfg);
        document.title = `${cfg.title} — Director's Console`;
      })
      .catch(() => {});
  }, []);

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

  useHotkeys(globalHotkeys, !hotkeysOpen);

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
        />
      </StudioShell>
      <HotkeyHelpModal open={hotkeysOpen} onClose={() => setHotkeysOpen(false)} />
    </>
  );
};
