# Human ↔ Agent Review & Notes

Mise Maker pairs a dedicated **`Review & Notes`** core workspace (`Q`, right under **Home** in the rail) with a lightweight top-bar **Review Queue** quick-triage drawer accessible from any workspace. Both stay live-synced to `docs/review_ledger.json` over SSE.

---

## Dedicated `Review & Notes` Desk vs. Top-Bar Slide-Over Drawer

1. **Full `Review & Notes` Workspace (`ReviewNotesTab.tsx`):** Single-column unified desk with strict zero-duplication lifecycle flow:
   - **Quick-Add Note Bar:** Immediately queues a new categorized note into **Open for agent**.
   - **Active Queue (`Ready to verify` + `Open for agent`):** Every active item appears in **exactly one place** based on its live state. **Ready to verify** (`re-review` — Cyan Badge) surfaces all agent fixes and proactive `Agent delivery` entries (created when an agent calls `review_mark_addressed` on `general_notes` without a `key`) with **inline clickable verification capture thumbnails** + Lightbox preview, `agent_fix.summary`, commit pinning, inline **`Reply & iterate`**, and one-click **Approve** / **Resolve & Archive** / **Send back**. **Open for agent** follows below, grouped by section (`General notes` first as full rich cards with inline `Reply`, `Approve`, follow-up threads, and preserved `previous_agent_fixes[]`, followed by Captures, Assets, Tuning, World & Scene, and Custom Tabs).
   - **Collapsible `Approved archive` (Bottom):** Keeps completed notes and agent deliveries (`status: 'approved'`) cleanly separated from active work (collapsed by default, auto-expanding on deep-links). Expanding reveals origin filters (`Any`, `Agent`, `You`), text/commit search, preserved `Agent implementation` summaries, commit pinning, and one-click **`Re-open`** or **`Reply & Re-open`** if a regression appears later.
2. **Top-Bar Dual-Column `Review Queue` Drawer (`ReviewInboxDrawer.tsx`):** Always-reachable slide-over triage shortcut while working inside Assets, Captures, World & Scene, or Tuning—retains the side-by-side two-column layout (**Your Review** on the left, **Agent Queue** + pinned **Add General Feedback** composer on the right, each scrolling independently), along with MCP connection status, the **Playtest after fixes** toggle, **Copy for Agent**, and **`Open full page →`** jumping straight to **Review & Notes**.
3. **Opt-In `Playtest after fixes` Toggle:** Off by default (`queue_preferences.playtest_after_fixes`, omitted from `docs/review_ledger.json` when off). When armed on **Review & Notes** or in the mini drawer, both MCP (`review_get_queue` / `mise_status`) and **Copy for Agent** include a harness-agnostic verification request asking the agent to verify the running build, check logs, and attach verification captures where visually relevant.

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
- **Persistent Note & Agent Reply History:** Asset verdicts preserve prior critique inside `previous_notes[]`, and re-opening/resolving/approving captures, crops, or general feedback archives `agent_fix` into `previous_agent_fixes[]` (with one-click **Undo** in Captures, Review Queue, and **Home → General Feedback**).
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
