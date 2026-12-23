import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentFixBanner } from '../design/AgentFixBanner.tsx';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { DebouncedLedgerTextarea } from '../design/DebouncedLedgerTextarea.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { useWindowPointerDrag } from '../design/useWindowPointerDrag.ts';
import { Gizmo2D, type GizmoAxis } from '../design/Gizmo2D.tsx';
import { GroupAssignModal, MultiSelectionPanel } from '../design/MultiSelectionPanel.tsx';
import { ObjectPropertyEditor } from '../design/ObjectPropertyEditor.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import { useDataFieldContext } from '../design/useDataFieldContext.ts';
import { ExternalEditBanner, useExternalFileGuard } from '../design/useExternalFileGuard.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import type { BevyRemoteApi } from '../design/useBevyRemote.ts';
import type { ReviewLedgerApi } from '../design/useReviewLedger.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { broadcastLiveTransform, saveStructuredDataFile } from '../shared/liveSceneSync.ts';
import {
  addSceneObject,
  alignSceneObjects,
  compute2DRenderPpu,
  createUndoState,
  deleteSceneObject,
  deleteSceneObjects,
  distributeSceneObjects,
  duplicateSceneObject,
  duplicateSceneObjects,
  extractBasicProperties,
  groupSceneObjects,
  listCustomGroups,
  parseSceneDocument,
  patchSceneObjectProperty,
  patchSceneObjectsProperty,
  patchSceneObjectsTransform,
  patchSceneObjectTransform,
  pushUndoState,
  redoStep,
  scene2DPointToSvg,
  scene2DRotationToSvgDeg,
  svgPointToScene2D,
  type SceneObject,
  type SceneObjectGroup,
  type SceneProxyShape,
  type UndoState,
  undoStep,
} from '../shared/sceneModel.ts';
import type { GeneralFeedbackNote, LevelPin, ReviewStatus } from '../shared/types.ts';
import {
  SceneLevelNoteInspector,
  SceneMapSwitcher,
  SceneReviewQueueStrip,
  type SceneMapOption,
  type SceneReviewAlert,
} from './SceneReviewControls.tsx';

export interface Scene2DViewProps {
  fileRel: string;
  initialRawDoc: unknown;
  codecKind?: string;
  allMapOptions: SceneMapOption[];
  activeMapKey: string;
  onSelectMapKey: (key: string) => void;
  onSavedRawDoc: (fileRel: string, nextRawDoc: unknown) => void;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  onCopySetupPrompt: () => void;
  copiedPrompt: boolean;
  forceReadOnly?: boolean;
  engine?: string;
  onOpenUnityEditor?: () => void;
  onOpenGodotEditor?: () => void;
  navigationTarget?: { target: string; nonce: number } | null;
  reviewAlerts?: SceneReviewAlert[];
  onSelectReviewAlert?: (alert: SceneReviewAlert) => void;
  selectedLevelNote?: GeneralFeedbackNote | null;
  onClearLevelNote?: () => void;
}

export const Scene2DView: React.FC<Scene2DViewProps> = ({
  fileRel,
  initialRawDoc,
  codecKind,
  allMapOptions,
  activeMapKey,
  onSelectMapKey,
  onSavedRawDoc,
  ledgerApi,
  bevyApi,
  onCopySetupPrompt,
  copiedPrompt,
  forceReadOnly = false,
  engine,
  onOpenUnityEditor,
  onOpenGodotEditor,
  navigationTarget,
  reviewAlerts = [],
  onSelectReviewAlert,
  selectedLevelNote = null,
  onClearLevelNote,
}) => {
  const [undo, setUndo] = useState<UndoState<unknown>>(() => createUndoState(initialRawDoc));
  const [savedSnapshot, setSavedSnapshot] = useState<unknown>(initialRawDoc);
  const [pinMode, setPinMode] = useState(false);
  const [snapOn, setSnapOn] = useState(true);
  const [showGameCam, setShowGameCam] = useState(true);
  const [labelMode, setLabelMode] = useState<'auto' | 'all' | 'selected' | 'off'>('auto');
  const [hoveredObjId, setHoveredObjId] = useState<string | null>(null);
  const [groupByKind, setGroupByKind] = useState<boolean>(true);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [collapsedKinds, setCollapsedKinds] = useState<Set<string>>(new Set());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [backdrop, setBackdrop] = useState<StageBackdrop>('dark');
  const [zoom, setZoom] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupModalTargets, setGroupModalTargets] = useState<SceneObject[]>([]);
  const pendingUndoBaseRef = useRef<unknown | null>(null);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [dragPreview, setDragPreview] = useState<{ ids: Set<string>; axis: GizmoAxis; dx: number; dy: number } | null>(null);
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [viewMode, setViewMode] = useState<'textured' | 'blueprint'>(() => {
    try {
      const saved = window.localStorage.getItem('mise-maker:2d-view-mode');
      if (saved === 'blueprint' || saved === 'textured') return saved;
    } catch {
      // ignore
    }
    return 'textured';
  });
  const handleSetViewMode = (mode: 'textured' | 'blueprint') => {
    setViewMode(mode);
    try {
      window.localStorage.setItem('mise-maker:2d-view-mode', mode);
    } catch {
      // ignore
    }
  };
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const ctxMenu = useContextMenu();
  const { startWindowDrag } = useWindowPointerDrag();

  useEffect(() => {
    setUndo(createUndoState(initialRawDoc));
    setSavedSnapshot(initialRawDoc);
    setSelectedIds([]);
    setSelectionAnchorId(null);
    setSelectedPinId(null);
    setHiddenIds(new Set());
    setCollapsedKinds(new Set());
    setDragPreview(null);
    setMarquee(null);
  }, [fileRel, initialRawDoc]);

  const rawDoc = undo.present;
  const { fieldContext } = useDataFieldContext(fileRel);
  const isDirty = useMemo(() => JSON.stringify(rawDoc) !== JSON.stringify(savedSnapshot), [rawDoc, savedSnapshot]);

  const reloadAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      reloadAbortRef.current?.abort();
    };
  }, []);

  const reloadSceneFromDisk = useCallback(async () => {
    reloadAbortRef.current?.abort();
    const controller = new AbortController();
    reloadAbortRef.current = controller;
    try {
      const resp = await fetch(`/api/data/file?path=${encodeURIComponent(fileRel)}`, {
        signal: controller.signal,
      });
      if (!resp.ok || controller.signal.aborted) return;
      const doc = (await resp.json()) as { data?: unknown };
      if (controller.signal.aborted) return;
      if (doc.data !== undefined) {
        setUndo(createUndoState(doc.data));
        setSavedSnapshot(doc.data);
        onSavedRawDoc(fileRel, doc.data);
      }
    } catch {
      // ignore
    }
  }, [fileRel, onSavedRawDoc]);

  const externalGuard = useExternalFileGuard({
    fileRel,
    isDirty,
    onReload: reloadSceneFromDisk,
  });
  const sceneDoc = useMemo(() => {
    const parsed = parseSceneDocument(fileRel, rawDoc);
    if (!parsed) return null;
    if (forceReadOnly || engine === 'unity') {
      const isUnity = engine === 'unity' || parsed.sourceEngine === 'unity';
      return {
        ...parsed,
        editable: false,
        sourceEngine: parsed.sourceEngine || (isUnity ? 'unity' : undefined),
        readOnlyReason:
          parsed.readOnlyReason ||
          (isUnity
            ? 'Read-only Unity scene mirror — inspect, drop pins, and leave notes for your agent, or edit directly in Unity.'
            : 'This scene snapshot is read-only. Drop pins or verdicts for your agent to request edits.'),
      };
    }
    return parsed;
  }, [fileRel, rawDoc, forceReadOnly, engine]);
  const isUnityMirror = sceneDoc?.sourceEngine === 'unity' || engine === 'unity';
  const isGodotTscn = sceneDoc?.sourceEngine === 'godot' && !sceneDoc.editable;
  const yUp = sceneDoc?.yAxis === 'up';
  const ppu = useMemo(() => compute2DRenderPpu(sceneDoc), [sceneDoc]);
  const objects = sceneDoc?.objects ?? [];
  const snapStep = ppu > 1 ? Math.max(0.25, (sceneDoc?.unitSize ?? 1) / 2) : Math.max(1, Math.round((sceneDoc?.unitSize ?? 32) / 2));

  const assetUrl = useCallback(
    (rel: string) =>
      `/api/files/asset/${rel
        .replace(/^\/+/, '')
        .replace(/^assets\//, '')
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/')}`,
    []
  );

  const floorAssetRel = useMemo(() => {
    const rawTex = sceneDoc?.backgroundTexture;
    if (!rawTex) return null;
    if (/\.(png|jpg|jpeg|webp|gif|svg)$/i.test(rawTex)) return rawTex;
    const stem = rawTex.toLowerCase();
    const visuals = (ledgerApi.items || []).filter(
      (it) => it.modality === 'visual' && /\.(png|jpg|jpeg|webp|gif|svg)$/i.test(it.rel)
    );
    const tileMatch = visuals.find((it) => {
      const norm = it.rel.replace(/\\/g, '/').toLowerCase();
      return norm.includes('tiles/') && norm.replace(/^.*\//, '').replace(/\.[^.]+$/, '') === stem;
    });
    if (tileMatch) return tileMatch.rel;
    const exactStem = visuals.find(
      (it) => it.rel.replace(/\\/g, '/').replace(/^.*\//, '').replace(/\.[^.]+$/, '').toLowerCase() === stem
    );
    return exactStem ? exactStem.rel : null;
  }, [sceneDoc?.backgroundTexture, ledgerApi.items]);

  const sceneRect = useMemo(() => {
    if (sceneDoc?.bounds) {
      return { x: 0, y: 0, w: sceneDoc.bounds.width, h: sceneDoc.bounds.height };
    }
    return null;
  }, [sceneDoc?.bounds]);

  const bounds = useMemo(() => {
    const padX = ppu > 1 ? 2.5 : 128;
    const padY = ppu > 1 ? 2.0 : 96;
    const minWorldW = 320 / ppu;
    const minWorldH = 240 / ppu;
    const defaultObjSize = ppu > 1 ? 1 : 32;

    if (sceneRect) {
      const pad = ppu > 1 ? 1.5 : 32;
      let minX = sceneRect.x - pad;
      let minY = sceneRect.y - pad;
      let maxX = sceneRect.x + sceneRect.w + pad;
      let maxY = sceneRect.y + sceneRect.h + pad;
      for (const o of objects) {
        if (o.shape === 'camera') continue;
        const hw = ((o.size?.[0] ?? defaultObjSize) * Math.abs(o.scale[0] || 1)) / 2;
        const hh = ((o.size?.[1] ?? defaultObjSize) * Math.abs(o.scale[1] || 1)) / 2;
        minX = Math.min(minX, o.position[0] - hw - pad);
        minY = Math.min(minY, o.position[1] - hh - pad);
        maxX = Math.max(maxX, o.position[0] + hw + pad);
        maxY = Math.max(maxY, o.position[1] + hh + pad);
      }
      return {
        minX,
        minY,
        maxX,
        maxY,
        w: Math.max(minWorldW, maxX - minX),
        h: Math.max(minWorldH, maxY - minY),
      };
    }
    if (objects.length === 0) {
      return ppu > 1
        ? { minX: -8, minY: -5, maxX: 8, maxY: 5, w: 16, h: 10 }
        : { minX: -160, minY: -120, maxX: 480, maxY: 360, w: 640, h: 480 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const o of objects) {
      if (o.tilemap && o.tilemap.cells.length > 0) {
        const [csX, csY] = o.tilemap.cellSize;
        for (const [cx, cy] of o.tilemap.cells) {
          const x0 = o.position[0] + cx * csX;
          const y0 = o.position[1] + cy * csY;
          minX = Math.min(minX, x0);
          minY = Math.min(minY, y0);
          maxX = Math.max(maxX, x0 + csX);
          maxY = Math.max(maxY, y0 + csY);
        }
        continue;
      }
      if (o.shape === 'camera' && (o.rawObject.orthographic === true || typeof o.rawObject.orthographicSize === 'number')) {
        const ortho = Math.max(0.5, Number(o.rawObject.orthographicSize ?? 5));
        const aspect = Math.max(0.4, Math.min(4, Number(o.rawObject.aspect ?? 16 / 9)));
        const hh = ortho;
        const hw = ortho * aspect;
        minX = Math.min(minX, o.position[0] - hw);
        minY = Math.min(minY, o.position[1] - hh);
        maxX = Math.max(maxX, o.position[0] + hw);
        maxY = Math.max(maxY, o.position[1] + hh);
        continue;
      }
      const hw = ((o.size?.[0] ?? defaultObjSize) * Math.abs(o.scale[0] || 1)) / 2;
      const hh = ((o.size?.[1] ?? defaultObjSize) * Math.abs(o.scale[1] || 1)) / 2;
      minX = Math.min(minX, o.position[0] - hw);
      minY = Math.min(minY, o.position[1] - hh);
      maxX = Math.max(maxX, o.position[0] + hw);
      maxY = Math.max(maxY, o.position[1] + hh);
    }
    minX -= padX;
    minY -= padY;
    maxX += padX;
    maxY += padY;
    return {
      minX,
      minY,
      maxX,
      maxY,
      w: Math.max(minWorldW, maxX - minX),
      h: Math.max(minWorldH, maxY - minY),
    };
  }, [objects, sceneRect, ppu]);

  const svgBoundsW = Math.max(320, bounds.w * ppu);
  const svgBoundsH = Math.max(240, bounds.h * ppu);
  const svgScale = Math.min(1, 860 / Math.max(1, svgBoundsW), 600 / Math.max(1, svgBoundsH));
  const svgWidth = Math.round(svgBoundsW * svgScale);
  const svgHeight = Math.round(svgBoundsH * svgScale);

  const renderOrderedObjects = useMemo(() => {
    const zRank = (o: SceneObject) => {
      if (o.shape === 'camera') return 50;
      const k = o.kind.toLowerCase();
      if (k === 'tilemap' || o.tilemap) return 0;
      if (k === 'floor' || k === 'terrain' || k === 'zone') return 1;
      if (k === 'building' || k === 'wall' || k === 'structure' || k === 'architecture') return 10;
      if (k === 'portal' || k === 'trigger') return 15;
      if (k === 'prop' || k === 'interactable' || k === 'chest' || k === 'pickup') return 20;
      if (k === 'light') return 25;
      if (k === 'npc' || k === 'enemy' || k === 'boss' || k === 'actor') return 30;
      if (k === 'player' || k === 'spawn') return 40;
      return 22;
    };
    return [...objects].sort((a, b) => {
      if (a.shape === 'camera' && b.shape !== 'camera') return 1;
      if (b.shape === 'camera' && a.shape !== 'camera') return -1;
      const aSort = a.sortingOrder ?? (a.tilemap ? -100 : 0);
      const bSort = b.sortingOrder ?? (b.tilemap ? -100 : 0);
      if (aSort !== bSort) return aSort - bSort;
      return zRank(a) - zRank(b);
    });
  }, [objects]);

  const lastAutoFitKeyRef = useRef<string | null>(null);

  const fitToViewport = useCallback(() => {
    const el = stageWrapRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const availW = Math.max(200, rect.width - 32);
    const availH = Math.max(160, rect.height - 72);
    const fit = Math.min(1, availW / Math.max(1, svgWidth), availH / Math.max(1, svgHeight));
    setZoom(Math.max(0.35, Number(fit.toFixed(2))));
    return true;
  }, [svgWidth, svgHeight]);

  const fitToViewportRef = useRef(fitToViewport);
  fitToViewportRef.current = fitToViewport;

  useEffect(() => {
    const fitKey = `${fileRel}:${svgWidth}x${svgHeight}`;
    if (lastAutoFitKeyRef.current === fitKey) return;
    let observer: ResizeObserver | null = null;
    const attempt = () => {
      if (fitToViewportRef.current()) {
        lastAutoFitKeyRef.current = fitKey;
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        return true;
      }
      return false;
    };
    const raf = window.requestAnimationFrame(() => {
      if (!attempt() && typeof ResizeObserver !== 'undefined' && stageWrapRef.current) {
        observer = new ResizeObserver(() => {
          attempt();
        });
        observer.observe(stageWrapRef.current);
      }
    });
    return () => {
      window.cancelAnimationFrame(raf);
      if (observer) observer.disconnect();
    };
  }, [fileRel, svgWidth, svgHeight]);

  const toSvgX = (x: number) => scene2DPointToSvg(x, 0, bounds, { yUp, ppu }).x;
  const toSvgY = (y: number) => scene2DPointToSvg(0, y, bounds, { yUp, ppu }).y;

  const clientToWorld = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * svgBoundsW;
    const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * svgBoundsH;
    return svgPointToScene2D(sx, sy, bounds, { yUp, ppu });
  };

  const scenePins = useMemo(
    () => (sceneDoc ? (ledgerApi.ledger.level_pins || []).filter((p) => p.level === sceneDoc.id) : []),
    [ledgerApi.ledger.level_pins, sceneDoc]
  );

  const lastHandledNavRef = useRef<number>(0);
  useEffect(() => {
    if (!navigationTarget || !navigationTarget.target || navigationTarget.nonce === lastHandledNavRef.current) return;
    const raw = navigationTarget.target.trim();
    if (!raw) return;
    if (raw.startsWith('pin::')) {
      const pinId = raw.slice('pin::'.length);
      const pinMatch = scenePins.find((p) => p.id === pinId);
      if (pinMatch) {
        lastHandledNavRef.current = navigationTarget.nonce;
        setSelectedIds([]);
        setSelectionAnchorId(null);
        setSelectedPinId(pinMatch.id);
      }
      return;
    }
    const parts = raw.split('::');
    const entityId = parts.length >= 2 ? parts[parts.length - 1] : raw;
    const objMatch = objects.find((o) => o.id === entityId || o.id === raw);
    if (objMatch) {
      lastHandledNavRef.current = navigationTarget.nonce;
      setSelectedPinId(null);
      setSelectedIds([objMatch.id]);
      setSelectionAnchorId(objMatch.id);
      setCollapsedKinds((prev) => {
        const grpKey = objMatch.group ? `group:${objMatch.group}` : `kind:${objMatch.kind}`;
        if (!prev.has(grpKey) && !prev.has(objMatch.kind)) return prev;
        const next = new Set(prev);
        next.delete(grpKey);
        next.delete(objMatch.kind);
        return next;
      });
    }
  }, [navigationTarget, objects, scenePins]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedObjects = useMemo(
    () => objects.filter((o) => selectedIdSet.has(o.id)),
    [objects, selectedIdSet]
  );
  const selectedObject = selectedObjects.length === 1 ? selectedObjects[0] : null;
  const primarySelectedId = selectedIds.length > 0 ? selectedIds[selectedIds.length - 1] : null;
  const existingGroups = useMemo(() => listCustomGroups(objects), [objects]);

  const selectedPin = useMemo(
    () => (selectedPinId ? scenePins.find((p) => p.id === selectedPinId) || null : null),
    [selectedPinId, scenePins]
  );

  useEffect(() => {
    if (selectedLevelNote) {
      setSelectedIds([]);
      setSelectionAnchorId(null);
      setSelectedPinId(null);
    }
  }, [selectedLevelNote]);

  const selectSingle = useCallback((id: string) => {
    setSelectedPinId(null);
    setSelectedIds([id]);
    setSelectionAnchorId(id);
    onClearLevelNote?.();
  }, [onClearLevelNote]);

  const clearSelection = useCallback(() => {
    setSelectedIds([]);
    setSelectionAnchorId(null);
    setSelectedPinId(null);
  }, []);

  const toggleSelectionId = useCallback((id: string) => {
    setSelectedPinId(null);
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      return [...prev, id];
    });
    setSelectionAnchorId(id);
  }, []);

  const commitDoc = useCallback((nextDoc: unknown) => {
    setUndo((prev) => pushUndoState(prev, nextDoc));
  }, []);

  const handleSave = useCallback(async () => {
    if (!sceneDoc?.editable) return;
    setSaving(true);
    try {
      await saveStructuredDataFile(fileRel, rawDoc, codecKind);
      setSavedSnapshot(rawDoc);
      onSavedRawDoc(fileRel, rawDoc);
      if (bevyApi.connected) void bevyApi.reloadData();
      setStatusMsg('Saved');
      window.setTimeout(() => setStatusMsg(''), 1800);
    } catch (err) {
      setStatusMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }, [sceneDoc, fileRel, rawDoc, codecKind, onSavedRawDoc, bevyApi]);

  const applyTransform = useCallback(
    (
      obj: SceneObject,
      patch: { position?: [number, number, number]; rotationDeg?: [number, number, number]; scale?: [number, number, number] },
      opts?: { commitUndo?: boolean }
    ) => {
      if (!sceneDoc?.editable || obj.locked) return;
      const next = patchSceneObjectTransform(rawDoc, obj, patch, '2d', sceneDoc.rotationUnit);
      if (opts?.commitUndo === false) {
        if (pendingUndoBaseRef.current === null) pendingUndoBaseRef.current = rawDoc;
        setUndo((prev) => ({ ...prev, present: next }));
      } else {
        if (pendingUndoBaseRef.current !== null) {
          const base = pendingUndoBaseRef.current;
          pendingUndoBaseRef.current = null;
          setUndo((prev) => ({
            past: [...prev.past, base].slice(-50),
            present: next,
            future: [],
          }));
        } else {
          commitDoc(next);
        }
      }
      broadcastLiveTransform({
        file: fileRel,
        entityId: obj.id,
        kind: obj.kind,
        position: patch.position ? [patch.position[0], patch.position[1]] : [obj.position[0], obj.position[1]],
        rotation: patch.rotationDeg ? [patch.rotationDeg[2]] : [obj.rotationDeg[2]],
        scale: patch.scale ? [patch.scale[0], patch.scale[1]] : [obj.scale[0], obj.scale[1]],
        forwardToBevy: bevyApi.connected,
      });
    },
    [sceneDoc, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const handleAddObject = useCallback(
    (spec: {
      idPrefix: string;
      label: string;
      kind: string;
      asset?: string;
      shape?: SceneProxyShape;
      color?: string;
      extra?: Record<string, unknown>;
      position?: [number, number];
    }) => {
      if (!sceneDoc?.editable) return;
      const cx = spec.position ? Math.round(spec.position[0]) : Math.round((bounds.minX + bounds.maxX) / 2);
      const cy = spec.position ? Math.round(spec.position[1]) : Math.round((bounds.minY + bounds.maxY) / 2);
      const { position: _ignoredPos, ...restSpec } = spec;
      const { nextDoc, newId } = addSceneObject(rawDoc, sceneDoc, {
        ...restSpec,
        position: [cx, cy, 0],
      });
      commitDoc(nextDoc);
      selectSingle(newId);
    },
    [sceneDoc, rawDoc, bounds.minX, bounds.maxX, bounds.minY, bounds.maxY, commitDoc, selectSingle]
  );

  const handlePropertyEdit = useCallback(
    (obj: SceneObject, key: string, value: unknown) => {
      if (!sceneDoc?.editable) return;
      commitDoc(patchSceneObjectProperty(rawDoc, obj, key, value));
      broadcastLiveTransform({
        file: fileRel,
        entityId: obj.id,
        kind: obj.kind,
        props: { [key]: value },
        forwardToBevy: bevyApi.connected,
      });
    },
    [sceneDoc, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const handleBatchPropertyEdit = useCallback(
    (targets: SceneObject[], key: string, value: unknown) => {
      if (!sceneDoc?.editable || targets.length === 0) return;
      commitDoc(patchSceneObjectsProperty(rawDoc, targets, key, value));
      for (const obj of targets) {
        broadcastLiveTransform({
          file: fileRel,
          entityId: obj.id,
          kind: obj.kind,
          props: { [key]: value },
          forwardToBevy: bevyApi.connected,
        });
      }
    },
    [sceneDoc, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const handleBatchOffset = useCallback(
    (targets: SceneObject[], delta: [number, number, number]) => {
      if (!sceneDoc?.editable || targets.length === 0) return;
      const unlocked = targets.filter((o) => !o.locked);
      if (unlocked.length === 0) return;
      const next = patchSceneObjectsTransform(
        rawDoc,
        unlocked,
        (o) => ({ position: [o.position[0] + delta[0], o.position[1] + delta[1], 0] }),
        '2d',
        sceneDoc.rotationUnit
      );
      commitDoc(next);
      for (const obj of unlocked) {
        broadcastLiveTransform({
          file: fileRel,
          entityId: obj.id,
          kind: obj.kind,
          position: [obj.position[0] + delta[0], obj.position[1] + delta[1]],
          forwardToBevy: bevyApi.connected,
        });
      }
    },
    [sceneDoc, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const handleBatchAlign = useCallback(
    (targets: SceneObject[], axis: 0 | 1 | 2, mode: 'min' | 'center' | 'max') => {
      if (!sceneDoc?.editable || targets.length < 2) return;
      commitDoc(alignSceneObjects(rawDoc, targets, axis, mode, '2d', sceneDoc.rotationUnit));
    },
    [sceneDoc, rawDoc, commitDoc]
  );

  const handleBatchDistribute = useCallback(
    (targets: SceneObject[], axis: 0 | 1 | 2) => {
      if (!sceneDoc?.editable || targets.length < 3) return;
      commitDoc(distributeSceneObjects(rawDoc, targets, axis, '2d', sceneDoc.rotationUnit));
    },
    [sceneDoc, rawDoc, commitDoc]
  );

  const handleDuplicate = useCallback(
    (obj: SceneObject) => {
      if (!sceneDoc?.editable) return;
      const { nextDoc, newId } = duplicateSceneObject(rawDoc, obj, [snapStep, snapStep, 0], '2d', sceneDoc.rotationUnit);
      commitDoc(nextDoc);
      selectSingle(newId);
    },
    [sceneDoc, rawDoc, commitDoc, snapStep, selectSingle]
  );

  const handleBatchDuplicate = useCallback(
    (targets: SceneObject[]) => {
      if (!sceneDoc?.editable || targets.length === 0) return;
      if (targets.length === 1) {
        handleDuplicate(targets[0]);
        return;
      }
      const { nextDoc, newIds } = duplicateSceneObjects(
        rawDoc,
        targets,
        [snapStep, snapStep, 0],
        '2d',
        sceneDoc.rotationUnit
      );
      commitDoc(nextDoc);
      setSelectedPinId(null);
      setSelectedIds(newIds);
      setSelectionAnchorId(newIds[newIds.length - 1] || null);
    },
    [sceneDoc, rawDoc, commitDoc, snapStep, handleDuplicate]
  );

  const handleDelete = useCallback(
    (obj: SceneObject) => {
      if (!sceneDoc?.editable) return;
      commitDoc(deleteSceneObject(rawDoc, obj));
      clearSelection();
    },
    [sceneDoc, rawDoc, commitDoc, clearSelection]
  );

  const handleBatchDelete = useCallback(
    (targets: SceneObject[]) => {
      if (!sceneDoc?.editable || targets.length === 0) return;
      if (targets.length === 1) {
        handleDelete(targets[0]);
        return;
      }
      commitDoc(deleteSceneObjects(rawDoc, targets));
      clearSelection();
    },
    [sceneDoc, rawDoc, commitDoc, handleDelete, clearSelection]
  );

  const handleBatchToggleHide = useCallback((targets: SceneObject[], hide: boolean) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      for (const o of targets) {
        if (hide) next.add(o.id);
        else next.delete(o.id);
      }
      return next;
    });
  }, []);

  const openGroupAssignFor = useCallback((targets: SceneObject[]) => {
    if (targets.length === 0) return;
    setGroupModalTargets(targets);
    setGroupModalOpen(true);
  }, []);

  const dropPinAt = useCallback(
    async (worldX: number, worldY: number) => {
      if (!sceneDoc) return;
      const pinId = `pin_${Date.now().toString(36)}`;
      const px = ppu > 1 ? Math.round(worldX * 100) / 100 : Math.round(worldX);
      const py = ppu > 1 ? Math.round(worldY * 100) / 100 : Math.round(worldY);
      let nearestLabel = '';
      let nearestDist = ppu > 1 ? 3.5 : 96;
      for (const o of objects) {
        if (o.tilemap || o.shape === 'camera') continue;
        const d = Math.hypot(o.position[0] - px, o.position[1] - py);
        if (d < nearestDist) {
          nearestDist = d;
          nearestLabel = o.label;
        }
      }
      const pin: LevelPin = {
        id: pinId,
        level: sceneDoc.id,
        room_id: nearestLabel ? `near ${nearestLabel}` : '',
        x: px,
        y: py,
        elevation: 0,
        status: 'open',
        category: 'layout',
        note: '',
        updated_at: new Date().toISOString(),
      };
      await ledgerApi.saveLevelPin(pin);
      setSelectedIds([]);
      setSelectionAnchorId(null);
      setSelectedPinId(pinId);
      setPinMode(false);
    },
    [sceneDoc, ledgerApi, ppu, objects]
  );

  const flaggedObjectStatusById = useMemo(() => {
    const map = new Map<string, 're-review' | 'edit' | 'redo'>();
    const prefix = sceneDoc?.id || fileRel;
    for (const o of objects) {
      const rev =
        ledgerApi.ledger.level_entity_reviews?.[`${prefix}::${o.kind}::${o.id}`] ||
        ledgerApi.ledger.level_entity_reviews?.[`${prefix}::${o.id}`];
      if (!rev) continue;
      if (rev.status === 're-review') map.set(o.id, 're-review');
      else if (rev.status === 'redo') map.set(o.id, 'redo');
      else if (rev.status === 'edit' || (rev.status !== 'approved' && rev.status !== 'deferred' && rev.note?.trim())) {
        map.set(o.id, 'edit');
      }
    }
    return map;
  }, [objects, sceneDoc?.id, fileRel, ledgerApi.ledger.level_entity_reviews]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return objects.filter(
      (o) =>
        (!flaggedOnly || flaggedObjectStatusById.has(o.id)) &&
        (!q ||
          o.id.toLowerCase().includes(q) ||
          o.label.toLowerCase().includes(q) ||
          o.kind.toLowerCase().includes(q) ||
          (o.group && o.group.toLowerCase().includes(q)))
    );
  }, [objects, search, flaggedOnly, flaggedObjectStatusById]);

  const groupedOutliner = useMemo(() => groupSceneObjects(filtered), [filtered]);

  const visibleOutlinerIds = useMemo(() => {
    if (!groupByKind || search.trim()) return filtered.map((o) => o.id);
    const ids: string[] = [];
    for (const grp of groupedOutliner) {
      if (!collapsedKinds.has(grp.key)) {
        for (const item of grp.items) ids.push(item.id);
      }
    }
    return ids;
  }, [groupByKind, search, filtered, groupedOutliner, collapsedKinds]);

  // Keyboard nudge, select-all, duplicate, delete, undo/save
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (sceneDoc?.editable) void handleSave();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
        if (!sceneDoc?.editable) return;
        e.preventDefault();
        setUndo((prev) => (e.shiftKey ? redoStep(prev) : undoStep(prev)));
        return;
      }
      if (inInput) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const allIds = filtered.filter((o) => !hiddenIds.has(o.id)).map((o) => o.id);
        setSelectedPinId(null);
        setSelectedIds(allIds);
        setSelectionAnchorId(allIds[allIds.length - 1] || null);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && selectedObjects.length > 0 && sceneDoc?.editable) {
        e.preventDefault();
        handleBatchDuplicate(selectedObjects);
        return;
      }
      if (e.key === 'Escape') {
        if (pinMode) setPinMode(false);
        else clearSelection();
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const lowerKey = e.key.toLowerCase();
        if (lowerKey === 'p') {
          setPinMode((v) => !v);
          return;
        }
        if (lowerKey === 'w' && sceneDoc?.editable) {
          setPinMode(false);
          return;
        }
        if (lowerKey === 'f') {
          fitToViewportRef.current();
          return;
        }
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedObjects.length > 0 && sceneDoc?.editable) {
        e.preventDefault();
        handleBatchDelete(selectedObjects);
        return;
      }
      if (selectedObjects.length === 0 || !sceneDoc?.editable) return;
      const step = e.shiftKey ? 1 : snapOn ? snapStep : 4;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleBatchOffset(selectedObjects, [-step, 0, 0]);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleBatchOffset(selectedObjects, [step, 0, 0]);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleBatchOffset(selectedObjects, [0, yUp ? step : -step, 0]);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleBatchOffset(selectedObjects, [0, yUp ? -step : step, 0]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleSave,
    selectedObjects,
    sceneDoc,
    snapOn,
    snapStep,
    filtered,
    hiddenIds,
    pinMode,
    clearSelection,
    handleBatchDuplicate,
    handleBatchDelete,
    handleBatchOffset,
    yUp,
  ]);

  const startDrag = (e: React.PointerEvent, obj: SceneObject, axis: GizmoAxis = 'xy', forceGroup?: SceneObject[]) => {
    if (e.button !== 0 || pinMode) return;
    e.stopPropagation();

    // Shift/Cmd/Ctrl+Click on an object toggles multi-selection instead of dragging
    if (!forceGroup && axis === 'xy' && (e.shiftKey || e.metaKey || e.ctrlKey)) {
      toggleSelectionId(obj.id);
      return;
    }

    let dragTargets: SceneObject[];
    if (forceGroup && forceGroup.length > 0) {
      dragTargets = forceGroup.filter((o) => !o.locked);
    } else if (selectedIdSet.has(obj.id) && selectedObjects.length > 1) {
      dragTargets = selectedObjects.filter((o) => !o.locked);
    } else {
      selectSingle(obj.id);
      dragTargets = obj.locked ? [] : [obj];
    }

    if (!sceneDoc?.editable || dragTargets.length === 0) return;

    const dragIdSet = new Set(dragTargets.map((o) => o.id));
    const startWorld = clientToWorld(e.clientX, e.clientY);
    const anchorOrigX = obj.position[0];
    const anchorOrigY = obj.position[1];
    let latestDx = 0;
    let latestDy = 0;
    let moved = false;
    setDragPreview({ ids: dragIdSet, axis, dx: 0, dy: 0 });

    const onMove = (ev: PointerEvent) => {
      const cur = clientToWorld(ev.clientX, ev.clientY);
      const useSnap = ev.shiftKey ? !snapOn : snapOn;
      let rawDx = axis === 'y' ? 0 : cur.x - startWorld.x;
      let rawDy = axis === 'x' ? 0 : cur.y - startWorld.y;
      if (useSnap) {
        if (axis !== 'y') rawDx = Math.round((anchorOrigX + rawDx) / snapStep) * snapStep - anchorOrigX;
        if (axis !== 'x') rawDy = Math.round((anchorOrigY + rawDy) / snapStep) * snapStep - anchorOrigY;
      } else {
        rawDx = Math.round(rawDx);
        rawDy = Math.round(rawDy);
      }
      if (rawDx !== latestDx || rawDy !== latestDy) {
        moved = true;
        latestDx = rawDx;
        latestDy = rawDy;
        setDragPreview({ ids: dragIdSet, axis, dx: rawDx, dy: rawDy });
        if (dragTargets.length === 1) {
          const single = dragTargets[0];
          broadcastLiveTransform(
            {
              file: fileRel,
              entityId: single.id,
              kind: single.kind,
              position: [single.position[0] + rawDx, single.position[1] + rawDy],
              forwardToBevy: bevyApi.connected,
            },
            { throttleMs: 50 }
          );
        }
      }
    };

    startWindowDrag(onMove, () => {
      setDragPreview(null);
      if (moved) {
        handleBatchOffset(dragTargets, [latestDx, latestDy, 0]);
      }
    });
  };

  const startMarquee = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || pinMode || !e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    const startPt = clientToWorld(e.clientX, e.clientY);
    let curPt = startPt;
    setMarquee({ x1: startPt.x, y1: startPt.y, x2: startPt.x, y2: startPt.y });

    const onMove = (ev: PointerEvent) => {
      curPt = clientToWorld(ev.clientX, ev.clientY);
      setMarquee({ x1: startPt.x, y1: startPt.y, x2: curPt.x, y2: curPt.y });
    };

    const onUp = (ev?: PointerEvent) => {
      setMarquee(null);
      const minX = Math.min(startPt.x, curPt.x);
      const maxX = Math.max(startPt.x, curPt.x);
      const minY = Math.min(startPt.y, curPt.y);
      const maxY = Math.max(startPt.y, curPt.y);
      if (Math.hypot(maxX - minX, maxY - minY) < 4) return;
      const hits = objects
        .filter((o) => {
          if (hiddenIds.has(o.id)) return false;
          if (o.shape === 'camera' && !showGameCam) return false;
          return o.position[0] >= minX && o.position[0] <= maxX && o.position[1] >= minY && o.position[1] <= maxY;
        })
        .map((o) => o.id);
      setSelectedPinId(null);
      if (ev?.metaKey || ev?.ctrlKey) {
        setSelectedIds((prev) => Array.from(new Set([...prev, ...hits])));
      } else {
        setSelectedIds(hits);
      }
      setSelectionAnchorId(hits[hits.length - 1] || null);
    };

    startWindowDrag(onMove, onUp);
  };

  const openObjectContextMenu = useCallback(
    (e: React.MouseEvent, obj: SceneObject) => {
      e.stopPropagation();
      const inCurrentMulti = selectedIdSet.has(obj.id) && selectedObjects.length > 1;
      const targets = inCurrentMulti ? selectedObjects : [obj];
      if (!inCurrentMulti) {
        selectSingle(obj.id);
      }
      const isMulti = targets.length > 1;
      const allHidden = targets.every((t) => hiddenIds.has(t.id));
      const allLocked = targets.every((t) => t.locked);
      const anyGrouped = targets.some((t) => Boolean(t.group));
      const countLabel = isMulti ? `${targets.length} Objects` : 'Object';

      ctxMenu.openMenu(
        e,
        [
          {
            id: 'dup',
            label: isMulti ? `Duplicate ${targets.length} Objects` : 'Duplicate',
            shortcut: '⌘D',
            disabled: !sceneDoc?.editable,
            onSelect: () => handleBatchDuplicate(targets),
          },
          {
            id: 'add-group',
            label: 'Add to Group…',
            disabled: !sceneDoc?.editable,
            separatorBefore: true,
            onSelect: () => openGroupAssignFor(targets),
          },
          ...existingGroups
            .filter((g) => !targets.every((t) => t.group === g))
            .slice(0, 4)
            .map((g) => ({
              id: `move-group-${g}`,
              label: `Move to "${g}"`,
              disabled: !sceneDoc?.editable,
              onSelect: () => handleBatchPropertyEdit(targets, 'group', g),
            })),
          ...(anyGrouped
            ? [
                {
                  id: 'remove-group',
                  label: 'Remove from Group',
                  disabled: !sceneDoc?.editable,
                  onSelect: () => handleBatchPropertyEdit(targets, 'group', undefined),
                },
              ]
            : []),
          {
            id: 'vis',
            label: allHidden ? `Show ${countLabel}` : `Hide ${countLabel}`,
            separatorBefore: true,
            onSelect: () => handleBatchToggleHide(targets, !allHidden),
          },
          {
            id: 'lock',
            label: allLocked ? `Unlock ${countLabel}` : `Lock ${countLabel}`,
            disabled: !sceneDoc?.editable,
            onSelect: () => handleBatchPropertyEdit(targets, 'locked', !allLocked),
          },
          ...(!isMulti
            ? [
                {
                  id: 'select-same-kind',
                  label: `Select All "${obj.kind}"`,
                  separatorBefore: true,
                  onSelect: () => {
                    const sameIds = objects.filter((o) => o.kind === obj.kind && !hiddenIds.has(o.id)).map((o) => o.id);
                    setSelectedPinId(null);
                    setSelectedIds(sameIds);
                    setSelectionAnchorId(sameIds[sameIds.length - 1] || null);
                  },
                },
              ]
            : [
                {
                  id: 'align-x',
                  label: 'Align Center X',
                  separatorBefore: true,
                  disabled: !sceneDoc?.editable,
                  onSelect: () => handleBatchAlign(targets, 0, 'center'),
                },
                {
                  id: 'align-y',
                  label: 'Align Middle Y',
                  disabled: !sceneDoc?.editable,
                  onSelect: () => handleBatchAlign(targets, 1, 'center'),
                },
              ]),
          {
            id: 'copy-id',
            label: isMulti ? `Copy ${targets.length} Object IDs` : 'Copy Object ID',
            separatorBefore: true,
            onSelect: () => void copyClipboardText(targets.map((t) => t.id).join('\n')),
          },
          ...(!isMulti
            ? [
                {
                  id: 'copy-pos',
                  label: `Copy Position (${Math.round(obj.position[0])}, ${Math.round(obj.position[1])})`,
                  onSelect: () => void copyClipboardText(`${Math.round(obj.position[0])}, ${Math.round(obj.position[1])}`),
                },
              ]
            : []),
          {
            id: 'del',
            label: isMulti ? `Delete ${targets.length} Objects` : 'Delete Object',
            danger: true,
            disabled: !sceneDoc?.editable,
            separatorBefore: true,
            onSelect: () => handleBatchDelete(targets),
          },
        ],
        isMulti ? `${targets.length} Objects Selected` : obj.label
      );
    },
    [
      selectedIdSet,
      selectedObjects,
      selectSingle,
      hiddenIds,
      ctxMenu,
      sceneDoc?.editable,
      existingGroups,
      objects,
      handleBatchDuplicate,
      openGroupAssignFor,
      handleBatchPropertyEdit,
      handleBatchToggleHide,
      handleBatchAlign,
      handleBatchDelete,
    ]
  );

  const openGroupContextMenu = useCallback(
    (e: React.MouseEvent, grp: SceneObjectGroup) => {
      e.stopPropagation();
      const allHidden = grp.items.every((o) => hiddenIds.has(o.id));
      ctxMenu.openMenu(
        e,
        [
          {
            id: 'select-group',
            label: `Select All in "${grp.label}" (${grp.items.length})`,
            onSelect: () => {
              const ids = grp.items.map((o) => o.id);
              setSelectedPinId(null);
              setSelectedIds(ids);
              setSelectionAnchorId(ids[ids.length - 1] || null);
            },
          },
          {
            id: 'toggle-hide-group',
            label: allHidden ? `Show "${grp.label}"` : `Hide "${grp.label}"`,
            onSelect: () => handleBatchToggleHide(grp.items, !allHidden),
          },
          ...(grp.isCustomGroup
            ? [
                {
                  id: 'ungroup',
                  label: `Ungroup "${grp.label}"`,
                  disabled: !sceneDoc?.editable,
                  separatorBefore: true,
                  onSelect: () => handleBatchPropertyEdit(grp.items, 'group', undefined),
                },
              ]
            : []),
          {
            id: 'expand-all',
            label: 'Expand All Groups',
            separatorBefore: true,
            onSelect: () => setCollapsedKinds(new Set()),
          },
          {
            id: 'collapse-all',
            label: 'Collapse All Groups',
            onSelect: () => setCollapsedKinds(new Set(groupedOutliner.map((g) => g.key))),
          },
        ],
        `${grp.label} (${grp.items.length})`
      );
    },
    [hiddenIds, ctxMenu, sceneDoc?.editable, handleBatchToggleHide, handleBatchPropertyEdit, groupedOutliner]
  );

  const openCanvasContextMenu = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      const pt = clientToWorld(e.clientX, e.clientY);
      const wx = snapOn ? Math.round(pt.x / snapStep) * snapStep : Math.round(pt.x);
      const wy = snapOn ? Math.round(pt.y / snapStep) * snapStep : Math.round(pt.y);
      ctxMenu.openMenu(
        e,
        [
          {
            id: 'add-prop',
            label: 'Add Prop Here',
            disabled: !sceneDoc?.editable,
            onSelect: () => handleAddObject({ idPrefix: 'prop', label: 'New Prop', kind: 'prop', shape: 'box', position: [wx, wy] }),
          },
          {
            id: 'add-npc',
            label: 'Add NPC Here',
            disabled: !sceneDoc?.editable,
            onSelect: () => handleAddObject({ idPrefix: 'npc', label: 'New NPC', kind: 'npc', shape: 'capsule', color: '#f4c430', position: [wx, wy] }),
          },
          {
            id: 'add-light',
            label: 'Add Light Here',
            disabled: !sceneDoc?.editable,
            onSelect: () => handleAddObject({ idPrefix: 'light', label: 'Light', kind: 'light', shape: 'light', color: '#ff9438', position: [wx, wy] }),
          },
          {
            id: 'add-pin',
            label: 'Drop Spatial Pin Here',
            separatorBefore: true,
            onSelect: () => void dropPinAt(wx, wy),
          },
          {
            id: 'select-all',
            label: 'Select All Objects',
            shortcut: '⌘A',
            separatorBefore: true,
            onSelect: () => {
              const allIds = filtered.filter((o) => !hiddenIds.has(o.id)).map((o) => o.id);
              setSelectedPinId(null);
              setSelectedIds(allIds);
              setSelectionAnchorId(allIds[allIds.length - 1] || null);
            },
          },
          ...(hiddenIds.size > 0
            ? [
                {
                  id: 'show-all',
                  label: `Show All Hidden (${hiddenIds.size})`,
                  onSelect: () => setHiddenIds(new Set()),
                },
              ]
            : []),
          {
            id: 'fit-view',
            label: 'Fit View',
            separatorBefore: true,
            onSelect: fitToViewport,
          },
        ],
        `2D Canvas (${wx}, ${wy})`
      );
    },
    [snapOn, snapStep, ctxMenu, sceneDoc?.editable, handleAddObject, dropPinAt, filtered, hiddenIds, fitToViewport]
  );

  const openPinContextMenu = useCallback(
    (e: React.MouseEvent, pin: LevelPin) => {
      e.stopPropagation();
      setSelectedIds([]);
      setSelectedPinId(pin.id);
      ctxMenu.openMenu(
        e,
        [
          {
            id: 'toggle-pin',
            label: pin.status === 'open' ? 'Mark Pin Resolved' : 'Reopen Pin',
            onSelect: () =>
              void ledgerApi.saveLevelPin({
                ...pin,
                status: pin.status === 'open' ? 'resolved' : 'open',
              }),
          },
          {
            id: 'del-pin',
            label: 'Delete Pin',
            danger: true,
            separatorBefore: true,
            onSelect: () => {
              void ledgerApi.removeLevelPin(pin.id);
              setSelectedPinId(null);
            },
          },
        ],
        `Pin (${pin.x}, ${pin.y})`
      );
    },
    [ctxMenu, ledgerApi]
  );

  const handleOutlinerClick = useCallback(
    (e: React.MouseEvent, objId: string) => {
      if (e.shiftKey && selectionAnchorId) {
        const a = visibleOutlinerIds.indexOf(selectionAnchorId);
        const b = visibleOutlinerIds.indexOf(objId);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          const range = visibleOutlinerIds.slice(lo, hi + 1);
          setSelectedPinId(null);
          if (e.metaKey || e.ctrlKey) {
            setSelectedIds((prev) => Array.from(new Set([...prev, ...range])));
          } else {
            setSelectedIds(range);
          }
          return;
        }
      }
      if (e.metaKey || e.ctrlKey) {
        toggleSelectionId(objId);
        return;
      }
      selectSingle(objId);
    },
    [selectionAnchorId, visibleOutlinerIds, toggleSelectionId, selectSingle]
  );

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
      <SceneMapSwitcher
        allMapOptions={allMapOptions}
        activeMapKey={activeMapKey}
        onSelectMapKey={onSelectMapKey}
      />

      {onSelectReviewAlert && (
        <SceneReviewQueueStrip
          alerts={reviewAlerts}
          activeMapKey={activeMapKey}
          selectedAlertUid={
            selectedLevelNote
              ? `level_note:${selectedLevelNote.id}`
              : selectedPin
                ? `pin:${selectedPin.id}`
                : selectedObject
                  ? `entity:${sceneDoc?.id || fileRel}::${selectedObject.kind}::${selectedObject.id}`
                  : null
          }
          onSelectAlert={onSelectReviewAlert}
        />
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0, borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
            Objects ({filtered.length})
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            {flaggedObjectStatusById.size > 0 && (
              <button
                type="button"
                className={flaggedOnly ? 'active' : 'ghost'}
                data-testid="scene2d-filter-flagged"
                onClick={() => setFlaggedOnly((v) => !v)}
                title="Show only objects with review verdicts or notes"
                style={{ fontSize: 10, padding: '1px 6px', whiteSpace: 'nowrap' }}
              >
                Review ({flaggedObjectStatusById.size})
              </button>
            )}
            <button
              type="button"
              className={groupByKind ? 'active' : 'ghost'}
              data-testid="scene2d-toggle-group"
              onClick={() => setGroupByKind((v) => !v)}
              title="Group outliner items by object kind"
              style={{ fontSize: 10, padding: '1px 6px', whiteSpace: 'nowrap' }}
            >
              {groupByKind ? 'Grouped' : 'Flat'}
            </button>
          </div>
        </div>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter objects…" />
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {(() => {
            const renderRow = (obj: SceneObject) => {
              const isSel = selectedIdSet.has(obj.id);
              const revKey = `${sceneDoc?.id || fileRel}::${obj.kind}::${obj.id}`;
              const rev =
                ledgerApi.ledger.level_entity_reviews?.[revKey] ||
                ledgerApi.ledger.level_entity_reviews?.[`${sceneDoc?.id || fileRel}::${obj.id}`];
              return (
                <button
                  key={obj.id}
                  type="button"
                  data-testid={`scene2d-outliner-${obj.id}`}
                  className={isSel ? 'active' : 'ghost'}
                  onClick={(e) => handleOutlinerClick(e, obj.id)}
                  onContextMenu={(e) => openObjectContextMenu(e, obj)}
                  onMouseEnter={() => setHoveredObjId(obj.id)}
                  onMouseLeave={() => setHoveredObjId((prev) => (prev === obj.id ? null : prev))}
                  title={`${obj.label} (${obj.kind}) @ (${Math.round(obj.position[0])}, ${Math.round(obj.position[1])}) — Click to select, Shift/Cmd+Click to multi-select, Right-click for actions`}
                  style={{ justifyContent: 'space-between', textAlign: 'left', padding: '4px 6px', fontSize: 11.5, gap: 4 }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, overflow: 'hidden', flex: 1, minWidth: 0 }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: obj.color, flexShrink: 0, opacity: hiddenIds.has(obj.id) ? 0.3 : 1 }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: hiddenIds.has(obj.id) ? 0.45 : 1 }}>{obj.label}</span>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                    {rev && (rev.status !== 'unreviewed' || rev.note.trim()) ? (
                      <span className={`pill pill-${rev.status}`} style={{ fontSize: 9, padding: '0 4px' }}>
                        {rev.status}
                      </span>
                    ) : (
                      <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>
                        ({Math.round(obj.position[0])},{Math.round(obj.position[1])})
                      </span>
                    )}
                    <span
                      role="button"
                      tabIndex={-1}
                      title={hiddenIds.has(obj.id) ? 'Show in 2D viewport' : 'Hide in 2D viewport'}
                      data-testid={`scene2d-vis-${obj.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setHiddenIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(obj.id)) next.delete(obj.id);
                          else next.add(obj.id);
                          return next;
                        });
                      }}
                      style={{
                        fontSize: 11,
                        padding: '0 2px',
                        opacity: hiddenIds.has(obj.id) ? 1 : 0.45,
                        color: hiddenIds.has(obj.id) ? 'var(--accent-text)' : 'var(--text-muted)',
                        cursor: 'pointer',
                      }}
                    >
                      {hiddenIds.has(obj.id) ? '◌' : '◉'}
                    </span>
                    {sceneDoc?.editable && (
                      <span
                        role="button"
                        tabIndex={-1}
                        title={obj.locked ? 'Unlock transform' : 'Lock transform'}
                        data-testid={`scene2d-lock-${obj.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePropertyEdit(obj, 'locked', !obj.locked);
                        }}
                        style={{
                          fontSize: 10,
                          padding: '0 2px',
                          opacity: obj.locked ? 1 : 0.4,
                          color: obj.locked ? 'var(--status-edit)' : 'var(--text-muted)',
                          cursor: 'pointer',
                        }}
                      >
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <rect x="3" y="7" width="10" height="7" rx="1.5" />
                          {obj.locked ? <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /> : <path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1" />}
                        </svg>
                      </span>
                    )}
                  </span>
                </button>
              );
            };

            if (!groupByKind || search.trim()) {
              return filtered.map(renderRow);
            }
            return groupedOutliner.map((grp) => {
              const collapsed = collapsedKinds.has(grp.key);
              const grpHasReReview = grp.items.some((it) => flaggedObjectStatusById.get(it.id) === 're-review');
              const grpHasOpen = !grpHasReReview && grp.items.some((it) => flaggedObjectStatusById.has(it.id));
              return (
                <div key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 1, marginBottom: 4 }}>
                  <button
                    type="button"
                    className="ghost"
                    data-testid={`scene2d-group-${grp.key}`}
                    onClick={() =>
                      setCollapsedKinds((prev) => {
                        const next = new Set(prev);
                        if (next.has(grp.key)) next.delete(grp.key);
                        else next.add(grp.key);
                        return next;
                      })
                    }
                    onContextMenu={(e) => openGroupContextMenu(e, grp)}
                    title={`Click to ${collapsed ? 'expand' : 'collapse'} · Right-click for group actions`}
                    style={{
                      justifyContent: 'space-between',
                      padding: '4px 6px',
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: grp.isCustomGroup ? 'var(--accent-text)' : 'var(--text-tertiary)',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
                      <span>{collapsed ? '▸' : '▾'}</span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{grp.label}</span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                      {(grpHasReReview || grpHasOpen) && (
                        <span
                          title={grpHasReReview ? 'Contains item ready to verify' : 'Contains flagged item'}
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            background: grpHasReReview ? 'var(--accent-cyan)' : 'var(--status-edit)',
                          }}
                        />
                      )}
                      <span className="mono">{grp.items.length}</span>
                    </span>
                  </button>
                  {!collapsed && grp.items.map(renderRow)}
                </div>
              );
            });
          })()}
        </div>
      </div>
    </div>
  );

  const centerPane = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div
        style={{
          padding: '5px 8px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '4px 6px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 }}>
          <strong style={{ fontSize: 12.5 }}>{sceneDoc?.name || fileRel}</strong>
          {sceneDoc?.editable && (
            <button
              type="button"
              className={!pinMode ? 'active' : 'ghost'}
              onClick={() => setPinMode(false)}
              style={{ fontSize: 11, padding: '3px 6px' }}
            >
              Move (W)
            </button>
          )}
          <button
            type="button"
            className={pinMode || !sceneDoc?.editable ? 'primary' : 'ghost'}
            onClick={() => setPinMode((v) => !v)}
            style={{ fontSize: 11, padding: '3px 6px' }}
          >
            {pinMode ? 'Click to Pin…' : '+ Pin (P)'}
          </button>
          {sceneDoc?.editable && (
            <PopoverMenu label="+ Add" align="left" width={235} closeOnSelect title="Add a 2D entity, camera, or sprite to this scene">
              <div className="section-heading">
                2D Helpers
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene2d-add-camera"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'camera',
                      label: 'Game Camera',
                      kind: 'camera',
                      shape: 'camera',
                      color: '#58d1eb',
                      extra: { width: 960, height: 540, zoom: 1 },
                    })
                  }
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="1.5" y="4" width="9" height="8" rx="1.5" />
                    <path d="M10.5 6.5L14.5 4.5v7l-4-2" />
                  </svg>
                  <span>Camera</span>
                </button>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene2d-add-spawn"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'spawn',
                      label: 'Spawn Point',
                      kind: 'spawn',
                      shape: 'spawn',
                      color: '#3fb950',
                    })
                  }
                >
                  ⚑ Spawn
                </button>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene2d-add-npc"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'npc',
                      label: 'NPC / Marker',
                      kind: 'npc',
                      shape: 'marker',
                      color: '#f2c14e',
                    })
                  }
                >
                  ◆ NPC
                </button>
                <button
                  type="button"
                  className="ghost"
                  data-testid="scene2d-add-prop"
                  style={{ justifyContent: 'flex-start', fontSize: 11.5, padding: '4px 7px' }}
                  onClick={() =>
                    handleAddObject({
                      idPrefix: 'prop',
                      label: 'Prop',
                      kind: 'prop',
                      shape: 'box',
                      color: '#9aa6bc',
                    })
                  }
                >
                  ▭ Prop
                </button>
              </div>
              {(() => {
                const sprites = (ledgerApi.items || [])
                  .filter((it) => it.modality === 'visual' && /\.(png|jpg|jpeg|webp)$/i.test(it.rel))
                  .slice(0, 12);
                if (sprites.length === 0) return null;
                return (
                  <>
                    <div
                      className="section-heading"
                      style={{
                        borderTop: '1px solid var(--border-subtle)',
                        paddingTop: 6,
                        marginTop: 2,
                      }}
                    >
                      Project Sprites ({sprites.length})
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 160, overflowY: 'auto' }}>
                      {sprites.map((sp) => {
                        const baseName = sp.rel.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
                        const label = baseName.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
                        return (
                          <button
                            key={sp.rel}
                            type="button"
                            className="ghost"
                            style={{ justifyContent: 'space-between', fontSize: 11, padding: '3px 7px', textAlign: 'left' }}
                            onClick={() =>
                              handleAddObject({
                                idPrefix: baseName,
                                label,
                                kind: 'prop',
                                asset: sp.rel,
                              })
                            }
                          >
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
                            <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>png</span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                );
              })()}
            </PopoverMenu>
          )}
          {sceneDoc?.editable && (
            <button
              type="button"
              className={snapOn ? 'active' : 'ghost'}
              onClick={() => setSnapOn((v) => !v)}
              style={{ fontSize: 11, padding: '3px 7px' }}
            >
              Snap {snapOn ? `${snapStep}px` : 'Off'}
            </button>
          )}
          <button
            type="button"
            data-testid="scene2d-toggle-gamecam"
            className={showGameCam ? 'active' : 'ghost'}
            onClick={() => setShowGameCam((v) => !v)}
            style={{ fontSize: 11, padding: '3px 7px' }}
            title="Toggle 2D Game Camera viewport frame"
          >
            Cam
          </button>
          <button
            type="button"
            data-testid="scene2d-toggle-labels"
            className={labelMode !== 'off' ? 'active' : 'ghost'}
            onClick={() =>
              setLabelMode((m) => (m === 'auto' ? 'all' : m === 'all' ? 'selected' : m === 'selected' ? 'off' : 'auto'))
            }
            style={{ fontSize: 11, padding: '3px 7px' }}
            title="Cycle 2D viewport label density (Auto declutters dense maps >20 objects)"
          >
            Labels: {labelMode === 'auto' ? (objects.length > 20 ? 'Focus' : 'Auto') : labelMode === 'all' ? 'All' : labelMode === 'selected' ? 'Selected' : 'Off'}
          </button>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              flexShrink: 0,
              paddingLeft: 6,
              marginLeft: 2,
              borderLeft: '1px solid var(--border-subtle)',
            }}
          >
            <span
              style={{
                fontSize: 11,
                fontWeight: 500,
                color: 'var(--text-tertiary)',
                whiteSpace: 'nowrap',
              }}
            >
              View
            </span>
            <div
              style={{
                display: 'inline-flex',
                flexShrink: 0,
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-subtle)',
                overflow: 'hidden',
              }}
              role="group"
              aria-label="2D scene view mode"
            >
              <button
                type="button"
                data-testid="view-mode-textured"
                className={viewMode === 'textured' ? 'active' : 'ghost'}
                onClick={() => handleSetViewMode('textured')}
                style={{ border: 'none', borderRadius: 0, padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
              >
                WYSIWYG
              </button>
              <button
                type="button"
                data-testid="view-mode-blueprint"
                className={viewMode === 'blueprint' ? 'active' : 'ghost'}
                onClick={() => handleSetViewMode('blueprint')}
                style={{ border: 'none', borderRadius: 0, padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
              >
                Blueprint
              </button>
            </div>
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {statusMsg && <span style={{ fontSize: 11, color: 'var(--status-approved)' }}>{statusMsg}</span>}
          {sceneDoc?.editable && (
            <>
              <button type="button" className="ghost" disabled={undo.past.length === 0} onClick={() => setUndo((p) => undoStep(p))} style={{ fontSize: 11, padding: '3px 6px' }}>
                Undo
              </button>
              <button type="button" className="ghost" disabled={undo.future.length === 0} onClick={() => setUndo((p) => redoStep(p))} style={{ fontSize: 11, padding: '3px 6px' }}>
                Redo
              </button>
              {isDirty && (
                <button type="button" className="ghost" onClick={() => setUndo(createUndoState(savedSnapshot))} style={{ fontSize: 11, padding: '3px 6px' }}>
                  Revert
                </button>
              )}
              <button
                type="button"
                data-testid="scene-save-btn"
                className={isDirty ? 'primary' : ''}
                disabled={!isDirty || saving}
                onClick={() => void handleSave()}
                style={{ fontSize: 11.5, padding: '3px 10px' }}
              >
                {saving ? 'Saving…' : isDirty ? 'Save*' : 'Saved'}
              </button>
            </>
          )}
        </div>
      </div>

      {sceneDoc && !sceneDoc.editable && (
        <div
          data-testid="scene-readonly-banner"
          style={{
            padding: '7px 12px',
            background: 'var(--bg-elevated)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
              {isGodotTscn
                ? 'Read-only Godot .tscn scene'
                : isUnityMirror
                  ? 'Read-only Unity mirror'
                  : 'Read-only scene mirror'}
            </span>
            <span style={{ color: 'var(--text-tertiary)' }}>
              {sceneDoc.sourceScene ? (
                <>
                  {isGodotTscn ? 'Direct read of ' : 'Snapshot of '}
                  <span className="mono" style={{ color: 'var(--text-secondary)' }}>{sceneDoc.sourceScene}</span> ·{' '}
                </>
              ) : null}
              Drop pins or verdicts for your agent
              {isGodotTscn ? ', or edit directly in Godot Editor.' : isUnityMirror ? ', or edit directly in Unity.' : '.'}
            </span>
          </div>
          {isGodotTscn && onOpenGodotEditor && (
            <button
              type="button"
              data-testid="scene-open-godot-btn"
              onClick={onOpenGodotEditor}
              style={{ fontSize: 11.5, padding: '3px 9px', flexShrink: 0 }}
            >
              Open in Godot ↗
            </button>
          )}
          {isUnityMirror && onOpenUnityEditor && (
            <button
              type="button"
              data-testid="scene-open-unity-btn"
              onClick={onOpenUnityEditor}
              style={{ fontSize: 11.5, padding: '3px 9px', flexShrink: 0 }}
            >
              Open in Unity ↗
            </button>
          )}
        </div>
      )}

      <ExternalEditBanner guard={externalGuard} fileLabel={fileRel} />

      <div ref={stageWrapRef} style={{ flex: 1, minHeight: 0 }}>
        <CanvasStage
          backdrop={backdrop}
          onBackdropChange={setBackdrop}
          zoom={zoom}
          onZoomChange={setZoom}
          toolbarExtra={
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              {isUnityMirror && (
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
                  Unity 2D (X, Y) · Y-up
                </span>
              )}
              <button
                type="button"
                className="ghost"
                onClick={fitToViewport}
                style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
                title="Fit entire 2D scene into viewport"
              >
                Fit
              </button>
            </div>
          }
        >
          <svg
            ref={svgRef}
            data-testid="scene2d-svg"
            width={svgWidth}
            height={svgHeight}
            viewBox={`0 0 ${svgBoundsW} ${svgBoundsH}`}
            onPointerDown={startMarquee}
            onContextMenu={openCanvasContextMenu}
            onClick={async (e) => {
              if (pinMode && sceneDoc) {
                const pt = clientToWorld(e.clientX, e.clientY);
                await dropPinAt(pt.x, pt.y);
                return;
              }
              if (e.target === svgRef.current && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
                clearSelection();
              }
            }}
            style={{
              background: '#0b0e14',
              border: '1px solid var(--border-subtle)',
              borderRadius: 8,
              cursor: pinMode ? 'crosshair' : 'default',
              overflow: 'visible',
            }}
          >
            <defs data-testid={viewMode === 'textured' ? 'scene2d-wysiwyg-defs' : 'scene2d-blueprint-defs'}>
              {viewMode === 'textured' && floorAssetRel && (
                <pattern
                  id="scene2d-floor-pat"
                  patternUnits="userSpaceOnUse"
                  x={sceneRect ? toSvgX(sceneRect.x) : 0}
                  y={sceneRect ? toSvgY(sceneRect.y) : 0}
                  width={sceneDoc?.tileSize ?? 64}
                  height={sceneDoc?.tileSize ?? 64}
                >
                  <image
                    href={assetUrl(floorAssetRel)}
                    width={sceneDoc?.tileSize ?? 64}
                    height={sceneDoc?.tileSize ?? 64}
                    preserveAspectRatio="none"
                    style={{ imageRendering: 'pixelated' }}
                  />
                </pattern>
              )}
              {viewMode === 'textured' &&
                objects
                  .filter((o) => o.tiledTexture && o.assetRel && /\.(png|jpg|jpeg|webp|gif|svg)$/i.test(o.assetRel))
                  .map((o) => {
                    const patTile = Math.min(64, Math.max(16, sceneDoc?.tileSize ?? 64));
                    return (
                      <pattern
                        key={`tex-${o.id}`}
                        id={`scene2d-obj-tex-${o.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`}
                        patternUnits="userSpaceOnUse"
                        width={patTile}
                        height={patTile}
                      >
                        <image
                          href={assetUrl(o.assetRel!)}
                          width={patTile}
                          height={patTile}
                          preserveAspectRatio="none"
                          style={{ imageRendering: 'pixelated' }}
                        />
                      </pattern>
                    );
                  })}
              {viewMode === 'blueprint' && (
                <pattern
                  id="scene2d-blueprint-grid"
                  patternUnits="userSpaceOnUse"
                  x={sceneRect ? toSvgX(sceneRect.x) : toSvgX(0)}
                  y={sceneRect ? (yUp ? toSvgY(sceneRect.y + sceneRect.h) : toSvgY(sceneRect.y)) : toSvgY(0)}
                  width={Math.max(16, (sceneDoc?.unitSize ?? 32) * ppu)}
                  height={Math.max(16, (sceneDoc?.unitSize ?? 32) * ppu)}
                >
                  <path
                    d={`M ${Math.max(16, (sceneDoc?.unitSize ?? 32) * ppu)} 0 L 0 0 0 ${Math.max(16, (sceneDoc?.unitSize ?? 32) * ppu)}`}
                    fill="none"
                    stroke="rgba(244, 239, 230, 0.06)"
                    strokeWidth={1}
                  />
                </pattern>
              )}
            </defs>

            {/* Scene Floor / Bounds Backdrop */}
            {sceneRect ? (
              <g pointerEvents="none" data-testid="scene2d-floor-bounds">
                <rect
                  x={toSvgX(sceneRect.x)}
                  y={yUp ? toSvgY(sceneRect.y + sceneRect.h) : toSvgY(sceneRect.y)}
                  width={sceneRect.w * ppu}
                  height={sceneRect.h * ppu}
                  fill={
                    viewMode === 'textured' && floorAssetRel
                      ? 'url(#scene2d-floor-pat)'
                      : viewMode === 'blueprint'
                        ? 'url(#scene2d-blueprint-grid)'
                        : '#121620'
                  }
                  stroke={viewMode === 'textured' ? '#0f172a' : 'rgba(244, 239, 230, 0.22)'}
                  strokeWidth={viewMode === 'textured' ? 6 : 1.5}
                  strokeDasharray={viewMode === 'blueprint' ? '6 4' : undefined}
                />
              </g>
            ) : viewMode === 'textured' && floorAssetRel ? (
              <rect
                x={0}
                y={0}
                width={svgBoundsW}
                height={svgBoundsH}
                fill="url(#scene2d-floor-pat)"
                pointerEvents="none"
              />
            ) : viewMode === 'blueprint' ? (
              <rect
                x={0}
                y={0}
                width={svgBoundsW}
                height={svgBoundsH}
                fill="url(#scene2d-blueprint-grid)"
                pointerEvents="none"
              />
            ) : null}

            {renderOrderedObjects.map((obj) => {
              if (hiddenIds.has(obj.id)) return null;
              if (obj.shape === 'camera' && !showGameCam) return null;
              const isSel = selectedIdSet.has(obj.id);
              const isPrimarySel = obj.id === primarySelectedId;
              const isDraggingThis = Boolean(dragPreview?.ids.has(obj.id));
              const px = isDraggingThis && dragPreview ? obj.position[0] + dragPreview.dx : obj.position[0];
              const py = isDraggingThis && dragPreview ? obj.position[1] + dragPreview.dy : obj.position[1];
              const sx = toSvgX(px);
              const sy = toSvgY(py);
              const kindLower = obj.kind.toLowerCase();
              const defaultObjSize = ppu > 1 ? 1 : 32;
              const sw = (obj.size?.[0] ?? defaultObjSize) * Math.abs(obj.scale[0] || 1) * ppu;
              const sh = (obj.size?.[1] ?? defaultObjSize) * Math.abs(obj.scale[1] || 1) * ppu;
              const hasExplicitSize = Boolean(obj.size && (obj.size[0] > 0 || obj.size[1] > 0));
              const isOrthoCam =
                obj.shape === 'camera' &&
                (obj.rawObject.orthographic === true || typeof obj.rawObject.orthographicSize === 'number');
              const camH =
                obj.shape === 'camera'
                  ? isOrthoCam
                    ? Math.max(40, Number(obj.rawObject.orthographicSize ?? 5) * 2 * ppu)
                    : Math.max(60, (Number(obj.rawObject.height ?? 540) / Math.max(0.1, Number(obj.rawObject.zoom ?? 1))) * ppu)
                  : 0;
              const camW =
                obj.shape === 'camera'
                  ? isOrthoCam
                    ? Math.max(60, camH * Math.max(0.4, Math.min(4, Number(obj.rawObject.aspect ?? 16 / 9))))
                    : Math.max(80, (Number(obj.rawObject.width ?? 960) / Math.max(0.1, Number(obj.rawObject.zoom ?? 1))) * ppu)
                  : 0;
              const svgRot = scene2DRotationToSvgDeg(obj.rotationDeg[2] || 0, yUp);
              const flipScale = obj.flipX || obj.flipY ? `scale(${obj.flipX ? -1 : 1}, ${obj.flipY ? -1 : 1})` : undefined;
              const labelY =
                obj.shape === 'camera'
                  ? -camH / 2 - 8
                  : kindLower === 'building'
                    ? 4
                    : -Math.max(18, sh / 2 + 10);
              return (
                <g
                  key={obj.id}
                  data-testid={`scene2d-obj-${obj.id}`}
                  transform={`translate(${sx}, ${sy}) rotate(${svgRot})`}
                  onPointerDown={(e) => startDrag(e, obj)}
                  onContextMenu={(e) => openObjectContextMenu(e, obj)}
                  onMouseEnter={() => setHoveredObjId(obj.id)}
                  onMouseLeave={() => setHoveredObjId((prev) => (prev === obj.id ? null : prev))}
                  style={{ cursor: pinMode ? 'crosshair' : !sceneDoc?.editable ? 'pointer' : obj.locked ? 'not-allowed' : 'grab' }}
                >
                  {obj.tilemap && obj.tilemap.cells.length > 0 ? (
                    <g data-testid={`scene2d-tilemap-${obj.id}`}>
                      {(() => {
                        const tm = obj.tilemap!;
                        const cellW = tm.cellSize[0] * ppu;
                        const cellH = tm.cellSize[1] * ppu;
                        return tm.cells.map(([cx, cy, palIdx], idx) => {
                          const cellX = cx * cellW;
                          const cellY = yUp ? -(cy + 1) * cellH : cy * cellH;
                          const pal = tm.palette[palIdx];
                          if (viewMode === 'textured' && pal?.asset) {
                            if (pal.rect) {
                              const [rx, ry, rw, rh] = pal.rect;
                              return (
                                <svg
                                  key={idx}
                                  x={cellX}
                                  y={cellY}
                                  width={cellW + 0.5}
                                  height={cellH + 0.5}
                                  viewBox={`${rx} ${ry} ${rw} ${rh}`}
                                  overflow="hidden"
                                >
                                  <image
                                    href={assetUrl(pal.asset)}
                                    x={0}
                                    y={0}
                                    width={pal.texSize?.[0]}
                                    height={pal.texSize?.[1]}
                                    style={{ imageRendering: 'pixelated' }}
                                  />
                                </svg>
                              );
                            }
                            return (
                              <image
                                key={idx}
                                href={assetUrl(pal.asset)}
                                x={cellX}
                                y={cellY}
                                width={cellW + 0.5}
                                height={cellH + 0.5}
                                preserveAspectRatio="none"
                                style={{ imageRendering: 'pixelated' }}
                              />
                            );
                          }
                          return (
                            <rect
                              key={idx}
                              x={cellX}
                              y={cellY}
                              width={cellW}
                              height={cellH}
                              fill={pal?.color || obj.color || '#64748b'}
                              fillOpacity={viewMode === 'blueprint' ? 0.22 : 0.72}
                              stroke={isSel ? '#ffffff' : 'rgba(203, 213, 225, 0.35)'}
                              strokeWidth={isSel ? 1.5 : 0.8}
                            />
                          );
                        });
                      })()}
                      {isSel && (() => {
                        const tm = obj.tilemap!;
                        const cellW = tm.cellSize[0] * ppu;
                        const cellH = tm.cellSize[1] * ppu;
                        const bx = tm.origin[0] * cellW;
                        const by = yUp ? -(tm.origin[1] + tm.rows) * cellH : tm.origin[1] * cellH;
                        return (
                          <rect
                            x={bx - 2}
                            y={by - 2}
                            width={tm.cols * cellW + 4}
                            height={tm.rows * cellH + 4}
                            fill="none"
                            stroke="var(--accent)"
                            strokeWidth={2}
                            strokeDasharray="6 4"
                            rx={3}
                            pointerEvents="none"
                          />
                        );
                      })()}
                    </g>
                  ) : null}
                  {!obj.tilemap && isSel && !isPrimarySel && obj.shape !== 'camera' && (
                    <rect
                      x={-Math.max(16, sw / 2) - 5}
                      y={-Math.max(16, sh / 2) - 5}
                      width={Math.max(32, sw) + 10}
                      height={Math.max(32, sh) + 10}
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth={1.8}
                      strokeDasharray="4 3"
                      rx={5}
                      pointerEvents="none"
                    />
                  )}
                  {obj.tilemap ? null : obj.shape === 'camera' ? (
                    <>
                      <rect
                        x={-camW / 2}
                        y={-camH / 2}
                        width={camW}
                        height={camH}
                        fill="rgba(88, 209, 235, 0.06)"
                        stroke={isSel ? '#ffffff' : 'var(--accent-cyan)'}
                        strokeWidth={isSel ? 2.2 : 1.6}
                        strokeDasharray="8 5"
                        rx={4}
                      />
                      <line x1={-10} y1={0} x2={10} y2={0} stroke="var(--accent-cyan)" strokeWidth={1.5} />
                      <line x1={0} y1={-10} x2={0} y2={10} stroke="var(--accent-cyan)" strokeWidth={1.5} />
                      <circle r={5} fill="var(--accent-cyan)" stroke="#0a0c10" strokeWidth={1.5} />
                    </>
                  ) : viewMode === 'textured' ? (
                    (() => {
                      const hasImg = Boolean(obj.assetRel && /\.(png|jpg|jpeg|webp|gif|svg)$/i.test(obj.assetRel));
                      if (hasImg && obj.tiledTexture) {
                        const patId = `scene2d-obj-tex-${obj.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
                        return (
                          <>
                            <rect
                              x={-sw / 2}
                              y={-sh / 2}
                              width={sw}
                              height={sh}
                              fill="#64748b"
                              stroke={isSel ? '#ffffff' : '#cbd5e1'}
                              strokeWidth={isSel ? 3 : 2.5}
                              rx={4}
                            />
                            <rect
                              x={-sw / 2 + 6}
                              y={-sh / 2 + 6}
                              width={Math.max(8, sw - 12)}
                              height={Math.max(8, sh - 12)}
                              fill={`url(#${patId})`}
                              rx={2}
                            />
                          </>
                        );
                      }
                      if (hasImg && obj.spriteRect) {
                        const [rx, ry, rw, rh] = obj.spriteRect;
                        const drawW = Math.max(16, sw);
                        const drawH = Math.max(16, sh);
                        return (
                          <>
                            <g transform={flipScale}>
                              <svg
                                x={-drawW / 2}
                                y={-drawH / 2}
                                width={drawW}
                                height={drawH}
                                viewBox={`${rx} ${ry} ${rw} ${rh}`}
                                overflow="hidden"
                              >
                                <image
                                  href={assetUrl(obj.assetRel!)}
                                  x={0}
                                  y={0}
                                  width={obj.textureSize?.[0]}
                                  height={obj.textureSize?.[1]}
                                  style={{ imageRendering: 'pixelated' }}
                                />
                              </svg>
                            </g>
                            {isSel && (
                              <rect
                                x={-drawW / 2 - 3}
                                y={-drawH / 2 - 3}
                                width={drawW + 6}
                                height={drawH + 6}
                                fill="none"
                                stroke="#ffffff"
                                strokeWidth={2}
                                rx={4}
                              />
                            )}
                          </>
                        );
                      }
                      if (hasImg && obj.spriteFrame !== undefined && obj.frameSize) {
                        const [fw, fh] = obj.frameSize;
                        const drawW = Math.max(24, sw);
                        const drawH = Math.max(24, sh);
                        return (
                          <>
                            <g transform={flipScale}>
                              <svg
                                x={-drawW / 2}
                                y={-drawH / 2}
                                width={drawW}
                                height={drawH}
                                viewBox={`${obj.spriteFrame * fw} 0 ${fw} ${fh}`}
                                overflow="hidden"
                              >
                                <image
                                  href={assetUrl(obj.assetRel!)}
                                  x={0}
                                  y={0}
                                  style={{ imageRendering: 'pixelated' }}
                                />
                              </svg>
                            </g>
                            {isSel && (
                              <rect
                                x={-drawW / 2 - 3}
                                y={-drawH / 2 - 3}
                                width={drawW + 6}
                                height={drawH + 6}
                                fill="none"
                                stroke="#ffffff"
                                strokeWidth={2}
                                rx={4}
                              />
                            )}
                          </>
                        );
                      }
                      if (hasImg) {
                        return (
                          <>
                            <g transform={flipScale}>
                              <image
                                href={assetUrl(obj.assetRel!)}
                                x={-sw / 2}
                                y={-sh / 2}
                                width={sw}
                                height={sh}
                                style={{ imageRendering: 'pixelated' }}
                              />
                            </g>
                            {isSel && (
                              <rect
                                x={-sw / 2 - 3}
                                y={-sh / 2 - 3}
                                width={sw + 6}
                                height={sh + 6}
                                fill="none"
                                stroke="#ffffff"
                                strokeWidth={2}
                                rx={4}
                              />
                            )}
                          </>
                        );
                      }
                      if (kindLower === 'building' || kindLower === 'wall' || kindLower === 'structure') {
                        return (
                          <>
                            <rect
                              x={-sw / 2}
                              y={-sh / 2}
                              width={sw}
                              height={sh}
                              fill={obj.color}
                              fillOpacity={0.92}
                              stroke={isSel ? '#ffffff' : '#0f172a'}
                              strokeWidth={isSel ? 3 : 2}
                              rx={3}
                            />
                            {kindLower === 'building' && (
                              <rect
                                x={-sw / 2 - 4}
                                y={-sh / 2}
                                width={sw + 8}
                                height={Math.max(14, sh * 0.34)}
                                fill="#1e293b"
                                fillOpacity={0.85}
                                rx={2}
                              />
                            )}
                          </>
                        );
                      }
                      if (kindLower === 'portal' || kindLower === 'trigger' || kindLower === 'zone') {
                        return (
                          <rect
                            x={-sw / 2}
                            y={-sh / 2}
                            width={sw}
                            height={sh}
                            fill={obj.color}
                            fillOpacity={0.28}
                            stroke={isSel ? '#ffffff' : obj.color}
                            strokeWidth={isSel ? 2.5 : 2}
                            rx={3}
                          />
                        );
                      }
                      if (kindLower === 'light') {
                        const glowR = Math.max(26, Math.max(sw, sh));
                        return (
                          <>
                            <circle r={glowR} fill={obj.color} fillOpacity={0.22} />
                            <circle
                              r={7}
                              fill={obj.color}
                              stroke={isSel ? '#ffffff' : '#0a0c10'}
                              strokeWidth={isSel ? 2 : 1.4}
                            />
                          </>
                        );
                      }
                      if (kindLower === 'npc' || kindLower === 'player' || kindLower === 'enemy' || kindLower === 'boss') {
                        const r = Math.max(12, Math.min(22, Math.min(sw, sh) / 2));
                        return (
                          <>
                            <circle cx={0} cy={8} r={r + 2} fill={obj.color} fillOpacity={0.32} />
                            <circle
                              r={r}
                              fill={obj.color}
                              stroke={isSel ? '#ffffff' : '#f8fafc'}
                              strokeWidth={isSel ? 3 : 2}
                            />
                          </>
                        );
                      }
                      if (hasExplicitSize) {
                        return (
                          <rect
                            x={-sw / 2}
                            y={-sh / 2}
                            width={sw}
                            height={sh}
                            fill={obj.color}
                            fillOpacity={0.88}
                            stroke={isSel ? '#ffffff' : '#0f172a'}
                            strokeWidth={isSel ? 2.5 : 1.8}
                            rx={3}
                          />
                        );
                      }
                      return (
                        <>
                          <circle r={isSel ? 13 : 10} fill={obj.color} stroke={isSel ? '#ffffff' : '#0a0c10'} strokeWidth={isSel ? 2.5 : 1.8} />
                          <line x1={0} y1={0} x2={14} y2={0} stroke="#ffffff" strokeWidth={1.6} opacity={0.85} />
                        </>
                      );
                    })()
                  ) : hasExplicitSize &&
                    (kindLower === 'building' ||
                      kindLower === 'wall' ||
                      kindLower === 'structure' ||
                      kindLower === 'architecture' ||
                      kindLower === 'portal' ||
                      kindLower === 'trigger' ||
                      kindLower === 'prop' ||
                      kindLower === 'interactable') ? (
                    <>
                      <rect
                        x={-sw / 2}
                        y={-sh / 2}
                        width={sw}
                        height={sh}
                        fill={obj.color}
                        fillOpacity={0.14}
                        stroke={isSel ? '#ffffff' : obj.color}
                        strokeWidth={isSel ? 2.2 : 1.5}
                        strokeDasharray={kindLower === 'portal' || kindLower === 'trigger' ? '5 3' : undefined}
                        rx={3}
                      />
                      <circle r={3} fill={obj.color} />
                    </>
                  ) : (
                    <>
                      <circle r={isSel ? 13 : 10} fill={obj.color} stroke={isSel ? '#ffffff' : '#0a0c10'} strokeWidth={isSel ? 2.5 : 1.8} />
                      <line x1={0} y1={0} x2={14} y2={0} stroke="#ffffff" strokeWidth={1.6} opacity={0.85} />
                    </>
                  )}
                  {(() => {
                    if (obj.tilemap) return null;
                    const isHov = hoveredObjId === obj.id;
                    const showLabel =
                      labelMode === 'all' ||
                      (labelMode === 'auto' &&
                        (objects.length <= 20 ||
                          isSel ||
                          isHov ||
                          obj.shape === 'camera' ||
                          kindLower === 'building' ||
                          kindLower === 'portal' ||
                          kindLower === 'boss')) ||
                      (labelMode === 'selected' && (isSel || isHov));
                    if (!showLabel) return null;
                    return (
                      <text
                        x={0}
                        y={labelY}
                        textAnchor="middle"
                        dominantBaseline={kindLower === 'building' ? 'middle' : 'auto'}
                        fill={isSel || isHov ? '#ffffff' : kindLower === 'building' ? '#fef3c7' : '#eceff4'}
                        fontSize={isSel || isHov ? 11.5 : 10.5}
                        fontWeight={600}
                        style={{ paintOrder: 'stroke', stroke: '#0a0c10', strokeWidth: 3.2, strokeLinejoin: 'round' }}
                      >
                        {obj.label}
                      </text>
                    );
                  })()}
                </g>
              );
            })}

            {/* Live Running Game 2D Camera Overlay (only when matching active scene) */}
            {showGameCam && bevyApi.connected && bevyApi.snapshot?.camera && (() => {
              const lc = bevyApi.snapshot.camera;
              const posArr = Array.isArray(lc.position) ? (lc.position as unknown as number[]) : null;
              if (posArr && posArr.length >= 3) return null;
              const liveSceneId = (bevyApi.snapshot.level_id || '').trim().toLowerCase();
              const activeStem = fileRel.replace(/^.*\//, '').replace(/\.[^.]+$/, '').toLowerCase();
              const activeId = (sceneDoc?.id || activeStem).trim().toLowerCase();
              if (liveSceneId && liveSceneId !== 'default' && liveSceneId !== activeId && liveSceneId !== activeStem) {
                return null;
              }
              const camX = typeof lc.x === 'number' ? lc.x : posArr && posArr.length === 2 ? Number(posArr[0]) : 0;
              const camY = typeof lc.y === 'number' ? lc.y : posArr && posArr.length === 2 ? Number(posArr[1]) : 0;
              const zoomVal = Math.max(0.1, Number(lc.zoom || 1));
              const w = Number(lc.width || 960) / zoomVal;
              const h = Number(lc.height || 540) / zoomVal;
              const cx = toSvgX(camX);
              const cy = toSvgY(camY);
              return (
                <g data-testid="scene2d-live-camera" pointerEvents="none">
                  <rect
                    x={cx - w / 2}
                    y={cy - h / 2}
                    width={w}
                    height={h}
                    fill="rgba(63, 185, 80, 0.05)"
                    stroke="var(--status-approved)"
                    strokeWidth={1.6}
                    strokeDasharray="6 4"
                    rx={4}
                  />
                  <text x={cx - w / 2 + 8} y={cy - h / 2 + 14} fill="var(--status-approved)" fontSize={10} fontWeight={600}>
                    LIVE CAM · {Math.round(w)}×{Math.round(h)} · {zoomVal.toFixed(1)}×
                  </text>
                </g>
              );
            })()}

            {scenePins.map((pin) => (
              <g
                key={pin.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedIds([]);
                  setSelectedPinId(pin.id);
                }}
                onContextMenu={(e) => openPinContextMenu(e, pin)}
                style={{ cursor: 'pointer' }}
              >
                <circle
                  cx={toSvgX(pin.x)}
                  cy={toSvgY(pin.y)}
                  r={10}
                  fill={pin.status === 'open' ? 'var(--accent)' : 'var(--status-approved)'}
                  stroke="#fff"
                  strokeWidth={2}
                />
              </g>
            ))}

            {/* Shift+Drag Marquee Selection Rectangle */}
            {marquee && (
              <rect
                data-testid="scene2d-marquee"
                x={toSvgX(Math.min(marquee.x1, marquee.x2))}
                y={yUp ? toSvgY(Math.max(marquee.y1, marquee.y2)) : toSvgY(Math.min(marquee.y1, marquee.y2))}
                width={Math.abs(marquee.x2 - marquee.x1) * ppu}
                height={Math.abs(marquee.y2 - marquee.y1) * ppu}
                fill="var(--accent-soft)"
                stroke="var(--accent)"
                strokeWidth={1.5}
                strokeDasharray="6 4"
                pointerEvents="none"
              />
            )}

            {/* Gizmo2D mounted on single selected object OR centroid of multi-selection */}
            {!pinMode && sceneDoc?.editable && (() => {
              const movable = selectedObjects.filter((o) => !o.locked && !hiddenIds.has(o.id));
              if (movable.length === 0) return null;
              const avgX = movable.reduce((s, o) => s + o.position[0], 0) / movable.length;
              const avgY = movable.reduce((s, o) => s + o.position[1], 0) / movable.length;
              const activeDrag = dragPreview && movable.some((o) => dragPreview.ids.has(o.id)) ? dragPreview : null;
              const gx = activeDrag ? avgX + activeDrag.dx : avgX;
              const gy = activeDrag ? avgY + activeDrag.dy : avgY;
              const anchorObj = movable[movable.length - 1];
              return (
                <Gizmo2D
                  x={toSvgX(gx)}
                  y={toSvgY(gy)}
                  yUp={yUp}
                  size={44}
                  activeAxis={activeDrag ? activeDrag.axis : null}
                  coordLabel={
                    activeDrag
                      ? movable.length > 1
                        ? `Δx:${Math.round(activeDrag.dx)} Δy:${Math.round(activeDrag.dy)}`
                        : `x:${Math.round(gx)} y:${Math.round(gy)}`
                      : undefined
                  }
                  onAxisPointerDown={(e, axis) => startDrag(e, anchorObj, axis, movable)}
                />
              );
            })()}
          </svg>
        </CanvasStage>
      </div>
    </div>
  );

  const rightPane = (() => {
    if (selectedPin) {
      const pinHasFix = selectedPin.status === 'open' && Boolean(selectedPin.agent_fix?.summary);
      return (
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>Spatial Pin ({selectedPin.x}, {selectedPin.y})</strong>
            <span
              className={`pill ${
                selectedPin.status === 'open'
                  ? pinHasFix
                    ? 'pill-re-review'
                    : 'pill-edit'
                  : 'pill-approved'
              }`}
            >
              {pinHasFix ? 're-review' : selectedPin.status}
            </span>
          </div>
          {pinHasFix && (
            <AgentFixBanner
              status="re-review"
              agentFix={selectedPin.agent_fix}
              onApprove={() => void ledgerApi.saveLevelPin({ ...selectedPin, status: 'resolved' })}
              onReopen={() => void ledgerApi.saveLevelPin({ ...selectedPin, status: 'open', agent_fix: undefined })}
            />
          )}
          <DebouncedLedgerTextarea
            targetKey={`pin2d::${selectedPin.id}`}
            rows={4}
            value={selectedPin.note}
            onCommit={(val) => void ledgerApi.saveLevelPin({ ...selectedPin, note: val })}
            placeholder="Notes for agent…"
          />
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="primary"
              onClick={() =>
                void ledgerApi.saveLevelPin({
                  ...selectedPin,
                  status: selectedPin.status === 'open' ? 'resolved' : 'open',
                })
              }
            >
              {selectedPin.status === 'open' ? 'Resolve' : 'Reopen'}
            </button>
            <button type="button" className="ghost" onClick={() => { void ledgerApi.removeLevelPin(selectedPin.id); setSelectedPinId(null); }}>
              Delete Pin
            </button>
          </div>
        </div>
      );
    }
    if (selectedObjects.length > 1 && sceneDoc) {
      return (
        <MultiSelectionPanel
          dimension="2d"
          editable={sceneDoc.editable}
          objects={selectedObjects}
          existingGroups={existingGroups}
          hiddenIds={hiddenIds}
          onClearSelection={clearSelection}
          onSoloSelect={selectSingle}
          onRemoveFromSelection={(id) => setSelectedIds((prev) => prev.filter((x) => x !== id))}
          onBatchOffset={(delta) => handleBatchOffset(selectedObjects, delta)}
          onAlign={(axis, mode) => handleBatchAlign(selectedObjects, axis, mode)}
          onDistribute={(axis) => handleBatchDistribute(selectedObjects, axis)}
          onBatchDuplicate={() => handleBatchDuplicate(selectedObjects)}
          onBatchDelete={() => handleBatchDelete(selectedObjects)}
          onBatchToggleHide={(hide) => handleBatchToggleHide(selectedObjects, hide)}
          onBatchToggleLock={(lock) => handleBatchPropertyEdit(selectedObjects, 'locked', lock)}
          onBatchSetGroup={(groupName) => handleBatchPropertyEdit(selectedObjects, 'group', groupName)}
          onBatchSetProperty={(key, value) => handleBatchPropertyEdit(selectedObjects, key, value)}
        />
      );
    }
    if (selectedObject && sceneDoc) {
      const revKey = `${sceneDoc.id}::${selectedObject.kind}::${selectedObject.id}`;
      const rev = ledgerApi.ledger.level_entity_reviews?.[revKey] || {
        status: 'unreviewed' as ReviewStatus,
        tags: [],
        note: '',
        updated_at: '',
      };
      const hasUnityMeta = Boolean(
        selectedObject.hierarchyPath ||
          selectedObject.prefabPath ||
          selectedObject.tag ||
          selectedObject.layer ||
          selectedObject.components?.length
      );
      const excludeKeys =
        hasUnityMeta || selectedObject.tilemap || selectedObject.spriteRect
          ? new Set([
              'hierarchyPath',
              'hierarchy_path',
              'prefabPath',
              'prefab_path',
              'tag',
              'layer',
              'components',
              'tilemap',
              'spriteRect',
              'textureSize',
            ])
          : undefined;
      const hasActiveVerdict =
        rev.status === 're-review' ||
        rev.status === 'edit' ||
        rev.status === 'redo' ||
        Boolean(rev.agent_fix?.summary) ||
        Boolean(rev.note?.trim());
      const verdictSection = (
        <Disclosure
          key={`verdict-${selectedObject.id}-${hasActiveVerdict ? 'open' : 'closed'}`}
          title="Review Verdict & Notes for Agent"
          defaultOpen={!sceneDoc.editable || hasActiveVerdict}
        >
          <VerdictPanel
            title={selectedObject.label}
            subtitle={isUnityMirror ? 'Agent handoff note (includes Unity hierarchy & XY)' : 'Optional agent handoff note'}
            modality="level_entity"
            showTargetTier={false}
            status={rev.status}
            tags={rev.tags}
            note={rev.note}
            replies={rev.replies}
            onDeleteReply={(rep) =>
              void ledgerApi.deleteInboxItemReply(
                {
                  uid: `level_entity_reviews:${revKey}`,
                  bucket: rev.status === 're-review' ? 're-verify' : 'agent',
                  section: 'level_entity_reviews',
                  tabId: 'levels',
                  sectionLabel: 'World & Scene',
                  key: revKey,
                  title: revKey,
                  status: rev.status,
                  note: rev.note || '',
                  tags: rev.tags || [],
                },
                rep.id
              )
            }
            agentFix={rev.agent_fix}
            source={rev.source}
            onChange={(patch) => void ledgerApi.setLevelEntityVerdict({ key: revKey, ...patch })}
          />
        </Disclosure>
      );
      return (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {hasUnityMeta && (
            <div
              data-testid="scene-unity-object-meta"
              style={{
                padding: '10px 14px',
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--bg-elevated)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 11.5,
              }}
            >
              {selectedObject.hierarchyPath && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                    {selectedObject.hierarchyPath}
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    style={{ fontSize: 10.5, padding: '2px 6px', flexShrink: 0 }}
                    onClick={() => {
                      void copyClipboardText(selectedObject.hierarchyPath || '');
                      setStatusMsg('Copied Unity hierarchy path');
                      window.setTimeout(() => setStatusMsg(''), 1800);
                    }}
                  >
                    Copy
                  </button>
                </div>
              )}
              {selectedObject.prefabPath && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Prefab</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {selectedObject.prefabPath}
                  </span>
                </div>
              )}
              {(selectedObject.tag || selectedObject.layer) && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Tag / Layer</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                    {[selectedObject.tag, selectedObject.layer].filter(Boolean).join(' · ')}
                  </span>
                </div>
              )}
              {selectedObject.tilemap && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Tilemap</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                    {selectedObject.tilemap.cols}×{selectedObject.tilemap.rows} ({selectedObject.tilemap.cells.length} tiles)
                  </span>
                </div>
              )}
              {selectedObject.components && selectedObject.components.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                  {selectedObject.components.map((comp) => (
                    <span key={comp} className="pill pill-unreviewed mono" style={{ fontSize: 10, padding: '1px 6px' }}>
                      {comp}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {!sceneDoc.editable && (
            <div style={{ padding: '0 14px 10px', borderBottom: '1px solid var(--border-subtle)' }}>
              {verdictSection}
            </div>
          )}
          <ObjectPropertyEditor
            title={selectedObject.label}
            subtitle={`${selectedObject.kind} · ${fileRel}`}
            dimension="2d"
            editable={sceneDoc.editable}
            readOnlyReason={sceneDoc.readOnlyReason}
            position={[selectedObject.position[0], selectedObject.position[1]]}
            rotationDeg={[selectedObject.rotationDeg[2]]}
            scale={[selectedObject.scale[0], selectedObject.scale[1]]}
            basicProps={extractBasicProperties(selectedObject.rawObject, excludeKeys)}
            rawObject={selectedObject.rawObject}
            fieldContext={fieldContext}
            draftData={rawDoc}
            recordPathPrefix={selectedObject.sourcePath}
            siblingObjects={objects.map((o) => o.rawObject)}
            onPositionChange={(next, commit) =>
              applyTransform(selectedObject, { position: [next[0] ?? 0, next[1] ?? 0, 0] }, { commitUndo: commit !== false })
            }
            onRotationChange={(next, commit) =>
              applyTransform(selectedObject, { rotationDeg: [0, 0, next[0] ?? 0] }, { commitUndo: commit !== false })
            }
            onScaleChange={(next, commit) =>
              applyTransform(selectedObject, { scale: [next[0] ?? 1, next[1] ?? 1, 1] }, { commitUndo: commit !== false })
            }
            onPropertyChange={(key, val) => handlePropertyEdit(selectedObject, key, val)}
            onDuplicate={() => handleDuplicate(selectedObject)}
            onDelete={() => handleDelete(selectedObject)}
          />
          {sceneDoc.editable && (
            <div style={{ padding: '0 14px 12px' }}>
              {verdictSection}
            </div>
          )}
        </div>
      );
    }
    if (selectedLevelNote) {
      return (
        <SceneLevelNoteInspector
          note={selectedLevelNote}
          sceneLabel={sceneDoc?.name || fileRel}
          ledgerApi={ledgerApi}
          onClose={() => onClearLevelNote?.()}
        />
      );
    }
    return (
      <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>2D Scene — {sceneDoc?.name || fileRel}</strong>
          <button type="button" className="ghost" style={{ fontSize: 11 }} onClick={onCopySetupPrompt}>
            {copiedPrompt ? 'Copied!' : 'Setup Prompt'}
          </button>
        </div>
        {sceneDoc && !sceneDoc.editable ? (
          <>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              This 2D scene is a <strong>read-only mirror</strong>
              {isUnityMirror ? ' exported from Unity' : ''}. Click any object to inspect its hierarchy path and{' '}
              {isUnityMirror ? 'Unity-native (X, Y) coordinates' : 'properties'}, or press <strong>+ Pin (P)</strong> to leave spatial feedback for your coding agent.
            </p>
            <div>
              <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 4 }}>
                General Scene Notes for Agent
              </label>
              <DebouncedLedgerTextarea
                targetKey={`scene2d-general::${sceneDoc.id}`}
                rows={4}
                style={{ width: '100%', boxSizing: 'border-box' }}
                value={ledgerApi.ledger.level_general_feedback?.[sceneDoc.id] || ''}
                onCommit={(val) => void ledgerApi.setLevelGeneralFeedback(sceneDoc.id, val)}
                placeholder="Overall notes on platform spacing, camera framing, tilemap readability, or trigger placement…"
              />
            </div>
          </>
        ) : (
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Drag objects on the canvas, <strong>Shift+Drag</strong> to box-select, <strong>Shift/Cmd+Click</strong> in the list to multi-select, or right-click anywhere for actions. Save writes straight back to{' '}
            <span className="mono">{fileRel}</span>.
          </p>
        )}
      </div>
    );
  })();

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} leftWidth={265} rightWidth={320} />
      <ContextMenu {...ctxMenu.menuProps} />
      <GroupAssignModal
        open={groupModalOpen}
        count={groupModalTargets.length}
        existingGroups={existingGroups}
        onAssign={(groupName) => handleBatchPropertyEdit(groupModalTargets, 'group', groupName)}
        onClose={() => setGroupModalOpen(false)}
      />
    </>
  );
};
