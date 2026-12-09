# Director's Console — Roadmap & Future Ideas

This document tracks planned evolutions and high-leverage ideas for `director-console` and its Bevy integration contract.

---

## 1. Native In-Game Annotation Overlay *(Option 2 — Planned Evolution)*

The current **Captures** tab (Option 1) pairs an in-game screenshot hotkey (`\` by default, configurable in the web app) with cropping and commenting inside the Web Director's Console. The next evolution brings lightweight visual pinning and cropping **directly inside the running Bevy game window** so single-monitor playtesting needs zero window switching.

### Core Capabilities
- **Reusable Dev-Only Crate (`bevy_director_feedback`):** Opt-in Bevy plugin (`bevy_egui` or custom `bevy_ui` overlay) gated behind a `dev` feature flag so any game adopts it with one `.add_plugins(...)` line.
- **Freeze-Frame Region Cropping & Markup:** Pressing the pause-capture hotkey freezes gameplay and renders a darkened interactive overlay directly over the paused frame:
  - Drag a marquee rectangle to crop/highlight an issue.
  - Optional quick arrow / circle callout strokes.
  - Inline popover with category dropdown, quick-tag chips (`clipping`, `misaligned`, `lighting`, `hitbox`), and comment box.
  - `Enter` / `Cmd+Enter` submits and immediately unpauses gameplay.
- **Live Entity & Asset Picking:** Clicking or drawing a box over world geometry raycasts into the active Bevy world (`GlobalTransform`, `Sprite`, `Handle<Image>`, custom spawn IDs) to automatically resolve the exact entity name, component ID, and source asset path underneath the cursor — not just screen coordinates.
- **100% Shared Storage Format:** Writes directly into the same `<game-dir>/docs/captures/` PNG + `.meta.json` + `_crops/*.png` and `<game-dir>/docs/review_ledger.json` (`capture_reviews`) format used by the Web **Captures** tab, so notes created in-game and in-browser stay seamlessly interoperable.

---

## 2. Retroactive Rolling Frame Ring Buffer *(Option 3)*

For fast-paced action/combat games where animation hitboxes, parry windows, or particle glitches vanish before a human can react:
- Keep a lightweight rolling ring buffer of the last **3–5 seconds** (e.g., 60–120 frames at 20–30 fps) in memory while playtesting.
- Pressing a retroactive capture hotkey dumps the clip into `docs/captures/` so you can **scrub frame-by-frame** inside the **Captures** tab, select the exact bad frame, drag-crop the issue, and leave a comment.

---

## 3. Push-to-Talk Voice Notes While Playtesting

- Hold a configurable PTT key while playing to speak an observation aloud (e.g., *"the wall torch clips through the archway on the right"*).
- On release, capture the frame + `.meta.json` and transcribe the audio locally (e.g., `whisper.cpp`) or via API into a draft entry under `capture_reviews`, letting you review and crop it after the run without ever stopping to type.

---

## 4. One-Click Before / After Re-Capture Verification

- Because every playtest capture saves its exact `camera: { x, y, zoom }` and `level_id`, add a **Re-Capture & Compare** action on resolved annotations inside the **Captures** tab.
- Clicking it calls `director/capture_view` at the saved camera pose and renders an interactive side-by-side / swipe slider comparing the original issue crop against the newly captured frame.
