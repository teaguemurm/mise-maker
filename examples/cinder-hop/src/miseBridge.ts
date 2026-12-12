import type Phaser from 'phaser';

export interface MiseSceneEvent {
  type: 'transform' | 'data_saved';
  file?: string;
  entityId?: string;
  kind?: string;
  col?: number;
  row?: number;
  position?: number[];
  props?: Record<string, unknown>;
}

export interface MiseBridgeOptions {
  game: Phaser.Game;
  namePrefix?: string;
  getMeta: () => Record<string, unknown>;
  onToast?: (msg: string) => void;
  onLiveBadge?: (connected: boolean) => void;
  isPaused?: () => boolean;
  onPauseToggle?: (paused: boolean) => void;
  onLiveTransform?: (ev: MiseSceneEvent) => void;
  onDataSaved?: (ev: MiseSceneEvent) => void;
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
  dispose: () => void;
} {
  const apiUrl = resolveMiseApiUrl();
  const prefix = opts.namePrefix || 'cinder_hop';
  let frameWindow: number[] = [];
  let lastPerfPush = performance.now();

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

  let es: EventSource | null = null;
  if (typeof EventSource !== 'undefined') {
    try {
      es = new EventSource(`${apiUrl}/api/scene/events`);
      es.onopen = () => opts.onLiveBadge?.(true);
      es.onerror = () => opts.onLiveBadge?.(false);
      es.onmessage = (raw) => {
        try {
          const msg = JSON.parse(raw.data) as MiseSceneEvent;
          if (msg.type === 'transform') opts.onLiveTransform?.(msg);
          if (msg.type === 'data_saved') opts.onDataSaved?.(msg);
        } catch {
          // ignore malformed SSE payloads
        }
      };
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
        body: JSON.stringify({ engine: 'phaser', scene: prefix, target_fps: 60, frames }),
      }).catch(() => {
        // sidecar offline — ignore
      });
    }
  };

  return {
    capture,
    recordFrameMs,
    dispose: () => {
      window.removeEventListener('keydown', onKeyDown);
      es?.close();
    },
  };
}
