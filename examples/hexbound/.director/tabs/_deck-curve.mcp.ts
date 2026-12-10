/**
 * Optional MCP computed summary companion for `.director/tabs/deck-curve.tsx`.
 * Executed server-side by Director's Console MCP (`custom_tabs_inspect` / `director://custom-tabs/deck-curve`)
 * so LLMs receive live computed deck balance metrics without parsing React JSX.
 */

interface CardEntry {
  id: string;
  name: string;
  school: string;
  rarity: string;
  cost: number;
  power: number;
  range: number;
  cooldown: number;
}

interface SummaryHelperCtx {
  readData: (rel: string) => Promise<unknown>;
  customReviews: Record<string, { status: string; note: string; tags: string[] }>;
}

export async function summarize(ctx: SummaryHelperCtx) {
  const raw = (await ctx.readData('cards.json')) as { cards?: CardEntry[] } | null;
  const cards = Array.isArray(raw?.cards) ? raw.cards : [];

  const efficiencies = cards.map((c) => ({
    id: c.id,
    name: c.name,
    school: c.school,
    cost: c.cost,
    power: c.power,
    efficiency: Math.round((c.power / Math.max(1, c.cost)) * 100) / 100,
  }));

  const meanEfficiency =
    efficiencies.length > 0
      ? Math.round(
          (efficiencies.reduce((acc, c) => acc + c.efficiency, 0) / efficiencies.length) * 100
        ) / 100
      : 0;

  const outlierThreshold = Math.round(meanEfficiency * 1.35 * 100) / 100;
  const outliers = efficiencies.filter((c) => c.efficiency > outlierThreshold);

  const costHistogram: Record<string, number> = {};
  for (const c of cards) {
    const k = String(c.cost);
    costHistogram[k] = (costHistogram[k] || 0) + 1;
  }

  const openReviewKeys = Object.entries(ctx.customReviews || {})
    .filter(([, rev]) => rev.status === 'edit' || rev.status === 'redo' || rev.status === 're-review')
    .map(([key]) => key);

  return {
    cardCount: cards.length,
    meanEfficiency,
    outlierThreshold,
    costHistogram,
    outliers,
    openReviewKeys,
  };
}
