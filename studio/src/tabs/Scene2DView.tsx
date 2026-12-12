import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { Gizmo2D, type GizmoAxis } from '../design/Gizmo2D.tsx';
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
  createUndoState,
  deleteSceneObject,
  duplicateSceneObject,
  extractBasicProperties,
  parseSceneDocument,
  patchSceneObjectProperty,
  patchSceneObjectTransform,
  pushUndoState,
  redoStep,
  type SceneObject,
  type SceneProxyShape,
  type UndoState,
  undoStep,
} from '../shared/sceneModel.ts';
import type { LevelPin, ReviewStatus } from '../shared/types.ts';

export interface Scene2DViewProps {
  fileRel: string;
  initialRawDoc: unknown;
  codecKind?: string;
  allMapOptions: Array<{ key: string; label: string; kindBadge: string }>;
  activeMapKey: string;
  onSelectMapKey: (key: string) => void;
  onSavedRawDoc: (fileRel: string, nextRawDoc: unknown) => void;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  onCopySetupPrompt: () => void;
  copiedPrompt: boolean;
}

type Selection2D = { kind: 'object'; id: string } | { kind: 'pin'; id: string } | null;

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
}) => {
  const [undo, setUndo] = useState<UndoState<unknown>>(() => createUndoState(initialRawDoc));
  const [savedSnapshot, setSavedSnapshot] = useState<unknown>(initialRawDoc);
  const [pinMode, setPinMode] = useState(false);
  const [snapOn, setSnapOn] = useState(true);
  const [showGameCam, setShowGameCam] = useState(true);
  const [labelMode, setLabelMode] = useState<'auto' | 'all' | 'selected' | 'off'>('auto');
  const [hoveredObjId, setHoveredObjId] = useState<string | null>(null);
  const [groupByKind, setGroupByKind] = useState<boolean>(true);
  const [collapsedKinds, setCollapsedKinds] = useState<Set<string>>(new Set());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [backdrop, setBackdrop] = useState<StageBackdrop>('dark');
  const [zoom, setZoom] = useState(1);
  const [selected, setSelected] = useState<Selection2D>(null);
  const pendingUndoBaseRef = useRef<unknown | null>(null);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [dragPreview, setDragPreview] = useState<{ id: string; axis: GizmoAxis; x: number; y: number } | null>(null);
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

  useEffect(() => {
    setUndo(createUndoState(initialRawDoc));
    setSavedSnapshot(initialRawDoc);
    setSelected(null);
    setDragPreview(null);
  }, [fileRel, initialRawDoc]);

  const rawDoc = undo.present;
  const { fieldContext } = useDataFieldContext(fileRel);
  const isDirty = useMemo(() => JSON.stringify(rawDoc) !== JSON.stringify(savedSnapshot), [rawDoc, savedSnapshot]);

  const reloadSceneFromDisk = useCallback(async () => {
    try {
      const resp = await fetch(`/api/data/file?path=${encodeURIComponent(fileRel)}`);
      if (!resp.ok) return;
      const doc = (await resp.json()) as { data?: unknown };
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
  const sceneDoc = useMemo(() => parseSceneDocument(fileRel, rawDoc), [fileRel, rawDoc]);
  const objects = sceneDoc?.objects ?? [];
  const snapStep = Math.max(1, Math.round((sceneDoc?.unitSize ?? 32) / 2));

  const bounds = useMemo(() => {
    if (objects.length === 0) return { minX: -160, minY: -120, maxX: 480, maxY: 360, w: 640, h: 480 };
    const padX = 128;
    const padY = 96;
    const minX = Math.min(...objects.map((o) => o.position[0])) - padX;
    const minY = Math.min(...objects.map((o) => o.position[1])) - padY;
    const maxX = Math.max(...objects.map((o) => o.position[0])) + padX;
    const maxY = Math.max(...objects.map((o) => o.position[1])) + padY;
    return {
      minX,
      minY,
      maxX,
      maxY,
      w: Math.max(320, maxX - minX),
      h: Math.max(240, maxY - minY),
    };
  }, [objects]);

  const svgWidth = Math.min(720, bounds.w);
  const svgHeight = Math.min(500, bounds.h);

  const fitToViewport = useCallback(() => {
    const el = stageWrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const availW = Math.max(200, rect.width - 32);
    const availH = Math.max(160, rect.height - 72);
    const fit = Math.min(1, availW / Math.max(1, svgWidth), availH / Math.max(1, svgHeight));
    setZoom(Math.max(0.35, Number(fit.toFixed(2))));
  }, [svgWidth, svgHeight]);

  const fitToViewportRef = useRef(fitToViewport);
  fitToViewportRef.current = fitToViewport;

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => fitToViewportRef.current());
    return () => window.cancelAnimationFrame(raf);
  }, [fileRel]);

  const toSvgX = (x: number) => x - bounds.minX;
  const toSvgY = (y: number) => y - bounds.minY;

  const clientToWorld = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * bounds.w;
    const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * bounds.h;
    return { x: sx + bounds.minX, y: sy + bounds.minY };
  };

  const scenePins = useMemo(
    () => (sceneDoc ? (ledgerApi.ledger.level_pins || []).filter((p) => p.level === sceneDoc.id) : []),
    [ledgerApi.ledger.level_pins, sceneDoc]
  );

  const selectedObject = useMemo(
    () => (selected?.kind === 'object' ? objects.find((o) => o.id === selected.id) || null : null),
    [selected, objects]
  );

  const selectedPin = useMemo(
    () => (selected?.kind === 'pin' ? scenePins.find((p) => p.id === selected.id) || null : null),
    [selected, scenePins]
  );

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
    }) => {
      if (!sceneDoc?.editable) return;
      const cx = Math.round((bounds.minX + bounds.maxX) / 2);
      const cy = Math.round((bounds.minY + bounds.maxY) / 2);
      const { nextDoc, newId } = addSceneObject(rawDoc, sceneDoc, {
        ...spec,
        position: [cx, cy, 0],
      });
      commitDoc(nextDoc);
      setSelected({ kind: 'object', id: newId });
    },
    [sceneDoc, rawDoc, bounds.minX, bounds.maxX, bounds.minY, bounds.maxY, commitDoc]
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

  const handleDuplicate = useCallback(
    (obj: SceneObject) => {
      if (!sceneDoc?.editable) return;
      const { nextDoc, newId } = duplicateSceneObject(rawDoc, obj, [snapStep, snapStep, 0], '2d', sceneDoc.rotationUnit);
      commitDoc(nextDoc);
      setSelected({ kind: 'object', id: newId });
    },
    [sceneDoc, rawDoc, commitDoc, snapStep]
  );

  const handleDelete = useCallback(
    (obj: SceneObject) => {
      if (!sceneDoc?.editable) return;
      commitDoc(deleteSceneObject(rawDoc, obj));
      setSelected(null);
    },
    [sceneDoc, rawDoc, commitDoc]
  );

  // Keyboard nudge & undo/save
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
        e.preventDefault();
        setUndo((prev) => (e.shiftKey ? redoStep(prev) : undoStep(prev)));
        return;
      }
      if (inInput || !selectedObject || !sceneDoc?.editable) return;
      const step = e.shiftKey ? 1 : snapOn ? snapStep : 4;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        applyTransform(selectedObject, { position: [selectedObject.position[0] - step, selectedObject.position[1], 0] });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        applyTransform(selectedObject, { position: [selectedObject.position[0] + step, selectedObject.position[1], 0] });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        applyTransform(selectedObject, { position: [selectedObject.position[0], selectedObject.position[1] - step, 0] });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        applyTransform(selectedObject, { position: [selectedObject.position[0], selectedObject.position[1] + step, 0] });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, selectedObject, sceneDoc, snapOn, snapStep, applyTransform]);

  const startDrag = (e: React.PointerEvent, obj: SceneObject, axis: GizmoAxis = 'xy') => {
    if (e.button !== 0 || pinMode || !sceneDoc?.editable || obj.locked) return;
    e.stopPropagation();
    setSelected({ kind: 'object', id: obj.id });
    const startWorld = clientToWorld(e.clientX, e.clientY);
    const origX = obj.position[0];
    const origY = obj.position[1];
    let latestX = origX;
    let latestY = origY;
    let moved = false;
    setDragPreview({ id: obj.id, axis, x: origX, y: origY });

    const onMove = (ev: PointerEvent) => {
      const cur = clientToWorld(ev.clientX, ev.clientY);
      const useSnap = ev.shiftKey ? !snapOn : snapOn;
      let nx = axis === 'y' ? origX : origX + (cur.x - startWorld.x);
      let ny = axis === 'x' ? origY : origY + (cur.y - startWorld.y);
      if (useSnap) {
        if (axis !== 'y') nx = Math.round(nx / snapStep) * snapStep;
        if (axis !== 'x') ny = Math.round(ny / snapStep) * snapStep;
      } else {
        nx = Math.round(nx);
        ny = Math.round(ny);
      }
      if (nx !== latestX || ny !== latestY) {
        moved = true;
        latestX = nx;
        latestY = ny;
        setDragPreview({ id: obj.id, axis, x: nx, y: ny });
        broadcastLiveTransform(
          {
            file: fileRel,
            entityId: obj.id,
            kind: obj.kind,
            position: [nx, ny],
            forwardToBevy: bevyApi.connected,
          },
          { throttleMs: 50 }
        );
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDragPreview(null);
      if (moved) {
        applyTransform(obj, { position: [latestX, latestY, 0] });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return objects.filter(
      (o) => !q || o.id.toLowerCase().includes(q) || o.label.toLowerCase().includes(q) || o.kind.toLowerCase().includes(q)
    );
  }, [objects, search]);

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
      <div>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
          Scenes &amp; Maps ({allMapOptions.length})
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {allMapOptions.map((opt) => (
            <button
              key={opt.key}
              type="button"
              className={opt.key === activeMapKey ? 'active' : 'ghost'}
              onClick={() => onSelectMapKey(opt.key)}
              style={{ justifyContent: 'space-between', textAlign: 'left', fontSize: 12 }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{opt.label}</span>
              <span className="pill pill-unreviewed" style={{ fontSize: 9.5, padding: '2px 6px' }}>
                {opt.kindBadge}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0, borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>Objects ({filtered.length})</span>
          <button
            type="button"
            className={groupByKind ? 'active' : 'ghost'}
            data-testid="scene2d-toggle-group"
            onClick={() => setGroupByKind((v) => !v)}
            title="Group outliner items by object kind"
            style={{ fontSize: 10, padding: '1px 6px' }}
          >
            {groupByKind ? 'Grouped' : 'Flat'}
          </button>
        </div>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter objects…" />
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {(() => {
            const renderRow = (obj: SceneObject) => (
              <button
                key={obj.id}
                type="button"
                data-testid={`scene2d-outliner-${obj.id}`}
                className={selected?.kind === 'object' && selected.id === obj.id ? 'active' : 'ghost'}
                onClick={() => setSelected({ kind: 'object', id: obj.id })}
                onMouseEnter={() => setHoveredObjId(obj.id)}
                onMouseLeave={() => setHoveredObjId((prev) => (prev === obj.id ? null : prev))}
                title={`${obj.label} (${obj.kind}) @ (${Math.round(obj.position[0])}, ${Math.round(obj.position[1])})`}
                style={{ justifyContent: 'space-between', textAlign: 'left', padding: '4px 6px', fontSize: 11.5, gap: 4 }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, overflow: 'hidden', flex: 1, minWidth: 0 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: obj.color, flexShrink: 0, opacity: hiddenIds.has(obj.id) ? 0.3 : 1 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: hiddenIds.has(obj.id) ? 0.45 : 1 }}>{obj.label}</span>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                  <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>
                    ({Math.round(obj.position[0])},{Math.round(obj.position[1])})
                  </span>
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
                      color: hiddenIds.has(obj.id) ? 'var(--accent-cyan)' : 'var(--text-muted)',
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
                      {obj.locked ? '🔒' : '🔓'}
                    </span>
                  )}
                </span>
              </button>
            );

            if (!groupByKind || search.trim() || filtered.length < 8) {
              return filtered.map(renderRow);
            }
            const byKind = new Map<string, SceneObject[]>();
            for (const obj of filtered) {
              const k = (obj.kind || 'prop').toLowerCase();
              const list = byKind.get(k) || [];
              list.push(obj);
              byKind.set(k, list);
            }
            const order = ['camera', 'player', 'spawn', 'npc', 'boss', 'enemy', 'building', 'portal', 'interactable', 'pickup', 'chest', 'light', 'prop'];
            const sortedKinds = Array.from(byKind.entries()).sort((a, b) => {
              const ia = order.indexOf(a[0]);
              const ib = order.indexOf(b[0]);
              return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a[0].localeCompare(b[0]);
            });
            return sortedKinds.map(([kind, items]) => {
              const collapsed = collapsedKinds.has(kind);
              const label = kind.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
              return (
                <div key={kind} style={{ display: 'flex', flexDirection: 'column', gap: 1, marginBottom: 4 }}>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() =>
                      setCollapsedKinds((prev) => {
                        const next = new Set(prev);
                        if (next.has(kind)) next.delete(kind);
                        else next.add(kind);
                        return next;
                      })
                    }
                    style={{
                      justifyContent: 'space-between',
                      padding: '2px 5px',
                      fontSize: 10,
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span>{collapsed ? '▸' : '▾'} {label}</span>
                    <span className="mono">{items.length}</span>
                  </button>
                  {!collapsed && items.map(renderRow)}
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
          padding: '7px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
          <strong style={{ fontSize: 13 }}>{sceneDoc?.name || fileRel}</strong>
          <button
            type="button"
            className={!pinMode ? 'active' : 'ghost'}
            onClick={() => setPinMode(false)}
            style={{ fontSize: 11.5, padding: '3px 8px' }}
          >
            Move (W)
          </button>
          <button
            type="button"
            className={pinMode ? 'primary' : 'ghost'}
            onClick={() => setPinMode((v) => !v)}
            style={{ fontSize: 11.5, padding: '3px 8px' }}
          >
            {pinMode ? 'Click to Pin…' : '+ Pin (P)'}
          </button>
          {sceneDoc?.editable && (
            <PopoverMenu label="+ Add" align="left" width={235} closeOnSelect title="Add a 2D entity, camera, or sprite to this scene">
              <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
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
                  🎥 Camera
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
                      color: '#58d1eb',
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
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: 'var(--text-muted)',
                        textTransform: 'uppercase',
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
          <button
            type="button"
            className={snapOn ? 'active' : 'ghost'}
            onClick={() => setSnapOn((v) => !v)}
            style={{ fontSize: 11, padding: '3px 7px' }}
          >
            Snap {snapOn ? `${snapStep}px` : 'Off'}
          </button>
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
                fontSize: 10,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                color: 'var(--text-muted)',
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
        </div>
      </div>

      <ExternalEditBanner guard={externalGuard} fileLabel={fileRel} />

      <div ref={stageWrapRef} style={{ flex: 1, minHeight: 0 }}>
        <CanvasStage
          backdrop={backdrop}
          onBackdropChange={setBackdrop}
          zoom={zoom}
          onZoomChange={setZoom}
          toolbarExtra={
            <button
              type="button"
              className="ghost"
              onClick={fitToViewport}
              style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
              title="Fit entire 2D scene into viewport"
            >
              Fit
            </button>
          }
        >
          <svg
            ref={svgRef}
            width={svgWidth}
            height={svgHeight}
            viewBox={`0 0 ${bounds.w} ${bounds.h}`}
            onClick={async (e) => {
              if (!pinMode || !sceneDoc) return;
              const pt = clientToWorld(e.clientX, e.clientY);
              const pinId = `pin_${Date.now().toString(36)}`;
              const pin: LevelPin = {
                id: pinId,
                level: sceneDoc.id,
                room_id: `pt_${Math.round(pt.x)}_${Math.round(pt.y)}`,
                x: Math.round(pt.x),
                y: Math.round(pt.y),
                elevation: 0,
                status: 'open',
                category: 'layout',
                note: '',
                updated_at: new Date().toISOString(),
              };
              await ledgerApi.saveLevelPin(pin);
              setSelected({ kind: 'pin', id: pinId });
              setPinMode(false);
            }}
            style={{
              background: '#0b0e14',
              border: '1px solid var(--border-subtle)',
              borderRadius: 8,
              cursor: pinMode ? 'crosshair' : 'default',
              overflow: 'visible',
            }}
          >
            {objects.map((obj) => {
              if (hiddenIds.has(obj.id)) return null;
              if (obj.shape === 'camera' && !showGameCam) return null;
              const isSel = selected?.kind === 'object' && selected.id === obj.id;
              const px = dragPreview?.id === obj.id ? dragPreview.x : obj.position[0];
              const py = dragPreview?.id === obj.id ? dragPreview.y : obj.position[1];
              const sx = toSvgX(px);
              const sy = toSvgY(py);
              const camW =
                obj.shape === 'camera'
                  ? Math.max(80, Number(obj.rawObject.width ?? 960) / Math.max(0.1, Number(obj.rawObject.zoom ?? 1)))
                  : 0;
              const camH =
                obj.shape === 'camera'
                  ? Math.max(60, Number(obj.rawObject.height ?? 540) / Math.max(0.1, Number(obj.rawObject.zoom ?? 1)))
                  : 0;
              return (
                <g
                  key={obj.id}
                  transform={`translate(${sx}, ${sy}) rotate(${obj.rotationDeg[2] || 0})`}
                  onPointerDown={(e) => startDrag(e, obj)}
                  onContextMenu={(e) => {
                    e.stopPropagation();
                    setSelected({ kind: 'object', id: obj.id });
                    ctxMenu.openMenu(
                      e,
                      [
                        { id: 'dup', label: 'Duplicate', onSelect: () => handleDuplicate(obj) },
                        { id: 'copy', label: 'Copy ID', onSelect: () => void copyClipboardText(obj.id) },
                        { id: 'del', label: 'Delete', danger: true, separatorBefore: true, onSelect: () => handleDelete(obj) },
                      ],
                      obj.label
                    );
                  }}
                  onMouseEnter={() => setHoveredObjId(obj.id)}
                  onMouseLeave={() => setHoveredObjId((prev) => (prev === obj.id ? null : prev))}
                  style={{ cursor: pinMode ? 'crosshair' : obj.locked ? 'not-allowed' : 'grab' }}
                >
                  {obj.shape === 'camera' ? (
                    <>
                      <rect
                        x={-camW / 2}
                        y={-camH / 2}
                        width={camW}
                        height={camH}
                        fill="rgba(88, 209, 235, 0.06)"
                        stroke={isSel ? '#ffffff' : '#58d1eb'}
                        strokeWidth={isSel ? 2.2 : 1.6}
                        strokeDasharray="8 5"
                        rx={4}
                      />
                      <line x1={-10} y1={0} x2={10} y2={0} stroke="#58d1eb" strokeWidth={1.5} />
                      <line x1={0} y1={-10} x2={0} y2={10} stroke="#58d1eb" strokeWidth={1.5} />
                      <circle r={5} fill="#58d1eb" stroke="#0a0c10" strokeWidth={1.5} />
                    </>
                  ) : viewMode === 'textured' &&
                  obj.assetRel &&
                  /\.(png|jpg|jpeg|webp|gif|svg)$/i.test(obj.assetRel) ? (
                    <>
                      <image
                        href={`/api/files/asset/${obj.assetRel
                          .replace(/^\/+/, '')
                          .replace(/^assets\//, '')
                          .split('/')
                          .map((seg) => encodeURIComponent(seg))
                          .join('/')}`}
                        x={-16 * (obj.scale[0] || 1)}
                        y={-16 * (obj.scale[1] || 1)}
                        width={32 * (obj.scale[0] || 1)}
                        height={32 * (obj.scale[1] || 1)}
                        style={{ imageRendering: 'pixelated' }}
                      />
                      {isSel && (
                        <circle r={18} fill="none" stroke="#ffffff" strokeWidth={2} />
                      )}
                    </>
                  ) : (
                    <>
                      <circle r={isSel ? 13 : 10} fill={obj.color} stroke={isSel ? '#ffffff' : '#0a0c10'} strokeWidth={isSel ? 2.5 : 1.8} />
                      <line x1={0} y1={0} x2={14} y2={0} stroke="#ffffff" strokeWidth={1.6} opacity={0.85} />
                    </>
                  )}
                  {(() => {
                    const isHov = hoveredObjId === obj.id;
                    const showLabel =
                      labelMode === 'all' ||
                      (labelMode === 'auto' && (objects.length <= 20 || isSel || isHov || obj.shape === 'camera' || obj.kind === 'portal' || obj.kind === 'boss')) ||
                      (labelMode === 'selected' && (isSel || isHov));
                    if (!showLabel) return null;
                    return (
                      <text
                        x={0}
                        y={-18}
                        textAnchor="middle"
                        fill={isSel || isHov ? '#ffffff' : '#eceff4'}
                        fontSize={isSel || isHov ? 11.5 : 10.5}
                        fontWeight={600}
                        style={{ paintOrder: 'stroke', stroke: '#0a0c10', strokeWidth: 3, strokeLinejoin: 'round' }}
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
                    stroke="#3fb950"
                    strokeWidth={1.6}
                    strokeDasharray="6 4"
                    rx={4}
                  />
                  <text x={cx - w / 2 + 8} y={cy - h / 2 + 14} fill="#3fb950" fontSize={10} fontWeight={600}>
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
                  setSelected({ kind: 'pin', id: pin.id });
                }}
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

            {!pinMode && sceneDoc?.editable && selectedObject && !selectedObject.locked && !hiddenIds.has(selectedObject.id) && (() => {
              const px = dragPreview?.id === selectedObject.id ? dragPreview.x : selectedObject.position[0];
              const py = dragPreview?.id === selectedObject.id ? dragPreview.y : selectedObject.position[1];
              return (
                <Gizmo2D
                  x={toSvgX(px)}
                  y={toSvgY(py)}
                  yUp={false}
                  size={44}
                  activeAxis={dragPreview?.id === selectedObject.id ? dragPreview.axis : null}
                  coordLabel={dragPreview?.id === selectedObject.id ? `x:${Math.round(px)} y:${Math.round(py)}` : undefined}
                  onAxisPointerDown={(e, axis) => startDrag(e, selectedObject, axis)}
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
      return (
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong>Spatial Pin ({selectedPin.x}, {selectedPin.y})</strong>
          <textarea
            rows={4}
            value={selectedPin.note}
            onChange={(e) => void ledgerApi.saveLevelPin({ ...selectedPin, note: e.target.value })}
            placeholder="Notes for agent…"
          />
          <button type="button" className="ghost" onClick={() => { void ledgerApi.removeLevelPin(selectedPin.id); setSelected(null); }}>
            Delete Pin
          </button>
        </div>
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
      return (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <ObjectPropertyEditor
            title={selectedObject.label}
            subtitle={`${selectedObject.kind} · ${fileRel}`}
            dimension="2d"
            editable={sceneDoc.editable}
            position={[selectedObject.position[0], selectedObject.position[1]]}
            rotationDeg={[selectedObject.rotationDeg[2]]}
            scale={[selectedObject.scale[0], selectedObject.scale[1]]}
            basicProps={extractBasicProperties(selectedObject.rawObject)}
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
          <Disclosure title="Review Verdict & Notes for Agent">
            <VerdictPanel
              title={selectedObject.label}
              modality="level_entity"
              showTargetTier={false}
              status={rev.status}
              tags={rev.tags}
              note={rev.note}
              onChange={(patch) => void ledgerApi.setLevelEntityVerdict({ key: revKey, ...patch })}
            />
          </Disclosure>
        </div>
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
        <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-muted)' }}>
          Drag any object directly on the canvas or nudge with arrow keys. Save writes straight back to{' '}
          <span className="mono">{fileRel}</span>.
        </p>
      </div>
    );
  })();

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} leftWidth={265} rightWidth={320} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
