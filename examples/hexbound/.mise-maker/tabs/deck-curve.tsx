import React, { useMemo, useState } from 'react';
import { SplitInspector, VerdictPanel, assetUrl, useCustomReview, useGameData } from '@mise-maker/sdk';
import type { StudioTabContext } from '@mise-maker/sdk';

export const tabMeta = {
  id: 'deck-curve',
  label: 'Deck Curve',
  description: 'Custom per-game card cost curve & power-per-energy outlier analyzer.',
  mcp: {
    whenToUse: 'Use when balancing card energy costs, auditing power-per-energy outliers, or resolving Deck Curve custom review notes.',
    dataFiles: ['cards.json'],
    reviewKeys: 'Card IDs (e.g. "ember_lance") persisted under docs/review_ledger.json -> custom_reviews["deck-curve"].',
    suggestedActions: ['simulate', 'linter'],
    llmGuidance: 'Flag or rebalance cards whose power/cost efficiency exceeds 1.35x the deck average unless they carry a clear tactical downside.',
  },
};

interface CardEntry {
  id: string;
  name: string;
  school: string;
  rarity: string;
  cost: number;
  power: number;
  range: number;
  cooldown: number;
  icon?: string;
  note?: string;
}

export default function DeckCurveTab(ctx: StudioTabContext) {
  const { data, setData, save, saving, dirty, loading, error } = useGameData<{ cards: CardEntry[] }>('cards.json');
  const { getReview, setVerdict } = useCustomReview('deck-curve', ctx.ledgerApi);
  const cards = data?.cards || [];
  const [selectedId, setSelectedId] = useState<string>('');

  const selected = useMemo(
    () => cards.find((c) => c.id === selectedId) || cards[0] || null,
    [cards, selectedId]
  );

  const avgEfficiency = useMemo(() => {
    if (!cards.length) return 0;
    return cards.reduce((acc, c) => acc + c.power / Math.max(1, c.cost), 0) / cards.length;
  }, [cards]);

  const costBuckets = useMemo(() => {
    const map = new Map<number, CardEntry[]>();
    for (const c of cards) {
      const list = map.get(c.cost) || [];
      list.push(c);
      map.set(c.cost, list);
    }
    return [1, 2, 3, 4].map((cost) => ({ cost, items: map.get(cost) || [] }));
  }, [cards]);

  const patchCard = (id: string, patch: Partial<CardEntry>) => {
    if (!data) return;
    setData({
      ...data,
      cards: data.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  };

  if (loading) {
    return <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading cards.json…</div>;
  }
  if (error) {
    return <div style={{ padding: 24, color: 'var(--status-redo)' }}>{error}</div>;
  }

  const left = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 12 }}>Cards ({cards.length})</strong>
        <button className="primary" disabled={!dirty || saving} onClick={() => void save()} style={{ padding: '4px 10px', fontSize: 11 }}>
          {saving ? 'Saving…' : dirty ? 'Save cards.json' : 'Saved'}
        </button>
      </div>
      <div style={{ overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {cards.map((c) => {
          const eff = c.power / Math.max(1, c.cost);
          const isOutlier = eff > avgEfficiency * 1.35;
          const rev = getReview(c.id);
          return (
            <button
              key={c.id}
              className={selected?.id === c.id ? 'active' : 'ghost'}
              onClick={() => setSelectedId(c.id)}
              style={{ justifyContent: 'space-between', padding: '7px 9px', borderRadius: 'var(--radius-sm)' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {c.icon && (
                  <img
                    src={assetUrl(c.icon)}
                    alt={c.name}
                    style={{ width: 22, height: 22, borderRadius: 4, objectFit: 'cover' }}
                  />
                )}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>{c.name}</span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {c.school} · Cost {c.cost} · Pwr {c.power}
                  </span>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                {isOutlier && (
                  <span className="mono" style={{ fontSize: 10, color: 'var(--status-redo)', fontWeight: 700 }}>
                    {eff.toFixed(1)}×!
                  </span>
                )}
                {rev.status !== 'unreviewed' && (
                  <span className={`pill pill-${rev.status}`} style={{ fontSize: 9.5, padding: '1px 5px' }}>
                    {rev.status}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );

  const center = (
    <div style={{ padding: 20, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 16 }}>Hexbound Cost Curve &amp; Efficiency Outliers</h3>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-secondary)' }}>
          Powered by <span className="mono">.mise-maker/tabs/deck-curve.tsx</span> &amp; <span className="mono">@mise-maker/sdk</span>.
          Mean efficiency: <strong className="mono">{avgEfficiency.toFixed(2)} power / energy</strong>.
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
        {costBuckets.map((b) => (
          <div
            key={b.cost}
            style={{
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>COST {b.cost}</span>
              <strong className="mono" style={{ fontSize: 14, color: 'var(--accent-cyan)' }}>{b.items.length}</strong>
            </div>
            <div style={{ height: 64, display: 'flex', alignItems: 'flex-end', gap: 4 }}>
              {b.items.map((c) => {
                const eff = c.power / Math.max(1, c.cost);
                const h = Math.min(60, Math.max(12, Math.round(eff * 4)));
                const hot = eff > avgEfficiency * 1.35;
                return (
                  <div
                    key={c.id}
                    title={`${c.name}: ${eff.toFixed(1)} pwr/cost`}
                    onClick={() => setSelectedId(c.id)}
                    style={{
                      flex: 1,
                      height: h,
                      borderRadius: 4,
                      cursor: 'pointer',
                      background: hot ? 'var(--status-redo)' : 'var(--accent-cyan)',
                      opacity: selected?.id === c.id ? 1 : 0.72,
                    }}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {selected && (
        <div
          style={{
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            padding: 16,
            display: 'flex',
            gap: 16,
            alignItems: 'center',
          }}
        >
          {selected.icon && (
            <img
              src={assetUrl(selected.icon)}
              alt={selected.name}
              style={{ width: 88, height: 88, borderRadius: 10, border: '1px solid var(--border-strong)' }}
            />
          )}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <strong style={{ fontSize: 16 }}>{selected.name}</strong>
              <span className="mono" style={{ fontSize: 12, color: 'var(--accent)' }}>
                {(selected.power / Math.max(1, selected.cost)).toFixed(2)} pwr / energy
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span>Cost ({selected.cost})</span>
                <input
                  type="range"
                  min={1}
                  max={5}
                  value={selected.cost}
                  onChange={(e) => patchCard(selected.id, { cost: Number(e.target.value) })}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span>Power ({selected.power})</span>
                <input
                  type="range"
                  min={4}
                  max={24}
                  value={selected.power}
                  onChange={(e) => patchCard(selected.id, { power: Number(e.target.value) })}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span>Range ({selected.range})</span>
                <input
                  type="range"
                  min={1}
                  max={4}
                  value={selected.range}
                  onChange={(e) => patchCard(selected.id, { range: Number(e.target.value) })}
                />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const right = selected ? (
    <VerdictPanel
      title={selected.name}
      subtitle={`${selected.school} · ${selected.rarity}`}
      modality="combat"
      status={getReview(selected.id).status}
      tags={getReview(selected.id).tags}
      note={getReview(selected.id).note}
      tagsOverride={['overpowered', 'undercosted', 'underpowered', 'clunky-range', 'great-curve']}
      onChange={(patch) => void setVerdict(selected.id, patch)}
    />
  ) : null;

  return <SplitInspector left={left} center={center} right={right} />;
}
