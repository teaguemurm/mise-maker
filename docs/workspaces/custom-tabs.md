# Per-Game Custom Tabs

Every game eventually outgrows generic tools—a deckbuilder wants a mana-curve & combo analyzer, a farming sim wants a seasonal crop profit matrix, a rhythm game wants a beat-chart inspector. Mise Maker solves this with **self-mutating per-game custom tabs** stored directly inside your game repository at `<game-dir>/.mise-maker/tabs/*.tsx`.

---

## How Custom Tabs Work for Users

1. **Zero Build Config in Your Game Repo:** Drop a React + TypeScript file into `.mise-maker/tabs/<slug>.tsx` (or ask your coding agent to build one via **Settings → + Build Custom Tab Prompt** or the MCP prompt `author_custom_tab`).
2. **Instant Hot Reload:** Mise Maker's sidecar watches `.mise-maker/tabs/`, compiles changed tabs on demand with `esbuild`, and hot-reloads them into the Studio UI over SSE—no studio restart required.
3. **Same Visual Language & Review Queue:** Custom tabs import UI primitives and hooks from `@mise-maker/sdk` (`SplitInspector`, `VerdictPanel`, `ScatterPlot`, `HeatmapGrid`, `useGameData`, `useCustomReview`, etc.), so they look native and feed directly into `docs/review_ledger.json` (`custom_reviews[tabId]`) and the top-bar **Review Queue**.
4. **Automatic Agent Discovery:** By declaring `export const tabMeta` with an `mcp` block (and optionally a `_<slug>.mcp.ts` summary companion), future coding-agent sessions automatically discover what your custom tab measures, which `data/` files it edits, and when to consult it.
5. **1-Turn Self-Healing:** If a custom tab fails to compile (`esbuild` error) or throws at runtime in the browser (`CustomTabBoundary`), the error is captured by the sidecar (`POST /api/custom-tabs/runtime-error`) and returned straight to the agent via `custom_tabs_inspect`, allowing the agent to diagnose and fix it in one turn.

---

## Anatomy of a Custom Tab

```tsx
// <game-dir>/.mise-maker/tabs/deck-curve.tsx
import React from 'react';
import {
  SplitInspector,
  HistogramChart,
  VerdictPanel,
  useGameData,
  useCustomReview,
} from '@mise-maker/sdk';

export const tabMeta = {
  id: 'deck-curve',
  label: 'Deck Curve',
  description: 'Inspect mana cost distribution and synergy tags across starter decks.',
  mcp: {
    whenToUse: 'Whenever adding, removing, or re-costing cards in data/cards.json.',
    dataFiles: ['data/cards.json'],
    reviewKeys: 'Card IDs (e.g. "shield_bash") stored in custom_reviews["deck-curve"].',
    suggestedActions: ['linter', 'simulate'],
    llmGuidance: 'Starter decks should peak at cost 2 and avoid >25% dead draws on turn 1.',
  },
};

export default function DeckCurveTab({ ledgerApi }: { ledgerApi: any }) {
  const { data, save } = useGameData('data/cards.json');
  const review = useCustomReview(tabMeta.id, ledgerApi);
  // Render charts, tables, inline edits, and VerdictPanel...
  return null;
}
```

### Optional Computed Summary Companion (`_<slug>.mcp.ts`)

Because LLMs cannot visually "see" rendered charts inside a React tab, you can pair `<slug>.tsx` with a pure-TypeScript companion `<game-dir>/.mise-maker/tabs/_<slug>.mcp.ts`:

```ts
export async function summarize(ctx: {
  readData: (rel: string) => Promise<unknown>;
  customReviews: Record<string, { status: string; note: string; tags: string[] }>;
}) {
  const raw = (await ctx.readData('cards.json')) as { cards?: Array<{ id: string; cost: number }> } | null;
  const cards = Array.isArray(raw?.cards) ? raw.cards : [];
  const avgCost = cards.reduce((s, c) => s + c.cost, 0) / Math.max(1, cards.length);
  return { cardCount: cards.length, avgCost: Number(avgCost.toFixed(2)) };
}
```

When an agent calls `custom_tabs_inspect({ tabId: "deck-curve", includeSummary: true })` or reads `mise-maker://custom-tabs/deck-curve`, the sidecar executes `summarize(ctx)` and returns the computed domain metrics alongside `tabMeta.mcp` and open `custom_reviews`.

See `examples/hexbound/.mise-maker/tabs/` for a working end-to-end example, or follow the step-by-step **[Build a Custom Tab with Agent Discovery](../tutorials/04-custom-tabs-with-agent-discovery.md)** tutorial.

---

## Related Docs

- **[Custom Tabs Runtime & Compiler](../architecture/custom-tabs-runtime.md)** — How `esbuild` bundling, the `@mise-maker/sdk` shim, SSE reload, and `mcpReadiness` scoring work under the hood.
- **[Capabilities Reference](../reference/capabilities.md#mise-makersdk-runtime-exports)** — Exact live list of all `@mise-maker/sdk` exports.
- **[`docs/agent/CUSTOM_TABS.md`](../../docs/agent/CUSTOM_TABS.md)** — Machine-facing authoring contract served via `mise-maker://sdk/custom-tabs`.
