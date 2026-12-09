import { useCallback, useEffect, useState } from 'react';
import type { BevySnapshot } from '../shared/types.ts';

export interface BevyRemoteApi {
  connected: boolean;
  url: string;
  snapshot: BevySnapshot | null;
  lastError: string | null;
  pollNow: () => Promise<void>;
  teleportCamera: (x: number, y: number, zoom?: number) => Promise<boolean>;
  captureView: (name: string, x?: number, y?: number, zoom?: number) => Promise<string | null>;
  reloadData: () => Promise<boolean>;
  callRpc: (method: string, params?: unknown) => Promise<{ connected: boolean; result?: unknown; error?: string }>;
}

export function useBevyRemote(pollIntervalMs = 2500): BevyRemoteApi {
  const [connected, setConnected] = useState(false);
  const [url, setUrl] = useState('http://127.0.0.1:15702');
  const [snapshot, setSnapshot] = useState<BevySnapshot | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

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
      } else {
        setSnapshot(null);
        setLastError(data.error || null);
      }
    } catch (err) {
      setConnected(false);
      setSnapshot(null);
      setLastError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void pollNow();
    const id = window.setInterval(() => {
      void pollNow();
    }, pollIntervalMs);
    return () => window.clearInterval(id);
  }, [pollNow, pollIntervalMs]);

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

  return {
    connected,
    url,
    snapshot,
    lastError,
    pollNow,
    teleportCamera,
    captureView,
    reloadData,
    callRpc,
  };
}
