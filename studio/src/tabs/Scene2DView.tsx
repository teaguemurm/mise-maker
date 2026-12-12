import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { Gizmo2D, type GizmoAxis } from '../design/Gizmo2D.tsx';
import { ObjectPropertyEditor } from '../design/ObjectPropertyEditor.tsx';
import { useDataFieldContext } from '../design/useDataFieldContext.ts';
import { SplitInspector } from '../design/SplitInspector.tsx';
import type { BevyRemoteApi } from '../design/useBevyRemote.ts';
import type { ReviewLedgerApi } from '../design/useReviewLedger.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { broadcastLiveTransform, saveStructuredDataFile } from '../shared/liveSceneSync.ts';
import {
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
  const [backdrop, setBackdrop] = useState<StageBackdrop>('dark');
  const [zoom, setZoom] = useState(1);
  const [selected, setSelected] = useState<Selection2D>(null);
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
    (obj: SceneObject, patch: { position?: [number, number, number]; rotationDeg?: [number, number, number]; scale?: [number, number, number] }) => {
      if (!sceneDoc?.editable) return;
      const next = patchSceneObjectTransform(rawDoc, obj, patch, '2d', sceneDoc.rotationUnit);
      commitDoc(next);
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
    if (e.button !== 0 || pinMode || !sceneDoc?.editable) return;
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
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>Objects ({filtered.length})</span>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter objects…" />
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {filtered.map((obj) => (
            <button
              key={obj.id}
              type="button"
              className={selected?.kind === 'object' && selected.id === obj.id ? 'active' : 'ghost'}
              onClick={() => setSelected({ kind: 'object', id: obj.id })}
              style={{ justifyContent: 'space-between', textAlign: 'left', padding: '5px 8px', fontSize: 11.5 }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: obj.color, flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{obj.label}</span>
              </span>
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                ({Math.round(obj.position[0])},{Math.round(obj.position[1])})
              </span>
            </button>
          ))}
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
          <button
            type="button"
            className={snapOn ? 'active' : 'ghost'}
            onClick={() => setSnapOn((v) => !v)}
            style={{ fontSize: 11, padding: '3px 7px' }}
          >
            Snap {snapOn ? `${snapStep}px` : 'Off'}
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
            }}
          >
            {objects.map((obj) => {
              const isSel = selected?.kind === 'object' && selected.id === obj.id;
              const px = dragPreview?.id === obj.id ? dragPreview.x : obj.position[0];
              const py = dragPreview?.id === obj.id ? dragPreview.y : obj.position[1];
              const sx = toSvgX(px);
              const sy = toSvgY(py);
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
                  style={{ cursor: pinMode ? 'crosshair' : 'grab' }}
                >
                  {viewMode === 'textured' &&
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
                  <text x={0} y={-18} textAnchor="middle" fill="#eceff4" fontSize={11} fontWeight={600}>
                    {obj.label}
                  </text>
                </g>
              );
            })}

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

            {!pinMode && sceneDoc?.editable && selectedObject && (() => {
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
            onPositionChange={(next) => applyTransform(selectedObject, { position: [next[0] ?? 0, next[1] ?? 0, 0] })}
            onRotationChange={(next) => applyTransform(selectedObject, { rotationDeg: [0, 0, next[0] ?? 0] })}
            onScaleChange={(next) => applyTransform(selectedObject, { scale: [next[0] ?? 1, next[1] ?? 1, 1] })}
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
