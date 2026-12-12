import type * as THREE from 'three';

export interface MiseSceneEvent {
  type: 'transform' | 'data_saved';
  file?: string;
  entityId?: string;
  kind?: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  props?: Record<string, unknown>;
}

export interface MiseBridgeOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  namePrefix?: string;
  getMeta: () => Record<string, unknown>;
  onToast?: (msg: string) => void;
  onLiveBadge?: (connected: boolean) => void;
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
    // ignore URL errors
  }
  return 'http://127.0.0.1:4174';
}

export function attachMiseBridge(opts: MiseBridgeOptions): {
  capture: (paused: boolean) => Promise<void>;
  recordFrameMs: (frameMs: number) => void;
  dispose: () => void;
} {
  const apiUrl = resolveMiseApiUrl();
  const prefix = opts.namePrefix || 'sunstone_keep';
  let frameWindow: number[] = [];
  let lastPerfPush = performance.now();

  const capture = async (paused: boolean): Promise<void> => {
    try {
      opts.renderer.render(opts.scene, opts.camera);
      const pngBase64 = opts.renderer.domElement.toDataURL('image/png');
      const meta = {
        captured_at: new Date().toISOString(),
        source: 'hotkey' as const,
        paused_on_capture: paused,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        ...opts.getMeta(),
      };
      const r = await fetch(`${apiUrl}/api/captures/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pngBase64, namePrefix: prefix, meta }),
      });
      if (r.ok) {
        const j = (await r.json()) as { rel?: string };
        opts.onToast?.(`Captured ${j.rel || 'frame'} → Mise Maker`);
      }
    } catch {
      opts.onToast?.('Mise Maker offline on :4174');
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (e.code === 'Backslash') {
      e.preventDefault();
      void capture(false);
    } else if (e.code === 'F10') {
      e.preventDefault();
      void capture(true);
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
      const samples = batch.map((ms, idx) => ({
        t_s: Number(((now - (batch.length - idx) * 16.6) / 1000).toFixed(2)),
        frame_ms: Number(ms.toFixed(2)),
        fps: Number((1000 / Math.max(ms, 1)).toFixed(1)),
      }));
      void fetch(`${apiUrl}/api/perf/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'three', target_fps: 60, samples }),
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
