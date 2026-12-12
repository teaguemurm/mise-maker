import type Phaser from 'phaser';

export interface MiseLiveCommand {
  method: string;
  params: Record<string, unknown>;
}

export interface MiseLiveStateReport {
  engine: string;
  level_id?: string;
  paused: boolean;
  show_gizmos: boolean;
  god_mode: boolean;
  capabilities: string[];
  player?: { x: number; y: number; hp?: number; max_hp?: number };
}

export interface MiseSceneEvent {
  type: 'transform' | 'data_saved' | 'live_command';
  file?: string;
  entityId?: string;
  kind?: string;
  col?: number;
  row?: number;
  position?: number[];
  props?: Record<string, unknown>;
  method?: string;
  params?: Record<string, unknown>;
}

export interface MiseBridgeOptions {
  game: Phaser.Game;
  namePrefix?: string;
  getMeta: () => Record<string, unknown>;
  getLiveState?: () => MiseLiveStateReport;
  onToast?: (msg: string) => void;
  onLiveBadge?: (connected: boolean) => void;
  isPaused?: () => boolean;
  onPauseToggle?: (paused: boolean) => void;
  onLiveTransform?: (ev: MiseSceneEvent) => void;
  onDataSaved?: (ev: MiseSceneEvent) => void;
  onLiveCommand?: (cmd: MiseLiveCommand) => void;
}

export function resolveMiseApiUrl(): string {
  try {
    const param = new URLSearchParams(window.location.search).get('miseApi');
    if (param && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(param.trim())) {
      return param.trim().replace(/\/+$/, '');
    }
  } catch {
    // ignore URL parse errors
  }
  return 'http://127.0.0.1:4174';
}

export function attachMiseBridge(opts: MiseBridgeOptions): {
  capture: (paused: boolean) => void;
  recordFrameMs: (frameMs: number) => void;
  pushLiveState: () => void;
  reportError: (message: string, source?: string, stack?: string, level?: 'error' | 'warn') => void;
  dispose: () => void;
} {
  const apiUrl = resolveMiseApiUrl();
  const prefix = opts.namePrefix || 'cinder_hop';
  let frameWindow: number[] = [];
  let lastPerfPush = performance.now();

  type PendingBrowserLog = {
    level: 'error' | 'warn';
    source: string;
    message: string;
    stack?: string;
    url?: string;
    count: number;
  };
  let logQueue: PendingBrowserLog[] = [];
  let logFlushTimer: number | null = null;

  const flushLogs = () => {
    logFlushTimer = null;
    if (logQueue.length === 0) return;
    const entries = logQueue.splice(0, 50);
    void fetch(`${apiUrl}/api/game/logs/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries }),
    }).catch(() => {
      // sidecar offline — ignore
    });
  };

  const enqueueLog = (entry: Omit<PendingBrowserLog, 'count'>) => {
    const msg = entry.message.trim();
    if (!msg || msg.includes(apiUrl) || entry.url?.includes(apiUrl)) return;
    const prev = logQueue[logQueue.length - 1];
    if (prev && prev.level === entry.level && prev.source === entry.source && prev.message === msg) {
      prev.count += 1;
    } else if (logQueue.length < 50) {
      logQueue.push({ ...entry, message: msg, count: 1 });
    }
    if (logFlushTimer === null) {
      logFlushTimer = window.setTimeout(flushLogs, 250);
    }
  };

  const onWindowError = (ev: Event) => {
    if (ev instanceof ErrorEvent) {
      enqueueLog({
        level: 'error',
        source: 'onerror',
        message: ev.message || 'Uncaught browser error',
        stack: ev.error instanceof Error ? ev.error.stack : undefined,
        url: ev.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : undefined,
      });
      return;
    }
    const target = ev.target as (HTMLElement & { src?: string; href?: string }) | null;
    const assetSrc = target?.src || target?.href;
    if (assetSrc) {
      enqueueLog({
        level: 'error',
        source: 'resource',
        message: `Failed to load <${target.tagName.toLowerCase()}> resource`,
        url: assetSrc,
      });
    }
  };

  const onUnhandledRejection = (ev: PromiseRejectionEvent) => {
    const reason = ev.reason;
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : 'Unhandled promise rejection';
    enqueueLog({
      level: 'error',
      source: 'unhandledrejection',
      message,
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  };

  window.addEventListener('error', onWindowError, true);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  const capture = (togglePause: boolean) => {
    let pausedState = opts.isPaused?.() ?? false;
    if (togglePause) {
      pausedState = !pausedState;
      opts.onPauseToggle?.(pausedState);
    }
    opts.game.renderer.snapshot((image) => {
      if (!(image instanceof HTMLImageElement)) return;
      const meta = {
        captured_at: new Date().toISOString(),
        source: 'hotkey' as const,
        paused_on_capture: pausedState,
        viewport: { width: opts.game.scale.width, height: opts.game.scale.height },
        ...opts.getMeta(),
      };
      void fetch(`${apiUrl}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pngBase64: image.src, namePrefix: prefix, meta }),
      })
        .then(async (r) => {
          if (r.ok) {
            const j = (await r.json()) as { rel?: string };
            opts.onToast?.(`Captured ${j.rel || 'frame'} → Mise Maker`);
          }
        })
        .catch(() => {
          opts.onToast?.('Mise Maker offline on :4174');
        });
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (e.code === 'Backslash') {
      e.preventDefault();
      capture(false);
    } else if (e.code === 'F10') {
      e.preventDefault();
      capture(true);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const pushLiveState = () => {
    if (!opts.getLiveState) return;
    void fetch(`${apiUrl}/api/game/live-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts.getLiveState()),
    }).catch(() => {
      // sidecar offline — ignore
    });
  };

  let es: EventSource | null = null;
  let liveHeartbeat: number | null = null;
  if (typeof EventSource !== 'undefined') {
    try {
      es = new EventSource(`${apiUrl}/api/scene/events`);
      es.onopen = () => {
        opts.onLiveBadge?.(true);
        pushLiveState();
      };
      es.onerror = () => opts.onLiveBadge?.(false);
      es.onmessage = (raw) => {
        try {
          const msg = JSON.parse(raw.data) as MiseSceneEvent;
          if (msg.type === 'transform') opts.onLiveTransform?.(msg);
          if (msg.type === 'data_saved') opts.onDataSaved?.(msg);
          if (msg.type === 'live_command' && msg.method) {
            opts.onLiveCommand?.({ method: msg.method, params: msg.params || {} });
            pushLiveState();
          }
        } catch {
          // ignore malformed SSE payloads
        }
      };
      if (opts.getLiveState) {
        pushLiveState();
        liveHeartbeat = window.setInterval(pushLiveState, 4000);
      }
    } catch {
      opts.onLiveBadge?.(false);
    }
  }

  const recordFrameMs = (frameMs: number) => {
    frameWindow.push(Math.min(100, Math.max(1, frameMs)));
    const now = performance.now();
    if (now - lastPerfPush >= 1000 && frameWindow.length > 0) {
      const batch = frameWindow;
      frameWindow = [];
      lastPerfPush = now;
      const frames = batch.map((ms, idx) => ({
        t_ms: Number(Math.max(0, now - (batch.length - idx) * 16.6).toFixed(2)),
        frame_ms: Number(ms.toFixed(2)),
      }));
      void fetch(`${apiUrl}/api/perf/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: prefix.replace(/_/g, '-'), engine: 'phaser', scene: prefix, target_fps: 60, frames }),
      }).catch(() => {
        // sidecar offline — ignore
      });
    }
  };

  return {
    capture,
    recordFrameMs,
    pushLiveState,
    reportError: (message, source = 'game', stack, level = 'error') =>
      enqueueLog({ level, source, message, stack }),
    dispose: () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('error', onWindowError, true);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      if (logFlushTimer !== null) window.clearTimeout(logFlushTimer);
      if (liveHeartbeat !== null) window.clearInterval(liveHeartbeat);
      es?.close();
    },
  };
}
