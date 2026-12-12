import React, { useMemo, useState } from 'react';
import { SplitInspector, VerdictPanel, useCustomReview, useGameData } from '@mise-maker/sdk';
import type { StudioTabContext } from '@mise-maker/sdk';

export const tabMeta = {
  id: 'quest-ledger',
  label: 'Quest Ledger',
  description: 'Cross-file JRPG quest integrity, broken reward/enemy ref audit, and enemy XP/HP economy table.',
  mcp: {
    whenToUse: 'Use when auditing quest reward/enemy references, checking enemy XP/HP outliers, or reviewing Quest Ledger notes.',
    dataFiles: ['quests/quests.json', 'items/items.json', 'combat/enemies.json'],
    reviewKeys: 'Quest IDs (e.g. "q_lost_charter") stored under docs/review_ledger.json -> custom_reviews["quest-ledger"].',
    suggestedActions: ['linter'],
    llmGuidance: 'Ensure every quest reward_item_id exists in items/items.json and every target_enemy_id exists in combat/enemies.json. Flag enemies whose xp_per_hp exceeds 2.5x the roster median.',
  },
};

interface QuestRecord {
  id: string;
  title: string;
  giver: string;
  category: string;
  dialogue_file: string;
  required_flag: string;
  completion_flag: string;
  target_enemy_id: string;
  reward_item_id: string;
  reward_gold: number;
  reward_xp: number;
  summary: string;
}

interface ItemRecord {
  id: string;
  name: string;
  category: string;
  price: number;
}

interface EnemyRecord {
  id: string;
  name: string;
  tier: string;
  hp: number;
  atk: number;
  xp_reward: number;
  gold_reward: number;
}

export default function QuestLedgerTab(ctx: StudioTabContext) {
  const questsHook = useGameData<{ quests: QuestRecord[] }>('quests/quests.json');
  const itemsHook = useGameData<{ items: ItemRecord[] }>('items/items.json');
  const enemiesHook = useGameData<{ enemies: EnemyRecord[] }>('combat/enemies.json');
  const { getReview, setVerdict } = useCustomReview('quest-ledger', ctx.ledgerApi);

  const quests = questsHook.data?.quests || [];
  const items = itemsHook.data?.items || [];
  const enemies = enemiesHook.data?.enemies || [];

  const itemIds = useMemo(() => new Set(items.map((i) => i.id)), [items]);
  const enemyIds = useMemo(() => new Set(enemies.map((e) => e.id)), [enemies]);
  const [selectedId, setSelectedId] = useState<string>('');

  const auditedQuests = useMemo(
    () =>
      quests.map((q) => {
        const issues: string[] = [];
        if (!itemIds.has(q.reward_item_id)) issues.push(`Missing item "${q.reward_item_id}"`);
        if (!enemyIds.has(q.target_enemy_id)) issues.push(`Missing enemy "${q.target_enemy_id}"`);
        return { ...q, issues };
      }),
    [quests, itemIds, enemyIds]
  );

  const selected = useMemo(
    () => auditedQuests.find((q) => q.id === selectedId) || auditedQuests[0] || null,
    [auditedQuests, selectedId]
  );

  const enemyEconomy = useMemo(() => {
    const rows = enemies.map((e) => ({
      ...e,
      xpPerHp: Math.round((e.xp_reward / Math.max(1, e.hp)) * 100) / 100,
      goldPerHp: Math.round((e.gold_reward / Math.max(1, e.hp)) * 100) / 100,
    }));
    const sorted = [...rows].map((r) => r.xpPerHp).sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    return rows.map((r) => ({ ...r, outlier: median > 0 && r.xpPerHp > median * 2.5 }));
  }, [enemies]);

  if (questsHook.loading || itemsHook.loading || enemiesHook.loading) {
    return <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading JRPG quest & economy data…</div>;
  }

  const brokenCount = auditedQuests.filter((q) => q.issues.length > 0).length;
  const outlierCount = enemyEconomy.filter((e) => e.outlier).length;

  const left = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 12 }}>Quests ({auditedQuests.length})</strong>
        <span style={{ fontSize: 11, color: brokenCount > 0 ? 'var(--status-redo)' : 'var(--status-approve)' }}>
          {brokenCount > 0 ? `${brokenCount} broken ref` : 'All refs OK'}
        </span>
      </div>
      <div style={{ overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
        {auditedQuests.map((q) => {
          const rev = getReview(q.id);
          return (
            <button
              key={q.id}
              className={selected?.id === q.id ? 'active' : 'ghost'}
              onClick={() => setSelectedId(q.id)}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: 3,
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                textAlign: 'left',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>{q.title}</span>
                <span style={{ fontSize: 10, color: q.issues.length ? 'var(--status-redo)' : 'var(--text-muted)' }}>
                  {q.issues.length ? `${q.issues.length} err` : q.category}
                </span>
              </div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {q.giver} · {q.reward_gold}g / {q.reward_xp} XP{rev?.status ? ` · ${rev.status}` : ''}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const center = (
    <div style={{ padding: 18, overflowY: 'auto', height: '100%', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
        {[
          { label: 'Total Quests', value: String(auditedQuests.length), tone: 'var(--text-primary)' },
          { label: 'Broken Quest Refs', value: String(brokenCount), tone: brokenCount ? 'var(--status-redo)' : 'var(--status-approve)' },
          { label: 'Catalog Items', value: String(items.length), tone: 'var(--text-primary)' },
          { label: 'XP/HP Outliers', value: String(outlierCount), tone: outlierCount ? 'var(--status-edit)' : 'var(--status-approve)' },
        ].map((card) => (
          <div
            key={card.label}
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: '10px 12px',
            }}
          >
            <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)' }}>{card.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: card.tone, marginTop: 4 }}>{card.value}</div>
          </div>
        ))}
      </div>

      {selected && (
        <div
          style={{
            background: 'var(--surface-2)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            padding: 14,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>{selected.title}</h3>
            <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>{selected.id}</span>
          </div>
          <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--text-secondary)' }}>{selected.summary}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, fontSize: 12 }}>
            <div>Giver: <strong>{selected.giver}</strong></div>
            <div>Dialogue: <code>{selected.dialogue_file}</code></div>
            <div>Start Flag: <code>{selected.required_flag}</code></div>
            <div>Done Flag: <code>{selected.completion_flag}</code></div>
            <div>
              Reward Item:{' '}
              <code style={{ color: itemIds.has(selected.reward_item_id) ? 'var(--status-approve)' : 'var(--status-redo)' }}>
                {selected.reward_item_id}
              </code>
            </div>
            <div>
              Target Enemy:{' '}
              <code style={{ color: enemyIds.has(selected.target_enemy_id) ? 'var(--status-approve)' : 'var(--status-redo)' }}>
                {selected.target_enemy_id}
              </code>
            </div>
          </div>
          {selected.issues.length > 0 && (
            <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 6, background: 'rgba(239,68,68,0.12)', color: 'var(--status-redo)', fontSize: 12 }}>
              <strong>Integrity Audit:</strong> {selected.issues.join(' · ')}
            </div>
          )}
        </div>
      )}

      <div>
        <h4 style={{ margin: '0 0 8px', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)' }}>
          Enemy Economy Curve (XP/HP & Gold/HP)
        </h4>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-subtle)', textAlign: 'left', color: 'var(--text-muted)' }}>
              <th style={{ padding: '6px 8px' }}>Enemy</th>
              <th style={{ padding: '6px 8px' }}>Tier</th>
              <th style={{ padding: '6px 8px' }}>HP</th>
              <th style={{ padding: '6px 8px' }}>XP</th>
              <th style={{ padding: '6px 8px' }}>Gold</th>
              <th style={{ padding: '6px 8px' }}>XP / HP</th>
              <th style={{ padding: '6px 8px' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {enemyEconomy.map((e) => (
              <tr key={e.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                <td style={{ padding: '6px 8px', fontWeight: 600 }}>{e.name}</td>
                <td style={{ padding: '6px 8px', color: 'var(--text-muted)' }}>{e.tier}</td>
                <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)' }}>{e.hp}</td>
                <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)' }}>{e.xp_reward}</td>
                <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)' }}>{e.gold_reward}</td>
                <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)', color: e.outlier ? 'var(--status-edit)' : 'var(--text-primary)' }}>
                  {e.xpPerHp.toFixed(2)}
                </td>
                <td style={{ padding: '6px 8px', fontSize: 11, color: e.outlier ? 'var(--status-edit)' : 'var(--status-approve)' }}>
                  {e.outlier ? '⚠ XP Outlier' : 'Balanced'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  const right = selected ? (
    <VerdictPanel
      title={selected.title}
      subtitle={`${selected.giver} · ${selected.category}`}
      modality="tuning"
      status={getReview(selected.id).status}
      tags={getReview(selected.id).tags}
      note={getReview(selected.id).note}
      tagsOverride={['broken-ref', 'pacing', 'reward-tuning', 'dialogue-sync']}
      onChange={(patch) => void setVerdict(selected.id, patch)}
    />
  ) : null;

  return <SplitInspector left={left} center={center} right={right} />;
}
