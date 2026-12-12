import { useCallback, useEffect, useState } from 'react';
import type {
  BevySnapshot,
  DirectorDebugState,
  LiveSceneTransformPayload,
  PlaytestTelemetryData,
} from '../shared/types.ts';

export interface BevyRemoteApi {
  connected: boolean;
  url: string;
  snapshot: BevySnapshot | null;
  telemetry: PlaytestTelemetryData | null;
  lastError: string | null;
  pollNow: () => Promise<void>;
  refreshTelemetry: () => Promise<void>;
  clearTelemetry: () => Promise<void>;
  teleportCamera: (x: number, y: number, zoom?: number) => Promise<boolean>;
  teleportPlayer: (x: number, y: number) => Promise<boolean>;
  setDebug: (patch: Partial<DirectorDebugState>) => Promise<boolean>;
  stepFrame: (frames?: number) => Promise<boolean>;
  refillVitals: () => Promise<boolean>;
  respawnEnemies: () => Promise<boolean>;
  captureView: (name: string, x?: number, y?: number, zoom?: number) => Promise<string | null>;
  reloadData: () => Promise<boolean>;
  setTransform: (payload: LiveSceneTransformPayload) => Promise<boolean>;
  callRpc: (method: string, params?: unknown) => Promise<{ connected: boolean; result?: unknown; error?: string }>;
}

export function useBevyRemote(pollIntervalMs = 1500): BevyRemoteApi {
  const [connected, setConnected] = useState(false);
  const [url, setUrl] = useState('http://127.0.0.1:15702');
  const [snapshot, setSnapshot] = useState<BevySnapshot | null>(null);
  const [telemetry, setTelemetry] = useState<PlaytestTelemetryData | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

  const callRpc = useCallback(async (method: string, params?: unknown) => {
    const resp = await fetch('/api/bevy/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params }),
    });
    const data = (await resp.json()) as {
      connected: boolean;
      result?: unknown;
      error?: string;
    };
    setConnected(Boolean(data.connected));
    if (data.error) setLastError(data.error);
    return data;
  }, []);

  const refreshTelemetry = useCallback(async () => {
    try {
      const res = await callRpc('director/get_telemetry');
      if (res.connected && !res.error && res.result) {
        setTelemetry(res.result as PlaytestTelemetryData);
      }
    } catch {
      // keep last recorded telemetry visible even after game window closes
    }
  }, [callRpc]);

  const pollNow = useCallback(async () => {
    try {
      const resp = await fetch('/api/bevy/status');
      const data = (await resp.json()) as {
        connected: boolean;
        url: string;
        result?: BevySnapshot;
        error?: string;
      };
      setUrl(data.url || 'http://127.0.0.1:15702');
      setConnected(Boolean(data.connected));
      if (data.connected && data.result) {
        setSnapshot(data.result);
        setLastError(null);
        void refreshTelemetry();
      } else {
        setSnapshot(null);
        setLastError(data.error || null);
      }
    } catch (err) {
      setConnected(false);
      setSnapshot(null);
      setLastError(err instanceof Error ? err.message : String(err));
    }
  }, [refreshTelemetry]);

  useEffect(() => {
    void pollNow();
    const id = window.setInterval(() => {
      void pollNow();
    }, pollIntervalMs);
    return () => window.clearInterval(id);
  }, [pollNow, pollIntervalMs]);

  const teleportCamera = useCallback(
    async (x: number, y: number, zoom?: number) => {
      const res = await callRpc('director/teleport_camera', {
        x,
        y,
        ...(zoom !== undefined ? { zoom } : {}),
      });
      if (res.connected && !res.error) {
        void pollNow();
        return true;
      }
      return false;
    },
    [callRpc, pollNow]
  );

  const teleportPlayer = useCallback(
    async (x: number, y: number) => {
      const res = await callRpc('director/teleport_player', { x, y });
      if (res.connected && !res.error) {
        void pollNow();
        return true;
      }
      return false;
    },
    [callRpc, pollNow]
  );

  const setDebug = useCallback(
    async (patch: Partial<DirectorDebugState>) => {
      const res = await callRpc('director/set_debug', patch);
      if (res.connected && !res.error) {
        void pollNow();
        return true;
      }
      return false;
    },
    [callRpc, pollNow]
  );

  const stepFrame = useCallback(
    async (frames = 1) => {
      const res = await callRpc('director/step_frame', { frames });
      if (res.connected && !res.error) {
        void pollNow();
        return true;
      }
      return false;
    },
    [callRpc, pollNow]
  );

  const refillVitals = useCallback(async () => {
    const res = await callRpc('director/refill_vitals');
    if (res.connected && !res.error) {
      void pollNow();
      return true;
    }
    return false;
  }, [callRpc, pollNow]);

  const respawnEnemies = useCallback(async () => {
    const res = await callRpc('director/respawn_enemies');
    if (res.connected && !res.error) {
      void pollNow();
      return true;
    }
    return false;
  }, [callRpc, pollNow]);

  const clearTelemetry = useCallback(async () => {
    await callRpc('director/clear_telemetry');
    setTelemetry({ breadcrumbs: [], events: [], room_dwell_secs: {} });
  }, [callRpc]);

  const captureView = useCallback(
    async (name: string, x?: number, y?: number, zoom?: number) => {
      const res = await callRpc('director/capture_view', {
        name,
        ...(x !== undefined ? { x } : {}),
        ...(y !== undefined ? { y } : {}),
        ...(zoom !== undefined ? { zoom } : {}),
      });
      if (res.connected && !res.error && res.result && typeof res.result === 'object') {
        const path = (res.result as { path?: string }).path;
        return path || `${name}.png`;
      }
      return null;
    },
    [callRpc]
  );

  const reloadData = useCallback(async () => {
    const res = await callRpc('director/reload_data');
    return Boolean(res.connected && !res.error);
  }, [callRpc]);

  const setTransform = useCallback(
    async (payload: LiveSceneTransformPayload) => {
      const res = await callRpc('director/set_transform', payload);
      return Boolean(res.connected && !res.error);
    },
    [callRpc]
  );

  return {
    connected,
    url,
    snapshot,
    telemetry,
    lastError,
    pollNow,
    refreshTelemetry,
    clearTelemetry,
    teleportCamera,
    teleportPlayer,
    setDebug,
    stepFrame,
    refillVitals,
    respawnEnemies,
    captureView,
    reloadData,
    setTransform,
    callRpc,
  };
}
