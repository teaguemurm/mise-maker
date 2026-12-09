import type { DesignAuditReport, DesignRubric, DesignRubricCategory } from './types.ts';

export const DESIGN_EVALUATION_CAVEAT =
  'Automated design evaluations are no replacement for good taste, critical thinking, and playtesting (both yourself and with others). This suite is simply an assistant to help you articulate, pressure-test, and realize your own vision.';

export const MDA_FUN_NOTE =
  'Use these 8 Kinds of Fun (MDA framework) purely as a starting vocabulary — never let them limit or box in your game’s vision or target feeling.';

export const MDA_KINDS_OF_FUN: Array<{ name: string; summary: string }> = [
  { name: 'Sensation', summary: 'Sensory and kinesthetic pleasure — rhythm, tactile feel, sight and sound.' },
  { name: 'Fantasy', summary: 'Stepping into another world, role, or identity.' },
  { name: 'Narrative', summary: 'A story unfolding with the player as an active participant.' },
  { name: 'Challenge', summary: 'Mastery over obstacles, rules, or skill ceilings.' },
  { name: 'Fellowship', summary: 'Social connection, cooperation, or rivalry between players.' },
  { name: 'Submission', summary: 'Relaxing, low-friction, almost hypnotic pastime or flow.' },
  { name: 'Discovery', summary: 'Exploration, curiosity, and uncovering the unknown.' },
  { name: 'Expression', summary: 'Self-expression, creativity, and personal playstyle.' },
];

export const DEFAULT_DESIGN_ATTRIBUTION =
  'Universal default heuristics inspired by Wyatt Cheng (@candlesan) via gamedev-wisdom (distilled by Melodyver / TinySpaceGames). Fully editable per project.';

const DEFAULT_CATEGORIES: DesignRubricCategory[] = [
  {
    id: 'vision-feeling',
    name: 'Vision, Target Feeling & Focus',
    description:
      'Checks whether implemented mechanics and recent scope serve the game’s stated vision and target player feeling in docs/GAME_DESIGN.md.',
    enabled: true,
    builtIn: true,
    criteria: [
      'Evaluate every major mechanic against the specific target feeling and vision described in docs/GAME_DESIGN.md (MDA Kinds of Fun are a helpful starting vocabulary, not a box to force the game into).',
      'Flag scope creep or polish-tier systems added before the core loop and moment-to-moment feel are proven.',
      'Suggest parking promising ideas that do not serve the current milestone into docs/GAME_DESIGN.md’s Parking Lot rather than bolting them onto an unproven core.',
    ],
  },
  {
    id: 'balance-fairness',
    name: 'Difficulty, Balance & Perceived Fairness',
    description:
      'Reviews whether difficulty, randomness, tables, and constraints feel fair and support the intended emotion rather than abstract curves.',
    enabled: true,
    builtIn: true,
    criteria: [
      'Ask what emotion each system or difficulty curve is meant to produce (honest mastery wall, build puzzle, clutch power fantasy, cozy flow) and check whether the numbers serve that feeling.',
      'Spot independent RNG rolls where streaks can feel rigged or broken, and flag candidates for stateful randomness (e.g., shuffle-bag / marble-bag sampling).',
      'Check drop, spawn, or event tables for separated "how often" vs. "which one" knobs so adding new content does not silently dilute existing probabilities.',
      'Prefer clear resource caps or interesting constraints over punishing downward spirals, and verify that active bonuses/modifiers are visibly or audibly perceptible to the player.',
    ],
  },
  {
    id: 'game-feel',
    name: 'Game Feel ("Juice") & Responsiveness',
    description:
      'Inspects input-to-response snappiness and how audio, visual, and camera feedback stack on core player actions.',
    enabled: true,
    builtIn: true,
    criteria: [
      'Check whether primary player inputs register visually on frame 1 (snapping into action rather than feeling sluggish behind delayed anticipation frames).',
      'Evaluate key 2–3 second player moments for layered feedback (telegraph/aim, impact/hitstop, particles, reactive animation, camera motion, tactile audio) rather than isolated single effects.',
      'Flag cases where simply speeding up animations hides a structural responsiveness problem instead of fixing what triggers on input.',
    ],
  },
  {
    id: 'clarity-momentum',
    name: 'Clarity, First Impressions & Momentum',
    description:
      'Checks first-5-minute readability ("tissue-test" clarity), failure-to-retry momentum, and space for emergent play.',
    enabled: true,
    builtIn: true,
    criteria: [
      'Audit the first 5 minutes from a fresh player’s perspective: can they understand affordances, goals, and controls without external explanation or walls of tutorial text?',
      'Check what happens on failure or setback — does feedback communicate clear progress, cause, or a micro-victory that invites another attempt?',
      'Look for rigid scripting that suppresses clever, emergent player solutions instead of letting the game’s rules interact naturally.',
    ],
  },
  {
    id: 'cohesion-craft',
    name: 'Cohesion & Production Craft',
    description:
      'Checks whether visuals, audio, UI, declarative data, and docs/GAME_DESIGN.md feel unified and stay in sync.',
    enabled: true,
    builtIn: true,
    criteria: [
      'Check for visual, audio, or UI inconsistency ("disconnected soup") across assets, recent playtest captures, and HUD presentation.',
      'Check whether docs/GAME_DESIGN.md has drifted from shipped mechanics or data files and propose concise doc updates where intent and implementation diverged.',
      'Check whether tuning values live cleanly in declarative data files rather than scattered magic numbers, and note any empirical benchmarks worth measuring instead of guessing.',
    ],
  },
];

export function createDefaultDesignRubric(): DesignRubric {
  return {
    version: 1,
    updated_at: '',
    attribution: DEFAULT_DESIGN_ATTRIBUTION,
    categories: DEFAULT_CATEGORIES.map((c) => ({
      ...c,
      criteria: [...c.criteria],
    })),
  };
}

export function buildStarterGddMarkdown(title: string, genre: string): string {
  const safeTitle = title.trim() || 'Untitled Game';
  const safeGenre = genre.trim() || 'indie';
  return [
    `# ${safeTitle} — Game Design Document`,
    '',
    `> Living design anchor for **${safeTitle}** (\`${safeGenre}\`). Keep this concise and update it whenever core mechanics or milestone focus change so design intent and shipped code stay aligned.`,
    '',
    '## Target Feeling & Vision',
    '- **Core Fantasy / Premise:** _What is this game really about in 1–2 plain sentences?_',
    '- **Target Player Feeling:** _What exact emotion or experience should a player walk away with?_',
    '- **Kinds of Fun (Optional Starting Point):** _Pick any that resonate (Sensation, Fantasy, Narrative, Challenge, Fellowship, Submission, Discovery, Expression) — or describe your own in plain words. Your vision should never be limited by these 8 labels._',
    '',
    '## Design Pillars (3–4)',
    '1. **Pillar 1:** _Sharp principle that guides what to build and what to cut._',
    '2. **Pillar 2:** _Sharp principle._',
    '3. **Pillar 3:** _Sharp principle._',
    '',
    '## Core Loop & Controls',
    '- **Moment-to-Moment Loop:** _What the player does every 10–30 seconds._',
    '- **Session / Run Arc:** _How tension, variety, or mastery escalates across a play session._',
    '- **Controls & Input Feel:** _Primary inputs and responsiveness expectations._',
    '',
    '## Systems & Readability',
    '- **Key Verbs & Trade-Offs:** _Primary choices the player makes and why they matter._',
    '- **Visual & Audio Direction:** _Palette, silhouette/UI clarity, and audio hierarchy._',
    '- **First 5 Minutes (Onboarding):** _How a brand-new player learns by playing without hand-holding._',
    '',
    '## Current Milestone & Focus',
    '- **Milestone Goal:** _What must feel great right now before adding secondary polish?_',
    '- **Explicit Non-Goals (Not Yet):** _What are we deliberately deferring to protect focus?_',
    '',
    '## Parking Lot (Shelved Ideas)',
    '_Good ideas that do not fit the current milestone yet — kept here so they are never lost and never bloat current scope._',
    '',
  ].join('\n');
}

export function buildDraftGddPrompt(opts: {
  title: string;
  genre: string;
  dataDir: string;
  assetsDir: string;
}): string {
  return [
    `Please inspect this repository for **${opts.title}** (\`${opts.genre}\`) and draft a concise, living \`docs/GAME_DESIGN.md\` reflecting the game as it actually exists today (plus any clear TODOs or open design questions).`,
    '',
    '### Guidelines',
    `- Keep it crisp and scannable (roughly 1–2 pages, not a bloated spec).`,
    `- Inspect source code, \`${opts.dataDir}/\`, \`${opts.assetsDir}/\`, and any existing docs/READMEs before writing.`,
    '- Structure `docs/GAME_DESIGN.md` with these sections:',
    '  1. **Target Feeling & Vision** (core premise, intended player emotion; you may reference MDA Kinds of Fun as a starting vocabulary, but describe the game’s unique vision freely without being boxed in by them)',
    '  2. **Design Pillars (3–4)**',
    '  3. **Core Loop & Controls**',
    '  4. **Systems & Readability**',
    '  5. **Current Milestone & Focus** (including explicit "Not Yet" non-goals)',
    '  6. **Parking Lot (Shelved Ideas)**',
    '- Mark any inferred intentions clearly so I can edit them directly in Director’s Console.',
  ].join('\n');
}

export function buildSyncGddPrompt(opts: {
  title: string;
  driftCommits: number | null;
}): string {
  const driftNote =
    opts.driftCommits && opts.driftCommits > 0
      ? ` (${opts.driftCommits} non-doc commit${opts.driftCommits === 1 ? '' : 's'} have landed since it was last updated)`
      : '';
  return [
    `Please review \`docs/GAME_DESIGN.md\` for **${opts.title}**${driftNote} against the current codebase and declarative data files.`,
    '',
    '- Summarize where shipped mechanics, controls, data tables, or milestone scope have drifted from `docs/GAME_DESIGN.md`.',
    '- Update `docs/GAME_DESIGN.md` concisely so it accurately reflects current design intent without erasing my Vision, Pillars, or Parking Lot entries.',
    '- Flag any intentional tensions or open design questions for me to decide.',
  ].join('\n');
}

export interface BuildDesignAuditPromptOptions {
  title: string;
  genre: string;
  dataDir: string;
  assetsDir: string;
  capturesDir: string;
  gddExists: boolean;
  driftCommits: number | null;
  rubric: DesignRubric;
  selectedCategoryId?: string | null;
  previousAudit?: DesignAuditReport | null;
  toolRoot?: string;
}

export function buildDesignAuditPrompt(opts: BuildDesignAuditPromptOptions): string {
  const activeCategories = opts.rubric.categories.filter((c) => {
    if (!c.enabled) return false;
    if (opts.selectedCategoryId) return c.id === opts.selectedCategoryId;
    return true;
  });

  const dismissed = (opts.previousAudit?.suggestions || []).filter((s) => s.decision === 'dismissed');
  const parked = (opts.previousAudit?.suggestions || []).filter((s) => s.decision === 'parked');
  const designAuditDoc = opts.toolRoot
    ? `${opts.toolRoot}/docs/agent/DESIGN_AUDIT.md`
    : 'director-console/docs/agent/DESIGN_AUDIT.md';

  const lines: string[] = [
    `# Game Design Self-Analysis Audit: ${opts.title}`,
    '',
    `> **Advisory Posture:** ${DESIGN_EVALUATION_CAVEAT}`,
    '> Treat this audit as a sharp design collaborator helping the developer realize **their** vision — never impose generic genre formulas or override intentional creative choices.',
    '',
    '## Context & Files to Inspect',
    opts.gddExists
      ? `- **Living Design Anchor:** Read \`docs/GAME_DESIGN.md\` first (treat its Vision, Target Feeling, and Pillars as your primary yardstick${opts.driftCommits && opts.driftCommits > 0 ? `; note: ${opts.driftCommits} code/data commits since last GDD update` : ''}).`
      : '- **Living Design Anchor:** `docs/GAME_DESIGN.md` does not exist yet — infer the game’s apparent vision from code/data/READMEs, and include a concrete suggestion to draft `docs/GAME_DESIGN.md`.',
    `- **Game Code & Declarative Data:** Inspect core gameplay code and \`${opts.dataDir}/\`.`,
    `- **Visual / Audio & Playtest Evidence:** Inspect \`${opts.assetsDir}/\` and any screenshots in \`${opts.capturesDir}/\` if present.`,
    `- **Schema Reference:** \`${designAuditDoc}\`.`,
    '',
    `## Categories & Criteria to Evaluate (${activeCategories.length})`,
    '*(Note: MDA Kinds of Fun are only a starting vocabulary — always judge the game against its own stated vision and target feeling.)*',
    '',
  ];

  for (const cat of activeCategories) {
    lines.push(`### ${cat.name} (\`${cat.id}\`)`);
    if (cat.description.trim()) {
      lines.push(cat.description.trim());
    }
    for (const criterion of cat.criteria) {
      if (criterion.trim()) {
        lines.push(`- ${criterion.trim()}`);
      }
    }
    lines.push('');
  }

  if (dismissed.length > 0) {
    lines.push('## Intentional Design Choices (Previously Dismissed — Do Not Re-Suggest)');
    for (const s of dismissed) {
      const reason = s.developer_note?.trim()
        ? ` — Developer rationale: ${s.developer_note.trim()}`
        : '';
      lines.push(`- **${s.title}** (\`${s.category_id}\`)${reason}`);
    }
    lines.push('');
  }

  if (parked.length > 0) {
    lines.push('## Already Parked for Later (In Parking Lot — No Need to Re-Flag)');
    for (const s of parked) {
      lines.push(`- **${s.title}** (\`${s.category_id}\`)`);
    }
    lines.push('');
  }

  lines.push(
    '## Required Output: Write `docs/design_audit.json`',
    'Write your structured evaluation directly to `docs/design_audit.json` (Director’s Console watches this file and will hot-reload it live).',
    '',
    '### Suggestion Quality Rules ("Quest-Log Grain")',
    '- **No vague advice:** Never write *"improve game feel"* or *"rebalance enemies"*. Every suggestion must be a concrete, implementable ~1–4 hour task (e.g., *"Snap attack start pose on frame 1 of click and shift anticipation into follow-through"* or *"Replace raw 20% crit roll in `combat.ts` with a 5-slot shuffle bag"*).',
    '- **Root problem over symptoms:** Explain the underlying player-experience problem (`root_problem`) and the intended emotion (`target_feeling`).',
    '- **Respect existing triage:** If you are re-auditing only a subset of categories, preserve unaffected categories/suggestions if helpful, or produce a fresh full report when auditing all categories.',
    '- **Keep it high-signal:** Aim for 1–3 strong, genuinely valuable suggestions per category (or 0 if a category is already strong — never invent busywork).',
    '',
    '### Exact JSON Schema for `docs/design_audit.json`',
    '```json',
    '{',
    '  "version": 1,',
    '  "generated_at": "2026-01-01T12:00:00.000Z",',
    '  "summary": "2–3 sentence honest executive summary of strengths and highest-leverage opportunities.",',
    '  "gdd_checked": true,',
    '  "categories": [',
    '    {',
    '      "category_id": "vision-feeling",',
    '      "category_name": "Vision, Target Feeling & Focus",',
    '      "status": "strong | attention | opportunity | not_applicable",',
    '      "summary": "Concise 1–2 sentence assessment.",',
    '      "strengths": ["What is genuinely working well"],',
    '      "observations": ["Specific evidence-backed observations referencing real files/systems"]',
    '    }',
    '  ],',
    '  "suggestions": [',
    '    {',
    '      "id": "sug_short_unique_slug",',
    '      "category_id": "vision-feeling",',
    '      "title": "Short imperative quest-log title",',
    '      "target_feeling": "Specific emotion or experience this change strengthens",',
    '      "root_problem": "Underlying player experience issue observed in code/data/captures",',
    '      "proposed_change": "Concrete, implementable change (~1–4h scope) the developer can edit and queue into the harness",',
    '      "affected_files": ["src/example.ts", "data/example.json"],',
    '      "gdd_update": "Optional concise update to docs/GAME_DESIGN.md (omit or empty string if none)",',
    '      "priority": "high | medium | low",',
    '      "decision": "pending"',
    '    }',
    '  ]',
    '}',
    '```',
    '',
    'After writing `docs/design_audit.json`, reply with a brief 3–5 bullet summary and invite me to review, tailor, accept, park, or dismiss the suggestions in Director’s Console.'
  );

  return lines.join('\n').trim() + '\n';
}
