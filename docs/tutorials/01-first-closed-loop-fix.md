# 1. Your First Closed-Loop Fix

**Time:** 8 min · **Demo:** `sunstone-keep` *(works identically in `cinder-hop`)*
**Goal:** Capture an in-game visual issue, crop it for an agent, and sign off on the fix without letting the agent self-approve.
**Start here:** Open **Sunstone Keep (3D)** (`sunstone-keep`) from the Welcome Launcher or Project Switcher.

```mermaid
flowchart LR
    A["Step 1 · Playtest<br/>Snap with \ or F10"] --> B["Step 2 · Captures<br/>Crop + Open (E)"]
    B --> C["Step 3 · Agent<br/>Fix → re-review"]
    C --> D["Step 4 · Human<br/>Verify & Approve (A)"]
```

---

## 1. Playtest, snap, and crop the issue

### What you do

1. Click **▶ Play** in the top Studio bar to launch the Three.js courtyard window.
2. Walk up the south stairs and press `\` (silent snap) or `F10` (pause + snap).
3. Switch to **Captures** in Studio, drag a marquee box over the stair collider seam, type a brief critique in **Feedback for Agent** (for example, *"Hero feet sink slightly into the mid-stair step"*), and click **Open** (`E`).

### Impact

- Your screenshot and companion camera/player metadata appear in **Captures** immediately—organized into a timestamped playtest session.
- Cropping saves a tight cutout and attaches exact projected 3D world coordinates (`world_pos`) and nearby entity IDs so the agent knows *where* in the level the bug happened.
- The top-bar **Review Queue** counter updates in Canary Gold (`open`), ready for handoff.

![Captures workspace showing cropped regions, camera metadata, and Before/After verification controls](../images/captures-triage.png)

<details>
<summary><strong>Under the hood: Capture ingest, world projection &amp; atomic ledger</strong></summary>

1. **Localhost ingest:** Pressing `\` or `F10` triggers `examples/sunstone-keep/src/miseBridge.ts` to POST the WebGL canvas PNG plus camera/player `.meta.json` to `POST /api/captures/ingest` (protected by strict localhost-only CORS). The sidecar writes both files under `docs/captures/<session>/` and pushes a live refresh over `GET /api/captures/events` (SSE).
2. **Screen-to-world projection:** Dragging a marquee invokes `POST /api/captures/crop`, storing the cutout under `docs/captures/_crops/<id>.png`. Using `camera` and `viewport` from `.meta.json`, [`studio/server/captures.ts`](../../studio/server/captures.ts) projects the normalized crop box back into `world_pos` and finds `nearby_entities`.
3. **Atomic ledger:** The crop annotation is written via temp-file + atomic rename into `docs/review_ledger.json` (`capture_reviews`), so concurrent agent reads never see partial JSON. See [Review & Capture Engine](../architecture/review-and-capture-engine.md).

</details>

---

## 2. Hand off to your agent & sign off

### What you do

- **If using MCP:** Tell your coding agent:
  > *"Check Mise Maker for open review items and fix them."*
- **If using the clipboard fallback:** Open **Review & Notes** (`Q` in the left rail) or the top-right **Review Queue** quick drawer, optionally arm **Playtest after fixes**, click **Copy for Agent**, and paste the compiled Markdown prompt into any coding chat.
- Once the agent reports back (you'll see a cyan **`re-review`** badge in the top bar and on **Review & Notes**), open **Review & Notes** (or the top-bar **Review Queue** quick drawer), read the **Agent fix** summary, click any inline verification capture thumbnail (or **Compare** in Captures to drag the **Before / After Swipe Slider**), and click **Approve** / **Resolve** (`A`)—resolving the final open issue on a capture automatically archives it into `_archive/`.

### Impact

- The agent inspects your cropped PNG inline alongside `world_pos` and game logs—fixing the exact spot instead of guessing from prose.
- When the agent finishes, the item moves to Blueprint Teal **`re-review`**—never **`approved`**. Only your human sign-off closes the item and advances the **Home** Human Quality Gate meter.

![Dual-column Review Queue showing Your Review (re-review) and Agent Queue (edit)](../images/review-queue.png)

<details>
<summary><strong>Under the hood: Why agents can never self-approve</strong></summary>

- **Structural quality gate:** Calling MCP `review_inspect_capture` delivers the cropped PNG cutout to the agent as inline multimodal image blocks plus `.meta.json` context. After editing code and running `run_studio_action({ action: "verify" })`, the agent calls `review_mark_addressed` (`POST /api/ledger/agent-addressed`).
- **Hard invariant:** `POST /api/ledger/agent-addressed` only records `agent_fix: { summary, verification_capture?, addressed_at }` and transitions items to `re-review`. It structurally refuses to write `status: "approved"`.
- **Live SSE sync:** Every verdict change broadcasts over `GET /api/ledger/events`, updating top-bar badges, **Review & Notes**, **Home**, and active `AgentFixBanner`s immediately. See [Human ↔ Agent Review & Notes](../workspaces/review-queue.md).

</details>

---

## Wrap-Up & Next Steps

- Click **↺ Reset Demo** on `sunstone-keep` anytime to restore the pre-seeded captures and ledger.
- Continue to **[2. Live 3D Scene Editing & Spatial Pins](02-live-3d-scene-and-pins.md)** to edit the courtyard live while the game runs.
