import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BevySnapshot,
  MiseDebugState,
  LiveSceneTransformPayload,
  PlaytestTelemetryData,
  VerifyTarget,
} from '../shared/types.ts';

export interface VerifyJumpResponse {
  ok: boolean;
  supported?: boolean;
  mode?: 'live' | 'launched' | 'offline';
  method?: string;
  reason?: string;
  error?: string;
  launchUrl?: string;
  missingCapability?: string;
  reviewUid?: string;
}

export interface VerifyJumpNextResponse extends VerifyJumpResponse {
  item?: {
    uid: string;
    section: string;
    key: string;
    title: string;
    verifyHint?: string;
  };
  origin?: 'agent' | 'capture' | 'pin';
  index?: number;
  total?: number;
}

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
  teleportCameraPose: (pose: {
    x?: number;
    y?: number;
    zoom?: number;
    position?: [number, number, number];
    target?: [number, number, number];
    fov?: number;
  }) => Promise<boolean>;
  teleportPlayer: (x: number, y: number) => Promise<boolean>;
  verifyJump: (target: VerifyTarget, opts?: { autoStart?: boolean; reviewUid?: string }) => Promise<VerifyJumpResponse>;
  verifyJumpNext: (opts?: { currentUid?: string; autoStart?: boolean }) => Promise<VerifyJumpNextResponse>;
  setDebug: (patch: Partial<MiseDebugState>) => Promise<boolean>;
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
  const lastSnapshotJsonRef = useRef<string>('null');
  const lastTelemetryJsonRef = useRef<string>('null');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const callRpc = useCallback(async (method: string, params?: unknown) => {
    try {
      const resp = await fetch('/api/bevy/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method, params }),
      });
      if (!resp.ok) {
        const errMsg = `HTTP ${resp.status}`;
        if (mountedRef.current) {
          setConnected(false);
          setLastError(errMsg);
        }
        return { connected: false, error: errMsg };
      }
      const data = (await resp.json()) as {
        connected: boolean;
        result?: unknown;
        error?: string;
      };
      if (mountedRef.current) {
        setConnected(Boolean(data.connected));
        if (data.error) setLastError(data.error);
      }
      return data;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (mountedRef.current) {
        setConnected(false);
        setLastError(errMsg);
      }
      return { connected: false, error: errMsg };
    }
  }, []);

  const refreshTelemetry = useCallback(async () => {
    try {
      const res = await callRpc('mise/get_telemetry');
      const raw = res.result as Partial<PlaytestTelemetryData> | undefined;
      if (res.connected && !res.error && raw && Array.isArray(raw.breadcrumbs) && Array.isArray(raw.events)) {
        const next: PlaytestTelemetryData = {
          breadcrumbs: raw.breadcrumbs,
          events: raw.events,
          room_dwell_secs: raw.room_dwell_secs || {},
        };
        const json = JSON.stringify(next);
        if (mountedRef.current && json !== lastTelemetryJsonRef.current) {
          lastTelemetryJsonRef.current = json;
          setTelemetry(next);
        }
      }
    } catch {
      // keep last recorded telemetry visible even after game window closes
    }
  }, [callRpc]);

  const pollNow = useCallback(async () => {
    try {
      const resp = await fetch('/api/bevy/status');
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        connected: boolean;
        url: string;
        result?: BevySnapshot;
        error?: string;
      };
      if (!mountedRef.current) return;
      const nextUrl = data.url || 'http://127.0.0.1:15702';
      setUrl((prev) => (prev === nextUrl ? prev : nextUrl));
      const isConn = Boolean(data.connected);
      setConnected((prev) => (prev === isConn ? prev : isConn));
      if (isConn && data.result) {
        const json = JSON.stringify(data.result);
        if (json !== lastSnapshotJsonRef.current) {
          lastSnapshotJsonRef.current = json;
          setSnapshot(data.result);
        }
        setLastError((prev) => (prev === null ? prev : null));
        void refreshTelemetry();
      } else {
        if (lastSnapshotJsonRef.current !== 'null') {
          lastSnapshotJsonRef.current = 'null';
          setSnapshot(null);
        }
        const nextErr = data.error || null;
        setLastError((prev) => (prev === nextErr ? prev : nextErr));
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setConnected((prev) => (prev ? false : prev));
      if (lastSnapshotJsonRef.current !== 'null') {
        lastSnapshotJsonRef.current = 'null';
        setSnapshot(null);
      }
      const nextErr = err instanceof Error ? err.message : String(err);
      setLastError((prev) => (prev === nextErr ? prev : nextErr));
    }
  }, [refreshTelemetry]);

  useEffect(() => {
    void pollNow();
    const effectiveInterval = connected ? pollIntervalMs : Math.max(pollIntervalMs, 3000);
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void pollNow();
    }, effectiveInterval);
    const onVis = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void pollNow();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [pollNow, pollIntervalMs, connected]);

  const teleportCamera = useCallback(
    async (x: number, y: number, zoom?: number) => {
      const res = await callRpc('mise/teleport_camera', {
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

  const teleportCameraPose = useCallback(
    async (pose: {
      x?: number;
      y?: number;
      zoom?: number;
      position?: [number, number, number];
      target?: [number, number, number];
      fov?: number;
    }) => {
      const res = await callRpc('mise/teleport_camera', {
        ...pose,
        follow_player: false,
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
      const res = await callRpc('mise/teleport_player', { x, y });
      if (res.connected && !res.error) {
        void pollNow();
        return true;
      }
      return false;
    },
    [callRpc, pollNow]
  );

  const verifyJump = useCallback(
    async (
      target: VerifyTarget,
      opts?: { autoStart?: boolean; reviewUid?: string }
    ): Promise<VerifyJumpResponse> => {
      try {
        const resp = await fetch('/api/game/verify-jump', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            target,
            autoStart: opts?.autoStart === true,
            ...(opts?.reviewUid ? { reviewUid: opts.reviewUid } : {}),
          }),
        });
        const data = (await resp.json()) as VerifyJumpResponse;
        if (!resp.ok) {
          return { ok: false, error: data.error || `HTTP ${resp.status}` };
        }
        if (data.ok) {
          void pollNow();
        }
        return data;
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    [pollNow]
  );

  const verifyJumpNext = useCallback(
    async (opts?: { currentUid?: string; autoStart?: boolean }): Promise<VerifyJumpNextResponse> => {
      try {
        const resp = await fetch('/api/game/verify-jump-next', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(opts?.currentUid ? { currentUid: opts.currentUid } : {}),
            autoStart: opts?.autoStart === true,
          }),
        });
        const data = (await resp.json()) as VerifyJumpNextResponse;
        if (!resp.ok) {
          return { ok: false, error: data.error || `HTTP ${resp.status}` };
        }
        if (data.ok) {
          void pollNow();
        }
        return data;
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    [pollNow]
  );

  const setDebug = useCallback(
    async (patch: Partial<MiseDebugState>) => {
      const res = await callRpc('mise/set_debug', patch);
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
      const res = await callRpc('mise/step_frame', { frames });
      if (res.connected && !res.error) {
        void pollNow();
        return true;
      }
      return false;
    },
    [callRpc, pollNow]
  );

  const refillVitals = useCallback(async () => {
    const res = await callRpc('mise/refill_vitals');
    if (res.connected && !res.error) {
      void pollNow();
      return true;
    }
    return false;
  }, [callRpc, pollNow]);

  const respawnEnemies = useCallback(async () => {
    const res = await callRpc('mise/respawn_enemies');
    if (res.connected && !res.error) {
      void pollNow();
      return true;
    }
    return false;
  }, [callRpc, pollNow]);

  const clearTelemetry = useCallback(async () => {
    await callRpc('mise/clear_telemetry');
    if (mountedRef.current) {
      setTelemetry({ breadcrumbs: [], events: [], room_dwell_secs: {} });
    }
  }, [callRpc]);

  const captureView = useCallback(
    async (name: string, x?: number, y?: number, zoom?: number) => {
      const res = await callRpc('mise/capture_view', {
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
    const res = await callRpc('mise/reload_data');
    return Boolean(res.connected && !res.error);
  }, [callRpc]);

  const setTransform = useCallback(
    async (payload: LiveSceneTransformPayload) => {
      const res = await callRpc('mise/set_transform', payload);
      return Boolean(res.connected && !res.error);
    },
    [callRpc]
  );

  return useMemo(
    () => ({
      connected,
      url,
      snapshot,
      telemetry,
      lastError,
      pollNow,
      refreshTelemetry,
      clearTelemetry,
      teleportCamera,
      teleportCameraPose,
      teleportPlayer,
      verifyJump,
      verifyJumpNext,
      setDebug,
      stepFrame,
      refillVitals,
      respawnEnemies,
      captureView,
      reloadData,
      setTransform,
      callRpc,
    }),
    [
      connected,
      url,
      snapshot,
      telemetry,
      lastError,
      pollNow,
      refreshTelemetry,
      clearTelemetry,
      teleportCamera,
      teleportCameraPose,
      teleportPlayer,
      verifyJump,
      verifyJumpNext,
      setDebug,
      stepFrame,
      refillVitals,
      respawnEnemies,
      captureView,
      reloadData,
      setTransform,
      callRpc,
    ]
  );
}
