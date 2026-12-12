# Flagship Stack Blueprint — TypeScript + Three.js (Vite)

**TypeScript + Three.js (Vite)** is Mise Maker's 3D web flagship stack: instant browser hot-reload, right-handed Y-up `.glb` / JSON scene parity with the 3D **World & Scene** editor, live SSE transform sync, and 1:1 playtest capture ingestion via the local sidecar.

*(Vanilla Three.js or React Three Fiber both work with these same sidecar endpoints—organize internal game code however fits the project best.)*

---

## 1. Recommended Project Layout

```
<game-dir>/
├── index.html
├── package.json            # vite, typescript, three, @types/three
├── vite.config.ts          # server.port = 5175 (avoids collision with Studio on 5173!)
├── studio.config.json      # commands.play = ["npm", "run", "dev", "--", "--port", "5175"]
├── pipeline.config.json
├── AGENTS.md / CLAUDE.md
├── assets/                 # .glb/.gltf models, textures, audio (single source of truth)
├── data/                   # Declarative JSON tuning & scenes (data/scenes/*.json)
├── docs/
│   ├── GAME_DESIGN.md
│   ├── captures/           # Receives live PNG + .meta.json from miseBridge.ts
│   └── review_ledger.json
├── .mise-maker/
│   └── tabs/               # Game-specific custom Mise Maker tabs (*.tsx)
└── src/
    ├── main.ts
    └── miseBridge.ts   # Capture hotkey + live World & Scene SSE sync
```

### Sharing `assets/` and `data/` Cleanly with Vite
- Pin `server.port = 5175` (never `5173`, which Mise Maker uses).
- Serve `/assets/*` and `/data/*` directly from `<game-dir>/assets/` and `<game-dir>/data/` (e.g. via a tiny Vite `configureServer` middleware) so live edits in Mise Maker's **Assets**, **Tuning**, and **World & Scene** tabs take effect immediately without copying files into `public/`.
- Match **World & Scene**'s right-handed **Y-up** coordinates and Euler **degrees** (or set `"rotationUnit": "rad"` in `data/scenes/*.json`; see `WORLD_GRID.md`).

---

## 2. Drop-In Capture & Live Scene Bridge (`src/miseBridge.ts`)

Because browsers cannot write directly to disk, Mise Maker exposes:
- `POST http://127.0.0.1:4174/api/captures/ingest` — saves playtest PNG + `.meta.json` straight into `docs/captures/`
- `GET http://127.0.0.1:4174/api/scene/events` — broadcasts live `transform` drag previews and `data_saved` reload events from the 3D **World & Scene** editor
- *(Optional)* `POST http://127.0.0.1:4174/api/perf/ingest` — streams live frame-time telemetry into **Performance** (`PERFORMANCE.md`)
- *(Optional)* `POST http://127.0.0.1:4174/api/game/logs/ingest` — forwards browser `error`, `unhandledrejection`, and `.glb` load failures into the Studio Console drawer and MCP `game_control({ action: "logs", stream: "browser" })`

Drop this helper into your project (dev-only) and wire it on boot:

```ts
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
  getMeta: () => Record<string, unknown>;
  onPauseToggle?: (paused: boolean) => void;
  onLiveTransform?: (ev: MiseSceneEvent) => void;
  onDataSaved?: (ev: MiseSceneEvent) => void;
}

const MISE_API = 'http://127.0.0.1:4174';

export function attachMiseBridge(opts: MiseBridgeOptions): () => void {
  const sendCapture = async (paused: boolean) => {
    if (paused) opts.onPauseToggle?.(true);
    // Render immediately before reading canvas so preserveDrawingBuffer is not required
    opts.renderer.render(opts.scene, opts.camera);
    const pngBase64 = opts.renderer.domElement.toDataURL('image/png');
    const meta = {
      captured_at: new Date().toISOString(),
      source: 'hotkey' as const,
      paused_on_capture: paused,
      viewport: {
        width: opts.renderer.domElement.clientWidth,
        height: opts.renderer.domElement.clientHeight,
      },
      ...opts.getMeta(),
    };
    await fetch(`${MISE_API}/api/captures/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pngBase64, namePrefix: 'playtest', meta }),
    }).catch(() => {
      // Sidecar not running — ignore silently
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    if (e.code === 'Backslash') {
      e.preventDefault();
      void sendCapture(false);
    } else if (e.code === 'F10') {
      e.preventDefault();
      void sendCapture(true);
    }
  };
  window.addEventListener('keydown', onKeyDown);

  let es: EventSource | null = null;
  if (typeof EventSource !== 'undefined' && (opts.onLiveTransform || opts.onDataSaved)) {
    es = new EventSource(`${MISE_API}/api/scene/events`);
    es.onmessage = (raw) => {
      try {
        const msg = JSON.parse(raw.data) as MiseSceneEvent;
        if (msg.type === 'transform') opts.onLiveTransform?.(msg);
        if (msg.type === 'data_saved') opts.onDataSaved?.(msg);
      } catch {
        // ignore malformed SSE payloads
      }
    };
  }

  return () => {
    window.removeEventListener('keydown', onKeyDown);
    es?.close();
  };
}
```

See `examples/sunstone-keep/src/main.ts` and `examples/sunstone-keep/src/miseBridge.ts` in the Mise Maker repo for a complete working reference (including `SkeletonUtils.clone` for rigged `.glb` models, live perf telemetry, and browser error forwarding).

---

## 3. Recommended `package.json` Scripts

```json
{
  "scripts": {
    "dev": "vite --host 127.0.0.1 --port 5175",
    "build": "tsc --noEmit && vite build",
    "typecheck": "tsc --noEmit"
  }
}
```

- `commands.play`: `["npm", "run", "dev", "--", "--port", "5175"]`
- `commands.linter`: `["npm", "run", "typecheck"]`

---

## 4. Verification Checklist Before Human Playtest

1. Run `npm run typecheck` and `npm run build` with zero errors.
2. Confirm `data/scenes/*.json` and any `assets/models/*.glb` load cleanly with no missing-mesh console errors.
3. Verify the game launches from Mise Maker's **▶ Play** button (`http://127.0.0.1:5175`), pressing `\` sends a capture straight into **Captures**, and dragging an object in **World & Scene** updates the running 3D scene live.

---

## Data-Driven Parity Enforcement (`verify` / `parity-audit`)
- **Single Source of Truth for Worlds:** Author all static world geometry and placed entities in your declarative scene files (`data/scenes/*.json`, loaded by `rebuildScene` or your equivalent scene builder) rather than hardcoding them in runtime scripts—for example, environment geometry, props, lights, characters, interactables, or objectives—so **World & Scene** and the live 3D game stay 1:1 identical and colliders live-sync on SSE transforms.
- **Explicit Opt-Outs for Pure VFX / Base Surfaces:** Annotate purely ephemeral runtime VFX meshes (such as particles, trails, or transient indicators) or base procedural ground/backdrop helpers with `// @mise-fx` or `// @mise-floor`.
- **Discoverable Assets on Disk:** Store playable audio/SFX as real `.ogg`/`.wav` files under `assets/audio/` (logged in `assets/provenance.json`) rather than hiding audio solely inside inline Web Audio oscillators, so the **Assets** tab exposes every visual, 3D, and audio asset for inspection and audition.
- Mise Maker's `verify` and `parity-audit` actions enforce these rules automatically on every check.
