# 5. Attach an Existing Game Incrementally

**Time:** 10 min · **Target:** Any existing game repository *(Phaser, Three.js, MonoGame, Bevy, Unity, Godot, or custom)*
**Goal:** Connect Mise Maker to your own game repo non-destructively and adopt deeper features only as you need them.
**Start here:** Open the **Welcome Launcher** (or click the **Project Switcher** in the top bar).

```mermaid
flowchart LR
    A["Tier 1 (~1m)<br/>Zero-Code Attach"] --> B["Tier 2 (~10m)<br/>Captures & Logs"]
    B --> C["Tier 3 (Optional)<br/>Live Bridge & Telemetry"]
```

---

## 1. Tier 1 — Zero-code attach (~1 minute)

### What you do

1. Click **Attach Existing Project** (or **Attach Existing Folder…** in the Project Switcher).
2. Enter or browse to your game folder and click **Inspect**.
3. Confirm the auto-detected engine, `assetsDir`, `dataDir`, and **Play** command, then click **Attach & Get Integration Prompt**.

### Impact

- Immediately unlocks **Home**, **Review & Notes** (`Q` — unified queue, agent delivery log & playtest toggle), **Assets** (2D/3D/audio triage + SHA-256 guard), **Tuning** (`data/` editing), **Performance** static budgets, top-bar **Review Queue**, and **MCP**—without touching a single line of game code.
- **Non-destructive by design:** Existing `CLAUDE.md` and `AGENTS.md` files are never overwritten (at most an opt-in guarded `<!-- mise-maker:start -->` pointer is appended).

![Attach Existing Project modal inspecting a repository and generating config](../images/attach-project-modal.png)

<details>
<summary><strong>Under the hood: Non-destructive inspection &amp; generated contract files</strong></summary>

- **Inspect (`POST /api/projects/inspect`):** Scans directory markers (`package.json`, `.csproj`, `Cargo.toml`, `ProjectSettings/ProjectVersion.txt`, `assets/`, `data/`) without modifying disk state.
- **Attach (`POST /api/projects/attach`):** Writes `studio.config.json`, `pipeline.config.json`, and `docs/MISE_MAKER.md`, keeping Mise Maker 100% outside your game's shipping build. See [Setup &amp; Daily Workflows](../getting-started/setup-and-workflows.md#2-creating-vs-attaching-a-game).

</details>

---

## 2. Tier 2 — Add playtest captures & log forwarding (~10 minutes)

### What you do

1. Copy the tailored **Integration Prompt** shown after attaching and hand it to your coding agent (or wire it yourself):
   - **Native games (MonoGame, Bevy, Unity, Godot):** Write screenshot PNG + optional `.meta.json` directly into `docs/captures/` when pressing `\` or `F10`.
   - **Browser games (Phaser, Three.js, WebGL):** POST screenshot PNG + `.meta.json` to `http://127.0.0.1:4174/api/captures/ingest`, and forward `window.onerror` / `unhandledrejection` to `/api/game/logs/ingest`.

### Impact

- Playtest screenshots stream live into **Captures** with drag-cropping and `world_pos` coordinate projection.
- Browser or Unity Editor/Play Mode errors appear in Studio's bottom **Logs** drawer and become readable by your agent via `game_control({ action: "logs" })`.

<details>
<summary><strong>Under the hood: Disk watch vs. localhost-only CORS ingest</strong></summary>

- Native writes into `docs/captures/` are detected automatically via `fs.watch` (`studio/server/captures.ts`).
- Browser games running on their own dev port (e.g. `:5181`) communicate with `:4174` over strict `applyLocalhostCors` rules restricted to localhost origins across 7 bridge routes—blocking external web origins by default. See [Security &amp; Trust Boundaries](../architecture/security-and-boundaries.md).

</details>

---

## 3. Tier 3 — Opt into live sync & telemetry when ready

### What you do

- Add only the live hooks useful for your genre:
  - Subscribe to `GET /api/scene/events` so **World & Scene** drags update the running game live *(or for **Unity**, open **Settings** `,` to scaffold the 1-way Read-Only World Mirror + `MiseBridge.cs`)*.
  - Batch frame times to `POST /api/perf/ingest` for live FPS/hitch timelines in **Performance**.
  - Report live player/camera state + explicitly supported `capabilities[]` to `POST /api/game/live-state` (or enable `bevy_remote` for Bevy).

### Impact

- Unlocks live **World & Scene** editing, live frame-time profiling, and honest **Live Controls**—while keeping your shipping build 100% free of Mise Maker dependencies.

<details>
<summary><strong>Under the hood: Honest Live Controls &amp; parity verification</strong></summary>

- **No fabricated buttons:** `POST /api/game/live-state` never invents default `capabilities`. If a game reports telemetry only (`capabilities: []` or omitted), `LiveControlsMenu` stays hidden rather than rendering dead buttons.
- **Unity safety:** Scaffolding Unity's bridge from **Settings** keeps **World & Scene** in Read-Only Mirror mode (`MiseSceneSync.cs` + `MiseLogStream.cs`) while enabling live logs, captures, and 3D Spatial Pins. See [Game Engines &amp; Stack Integrations](../integrations/engines.md).

</details>

---

## Wrap-Up & Next Steps

- Explore [Core Workspaces](../workspaces/core-workspaces.md) for full keyboard shortcuts across every tab.
- Connect your preferred harness in [Coding Agents &amp; Harnesses](../integrations/agents.md).
