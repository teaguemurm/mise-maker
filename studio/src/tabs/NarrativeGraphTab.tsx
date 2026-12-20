import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { subscribeSse } from '../design/sseHub.ts';
import { ExternalEditBanner, useExternalFileGuard } from '../design/useExternalFileGuard.tsx';
import { buildLabSetupBundle, copyPromptText } from '../shared/labSetupPrompts.ts';
import { saveStructuredDataFile } from '../shared/liveSceneSync.ts';
import {
  addNarrativeChoice,
  addNarrativeNode,
  computeAutoNarrativeLayout,
  connectNarrativePin,
  deleteNarrativeChoice,
  deleteNarrativeNode,
  disconnectNarrativeNodeLinks,
  duplicateNarrativeNode,
  evaluateCondition,
  extractNarrativeGraph,
  insertNarrativeNodeOnEdge,
  NARRATIVE_COL_STEP,
  type NarrativeChoice,
  type NarrativeEdge,
  type NarrativeGraph,
  type NarrativeNode,
  type NarrativePinRef,
  type NarrativePoint,
  reconcileNarrativeLayout,
  reorderNarrativeChoice,
  setNarrativeStart,
  updateNarrativeChoice,
  updateNarrativeNode,
} from '../shared/narrativeGraph.ts';
import {
  createUndoState,
  pushUndoState,
  redoStep,
  type UndoState,
  undoStep,
} from '../shared/sceneModel.ts';
import type { ReviewStatus, TuningFileDocument, TuningFileSummary } from '../shared/types.ts';
import { NarrativeGraphCanvas, type NodeSpawnKind } from './NarrativeGraphCanvas.tsx';
import { NarrativeNodeInspector } from './NarrativeNodeInspector.tsx';
import type { StudioTabContext } from './registry.ts';

interface NarrativeFileEntry {
  rel: string;
  doc: TuningFileDocument;
  graph: NarrativeGraph;
}

interface NarrativeDraftSnapshot {
  rawDoc: unknown;
  positions: Record<string, NarrativePoint>;
}

type ViewMode = 'graph' | 'play' | 'raw';

async function readResponseError(resp: Response): Promise<string> {
  const fallback = `HTTP ${resp.status}${resp.statusText ? ` ${resp.statusText}` : ''}`;
  try {
    const body = (await resp.json()) as { error?: unknown; message?: unknown };
    const msg =
      typeof body?.error === 'string' && body.error.trim()
        ? body.error.trim()
        : typeof body?.message === 'string' && body.message.trim()
          ? body.message.trim()
          : '';
    return msg ? `${fallback}: ${msg}` : fallback;
  } catch {
    return fallback;
  }
}

export const NarrativeGraphTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  toolRoot,
  onSelectTab,
}) => {
  const [files, setFiles] = useState<NarrativeFileEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadHint, setLoadHint] = useState<string | undefined>(undefined);
  const [selectedRel, setSelectedRel] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('graph');
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [selectedEdge, setSelectedEdge] = useState<NarrativeEdge | null>(null);
  const [nodeSearch, setNodeSearch] = useState('');
  const [backdrop, setBackdrop] = useState<StageBackdrop>('dark');
  const [focusSignal, setFocusSignal] = useState<{ seq: number; choiceIndex: number | null }>({
    seq: 0,
    choiceIndex: null,
  });
  const ctxMenu = useContextMenu();

  // Draft + Undo/Redo state for active file
  const [undo, setUndo] = useState<UndoState<NarrativeDraftSnapshot> | null>(null);
  const [savedRawJson, setSavedRawJson] = useState('');
  const [autoPlacedIds, setAutoPlacedIds] = useState<string[]>([]);

  // Raw data editor state
  const [rawTextDraft, setRawTextDraft] = useState('');
  const [rawParseError, setRawParseError] = useState<string | null>(null);
  const rawEditingRef = useRef(false);

  // Interactive playthrough state
  const [playNodeId, setPlayNodeId] = useState('');
  const [playTrail, setPlayTrail] = useState<string[]>([]);
  const [simFlags, setSimFlags] = useState<Record<string, boolean>>({});

  // Save & feedback status
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const layoutSaveTimerRef = useRef<number | null>(null);
  const pendingLayoutSaveRef = useRef<(() => void) | null>(null);
  const draftLoadAbortRef = useRef<AbortController | null>(null);
  const isDirtyRef = useRef(false);

  const setupBundle = useMemo(
    () => buildLabSetupBundle('narrative', config, toolRoot),
    [config, toolRoot]
  );

  const persistLayoutNow = useCallback(
    async (rel: string, positions: Record<string, NarrativePoint>, validNodeIds: string[]) => {
      if (!rel) return;
      try {
        await fetch('/api/narrative/layout', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: rel, nodes: positions, validNodeIds }),
        });
      } catch {
        // Non-fatal if sidecar is offline
      }
    },
    []
  );

  const scheduleLayoutPersist = useCallback(
    (rel: string, positions: Record<string, NarrativePoint>, validNodeIds: string[]) => {
      if (layoutSaveTimerRef.current !== null) {
        window.clearTimeout(layoutSaveTimerRef.current);
      }
      const flush = () => {
        void persistLayoutNow(rel, positions, validNodeIds);
      };
      pendingLayoutSaveRef.current = flush;
      layoutSaveTimerRef.current = window.setTimeout(() => {
        layoutSaveTimerRef.current = null;
        pendingLayoutSaveRef.current = null;
        flush();
      }, 350);
    },
    [persistLayoutNow]
  );

  useEffect(() => {
    return () => {
      loadAbortRef.current?.abort();
      draftLoadAbortRef.current?.abort();
      if (layoutSaveTimerRef.current !== null) {
        window.clearTimeout(layoutSaveTimerRef.current);
        layoutSaveTimerRef.current = null;
      }
      if (pendingLayoutSaveRef.current) {
        const fn = pendingLayoutSaveRef.current;
        pendingLayoutSaveRef.current = null;
        fn();
      }
    };
  }, []);

  const loadAbortRef = useRef<AbortController | null>(null);

  const loadFileIntoDraft = useCallback(
    async (entry: NarrativeFileEntry, preserveSelection = false, signal?: AbortSignal) => {
      let savedNodes: Record<string, NarrativePoint> = {};
      try {
        const resp = await fetch(`/api/narrative/layout?path=${encodeURIComponent(entry.rel)}`, { signal });
        if (signal?.aborted) return;
        if (resp.ok) {
          const json = (await resp.json()) as { nodes?: Record<string, NarrativePoint> };
          if (signal?.aborted) return;
          if (json.nodes && typeof json.nodes === 'object') {
            savedNodes = json.nodes;
          }
        }
      } catch {
        if (signal?.aborted) return;
        // fall back to pure auto-layout
      }
      if (signal?.aborted) return;

      const reconciled = reconcileNarrativeLayout(entry.graph, savedNodes);
      const initialRaw = structuredClone(entry.doc.data);
      setUndo(createUndoState<NarrativeDraftSnapshot>({ rawDoc: initialRaw, positions: reconciled.positions }));
      setSavedRawJson(JSON.stringify(initialRaw));
      setAutoPlacedIds(reconciled.autoPlacedIds);
      setRawTextDraft(JSON.stringify(initialRaw, null, 2) + '\n');
      setRawParseError(null);
      setSelectedEdge(null);
      setSaveMsg('');

      if (!preserveSelection) {
        setSelectedNodeId(entry.graph.startId);
        setPlayNodeId(entry.graph.startId);
        setPlayTrail([entry.graph.startId]);
        setSimFlags({});
      } else {
        const validIds = new Set(entry.graph.nodes.map((n) => n.id));
        setSelectedNodeId((prev) => (prev && validIds.has(prev) ? prev : entry.graph.startId));
        setPlayNodeId((prev) => (prev && validIds.has(prev) ? prev : entry.graph.startId));
      }

      // Lazily prune deleted node keys from sidecar layout if any were present
      if (reconciled.staleIds.length > 0 && Object.keys(savedNodes).length > 0) {
        void persistLayoutNow(
          entry.rel,
          reconciled.positions,
          entry.graph.nodes.map((n) => n.id)
        );
      }
    },
    [persistLayoutNow]
  );

  const loadFiles = useCallback(
    async (opts?: { preserveSelection?: boolean }) => {
      loadAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const { signal } = controller;
      setLoadError(null);
      setLoadHint(undefined);
      try {
        const resp = await fetch('/api/data/all', { signal });
        if (signal.aborted) return;
        if (!resp.ok) {
          const detail = await readResponseError(resp);
          if (signal.aborted) return;
          setLoadError(`Failed to list project data files (${detail}).`);
          return;
        }
        const json = (await resp.json()) as { files?: TuningFileSummary[] };
        if (signal.aborted) return;
        const all = json.files || [];
        const prioritized = [...all].sort((a, b) => {
          const score = (rel: string) =>
            /(dialogue|narrative|quest|story|event)/i.test(rel) ? 0 : 1;
          return score(a.rel) - score(b.rel) || a.rel.localeCompare(b.rel);
        });

        const found: NarrativeFileEntry[] = [];
        const failedFiles: Array<{ rel: string; reason: string }> = [];
        const rawNarrativeWarnings: string[] = [];
        const batch = prioritized.slice(0, 40);
        const slots: Array<NarrativeFileEntry | null> = new Array(batch.length).fill(null);
        let nextIdx = 0;
        const CONCURRENCY = 6;
        await Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, batch.length) }, async () => {
            while (nextIdx < batch.length && !signal.aborted) {
              const i = nextIdx++;
              const f = batch[i];
              try {
                const r = await fetch(`/api/data/file?path=${encodeURIComponent(f.rel)}`, { signal });
                if (signal.aborted) return;
                if (!r.ok) {
                  const reason = await readResponseError(r);
                  if (signal.aborted) return;
                  failedFiles.push({ rel: f.rel, reason });
                  continue;
                }
                const doc = (await r.json()) as TuningFileDocument;
                if (signal.aborted) return;
                if (doc.mode !== 'structured') {
                  if (doc.warning && /(dialogue|narrative|quest|story|event)/i.test(f.rel)) {
                    rawNarrativeWarnings.push(`${f.rel}: ${doc.warning}`);
                  }
                  continue;
                }
                const graph = extractNarrativeGraph(f.rel, doc.data);
                if (graph) slots[i] = { rel: f.rel, doc, graph };
              } catch (err) {
                if (signal.aborted) return;
                failedFiles.push({
                  rel: f.rel,
                  reason: err instanceof Error ? err.message : String(err),
                });
              }
            }
          })
        );
        for (const item of slots) {
          if (item) found.push(item);
        }
        if (signal.aborted) return;

        if (found.length === 0) {
          if (failedFiles.length > 0) {
            setLoadError(
              `Failed to read ${failedFiles.length} data file(s) (e.g. ${failedFiles[0].rel}: ${failedFiles[0].reason}).`
            );
          } else if (rawNarrativeWarnings.length > 0) {
            setLoadHint(rawNarrativeWarnings[0]);
          }
        }

        setFiles(found);
        const nextRel =
          selectedRel && found.some((e) => e.rel === selectedRel)
            ? selectedRel
            : found[0]?.rel || '';
        setSelectedRel(nextRel);
        const targetEntry = found.find((e) => e.rel === nextRel) || found[0] || null;
        if (targetEntry) {
          await loadFileIntoDraft(targetEntry, Boolean(opts?.preserveSelection), signal);
        }
      } catch (err) {
        if (signal.aborted) return;
        setLoadError(
          `Failed to load narrative files (${err instanceof Error ? err.message : String(err)}).`
        );
      } finally {
        if (!signal.aborted) setLoaded(true);
      }
    },
    [selectedRel, loadFileIntoDraft]
  );

  useEffect(() => {
    void loadFiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeFile = useMemo(
    () => files.find((f) => f.rel === selectedRel) || files[0] || null,
    [files, selectedRel]
  );

  const handleSelectFile = useCallback(
    (entry: NarrativeFileEntry) => {
      if (entry.rel === selectedRel) return;
      if (layoutSaveTimerRef.current !== null) {
        window.clearTimeout(layoutSaveTimerRef.current);
        layoutSaveTimerRef.current = null;
      }
      if (pendingLayoutSaveRef.current) {
        const fn = pendingLayoutSaveRef.current;
        pendingLayoutSaveRef.current = null;
        fn();
      }
      draftLoadAbortRef.current?.abort();
      const controller = new AbortController();
      draftLoadAbortRef.current = controller;
      setSelectedRel(entry.rel);
      void loadFileIntoDraft(entry, false, controller.signal);
    },
    [selectedRel, loadFileIntoDraft]
  );

  const draft = undo?.present || null;

  // Live parsed graph from current in-memory draft (always reflects unsaved edits!)
  const graph = useMemo(() => {
    if (!activeFile) return null;
    if (!draft) return activeFile.graph;
    return extractNarrativeGraph(activeFile.rel, draft.rawDoc) || activeFile.graph;
  }, [activeFile, draft]);

  const positions = useMemo(() => {
    if (!graph) return {};
    if (!draft) return computeAutoNarrativeLayout(graph);
    return draft.positions;
  }, [graph, draft]);

  const isDirty = useMemo(() => {
    if (!draft) return false;
    return JSON.stringify(draft.rawDoc) !== savedRawJson;
  }, [draft, savedRawJson]);
  isDirtyRef.current = isDirty;

  const externalGuard = useExternalFileGuard({
    fileRel: activeFile?.rel || null,
    isDirty,
    onReload: () => loadFiles({ preserveSelection: true }),
  });

  // Keep Raw Data textarea synced when changes come from Graph / Inspector / Undo / Redo
  useEffect(() => {
    if (!draft || rawEditingRef.current) return;
    setRawTextDraft(JSON.stringify(draft.rawDoc, null, 2) + '\n');
    setRawParseError(null);
  }, [draft?.rawDoc]);

  // Listen for external / LLM data_saved SSE events when draft is clean
  useEffect(() => {
    if (!activeFile) return;
    const rel = activeFile.rel;
    return subscribeSse('/api/scene/events', (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string; path?: string };
        if (msg.type === 'data_saved' && msg.path === rel && !isDirtyRef.current) {
          void loadFiles({ preserveSelection: true });
        }
      } catch {
        // ignore
      }
    });
  }, [activeFile?.rel, loadFiles]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, NarrativeNode>();
    for (const n of graph?.nodes || []) m.set(n.id, n);
    return m;
  }, [graph]);

  const selectedNode = nodeMap.get(selectedNodeId) || graph?.nodes[0] || null;
  const playNode = nodeMap.get(playNodeId) || graph?.nodes[0] || null;

  const issuesByNode = useMemo(() => {
    const map = new Map<string, NarrativeGraph['issues']>();
    for (const iss of graph?.issues || []) {
      if (!map.has(iss.nodeId)) map.set(iss.nodeId, []);
      map.get(iss.nodeId)!.push(iss);
    }
    return map;
  }, [graph]);

  const reviewStatusByNode = useMemo(() => {
    const m = new Map<string, ReviewStatus>();
    if (!activeFile || !graph) return m;
    for (const n of graph.nodes) {
      const entry = ledgerApi.ledger.narrative_reviews?.[`${activeFile.rel}::${n.id}`];
      if (entry?.status) m.set(n.id, entry.status);
    }
    return m;
  }, [activeFile, graph, ledgerApi.ledger.narrative_reviews]);

  const commitDraft = useCallback(
    (
      nextRawDoc: unknown,
      nextPositions?: Record<string, NarrativePoint>,
      opts?: { persistLayout?: boolean }
    ) => {
      if (!activeFile) return;
      setUndo((prev) => {
        if (!prev) return prev;
        const pos = nextPositions ?? prev.present.positions;
        if (opts?.persistLayout) {
          const nextGraph = extractNarrativeGraph(activeFile.rel, nextRawDoc);
          const validIds = nextGraph ? nextGraph.nodes.map((n) => n.id) : Object.keys(pos);
          scheduleLayoutPersist(activeFile.rel, pos, validIds);
        }
        return pushUndoState(prev, { rawDoc: nextRawDoc, positions: pos });
      });
    },
    [activeFile, scheduleLayoutPersist]
  );

  // ============================================================================
  // Graph & Inspector Mutation Handlers
  // ============================================================================

  const handleMoveNode = useCallback(
    (nodeId: string, pos: NarrativePoint) => {
      if (!draft || !activeFile) return;
      const nextPositions = { ...draft.positions, [nodeId]: pos };
      setAutoPlacedIds((prev) => prev.filter((id) => id !== nodeId));
      commitDraft(draft.rawDoc, nextPositions, { persistLayout: true });
    },
    [draft, activeFile, commitDraft]
  );

  const handleConnectPin = useCallback(
    (source: NarrativePinRef, targetNodeId: string | null) => {
      if (!draft) return;
      try {
        const nextDoc = connectNarrativePin(draft.rawDoc, source, targetNodeId);
        commitDraft(nextDoc);
        if (targetNodeId === null) setSelectedEdge(null);
      } catch (err) {
        setSaveMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [draft, commitDraft]
  );

  const buildNodeOptsForKind = (kind: NodeSpawnKind) => {
    const defaultSpeaker = selectedNode?.speaker || graph?.nodes[0]?.speaker || '';
    if (kind === 'end') {
      return {
        id: 'ending',
        speaker: defaultSpeaker,
        text: 'End of conversation.',
        end: true,
      };
    }
    if (kind === 'branch') {
      return {
        id: 'branch',
        speaker: defaultSpeaker,
        text: 'Choose how to respond.',
        choices: [{ text: 'Option 1' }, { text: 'Option 2' }],
      };
    }
    return {
      id: 'node',
      speaker: defaultSpeaker,
      text: 'New dialogue line…',
    };
  };

  const handleAddNodeAt = useCallback(
    (kind: NodeSpawnKind, pos: NarrativePoint) => {
      if (!draft) return;
      const { nextDoc, nodeId } = addNarrativeNode(draft.rawDoc, buildNodeOptsForKind(kind));
      const nextPositions = { ...draft.positions, [nodeId]: pos };
      commitDraft(nextDoc, nextPositions, { persistLayout: true });
      setSelectedNodeId(nodeId);
      setSelectedEdge(null);
      setFocusSignal((s) => ({ seq: s.seq + 1, choiceIndex: null }));
    },
    [draft, selectedNode, graph, commitDraft]
  );

  const handleSpawnAndConnect = useCallback(
    (source: NarrativePinRef, kind: NodeSpawnKind, pos: NarrativePoint) => {
      if (!draft) return;
      const { nextDoc: withNode, nodeId } = addNarrativeNode(
        draft.rawDoc,
        buildNodeOptsForKind(kind)
      );
      const wired = connectNarrativePin(withNode, source, nodeId);
      const nextPositions = { ...draft.positions, [nodeId]: pos };
      commitDraft(wired, nextPositions, { persistLayout: true });
      setSelectedNodeId(nodeId);
      setSelectedEdge(null);
      setFocusSignal((s) => ({ seq: s.seq + 1, choiceIndex: null }));
    },
    [draft, selectedNode, graph, commitDraft]
  );

  const handleInsertNodeOnEdge = useCallback(
    (source: NarrativePinRef, targetNodeId: string, pos: NarrativePoint) => {
      if (!draft) return;
      const defaultSpeaker = selectedNode?.speaker || graph?.nodes[0]?.speaker || '';
      const { nextDoc, nodeId } = insertNarrativeNodeOnEdge(draft.rawDoc, source, targetNodeId, {
        speaker: defaultSpeaker,
        text: 'Inserted beat…',
      });
      const nextPositions = { ...draft.positions, [nodeId]: pos };
      commitDraft(nextDoc, nextPositions, { persistLayout: true });
      setSelectedNodeId(nodeId);
      setSelectedEdge(null);
      setFocusSignal((s) => ({ seq: s.seq + 1, choiceIndex: null }));
    },
    [draft, selectedNode, graph, commitDraft]
  );

  const handleAddChoice = useCallback(
    (nodeId: string) => {
      if (!draft) return;
      const { nextDoc, choiceIndex } = addNarrativeChoice(draft.rawDoc, nodeId);
      commitDraft(nextDoc);
      setSelectedNodeId(nodeId);
      setFocusSignal((s) => ({ seq: s.seq + 1, choiceIndex }));
    },
    [draft, commitDraft]
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      if (!draft) return;
      const { nextDoc, nodeId: newId } = duplicateNarrativeNode(draft.rawDoc, nodeId);
      const srcPos = draft.positions[nodeId] || { x: 40, y: 40 };
      const nextPositions = {
        ...draft.positions,
        [newId]: { x: srcPos.x + 32, y: srcPos.y + 48 },
      };
      commitDraft(nextDoc, nextPositions, { persistLayout: true });
      setSelectedNodeId(newId);
    },
    [draft, commitDraft]
  );

  const handleSetStartNode = useCallback(
    (nodeId: string) => {
      if (!draft) return;
      commitDraft(setNarrativeStart(draft.rawDoc, nodeId));
    },
    [draft, commitDraft]
  );

  const handleToggleEndNode = useCallback(
    (nodeId: string) => {
      if (!draft) return;
      const cur = nodeMap.get(nodeId);
      if (!cur) return;
      const { nextDoc } = updateNarrativeNode(draft.rawDoc, nodeId, { end: !cur.end });
      commitDraft(nextDoc);
    },
    [draft, nodeMap, commitDraft]
  );

  const handleDisconnectNodeLinks = useCallback(
    (nodeId: string) => {
      if (!draft) return;
      commitDraft(disconnectNarrativeNodeLinks(draft.rawDoc, nodeId, 'both'));
      setSelectedEdge(null);
    },
    [draft, commitDraft]
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      if (!draft || !graph || graph.nodes.length <= 1) return;
      const nextDoc = deleteNarrativeNode(draft.rawDoc, nodeId, { clearIncomingRefs: true });
      const nextPositions = { ...draft.positions };
      delete nextPositions[nodeId];
      commitDraft(nextDoc, nextPositions, { persistLayout: true });
      const remaining = graph.nodes.filter((n) => n.id !== nodeId);
      setSelectedNodeId(remaining[0]?.id || '');
      setSelectedEdge(null);
    },
    [draft, graph, commitDraft]
  );

  const handleAutoLayout = useCallback(() => {
    if (!draft || !graph) return;
    const fresh = computeAutoNarrativeLayout(graph);
    setAutoPlacedIds([]);
    commitDraft(draft.rawDoc, fresh, { persistLayout: true });
  }, [draft, graph, commitDraft]);

  const handleUpdateSelectedNode = useCallback(
    (patch: Parameters<typeof updateNarrativeNode>[2]): string | null => {
      if (!draft || !selectedNode || !activeFile) return null;
      try {
        const res = updateNarrativeNode(draft.rawDoc, selectedNode.id, patch);
        let nextPositions = draft.positions;
        let persistLayout = false;
        if (res.renamedFrom && res.nodeId !== res.renamedFrom) {
          nextPositions = { ...draft.positions };
          if (res.renamedFrom in nextPositions) {
            nextPositions[res.nodeId] = nextPositions[res.renamedFrom];
            delete nextPositions[res.renamedFrom];
          }
          persistLayout = true;
          setSelectedNodeId(res.nodeId);
          setPlayNodeId((prev) => (prev === res.renamedFrom ? res.nodeId : prev));
          setPlayTrail((prev) =>
            prev.map((id) => (id === res.renamedFrom ? res.nodeId : id))
          );
          void ledgerApi.renameNarrativeKey(
            `${activeFile.rel}::${res.renamedFrom}`,
            `${activeFile.rel}::${res.nodeId}`
          );
        }
        commitDraft(res.nextDoc, nextPositions, { persistLayout });
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
    [draft, selectedNode, activeFile, commitDraft, ledgerApi]
  );

  const handleCreateMissingTarget = useCallback(
    (missingId: string) => {
      if (!draft || !selectedNode) return;
      const srcPos = draft.positions[selectedNode.id] || { x: 40, y: 40 };
      const { nextDoc, nodeId } = addNarrativeNode(draft.rawDoc, {
        id: missingId,
        speaker: selectedNode.speaker,
        text: 'New branch target…',
        end: true,
      });
      const nextPositions = {
        ...draft.positions,
        [nodeId]: { x: srcPos.x + NARRATIVE_COL_STEP, y: srcPos.y },
      };
      commitDraft(nextDoc, nextPositions, { persistLayout: true });
      setSelectedNodeId(nodeId);
    },
    [draft, selectedNode, commitDraft]
  );

  const handleToolbarAddNode = useCallback(() => {
    if (!draft) return;
    const anchor = (selectedNode && draft.positions[selectedNode.id]) || { x: 40, y: 40 };
    handleAddNodeAt('dialogue', { x: anchor.x + NARRATIVE_COL_STEP, y: anchor.y + 24 });
  }, [draft, selectedNode, handleAddNodeAt]);

  // ============================================================================
  // Raw Data Editor Sync
  // ============================================================================

  const handleRawTextChange = (nextText: string) => {
    rawEditingRef.current = true;
    setRawTextDraft(nextText);
    if (!activeFile || !draft) {
      rawEditingRef.current = false;
      return;
    }
    try {
      const parsed = JSON.parse(nextText) as unknown;
      const parsedGraph = extractNarrativeGraph(activeFile.rel, parsed);
      if (!parsedGraph) {
        setRawParseError(
          'Valid JSON, but must contain a narrative node array (each node needs id + text/choices/next).'
        );
      } else {
        setRawParseError(null);
        const reconciled = reconcileNarrativeLayout(parsedGraph, draft.positions);
        commitDraft(parsed, reconciled.positions);
      }
    } catch (err) {
      setRawParseError(`JSON syntax error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      window.setTimeout(() => {
        rawEditingRef.current = false;
      }, 0);
    }
  };

  const handleFormatRawJson = () => {
    try {
      const parsed = JSON.parse(rawTextDraft) as unknown;
      setRawTextDraft(JSON.stringify(parsed, null, 2) + '\n');
      setRawParseError(null);
    } catch (err) {
      setRawParseError(`Cannot format invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // ============================================================================
  // Save, Discard & Keyboard Shortcuts
  // ============================================================================

  const handleSave = useCallback(async () => {
    if (!activeFile || !draft) return;
    if (viewMode === 'raw' && rawParseError) {
      setSaveMsg(`Fix Raw Data error before saving: ${rawParseError}`);
      return;
    }
    setSaving(true);
    setSaveMsg('');
    try {
      await saveStructuredDataFile(activeFile.rel, draft.rawDoc, activeFile.doc.codecKind);
      const nextGraph = extractNarrativeGraph(activeFile.rel, draft.rawDoc) || activeFile.graph;
      await persistLayoutNow(
        activeFile.rel,
        draft.positions,
        nextGraph.nodes.map((n) => n.id)
      );
      setSavedRawJson(JSON.stringify(draft.rawDoc));
      setFiles((prev) =>
        prev.map((f) =>
          f.rel === activeFile.rel
            ? {
                ...f,
                doc: { ...f.doc, data: structuredClone(draft.rawDoc) },
                graph: nextGraph,
              }
            : f
        )
      );
      if (bevyApi.connected) void bevyApi.reloadData();
      setSaveMsg('Saved');
      window.setTimeout(() => setSaveMsg(''), 2000);
    } catch (err) {
      setSaveMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }, [activeFile, draft, viewMode, rawParseError, persistLayoutNow, bevyApi]);

  const handleDiscard = useCallback(() => {
    if (!activeFile) return;
    void loadFileIntoDraft(activeFile, true);
  }, [activeFile, loadFileIntoDraft]);

  const handleUndo = useCallback(() => {
    setUndo((prev) => (prev ? undoStep(prev) : prev));
  }, []);

  const handleRedo = useCallback(() => {
    setUndo((prev) => (prev ? redoStep(prev) : prev));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isDirtyRef.current) void handleSave();
        return;
      }
      if (!inInput && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (!inInput && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (!inInput && (e.key === 'Delete' || e.key === 'Backspace') && selectedEdge) {
        e.preventDefault();
        handleConnectPin(
          { nodeId: selectedEdge.sourceNodeId, choiceIndex: selectedEdge.choiceIndex },
          null
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, handleUndo, handleRedo, selectedEdge, handleConnectPin]);

  const handleChoose = (
    nextId: string | null,
    effects?: Record<string, boolean | number | string>
  ) => {
    const targetNode = nextId ? nodeMap.get(nextId) : undefined;
    const mergedEffects = {
      ...(effects || {}),
      ...(targetNode?.effects || {}),
    };
    if (Object.keys(mergedEffects).length > 0) {
      setSimFlags((prev) => {
        const next = { ...prev };
        for (const [k, v] of Object.entries(mergedEffects)) {
          next[k] = Boolean(v);
        }
        return next;
      });
    }
    if (nextId && targetNode) {
      setPlayNodeId(nextId);
      setSelectedNodeId(nextId);
      setPlayTrail((prev) => [...prev, nextId]);
    }
  };

  const handleCopySetup = async () => {
    await copyPromptText(setupBundle.primaryPrompt);
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return (graph?.nodes || []).filter((n) => {
      if (!q) return true;
      return (
        n.id.toLowerCase().includes(q) ||
        n.speaker.toLowerCase().includes(q) ||
        n.text.toLowerCase().includes(q)
      );
    });
  }, [graph, nodeSearch]);

  if (loaded && files.length === 0) {
    return (
      <LabEmptyState
        title={
          loadError
            ? 'Narrative & Dialogue Graph — Failed to Load Data Files'
            : 'Narrative & Dialogue Graph — No Branching Graph Files Found'
        }
        description="Author and inspect dialogue, story events, and quest flows in a Blueprint-style node graph, edit raw JSON in sync, step through flag-gated branches like a player, catch dead ends & broken links automatically, and send node-specific feedback to your LLM."
        expectedPath={setupBundle.expectedPath}
        contractDoc={setupBundle.contractDocRel}
        hint={loadError || loadHint}
        wiringPrompt={setupBundle.primaryPrompt}
        promptActions={setupBundle.actions}
        onRetry={loadError || loadHint ? () => void loadFiles() : undefined}
        onOpenTuning={() => onSelectTab('tuning')}
        onOpenSettings={() => onSelectTab('pipeline')}
      />
    );
  }

  const errorCount = (graph?.issues || []).filter((i) => i.severity === 'error').length;
  const warnCount = (graph?.issues || []).filter((i) => i.severity === 'warn').length;
  const canUndo = Boolean(undo && undo.past.length > 0);
  const canRedo = Boolean(undo && undo.future.length > 0);

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
      <div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 6,
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Graph Files ({files.length})
          </span>
          <button
            type="button"
            data-testid="narr-btn-refresh"
            className="ghost"
            style={{ fontSize: 11, padding: '2px 6px' }}
            onClick={() => void loadFiles({ preserveSelection: true })}
          >
            Refresh
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {files.map((f) => {
            const fGraph = f.rel === activeFile?.rel && graph ? graph : f.graph;
            const errs = fGraph.issues.filter((i) => i.severity === 'error').length;
            return (
              <button
                key={f.rel}
                type="button"
                data-testid={`narr-file-${f.rel}`}
                className={f.rel === activeFile?.rel ? 'active' : 'ghost'}
                onClick={() => handleSelectFile(f)}
                style={{ justifyContent: 'space-between', textAlign: 'left', fontSize: 12 }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {fGraph.title}
                </span>
                <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                  {errs > 0 && <span className="pill pill-redo">{errs}</span>}
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {fGraph.nodes.length}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {graph && (
        <div
          style={{
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            flex: 1,
            minHeight: 0,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Nodes ({filteredNodes.length})
            </span>
            <span
              className="mono"
              style={{
                fontSize: 10,
                color: errorCount ? 'var(--status-redo)' : 'var(--text-muted)',
              }}
            >
              {errorCount} err · {warnCount} warn
            </span>
          </div>
          <input
            type="search"
            value={nodeSearch}
            onChange={(e) => setNodeSearch(e.target.value)}
            placeholder="Filter nodes or speaker…"
            style={{ fontSize: 11.5 }}
          />
          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
            {filteredNodes.map((n) => {
              const isSel = n.id === selectedNode?.id;
              const nodeIssues = issuesByNode.get(n.id) || [];
              const rev = activeFile
                ? ledgerApi.ledger.narrative_reviews?.[`${activeFile.rel}::${n.id}`]
                : undefined;
              return (
                <button
                  key={n.id}
                  type="button"
                  data-testid={`narr-list-node-${n.id}`}
                  className={isSel ? 'active' : 'ghost'}
                  onClick={() => {
                    setSelectedNodeId(n.id);
                    setPlayNodeId(n.id);
                    setSelectedEdge(null);
                  }}
                  onContextMenu={(e) => {
                    setSelectedNodeId(n.id);
                    const nodeKey = activeFile ? `${activeFile.rel}::${n.id}` : n.id;
                    const curStatus = rev?.status || 'unreviewed';
                    ctxMenu.openMenu(
                      e,
                      [
                        {
                          id: 'list-add-choice',
                          label: 'Add Choice',
                          onSelect: () => handleAddChoice(n.id),
                        },
                        {
                          id: 'list-dup',
                          label: 'Duplicate Node',
                          onSelect: () => handleDuplicateNode(n.id),
                        },
                        {
                          id: 'list-start',
                          label: 'Set as Start Node',
                          disabled: n.id === graph.startId,
                          onSelect: () => handleSetStartNode(n.id),
                        },
                        {
                          id: 'list-del',
                          label: 'Delete Node',
                          danger: true,
                          disabled: graph.nodes.length <= 1,
                          confirmLabel: `Confirm Delete "${n.id}"?`,
                          onSelect: () => handleDeleteNode(n.id),
                        },
                        {
                          id: 'play-from',
                          label: 'Start Playthrough from Here',
                          separatorBefore: true,
                          onSelect: () => {
                            setSelectedNodeId(n.id);
                            setPlayNodeId(n.id);
                            setPlayTrail([n.id]);
                            setViewMode('play');
                          },
                        },
                        {
                          id: 'approve',
                          label: 'Approve',
                          separatorBefore: true,
                          checked: curStatus === 'approved',
                          onSelect: () =>
                            ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'approved' }),
                        },
                        {
                          id: 'edit',
                          label: 'Tweak',
                          checked: curStatus === 'edit',
                          onSelect: () =>
                            ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'edit' }),
                        },
                        {
                          id: 'redo',
                          label: 'Replace',
                          checked: curStatus === 'redo',
                          onSelect: () =>
                            ledgerApi.setNarrativeVerdict({ key: nodeKey, status: 'redo' }),
                        },
                        {
                          id: 'copy-id',
                          label: 'Copy Node ID',
                          separatorBefore: true,
                          onSelect: () => void copyClipboardText(n.id),
                        },
                      ],
                      n.id
                    );
                  }}
                  style={{
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    gap: 2,
                    padding: '6px 8px',
                    textAlign: 'left',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 4,
                      alignItems: 'center',
                    }}
                  >
                    <span className="mono" style={{ fontSize: 11, fontWeight: 600 }}>
                      {n.id}
                    </span>
                    <span style={{ display: 'inline-flex', gap: 3 }}>
                      {n.id === graph.startId && (
                        <span className="pill pill-approved" style={{ fontSize: 9, padding: '0 4px' }}>
                          start
                        </span>
                      )}
                      {nodeIssues.some((i) => i.severity === 'error') && (
                        <span className="pill pill-redo" style={{ fontSize: 9, padding: '0 4px' }}>
                          broken
                        </span>
                      )}
                      {nodeIssues.some((i) => i.kind === 'orphan') && (
                        <span className="pill pill-edit" style={{ fontSize: 9, padding: '0 4px' }}>
                          orphan
                        </span>
                      )}
                      {rev && rev.status !== 'unreviewed' && (
                        <span
                          className={`pill pill-${rev.status}`}
                          style={{ fontSize: 9, padding: '0 4px' }}
                        >
                          {rev.status}
                        </span>
                      )}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--text-muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {n.speaker ? `${n.speaker}: ` : ''}
                    {n.text || '(no text)'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  const centerPane =
    !activeFile || !graph ? (
      <div style={{ padding: 24, color: 'var(--text-muted)' }}>Scanning narrative graphs…</div>
    ) : (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
        {/* Top Toolbar */}
        <div
          style={{
            padding: '8px 14px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-panel)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              minWidth: 0,
              flex: '1 1 100%',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, overflow: 'hidden' }}>
              <strong style={{ fontSize: 13.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {graph.title}
              </strong>
              <span
                className="mono"
                style={{
                  fontSize: 11,
                  color: 'var(--text-muted)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {activeFile.rel}
              </span>
              {saveMsg && (
                <span
                  style={{
                    fontSize: 11,
                    whiteSpace: 'nowrap',
                    color: saveMsg.startsWith('Error') || saveMsg.startsWith('Fix')
                      ? 'var(--status-redo)'
                      : 'var(--status-approved)',
                  }}
                >
                  {saveMsg}
                </span>
              )}
            </div>
            <button
              type="button"
              className="ghost"
              style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap', flexShrink: 0 }}
              onClick={() => void handleCopySetup()}
            >
              {copiedPrompt ? 'Copied!' : 'Setup Prompt'}
            </button>
          </div>

          <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap', flex: '1 1 100%' }}>
            {/* Mode Switcher */}
            <button
              type="button"
              data-testid="narr-mode-graph"
              className={viewMode === 'graph' ? 'active' : ''}
              onClick={() => setViewMode('graph')}
              style={{ fontSize: 11.5, padding: '4px 9px', whiteSpace: 'nowrap' }}
            >
              Flow Graph
            </button>
            <button
              type="button"
              data-testid="narr-mode-play"
              className={viewMode === 'play' ? 'active' : ''}
              onClick={() => setViewMode('play')}
              style={{ fontSize: 11.5, padding: '4px 9px', whiteSpace: 'nowrap' }}
            >
              Playthrough
            </button>
            <button
              type="button"
              data-testid="narr-mode-raw"
              className={viewMode === 'raw' ? 'active' : ''}
              onClick={() => setViewMode('raw')}
              style={{ fontSize: 11.5, padding: '4px 9px', whiteSpace: 'nowrap' }}
            >
              Raw Data
            </button>

            <div
              style={{
                width: 1,
                height: 18,
                background: 'var(--border-subtle)',
                margin: '0 2px',
              }}
            />

            {/* Undo / Redo / Save */}
            <button
              type="button"
              data-testid="narr-btn-undo"
              className="ghost"
              disabled={!canUndo}
              onClick={handleUndo}
              style={{ fontSize: 11.5, padding: '4px 7px', whiteSpace: 'nowrap' }}
              title="Undo (Cmd/Ctrl+Z)"
            >
              Undo
            </button>
            <button
              type="button"
              data-testid="narr-btn-redo"
              className="ghost"
              disabled={!canRedo}
              onClick={handleRedo}
              style={{ fontSize: 11.5, padding: '4px 7px', whiteSpace: 'nowrap' }}
              title="Redo (Cmd/Ctrl+Shift+Z)"
            >
              Redo
            </button>
            {isDirty && (
              <button
                type="button"
                data-testid="narr-btn-discard"
                className="ghost"
                onClick={handleDiscard}
                style={{ fontSize: 11.5, padding: '4px 7px', whiteSpace: 'nowrap', color: 'var(--text-muted)' }}
              >
                Discard
              </button>
            )}
            <button
              type="button"
              data-testid="narr-save-btn"
              className={isDirty ? 'primary' : ''}
              disabled={!isDirty || saving || (viewMode === 'raw' && Boolean(rawParseError))}
              onClick={() => void handleSave()}
              style={{ fontSize: 11.5, padding: '4px 9px', whiteSpace: 'nowrap', marginLeft: 'auto' }}
              title="Save narrative file to disk (Cmd/Ctrl+S)"
            >
              {saving ? 'Saving…' : isDirty ? 'Save *' : 'Saved'}
            </button>
          </div>
        </div>

        <ExternalEditBanner guard={externalGuard} fileLabel={activeFile.rel} />

        {/* Main Content Area */}
        {viewMode === 'graph' ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <div style={{ flex: 1, minHeight: 0 }}>
              <NarrativeGraphCanvas
                graph={graph}
                positions={positions}
                autoPlacedIds={autoPlacedIds}
                selectedNodeId={selectedNode?.id || ''}
                selectedEdgeId={selectedEdge?.id || null}
                playTrail={playTrail}
                issuesByNode={issuesByNode}
                reviewStatusByNode={reviewStatusByNode}
                backdrop={backdrop}
                onBackdropChange={setBackdrop}
                leftToolbar={
                  <>
                    <button
                      type="button"
                      data-testid="narr-btn-add-node"
                      className="ghost"
                      onClick={handleToolbarAddNode}
                      style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap' }}
                    >
                      + Node
                    </button>
                    <button
                      type="button"
                      data-testid="narr-btn-auto-layout"
                      className="ghost"
                      onClick={handleAutoLayout}
                      style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap' }}
                      title="Re-arrange all nodes cleanly into layered columns (undoable)"
                    >
                      Auto-Layout
                    </button>
                    {autoPlacedIds.length > 0 && (
                      <span
                        data-testid="narr-reconcile-banner"
                        className="pill pill-re-review"
                        style={{
                          fontSize: 10.5,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '2px 7px',
                        }}
                      >
                        {autoPlacedIds.length} new node{autoPlacedIds.length === 1 ? '' : 's'}{' '}
                        auto-placed
                        <button
                          type="button"
                          className="ghost"
                          onClick={handleAutoLayout}
                          style={{
                            fontSize: 10,
                            padding: '0 4px',
                            textDecoration: 'underline',
                          }}
                        >
                          Re-layout
                        </button>
                      </span>
                    )}
                  </>
                }
                rightToolbar={
                  <span
                    className="mono"
                    title={`${graph.nodes.length} nodes · start: ${graph.startId}`}
                    style={{
                      fontSize: 10.5,
                      color: 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      maxWidth: 160,
                    }}
                  >
                    {graph.nodes.length} nodes · start: {graph.startId}
                  </span>
                }
                onSelectNode={(id) => {
                  setSelectedNodeId(id);
                  setPlayNodeId(id);
                }}
                onSelectEdge={(edge) => {
                  setSelectedEdge(edge);
                  if (edge) setSelectedNodeId(edge.sourceNodeId);
                }}
                onFocusNodeEditor={(id, choiceIndex) => {
                  setSelectedNodeId(id);
                  setFocusSignal((s) => ({ seq: s.seq + 1, choiceIndex: choiceIndex ?? null }));
                }}
                onMoveNode={handleMoveNode}
                onConnectPin={handleConnectPin}
                onAddNodeAt={handleAddNodeAt}
                onSpawnAndConnect={handleSpawnAndConnect}
                onInsertNodeOnEdge={handleInsertNodeOnEdge}
                onAddChoice={handleAddChoice}
                onDuplicateNode={handleDuplicateNode}
                onSetStartNode={handleSetStartNode}
                onToggleEndNode={handleToggleEndNode}
                onDisconnectNodeLinks={handleDisconnectNodeLinks}
                onDeleteNode={handleDeleteNode}
                onAutoLayout={handleAutoLayout}
                onStartPlaythroughFrom={(id) => {
                  setSelectedNodeId(id);
                  setPlayNodeId(id);
                  setPlayTrail([id]);
                  setViewMode('play');
                }}
                onSetNodeVerdict={(id, status) => {
                  void ledgerApi.setNarrativeVerdict({
                    key: `${activeFile.rel}::${id}`,
                    status,
                  });
                }}
                onSwitchToRaw={() => setViewMode('raw')}
              />
            </div>

            {/* Static Linter Footer Strip */}
            {graph.issues.length > 0 && (
              <div
                data-testid="narr-linter-strip"
                style={{
                  maxHeight: 112,
                  overflowY: 'auto',
                  borderTop: '1px solid var(--border-subtle)',
                  background: 'var(--bg-panel)',
                  padding: '8px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  flexShrink: 0,
                }}
              >
                <strong style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  Static Flow Linter ({graph.issues.length})
                </strong>
                {graph.issues.map((iss, idx) => (
                  <div
                    key={idx}
                    onClick={() => setSelectedNodeId(iss.nodeId)}
                    style={{
                      fontSize: 11.5,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                    }}
                  >
                    <span
                      className={`pill ${
                        iss.severity === 'error'
                          ? 'pill-redo'
                          : iss.severity === 'warn'
                          ? 'pill-edit'
                          : 'pill-re-review'
                      }`}
                    >
                      {iss.kind}
                    </span>
                    <span style={{ color: 'var(--text-secondary)' }}>{iss.message}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : viewMode === 'raw' ? (
          /* RAW DATA EDITOR (LIVE SYNCED WITH FLOW GRAPH) */
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              padding: 12,
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong style={{ fontSize: 12 }}>Raw Narrative Data ({activeFile.rel})</strong>
                {rawParseError ? (
                  <span
                    data-testid="narr-raw-error"
                    className="pill pill-redo"
                    style={{ fontSize: 10.5 }}
                  >
                    {rawParseError}
                  </span>
                ) : (
                  <span className="pill pill-approved" style={{ fontSize: 10.5 }}>
                    Valid · Synced with Flow Graph
                  </span>
                )}
              </div>
              <button
                type="button"
                data-testid="narr-btn-format-json"
                className="ghost"
                onClick={handleFormatRawJson}
                style={{ fontSize: 11 }}
              >
                Format JSON
              </button>
            </div>

            <textarea
              data-testid="narr-raw-editor"
              value={rawTextDraft}
              onChange={(e) => handleRawTextChange(e.target.value)}
              spellCheck={false}
              className="mono"
              style={{
                flex: 1,
                minHeight: 0,
                width: '100%',
                resize: 'none',
                fontSize: 12,
                lineHeight: 1.5,
                padding: 12,
                background: 'var(--bg-input)',
                color: 'var(--text-primary)',
                border: `1px solid ${rawParseError ? 'var(--status-redo)' : 'var(--border-subtle)'}`,
                borderRadius: 'var(--radius-md)',
              }}
            />

            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Edits here update the Flow Graph and Playthrough live. Manual node positions live in{' '}
              <code className="mono">.mise-maker/narrative-layout.json</code> so your game data
              stays clean.
            </div>
          </div>
        ) : (
          /* INTERACTIVE PLAYTHROUGH & INLINE COPY POLISH */
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            {/* Simulated World Flags */}
            <div
              style={{
                padding: 12,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <strong style={{ fontSize: 12 }}>Simulated World Flags</strong>
                <button
                  type="button"
                  className="ghost"
                  style={{ fontSize: 11 }}
                  onClick={() => {
                    setPlayNodeId(graph.startId);
                    setSelectedNodeId(graph.startId);
                    setPlayTrail([graph.startId]);
                    setSimFlags({});
                  }}
                >
                  Reset Playthrough
                </button>
              </div>
              {graph.allFlags.length === 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                  No condition or effect flags defined in this graph. Add{' '}
                  <code>condition</code> / <code>requiresFlags</code> or{' '}
                  <code>effects</code> / <code>setFlags</code> on choices or nodes to test flag branching.
                </div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {graph.allFlags.map((flag) => {
                    const on = Boolean(simFlags[flag]);
                    return (
                      <button
                        key={flag}
                        type="button"
                        className={on ? 'active' : ''}
                        onClick={() =>
                          setSimFlags((prev) => ({ ...prev, [flag]: !prev[flag] }))
                        }
                        style={{ fontSize: 11, fontFamily: 'var(--font-mono)' }}
                      >
                        {on ? '✓' : '○'} {flag}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Active Dialogue Stage */}
            {playNode && (
              <div
                style={{
                  padding: 16,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 'var(--radius-md)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <div>
                    {playNode.speaker && (
                      <span
                        style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent-text)' }}
                      >
                        {playNode.speaker}
                      </span>
                    )}
                    <span
                      className="mono"
                      style={{
                        fontSize: 11,
                        color: 'var(--text-muted)',
                        marginLeft: playNode.speaker ? 8 : 0,
                      }}
                    >
                      #{playNode.id}
                    </span>
                  </div>
                  {playNode.end && <span className="pill pill-approved">End Node</span>}
                </div>

                <div style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                  {playNode.text || '(empty node text)'}
                </div>

                {playNode.effects && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--status-approved)' }}>
                    Effects:{' '}
                    {Object.entries(playNode.effects)
                      .map(([k, v]) => `${k}=${String(v)}`)
                      .join(', ')}
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                  {playNode.choices.length > 0 ? (
                    playNode.choices.map((c, idx) => {
                      const unlocked = evaluateCondition(c.condition, simFlags);
                      return (
                        <button
                          key={idx}
                          type="button"
                          disabled={!unlocked || !c.next}
                          onClick={() =>
                            handleChoose(c.next, { ...(playNode.effects || {}), ...(c.effects || {}) })
                          }
                          style={{
                            justifyContent: 'space-between',
                            textAlign: 'left',
                            padding: '9px 11px',
                            opacity: unlocked ? 1 : 0.48,
                          }}
                        >
                          <span>
                            <strong>{idx + 1}.</strong> {c.text}
                          </span>
                          <span
                            className="mono"
                            style={{
                              fontSize: 10.5,
                              color: unlocked ? 'var(--text-muted)' : 'var(--status-edit)',
                            }}
                          >
                            {c.condition ? `[${c.condition}] ` : ''}
                            {c.next ? `→ ${c.next}` : '(no target)'}
                          </span>
                        </button>
                      );
                    })
                  ) : playNode.next ? (
                    <button
                      type="button"
                      className="primary"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={() => handleChoose(playNode.next, playNode.effects)}
                    >
                      Continue → {playNode.next}
                    </button>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {playNode.end
                        ? 'End of branch.'
                        : 'Dead end (no choices or next target).'}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Quick Copy Polish (Directly updates Undoable Draft) */}
            {selectedNode && (
              <div
                style={{
                  padding: 13,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <strong style={{ fontSize: 12 }}>Quick Copy Polish — #{selectedNode.id}</strong>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {isDirty ? 'Unsaved draft (use Save * above)' : 'Synced'}
                  </span>
                </div>
                <textarea
                  rows={3}
                  value={selectedNode.text}
                  onChange={(e) => handleUpdateSelectedNode({ text: e.target.value })}
                  style={{ width: '100%', resize: 'vertical', lineHeight: 1.5 }}
                />
              </div>
            )}
          </div>
        )}
      </div>
    );

  const reviewKey = activeFile && selectedNode ? `${activeFile.rel}::${selectedNode.id}` : '';
  const reviewEntry = (reviewKey && ledgerApi.ledger.narrative_reviews?.[reviewKey]) || {
    status: 'unreviewed' as ReviewStatus,
    tags: [],
    note: '',
    updated_at: '',
  };

  const rightPane =
    activeFile && graph && selectedNode ? (
      <NarrativeNodeInspector
        graph={graph}
        node={selectedNode}
        issues={issuesByNode.get(selectedNode.id) || []}
        reviewEntry={reviewEntry}
        onDeleteReply={(rep) =>
          void ledgerApi.deleteInboxItemReply(
            {
              uid: `narrative_reviews:${reviewKey}`,
              bucket: reviewEntry.status === 're-review' ? 're-verify' : 'agent',
              section: 'narrative_reviews',
              tabId: 'narrative',
              sectionLabel: 'Narrative',
              key: reviewKey,
              title: reviewKey,
              status: reviewEntry.status,
              note: reviewEntry.note || '',
              tags: reviewEntry.tags || [],
            },
            rep.id
          )
        }
        focusSignal={focusSignal}
        onUpdateNode={handleUpdateSelectedNode}
        onSetStart={() => handleSetStartNode(selectedNode.id)}
        onDuplicateNode={() => handleDuplicateNode(selectedNode.id)}
        onDeleteNode={() => handleDeleteNode(selectedNode.id)}
        onAddChoice={() => handleAddChoice(selectedNode.id)}
        onUpdateChoice={(choiceIdx: number, patch: Partial<NarrativeChoice>) => {
          if (!draft) return;
          commitDraft(updateNarrativeChoice(draft.rawDoc, selectedNode.id, choiceIdx, patch));
        }}
        onDeleteChoice={(choiceIdx: number) => {
          if (!draft) return;
          commitDraft(deleteNarrativeChoice(draft.rawDoc, selectedNode.id, choiceIdx));
        }}
        onReorderChoice={(fromIdx: number, toIdx: number) => {
          if (!draft) return;
          commitDraft(reorderNarrativeChoice(draft.rawDoc, selectedNode.id, fromIdx, toIdx));
        }}
        onCreateMissingTarget={handleCreateMissingTarget}
        onVerdictChange={(patch) =>
          void ledgerApi.setNarrativeVerdict({ key: reviewKey, ...patch })
        }
      />
    ) : null;

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
