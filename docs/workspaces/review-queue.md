# Human ↔ Agent Review & Notes

Mise Maker pairs a dedicated **`Review & Notes`** core workspace (`Q`, right under **Home** in the rail) with a lightweight top-bar **Review Queue** quick-triage drawer accessible from any workspace. Both stay live-synced to `docs/review_ledger.json` over SSE.

---

## Dedicated `Review & Notes` Desk vs. Top-Bar Slide-Over Drawer

1. **Full `Review & Notes` Workspace (`ReviewNotesTab.tsx`):** Focused two-tab desk (**Your Review** | **Agent Review**) paired with a hidden-by-default collapsible **Past & resolved reviews** archive so active work stays zero-duplication and uncluttered:
   - **Your Review (`Ready to sign off` — Cyan Badge):** Surfaces all agent fixes and proactive `Agent delivery` entries—whether routed natively to `assets`, `data_reviews`, `level_entity_reviews`, or `custom_reviews`, or split into atomic `general_notes` items—with **inline clickable issue & verification capture thumbnails**, `agent_fix.summary`, optional concise `Verify:` cues (`verify_hint`), one-click **`Jump in Game` / `Play & Jump`** buttons (from explicit `verify_target`, capture metadata, or level pins), a **`Jump to next review point`** stepper bar, commit pinning, inline **`Reply`** (`Reply & Send Back` + quiet `Send back without note` + inline voice dictation), deletable threaded comments, workspace **`Inspect`** jumps, and one-click per-item **Approve** / **Resolve** (resolving the final open issue on a capture automatically archives it into `_archive/`, with Undo). Selected automatically on open whenever items are waiting for sign-off.
   - **Focus Review Modal with Queue Stepping:** Clicking any review card, its **`Expand`** button, or any capture thumbnail opens a full-size two-pane **Focus Review Modal** directly over **Review & Notes** (with single-column compact sizing for text-only notes):
     - **Visual stage:** Reuses `CaptureCompareStage` for **Side-by-side (`1`)**, **Swipe (`2`)**, **Blink/Onion (`3`, `B`)**, and **Pixel Diff (`4`)** when BEFORE & AFTER images both exist, plus **Fit / 100% / 200%** zoom, **Crisp** pixel rendering, and a **Crop ↔ Full frame** toggle that highlights the original region/shape on the full screenshot. Video captures, image/audio assets, reference images, and historical round captures play or preview inline.
     - **Inspector & queue stepping:** Shows full untruncated paths, commit metadata, crop/pin/asset details, full **Agent fix** + **Verify** steps with **`Jump in Game` / `Play & Jump`**, threaded history & replies, inline **Reply**, **`⤳ Jump to next`**, **`Approve & Jump Next`** (when live-jump capable), and **Resolve / Approve / Re-open** pinned at the bottom. Step through the filtered queue with **`← Prev` / `Next →`** (or `← / →` / `J / K`); resolving or sending back automatically advances to the next item. **`Open in <Tab> →`** remains available when you need to draw new annotations.
   - **Agent Review (`Open for agent` — Canary Badge):** Houses the **Add note for agent** quick-add composer (with inline voice dictation via `Alt+M` and the **`Implement` | `Discuss`** agent-mode toggle) at the top, followed by open items grouped by section (`General notes` first, followed by Captures, Assets, Tuning, World & Scene, Performance, and Custom Tabs). Open general notes, capture annotations, and whole-capture reviews can be flipped between **`Implement`** (default) and **`Discuss`** (`Discuss first` badge) directly on cards, inside the Focus Review Modal, or in **Captures** (whole-screenshot box, crop cards, and inline canvas popover). When `Discuss` items exist, MCP `review_get_queue` emits `discussCount` + `discussGuidance` and **Copy for Agent** splits/tags them so agents investigate and propose options in chat without editing files yet. Every item type supports inline **`Comment`** threads (`replies[]`), comment deletion with **Undo**, and preserved `previous_agent_fixes[]`. When optional Change Triage detects that recent code, data, or asset edits likely address an open item, that card displays a Blueprint Teal **`Likely fixed · XX%`** pill with a 1-click **`Move to Your Review`** button (with Undo). Selected automatically on open when Your Review has 0 pending sign-offs.
   - **Collapsible `Past & resolved reviews` Archive (Bottom, Hidden by Default):** Keeps resolved history cleanly tucked away until expanded (`aria-expanded="false"` by default, auto-expanding on deep-links). Covers approved notes & agent deliveries, resolved capture crops & whole-capture reviews (including archived shots), resolved spatial pins, and reviewed assets/tuning/custom items (excluding untouched bulk-approved assets). Expanding reveals section filters (`All`, `Notes`, `Captures`, `Assets & World`), origin filters (`Any`, `Agent`, `You`), text/commit search, preserved `Agent implementation` summaries, clickable capture thumbnails, `Inspect →`, and one-click **`Re-open`** / **`Reply & Re-open`** with sticky **Undo**.
2. **Top-Bar Dual-Column `Review Queue` Drawer (`ReviewInboxDrawer.tsx`):** Always-reachable slide-over triage shortcut while working inside Assets, Captures, World & Scene, or Tuning—retains the side-by-side two-column layout (**Your Review** on the left, **Agent Queue** + pinned **Add General Feedback** composer on the right, each scrolling independently), along with MCP connection status, the **Playtest after fixes** toggle, **Copy for Agent**, and **`Open full page →`** jumping straight to **Review & Notes**.
3. **Opt-In `Playtest after fixes` Toggle:** Off by default (`queue_preferences.playtest_after_fixes`, omitted from `docs/review_ledger.json` when off). When armed on **Review & Notes** or in the mini drawer, both MCP (`review_get_queue` / `mise_status`) and **Copy for Agent** include a harness-agnostic verification request asking the agent to verify the running build, check logs, and attach verification captures where visually relevant.
4. **Per-Project Queue Isolation & Switcher Visibility:** Every project stores its own queue inside `<gameDir>/docs/review_ledger.json`. Both the **Project Switcher** (with a subtle indicator dot when another project has pending work) and **Welcome Launcher** surface live `to verify` (cyan) and `open` (canary) counts per project via `discoverProjects()` + `project_queue_updated` SSE events, and `Copy for Agent` prompts explicitly name the active project.
5. **Lightweight Active Queue Filters:** In busy projects, **Review & Notes** reveals a compact section/category filter strip inside **Your Review** / **Agent Review** automatically whenever active items span 2+ sections (`Notes`, `Captures`, `Assets`, `World`, `Tuning`, `Other`) or 2+ note categories, resetting cleanly on project switch. *(Named multi-workstream queues within a single project are tracked in `ROADMAP.md` as a planned Team Collaboration feature.)*

---

## Verdict Lifecycle

```mermaid
stateDiagram-v2
    [*] --> unreviewed
    unreviewed --> approved : Approve (A)
    unreviewed --> edit : Request edit (E)
    unreviewed --> redo : Request redo (R)
    unreviewed --> deferred : Defer (D)

    edit --> re_review : Agent marks addressed
    redo --> re_review : Agent marks addressed
    approved --> re_review : SHA-256 changes on rescan

    re_review --> approved : Human approves
    re_review --> edit : Human sends back
    re_review --> redo : Human rejects
    deferred --> edit : Human re-activates
```

### Hard Invariants

- **No Agent Self-Approval:** `POST /api/ledger/agent-addressed` (used by MCP `review_mark_addressed`) **never** writes `status: "approved"`. It only attaches `agent_fix` metadata and transitions items to `re-review` (or resolves spatial pins only after human sign-off).
- **Live SSE Sync:** Every human click or agent MCP mutation broadcasts over `GET /api/ledger/events`, updating top-bar badge counts, the Home dailies feed, and active workspace `AgentFixBanner`s immediately without refreshing the page.
- **Persistent Note & Agent Reply History:** Asset verdicts preserve prior critique inside `previous_notes[]`, every reviewable section supports threaded `replies[]` comments (add, delete with **Undo**, visible across **Home**, **Review & Notes**, **Review Queue Drawer**, workspace inspectors, **Copy for Agent**, and MCP), and re-opening/resolving/approving captures, crops, or review items archives `agent_fix` into `previous_agent_fixes[]` (with one-click **Undo**).
- **Persistent Note & Agent Delivery History (`Review & Notes`):** Approved human notes and agent deliveries (`source: 'agent'`) remain permanently browsable, searchable, and re-openable in **Review & Notes** with their preserved `previous_agent_fixes[]`, inline verification capture thumbnails, follow-up replies, linked git commits, and one-click **Undo**.

---

## Ledger Coverage

The Review Queue aggregates open items across every section registered in `LEDGER_ALL_SECTIONS` ([Capabilities Reference](../reference/capabilities.md#review-ledger-sections-docsreview_ledgerjson)):
- **Assets (`assets`)**
- **Captures & crop annotations (`capture_reviews`)** — whole-screenshot feedback and each cropped region are tracked independently; `_archive/` sessions stay excluded until restored
- **General Feedback (`general_notes`)** — first-class categorized playtest notes with full `open` → `re-review` → `approved` sign-off (plus legacy `general_feedback` / `tool_feedback` compatibility)
- **World & Scene entities, spatial pins, and level notes (`level_entity_reviews`, `level_pins`, `level_general_feedback`)**
- **Tuning data files (`data_reviews`)**
- **Starter Labs (`design_reviews`, `simulation_reviews`, `narrative_reviews`, `animation_reviews`, `combat_reviews`)**
- **Performance runs (`perf_reviews`)**
- **Per-game Custom Tabs (`custom_reviews[tabId][itemKey]`)**
