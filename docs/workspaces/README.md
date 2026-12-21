# Workspaces Overview

Mise Maker organizes game inspection, editing, and review into a **three-layer pluggable workspace architecture** (`studio/src/tabs/registry.ts`). Every built-in tab is code-split with `React.lazy` so unused labs never slow down initial studio boot.

---

## The Three Workspace Layers

| Layer | Availability | Purpose | Examples |
| :--- | :--- | :--- | :--- |
| **1. Core Workspaces** | Always on (default for every project; `World & Scene` is toggleable) | Essential daily game-dev loop: dailies, review & delivery log, asset review, data tuning, scene editing, playtest captures, performance, and settings. | **Home**, **Review & Notes**, **Assets**, **Tuning**, **World & Scene**, **Captures**, **Performance**, **Settings** |
| **2. Optional Starter Labs** | Off by default; toggleable in **Settings** (`studio.config.json` → `tabs`) | Genre-specific reference workbenches for common RPG, platformer, tactics, and action-game workflows. | **Design Audit**, **Balance & Curves**, **Simulations**, **Narrative Graph**, **2D Sprite Lab**, **Action & Feel Lab** |
| **3. Per-Game Custom Tabs** | Unlimited; auto-discovered from `<game-dir>/.mise-maker/tabs/*.tsx` | Custom tools tailored to your game's unique mechanics, authored by you or your agent and hot-reloaded live. | e.g., `hexbound`'s `deck-curve.tsx` + `_deck-curve.mcp.ts` |

See the auto-generated [Capabilities Reference](../reference/capabilities.md#built-in-workspaces) for exact tab IDs, schema hints, and contract docs.

---

## Shared UI Grammar & Primitives

Every built-in and custom workspace shares one visual language defined in `studio/src/design/`:

- **Layout (`SplitInspector`):** Consistent master-detail split with list/tree rail on the left, interactive stage in the center, and inspector/verdict panel on the right.
- **Stage (`CanvasStage`):** Standardized wheel zoom, drag pan, backdrop cycle (`dark` / `light` / `checker` / `crypt`), pixel-grid overlay, and `Fit` / `1×`–`8×` zoom presets.
- **Verdicts (`VerdictPanel`):** Shared review controls (`A` Approve, `E` Edit, `R` Redo, `D` Defer), modality-aware target tiers, **Notes for Agent** with inline voice dictation (`Alt+M`), `previous_notes` history, and cyan `AgentFixBanner` when awaiting human re-verification.
- **Lightbox & Hotkeys:** `F` / `Esc` fullscreen preview, `T` for `2×2` tile-seam check, `C` backdrop cycle, `?` global hotkey help modal (`useHotkeys` auto-disables inside text inputs).

### Tab Shortcuts

At runtime, `resolveActiveTabs()` assigns shortcuts dynamically:
- `0` — **Home** (always pinned first)
- `Q` — **Review & Notes** (always pinned right under Home)
- `1`–`9` — Active workbenches in order (Core front → Enabled Labs → Custom Tabs → Captures → Performance)
- `,` — **Settings** (always pinned last)

---

## Semantic Color System (`studio/src/design/tokens.css`)

Mise Maker supports both **Matte Slate** (dark mode) and **Poster Light** (light mode) using strict semantic color tokens so color always communicates state rather than decoration:

| Semantic Color | Tokens | Strictly Reserved Meaning |
| :--- | :--- | :--- |
| **Neutral Chrome** | `--bg-elevated`, `--surface-tint`, `--text-primary/secondary/muted`, `--border-subtle` | Default for all panels, utility buttons (`Undo`, `Redo`, `Fit`, `Open ↗`), telemetry readouts (`Scene`, `Pos`), and inactive tabs. |
| **Canary Gold** | `--accent`, `--accent-text`, `--accent-soft`, `--status-edit` | Primary CTAs (`▶ Play`, `Save*`, `+ Add`), active tool/view/tab states, and **Needs Edit / Open for Agent** review verdicts. |
| **Emerald Green** | `--status-approved` | **Approved** verdicts, connected live status dots, passing smoke checks, and transient save confirmations. |
| **Signal Red** | `--status-redo` | **Redo** verdicts, destructive/stop actions (`■ Stop`, `Delete`), and failing checks/errors. |
| **Blueprint Teal / Cyan** | `--accent-cyan`, `--status-rereview` | **Agent / MCP loop & 3D Z-axis only:** `re-review` verdicts & `AgentFixBanner`, `● Agent Connected` status, External File Changed reload banners, and 3D Z-axis / camera frustum overlays. |
| **Muted Slate** | `--status-deferred`, `--status-unreviewed` | Deferred, unreviewed, or disabled states. |

---

## Workspace Deep Dives

- **[Core Workspaces](core-workspaces.md)** — Detailed guide to all 8 core tabs.
- **[Human ↔ Agent Review & Notes](review-queue.md)** — How the dedicated **Review & Notes** desk and top-bar mini **Review Queue** coordinate sign-off, agent deliveries, and opt-in playtesting.
- **[Optional Starter Labs](starter-labs.md)** — Guide to the 6 toggleable genre labs.
- **[Per-Game Custom Tabs](custom-tabs.md)** — Authoring `.mise-maker/tabs/*.tsx` and MCP companions.
