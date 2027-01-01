# Real-Time Sync & Live Engine Bridge

Mise Maker keeps the browser Studio UI, the local sidecar, the running game process, and connected coding agents synchronized in real time using **Server-Sent Events (SSE)**, **localhost-only CORS ingest**, **capability-gated live controls**, and native editor bridges.

---

## 1. Server-Sent Events (SSE) Channels

Rather than polling on timers, the Studio UI subscribes to domain-scoped `text/event-stream` endpoints exposed by [`studio/server/index.ts`](../../studio/server/index.ts):

| SSE Endpoint | Trigger Source | UI / Agent Consumers |
| :--- | :--- | :--- |
| `GET /api/ledger/events` | Human verdicts, MCP `review_mark_addressed`, asset rescan, verify status | Top-bar Review Queue badges, Home Quality Gate, active workspace `AgentFixBanner` |
| `GET /api/captures/events` | `fs.watch` on `docs/captures/` or `POST /api/captures/ingest(-media)` | Captures inbox live refresh + toast notifications |
| `GET /api/game/logs/events` | `POST /api/game/logs/ingest`, managed game stdout/stderr, `POST /api/game/clear-logs` | Studio bottom Logs drawer live updates (< 200ms) for browser & Unity Editor/Play Mode logs |
| `GET /api/scene/events` | `POST /api/scene/live-transform` (from World & Scene gizmos) | Running web/native games subscribed via `EventSource` (Localhost CORS enabled) |
| `GET /api/perf/events` | `fs.watch` on `docs/perf/` or `POST /api/perf/ingest` | Performance tab live telemetry chart & snapshot list |
| `GET /api/simulations/events` | `fs.watch` on `docs/simulations/` | Simulations tab snapshot list |
| `GET /api/design/events` | `fs.watch` on `docs/GAME_DESIGN.md` & `docs/design_audit.json` | Design Audit tab live reload |
| `GET /api/custom-tabs/events` | `fs.watch` on `.mise-maker/tabs/` | Studio hot-reload of compiled custom tab ESM modules + MCP `resources/list_changed` |
| `GET /mcp` | MCP server notifications | Connected Streamable HTTP coding agents |

---

## 2. Live Telemetry & Honest Capability Gating

Running games can optionally push live runtime state to the sidecar via `POST /api/game/live-state`:

```mermaid
sequenceDiagram
    participant Game as Running Game<br/>(Web / Native)
    participant Sidecar as Sidecar<br/>(:4174)
    participant UI as Studio UI<br/>(LiveControlsMenu)
    participant Agent as MCP Agent<br/>(game_live_rpc)

    Game->>Sidecar: POST /api/game/live-state<br/>{ scene, player, entities, capabilities }
    Sidecar-->>UI: Exposes live state &<br/>advertised capabilities[]
    Note over UI: If capabilities is empty/omitted,<br/>LiveControlsMenu stays HIDDEN.
    UI->>Sidecar: Live control action<br/>(gated by capabilities)
    Agent->>Sidecar: game_live_rpc(method, params)<br/>(gated by capabilities)
    Sidecar->>Game: Forward via Bevy Remote /<br/>SSE / live bridge
```

### Strict Honesty Rule (No Fabricated Controls)

Mise Maker enforces **Honest Live Controls**:
- `POST /api/game/live-state` **never fabricates default `capabilities`**. If a game reports telemetry only (`capabilities: []` or omitted), `LiveControlsMenu` stays hidden instead of rendering unbound buttons that silently fail.
- Both `LiveControlsMenu` in the UI and `dispatchLiveRpcUnified` in the sidecar validate every live control command against the running game's explicitly advertised `capabilities` array.

---

## 3. Live World & Scene Transform Sync

When you drag, rotate, or scale an object in **World & Scene** (`Scene2DView` or `Scene3DView`), Studio sends:

```http
POST /api/scene/live-transform
Content-Type: application/json

{
  "file": "data/scenes/courtyard.json",
  "entityId": "torch_west",
  "position": [4.5, 1.2, -3.0],
  "rotation": [0, 1.57, 0],
  "scale": [1, 1, 1],
  "props": { "intensity": 2.4 }
}
```

The sidecar fans this payload out immediately to every subscriber on `GET /api/scene/events` (which carries localhost CORS headers so browser games like Phaser and Three.js can open `new EventSource("http://127.0.0.1:4174/api/scene/events")` directly, and native engines like MonoGame can read the HTTP SSE stream). Optionally, when `forwardToBevy: true` is set, the transform is also forwarded over `bevy_remote`.

---

## 4. Browser Game Localhost CORS Ingest

Browser-based games (e.g., Phaser or Three.js running on `http://127.0.0.1:5181`) communicate directly with the sidecar on `:4174` across localhost ports. The sidecar handles `OPTIONS` preflights and attaches strict localhost-only CORS headers (`applyLocalhostCors`) exclusively for these 9 bridge endpoints:

1. `GET /api/bridge/browser.js` — Sidecar-served game-agnostic browser capture & popup runtime (composites WebGL/2D `<canvas>` + visible HTML/CSS DOM UI by default when `includeUi: true`, strips `data-mise-overlay="true"`, and shows an isolated Shadow DOM "Capture saved" popup after each shot)
2. `GET /api/config/capture` — Live capture settings (`silentHotkey`, `pauseHotkey`, `includeUi`) readable by browser/engine bridges (also broadcast as `capture_config` over `/api/scene/events` when changed)
3. `POST /api/captures/ingest` — Base64/multipart screenshot PNG + `.meta.json` ingest
4. `POST /api/captures/ingest-media` — Large screenshot or video clip (`.mp4`/`.webm`/`.mov`, up to 100 MB) + markers
5. `POST /api/perf/ingest` — Live frame-time & phase telemetry batches
6. `POST /api/game/logs/ingest` — Forwarded browser errors (`stream="browser"`) and Unity Editor/Play Mode/Compiler logs (`stream="unity"`, scoped by `X-Mise-Project`, visible live in Studio's Logs drawer and MCP `game_control`)
7. `POST /api/game/live-state` — Live player/camera/entity telemetry, advertised `capabilities[]`, and `checkpoints[]`
8. `POST /api/game/verify-jump-next` — Step to the next jumpable `Ready to verify` item directly from in-game (e.g. Godot `F8`)
9. `GET /api/scene/events` — SSE stream of World & Scene edits
10. `POST /api/scene/live-transform` — Bidirectional scene transform updates

---

## 4.5. Direct Verification Jump (`verify_target` & `mise/jump_to`)

Review deliveries (`agent_fix.verify_target`) and derived capture/pin targets can warp the running game straight to the exact review state:
- **`POST /api/game/verify-jump`:** Dispatches `mise/jump_to` (or capability-gated `mise/teleport_player` / `mise/teleport_camera` fallbacks) when connected, or launches `commands.play` with `MISE_VERIFY_TARGET` (plus `?mise_jump=<base64url>` for web games and a 45s `pendingBootJump` heartbeat fallback cleared by `consumed_boot_jump: true`).
- **`POST /api/game/verify-jump-next`:** Cycles through all jumpable `Ready to verify` items (used by the Review Queue toolbar, `ReviewFocusModal`, `LiveControlsMenu`, and Godot's `F8` hotkey).
- **Checkpoints (`checkpoints[]`):** Games advertise registered dev checkpoints on `POST /api/game/live-state`; Studio exposes them inside `LiveControlsMenu` and MCP `mise_status.liveBridge.checkpoints`.

---

## 5. Native Engine Bridges

### Bevy Remote Protocol Proxy (`studio/server/bevyProxy.ts`)
- Forwards JSON-RPC calls from `POST /api/bevy/rpc` (and MCP `game_live_rpc`) to `studio.config.json` → `bevyRemoteUrl` (default `http://127.0.0.1:15702`) with fast offline detection so the browser stays single-origin.
- Restricts MCP `game_live_rpc` to safe method prefixes: `mise/*`, `bevy/query`, `bevy/get`, and `bevy/list`.
- Standard `mise/*` RPCs include `mise/get_snapshot`, `mise/teleport_camera`, `mise/teleport_player`, `mise/set_debug`, `mise/step_frame`, `mise/refill_vitals`, `mise/respawn_enemies`, `mise/get_telemetry`, `mise/clear_telemetry`, `mise/capture_view`, and `mise/reload_data`.

### Unity Editor Integration (`studio/server/unityEditor.ts` & `unityTemplates.ts`)
- Reads `ProjectSettings/ProjectVersion.txt` (`m_EditorVersion`) to locate the exact installed Unity Hub Editor binary across macOS, Windows, and Linux.
- **`POST /api/unity/open-editor`:** Focuses an already-open Unity Editor instance for the project or launches the matching version (falling back to Unity Hub if unavailable).
- **`POST /api/unity/scaffold-bridge`:** Scaffolds lightweight C# bridge scripts (`Assets/Editor/` / runtime capture & telemetry helpers) so Unity games participate in captures, live telemetry, and review loops without heavy packages.

### Godot 4 (GDScript) Integration (`studio/server/godotEditor.ts`, `godotTscn.ts` & `godotTemplates.ts`)
- Discovers Godot 4 binaries across `PATH`, `GODOT_BIN`, macOS `/Applications/Godot*.app`, Windows install paths, and Linux standard locations so **▶ Play** and **`POST /api/godot/open-editor`** work even without `godot` on `PATH`.
- **Direct `.tscn` Scene Reader (`GET /api/godot/scenes`):** Parses Godot `.tscn` scenes directly from disk (no mirror plugin required), including `Transform3D` matrix composition, instanced `.glb`/`.tscn` sub-scenes, `Sprite3D` billboards, and Godot 4.3+ `TileMapLayer` data, with a live file watcher refreshing **World & Scene** on save.
- **`POST /api/godot/scaffold-bridge`:** Scaffolds zero-dependency `addons/mise_maker/mise_bridge.gd` and registers `[autoload] MiseBridge` in `project.godot` for `\`/`F10` full-viewport captures, live heartbeat & remote controls, non-blocking SSE `/api/scene/events` sync, frame-time perf streaming, and `stream="godot"` log forwarding.
