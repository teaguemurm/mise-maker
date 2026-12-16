# 4. Build a Custom Tab with Agent Discovery

**Time:** 10 min · **Demo:** `hexbound`
**Goal:** Use a per-game custom React tab, create a new tab inside `.mise-maker/tabs/` with zero build config, and expose computed metrics so coding agents can read it without parsing JSX.
**Start here:** Open **Hexbound** (`hexbound`) from the Welcome Launcher or Project Switcher.

```mermaid
flowchart LR
    A["File 1 · UI<br/>.mise-maker/tabs/*.tsx"] --> B["esbuild + SSE<br/>Hot-Reload (~120ms)"]
    C["File 2 · Agent<br/>_&lt;slug&gt;.mcp.ts"] --> D["custom_tabs_inspect<br/>MCP Ready ✓"]
```

---

## 1. Use an existing Custom Tab (`Deck Curve`)

### What you do

1. Click **Deck Curve** in `hexbound`'s navigation rail.
2. Adjust a card's cost or power, click **Save cards.json**, and leave a verdict note on a card (such as `ember_lance`) using the right-hand **VerdictPanel**.

### Impact

- Edits write directly to `data/cards.json`, and your card review note shows up inside the top-bar **Review Queue** alongside Core Workspaces—all using the exact same Studio visual grammar.

![Deck Curve custom tab in Hexbound editing cards.json with VerdictPanel](../images/custom-tabs-deck-curve.png)

<details>
<summary><strong>Under the hood: On-demand <code>esbuild</code> &amp; the <code>@mise-maker/sdk</code> shim</strong></summary>

- [`studio/server/customTabs.ts`](../../studio/server/customTabs.ts) discovers `.mise-maker/tabs/*.tsx` inside your game repo and compiles each tab on demand with `esbuild`—your game repo needs zero `package.json`, Vite, or TypeScript build setup for Studio tabs.
- Imports from `@mise-maker/sdk` (`SplitInspector`, `VerdictPanel`, `useGameData`, `useCustomReview`, charts) are externalized to Studio's live runtime shim, and review notes persist under `docs/review_ledger.json → custom_reviews["deck-curve"]`. See [Custom Tabs Runtime &amp; Compiler](../architecture/custom-tabs-runtime.md).

</details>

---

## 2. Create a minimal tab with instant hot-reload

### What you do

1. Create `.mise-maker/tabs/unit-roster.tsx` inside `examples/hexbound/` (or your own game repo):

```tsx
import React, { useState } from 'react';
import { SplitInspector, VerdictPanel, useCustomReview, useGameData } from '@mise-maker/sdk';
import type { StudioTabContext } from '@mise-maker/sdk';

export const tabMeta = {
  id: 'unit-roster',
  label: 'Unit Roster',
  description: 'Inspect unit HP and movement stats in data/units.json.',
  mcp: {
    whenToUse: 'Whenever balancing unit stats in units.json.',
    dataFiles: ['units.json'],
    reviewKeys: 'Unit IDs persisted in custom_reviews["unit-roster"].',
    llmGuidance: 'Keep starter infantry speed <= 3 so ranged units retain kiting space.',
  },
};

export default function UnitRosterTab(ctx: StudioTabContext) {
  const { data } = useGameData<{ units?: Array<{ id: string; name?: string; hp?: number }> }>('units.json');
  const { getReview, setVerdict } = useCustomReview('unit-roster', ctx.ledgerApi);
  const units = data?.units || [];
  const [selectedId, setSelectedId] = useState('');
  const selected = units.find((u) => u.id === selectedId) || units[0] || null;

  return (
    <SplitInspector
      left={
        <div style={{ padding: 8 }}>
          {units.map((u) => (
            <button key={u.id} onClick={() => setSelectedId(u.id)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: 8 }}>
              {u.name || u.id} · HP {u.hp ?? '?'}
            </button>
          ))}
        </div>
      }
      center={<div style={{ padding: 20 }}>{selected ? `${selected.name || selected.id} (${selected.id})` : 'No units found'}</div>}
      right={selected ? <VerdictPanel itemKey={selected.id} review={getReview(selected.id)} onChange={(next) => setVerdict(selected.id, next)} /> : null}
    />
  );
}
```

2. Save the file while Studio is open—no restart needed.

### Impact

- **Unit Roster** appears in the Studio navigation rail within ~120 ms.
- If a file has a compile or runtime error, `CustomTabBoundary` catches it and forwards the stack trace so an agent can diagnose and fix it in one turn.

<details>
<summary><strong>Under the hood: SSE hot-reload &amp; 1-turn self-healing</strong></summary>

- `customTabs.ts` watches `.mise-maker/tabs/` via `fs.watch` and broadcasts changes on `GET /api/custom-tabs/events`, prompting the Studio UI to re-import the compiled ESM module immediately and emitting MCP `resources/list_changed`.
- Runtime throws inside custom tabs are caught by `CustomTabBoundary` and posted to `POST /api/custom-tabs/runtime-error`, which MCP `custom_tabs_inspect` exposes directly to coding agents.

</details>

---

## 3. Add a summary companion (`_<slug>.mcp.ts`)

### What you do

1. Create `.mise-maker/tabs/_unit-roster.mcp.ts` alongside your tab:

```ts
interface SummaryHelperCtx {
  readData: (rel: string) => Promise<unknown>;
  customReviews: Record<string, { status: string; note: string; tags: string[] }>;
}

export async function summarize(ctx: SummaryHelperCtx) {
  const raw = (await ctx.readData('units.json')) as { units?: Array<{ id: string; hp?: number }> } | null;
  const units = Array.isArray(raw?.units) ? raw.units : [];
  return {
    unitCount: units.length,
    openReviewKeys: Object.entries(ctx.customReviews || {})
      .filter(([, r]) => r.status === 'edit' || r.status === 'redo' || r.status === 're-review')
      .map(([k]) => k),
  };
}
```

2. Open **Settings** (`,`) → **Custom Tabs** and check that **Unit Roster** shows a green **MCP Ready** badge.

### Impact

- Because LLMs cannot "see" charts rendered in JSX, `summarize(ctx)` gives future agent sessions live computed domain metrics (`unitCount`, `openReviewKeys`, outliers) whenever they call `custom_tabs_inspect`.

<details>
<summary><strong>Under the hood: Server-side companion execution &amp; <code>mcpReadiness</code></strong></summary>

- When an agent calls `custom_tabs_inspect({ tabId: "unit-roster", includeSummary: true })` (or reads `mise-maker://custom-tabs/unit-roster`), the sidecar runs `summarize({ readData, customReviews })` server-side inside Node—where `readData` resolves paths relative to `dataDir`.
- `mcpReadiness` evaluates whether `tabMeta.mcp` declares `whenToUse`, `dataFiles`, `reviewKeys`, and `llmGuidance` and whether `_<slug>.mcp.ts` is present. See [Per-Game Custom Tabs](../workspaces/custom-tabs.md).

</details>

---

## Wrap-Up & Next Steps

- Remove your test `.mise-maker/tabs/unit-roster*` files (or click **↺ Reset Demo** on `hexbound`) when finished.
- Continue to **[5. Attach an Existing Game Incrementally](05-attach-existing-game.md)** to wire Mise Maker into your own game repo.
