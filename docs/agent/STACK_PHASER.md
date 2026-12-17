# Flagship Stack Blueprint — TypeScript + Phaser 3 (Vite)

**TypeScript + Phaser 3 (Vite)** is Mise Maker's zero-friction web flagship stack: instant browser reload, native JSON data tuning, and full 1:1 playtest capture parity with native engines via the sidecar's localhost capture ingest endpoint.

---

## 1. Recommended Project Layout

```
<game-dir>/
├── index.html
├── package.json            # vite, typescript, phaser
├── vite.config.ts          # server.port = 5175 (avoids collision with Studio on 5173!)
├── studio.config.json      # commands.play = ["npm", "run", "dev", "--", "--port", "5175"]
├── pipeline.config.json
├── AGENTS.md / CLAUDE.md
├── assets/                 # Served or copied so Studio & Phaser share one source of truth
├── data/                   # Declarative JSON files edited in Studio's Tuning / Custom tabs
├── docs/
│   ├── GAME_DESIGN.md
│   ├── captures/           # Receives live PNG + .meta.json from miseBridge.ts
│   └── review_ledger.json
├── .mise-maker/
│   └── tabs/               # Game-specific custom Mise Maker tabs (*.tsx)
└── src/
    ├── main.ts
    ├── miseBridge.ts   # Capture hotkey + live metadata snapshot bridge
    └── scenes/
```

### Sharing `assets/` and `data/` Cleanly with Vite
Configure `vite.config.ts` so the Phaser game can fetch or import directly from `<game-dir>/assets/` and `<game-dir>/data/` without duplicating files into `public/`:
- Pin `server.port = 5175` (never `5173`, which Mise Maker uses).
- Either set `publicDir: '.'` selectively via a tiny Vite middleware serving `/assets/*` and `/data/*` from disk (recommended so live edits in Studio's **Tuning** tab take effect immediately on reload without restarting Vite!), or import JSON modules directly with Vite HMR (`import.meta.hot`).

---

## 2. Drop-In Playtest Capture Bridge (`src/miseBridge.ts`)

Because browsers cannot write directly to disk, Mise Maker's local sidecar exposes localhost-only bridge endpoints:
- `GET http://127.0.0.1:4174/api/bridge/browser.js` — game-agnostic browser helper that composites the Phaser `<canvas>` with any HTML/CSS DOM HUD overlays by default (`includeUi: true`) and renders an isolated Shadow DOM "Capture saved" popup after every screenshot
- `GET http://127.0.0.1:4174/api/config/capture` — live capture config (`silentHotkey`, `pauseHotkey`, `includeUi`) synced with **Captures → Hotkeys**
- `POST http://127.0.0.1:4174/api/captures/ingest` — save playtest PNG + `.meta.json` straight into `docs/captures/`
- `POST http://127.0.0.1:4174/api/game/live-state` — heartbeat live state (`{ engine: 'phaser', level_id, paused, show_gizmos, god_mode, capabilities: ['pause', 'debug_overlays', 'god_mode', 'refill_vitals', 'reload_data'], player }`) to activate Studio's **Live Controls ▾** and **Snap Now**
- `GET http://127.0.0.1:4174/api/scene/events` — receive `transform`, `data_saved`, and `live_command` (`mise/set_debug`, `mise/snap_capture`, `mise/reload_data`)
- `POST http://127.0.0.1:4174/api/perf/ingest` — stream frame telemetry (include `project: '<slug>'` to scope frames to your project)

```
POST http://127.0.0.1:4174/api/captures/ingest
Content-Type: application/json
{
  "pngBase64": "data:image/png;base64,...",
  "namePrefix": "playtest",
  "meta": {
    "source": "hotkey",
    "paused_on_capture": false,
    "level_id": "stage_01",
    "camera": { "x": 320, "y": 180, "zoom": 2 },
    "viewport": { "width": 960, "height": 540 },
    "player": { "x": 320, "y": 180, "elevation": 0, "hp": 100, "max_hp": 100, "stamina": 100, "weapon": "sword", "state": "idle" },
    "entities": []
  }
}
```

Drop this ~40-line helper into any Phaser 3 game (dev-only) and call `attachMiseBridge(game, getMeta)` on boot:

```ts
import type Phaser from 'phaser';

export interface MiseSnapshotMeta {
  level_id?: string;
  room_id?: string;
  camera?: { x: number; y: number; zoom: number };
  viewport?: { width: number; height: number };
  player?: {
    x: number;
    y: number;
    elevation: number;
    hp: number;
    max_hp: number;
    stamina: number;
    weapon: string;
    state: string;
  };
  entities?: Array<{ id: string; kind: string; x: number; y: number; hp?: number }>;
}

const STUDIO_INGEST_URL = 'http://127.0.0.1:4174/api/captures/ingest';

export function attachMiseBridge(
  game: Phaser.Game,
  getSnapshotMeta: () => MiseSnapshotMeta
): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    const isSilent = e.code === 'Backslash';
    const isPauseSnap = e.code === 'F10';
    if (!isSilent && !isPauseSnap) return;
    e.preventDefault();

    const activeScene = game.scene.getScenes(true)[0];
    if (isPauseSnap && activeScene) {
      activeScene.scene.pause();
    }

    game.renderer.snapshot((image) => {
      if (!(image instanceof HTMLImageElement)) return;
      const meta = {
        captured_at: new Date().toISOString(),
        source: 'hotkey' as const,
        paused_on_capture: isPauseSnap,
        viewport: { width: game.scale.width, height: game.scale.height },
        ...getSnapshotMeta(),
      };
      void fetch(STUDIO_INGEST_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pngBase64: image.src,
          namePrefix: 'playtest',
          meta,
        }),
      }).catch(() => {
        // Mise Maker sidecar not running — ignore silently
      });
    });
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
```

> **Tip:** Make sure `preserveDrawingBuffer` isn't needed—`game.renderer.snapshot(...)` captures the WebGL/Canvas frame cleanly inside Phaser's render loop!

### Forwarding Browser Runtime & Asset Errors to Mise Maker
Web games can also forward `window` `error` / `unhandledrejection` and Phaser `loaderror` events to:
```
POST http://127.0.0.1:4174/api/game/logs/ingest
Content-Type: application/json
{ "entries": [{ "level": "error", "source": "asset", "message": "Failed to load hero_sheet.png" }] }
```
Forwarded errors appear in the Studio Console drawer (`stream: "browser"`), increment `mise_status.gameProcess.errorCount`, and can be queried via MCP `game_control({ action: "logs", stream: "browser", level: "error" })`. See `examples/cinder-hop/src/miseBridge.ts` for a complete working reference (including loop guard and duplicate collapsing).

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
2. Confirm `data/*.json` files parse cleanly and drive real runtime values.
3. Verify the game launches cleanly from Mise Maker's **▶ Play** button at `http://127.0.0.1:5175` and pressing `\` sends a capture straight into the **Captures** tab.

---

## Data-Driven Parity Enforcement (`verify` / `parity-audit`)
- **Single Source of Truth for Worlds & Tuning:** Author static stage layout, tile layers, placed entities, sprite sheet definitions, and gameplay parameters in declarative files under `data/` (for example, JSON/Tiled maps, animation manifests, or physics/system configs) rather than hardcoding world placements in Phaser scenes, so **World & Scene** and other Studio tabs stay 1:1 with the running game.
- **Discoverable Assets on Disk:** Store all playable sprites, textures, and audio as real files under `assets/` (loaded via `this.load.*`) rather than hiding them solely inside inline oscillators or procedural-only code.
- Mise Maker's `verify` and `parity-audit` actions enforce asset and scene parity automatically.
