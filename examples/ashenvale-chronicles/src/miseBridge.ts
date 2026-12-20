export interface MiseSceneEvent {
  type: 'transform' | 'data_saved' | 'live_command' | 'capture_config';
  file?: string;
  entityId?: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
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
    project?: string;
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

export interface PerfSample {
  fps: number;
  frame_ms: number;
  draw_calls: number;
  triangles: number;
  entities: number;
  scene: string;
}

function resolveMiseApiUrl(): string {
  try {
    const param = new URLSearchParams(window.location.search).get('miseApi');
    if (param) {
      const parsed = new URL(param);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
      ) {
        return param.replace(/\/+$/, '');
      }
    }
  } catch {
    // fallback to default
  }
  return 'http://127.0.0.1:4174';
}

const API = resolveMiseApiUrl();

export function attachMiseBridge(opts: {
  project: string;
  engine: 'three' | 'phaser';
  canvas?: HTMLCanvasElement | null;
  capturePng: () => string | Promise<string>;
  getMeta: () => Record<string, unknown>;
  getLiveState?: () => Record<string, unknown>;
  getPerfSample?: () => PerfSample;
  onSceneEvent?: (ev: MiseSceneEvent) => void;
  onPauseToggle?: (paused: boolean) => void;
}) {
  let captureCfg = { silentHotkey: 'Backslash', pauseHotkey: 'F10', includeUi: true };
  let helperPromise: Promise<MiseBrowserBridgeModule | null> | null = null;
  const loadHelper = (): Promise<MiseBrowserBridgeModule | null> => {
    if (!helperPromise) {
      helperPromise = (import(/* @vite-ignore */ `${API}/api/bridge/browser.js`) as Promise<MiseBrowserBridgeModule>).catch(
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
      const cfg = await helper.fetchCaptureConfig(API);
      captureCfg = {
        silentHotkey: cfg.silentHotkey || 'Backslash',
        pauseHotkey: cfg.pauseHotkey || 'F10',
        includeUi: cfg.includeUi !== false,
      };
    });
  };
  syncCaptureConfig();

  const sendCapture = async (
    paused: boolean,
    source: 'hotkey' | 'studio' = 'hotkey',
    overrideOpts?: { namePrefix?: string; includeUi?: boolean }
  ) => {
    const includeUi =
      typeof overrideOpts?.includeUi === 'boolean' ? overrideOpts.includeUi : captureCfg.includeUi;
    const helper = await loadHelper();
    if (helper) {
      await helper.captureAndUpload({
        apiUrl: API,
        canvas: opts.canvas,
        captureBasePng: opts.capturePng,
        namePrefix: overrideOpts?.namePrefix || opts.project,
        project: opts.project,
        paused,
        source,
        includeUi,
        getMeta: opts.getMeta,
        showPopup: true,
      });
      return;
    }
    const pngBase64 = await opts.capturePng();
    if (!pngBase64) return;
    await fetch(`${API}/api/captures/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pngBase64,
        namePrefix: overrideOpts?.namePrefix || opts.project,
        project: opts.project,
        meta: {
          captured_at: new Date().toISOString(),
          source,
          paused_on_capture: paused,
          ...opts.getMeta(),
        },
      }),
    }).catch(() => {});
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (e.code === captureCfg.silentHotkey) {
      e.preventDefault();
      void sendCapture(false, 'hotkey');
    } else if (e.code === captureCfg.pauseHotkey) {
      e.preventDefault();
      opts.onPauseToggle?.(true);
      void sendCapture(true, 'hotkey');
    }
  };
  window.addEventListener('keydown', onKey);

  const pushState = () => {
    if (!opts.getLiveState) return;
    void fetch(`${API}/api/game/live-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project: opts.project,
        engine: opts.engine,
        ...opts.getLiveState(),
      }),
    }).catch(() => {});
  };

  const startedAt = performance.now();
  const perfBuf: Array<{
    t_ms: number;
    frame_ms: number;
    draw_calls: number;
    triangles: number;
    entities: number;
    scene: string;
  }> = [];

  const samplePerf = () => {
    if (!opts.getPerfSample) return;
    const s = opts.getPerfSample();
    perfBuf.push({
      t_ms: Math.round((performance.now() - startedAt) * 100) / 100,
      frame_ms: s.frame_ms,
      draw_calls: s.draw_calls,
      triangles: s.triangles,
      entities: s.entities,
      scene: s.scene,
    });
    if (perfBuf.length >= 4) {
      const frames = perfBuf.splice(0, perfBuf.length);
      void fetch(`${API}/api/perf/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: opts.project,
          engine: opts.engine,
          scene: s.scene,
          target_fps: 60,
          frames,
        }),
      }).catch(() => {});
    }
  };

  let es: EventSource | null = null;
  if (typeof EventSource !== 'undefined') {
    try {
      es = new EventSource(`${API}/api/scene/events`);
      es.onopen = () => {
        pushState();
        syncCaptureConfig();
      };
      es.onerror = () => {
        // EventSource automatically retries; suppress unhandled noise when sidecar is offline
      };
      es.onmessage = (raw) => {
        try {
          const msg = JSON.parse(raw.data) as MiseSceneEvent;
          if (msg.type === 'capture_config' && msg.capture) {
            if (typeof msg.capture.silentHotkey === 'string') captureCfg.silentHotkey = msg.capture.silentHotkey;
            if (typeof msg.capture.pauseHotkey === 'string') captureCfg.pauseHotkey = msg.capture.pauseHotkey;
            if (typeof msg.capture.includeUi === 'boolean') captureCfg.includeUi = msg.capture.includeUi;
          }
          if (msg.type === 'live_command' && msg.method === 'mise/snap_capture') {
            void sendCapture(Boolean(msg.params?.pause), 'studio', {
              namePrefix: typeof msg.params?.namePrefix === 'string' ? msg.params.namePrefix : undefined,
              includeUi: typeof msg.params?.includeUi === 'boolean' ? msg.params.includeUi : undefined,
            });
          }
          opts.onSceneEvent?.(msg);
        } catch {}
      };
    } catch {
      es = null;
    }
  }

  const hb = opts.getLiveState ? window.setInterval(pushState, 4000) : null;
  const perfTimer = opts.getPerfSample ? window.setInterval(samplePerf, 250) : null;
  pushState();

  return {
    capture: sendCapture,
    pushState,
    dispose: () => {
      window.removeEventListener('keydown', onKey);
      if (hb !== null) window.clearInterval(hb);
      if (perfTimer !== null) window.clearInterval(perfTimer);
      es?.close();
    },
  };
}
