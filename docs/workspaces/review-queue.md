# Human ↔ Agent Review Queue

The **Review Queue** drawer is always accessible from the top-right Studio bar (regardless of which workspace is active). It provides a single operational view of `docs/review_ledger.json`, bridging human direction and agent execution.

---

## Dual-Column Layout

The drawer splits open work into two explicit columns:

1. **Your Review (`re-review` — Cyan Badge):** Items that a coding agent has marked addressed via MCP (`review_mark_addressed`) or assets whose SHA-256 hash changed on disk since approval. Each card shows:
   - The agent's **`agent_fix.summary`** explaining what changed and how it was verified.
   - An optional **`verification_capture`** thumbnail/link for instant Before/After visual sign-off.
   - The project's latest **`last_verify`** smoke-check & parity-audit badge (green pass or red fail).
   - One-click **Approve** / **Resolve** (moves to `approved`) or **Send Back** (re-opens to `edit` with follow-up notes).
2. **Agent Queue (`edit` / `redo` / open `general_notes` / open `level_pins` / open capture tasks — Gold / Red Badges):** Every item currently waiting on the coding agent across all 16 ledger sections, complete with:
   - Inline **Add General Feedback** composer (category + note) creating first-class reviewable `general_notes` tasks.
   - Independent task cards for both **Whole-Screenshot Feedback** and every **Cropped Region** on the same screenshot (both formatted with `Open` / `Ready to verify` / `Resolved` capture labels; archived sessions under `_archive/` are excluded until restored).
   - Uniform bottom action rows with **Inspect** (deep-links to the exact capture, asset, or tab item) and two-click **Remove** (`Remove` → `Confirm remove`), which clears the task from the queue without deleting underlying game files or screenshots.
   - **Copy for Agent** (compiles a structured Markdown prompt for zero-MCP workflows).

---

## Verdict Lifecycle

```mermaid
stateDiagram-v2
    [*] --> unreviewed
    unreviewed --> approved : Human approves (A)
    unreviewed --> edit : Human requests edit (E)
    unreviewed --> redo : Human requests redo (R)
    unreviewed --> deferred : Human defers (D)

    edit --> re_review : Agent calls review_mark_addressed()
    redo --> re_review : Agent calls review_mark_addressed()
    approved --> re_review : Asset file SHA-256 changes on rescan

    re_review --> approved : Human verifies & approves
    re_review --> edit : Human sends back for tweaks
    re_review --> redo : Human rejects & requests redo
    deferred --> edit : Human re-activates
```

### Hard Invariants

- **No Agent Self-Approval:** `POST /api/ledger/agent-addressed` (used by MCP `review_mark_addressed`) **never** writes `status: "approved"`. It only attaches `agent_fix` metadata and transitions items to `re-review` (or resolves spatial pins only after human sign-off).
- **Live SSE Sync:** Every human click or agent MCP mutation broadcasts over `GET /api/ledger/events`, updating top-bar badge counts, the Home dailies feed, and active workspace `AgentFixBanner`s immediately without refreshing the page.
- **Persistent Note & Agent Reply History:** Asset verdicts preserve prior critique inside `previous_notes[]`, and re-opening/resolving/approving captures, crops, or general feedback archives `agent_fix` into `previous_agent_fixes[]` (with one-click **Undo** in Captures, Review Queue, and **Home → General Feedback**).
- **Persistent General Feedback & Commits (`Home → General Feedback`):** Approved general feedback notes remain browsable, searchable, and re-openable on **Home → General Feedback** with their preserved agent implementation summaries, follow-up replies, and linked git commits.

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
