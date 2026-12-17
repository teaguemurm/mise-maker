import { useCallback, useEffect, useMemo, useState } from 'react';
import { subscribeSse } from './sseHub.ts';
import {
  buildInboxBuckets,
  hasWholeCaptureTask,
  isArchivedCaptureRel,
  type InboxItem,
  type InboxSummary,
  type TabBadgeBreakdown,
} from '../shared/reviewQueue.ts';
import type {
  AgentFixMetadata,
  AssetItem,
  CaptureAnnotation,
  CaptureCropRect,
  FeedbackCommitRef,
  GeneralFeedbackNote,
  GeneralNoteScope,
  LevelPin,
  QueuePreferences,
  ReplaceAssetPayload,
  ReplaceAssetResponse,
  ReviewLedger,
  ReviewStatus,
  UndoReplaceAssetResponse,
} from '../shared/types.ts';

const EMPTY_LEDGER: ReviewLedger = {
  version: 1,
  updated_at: '',
  tool_feedback: '',
  general_feedback: '',
  general_notes: [],
  assets: {},
  animation_reviews: {},
  level_pins: [],
  level_entity_reviews: {},
  level_general_feedback: {},
  combat_reviews: {},
  capture_reviews: {},
  data_reviews: {},
  design_reviews: {},
  simulation_reviews: {},
  narrative_reviews: {},
  perf_reviews: {},
  custom_reviews: {},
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
    group?: string | null;
    winner_candidate?: string | null;
  }) => Promise<void>;
  manageAssetGroups: (
    payload:
      | { action: 'assign'; keys: string[]; group: string | null }
      | { action: 'rename'; fromGroup: string; toGroup: string }
      | { action: 'ungroup'; group: string }
  ) => Promise<void>;
  promoteAssetOption: (payload: {
    key?: string;
    candidateRel: string;
    targetRel: string;
    approve?: boolean;
    cleanupUnchosen?: boolean;
  }) => Promise<{
    ok: boolean;
    key: string;
    targetRel: string;
    candidateRel: string;
    approved: boolean;
    cleanedFiles: string[];
    provenanceUpdated: boolean;
  }>;
  replaceAssetFile: (payload: ReplaceAssetPayload) => Promise<ReplaceAssetResponse>;
  undoReplaceAssetFile: (backupId: string) => Promise<UndoReplaceAssetResponse>;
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
  setDataVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  setDesignVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  setSimulationVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  setNarrativeVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  renameNarrativeKey: (fromKey: string, toKey: string) => Promise<void>;
  setPerfVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  setCustomVerdict: (
    tabId: string,
    payload: {
      key: string;
      status?: ReviewStatus;
      tags?: string[];
      note?: string;
    }
  ) => Promise<void>;
  getCustomTabBadgeCount: (tabId: string) => number;
  getTabBadgeBreakdown: (tabId: string) => TabBadgeBreakdown;
  setLevelEntityVerdict: (payload: {
    key: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  setLevelGeneralFeedback: (levelId: string, text: string) => Promise<void>;
  setGeneralFeedback: (text: string) => Promise<void>;
  saveGeneralNote: (payload: {
    id?: string;
    scope?: GeneralNoteScope;
    level_id?: string;
    category?: string;
    note?: string;
    status?: GeneralFeedbackNote['status'];
    replyText?: string;
    commit?: FeedbackCommitRef | string | null;
  }) => Promise<GeneralFeedbackNote | null>;
  restoreGeneralNoteState: (payload: {
    id: string;
    snapshot: GeneralFeedbackNote;
  }) => Promise<GeneralFeedbackNote | null>;
  removeGeneralNote: (noteId: string) => Promise<void>;
  setQueuePreferences: (patch: Partial<QueuePreferences>) => Promise<QueuePreferences | null>;
  saveLevelPin: (pin: Partial<LevelPin> & { level: string; x: number; y: number }) => Promise<void>;
  removeLevelPin: (pinId: string) => Promise<void>;
  setCaptureVerdict: (payload: {
    rel: string;
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
  }) => Promise<void>;
  restoreCaptureState: (payload: {
    rel: string;
    annotationId?: string;
    whole?: {
      status: ReviewStatus;
      tags?: string[];
      note?: string;
      agent_fix?: AgentFixMetadata | null;
      previous_agent_fixes?: AgentFixMetadata[];
    };
    annotation?: Omit<Partial<CaptureAnnotation>, 'agent_fix'> & {
      status: 'open' | 'resolved';
      agent_fix?: AgentFixMetadata | null;
      previous_agent_fixes?: AgentFixMetadata[];
    };
  }) => Promise<void>;
  saveCaptureAnnotation: (payload: {
    rel: string;
    annotation: Partial<CaptureAnnotation> & { crop: CaptureCropRect };
    cropPngBase64?: string;
    clearAgentFix?: boolean;
  }) => Promise<CaptureAnnotation | null>;
  removeCaptureAnnotation: (rel: string, id: string) => Promise<void>;
  archiveCapture: (rel: string, archived?: boolean) => Promise<string | null>;
  setToolFeedback: (text: string) => Promise<void>;
  approveInboxItem: (item: InboxItem, opts?: { archive?: boolean }) => Promise<void>;
  reopenInboxItem: (item: InboxItem) => Promise<void>;
  dismissInboxItem: (item: InboxItem) => Promise<void>;
  buildReviewPromptMarkdown: () => string;
  inbox: InboxSummary;
  badges: {
    review: number;
    assets: number;
    tuning: number;
    design: number;
    simulations: number;
    narrative: number;
    sprites: number;
    levels: number;
    combat: number;
    captures: number;
    performance: number;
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
    const unsubscribe = subscribeSse('/api/ledger/events', (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string };
        if (msg.type === 'logs_updated') {
          window.dispatchEvent(new CustomEvent('mise:logs-updated', { detail: msg }));
        } else if (msg.type && msg.type !== 'connected' && msg.type !== 'project_switched') {
          void refresh();
        }
      } catch {
        // ignore keepalive
      }
    });
    const onFocus = () => {
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  const setAssetVerdict = useCallback(
    async (payload: {
      key: string;
      status?: ReviewStatus;
      tags?: string[];
      note?: string;
      target_tier?: string;
      group?: string | null;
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
                group:
                  payload.group !== undefined
                    ? payload.group?.trim() || null
                    : it.group,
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

  const manageAssetGroups = useCallback(
    async (
      payload:
        | { action: 'assign'; keys: string[]; group: string | null }
        | { action: 'rename'; fromGroup: string; toGroup: string }
        | { action: 'ungroup'; group: string }
    ) => {
      const resp = await fetch('/api/assets/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        throw new Error((await resp.text()) || `Group update failed (${resp.status})`);
      }
      const data = (await resp.json()) as { ledger?: ReviewLedger; items?: AssetItem[] };
      if (data.ledger) setLedger(data.ledger);
      if (data.items) setItems(data.items);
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

  const setDataVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/data', {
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

  const setDesignVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/design', {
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

  const setSimulationVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/simulation', {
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

  const setNarrativeVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/narrative', {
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

  const renameNarrativeKey = useCallback(async (fromKey: string, toKey: string) => {
    const resp = await fetch('/api/ledger/narrative/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromKey, toKey }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ledger: ReviewLedger };
      setLedger(data.ledger);
    }
  }, []);

  const setPerfVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/perf', {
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

  const setCustomVerdict = useCallback(
    async (
      tabId: string,
      payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }
    ) => {
      const resp = await fetch('/api/ledger/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabId, ...payload }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { ledger: ReviewLedger };
        setLedger(data.ledger);
      }
    },
    []
  );

  const getCustomTabBadgeCount = useCallback(
    (tabId: string): number => {
      const section = ledger.custom_reviews?.[tabId] || {};
      return Object.values(section).filter(
        (v) =>
          v.status === 'redo' ||
          v.status === 'edit' ||
          v.status === 're-review' ||
          (v.status !== 'approved' && v.status !== 'deferred' && v.note?.trim().length > 0)
      ).length;
    },
    [ledger.custom_reviews]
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

  const setCaptureVerdict = useCallback(
    async (payload: { rel: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      const resp = await fetch('/api/ledger/capture', {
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

  const restoreCaptureState = useCallback(
    async (payload: {
      rel: string;
      annotationId?: string;
      whole?: {
        status: ReviewStatus;
        tags?: string[];
        note?: string;
        agent_fix?: AgentFixMetadata | null;
        previous_agent_fixes?: AgentFixMetadata[];
      };
      annotation?: Omit<Partial<CaptureAnnotation>, 'agent_fix'> & {
        status: 'open' | 'resolved';
        agent_fix?: AgentFixMetadata | null;
        previous_agent_fixes?: AgentFixMetadata[];
      };
    }) => {
      const resp = await fetch('/api/ledger/capture/restore', {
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

  const saveCaptureAnnotation = useCallback(
    async (payload: {
      rel: string;
      annotation: Partial<CaptureAnnotation> & { crop: CaptureCropRect };
      cropPngBase64?: string;
      clearAgentFix?: boolean;
    }): Promise<CaptureAnnotation | null> => {
      const resp = await fetch('/api/ledger/capture/annotation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          ledger: ReviewLedger;
          annotation: CaptureAnnotation;
        };
        setLedger(data.ledger);
        return data.annotation;
      }
      return null;
    },
    []
  );

  const removeCaptureAnnotation = useCallback(async (rel: string, id: string) => {
    const resp = await fetch('/api/ledger/capture/annotation', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rel, id }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ledger: ReviewLedger };
      setLedger(data.ledger);
    }
  }, []);

  const archiveCapture = useCallback(async (rel: string, archived = true): Promise<string | null> => {
    const resp = await fetch('/api/captures/archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rel, archived }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { rel?: string; ledger?: ReviewLedger };
      if (data.ledger) setLedger(data.ledger);
      return data.rel ?? null;
    }
    return null;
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

  const saveGeneralNote = useCallback(
    async (payload: {
      id?: string;
      scope?: GeneralNoteScope;
      level_id?: string;
      category?: string;
      note?: string;
      status?: GeneralFeedbackNote['status'];
      replyText?: string;
      commit?: FeedbackCommitRef | string | null;
    }): Promise<GeneralFeedbackNote | null> => {
      const resp = await fetch('/api/ledger/general-note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { ledger: ReviewLedger; note: GeneralFeedbackNote };
        setLedger(data.ledger);
        return data.note;
      }
      return null;
    },
    []
  );

  const restoreGeneralNoteState = useCallback(
    async (payload: { id: string; snapshot: GeneralFeedbackNote }): Promise<GeneralFeedbackNote | null> => {
      const resp = await fetch('/api/ledger/general-note/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { ledger: ReviewLedger; note: GeneralFeedbackNote };
        setLedger(data.ledger);
        return data.note;
      }
      return null;
    },
    []
  );

  const removeGeneralNote = useCallback(async (noteId: string) => {
    const resp = await fetch(`/api/ledger/general-note/${encodeURIComponent(noteId)}`, {
      method: 'DELETE',
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ledger: ReviewLedger };
      setLedger(data.ledger);
    }
  }, []);

  const setQueuePreferences = useCallback(
    async (patch: Partial<QueuePreferences>): Promise<QueuePreferences | null> => {
      const resp = await fetch('/api/ledger/queue-preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          ledger: ReviewLedger;
          queue_preferences: QueuePreferences;
        };
        setLedger(data.ledger);
        return data.queue_preferences;
      }
      return null;
    },
    []
  );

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
      'Please process the following Mise Maker review queue (treat all notes as Feedback for Agent — never paste negative critique verbatim into generation prompts):',
      '',
    ];

    const queuedAssets = items.filter((i) => i.status === 'redo' || i.status === 'edit');
    if (queuedAssets.length > 0) {
      lines.push(`### Asset Review Queue (${queuedAssets.length} items)`);
      lines.push('| Asset | Modality | Status | Target Tier | Tags | Note |');
      lines.push('|---|---|---|---|---|---|');
      for (const it of queuedAssets) {
        const note = [
          it.group ? `[Group: ${it.group}]` : '',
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
      lines.push(`### Action & Feel Lab Feedback (${combatEntries.length} items)`);
      for (const [key, v] of combatEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    const dataEntries = Object.entries(ledger.data_reviews || {}).filter(
      ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
    );
    if (dataEntries.length > 0) {
      lines.push(`### Data & Tuning Feedback (${dataEntries.length} items)`);
      for (const [key, v] of dataEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    const designEntries = Object.entries(ledger.design_reviews || {}).filter(
      ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
    );
    if (designEntries.length > 0) {
      lines.push(`### Game Design Audit Changes (${designEntries.length} items — also sync \`docs/GAME_DESIGN.md\` where noted)`);
      for (const [key, v] of designEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    const simEntries = Object.entries(ledger.simulation_reviews || {}).filter(
      ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
    );
    if (simEntries.length > 0) {
      lines.push(`### Monte Carlo Simulation Feedback (${simEntries.length} items — inspect \`docs/simulations/\` & reproduce seeds)`);
      for (const [key, v] of simEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    const narrativeEntries = Object.entries(ledger.narrative_reviews || {}).filter(
      ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
    );
    if (narrativeEntries.length > 0) {
      lines.push(`### Narrative & Dialogue Feedback (${narrativeEntries.length} items)`);
      for (const [key, v] of narrativeEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    const perfEntries = Object.entries(ledger.perf_reviews || {}).filter(
      ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
    );
    if (perfEntries.length > 0) {
      lines.push(`### Performance Review Feedback (${perfEntries.length} items — inspect \`docs/perf/\` & asset budgets; verify improvements with a fresh snapshot)`);
      for (const [key, v] of perfEntries) {
        lines.push(`- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`);
      }
      lines.push('');
    }

    for (const [tabId, section] of Object.entries(ledger.custom_reviews || {})) {
      const customEntries = Object.entries(section || {}).filter(
        ([, v]) => v.status === 'redo' || v.status === 'edit' || v.note.trim().length > 0
      );
      if (customEntries.length > 0) {
        lines.push(`### Custom Tab Feedback: ${tabId} (${customEntries.length} items)`);
        for (const [key, v] of customEntries) {
          lines.push(
            `- \`${key}\` [**${v.status}**] ${v.tags.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`
          );
        }
        lines.push('');
      }
    }

    const captureEntries = Object.entries(ledger.capture_reviews || {}).filter(([rel, rev]) => {
      if (isArchivedCaptureRel(rel)) return false;
      const openAnns = (rev.annotations || []).filter(
        (a) => a.status === 'open' && !a.agent_fix?.summary
      );
      const wholeOpen = hasWholeCaptureTask(rev) && rev.status !== 're-review';
      return openAnns.length > 0 || wholeOpen;
    });
    if (captureEntries.length > 0) {
      lines.push(`### Playtest Screenshot & Crop Annotations (${captureEntries.length} captures)`);
      for (const [rel, rev] of captureEntries) {
        const openAnns = (rev.annotations || []).filter(
          (a) => a.status === 'open' && !a.agent_fix?.summary
        );
        const wholeOpen = hasWholeCaptureTask(rev) && rev.status !== 're-review';
        lines.push(`- **\`docs/captures/${rel}\`**${rev.tags?.length ? ` (${rev.tags.join(', ')})` : ''}`);
        if (wholeOpen) {
          const prevFix = rev.previous_agent_fixes?.[rev.previous_agent_fixes.length - 1];
          const prevRef = prevFix?.summary ? ` (previous agent attempt: ${prevFix.summary})` : '';
          lines.push(
            `  - **Whole screenshot** [**open**]: ${rev.note?.trim() || '(no comment)'}${prevRef}`
          );
        }
        for (const ann of openAnns) {
          const pct = `x=${Math.round(ann.crop.x * 100)}%, y=${Math.round(ann.crop.y * 100)}%, w=${Math.round(ann.crop.w * 100)}%, h=${Math.round(ann.crop.h * 100)}%`;
          const cropRef = ann.crop_image ? ` · crop image: \`docs/captures/${ann.crop_image}\`` : '';
          const worldRef = ann.world_pos ? ` · world \`(${ann.world_pos.x}, ${ann.world_pos.y})\`` : '';
          const entityRef = ann.nearby_entities?.length
            ? ` · nearby: ${ann.nearby_entities.join(', ')}`
            : '';
          const tagRef = ann.tags?.length ? ` (${ann.tags.join(', ')})` : '';
          const prevAnnFix = ann.previous_agent_fixes?.[ann.previous_agent_fixes.length - 1];
          const prevAnnRef = prevAnnFix?.summary ? ` · previous agent attempt: ${prevAnnFix.summary}` : '';
          lines.push(
            `  - **Crop ${ann.label}** [${ann.category}]${tagRef}: ${ann.note.trim() || '(no comment)'} — region \`${pct}\`${cropRef}${worldRef}${entityRef}${prevAnnRef}`
          );
        }
      }
      lines.push('');
    }

    const openGeneralNotes = (ledger.general_notes || []).filter(
      (n) => n && n.status === 'open' && !n.agent_fix?.summary
    );
    if (openGeneralNotes.length > 0 || ledger.general_feedback?.trim()) {
      lines.push(
        `### General Game Feedback${openGeneralNotes.length > 0 ? ` (${openGeneralNotes.length} notes)` : ''}`
      );
      for (const n of openGeneralNotes) {
        const scopeLabel = n.scope === 'level' && n.level_id ? ` · ${n.level_id}` : '';
        lines.push(`- \`${n.id}\` [**${n.category}${scopeLabel}**]: ${n.note.trim()}`);
        const prevFix = n.previous_agent_fixes?.[n.previous_agent_fixes.length - 1];
        if (prevFix?.summary) {
          lines.push(`  - Previous agent attempt: ${prevFix.summary}`);
        }
        for (const rep of n.replies || []) {
          if (rep.text?.trim()) {
            lines.push(`  - Follow-up (${rep.author}): ${rep.text.trim()}`);
          }
        }
      }
      if (ledger.general_feedback?.trim()) {
        lines.push(ledger.general_feedback.trim());
      }
      lines.push('');
    }

    if (ledger.tool_feedback.trim()) {
      lines.push('### Review Tool Feedback');
      lines.push(ledger.tool_feedback.trim());
      lines.push('');
    }

    if (lines.length <= 2) {
      if (ledger.queue_preferences?.playtest_after_fixes === true) {
        return [
          'All items in docs/review_ledger.json are clean — no open redo/edit items or spatial pins.',
          '',
          '### Post-Fix Verification Request',
          'Playtest after fixes is enabled: launch/verify the running build, check runtime/browser logs, and attach verification captures where visually relevant (if interactive playtest is unavailable in this environment, verify via smoke checks/logs and note what remains).',
        ].join('\n');
      }
      return 'All items in docs/review_ledger.json are clean — no open redo/edit items or spatial pins.';
    }

    if (ledger.queue_preferences?.playtest_after_fixes === true) {
      lines.push('### Post-Fix Verification Request');
      lines.push(
        'Before marking this batch ready to verify, launch and verify the running build (check runtime/browser logs and attach verification captures where visually relevant). If your environment cannot drive interactive playtesting, verify via smoke checks/logs and note what remains for manual playtest.'
      );
      lines.push('');
    }
    return lines.join('\n').trim();
  }, [items, ledger]);

  const approveInboxItem = useCallback(
    async (item: InboxItem, opts?: { archive?: boolean }) => {
      if (item.section === 'assets') {
        await setAssetVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'data_reviews') {
        await setDataVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'perf_reviews') {
        await setPerfVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'design_reviews') {
        await setDesignVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'simulation_reviews') {
        await setSimulationVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'narrative_reviews') {
        await setNarrativeVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'animation_reviews') {
        await setAnimationVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'level_entity_reviews') {
        await setLevelEntityVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'combat_reviews') {
        await setCombatVerdict({ key: item.key, status: 'approved' });
      } else if (item.section === 'custom_reviews' && item.customTabId) {
        await setCustomVerdict(item.customTabId, { key: item.key, status: 'approved' });
      } else if (item.section === 'capture_reviews') {
        await setCaptureVerdict({ rel: item.key, status: 'approved' });
        if (opts?.archive && !item.key.startsWith('_archive/')) {
          await archiveCapture(item.key, true);
        }
      } else if (item.section === 'capture_annotation' && item.captureRel && item.annotation) {
        await saveCaptureAnnotation({
          rel: item.captureRel,
          annotation: { ...item.annotation, status: 'resolved' },
        });
        if (opts?.archive && !item.captureRel.startsWith('_archive/')) {
          await archiveCapture(item.captureRel, true);
        }
      } else if (item.section === 'general_notes' && item.generalNote) {
        await saveGeneralNote({
          id: item.generalNote.id,
          status: 'approved',
        });
      } else if (item.section === 'level_pins' && item.pin) {
        await saveLevelPin({ ...item.pin, status: 'resolved' });
      }
    },
    [
      setAssetVerdict,
      setDataVerdict,
      setPerfVerdict,
      setDesignVerdict,
      setSimulationVerdict,
      setNarrativeVerdict,
      setAnimationVerdict,
      setLevelEntityVerdict,
      setCombatVerdict,
      setCustomVerdict,
      setCaptureVerdict,
      saveCaptureAnnotation,
      archiveCapture,
      saveGeneralNote,
      saveLevelPin,
    ]
  );

  const reopenInboxItem = useCallback(
    async (item: InboxItem) => {
      if (item.section === 'assets') {
        await setAssetVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'data_reviews') {
        await setDataVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'perf_reviews') {
        await setPerfVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'design_reviews') {
        await setDesignVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'simulation_reviews') {
        await setSimulationVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'narrative_reviews') {
        await setNarrativeVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'animation_reviews') {
        await setAnimationVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'level_entity_reviews') {
        await setLevelEntityVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'combat_reviews') {
        await setCombatVerdict({ key: item.key, status: 'edit' });
      } else if (item.section === 'custom_reviews' && item.customTabId) {
        await setCustomVerdict(item.customTabId, { key: item.key, status: 'edit' });
      } else if (item.section === 'capture_reviews') {
        await setCaptureVerdict({ rel: item.key, status: 'edit' });
      } else if (item.section === 'capture_annotation' && item.captureRel && item.annotation) {
        await saveCaptureAnnotation({
          rel: item.captureRel,
          annotation: { ...item.annotation, status: 'open' },
          clearAgentFix: true,
        });
      } else if (item.section === 'general_notes' && item.generalNote) {
        await saveGeneralNote({
          id: item.generalNote.id,
          status: 'open',
        });
      } else if (item.section === 'level_pins' && item.pin) {
        await saveLevelPin({ ...item.pin, status: 'open' });
      }
    },
    [
      setAssetVerdict,
      setDataVerdict,
      setPerfVerdict,
      setDesignVerdict,
      setSimulationVerdict,
      setNarrativeVerdict,
      setAnimationVerdict,
      setLevelEntityVerdict,
      setCombatVerdict,
      setCustomVerdict,
      setCaptureVerdict,
      saveCaptureAnnotation,
      saveGeneralNote,
      saveLevelPin,
    ]
  );

  const dismissInboxItem = useCallback(async (item: InboxItem) => {
    const resp = await fetch('/api/ledger/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        section: item.section,
        key: item.section === 'capture_annotation' ? item.captureRel || item.key : item.key,
        ...(item.section === 'capture_annotation' && item.annotation ? { annotationId: item.annotation.id } : {}),
        ...(item.customTabId ? { customTabId: item.customTabId } : {}),
      }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ledger: ReviewLedger };
      setLedger(data.ledger);
      if (item.section === 'assets') {
        setItems((prev) =>
          prev.map((it) =>
            it.key === item.key ? { ...it, status: 'unreviewed', note: '', tags: [] } : it
          )
        );
      }
    }
  }, []);

  const promoteAssetOption = useCallback(
    async (payload: {
      key?: string;
      candidateRel: string;
      targetRel: string;
      approve?: boolean;
      cleanupUnchosen?: boolean;
    }) => {
      const resp = await fetch('/api/assets/promote-option', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(text || `Promote failed (${resp.status})`);
      }
      const data = (await resp.json()) as {
        ok: boolean;
        key: string;
        targetRel: string;
        candidateRel: string;
        approved: boolean;
        cleanedFiles: string[];
        provenanceUpdated: boolean;
        ledger?: ReviewLedger;
        items?: AssetItem[];
      };
      if (data.ledger) setLedger(data.ledger);
      if (data.items) setItems(data.items);
      return {
        ok: Boolean(data.ok),
        key: data.key,
        targetRel: data.targetRel,
        candidateRel: data.candidateRel,
        approved: Boolean(data.approved),
        cleanedFiles: data.cleanedFiles || [],
        provenanceUpdated: Boolean(data.provenanceUpdated),
      };
    },
    []
  );

  const replaceAssetFile = useCallback(async (payload: ReplaceAssetPayload): Promise<ReplaceAssetResponse> => {
    const resp = await fetch('/api/assets/replace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const rawText = await resp.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      parsed = { error: rawText };
    }
    if (!resp.ok) {
      const err = new Error(
        typeof parsed.error === 'string' && parsed.error ? parsed.error : `Replace failed (${resp.status})`
      ) as Error & { status?: number; code?: string; details?: Record<string, unknown> };
      err.status = resp.status;
      if (typeof parsed.code === 'string') err.code = parsed.code;
      err.details = parsed;
      throw err;
    }
    const data = parsed as unknown as ReplaceAssetResponse;
    if (data.ok) {
      if (data.ledger) setLedger(data.ledger);
      if (data.items) setItems(data.items);
    }
    return data;
  }, []);

  const undoReplaceAssetFile = useCallback(async (backupId: string): Promise<UndoReplaceAssetResponse> => {
    const resp = await fetch('/api/assets/undo-replace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backupId }),
    });
    const rawText = await resp.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      parsed = { error: rawText };
    }
    if (!resp.ok) {
      throw new Error(
        typeof parsed.error === 'string' && parsed.error ? parsed.error : `Undo failed (${resp.status})`
      );
    }
    const data = parsed as unknown as UndoReplaceAssetResponse;
    if (data.ledger) setLedger(data.ledger);
    if (data.items) setItems(data.items);
    return data;
  }, []);

  const inbox = useMemo(() => buildInboxBuckets(ledger, items), [ledger, items]);

  const getTabBadgeBreakdown = useCallback(
    (tabId: string): TabBadgeBreakdown => {
      if (tabId === 'review') {
        return {
          reVerify: inbox.counts.reVerify,
          forAgent: inbox.counts.forAgent,
          total: inbox.counts.total,
        };
      }
      return inbox.byTab[tabId] || { reVerify: 0, forAgent: 0, total: 0 };
    },
    [inbox.byTab, inbox.counts]
  );

  const badges = useMemo(
    () => ({
      review: inbox.counts.total,
      assets: inbox.byTab.assets?.total ?? 0,
      tuning: inbox.byTab.tuning?.total ?? 0,
      design: inbox.byTab.design?.total ?? 0,
      simulations: inbox.byTab.simulations?.total ?? 0,
      narrative: inbox.byTab.narrative?.total ?? 0,
      sprites: inbox.byTab.sprites?.total ?? 0,
      levels: inbox.byTab.levels?.total ?? 0,
      combat: inbox.byTab.combat?.total ?? 0,
      captures: inbox.byTab.captures?.total ?? 0,
      performance: inbox.byTab.performance?.total ?? 0,
    }),
    [inbox.byTab]
  );

  return {
    ledger,
    items,
    loading,
    error,
    refresh,
    rescan,
    setAssetVerdict,
    manageAssetGroups,
    promoteAssetOption,
    replaceAssetFile,
    undoReplaceAssetFile,
    setAnimationVerdict,
    setCombatVerdict,
    setDataVerdict,
    setDesignVerdict,
    setSimulationVerdict,
    setNarrativeVerdict,
    renameNarrativeKey,
    setPerfVerdict,
    setCustomVerdict,
    getCustomTabBadgeCount,
    getTabBadgeBreakdown,
    setLevelEntityVerdict,
    setLevelGeneralFeedback,
    setGeneralFeedback,
    saveGeneralNote,
    restoreGeneralNoteState,
    removeGeneralNote,
    setQueuePreferences,
    saveLevelPin,
    removeLevelPin,
    setCaptureVerdict,
    restoreCaptureState,
    saveCaptureAnnotation,
    removeCaptureAnnotation,
    archiveCapture,
    setToolFeedback,
    approveInboxItem,
    reopenInboxItem,
    dismissInboxItem,
    buildReviewPromptMarkdown,
    inbox,
    badges,
  };
}
