import { useCallback, useEffect, useState } from 'react';
import type { ChangesSummary, GameProcessStatus } from '../shared/types.ts';

export interface GameProcessApi {
  status: GameProcessStatus;
  changes: ChangesSummary | null;
  busy: boolean;
  start: () => Promise<GameProcessStatus | null>;
  stop: () => Promise<void>;
  restart: () => Promise<GameProcessStatus | null>;
  clearLogs: () => Promise<void>;
  installDependencies: () => Promise<GameProcessStatus | null>;
  runSetup: (mode?: 'deps' | 'runtime-install' | 'custom-setup') => Promise<GameProcessStatus | null>;
  refreshPreflight: () => Promise<void>;
  refreshChanges: () => Promise<void>;
}

const EMPTY_STATUS: GameProcessStatus = {
  state: 'stopped',
  pid: null,
  command: '',
  url: null,
  startedAt: null,
  exitCode: null,
  errorCount: 0,
  logs: [],
};

export function useGameProcess(): GameProcessApi {
  const [status, setStatus] = useState<GameProcessStatus>(EMPTY_STATUS);
  const [changes, setChanges] = useState<ChangesSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const pollStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/game/status');
      if (resp.ok) {
        setStatus((await resp.json()) as GameProcessStatus);
      }
    } catch {
      // ignore offline sidecar
    }
  }, []);

  const refreshChanges = useCallback(async () => {
    try {
      const resp = await fetch('/api/changes');
      if (resp.ok) {
        setChanges((await resp.json()) as ChangesSummary);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void pollStatus();
    void refreshChanges();
  }, [pollStatus, refreshChanges]);

  useEffect(() => {
    let timer: number | null = null;
    const onLogsUpdated = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void pollStatus();
      }, 60);
    };
    window.addEventListener('mise:logs-updated', onLogsUpdated);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('mise:logs-updated', onLogsUpdated);
    };
  }, [pollStatus]);

  useEffect(() => {
    const ms = status.state === 'starting' || status.state === 'running' ? 1000 : 3000;
    const id = window.setInterval(() => {
      void pollStatus();
    }, ms);
    return () => window.clearInterval(id);
  }, [status.state, pollStatus]);

  const start = useCallback(async (): Promise<GameProcessStatus | null> => {
    setBusy(true);
    try {
      const resp = await fetch('/api/game/start', { method: 'POST' });
      if (resp.ok) {
        const next = (await resp.json()) as GameProcessStatus;
        setStatus(next);
        return next;
      }
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const stop = useCallback(async () => {
    setBusy(true);
    try {
      const resp = await fetch('/api/game/stop', { method: 'POST' });
      if (resp.ok) setStatus((await resp.json()) as GameProcessStatus);
    } finally {
      setBusy(false);
    }
  }, []);

  const restart = useCallback(async (): Promise<GameProcessStatus | null> => {
    setBusy(true);
    try {
      const resp = await fetch('/api/game/restart', { method: 'POST' });
      if (resp.ok) {
        const next = (await resp.json()) as GameProcessStatus;
        setStatus(next);
        return next;
      }
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const clearLogs = useCallback(async () => {
    const resp = await fetch('/api/game/clear-logs', { method: 'POST' });
    if (resp.ok) setStatus((await resp.json()) as GameProcessStatus);
  }, []);

  const installDependencies = useCallback(async (): Promise<GameProcessStatus | null> => {
    setBusy(true);
    try {
      const resp = await fetch('/api/game/install', { method: 'POST' });
      if (resp.ok) {
        const next = (await resp.json()) as GameProcessStatus;
        setStatus(next);
        return next;
      }
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const runSetup = useCallback(
    async (mode?: 'deps' | 'runtime-install' | 'custom-setup'): Promise<GameProcessStatus | null> => {
      setBusy(true);
      try {
        const resp = await fetch('/api/game/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode }),
        });
        if (resp.ok) {
          const next = (await resp.json()) as GameProcessStatus;
          setStatus(next);
          return next;
        }
        return null;
      } finally {
        setBusy(false);
      }
    },
    []
  );

  const refreshPreflight = useCallback(async () => {
    try {
      await fetch('/api/game/preflight?refresh=1');
      await pollStatus();
    } catch {
      // ignore
    }
  }, [pollStatus]);

  return {
    status,
    changes,
    busy,
    start,
    stop,
    restart,
    clearLogs,
    installDependencies,
    runSetup,
    refreshPreflight,
    refreshChanges,
  };
}
