# Mise Maker Studio — Interface Design System

## Direction & Feel
- **Metaphor:** A warm, disciplined **cinema screening room & director's booth** for indie game developers collaborating with AI coding agents.
- **Signature:** The **Two-Bucket Human Quality Gate** (`Open for Agent` Canary → `Ready to Verify` Blueprint Teal → `Approved` Emerald), paired with the bespoke italic-serif `Mise` wordmark, director mouse mascot, and full-bleed 4px `.clapper-whisper` trim on the Welcome Launcher / Setup Wizard.
- **Focal rule:** Game art, 3D scenes, and playtest screenshots always own the stage; chrome stays warm, neutral, and quiet.

## Surface & Color Discipline (`studio/src/design/tokens.css`)
- **Single warm-neutral hue across surfaces (lightness-only steps):**
  - **Matte Slate (Dark):** Canvas & Rail `#141312` (`--bg-app` / `--bg-rail`, unified) → Panel `#1a1918` → Elevated / Popover `#232120` → Hover `#2c2a28`; Inset Inputs `#0f0e0d`.
  - **Poster Light (Light):** Canvas & Rail `#f4efe6` (unified) → Panel `#ede6da` → Elevated / Popover `#faf6ee` → Hover `#e5dccb`; Inset Inputs `#e8e0d1` (lift to `#faf6ee` on focus).
- **4-Level Warm Ink Hierarchy:**
  - Dark: Primary `#f4efe6` · Secondary `#c4beb4` · Tertiary `#948e84` · Muted `#706b63`
  - Light: Primary `#171614` · Secondary `#4a4640` · Tertiary `#6e685f` · Muted `#8a8378`
- **Semantic Color Contract (`AGENTS.md` Rule 4):**
  - **Canary Gold (`--accent` / `--accent-text`):** Primary CTAs, active tabs/toggles, `Needs edit`, range/checkbox controls. Always use `--accent-text` for text on soft/light surfaces (`>= 5.5:1` WCAG contrast in Poster Light).
  - **Blueprint Teal (`--accent-cyan`):** Strictly reserved for the **Agent/MCP loop** (`Ready to verify`, MCP connected/waiting status, external agent edits) and 3D Z-axis overlays. Never used on navigation links, stack badges, or onboarding chrome.
  - **Emerald (`--status-approved`) / Signal Red (`--status-redo`):** Approvals & live health / Replace, Stop, destructive & errors.

## Depth, Spacing & Radii
- **Depth strategy:**
  - Dark: whisper hairlines (`rgba(244, 239, 230, 0.075)` subtle / `0.145` strong) + crisp `1px` rings (`--shadow-card`).
  - Light: whisper dividers (`0.09` / `0.17`) + 3-layer transparent elevation shadows (`--shadow-card`, `--shadow-popover`).
- **Spacing grid:** Strict `4px` base multiples (`4, 8, 12, 16, 20, 24, 32px`).
- **Proportions:** Left rail `208px` expanded / `56px` collapsed (same canvas fill as stage); Top bar `44px`; Bottom status bar `28px`; Onboarding Drawer `400px`; Review Queue Drawer `464px`.
- **Concentric radii (`outer = inner + padding`):** `--radius-xs: 4px` · `--radius-sm: 6px` · `--radius-md: 10px` · `--radius-lg: 14px`.

## Typography & Motion
- **Typefaces:** Self-hosted `IBM Plex Sans` (400/500/600/700) for all UI and headings; `IBM Plex Mono` (400/500/600) strictly for code, paths, shortcuts, and tabular telemetry (never prose or stack badges). Bespoke italic serif stays exclusively inside `MiseWordmark`.
- **Scale (~1.2 minor third from `13px` base):** `11px` micro · `12px` sm · `13px` base (`line-height: 1.45`) · `16px` md (`-0.01em`) · `20px` lg (`-0.02em`) · `24px` xl (`-0.025em`). Use `.num` (`tabular-nums`) for all sans-serif counters.
- **Motion:** GPU-composited `transform`/`opacity` only (`--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`). Instant `0ms` rail collapse & tab switches; `110ms` `:active` `scale(0.97)`; `150ms` origin-aware popover entrance; `200ms` drawer entrance; `prefers-reduced-motion: reduce` drops movement/pulse while keeping color/opacity feedback.

## Reusable Component Primitives (`studio/src/design/components.css`)
- `.section-heading` — `12px / 600 / --text-secondary`, sentence case (replaces ALL-CAPS eyebrows).
- `.badge-neutral` — `11px / 500`, neutral surface tint pill for engine stacks (`TS + Phaser`, `Rust + Bevy`).
- `.rail-tab` (`data-active`, `data-collapsed`) — `36px h · 0 10px 0 8px pad · 6px radius`, Canary `2.5px` left inset bar when active.
- `.verdict-btn` (`data-verdict`, `data-selected`) — `8px 10px pad · 6px radius`, semantic selected tint + working hover.
- `.btn-approve` / `.btn-danger` / `.icon-btn` (`min 28×28px`).
- `.popover-surface` (`data-align="left"|"right"`) — lifted to `--bg-elevated`, `10px` radius, `150ms` origin-aware scale/fade.
- `.drawer-surface` — `--bg-panel`, `200ms` slide/fade entrance.
- `.img-frame` — `1px inset` neutral frame outline (`--img-outline`).
- `.launcher-desk`, `.launcher-grid`, `.launcher-action-card`, `.demo-row`, `.loop-strip` — full-bleed Welcome Launcher & Setup Wizard layout.
- `formatReviewStatus()` (`studio/src/shared/reviewLabels.ts`) — single human-readable vocabulary across all status badges and action buttons.
