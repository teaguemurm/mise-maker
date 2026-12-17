# Mise Maker — Custom Tab Authoring Kit

Mise Maker is designed to **mutate to fit each game**. Instead of editing `mise-maker` core code, create game-specific React + TypeScript tabs right inside the game repo:

```
<game-dir>/.mise-maker/tabs/<tab-id>.tsx
```

The sidecar watches `<game-dir>/.mise-maker/tabs/`, compiles each `.tsx` file on demand with `esbuild`, and **hot-reloads the tab live** into the running studio UI. Any compile or runtime error is caught inside an error boundary with a one-click **Copy Error for Agent** button.

---

## 1. File Conventions

- **Location:** `<game-dir>/.mise-maker/tabs/<slug>.tsx` (lowercase letters, digits, `-`, `_`, e.g. `deck-balancer.tsx`).
- **Helpers:** Files prefixed with `_` (e.g. `_formulas.ts`) or ending in `.test.ts` are ignored as tabs, and can be imported relatively (`import { calcDps } from './_formulas'`).
- **Required exports:**
  1. `export const tabMeta = { id, label, description }`
  2. `export default function MyCustomTab(ctx) { ... }`

---

## 2. `@mise-maker/sdk` API

Import React hooks from `'react'` and Studio primitives/hooks from `'@mise-maker/sdk'`:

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
} from '@mise-maker/sdk';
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

### `useCustomReview(tabId, ledgerApi?)`
- `reviews`: `Record<string, { status, tags, note, updated_at }>` persisted under `docs/review_ledger.json` → `custom_reviews[tabId]`
- `getReview(key)`: returns existing review or an empty default
- `setVerdict(key, { status?, tags?, note? })`: persists immediately via `POST /api/ledger/custom`
- **Context-Injected Ledger:** Inside any custom tab, `ledgerApi` is automatically supplied via React Context, so both `useCustomReview(tabMeta.id)` and `useCustomReview(tabMeta.id, ctx.ledgerApi)` work identically.
- **Automatic Prompt Integration:** Any item marked `edit`, `redo`, or containing a note automatically shows a badge count on your custom tab **and** appears in **Copy Review Prompt** under `### Custom Tab Feedback: <tabId>`!

### Styling Tokens (CSS Variables)
Always use the built-in dark studio CSS variables and classes (`primary`, `ghost`, `active`, `mono`, `kbd`) so custom tabs look native:
- Surfaces: `var(--bg-base)`, `var(--bg-panel)`, `var(--bg-elevated)`
- Borders: `var(--border-subtle)`, `var(--border-strong)`
- Text: `var(--text-primary)`, `var(--text-secondary)`, `var(--text-muted)`
- Accents: `var(--accent-cyan)`, `var(--status-approved)`, `var(--status-edit)`, `var(--status-redo)`
- Radii: `var(--radius-sm)`, `var(--radius-md)`, `var(--radius-lg)`

---

## 3. Three Minimal Starter Recipes

Choose the closest pattern for your game and always pass `agentFix={review.agent_fix}` to `VerdictPanel` so agent fixes surface the **Ready for Re-Verify** banner automatically.

### Recipe A: Ledger Triage List (`SplitInspector` + `useGameData` + `VerdictPanel`)
Best for cards, items, enemies, abilities, quests, or loot tables:

```tsx
import React, { useMemo, useState } from 'react';
import { SplitInspector, VerdictPanel, useCustomReview, useGameData } from '@mise-maker/sdk';
import type { StudioTabContext } from '@mise-maker/sdk';

export const tabMeta = {
  id: 'item-triage',
  label: 'Item Triage',
  description: 'Inspect and tune items with live ledger feedback.',
  mcp: {
    whenToUse: 'Use when balancing item cost/power or resolving item-triage feedback.',
    dataFiles: ['items.json'],
    reviewKeys: 'Item IDs stored under custom_reviews["item-triage"].',
    suggestedActions: ['verify'],
  },
};

interface ItemEntry { id: string; name: string; cost: number; power: number; }

export default function ItemTriageTab(ctx: StudioTabContext) {
  const { data, setData, save, saving, dirty, loading, error } = useGameData<{ items: ItemEntry[] }>('items.json');
  const { getReview, setVerdict } = useCustomReview(tabMeta.id, ctx.ledgerApi);
  const [selectedId, setSelectedId] = useState('');
  const items = data?.items ?? [];
  const selected = useMemo(() => items.find((i) => i.id === selectedId) ?? items[0] ?? null, [items, selectedId]);

  const update = (patch: Partial<ItemEntry>) => {
    if (!selected || !data) return;
    setData({ ...data, items: items.map((i) => (i.id === selected.id ? { ...i, ...patch } : i)) });
  };

  const review = selected ? getReview(selected.id) : null;
  return (
    <SplitInspector
      left={
        <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 12 }}>Items ({items.length})</strong>
            <button className="primary" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? 'Saving…' : dirty ? 'Save *' : 'Saved'}
            </button>
          </div>
          {items.map((it) => (
            <button key={it.id} className={selected?.id === it.id ? 'active' : 'ghost'} onClick={() => setSelectedId(it.id)} style={{ justifyContent: 'space-between' }}>
              <span>{it.name}</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{it.cost}g / {it.power}p</span>
            </button>
          ))}
        </div>
      }
      center={
        loading || error || !selected ? (
          <div style={{ padding: 20, color: 'var(--text-muted)' }}>{error || 'Loading data/items.json…'}</div>
        ) : (
          <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <strong style={{ fontSize: 16 }}>{selected.name}</strong>
            <label style={{ maxWidth: 260 }}>Cost: {selected.cost}
              <input type="range" min={0} max={20} value={selected.cost} onChange={(e) => update({ cost: Number(e.target.value) })} />
            </label>
            <label style={{ maxWidth: 260 }}>Power: {selected.power}
              <input type="range" min={1} max={50} value={selected.power} onChange={(e) => update({ power: Number(e.target.value) })} />
            </label>
          </div>
        )
      }
      right={
        selected && review ? (
          <VerdictPanel
            title={selected.name}
            modality="tuning"
            showTargetTier={false}
            status={review.status}
            tags={review.tags}
            note={review.note}
            agentFix={review.agent_fix}
            onChange={(patch) => void setVerdict(selected.id, patch)}
          />
        ) : null
      }
    />
  );
}
```

### Recipe B: Interactive Canvas / Grid Inspector (`CanvasStage` + `assetUrl` + `VerdictPanel`)
Best for custom boards, room layouts, shader/sprite previews, or spatial hitboxes:

```tsx
import React, { useState } from 'react';
import { CanvasStage, SplitInspector, VerdictPanel, assetUrl, useCustomReview, useGameData } from '@mise-maker/sdk';
import type { StudioTabContext } from '@mise-maker/sdk';

export const tabMeta = {
  id: 'board-inspector',
  label: 'Board Inspector',
  description: 'Inspect spatial encounters and tile sprites with live review pins.',
  mcp: {
    whenToUse: 'Use when auditing board geometry, spawn placements, or visual silhouettes.',
    dataFiles: ['boards/arena_01.json'],
    reviewKeys: 'Board IDs stored under custom_reviews["board-inspector"].',
    suggestedActions: ['verify'],
  },
};

export default function BoardInspectorTab(ctx: StudioTabContext) {
  const { data } = useGameData<{ id: string; previewSprite?: string; cells: number[][] }>('boards/arena_01.json');
  const { getReview, setVerdict } = useCustomReview(tabMeta.id, ctx.ledgerApi);
  const [selectedCell, setSelectedCell] = useState('0,0');
  const review = getReview(selectedCell);

  return (
    <SplitInspector
      left={<div style={{ padding: 12, fontSize: 12 }}>Selected cell: <span className="mono">{selectedCell}</span></div>}
      center={
        <CanvasStage>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 40px)', gap: 2, padding: 12 }}>
            {(data?.cells ?? [[0]]).flatMap((row, r) =>
              row.map((val, c) => (
                <button
                  key={`${c},${r}`}
                  onClick={() => setSelectedCell(`${c},${r}`)}
                  style={{ width: 40, height: 40, padding: 0, justifyContent: 'center', background: val ? 'var(--accent-soft)' : 'var(--bg-elevated)' }}
                >
                  {data?.previewSprite && val === 1 ? <img src={assetUrl(data.previewSprite)} alt="" className="pixelated" width={24} height={24} /> : val}
                </button>
              ))
            )}
          </div>
        </CanvasStage>
      }
      right={
        <VerdictPanel
          title={`Cell ${selectedCell}`}
          modality="level_entity"
          showTargetTier={false}
          status={review.status}
          tags={review.tags}
          note={review.note}
          agentFix={review.agent_fix}
          onChange={(patch) => void setVerdict(selectedCell, patch)}
        />
      }
    />
  );
}
```

### Recipe C: Metrics & Diff Table (`SortableTable` + `ScatterPlot` + `DeltaBadge`)
Best for card/unit efficiency curves, DPS-vs-cost outliers, or economy progression tables (pair with `_<id>.mcp.ts`):

```tsx
import React, { useMemo, useState } from 'react';
import { DeltaBadge, ScatterPlot, SortableTable, SplitInspector, VerdictPanel, useCustomReview, useGameData } from '@mise-maker/sdk';
import type { StudioTabContext } from '@mise-maker/sdk';

export const tabMeta = {
  id: 'curve-audit',
  label: 'Curve Audit',
  description: 'Audit power-per-cost outliers with sortable table & scatter plot.',
  mcp: {
    whenToUse: 'Use when checking balance outliers across cards/units.',
    dataFiles: ['cards.json'],
    reviewKeys: 'Card IDs stored under custom_reviews["curve-audit"].',
    suggestedActions: ['simulate', 'verify'],
  },
};

interface Card { id: string; name: string; cost: number; power: number; }

export default function CurveAuditTab(ctx: StudioTabContext) {
  const { data } = useGameData<{ cards: Card[] }>('cards.json');
  const { getReview, setVerdict } = useCustomReview(tabMeta.id, ctx.ledgerApi);
  const cards = data?.cards ?? [];
  const [selectedId, setSelectedId] = useState('');
  const selected = cards.find((c) => c.id === selectedId) ?? cards[0] ?? null;
  const meanEff = useMemo(() => {
    const vals = cards.map((c) => c.power / Math.max(1, c.cost));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 1;
  }, [cards]);
  const review = selected ? getReview(selected.id) : null;

  return (
    <SplitInspector
      center={
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14, overflow: 'auto' }}>
          <ScatterPlot
            title="Card Power vs. Cost"
            subtitle="Dots above the average line deal more power per cost than peers. Click any point to leave balance notes."
            points={cards.map((c) => ({ id: c.id, label: c.name, x: c.cost, y: c.power }))}
            xLabel="Cost (energy)"
            yLabel="Power (dmg)"
            refY={cards.length ? cards.reduce((sum, c) => sum + c.power, 0) / cards.length : undefined}
            refYLabel="Mean power"
            quadrantLabels={{ topLeft: '↑ High value for cost', bottomRight: '↓ Weak for cost' }}
            selectedId={selected?.id}
            onSelect={(pt) => setSelectedId(pt.id)}
          />
          <SortableTable
            rows={cards}
            rowKey={(r) => r.id}
            selectedKey={selected?.id}
            onRowClick={(r) => setSelectedId(r.id)}
            columns={[
              { key: 'name', label: 'Card', render: (r) => r.name, sortValue: (r) => r.name },
              { key: 'cost', label: 'Cost', align: 'right', render: (r) => r.cost, sortValue: (r) => r.cost },
              { key: 'power', label: 'Power', align: 'right', render: (r) => r.power, sortValue: (r) => r.power },
              {
                key: 'delta',
                label: 'vs Mean',
                align: 'right',
                render: (r) => (
                  <DeltaBadge
                    delta={r.power / Math.max(1, r.cost) - meanEff}
                    format={(v) => `${v.toFixed(2)}/cost`}
                  />
                ),
                sortValue: (r) => r.power / Math.max(1, r.cost) - meanEff,
              },
            ]}
          />
        </div>
      }
      right={
        selected && review ? (
          <VerdictPanel
            title={selected.name}
            modality="tuning"
            showTargetTier={false}
            status={review.status}
            tags={review.tags}
            note={review.note}
            agentFix={review.agent_fix}
            onChange={(patch) => void setVerdict(selected.id, patch)}
          />
        ) : null
      }
    />
  );
}
```

---

## 4. Chart Readability Rules (Mandatory for Any Data Visualization)

Never render an unexplained chart where the developer has to guess what the axes or lines mean:
1. **Always include `title` + 1-line `subtitle`:** State *what question the chart answers* and *how to read good vs. bad* (e.g., `"Dots above the dashed average line outperform their mana cost"`).
2. **Always include units on axes** (`ms`, `gold`, `DPS`, `%`, `runs`) and **label every reference/threshold line** (`refXLabel`, `refYLabel`, or `targetLabel`).
3. **Never connect unordered points:** Only pass `connectLine={true}` on `ScatterPlot` when the X-axis is an ordered sequence (time, level, wave, floor, turn).
4. **Label matrix direction:** On `HeatmapGrid`, always set `rowAxisLabel`, `colAxisLabel`, and `legendLabels` so it is unmistakable whether a cell means `"Row beats Col"` or vice versa.
5. **Prefer a `SortableTable` + `DeltaBadge`** unless you are genuinely comparing two correlated numeric axes.

---

## 5. MCP Discoverability & Evaluation (`tabMeta.mcp` + `_<id>.mcp.ts`)

Mise Maker automatically exposes every custom tab to connected LLMs via its bundled MCP server (`mise-maker://custom-tabs/<id>`, `mise_status`, and `custom_tabs_inspect`). Whenever you create or update a custom tab, make it **MCP-ready**:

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
Even if `dataFiles` is omitted, Mise Maker statically infers files passed to `useGameData('...')` and tracks whether `useCustomReview(...)` is wired.

### 2. Optional Computed Summary Companion (`.mise-maker/tabs/_<id>.mcp.ts`)
If your tab computes domain metrics (outliers, economy ratios, curves, lint counts) that an LLM should query without parsing React JSX, add a sibling pure-TypeScript file prefixed with `_`:
```ts
// .mise-maker/tabs/_deck-curve.mcp.ts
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
Because the file begins with `_`, it is ignored as a standalone UI tab and automatically discovered and executed on demand by `custom_tabs_inspect` and `mise-maker://custom-tabs/<id>`.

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
