import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  FeedbackIntent,
  GeneralFeedbackNote,
  GeneralNoteScope,
  LevelPin,
  QueuePreferences,
  ReplaceAssetPayload,
  ReplaceAssetResponse,
  ReviewLedger,
  ReviewReply,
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
  batchSetAssetStatus: (keys: string[], status: ReviewStatus) => Promise<{ updatedKeys: string[] }>;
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
    intent?: FeedbackIntent;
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
    intent?: FeedbackIntent;
  }) => Promise<{ autoArchived: boolean; rel: string }>;
  restoreCaptureState: (payload: {
    rel: string;
    annotationId?: string;
    whole?: {
      status: ReviewStatus;
      tags?: string[];
      note?: string;
      intent?: FeedbackIntent;
      agent_fix?: AgentFixMetadata | null;
      previous_agent_fixes?: AgentFixMetadata[];
      replies?: ReviewReply[];
    };
    annotation?: Omit<Partial<CaptureAnnotation>, 'agent_fix'> & {
      status: 'open' | 'resolved';
      agent_fix?: AgentFixMetadata | null;
      previous_agent_fixes?: AgentFixMetadata[];
      replies?: ReviewReply[];
    };
  }) => Promise<void>;
  saveCaptureAnnotation: (payload: {
    rel: string;
    annotation: Partial<CaptureAnnotation> & { crop: CaptureCropRect };
    cropPngBase64?: string;
    overviewPngBase64?: string;
    clearAgentFix?: boolean;
  }) => Promise<{ annotation: CaptureAnnotation; autoArchived: boolean; rel: string } | null>;
  attachCaptureReference: (rel: string, annotationId: string, pngBase64: string) => Promise<string | null>;
  removeCaptureReference: (rel: string, annotationId: string, refRel: string) => Promise<void>;
  bulkCapturesAction: (payload: {
    action: 'resolve' | 'archive' | 'restore' | 'delete' | 'move_session';
    rels: string[];
    session?: string;
    force?: boolean;
  }) => Promise<{
    ok?: boolean;
    session?: string;
    skipped?: Array<{ rel: string; reason: string }>;
    moved?: Array<{ from: string; to: string }>;
    deleted?: string[];
  } | null>;
  removeCaptureAnnotation: (rel: string, id: string) => Promise<void>;
  archiveCapture: (rel: string, archived?: boolean) => Promise<string | null>;
  setToolFeedback: (text: string) => Promise<void>;
  approveInboxItem: (item: InboxItem) => Promise<{ autoArchived: boolean; archivedRel?: string }>;
  reopenInboxItem: (item: InboxItem) => Promise<void>;
  replyToInboxItem: (
    item: InboxItem,
    text: string,
    opts?: { reopen?: boolean; replyId?: string; at?: string; author?: 'human' | 'agent' }
  ) => Promise<{ reply: ReviewReply; previousStatus: string; hadAgentFix: boolean } | null>;
  deleteInboxItemReply: (
    item: InboxItem,
    replyId: string,
    opts?: { restoreReReview?: boolean; previousStatus?: string }
  ) => Promise<ReviewReply | null>;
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

export function useReviewLedger(projectMeta?: { title?: string; gameDir?: string }): ReviewLedgerApi {
  const projectTitleRef = useRef(projectMeta?.title || '');
  projectTitleRef.current = projectMeta?.title || '';
  const projectGameDirRef = useRef(projectMeta?.gameDir || '');
  projectGameDirRef.current = projectMeta?.gameDir || '';
  const [ledger, setLedger] = useState<ReviewLedger>(EMPTY_LEDGER);
  const [items, setItems] = useState<AssetItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const ledgerRef = useRef<ReviewLedger>(EMPTY_LEDGER);
  ledgerRef.current = ledger;
  const itemsRef = useRef<AssetItem[]>([]);
  itemsRef.current = items;
  const loadAbortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const postLedgerJson = useCallback(
    async <T extends { ledger?: ReviewLedger } = { ledger?: ReviewLedger }>(
      url: string,
      body?: unknown,
      method: 'POST' | 'DELETE' = 'POST'
    ): Promise<T | null> => {
      try {
        const init: RequestInit = { method };
        if (body !== undefined) {
          init.headers = { 'Content-Type': 'application/json' };
          init.body = JSON.stringify(body);
        }
        const resp = await fetch(url, init);
        if (!resp.ok) {
          const text = await resp.text().catch(() => resp.statusText);
          if (mountedRef.current) setError(text || `Ledger update failed (${resp.status})`);
          return null;
        }
        const data = (await resp.json()) as T;
        if (!mountedRef.current) return data;
        if (data.ledger) setLedger(data.ledger);
        setError(null);
        return data;
      } catch (err) {
        if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    []
  );

  const refresh = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/ledger', { signal: controller.signal });
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as { ledger: ReviewLedger; items: AssetItem[] };
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setLedger(data.ledger);
      setItems(data.items);
    } catch (err) {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  const rescan = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/ledger/rescan', { method: 'POST', signal: controller.signal });
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as { ledger: ReviewLedger; items: AssetItem[] };
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setLedger(data.ledger);
      setItems(data.items);
    } catch (err) {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribe = subscribeSse('/api/ledger/events', (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string };
        if (msg.type === 'logs_updated') {
          window.dispatchEvent(new CustomEvent('mise:logs-updated', { detail: msg }));
        } else if (
          msg.type &&
          msg.type !== 'connected' &&
          msg.type !== 'project_switched' &&
          msg.type !== 'project_queue_updated'
        ) {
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
      loadAbortRef.current?.abort();
      loadSeqRef.current += 1;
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
      const prevItem = itemsRef.current.find((it) => it.key === payload.key);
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
      const data = await postLedgerJson<{ ledger: ReviewLedger }>('/api/ledger/verdict', payload);
      if (!data && prevItem && mountedRef.current) {
        // Roll back only the failed key so concurrent updates to other assets remain intact.
        setItems((prev) => prev.map((it) => (it.key === payload.key ? prevItem : it)));
      }
    },
    [postLedgerJson]
  );

  const batchSetAssetStatus = useCallback(
    async (keys: string[], status: ReviewStatus): Promise<{ updatedKeys: string[] }> => {
      if (keys.length === 0) return { updatedKeys: [] };
      const keySet = new Set(keys);
      const prevByKey = new Map<string, AssetItem>();
      for (const it of itemsRef.current) {
        if (keySet.has(it.key)) prevByKey.set(it.key, it);
      }
      setItems((prev) =>
        prev.map((it) => (keySet.has(it.key) ? { ...it, status } : it))
      );
      const data = await postLedgerJson<{ ok: boolean; updatedKeys: string[]; ledger: ReviewLedger }>(
        '/api/ledger/assets/batch-status',
        { keys, status }
      );
      if (!data) {
        if (mountedRef.current) {
          setItems((prev) => prev.map((it) => prevByKey.get(it.key) ?? it));
        }
        return { updatedKeys: [] };
      }
      return { updatedKeys: data.updatedKeys || [] };
    },
    [postLedgerJson]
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
      await postLedgerJson('/api/ledger/animation', payload);
    },
    [postLedgerJson]
  );

  const setCombatVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      await postLedgerJson('/api/ledger/combat', payload);
    },
    [postLedgerJson]
  );

  const setDataVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      await postLedgerJson('/api/ledger/data', payload);
    },
    [postLedgerJson]
  );

  const setDesignVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      await postLedgerJson('/api/ledger/design', payload);
    },
    [postLedgerJson]
  );

  const setSimulationVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      await postLedgerJson('/api/ledger/simulation', payload);
    },
    [postLedgerJson]
  );

  const setNarrativeVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      await postLedgerJson('/api/ledger/narrative', payload);
    },
    [postLedgerJson]
  );

  const renameNarrativeKey = useCallback(
    async (fromKey: string, toKey: string) => {
      await postLedgerJson('/api/ledger/narrative/rename', { fromKey, toKey });
    },
    [postLedgerJson]
  );

  const setPerfVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      await postLedgerJson('/api/ledger/perf', payload);
    },
    [postLedgerJson]
  );

  const setCustomVerdict = useCallback(
    async (
      tabId: string,
      payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }
    ) => {
      await postLedgerJson('/api/ledger/custom', { tabId, ...payload });
    },
    [postLedgerJson]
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
      await postLedgerJson('/api/ledger/pin', pin);
    },
    [postLedgerJson]
  );

  const removeLevelPin = useCallback(
    async (pinId: string) => {
      await postLedgerJson(`/api/ledger/pin/${encodeURIComponent(pinId)}`, undefined, 'DELETE');
    },
    [postLedgerJson]
  );

  const setCaptureVerdict = useCallback(
    async (payload: {
      rel: string;
      status?: ReviewStatus;
      tags?: string[];
      note?: string;
      intent?: FeedbackIntent;
    }): Promise<{ autoArchived: boolean; rel: string }> => {
      const data = await postLedgerJson<{
        ledger: ReviewLedger;
        autoArchived?: boolean;
        rel?: string;
      }>('/api/ledger/capture', payload);
      return {
        autoArchived: Boolean(data?.autoArchived),
        rel: data?.rel || payload.rel,
      };
    },
    [postLedgerJson]
  );

  const restoreCaptureState = useCallback(
    async (payload: {
      rel: string;
      annotationId?: string;
      whole?: {
        status: ReviewStatus;
        tags?: string[];
        note?: string;
        intent?: FeedbackIntent;
        agent_fix?: AgentFixMetadata | null;
        previous_agent_fixes?: AgentFixMetadata[];
        replies?: ReviewReply[];
      };
      annotation?: Omit<Partial<CaptureAnnotation>, 'agent_fix'> & {
        status: 'open' | 'resolved';
        agent_fix?: AgentFixMetadata | null;
        previous_agent_fixes?: AgentFixMetadata[];
        replies?: ReviewReply[];
      };
    }) => {
      await postLedgerJson('/api/ledger/capture/restore', payload);
    },
    [postLedgerJson]
  );

  const saveCaptureAnnotation = useCallback(
    async (payload: {
      rel: string;
      annotation: Partial<CaptureAnnotation> & { crop: CaptureCropRect };
      cropPngBase64?: string;
      overviewPngBase64?: string;
      clearAgentFix?: boolean;
    }): Promise<{ annotation: CaptureAnnotation; autoArchived: boolean; rel: string } | null> => {
      const data = await postLedgerJson<{
        ledger: ReviewLedger;
        annotation: CaptureAnnotation;
        autoArchived?: boolean;
        rel?: string;
      }>('/api/ledger/capture/annotation', payload);
      if (!data?.annotation) return null;
      return {
        annotation: data.annotation,
        autoArchived: Boolean(data.autoArchived),
        rel: data.rel || payload.rel,
      };
    },
    [postLedgerJson]
  );

  const attachCaptureReference = useCallback(
    async (rel: string, annotationId: string, pngBase64: string): Promise<string | null> => {
      const data = await postLedgerJson<{ ok?: boolean; refRel?: string; ledger?: ReviewLedger }>(
        '/api/captures/reference',
        { rel, annotationId, pngBase64 }
      );
      return data?.refRel ?? null;
    },
    [postLedgerJson]
  );

  const removeCaptureReference = useCallback(
    async (rel: string, annotationId: string, refRel: string): Promise<void> => {
      await postLedgerJson('/api/captures/reference', { rel, annotationId, refRel }, 'DELETE');
    },
    [postLedgerJson]
  );

  const bulkCapturesAction = useCallback(
    async (payload: {
      action: 'resolve' | 'archive' | 'restore' | 'delete' | 'move_session';
      rels: string[];
      session?: string;
      force?: boolean;
    }): Promise<{ ok?: boolean; session?: string; skipped?: Array<{ rel: string; reason: string }>; moved?: Array<{ from: string; to: string }>; deleted?: string[] } | null> => {
      return await postLedgerJson<{
        ledger?: ReviewLedger;
        ok?: boolean;
        session?: string;
        skipped?: Array<{ rel: string; reason: string }>;
        moved?: Array<{ from: string; to: string }>;
        deleted?: string[];
      }>('/api/captures/bulk', payload);
    },
    [postLedgerJson]
  );

  const removeCaptureAnnotation = useCallback(
    async (rel: string, id: string) => {
      await postLedgerJson('/api/ledger/capture/annotation', { rel, id }, 'DELETE');
    },
    [postLedgerJson]
  );

  const archiveCapture = useCallback(
    async (rel: string, archived = true): Promise<string | null> => {
      const data = await postLedgerJson<{ rel?: string; ledger?: ReviewLedger }>(
        '/api/captures/archive',
        { rel, archived }
      );
      return data?.rel ?? null;
    },
    [postLedgerJson]
  );

  const setLevelEntityVerdict = useCallback(
    async (payload: { key: string; status?: ReviewStatus; tags?: string[]; note?: string }) => {
      await postLedgerJson('/api/ledger/level-entity', payload);
    },
    [postLedgerJson]
  );

  const setLevelGeneralFeedback = useCallback(
    async (levelId: string, text: string) => {
      const prevText = ledgerRef.current.level_general_feedback?.[levelId];
      setLedger((prev) => ({
        ...prev,
        level_general_feedback: { ...prev.level_general_feedback, [levelId]: text },
      }));
      const data = await postLedgerJson('/api/ledger/level-general', { levelId, text });
      if (!data) {
        setLedger((prev) => ({
          ...prev,
          level_general_feedback: { ...prev.level_general_feedback, [levelId]: prevText ?? '' },
        }));
      }
    },
    [postLedgerJson]
  );

  const setGeneralFeedback = useCallback(
    async (text: string) => {
      const prevText = ledgerRef.current.general_feedback;
      setLedger((prev) => ({ ...prev, general_feedback: text }));
      const data = await postLedgerJson('/api/ledger/general-feedback', { general_feedback: text });
      if (!data) {
        setLedger((prev) => ({ ...prev, general_feedback: prevText }));
      }
    },
    [postLedgerJson]
  );

  const saveGeneralNote = useCallback(
    async (payload: {
      id?: string;
      scope?: GeneralNoteScope;
      level_id?: string;
      category?: string;
      note?: string;
      intent?: FeedbackIntent;
      status?: GeneralFeedbackNote['status'];
      replyText?: string;
      commit?: FeedbackCommitRef | string | null;
    }): Promise<GeneralFeedbackNote | null> => {
      const data = await postLedgerJson<{ ledger: ReviewLedger; note: GeneralFeedbackNote }>(
        '/api/ledger/general-note',
        payload
      );
      return data?.note ?? null;
    },
    [postLedgerJson]
  );

  const restoreGeneralNoteState = useCallback(
    async (payload: { id: string; snapshot: GeneralFeedbackNote }): Promise<GeneralFeedbackNote | null> => {
      const data = await postLedgerJson<{ ledger: ReviewLedger; note: GeneralFeedbackNote }>(
        '/api/ledger/general-note/restore',
        payload
      );
      return data?.note ?? null;
    },
    [postLedgerJson]
  );

  const removeGeneralNote = useCallback(
    async (noteId: string) => {
      await postLedgerJson(`/api/ledger/general-note/${encodeURIComponent(noteId)}`, undefined, 'DELETE');
    },
    [postLedgerJson]
  );

  const setQueuePreferences = useCallback(
    async (patch: Partial<QueuePreferences>): Promise<QueuePreferences | null> => {
      const data = await postLedgerJson<{
        ledger: ReviewLedger;
        queue_preferences: QueuePreferences;
      }>('/api/ledger/queue-preferences', patch);
      return data?.queue_preferences ?? null;
    },
    [postLedgerJson]
  );

  const setToolFeedback = useCallback(
    async (text: string) => {
      const prevText = ledgerRef.current.tool_feedback;
      setLedger((prev) => ({ ...prev, tool_feedback: text }));
      const data = await postLedgerJson('/api/ledger/tool-feedback', { tool_feedback: text });
      if (!data) {
        setLedger((prev) => ({ ...prev, tool_feedback: prevText }));
      }
    },
    [postLedgerJson]
  );

  const buildReviewPromptMarkdown = useCallback(() => {
    const projectLabel = projectTitleRef.current.trim();
    const projectDir = projectGameDirRef.current.trim();
    const heading = projectLabel
      ? `Please process the following Mise Maker review queue for **${projectLabel}**${projectDir ? ` (\`${projectDir}\`)` : ''} (treat all notes as Feedback for Agent — never paste negative critique verbatim into generation prompts):`
      : 'Please process the following Mise Maker review queue (treat all notes as Feedback for Agent — never paste negative critique verbatim into generation prompts):';
    const openGeneralNotesForHeader = (ledger.general_notes || []).filter(
      (n) => n && n.status === 'open' && !n.agent_fix?.summary
    );
    const hasDiscussItems =
      openGeneralNotesForHeader.some((n) => n.intent === 'discuss') ||
      Object.entries(ledger.capture_reviews || {}).some(([rel, rev]) => {
        if (isArchivedCaptureRel(rel) || !rev) return false;
        const wholeOpen = hasWholeCaptureTask(rev) && rev.status !== 're-review';
        if (wholeOpen && rev.intent === 'discuss') return true;
        return (rev.annotations || []).some(
          (a) => a && a.status === 'open' && !a.agent_fix?.summary && a.intent === 'discuss'
        );
      });
    const lines: string[] = [
      heading,
      ...(hasDiscussItems
        ? [
            'Items marked **[Discuss first]** are for sparring BEFORE editing—do NOT modify files for them yet; investigate relevant context and propose 2–3 concrete options with tradeoffs first.',
          ]
        : []),
      '',
    ];

    const queuedAssets = items.filter((i) => i.status === 'redo' || i.status === 'edit');
    if (queuedAssets.length > 0) {
      lines.push(`### Asset Review Queue (${queuedAssets.length} items)`);
      lines.push('| Asset | Modality | Status | Target Tier | Tags | Note |');
      lines.push('|---|---|---|---|---|---|');
      for (const it of queuedAssets) {
        const rawEntry = ledger.assets?.[it.key] as Record<string, unknown> | undefined;
        const prevFixes = Array.isArray(rawEntry?.previous_agent_fixes)
          ? (rawEntry.previous_agent_fixes as AgentFixMetadata[])
          : [];
        const assetReplies = Array.isArray(rawEntry?.replies)
          ? (rawEntry.replies as ReviewReply[])
          : [];
        const lastPrev = prevFixes[prevFixes.length - 1];
        const note = [
          it.group ? `[Group: ${it.group}]` : '',
          it.winner_candidate ? `[Winner: ${it.winner_candidate}]` : '',
          it.note || '—',
          lastPrev?.summary ? `(previous agent attempt: ${lastPrev.summary})` : '',
          ...assetReplies
            .filter((r) => r?.text?.trim())
            .map((r) => `[Follow-up (${r.author}): ${r.text.trim()}]`),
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

    const isAgentSimpleEntry = (
      v: unknown
    ): v is {
      status: string;
      note?: string;
      tags?: string[];
      previous_agent_fixes?: AgentFixMetadata[];
      replies?: ReviewReply[];
    } => {
      if (!v || typeof v !== 'object') return false;
      const e = v as { status?: string; note?: string };
      if (e.status === 'approved' || e.status === 'deferred' || e.status === 're-review') return false;
      return e.status === 'redo' || e.status === 'edit' || Boolean(e.note?.trim());
    };
    const formatSimpleLine = (
      key: string,
      v: {
        status?: string;
        note?: string;
        tags?: string[];
        previous_agent_fixes?: AgentFixMetadata[];
        replies?: ReviewReply[];
      }
    ) => {
      const sub: string[] = [];
      const prevFix = v.previous_agent_fixes?.[v.previous_agent_fixes.length - 1];
      if (prevFix?.summary) sub.push(`  - Previous agent attempt: ${prevFix.summary}`);
      for (const rep of v.replies || []) {
        if (rep?.text?.trim()) sub.push(`  - Follow-up (${rep.author}): ${rep.text.trim()}`);
      }
      const head = `- \`${key}\` [**${v.status || 'unreviewed'}**] ${v.tags?.length ? `(${v.tags.join(', ')}) ` : ''}${v.note || ''}`;
      return sub.length > 0 ? [head, ...sub].join('\n') : head;
    };

    const animEntries = Object.entries(ledger.animation_reviews || {}).filter(([, v]) => isAgentSimpleEntry(v));
    if (animEntries.length > 0) {
      lines.push(`### Sprite & Animation Lab Feedback (${animEntries.length} items)`);
      for (const [key, v] of animEntries) lines.push(formatSimpleLine(key, v));
      lines.push('');
    }

    const openPins = (ledger.level_pins || []).filter((p) => p && p.status === 'open');
    if (openPins.length > 0) {
      lines.push(`### Level Blueprint Spatial Pins (${openPins.length} open)`);
      for (const p of openPins) {
        lines.push(
          `- **${p.level} / ${p.room_id}** at \`(${p.x}, ${p.y}, z=${p.elevation})\` [${p.category}]: ${p.note || '(no note)'}`
        );
        const prevFix = p.previous_agent_fixes?.[p.previous_agent_fixes.length - 1];
        if (prevFix?.summary) {
          lines.push(`  - Previous agent attempt: ${prevFix.summary}`);
        }
        for (const rep of p.replies || []) {
          if (rep?.text?.trim()) {
            lines.push(`  - Follow-up (${rep.author}): ${rep.text.trim()}`);
          }
        }
      }
      lines.push('');
    }

    const entityEntries = Object.entries(ledger.level_entity_reviews || {}).filter(([, v]) => isAgentSimpleEntry(v));
    if (entityEntries.length > 0) {
      lines.push(`### Level Entity Feedback (${entityEntries.length} items)`);
      for (const [key, v] of entityEntries) lines.push(formatSimpleLine(key, v));
      lines.push('');
    }

    const levelNotes = Object.entries(ledger.level_general_feedback || {}).filter(
      ([, t]) => typeof t === 'string' && t.trim().length > 0
    );
    if (levelNotes.length > 0) {
      lines.push('### General Level Feedback');
      for (const [lvlId, text] of levelNotes) {
        lines.push(`- **${lvlId}:** ${text.trim()}`);
      }
      lines.push('');
    }

    const combatEntries = Object.entries(ledger.combat_reviews || {}).filter(([, v]) => isAgentSimpleEntry(v));
    if (combatEntries.length > 0) {
      lines.push(`### Action & Feel Lab Feedback (${combatEntries.length} items)`);
      for (const [key, v] of combatEntries) lines.push(formatSimpleLine(key, v));
      lines.push('');
    }

    const dataEntries = Object.entries(ledger.data_reviews || {}).filter(([, v]) => isAgentSimpleEntry(v));
    if (dataEntries.length > 0) {
      lines.push(`### Data & Tuning Feedback (${dataEntries.length} items)`);
      for (const [key, v] of dataEntries) lines.push(formatSimpleLine(key, v));
      lines.push('');
    }

    const designEntries = Object.entries(ledger.design_reviews || {}).filter(([, v]) => isAgentSimpleEntry(v));
    if (designEntries.length > 0) {
      lines.push(`### Game Design Audit Changes (${designEntries.length} items — also sync \`docs/GAME_DESIGN.md\` where noted)`);
      for (const [key, v] of designEntries) lines.push(formatSimpleLine(key, v));
      lines.push('');
    }

    const simEntries = Object.entries(ledger.simulation_reviews || {}).filter(([, v]) => isAgentSimpleEntry(v));
    if (simEntries.length > 0) {
      lines.push(`### Monte Carlo Simulation Feedback (${simEntries.length} items — inspect \`docs/simulations/\` & reproduce seeds)`);
      for (const [key, v] of simEntries) lines.push(formatSimpleLine(key, v));
      lines.push('');
    }

    const narrativeEntries = Object.entries(ledger.narrative_reviews || {}).filter(([, v]) => isAgentSimpleEntry(v));
    if (narrativeEntries.length > 0) {
      lines.push(`### Narrative & Dialogue Feedback (${narrativeEntries.length} items)`);
      for (const [key, v] of narrativeEntries) lines.push(formatSimpleLine(key, v));
      lines.push('');
    }

    const perfEntries = Object.entries(ledger.perf_reviews || {}).filter(([, v]) => isAgentSimpleEntry(v));
    if (perfEntries.length > 0) {
      lines.push(`### Performance Review Feedback (${perfEntries.length} items — inspect \`docs/perf/\` & asset budgets; verify improvements with a fresh snapshot)`);
      for (const [key, v] of perfEntries) lines.push(formatSimpleLine(key, v));
      lines.push('');
    }

    for (const [tabId, section] of Object.entries(ledger.custom_reviews || {})) {
      const customEntries = Object.entries(section || {}).filter(([, v]) => isAgentSimpleEntry(v));
      if (customEntries.length > 0) {
        lines.push(`### Custom Tab Feedback: ${tabId} (${customEntries.length} items)`);
        for (const [key, v] of customEntries) lines.push(formatSimpleLine(key, v));
        lines.push('');
      }
    }

    const captureEntries = Object.entries(ledger.capture_reviews || {}).filter(([rel, rev]) => {
      if (isArchivedCaptureRel(rel) || !rev) return false;
      const openAnns = (rev.annotations || []).filter(
        (a) => a && a.status === 'open' && !a.agent_fix?.summary
      );
      const wholeOpen = hasWholeCaptureTask(rev) && rev.status !== 're-review';
      return openAnns.length > 0 || wholeOpen;
    });
    if (captureEntries.length > 0) {
      lines.push(`### Playtest Screenshot & Crop Annotations (${captureEntries.length} captures)`);
      for (const [rel, rev] of captureEntries) {
        const openAnns = (rev.annotations || []).filter(
          (a) => a && a.status === 'open' && !a.agent_fix?.summary
        );
        const wholeOpen = hasWholeCaptureTask(rev) && rev.status !== 're-review';
        lines.push(`- **\`docs/captures/${rel}\`**${rev.tags?.length ? ` (${rev.tags.join(', ')})` : ''}`);
        if (wholeOpen) {
          const prevFix = rev.previous_agent_fixes?.[rev.previous_agent_fixes.length - 1];
          const prevRef = prevFix?.summary ? ` (previous agent attempt: ${prevFix.summary})` : '';
          const discussTag = rev.intent === 'discuss' ? ' [Discuss first]' : '';
          lines.push(
            `  - **Whole screenshot** [**open**]${discussTag}: ${rev.note?.trim() || '(no comment)'}${prevRef}`
          );
          for (const rep of rev.replies || []) {
            if (rep?.text?.trim()) {
              lines.push(`    - Follow-up (${rep.author}): ${rep.text.trim()}`);
            }
          }
        }
        for (const ann of openAnns) {
          const pct = `x=${Math.round((ann.crop?.x ?? 0) * 100)}%, y=${Math.round((ann.crop?.y ?? 0) * 100)}%, w=${Math.round((ann.crop?.w ?? 0) * 100)}%, h=${Math.round((ann.crop?.h ?? 0) * 100)}%`;
          const cropRef = ann.crop_image ? ` · crop image: \`docs/captures/${ann.crop_image}\`` : '';
          const worldRef = ann.world_pos ? ` · world \`(${ann.world_pos.x}, ${ann.world_pos.y})\`` : '';
          const entityRef = ann.nearby_entities?.length
            ? ` · nearby: ${ann.nearby_entities.join(', ')}`
            : '';
          const tagRef = ann.tags?.length ? ` (${ann.tags.join(', ')})` : '';
          const prevAnnFix = ann.previous_agent_fixes?.[ann.previous_agent_fixes.length - 1];
          const prevAnnRef = prevAnnFix?.summary ? ` · previous agent attempt: ${prevAnnFix.summary}` : '';
          const annDiscussTag = ann.intent === 'discuss' ? ' [Discuss first]' : '';
          lines.push(
            `  - **Crop ${ann.label}** [${ann.category}]${annDiscussTag}${tagRef}: ${ann.note?.trim() || '(no comment)'} — region \`${pct}\`${cropRef}${worldRef}${entityRef}${prevAnnRef}`
          );
          for (const rep of ann.replies || []) {
            if (rep?.text?.trim()) {
              lines.push(`    - Follow-up (${rep.author}): ${rep.text.trim()}`);
            }
          }
        }
      }
      lines.push('');
    }

    const openGeneralNotes = (ledger.general_notes || []).filter(
      (n) => n && n.status === 'open' && !n.agent_fix?.summary
    );
    if (openGeneralNotes.length > 0 || ledger.general_feedback?.trim()) {
      const formatGeneralNote = (n: GeneralFeedbackNote, prefixDiscuss: boolean) => {
        const scopeLabel = n.scope === 'level' && n.level_id ? ` · ${n.level_id}` : '';
        const discussTag = prefixDiscuss ? ' [Discuss first]' : '';
        lines.push(`- \`${n.id}\` [**${n.category}${scopeLabel}**]${discussTag}: ${(n.note || '').trim()}`);
        const prevFix = n.previous_agent_fixes?.[n.previous_agent_fixes.length - 1];
        if (prevFix?.summary) {
          lines.push(`  - Previous agent attempt: ${prevFix.summary}`);
        }
        for (const rep of n.replies || []) {
          if (rep?.text?.trim()) {
            lines.push(`  - Follow-up (${rep.author}): ${rep.text.trim()}`);
          }
        }
      };

      const implementNotes = openGeneralNotes.filter((n) => n.intent !== 'discuss');
      const discussNotes = openGeneralNotes.filter((n) => n.intent === 'discuss');

      if (discussNotes.length === 0) {
        lines.push(
          `### General Game Feedback${openGeneralNotes.length > 0 ? ` (${openGeneralNotes.length} notes)` : ''}`
        );
        for (const n of openGeneralNotes) formatGeneralNote(n, false);
        if (ledger.general_feedback?.trim()) {
          lines.push(ledger.general_feedback.trim());
        }
        lines.push('');
      } else {
        if (implementNotes.length > 0 || ledger.general_feedback?.trim()) {
          lines.push(
            `### General Game Feedback — Implement${implementNotes.length > 0 ? ` (${implementNotes.length} notes)` : ''}`
          );
          for (const n of implementNotes) formatGeneralNote(n, false);
          if (ledger.general_feedback?.trim()) {
            lines.push(ledger.general_feedback.trim());
          }
          lines.push('');
        }
        lines.push(
          `### General Game Feedback — Discuss First (${discussNotes.length} notes — propose options & tradeoffs before editing)`
        );
        for (const n of discussNotes) formatGeneralNote(n, true);
        lines.push('');
      }
    }

    if (ledger.tool_feedback?.trim()) {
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
    async (item: InboxItem): Promise<{ autoArchived: boolean; archivedRel?: string }> => {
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
        const res = await setCaptureVerdict({ rel: item.key, status: 'approved' });
        return {
          autoArchived: res.autoArchived,
          ...(res.autoArchived ? { archivedRel: res.rel } : {}),
        };
      } else if (item.section === 'capture_annotation' && item.captureRel && item.annotation) {
        const res = await saveCaptureAnnotation({
          rel: item.captureRel,
          annotation: { ...item.annotation, status: 'resolved' },
        });
        return {
          autoArchived: Boolean(res?.autoArchived),
          ...(res?.autoArchived ? { archivedRel: res.rel } : {}),
        };
      } else if (item.section === 'general_notes' && item.generalNote) {
        await saveGeneralNote({
          id: item.generalNote.id,
          status: 'approved',
        });
      } else if (item.section === 'level_pins' && item.pin) {
        await saveLevelPin({ ...item.pin, status: 'resolved' });
      }
      return { autoArchived: false };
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

  const replyToInboxItem = useCallback(
    async (
      item: InboxItem,
      text: string,
      opts?: { reopen?: boolean; replyId?: string; at?: string; author?: 'human' | 'agent' }
    ): Promise<{ reply: ReviewReply; previousStatus: string; hadAgentFix: boolean } | null> => {
      try {
        const resp = await fetch('/api/ledger/reply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            section: item.section,
            key: item.section === 'capture_annotation' ? item.captureRel || item.key : item.key,
            ...(item.section === 'capture_annotation' && item.annotation
              ? { annotationId: item.annotation.id }
              : {}),
            ...(item.customTabId ? { customTabId: item.customTabId } : {}),
            text,
            reopen: Boolean(opts?.reopen),
            ...(opts?.replyId ? { replyId: opts.replyId } : {}),
            ...(opts?.at ? { at: opts.at } : {}),
            ...(opts?.author ? { author: opts.author } : {}),
          }),
        });
        if (!resp.ok) {
          const errText = await resp.text().catch(() => resp.statusText);
          if (mountedRef.current) setError(errText || `Reply failed (${resp.status})`);
          return null;
        }
        const data = (await resp.json()) as {
          ledger: ReviewLedger;
          reply: ReviewReply;
          previousStatus: string;
          hadAgentFix: boolean;
        };
        if (!mountedRef.current) return null;
        setLedger(data.ledger);
        if (item.section === 'assets') {
          const updatedRaw = data.ledger.assets?.[item.key] as Record<string, unknown> | undefined;
          setItems((prev) =>
            prev.map((it) =>
              it.key === item.key
                ? {
                    ...it,
                    status: (updatedRaw?.status as ReviewStatus) || (opts?.reopen ? 'edit' : it.status),
                    replies: Array.isArray(updatedRaw?.replies) ? (updatedRaw.replies as ReviewReply[]) : it.replies,
                    updated_at: typeof updatedRaw?.updated_at === 'string' ? updatedRaw.updated_at : it.updated_at,
                  }
                : it
            )
          );
        }
        return {
          reply: data.reply,
          previousStatus: data.previousStatus,
          hadAgentFix: data.hadAgentFix,
        };
      } catch (err) {
        if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    []
  );

  const deleteInboxItemReply = useCallback(
    async (
      item: InboxItem,
      replyId: string,
      opts?: { restoreReReview?: boolean; previousStatus?: string }
    ): Promise<ReviewReply | null> => {
      try {
        const resp = await fetch('/api/ledger/reply/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            section: item.section,
            key: item.section === 'capture_annotation' ? item.captureRel || item.key : item.key,
            replyId,
            ...(item.section === 'capture_annotation' && item.annotation
              ? { annotationId: item.annotation.id }
              : {}),
            ...(item.customTabId ? { customTabId: item.customTabId } : {}),
            ...(opts?.restoreReReview ? { restoreReReview: true } : {}),
            ...(opts?.previousStatus ? { previousStatus: opts.previousStatus } : {}),
          }),
        });
        if (!resp.ok) {
          const errText = await resp.text().catch(() => resp.statusText);
          if (mountedRef.current) setError(errText || `Delete comment failed (${resp.status})`);
          return null;
        }
        const data = (await resp.json()) as {
          ledger: ReviewLedger;
          removedReply: ReviewReply | null;
        };
        if (!mountedRef.current) return null;
        setLedger(data.ledger);
        if (item.section === 'assets') {
          const updatedRaw = data.ledger.assets?.[item.key] as Record<string, unknown> | undefined;
          setItems((prev) =>
            prev.map((it) =>
              it.key === item.key
                ? {
                    ...it,
                    status: (updatedRaw?.status as ReviewStatus) || it.status,
                    replies: Array.isArray(updatedRaw?.replies) ? (updatedRaw.replies as ReviewReply[]) : undefined,
                    updated_at: typeof updatedRaw?.updated_at === 'string' ? updatedRaw.updated_at : it.updated_at,
                  }
                : it
            )
          );
        }
        return data.removedReply;
      } catch (err) {
        if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    []
  );

  const dismissInboxItem = useCallback(async (item: InboxItem) => {
    try {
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
      if (!resp.ok) {
        const text = await resp.text().catch(() => resp.statusText);
        if (mountedRef.current) setError(text || `Dismiss failed (${resp.status})`);
        return;
      }
      const data = (await resp.json()) as { ledger: ReviewLedger };
      if (!mountedRef.current) return;
      setLedger(data.ledger);
      if (item.section === 'assets') {
        setItems((prev) =>
          prev.map((it) =>
            it.key === item.key ? { ...it, status: 'unreviewed', note: '', tags: [] } : it
          )
        );
      }
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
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
    [inbox.byTab, inbox.counts.total]
  );

  return useMemo(
    () => ({
      ledger,
      items,
      loading,
      error,
      refresh,
      rescan,
      setAssetVerdict,
      batchSetAssetStatus,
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
      attachCaptureReference,
      removeCaptureReference,
      bulkCapturesAction,
      removeCaptureAnnotation,
      archiveCapture,
      setToolFeedback,
      approveInboxItem,
      reopenInboxItem,
      replyToInboxItem,
      deleteInboxItemReply,
      dismissInboxItem,
      buildReviewPromptMarkdown,
      inbox,
      badges,
    }),
    [
      ledger,
      items,
      loading,
      error,
      refresh,
      rescan,
      setAssetVerdict,
      batchSetAssetStatus,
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
      attachCaptureReference,
      removeCaptureReference,
      bulkCapturesAction,
      removeCaptureAnnotation,
      archiveCapture,
      setToolFeedback,
      approveInboxItem,
      reopenInboxItem,
      replyToInboxItem,
      deleteInboxItemReply,
      dismissInboxItem,
      buildReviewPromptMarkdown,
      inbox,
      badges,
    ]
  );
}
