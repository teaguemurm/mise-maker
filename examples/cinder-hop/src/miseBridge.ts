import type Phaser from 'phaser';

export interface MiseLiveCommand {
  method: string;
  params: Record<string, unknown>;
}

export interface MiseCheckpointDescriptor {
  id: string;
  label: string;
  scene?: string;
  description?: string;
}

export interface MiseLiveStateReport {
  engine: string;
  level_id?: string;
  paused: boolean;
  show_gizmos: boolean;
  god_mode: boolean;
  capabilities: string[];
  checkpoints?: MiseCheckpointDescriptor[];
  consumed_boot_jump?: boolean;
  player?: { x: number; y: number; hp?: number; max_hp?: number };
}

function decodeBootJumpParam(): Record<string, unknown> | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('mise_jump');
    if (!raw) return null;
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface MiseSceneEvent {
  type: 'transform' | 'data_saved' | 'live_command' | 'capture_config';
  file?: string;
  entityId?: string;
  kind?: string;
  col?: number;
  row?: number;
  position?: number[];
  props?: Record<string, unknown>;
  method?: string;
  params?: Record<string, unknown>;
  capture?: { silentHotkey?: string; pauseHotkey?: string; includeUi?: boolean };
}

interface MiseBrowserBridgeModule {
  captureAndUpload: (opts: {
    apiUrl: string;
    canvas?: HTMLCanvasElement | null;
    captureBasePng?: () => string | Promise<string>;
    namePrefix?: string;
    paused?: boolean;
    source?: 'hotkey' | 'studio';
    includeUi?: boolean;
    getMeta?: () => Record<string, unknown>;
    showPopup?: boolean;
  }) => Promise<{ ok: boolean; rel?: string; error?: string }>;
  fetchCaptureConfig: (apiUrl: string) => Promise<{
    silentHotkey: string;
    pauseHotkey: string;
    includeUi: boolean;
  }>;
}

export interface MiseBridgeOptions {
  game: Phaser.Game;
  project?: string;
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

  let captureCfg = { silentHotkey: 'Backslash', pauseHotkey: 'F10', includeUi: true };
  let helperPromise: Promise<MiseBrowserBridgeModule | null> | null = null;
  const loadHelper = (): Promise<MiseBrowserBridgeModule | null> => {
    if (!helperPromise) {
      helperPromise = (import(/* @vite-ignore */ `${apiUrl}/api/bridge/browser.js`) as Promise<MiseBrowserBridgeModule>).catch(
        () => {
          helperPromise = null;
          return null;
        }
      );
    }
    return helperPromise;
  };
  const syncCaptureConfig = () => {
    void loadHelper().then(async (helper) => {
      if (!helper) return;
      const cfg = await helper.fetchCaptureConfig(apiUrl);
      captureCfg = {
        silentHotkey: cfg.silentHotkey || 'Backslash',
        pauseHotkey: cfg.pauseHotkey || 'F10',
        includeUi: cfg.includeUi !== false,
      };
    });
  };
  syncCaptureConfig();

  const snapshotPhaserPng = (): Promise<string> =>
    new Promise((resolve) => {
      opts.game.renderer.snapshot((image) => {
        resolve(image instanceof HTMLImageElement ? image.src : '');
      });
    });

  const capture = (
    togglePause: boolean,
    overrideOpts?: { source?: 'hotkey' | 'studio'; namePrefix?: string; includeUi?: boolean }
  ) => {
    let pausedState = opts.isPaused?.() ?? false;
    if (togglePause) {
      pausedState = !pausedState;
      opts.onPauseToggle?.(pausedState);
    }
    const includeUi =
      typeof overrideOpts?.includeUi === 'boolean' ? overrideOpts.includeUi : captureCfg.includeUi;
    void loadHelper().then(async (helper) => {
      if (helper) {
        await helper.captureAndUpload({
          apiUrl,
          canvas: opts.game.canvas,
          captureBasePng: snapshotPhaserPng,
          namePrefix: overrideOpts?.namePrefix || prefix,
          paused: pausedState,
          source: overrideOpts?.source || 'hotkey',
          includeUi,
          getMeta: opts.getMeta,
          showPopup: true,
        });
        return;
      }
      const pngBase64 = await snapshotPhaserPng();
      if (!pngBase64) return;
      const meta = {
        captured_at: new Date().toISOString(),
        source: overrideOpts?.source || ('hotkey' as const),
        paused_on_capture: pausedState,
        viewport: { width: opts.game.scale.width, height: opts.game.scale.height },
        ...opts.getMeta(),
      };
      void fetch(`${apiUrl}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pngBase64, namePrefix: overrideOpts?.namePrefix || prefix, meta }),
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
    if (e.code === captureCfg.silentHotkey) {
      e.preventDefault();
      capture(false, { source: 'hotkey' });
    } else if (e.code === captureCfg.pauseHotkey) {
      e.preventDefault();
      capture(true, { source: 'hotkey' });
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const pushLiveState = () => {
    if (!opts.getLiveState) return;
    void fetch(`${apiUrl}/api/game/live-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: opts.project || 'cinder-hop',
        ...opts.getLiveState(),
        ...(consumedBootJump ? { consumed_boot_jump: true } : {}),
      }),
    }).catch(() => {
      // sidecar offline — ignore
    });
  };
  const bootJump = decodeBootJumpParam();
  let consumedBootJump = Boolean(bootJump && opts.onLiveCommand);
  if (bootJump && opts.onLiveCommand) {
    queueMicrotask(() => {
      opts.onLiveCommand?.({ method: 'mise/jump_to', params: bootJump });
      pushLiveState();
    });
  }

  let es: EventSource | null = null;
  let liveHeartbeat: number | null = null;
  if (typeof EventSource !== 'undefined') {
    try {
      es = new EventSource(`${apiUrl}/api/scene/events`);
      es.onopen = () => {
        opts.onLiveBadge?.(true);
        pushLiveState();
        syncCaptureConfig();
      };
      es.onerror = () => opts.onLiveBadge?.(false);
      es.onmessage = (raw) => {
        try {
          const msg = JSON.parse(raw.data) as MiseSceneEvent;
          if (msg.type === 'capture_config' && msg.capture) {
            if (typeof msg.capture.silentHotkey === 'string') captureCfg.silentHotkey = msg.capture.silentHotkey;
            if (typeof msg.capture.pauseHotkey === 'string') captureCfg.pauseHotkey = msg.capture.pauseHotkey;
            if (typeof msg.capture.includeUi === 'boolean') captureCfg.includeUi = msg.capture.includeUi;
          }
          if (msg.type === 'transform') opts.onLiveTransform?.(msg);
          if (msg.type === 'data_saved') opts.onDataSaved?.(msg);
          if (msg.type === 'live_command' && msg.method) {
            if (msg.method === 'mise/snap_capture') {
              capture(Boolean(msg.params?.pause), {
                source: 'studio',
                namePrefix: typeof msg.params?.namePrefix === 'string' ? msg.params.namePrefix : undefined,
                includeUi: typeof msg.params?.includeUi === 'boolean' ? msg.params.includeUi : undefined,
              });
            } else {
              opts.onLiveCommand?.({ method: msg.method, params: msg.params || {} });
            }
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
