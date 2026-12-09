# Director's Console — Optional Design Self-Analysis Contract

> **Advisory Posture:** Automated design evaluations are no replacement for good taste, critical thinking, and playtesting (both yourself and with others). This optional module is simply an assistant to help developers articulate, pressure-test, and realize their own vision.

When a project opts into the **Design Audit** module (`"design"` in `studio.config.json` → `tabs`), Director's Console and any coding agent share three files inside `<game-dir>/docs/`:

---

## 1. Living Design Anchor (`docs/GAME_DESIGN.md`)

A concise 1–2 page anchor kept in sync with shipped gameplay:
- **Target Feeling & Vision:** Core premise and the exact emotion/experience the game aims to produce. *(The 8 Kinds of Fun from the MDA framework may be used as a starting vocabulary, never as a limit on the game's vision.)*
- **Design Pillars (3–4):** Sharp principles that guide what to build and what to cut.
- **Core Loop & Controls:** Moment-to-moment loop, session arc, and responsiveness goals.
- **Systems & Readability:** Key verbs, visual/audio direction, and first-5-minute onboarding.
- **Current Milestone & Focus:** Immediate priority and explicit "Not Yet" non-goals.
- **Parking Lot (Shelved Ideas):** Good ideas deferred so they don't bloat the active milestone.

---

## 2. Editable Evaluation Rubric (`docs/design_rubric.json`)

Optional per-game JSON file overriding the built-in universal defaults. Each category defines:
```json
{
  "id": "vision-feeling",
  "name": "Vision, Target Feeling & Focus",
  "description": "Short summary of what this lens examines.",
  "enabled": true,
  "criteria": [
    "Concrete heuristic or question to check against the codebase and GDD."
  ]
}
```
Developers can edit, disable, or add game-specific categories directly in Director's Console.

*Attribution:* Universal default heuristics are inspired by Wyatt Cheng (`@candlesan`) via `gamedev-wisdom` (distilled by Melodyver / TinySpaceGames).

---

## 3. Structured Audit Output (`docs/design_audit.json`)

When the user pastes an **Audit Prompt** from Director's Console:
1. Read `docs/GAME_DESIGN.md` (if present), core gameplay code, declarative `data/`, `assets/`, and recent `docs/captures/`.
2. Respect any **previously dismissed suggestions** listed in the prompt — treat them as intentional design decisions and do not re-suggest them.
3. Write concrete, **quest-log-sized suggestions** (~1–4 hour implementable tasks — never vague advice like *"improve feel"* or *"fix balance"*) into `docs/design_audit.json`:

```json
{
  "version": 1,
  "generated_at": "2026-01-01T12:00:00.000Z",
  "summary": "Concise 2-3 sentence executive summary.",
  "gdd_checked": true,
  "categories": [
    {
      "category_id": "vision-feeling",
      "category_name": "Vision, Target Feeling & Focus",
      "status": "strong | attention | opportunity | not_applicable",
      "summary": "1-2 sentence assessment.",
      "strengths": ["What is working well"],
      "observations": ["Evidence-backed observations referencing real files"]
    }
  ],
  "suggestions": [
    {
      "id": "sug_unique_slug",
      "category_id": "vision-feeling",
      "title": "Short imperative task title",
      "target_feeling": "Emotion or player experience this serves",
      "root_problem": "Underlying player experience issue",
      "proposed_change": "Specific, implementable change (~1-4h scope)",
      "affected_files": ["src/example.ts", "data/example.json"],
      "gdd_update": "Optional concise docs/GAME_DESIGN.md update",
      "priority": "high | medium | low",
      "decision": "pending"
    }
  ]
}
```

Director's Console watches `docs/design_audit.json` live via SSE. When the developer **Accepts** (and optionally edits) a suggestion, it syncs into `docs/review_ledger.json` (`design_reviews`) and appears in **Copy Review Prompt**.
