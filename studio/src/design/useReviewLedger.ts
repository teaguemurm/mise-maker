import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AssetItem,
  LevelPin,
  ReviewLedger,
  ReviewStatus,
} from '../shared/types.ts';

const EMPTY_LEDGER: ReviewLedger = {
  version: 1,
  updated_at: '',
  tool_feedback: '',
  general_feedback: '',
  assets: {},
  animation_reviews: {},
  level_pins: [],
  level_entity_reviews: {},
  level_general_feedback: {},
  combat_reviews: {},
};

export interface ReviewLedgerApi {
  ledger: ReviewLedger;
  items: AssetItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  rescan: () => Promise<void>;
  setAssetVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
    target_tier?: string;
    winner_candidate?: string | null;
  }) => Promise<void>;
  setAnimationVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  setCombatVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  setLevelEntityVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  setLevelGeneralFeedback: (levelId: string, text: string) => Promise<void>;
  setGeneralFeedback: (text: string) => Promise<void>;
  saveLevelPin: (pin: Partial<LevelPin> & { level: string; x: number; y: number }) => Promise<void>;
  removeLevelPin: (pinId: string) => Promise<void>;
  setToolFeedback: (text: string) => Promise<void>;
  buildReviewPromptMarkdown: () => string;
  badges: {
    assets: number;
    sprites: number;
    levels: number;
    combat: number;
  };
}

export function useReviewLedger(): ReviewLedgerApi {
  const [ledger, setLedger] = useState<ReviewLedger>(EMPTY_LEDGER);
  const [items, setItems] = useState<AssetItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/ledger');
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as { ledger: ReviewLedger; items: AssetItem[] };
      setLedger(data.ledger);
      setItems(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const rescan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/ledger/rescan', { method: 'POST' });
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as { ledger: ReviewLedger; items: AssetItem[] };
      setLedger(data.ledger);
      setItems(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setAssetVerdict = useCallback(
    async (payload: {
      key: string;
      status?: ReviewStatus;
      tags?: string[];
      note?: string;
      target_tier?: string;
      winner_candidate?: string | null;
    }) => {
      // Optimistic local update
      setItems((prev) =>
        prev.map((it) =>
          it.key === payload.key
            ? {
                ...it,
                status: payload.status ?? it.status,
                tags: payload.tags ?? it.tags,
                note: payload.note ?? it.note,
                target_tier: payload.target_tier ?? it.target_tier,
                winner_candidate:
                  payload.winner_candidate !== undefined
                    ? payload.winner_candidate
                    : it.winner_candidate,
              }
            : it
        )
      );
      const resp = await fetch('/api/ledger/verdict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { ledger: ReviewLedger };
        setLedger(data.ledger);
      }
    },
    []
  );

  const setAnimationVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/animation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { ledger: ReviewLedger };
        setLedger(data.ledger);
      }
    },
    []
  );

  const setCombatVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/combat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { ledger: ReviewLedger };
        setLedger(data.ledger);
      }
    },
    []
  );

  const saveLevelPin = useCallback(
    async (pin: Partial<LevelPin> & { level: string; x: number; y: number }) => {
      const resp = await fetch('/api/ledger/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pin),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { ledger: ReviewLedger };
        setLedger(data.ledger);
      }
    },
    []
  );

  const removeLevelPin = useCallback(async (pinId: string) => {
    const resp = await fetch(`/api/ledger/pin/${encodeURIComponent(pinId)}`, {
      method: 'DELETE',
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ledger: ReviewLedger };
      setLedger(data.ledger);
    }
  }, []);

  const setLevelEntityVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/level-entity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { ledger: ReviewLedger };
        setLedger(data.ledger);
      }
    },
    []
  );

  const setLevelGeneralFeedback = useCallback(async (levelId: string, text: string) => {
    setLedger((prev) => ({
      ...prev,
      level_general_feedback: { ...prev.level_general_feedback, [levelId]: text },
    }));
    const resp = await fetch('/api/ledger/level-general', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ levelId, text }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ledger: ReviewLedger };
      setLedger(data.ledger);
    }
  }, []);

  const setGeneralFeedback = useCallback(async (text: string) => {
    setLedger((prev) => ({ ...prev, general_feedback: text }));
    const resp = await fetch('/api/ledger/general-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ general_feedback: text }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ledger: ReviewLedger };
      setLedger(data.ledger);
    }
  }, []);

  const setToolFeedback = useCallback(async (text: string) => {
    setLedger((prev) => ({ ...prev, tool_feedback: text }));
    const resp = await fetch('/api/ledger/tool-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool_feedback: text }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ledger: ReviewLedger };
      setLedger(data.ledger);
    }
  }, []);

  const buildReviewPromptMarkdown = useCallback(() => {
    const lines: string[] = [
      'Please process the following Director\'s Console review queue (treat all notes as Feedback for Agent — never paste negative critique verbatim into generation prompts):',
      '',
    ];

    const queuedAssets = items.filter((i) => i.status === 'redo' || i.status === 'edit');
    if (queuedAssets.length > 0) {
      lines.push(`### Asset Review Queue (${queuedAssets.length} items)`);
      lines.push('| Asset | Modality | Status | Target Tier | Tags | Note |');
      lines.push('|---|---|---|---|---|---|');
      for (const it of queuedAssets) {
        const note = [
          it.winner_candidate ? `[Winner: ${it.winner_candidate}]` : '',
          it.note || '—',
        ]
          .filter(Boolean)
          .join(' ')
          .replace(/\|/g, '\\|')
          .replace(/\n/g, ' ');
        lines.push(
          `| \`${it.key}\` | ${it.modality} | **${it.status}** | ${it.target_tier || '—'} | ${it.tags.join(', ') || '—'} | ${note} |`
        );
      }
      lines.push('');
    }

    const animEntries = Object.entries(ledger.animation_reviews || {}).filter(
      ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
    );
    if (animEntries.length > 0) {
      lines.push(`### Sprite & Animation Lab Feedback (${animEntries.length} items)`);
      for (const [key, v] of animEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    const openPins = (ledger.level_pins || []).filter((p) => p.status === 'open');
    if (openPins.length > 0) {
      lines.push(`### Level Blueprint Spatial Pins (${openPins.length} open)`);
      for (const p of openPins) {
        lines.push(
          `- **${p.level} / ${p.room_id}** at \`(${p.x}, ${p.y}, z=${p.elevation})\` [${p.category}]: ${p.note || '(no note)'}`
        );
      }
      lines.push('');
    }

    const entityEntries = Object.entries(ledger.level_entity_reviews || {}).filter(
      ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
    );
    if (entityEntries.length > 0) {
      lines.push(`### Level Entity Feedback (${entityEntries.length} items)`);
      for (const [key, v] of entityEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    const levelNotes = Object.entries(ledger.level_general_feedback || {}).filter(([, t]) => t.trim().length > 0);
    if (levelNotes.length > 0) {
      lines.push('### General Level Feedback');
      for (const [lvlId, text] of levelNotes) {
        lines.push(`- **${lvlId}:** ${text.trim()}`);
      }
      lines.push('');
    }

    const combatEntries = Object.entries(ledger.combat_reviews || {}).filter(
      ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
    );
    if (combatEntries.length > 0) {
      lines.push(`### Combat & Timing Lab Feedback (${combatEntries.length} items)`);
      for (const [key, v] of combatEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    if (ledger.general_feedback?.trim()) {
      lines.push('### General Game Feedback');
      lines.push(ledger.general_feedback.trim());
      lines.push('');
    }

    if (ledger.tool_feedback.trim()) {
      lines.push('### Review Tool Feedback');
      lines.push(ledger.tool_feedback.trim());
      lines.push('');
    }

    if (lines.length <= 2) {
      return 'All items in docs/review_ledger.json are clean — no open redo/edit items or spatial pins.';
    }
    return lines.join('\n').trim();
  }, [items, ledger]);

  const badges = useMemo(() => {
    const assets = items.filter(
      (i) => i.status === 'redo' || i.status === 'edit' || i.status === 're-review'
    ).length;
    const sprites = Object.values(ledger.animation_reviews || {}).filter(
      (v) => v.status === 'redo' || v.status === 'edit'
    ).length;
    const openPins = (ledger.level_pins || []).filter((p) => p.status === 'open').length;
    const entityQueued = Object.values(ledger.level_entity_reviews || {}).filter(
      (v) => v.status === 'redo' || v.status === 'edit'
    ).length;
    const levels = openPins + entityQueued;
    const combat = Object.values(ledger.combat_reviews || {}).filter(
      (v) => v.status === 'redo' || v.status === 'edit'
    ).length;
    return { assets, sprites, levels, combat };
  }, [items, ledger]);

  return {
    ledger,
    items,
    loading,
    error,
    refresh,
    rescan,
    setAssetVerdict,
    setAnimationVerdict,
    setCombatVerdict,
    setLevelEntityVerdict,
    setLevelGeneralFeedback,
    setGeneralFeedback,
    saveLevelPin,
    removeLevelPin,
    setToolFeedback,
    buildReviewPromptMarkdown,
    badges,
  };
}
