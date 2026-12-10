# Director's Console — Custom Tab Authoring Kit

Director's Console is designed to **mutate to fit each game**. Instead of editing `director-console` core code, create game-specific React + TypeScript tabs right inside the game repo:

```
<game-dir>/.director/tabs/<tab-id>.tsx
```

The sidecar watches `<game-dir>/.director/tabs/`, compiles each `.tsx` file on demand with `esbuild`, and **hot-reloads the tab live** into the running studio UI. Any compile or runtime error is caught inside an error boundary with a one-click **Copy Error for Agent** button.

---

## 1. File Conventions

- **Location:** `<game-dir>/.director/tabs/<slug>.tsx` (lowercase letters, digits, `-`, `_`, e.g. `deck-balancer.tsx`).
- **Helpers:** Files prefixed with `_` (e.g. `_formulas.ts`) or ending in `.test.ts` are ignored as tabs, and can be imported relatively (`import { calcDps } from './_formulas'`).
- **Required exports:**
  1. `export const tabMeta = { id, label, description }`
  2. `export default function MyCustomTab(ctx) { ... }`

---

## 2. `@director/sdk` API

Import React hooks from `'react'` and Studio primitives/hooks from `'@director/sdk'`:

```ts
import React, { useMemo, useState } from 'react';
import {
  SplitInspector,  // 3-column or 2-column dark studio layout (left, center, right?)
  CanvasStage,     // Zoomable/pannable preview stage with backdrop & pixel-grid controls
  VerdictPanel,    // Standard Approve / Edit / Redo / Defer + tags + note inspector
  Lightbox,        // Fullscreen image viewer modal
  useHotkeys,      // Keyboard shortcut helper (auto-disabled inside inputs)
  useGameData,     // Read/save any JSON/RON/TOML/YAML file under data/
  useCustomReview, // Read/write persistent feedback in docs/review_ledger.json -> custom_reviews[tabId]
  assetUrl,        // Build safe image/audio URL: assetUrl('textures/card.png')
} from '@director/sdk';
```

### `useGameData<T>(initialPath?)`
- `files`: list of files discovered under `data/` (`{ rel, name, folder, ext }[]`)
- `path`: currently selected relative path
- `setPath(rel)`: switch loaded file
- `data`: parsed JSON object (when `mode === 'structured'`)
- `rawText`: raw file text
- `loading`, `saving`, `dirty`, `error`
- `setData(nextData)`: update local state (marks `dirty`)
- `save(nextData?)`: writes atomically via `PUT /api/data/file`
- `reload()`: reloads from disk

### `useCustomReview(tabId, ctx.ledgerApi)`
- `reviews`: `Record<string, { status, tags, note, updated_at }>` persisted under `docs/review_ledger.json` → `custom_reviews[tabId]`
- `getReview(key)`: returns existing review or an empty default
- `setVerdict(key, { status?, tags?, note? })`: persists immediately via `POST /api/ledger/custom`
- **Automatic Prompt Integration:** Any item marked `edit`, `redo`, or containing a note automatically shows a badge count on your custom tab **and** appears in **Copy Review Prompt** under `### Custom Tab Feedback: <tabId>`!

### Styling Tokens (CSS Variables)
Always use the built-in dark studio CSS variables and classes (`primary`, `ghost`, `active`, `mono`, `kbd`) so custom tabs look native:
- Surfaces: `var(--bg-base)`, `var(--bg-panel)`, `var(--bg-elevated)`
- Borders: `var(--border-subtle)`, `var(--border-strong)`
- Text: `var(--text-primary)`, `var(--text-secondary)`, `var(--text-muted)`
- Accents: `var(--accent-cyan)`, `var(--status-approved)`, `var(--status-edit)`, `var(--status-redo)`
- Radii: `var(--radius-sm)`, `var(--radius-md)`, `var(--radius-lg)`

---

## 3. Minimal Working Starter Template

```tsx
import React, { useMemo, useState } from 'react';
import { SplitInspector, VerdictPanel, useCustomReview, useGameData } from '@director/sdk';
import type { StudioTabContext } from '@director/sdk';

export const tabMeta = {
  id: 'balance-lab',
  label: 'Balance Lab',
  description: 'Inspect and tune core game cards/items with live ledger feedback.',
};

interface ItemEntry {
  id: string;
  name: string;
  cost: number;
  power: number;
  notes?: string;
}

export default function BalanceLabTab(ctx: StudioTabContext) {
  const { data, setData, save, saving, dirty, loading, error } = useGameData<{ items: ItemEntry[] }>(
    'items.json'
  );
  const { getReview, setVerdict } = useCustomReview(tabMeta.id, ctx.ledgerApi);
  const [selectedId, setSelectedId] = useState<string>('');

  const items = data?.items ?? [];
  const selected = useMemo(
    () => items.find((it) => it.id === selectedId) ?? items[0] ?? null,
    [items, selectedId]
  );

  const updateSelected = (patch: Partial<ItemEntry>) => {
    if (!selected || !data) return;
    setData({
      ...data,
      items: items.map((it) => (it.id === selected.id ? { ...it, ...patch } : it)),
    });
  };

  const left = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 12 }}>Items ({items.length})</strong>
        <button className="primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? 'Saving…' : dirty ? 'Save *' : 'Saved'}
        </button>
      </div>
      {items.map((it) => (
        <button
          key={it.id}
          className={selected?.id === it.id ? 'active' : 'ghost'}
          onClick={() => setSelectedId(it.id)}
          style={{ justifyContent: 'space-between', textAlign: 'left', padding: '6px 8px' }}
        >
          <span>{it.name}</span>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {it.cost}g / {it.power}p
          </span>
        </button>
      ))}
    </div>
  );

  const center = loading ? (
    <div style={{ padding: 20, color: 'var(--text-muted)' }}>Loading data/items.json…</div>
  ) : error || !selected ? (
    <div style={{ padding: 20, color: 'var(--text-muted)' }}>
      {error || 'No items found in data/items.json.'}
    </div>
  ) : (
    <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <strong style={{ fontSize: 16 }}>{selected.name}</strong>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 260 }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Cost: {selected.cost}</span>
        <input
          type="range"
          min={0}
          max={20}
          value={selected.cost}
          onChange={(e) => updateSelected({ cost: Number(e.target.value) })}
        />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 260 }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Power: {selected.power}</span>
        <input
          type="range"
          min={1}
          max={50}
          value={selected.power}
          onChange={(e) => updateSelected({ power: Number(e.target.value) })}
        />
      </label>
      <div className="mono" style={{ fontSize: 12, color: 'var(--accent-cyan)' }}>
        Power / Cost Ratio: {selected.cost > 0 ? (selected.power / selected.cost).toFixed(2) : '∞'}
      </div>
    </div>
  );

  const review = selected ? getReview(selected.id) : null;
  const right = selected && review ? (
    <VerdictPanel
      title={`Feedback: ${selected.name}`}
      modality="tuning"
      showTargetTier={false}
      status={review.status}
      tags={review.tags}
      note={review.note}
      tagsOverride={['overpowered', 'underpowered', 'unclear-ui', 'rebalance']}
      onChange={(patch) => void setVerdict(selected.id, patch)}
    />
  ) : null;

  return <SplitInspector left={left} center={center} right={right} />;
}
```

---

## 4. MCP Discoverability & Evaluation (`tabMeta.mcp` + `_<id>.mcp.ts`)

Director's Console automatically exposes every custom tab to connected LLMs via its bundled MCP server (`director://custom-tabs/<id>`, `director_status`, and `custom_tabs_inspect`). Whenever you create or update a custom tab, make it **MCP-ready**:

### 1. Populate `tabMeta.mcp`
```ts
export const tabMeta = {
  id: 'deck-curve',
  label: 'Deck Curve',
  description: 'Card cost curve & power-per-energy outlier analyzer.',
  mcp: {
    whenToUse: 'Use when balancing card costs, auditing power-per-energy outliers, or resolving Deck Curve feedback.',
    dataFiles: ['cards.json'],
    reviewKeys: 'Card IDs persisted under docs/review_ledger.json -> custom_reviews["deck-curve"].',
    suggestedActions: ['simulate', 'linter'],
    llmGuidance: 'Avoid cards exceeding 1.35x mean efficiency without a clear tactical downside.',
  },
};
```
Even if `dataFiles` is omitted, Director's Console statically infers files passed to `useGameData('...')` and tracks whether `useCustomReview(...)` is wired.

### 2. Optional Computed Summary Companion (`.director/tabs/_<id>.mcp.ts`)
If your tab computes domain metrics (outliers, economy ratios, curves, lint counts) that an LLM should query without parsing React JSX, add a sibling pure-TypeScript file prefixed with `_`:
```ts
// .director/tabs/_deck-curve.mcp.ts
export async function summarize(ctx: {
  gameDir: string;
  dataDir: string;
  tabId: string;
  listDataFiles: () => Array<{ rel: string }>;
  readData: (rel: string) => Promise<unknown>;
  customReviews: Record<string, { status: string; note: string; tags: string[] }>;
}) {
  const cardsDoc = (await ctx.readData('cards.json')) as { cards?: Array<{ id: string; cost: number; power: number }> };
  // Return compact JSON metrics for LLMs
  return { cardCount: cardsDoc?.cards?.length ?? 0 };
}
```
Because the file begins with `_`, it is ignored as a standalone UI tab and automatically discovered and executed on demand by `custom_tabs_inspect` and `director://custom-tabs/<id>`.

### 3. Evaluate & Self-Heal Before Finishing
Call `custom_tabs_inspect({ tabId: "<slug>", includeSummary: true })` (or `GET http://127.0.0.1:4174/api/custom-tabs`) and confirm:
- `compileError` is absent and `runtimeError` is `null`
- `mcpReadiness.ready === true` (and address any items in `mcpReadiness.suggestions`)
- If a `_<slug>.mcp.ts` companion exists, `computedSummary.error` is absent.

---

## 5. Onboarding Best Practices

When onboarding a new or existing game:
1. Propose **1–2 concrete custom tabs** directly matched to the game's core loop (e.g., *Deck & Synergy Lab*, *Wave & Economy Simulator*, *Dialogue Graph Inspector*, *Vehicle/Physics Curve Tuner*) before building them.
2. Keep each custom tab focused on real `data/*.json` files the game actually reads at runtime so edits in the tab immediately affect gameplay.
3. Always populate `tabMeta.mcp` and verify clean compilation + `mcpReadiness.ready === true` via `custom_tabs_inspect` (or `GET http://127.0.0.1:4174/api/custom-tabs`) before handing back to the user.
