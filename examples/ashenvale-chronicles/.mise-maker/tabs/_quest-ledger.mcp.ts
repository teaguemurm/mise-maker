interface QuestRecord {
  id: string;
  title: string;
  reward_item_id: string;
  target_enemy_id: string;
  reward_gold: number;
  reward_xp: number;
}

interface EnemyRecord {
  id: string;
  name: string;
  tier: string;
  hp: number;
  xp_reward: number;
  gold_reward: number;
}

interface SummaryHelperCtx {
  readData: (rel: string) => Promise<unknown>;
  customReviews: Record<string, { status: string; note: string; tags: string[] }>;
}

export async function summarize(ctx: SummaryHelperCtx) {
  const qRaw = (await ctx.readData('quests/quests.json')) as { quests?: QuestRecord[] } | null;
  const iRaw = (await ctx.readData('items/items.json')) as { items?: Array<{ id: string }> } | null;
  const eRaw = (await ctx.readData('combat/enemies.json')) as { enemies?: EnemyRecord[] } | null;

  const quests = Array.isArray(qRaw?.quests) ? qRaw.quests : [];
  const itemIds = new Set((Array.isArray(iRaw?.items) ? iRaw.items : []).map((i) => i.id));
  const enemies = Array.isArray(eRaw?.enemies) ? eRaw.enemies : [];
  const enemyIds = new Set(enemies.map((e) => e.id));

  const brokenQuests = quests
    .map((q) => {
      const missing: string[] = [];
      if (!itemIds.has(q.reward_item_id)) missing.push(`reward_item_id:${q.reward_item_id}`);
      if (!enemyIds.has(q.target_enemy_id)) missing.push(`target_enemy_id:${q.target_enemy_id}`);
      return { id: q.id, title: q.title, missing };
    })
    .filter((q) => q.missing.length > 0);

  const ratios = enemies.map((e) => ({
    id: e.id,
    name: e.name,
    xpPerHp: Math.round((e.xp_reward / Math.max(1, e.hp)) * 100) / 100,
  }));
  const sorted = ratios.map((r) => r.xpPerHp).sort((a, b) => a - b);
  const medianXpPerHp = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const xpOutliers = ratios.filter((r) => medianXpPerHp > 0 && r.xpPerHp > medianXpPerHp * 2.5);

  return {
    questCount: quests.length,
    brokenQuests,
    enemyCount: enemies.length,
    medianXpPerHp,
    xpOutliers,
  };
}
