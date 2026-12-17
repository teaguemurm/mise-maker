# Mise Maker — Roadmap & Future Ideas

A loose collection of planned improvements and exploratory ideas for `mise-maker`. Everything here is **subject to change** — items may shift in priority, evolve, or be dropped entirely based on real-world battle-testing and feedback. Already-shipped capabilities live in [`README.md`](README.md) and [`docs/`](docs/README.md); this file only tracks what isn't built yet.

> **Scope & Stabilization Discipline:** Built-in genre tabs remain feature-frozen as toggleable starter examples. Priority goes to **stability, battle-testing, and making the core Human ↔ Agent loop rock-solid** before adding major new surfaces.

---

## 1. Battle-Testing, Stability & Real-World Reliability *(Top Priority)*

The highest-leverage work right now is proving Mise Maker out in real day-to-day game development rather than adding new tabs:
- **Multi-Week Dogfooding on Real Games:** Build and maintain non-trivial games across supported engines (2D/3D web, MonoGame, Bevy, and Unity 2D/3D) to surface friction that synthetic demos and quick smoke tests miss.
- **Scale & Long-Session Hardening:** Stress-test large asset folders, deep `data/` hierarchies, long capture histories, and multi-round MCP sessions for UI responsiveness, memory leaks, and edge-case bugs.
- **Cross-Platform & Toolchain Polish:** Smooth out Windows/Linux/macOS process lifecycle quirks, Unity/native attach edge cases, and flaky setup/verification flows.
- **MCP Loop Reliability:** Continue tightening tool clarity, error recovery, and token efficiency based on real agent runs across Claude Code, Cursor, Codex, and Antigravity.

---

## 2. Manual Asset Override *(In-Place Replacement + Safety Guard)*

Let developers swap any canonical asset (`.png`, `.wav`/`.ogg`, `.glb`/`.fbx`) directly inside **Assets** with a file they provide themselves — skipping an unnecessary LLM round-trip while keeping exact file paths and Unity `.meta` GUIDs intact:
- **Pre-Write Destructive Warning:** Inspect incoming files before overwriting and warn on risky changes (resized 2D sprites/textures, 3D swaps with dropped rigs or missing animation clips, uncommitted git edits, or active agent proposals).
- **Safe Provenance & Instant Undo:** Stamp `approved` (`manual-provide`), update `assets/provenance.json` / `CREDITS.md`, optionally transcode cross-format audio via `ffmpeg`, and keep a local cache backup for 1-click **Undo**.
- **Modality-Aware Agent Follow-Up:** Automatically (or via 1-click) queue an `Integration` note instructing the agent *"DO NOT overwrite this human-approved asset"* while verifying code, sprite-slice, or rig/animation bindings.

---

## 3. Deterministic Helpers for Better Agent Results

Mise Maker stays agent-native — the goal here isn't zero-LLM workflows, but removing mechanical boilerplate and protocol drift so coding agents spend their context on actual game code and creative fixes:
- **Non-Unity Bridge & Probe Scaffolding:** Give Phaser, Three.js, MonoGame, and Bevy the same 1-click bridge/perf-probe scaffolding that Unity has (`MiseBridge.cs`), so agents only wire 1–2 loop hooks instead of hand-writing HTTP/SSE/.meta contracts.
- **Deeper Attach-Time Repo Inspection:** Walk existing project trees and manifests (`package.json`, `Cargo.toml`, `.csproj`, `project.godot`) deterministically on attach so agents start turn 1 with accurate paths, test commands, and enabled labs.
- **Static `data-fields.json` Inference:** Infer starter `ref` foreign keys, `$self` pointers, `asset` filters, and numeric bounds across `data/` and `assets/` so both humans and agents get cleaner schemas out of the box.
- **Custom-Tab Skeleton & `.mcp.json` Helpers:** Offer optional starter skeletons with `tabMeta.mcp`, `useGameData`, and `useCustomReview` pre-wired (plus 1-click `.mcp.json` / `.cursor/mcp.json` setup) so agents hit `mcpReadiness: 100` on the first compile.
- **Deterministic Asset Finishing:** Expose repeatable Node/`ffmpeg` actions (WAV→OGG conversion, LUFS normalization, sprite-sheet dimension extraction) for cleaning up assets and resolving `Performance → Budgets` warnings.

---

## 4. Shaders, Lighting & Live Look-Dev *("Lighting Desk" Workflow)*

Resolve the middle ground between agent-owned shader/render code and human-owned *mise-en-scène* without duplicating engine renderers inside Studio — **the agent rigs the stage in code, while the human drives the lighting desk and views results live in the real game**:
- **Live Uniform & Environment Sync Over SSE:** Extend the existing `POST /api/scene/live-transform` → `GET /api/scene/events` pattern with a live data/uniform patch stream (`POST /api/data/live-patch` or environment/material patches) so dragging `Tuning` / `dataFields` color pickers, sliders, LUT pickers, or sun-angle controls updates the running game's real shaders, fog, and post-FX at 60fps before committing to `data/`.
- **Scene `environment` & Spatial Light Gizmos:** Add an optional, engine-agnostic `environment` block to `data/scenes/*.json` (sky/background, ambient/hemisphere tint, directional sun azimuth/elevation/intensity, fog, exposure) plus directional/spot light gizmos in **World & Scene** so Studio serves as a spatial blocking plot while live SSE pushes exact values to the game renderer.
- **"Look Takes" (Multi-Option Lighting & Shader Auditioning):** Combine asset-style multi-option proposals with batch `capture-views` from fixed camera bookmarks so agents can propose 2–4 named lighting/shader presets (e.g., `amber_dusk`, `storm_teal`, `high_contrast_ink`), letting humans A/B swipe identical frames, leave critique, promote the winning preset, and fine-tune it live.
- **Uniform Discovery & Per-Game Look-Dev Desks:** Establish a lightweight convention for exposing tunable shader constants (`data/lighting/*.json`, `data/materials/*.json`, or `@mise-param` metadata synced into `data-fields.json`) alongside `.mise-maker/tabs/*.tsx` recipes for game-specific look-dev consoles (time-of-day curves, weather blends, cel ramps, or palette swaps).
- **VFX Showcase Triggers & Sandbox Controls (`game_live_rpc`):** Pair Look-Dev / VFX custom-tab sliders with live RPC test buttons (e.g., spawn explosion bursts, impact sparks, enemy laser telegraphs, shell casings, or toggle quality/weather presets on demand in the running game) and fixed-camera `capture-views` presets so transient combat VFX can be inspected and compared reproducibly.

---

## 5. Screen-Space UI & Menu Layout Mode *(World & Scene)*

Give code-first games (Phaser, Three.js, MonoGame, Bevy, HTML overlays) direct visual control over HUDs, dialogue boxes, and menus right inside **World & Scene** without adding a new built-in tab or rebuilding Figma — **agents own widget rendering and input bindings in code, while humans direct screen-space layout**:
- **Declarative `data/ui/*.json` (`space: "screen"`) + `SceneUIView`:** Dedicated pure layout model (`uiLayoutModel.ts`) and self-contained `SceneUIView.tsx` plugged into `LevelBlueprintTab`'s scene switcher under **UI & Menus** (keeping `Scene2DView.tsx` clean and untouched).
- **9-Point Anchors, Stretch Insets & Aspect-Ratio Reflow:** Interactive 3×3 anchor matrix (recalculating offsets automatically so re-anchoring preserves screen position), resize handles, grid/centerline snap, simple parent grouping, and 1-click viewport presets (`16:9`, `16:10`, `21:9`, `4:3`, `9:16`) with 90% action / 80% title safe-area reticles.
- **Capture Ghost Backdrops & State Filtering:** Toggle any real gameplay screenshot from `docs/captures/` behind the UI frame at 1:1 scale to spot overlap and readability issues immediately, plus state pills (`hud`, `dialogue`, `quest_log`, `battle`, `pause`) so overlays don't stack while editing.
- **Live SSE Sync & Zero-Churn Ledger Reuse:** Stream anchor/offset/size/visibility/style edits live into the running game over `/api/scene/live-transform` → `/api/scene/events`, reuse existing `level_pins` / `level_entity_reviews` / `level_general_feedback` for agent handoff, and prove the full loop first in `examples/ashenvale-chronicles` (`data/ui/jrpg_hud.json`).

---

## 6. Code & Architecture Hygiene Gate *(Brownfield Codebases)*

An asset-review-style sanity check for code and architectural decisions — especially helpful when introducing coding agents to an existing human-written codebase:
- **Brownfield House Rules:** One-time guided audit that distills team conventions (layer/dependency boundaries, engine hot-path anti-patterns like `FindObjectOfType` or allocations in `Update()`, complexity/package budgets) into a human-approved contract served over MCP.
- **Native Analyzer Ingestion & Delta Triage:** Ingest JSON/SARIF output from existing tools (`Roslyn`, `NetArchTest`, `eslint`, `cargo clippy`, `dependency-cruiser`) alongside lightweight diff checks, surfacing high-signal architectural violations and human waivers in the Review Queue.

---

## 7. Team Collaboration & Audit Readiness

Evolve Mise Maker from a single-developer local tool into something multi-dev teams and publishers can share without heavy SaaS lock-in:
- **Git-Safe Sharded Ledger:** Split monolithic `docs/review_ledger.json` into per-item/domain files or append-only events to eliminate merge conflicts across branches.
- **Reviewer Identity & Sign-Off Trail:** Populate real `reviewer` / `approved_by` / `updated_by` attribution (from git config or Studio profile) plus `assigned_to`, turning reviews into an auditable human sign-off log alongside `assets/provenance.json`.
- **Shared vs. Local Config Split & LFS Presets:** Keep `studio.config.json` and `pipeline.config.json` portable across teammates, move machine paths into gitignored `.mise-maker/local.json`, and provide `.gitattributes` / session-pruning presets for `docs/captures/`.
- **Exportable "Director Dailies" / Provenance Report:** One-click static HTML/Markdown summary of captures, asset provenance mix, and human sign-off history shareable with producers or publishers without requiring Node.
- **Opt-In Shared Team Review:** Optional LAN / self-hosted / PR-synced review hub so non-technical artists, designers, QA, and producers can inspect captures and leave feedback without running the game locally.

---

## 8. Thin Godot 4 QA Bridge

Building on existing `project.godot` detection and toolchain preflight, ship a lightweight GDScript `Autoload` (`mise_bridge.gd`) + `docs/agent/STACK_GODOT.md` focused strictly on what Godot's editor lacks natively: `\`/`F10` playtest captures with `.meta.json` world-space projection, optional live camera teleport / verification re-captures, asset provenance, and MCP routing.

---

## 9. Proactive QA & Richer In-Game Capture Ideas

- **Headless Overnight Playtest & Invariant Sweeps:** Let scripted bot fuzzers / multi-seed runs execute overnight and drop screenshots + `.meta.json` into **Captures** whenever an invariant triggers (OOB fall, frame spike, soft-lock, asset error).
- **Native Bevy In-Game Annotation Overlay (`bevy_mise_feedback`):** Dev-only Bevy plugin for freeze-frame marquee cropping, quick tags/comments, and live entity/asset raycast picking without leaving the game window, writing straight to `docs/captures/` and `docs/review_ledger.json`.
- **In-Engine Retroactive Rolling Frame Ring Buffer:** Keep the last 3–5 seconds of gameplay frames in memory and dump a clip to **Captures** on hotkey press (building on the video player + 1-frame scrubber already in **Captures**).
- **Push-to-Talk Voice Notes:** Hold a PTT key while playtesting to speak an observation aloud, auto-attaching frame + `.meta.json` + local transcription (`whisper.cpp` or API) as a draft capture review.

---

## 10. Security & Sandboxing Hardening *(Untrusted Repos & Process Isolation)*

Building on the Tier 1 HTTP/MCP request, CSP, SSRF, and symlink boundaries documented in [`docs/architecture/security-and-boundaries.md`](docs/architecture/security-and-boundaries.md), harden Mise Maker further for opening third-party game repositories and shared workstations:
- **Workspace Trust ("Restricted Mode"):** Prompt for explicit trust before executing `studio.config.json` commands (`commands.*`, `codec.buildCmd`), custom tabs, or MCP companions from a newly attached or switched `gameDir` (persisted by canonical path in `~/.cache/mise-maker/`), while keeping asset, capture, and data inspection available read-only.
- **Isolate Custom Tab MCP Companions (`_<id>.mcp.ts`):** Run companion summary scripts in a short-lived child process with a stripped environment, hard `SIGKILL` timeout, and Node 22 `--permission --allow-fs-read=<gameDir>` instead of importing them directly inside the main sidecar process.
- **Sandbox Custom Tab UI:** Render repo-authored `.mise-maker/tabs/*.tsx` tabs inside a sandboxed `<iframe sandbox="allow-scripts">` over a narrow `postMessage` SDK bridge (or strictly gate execution behind Workspace Trust).
- **Per-Launch Session Auth Token:** Generate a random bearer token at startup stored with `0600` permissions in `~/.cache/mise-maker/runtime-<port>.json` so sensitive sidecar routes and `/mcp` are protected even from other local processes or rogue localhost tabs.
- **Command Timeouts, Output Caps & Cache Bounds:** Enforce execution timeouts, stdout/stderr byte caps, and per-action concurrency locks in `commands.ts`, plus LRU/TTL pruning on the custom-tab `compileCache`.
- **OS Integration & Archive Extraction Hardening:** Eliminate string interpolation in `unityEditor.ts` AppleScript/PowerShell window-focus scripts (pass via argv/`$env`), avoid Windows `shell: true` in `gameProcess.ts`, and block symlinked entries/predictable temp paths in the `assetSeedImport.ts` OS zip fallback.
- **Static Production Serving & Owner-Only Cache Permissions:** Serve prebuilt `studio/dist/` directly from the sidecar in normal (non-`--dev`) launches instead of spawning the Vite dev server, and enforce `0700`/`0600` permissions on `~/.cache/mise-maker/` and preview temp directories.

---

## 11. Smaller Ideas & Future Polish

- **MCP Session Token Telemetry:** Surface approximate tokens returned and top tools per session inside the MCP connection panel.
- **Narrative Graph Formal Flag Registry:** Revisit only if real-world playtesting shows shared flag registries help rather than fighting LLM-owned gameplay code.
- **Brand Charm & Mascot ("Mise"):** A fussy stage-director mouse mascot (tiny headset, viewfinder framing gesture, clipboard) for favicon/wordmark, empty states, and subtle review celebrations once core reliability is proven.
