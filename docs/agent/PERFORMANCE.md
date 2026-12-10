# Director's Console — Performance Lab Contract

Director's Console includes a **Performance** core workspace for every game project, combining:
1. **Zero-setup Asset & Build Budgets:** Scans `assets/` for estimated decoded RGBA+mipmap VRAM, oversized or NPOT textures, heavy uncompressed WAV/FLAC files, GLB/glTF mesh & triangle counts, and `dist/` or `target/release` build outputs.
2. **Live Telemetry & Process Monitor:** Receives rolling batched frames at `POST http://127.0.0.1:4174/api/perf/ingest` (localhost CORS enabled) and monitors managed process RSS/CPU, with one-click **Save Snapshot**.
3. **Snapshot Timeline, Attribution & Baseline Diffing:** Watches `<game-dir>/docs/perf/*.json` live over SSE, attributes frame time & hitch spikes across phases and zones, correlates frame time against runtime counters (`entities`, `draw_calls`, `particles`, `triangles`, `mem_mb`), and diffs any two runs.
4. **Review Ledger Integration:** Flags and notes saved to `perf_reviews` appear in **Review Inbox** and **Copy Review Prompt**.

---

## 1. Snapshot Location & Optional Benchmark Runner

- **Directory:** `<game-dir>/docs/perf/<timestamp>_<label>.json`
- **Optional One-Click Runner (`studio.config.json`):**
```json
{
  "commands": {
    "benchmark": ["node", "scripts/run_benchmark.mjs"]
  }
}
```
When clicked from **▶ Run Benchmark**, the sidecar executes `commands.benchmark` with:
- `DIRECTOR_PERF_LABEL` — human-readable run label (e.g. `baseline`, `batched_particles`)
- `DIRECTOR_PERF_DURATION_S` — requested capture duration in seconds (default `10`)
- `DIRECTOR_PERF_OUT` — suggested output path inside `docs/perf/`
- `STUDIO_GAME_DIR` — absolute path to the game repository

---

## 2. Canonical `PerfRunSnapshot` (`version: 1`) Schema

Only `version`, `label`, and `created_at` are required. Populate `frames` (recommended 120–1,800 frames) with whichever `phases`, counters, and `room_id`/`scene` tags your engine tracks:

```json
{
  "version": 1,
  "label": "baseline_stage01",
  "created_at": "2026-04-01T14:00:00Z",
  "source": "benchmark",
  "target_fps": 60,
  "engine": "phaser",
  "scene": "stage_01",
  "git": { "sha": "a1b2c3d", "branch": "main", "dirty": false },
  "frames": [
    {
      "t_ms": 0,
      "frame_ms": 11.4,
      "phases": { "physics": 2.1, "ai": 1.4, "particles": 2.6, "render": 4.8 },
      "entities": 42,
      "draw_calls": 28,
      "particles": 65,
      "mem_mb": 44.2,
      "room_id": "courtyard"
    },
    {
      "t_ms": 16.7,
      "frame_ms": 34.8,
      "phases": { "physics": 2.3, "ai": 1.6, "particles": 18.2, "render": 11.9 },
      "entities": 56,
      "draw_calls": 94,
      "particles": 340,
      "mem_mb": 46.8,
      "room_id": "shrine_bridge",
      "events": ["spawn_wave"]
    }
  ]
}
```

Director's Console automatically computes P50/P95/P99, 1% low FPS, hitch counts, per-phase `spike_avg_ms` (which phase balloons on hitch frames), zone summaries, counter Pearson correlations (`r`), memory leak slope (`MB/min`), automated bottleneck alerts, and before/after diffs.

---

## 3. Live Ingest Endpoint (`POST /api/perf/ingest`)

Any running web or native game can stream batched frame samples into the rolling 1,800-frame live buffer:

```http
POST http://127.0.0.1:4174/api/perf/ingest
Content-Type: application/json

{
  "engine": "phaser",
  "scene": "stage_01",
  "target_fps": 60,
  "frames": [
    { "t_ms": 1000, "frame_ms": 8.4, "phases": { "update": 2.1, "render": 5.3 }, "entities": 18, "mem_mb": 38.5 }
  ]
}
```

### Drop-In Web / Phaser Dev Helper (~30 lines)

```ts
const PERF_INGEST_URL = 'http://127.0.0.1:4174/api/perf/ingest';

export function createDirectorPerfProbe(engine = 'phaser', targetFps = 60) {
  const start = performance.now();
  let batch: Array<Record<string, unknown>> = [];
  let lastFlush = start;

  return {
    record(sample: {
      frame_ms: number;
      phases?: Record<string, number>;
      entities?: number;
      draw_calls?: number;
      particles?: number;
      scene?: string;
      room_id?: string;
      events?: string[];
    }) {
      const now = performance.now();
      const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;
      batch.push({
        t_ms: Math.round((now - start) * 10) / 10,
        ...(mem ? { mem_mb: Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 10) / 10 } : {}),
        ...sample,
      });
      if (now - lastFlush >= 400 && batch.length > 0) {
        const frames = batch;
        batch = [];
        lastFlush = now;
        void fetch(PERF_INGEST_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ engine, target_fps: targetFps, frames }),
        }).catch(() => {});
      }
    },
  };
}
```

### Rust + Bevy Integration Sketch

For Bevy (`dev` feature flag):
1. Record per-frame `Time::delta_secs_f64() * 1000.0`, entity count (`world.entities().len()`), active `room_id`/`state`, and phase timers (e.g. `FixedUpdate` physics, AI, combat, render) into a ring buffer `Resource`.
2. Either flush batches every ~500ms on a background thread to `POST http://127.0.0.1:4174/api/perf/ingest`, or dump a `PerfRunSnapshot` JSON file atomically into `docs/perf/<timestamp>_<label>.json` on hotkey / benchmark exit.
