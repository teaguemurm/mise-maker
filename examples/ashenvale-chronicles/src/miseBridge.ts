export interface MiseSceneEvent {
  type: 'transform' | 'data_saved' | 'live_command';
  file?: string;
  entityId?: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  method?: string;
  params?: Record<string, unknown>;
}

export interface PerfSample {
  fps: number;
  frame_ms: number;
  draw_calls: number;
  triangles: number;
  entities: number;
  scene: string;
}

const API = 'http://127.0.0.1:4174';

export function attachMiseBridge(opts: {
  project: string;
  engine: 'three' | 'phaser';
  capturePng: () => string;
  getMeta: () => Record<string, unknown>;
  getLiveState?: () => Record<string, unknown>;
  getPerfSample?: () => PerfSample;
  onSceneEvent?: (ev: MiseSceneEvent) => void;
}) {
  const sendCapture = async (paused: boolean, source: 'hotkey' | 'remote' = 'hotkey') => {
    const pngBase64 = opts.capturePng();
    if (!pngBase64) return;
    await fetch(`${API}/api/captures/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pngBase64,
        namePrefix: opts.project,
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
    if (e.code === 'Backslash') {
      e.preventDefault();
      void sendCapture(false, 'hotkey');
    }
    if (e.code === 'F10') {
      e.preventDefault();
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

  const es = typeof EventSource !== 'undefined' ? new EventSource(`${API}/api/scene/events`) : null;
  if (es) {
    es.onopen = pushState;
    es.onmessage = (raw) => {
      try {
        const msg = JSON.parse(raw.data) as MiseSceneEvent;
        if (msg.type === 'live_command' && msg.method === 'mise/snap_capture') {
          void sendCapture(Boolean(msg.params?.pause), 'remote');
        }
        opts.onSceneEvent?.(msg);
      } catch {}
    };
  }

  const hb = opts.getLiveState ? window.setInterval(pushState, 500) : null;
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
