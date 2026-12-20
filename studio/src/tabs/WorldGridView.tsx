import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentFixBanner } from '../design/AgentFixBanner.tsx';
import { CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { DebouncedLedgerTextarea } from '../design/DebouncedLedgerTextarea.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { useWindowPointerDrag } from '../design/useWindowPointerDrag.ts';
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
  extractBasicProperties,
  pushUndoState,
  redoStep,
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
import {
  deleteWorldGridEntity,
  duplicateWorldGridEntity,
  parseWorldGrid,
  patchWorldGridEntityPosition,
  patchWorldGridEntityProperty,
  type WorldGridCell,
  type WorldGridEntity,
  type WorldGridMap,
} from '../shared/worldGrid.ts';

export interface WorldGridViewProps {
  fileRel: string;
  initialRawDoc: unknown;
  codecKind?: string;
  allMapOptions: SceneMapOption[];
  activeMapKey: string;
  onSelectMapKey: (key: string) => void;
  onSavedRawDoc: (fileRel: string, nextRawDoc: unknown) => void;
  ledgerApi: ReviewLedgerApi;
  bevyApi: BevyRemoteApi;
  jumpDefaults?: { peakPx: number; spanPx: number };
  onCopySetupPrompt: () => void;
  copiedPrompt: boolean;
  navigationTarget?: { target: string; nonce: number } | null;
  reviewAlerts?: SceneReviewAlert[];
  onSelectReviewAlert?: (alert: SceneReviewAlert) => void;
  selectedLevelNote?: GeneralFeedbackNote | null;
  onClearLevelNote?: () => void;
}

type GridSelection =
  | { kind: 'entity'; id: string }
  | { kind: 'cell'; col: number; row: number; cell?: WorldGridCell }
  | { kind: 'pin'; pin: LevelPin };

const PIN_CATEGORIES = ['layout', 'clearance', 'pacing', 'sightline', 'encounter', 'polish'];
const EXCLUDED_GRID_PROPS = new Set(['col', 'row', 'x', 'y']);

function gridAssetUrl(relPath: string): string {
  const clean = relPath.trim().replace(/^\/+/, '').replace(/^assets\//, '');
  return `/api/files/asset/${clean
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')}`;
}

function readInitialGridViewMode(): 'textured' | 'blueprint' {
  try {
    const saved = window.localStorage.getItem('mise-maker:2d-view-mode');
    if (saved === 'blueprint' || saved === 'textured') return saved;
  } catch {
    // ignore
  }
  return 'textured';
}

function hexCenter(col: number, row: number, r: number): { cx: number; cy: number } {
  const w = Math.sqrt(3) * r;
  const h = 1.5 * r;
  const offsetX = row % 2 === 1 ? w / 2 : 0;
  return {
    cx: 28 + col * w + w / 2 + offsetX,
    cy: 28 + row * h + r,
  };
}

function hexPoints(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const ang = ((60 * i - 30) * Math.PI) / 180;
    pts.push(`${(cx + r * Math.cos(ang)).toFixed(1)},${(cy + r * Math.sin(ang)).toFixed(1)}`);
  }
  return pts.join(' ');
}

export const WorldGridView: React.FC<WorldGridViewProps> = ({
  fileRel,
  initialRawDoc,
  codecKind,
  allMapOptions,
  activeMapKey,
  onSelectMapKey,
  onSavedRawDoc,
  ledgerApi,
  bevyApi,
  jumpDefaults,
  onCopySetupPrompt,
  copiedPrompt,
  navigationTarget,
  reviewAlerts = [],
  onSelectReviewAlert,
  selectedLevelNote = null,
  onClearLevelNote,
}) => {
  const [undo, setUndo] = useState<UndoState<unknown>>(() => createUndoState(initialRawDoc));
  const [savedSnapshot, setSavedSnapshot] = useState<unknown>(initialRawDoc);
  const [backdrop, setBackdrop] = useState<StageBackdrop>('dark');
  const [zoom, setZoom] = useState(1);
  const [pinMode, setPinMode] = useState(false);
  const ctxMenu = useContextMenu();
  const { startWindowDrag } = useWindowPointerDrag();
  const [jumpRulerOn, setJumpRulerOn] = useState(false);
  const [jumpOrigin, setJumpOrigin] = useState<{ x: number; y: number } | null>(null);
  const [jumpPeakPx, setJumpPeakPx] = useState(jumpDefaults?.peakPx ?? 96);
  const [jumpSpanPx, setJumpSpanPx] = useState(jumpDefaults?.spanPx ?? 170);
  const [jumpDir, setJumpDir] = useState<1 | -1>(1);
  const [selected, setSelected] = useState<GridSelection | null>(null);
  const [hoveredCoord, setHoveredCoord] = useState<{ col: number; row: number } | null>(null);
  const [dragPreview, setDragPreview] = useState<{ id: string; axis: GizmoAxis; col: number; row: number } | null>(null);
  const [viewMode, setViewMode] = useState<'textured' | 'blueprint'>(readInitialGridViewMode);
  const handleSetViewMode = (mode: 'textured' | 'blueprint') => {
    setViewMode(mode);
    try {
      window.localStorage.setItem('mise-maker:2d-view-mode', mode);
    } catch {
      // ignore
    }
  };
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const lastAutoFitKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setUndo(createUndoState(initialRawDoc));
    setSavedSnapshot(initialRawDoc);
    setSelected(null);
    setDragPreview(null);
    setStatusMsg('');
  }, [fileRel, initialRawDoc]);

  const rawDoc = undo.present;
  const { fieldContext } = useDataFieldContext(fileRel);
  const isDirty = useMemo(() => JSON.stringify(rawDoc) !== JSON.stringify(savedSnapshot), [rawDoc, savedSnapshot]);
  const map = useMemo<WorldGridMap | null>(() => parseWorldGrid(fileRel, rawDoc), [fileRel, rawDoc]);

  const cellLookup = useMemo(() => {
    const m = new Map<string, WorldGridCell>();
    for (const c of map?.cells ?? []) m.set(`${c.col},${c.row}`, c);
    return m;
  }, [map?.cells]);

  const mapPins = useMemo(
    () => (map ? (ledgerApi.ledger.level_pins || []).filter((p) => p.level === map.id) : []),
    [ledgerApi.ledger.level_pins, map]
  );

  const lastHandledNavRef = useRef<number>(0);
  useEffect(() => {
    if (!navigationTarget || !navigationTarget.target || navigationTarget.nonce === lastHandledNavRef.current || !map) return;
    const raw = navigationTarget.target.trim();
    if (!raw) return;
    if (raw.startsWith('pin::')) {
      const pinId = raw.slice('pin::'.length);
      const pinMatch = mapPins.find((p) => p.id === pinId);
      if (pinMatch) {
        lastHandledNavRef.current = navigationTarget.nonce;
        setSelected({ kind: 'pin', pin: pinMatch });
      }
      return;
    }
    const parts = raw.split('::');
    const entityId = parts.length >= 2 ? parts[parts.length - 1] : raw;
    const entMatch = map.entities.find((e) => e.id === entityId || e.id === raw);
    if (entMatch) {
      lastHandledNavRef.current = navigationTarget.nonce;
      setSelected({ kind: 'entity', id: entMatch.id });
    }
  }, [navigationTarget, map, mapPins]);

  useEffect(() => {
    if (selectedLevelNote) {
      setSelected(null);
    }
  }, [selectedLevelNote]);

  const selectedEntity = useMemo<WorldGridEntity | null>(
    () => (selected?.kind === 'entity' && map ? map.entities.find((e) => e.id === selected.id) || null : null),
    [selected, map]
  );

  const isHex = map?.mode === 'tactical-hex';
  const cellPx = Math.max(20, Math.min(48, map?.tileSize ?? 32));
  const hexR = Math.max(18, Math.min(30, Math.round(cellPx * 0.58)));

  const svgSize = useMemo(() => {
    if (!map) return { width: 400, height: 300 };
    if (isHex) {
      const w = Math.sqrt(3) * hexR;
      return {
        width: Math.ceil(56 + (map.cols + 0.5) * w),
        height: Math.ceil(56 + map.rows * 1.5 * hexR + hexR),
      };
    }
    return {
      width: Math.ceil(40 + map.cols * cellPx),
      height: Math.ceil(40 + map.rows * cellPx),
    };
  }, [isHex, hexR, map, cellPx]);

  const fitToViewport = useCallback(() => {
    const el = stageWrapRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const availW = Math.max(200, rect.width - 32);
    const availH = Math.max(160, rect.height - 72);
    const fit = Math.min(1, availW / Math.max(1, svgSize.width), availH / Math.max(1, svgSize.height));
    setZoom(Math.max(0.35, Number(fit.toFixed(2))));
    return true;
  }, [svgSize.width, svgSize.height]);

  const fitToViewportRef = useRef(fitToViewport);
  fitToViewportRef.current = fitToViewport;

  useEffect(() => {
    const fitKey = `${fileRel}:${svgSize.width}x${svgSize.height}`;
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
  }, [fileRel, svgSize.width, svgSize.height]);

  const cellToSvg = useCallback(
    (col: number, row: number): { cx: number; cy: number } => {
      if (isHex) return hexCenter(col, row, hexR);
      return {
        cx: 20 + (col + 0.5) * cellPx,
        cy: 20 + (row + 0.5) * cellPx,
      };
    },
    [isHex, hexR, cellPx]
  );

  const svgClientToCell = useCallback(
    (clientX: number, clientY: number): { col: number; row: number } | null => {
      if (!svgRef.current || !map) return null;
      const rect = svgRef.current.getBoundingClientRect();
      const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * svgSize.width;
      const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * svgSize.height;

      if (isHex) {
        // Exact nearest hex center lookup (fast & handles staggered odd rows accurately)
        let bestCol = 0;
        let bestRow = 0;
        let bestDist = Infinity;
        for (let r = 0; r < map.rows; r++) {
          for (let c = 0; c < map.cols; c++) {
            const center = hexCenter(c, r, hexR);
            const d = (center.cx - sx) ** 2 + (center.cy - sy) ** 2;
            if (d < bestDist) {
              bestDist = d;
              bestCol = c;
              bestRow = r;
            }
          }
        }
        return { col: bestCol, row: bestRow };
      }

      const col = Math.max(0, Math.min(map.cols - 1, Math.floor((sx - 20) / cellPx)));
      const row = Math.max(0, Math.min(map.rows - 1, Math.floor((sy - 20) / cellPx)));
      return { col, row };
    },
    [map, svgSize, isHex, hexR, cellPx]
  );

  const commitDoc = useCallback((nextDoc: unknown) => {
    setUndo((prev) => pushUndoState(prev, nextDoc));
  }, []);

  const handleSave = useCallback(async () => {
    if (!map?.editable) return;
    setSaving(true);
    setStatusMsg('');
    try {
      await saveStructuredDataFile(fileRel, rawDoc, codecKind);
      setSavedSnapshot(rawDoc);
      onSavedRawDoc(fileRel, rawDoc);
      if (bevyApi.connected) void bevyApi.reloadData();
      setStatusMsg('Saved');
      window.setTimeout(() => setStatusMsg(''), 1800);
    } catch (err) {
      setStatusMsg(`Save error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }, [map, fileRel, rawDoc, codecKind, onSavedRawDoc, bevyApi]);

  const moveEntityToCell = useCallback(
    (ent: WorldGridEntity, col: number, row: number) => {
      if (!map?.editable) return;
      const clampedCol = Math.max(0, Math.min(map.cols - 1, Math.round(col)));
      const clampedRow = Math.max(0, Math.min(map.rows - 1, Math.round(row)));
      const next = patchWorldGridEntityPosition(rawDoc, ent, clampedCol, clampedRow, map.tileSize);
      commitDoc(next);
      broadcastLiveTransform({
        file: fileRel,
        entityId: ent.id,
        kind: ent.kind,
        col: clampedCol,
        row: clampedRow,
        position: [Math.round(clampedCol * map.tileSize), Math.round(clampedRow * map.tileSize)],
        forwardToBevy: bevyApi.connected,
      });
    },
    [map, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const editEntityProperty = useCallback(
    (ent: WorldGridEntity, key: string, value: unknown) => {
      if (!map?.editable) return;
      const next = patchWorldGridEntityProperty(rawDoc, ent, key, value);
      commitDoc(next);
      broadcastLiveTransform({
        file: fileRel,
        entityId: ent.id,
        kind: ent.kind,
        props: { [key]: value },
        forwardToBevy: bevyApi.connected,
      });
    },
    [map, rawDoc, commitDoc, fileRel, bevyApi.connected]
  );

  const handleDuplicateEntity = useCallback(
    (ent: WorldGridEntity) => {
      if (!map?.editable) return;
      const { nextDoc, newId } = duplicateWorldGridEntity(rawDoc, ent, map.cols, map.rows, map.tileSize);
      commitDoc(nextDoc);
      setSelected({ kind: 'entity', id: newId });
    },
    [map, rawDoc, commitDoc]
  );

  const handleDeleteEntity = useCallback(
    (ent: WorldGridEntity) => {
      if (!map?.editable) return;
      commitDoc(deleteWorldGridEntity(rawDoc, ent));
      setSelected(null);
    },
    [map, rawDoc, commitDoc]
  );

  // Keyboard shortcuts: Cmd+S, Cmd+Z, Cmd+Shift+Z, Cmd+D, Arrow nudge
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (map?.editable) void handleSave();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
        if (!map?.editable) return;
        e.preventDefault();
        setUndo((prev) => (e.shiftKey ? redoStep(prev) : undoStep(prev)));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && !inInput && selectedEntity && map?.editable) {
        e.preventDefault();
        handleDuplicateEntity(selectedEntity);
        return;
      }
      if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === 'w') {
        setPinMode(false);
        setJumpRulerOn(false);
      } else if (k === 'p') {
        setPinMode((v) => !v);
        setJumpRulerOn(false);
      } else if (selectedEntity && map?.editable) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          moveEntityToCell(selectedEntity, selectedEntity.col - 1, selectedEntity.row);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          moveEntityToCell(selectedEntity, selectedEntity.col + 1, selectedEntity.row);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveEntityToCell(selectedEntity, selectedEntity.col, selectedEntity.row - 1);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveEntityToCell(selectedEntity, selectedEntity.col, selectedEntity.row + 1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, handleDuplicateEntity, moveEntityToCell, selectedEntity, map]);

  // Build SVG jump parabola path scaled from world pixels to SVG pixels
  const jumpArcPath = useMemo(() => {
    if (!map || !jumpOrigin || !jumpRulerOn || map.mode !== 'tilemap') return '';
    const scale = cellPx / Math.max(1, map.tileSize);
    const spanSvg = jumpSpanPx * scale * jumpDir;
    const peakSvg = jumpPeakPx * scale;
    const pts: string[] = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const x = jumpOrigin.x + spanSvg * t;
      const y = jumpOrigin.y - 4 * peakSvg * t * (1 - t);
      pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
    }
    return pts.join(' ');
  }, [map, jumpOrigin, jumpRulerOn, cellPx, jumpSpanPx, jumpPeakPx, jumpDir]);

  if (!map) {
    return <div style={{ padding: 24, color: 'var(--text-muted)' }}>Unable to parse grid map {fileRel}</div>;
  }

  const startEntityDrag = (e: React.PointerEvent, ent: WorldGridEntity, axis: GizmoAxis = 'xy') => {
    if (e.button !== 0 || pinMode || jumpRulerOn) return;
    e.stopPropagation();
    setSelected({ kind: 'entity', id: ent.id });
    if (!map.editable) return;

    const origCol = Math.round(ent.col);
    const origRow = Math.round(ent.row);
    let latestCol = origCol;
    let latestRow = origRow;
    let moved = false;
    setDragPreview({ id: ent.id, axis, col: origCol, row: origRow });

    const onMove = (ev: PointerEvent) => {
      const cell = svgClientToCell(ev.clientX, ev.clientY);
      if (!cell) return;
      const nextCol = axis === 'y' ? origCol : cell.col;
      const nextRow = axis === 'x' ? origRow : cell.row;
      if (nextCol !== latestCol || nextRow !== latestRow) {
        moved = true;
        latestCol = nextCol;
        latestRow = nextRow;
        setDragPreview({ id: ent.id, axis, col: nextCol, row: nextRow });
        broadcastLiveTransform(
          {
            file: fileRel,
            entityId: ent.id,
            kind: ent.kind,
            col: nextCol,
            row: nextRow,
            position: [Math.round(nextCol * map.tileSize), Math.round(nextRow * map.tileSize)],
            forwardToBevy: bevyApi.connected,
          },
          { throttleMs: 50 }
        );
      }
    };

    startWindowDrag(onMove, () => {
      setDragPreview(null);
      if (moved) {
        moveEntityToCell(ent, latestCol, latestRow);
      }
    });
  };

  const dropPinAtCell = async (col: number, row: number) => {
    const wx = Math.round((col + 0.5) * map.tileSize);
    const wy = Math.round((row + 0.5) * map.tileSize);
    await ledgerApi.saveLevelPin({
      level: map.id,
      room_id: `cell_${col}_${row}`,
      x: wx,
      y: wy,
      elevation: 0,
      category: map.mode === 'tilemap' ? 'clearance' : 'layout',
      note: '',
    });
  };

  const openCellContextMenu = (e: React.MouseEvent, col: number, row: number) => {
    const cell = cellLookup.get(`${col},${row}`);
    setSelected({ kind: 'cell', col, row, cell });
    ctxMenu.openMenu(
      e,
      [
        {
          id: 'drop-pin',
          label: `Drop Spatial Pin at (${col}, ${row})`,
          onSelect: () => dropPinAtCell(col, row),
        },
        ...(map.mode === 'tilemap'
          ? [
              {
                id: 'jump-ruler',
                label: 'Start Jump-Arc Ruler Here',
                onSelect: () => {
                  const pos = cellToSvg(col, row);
                  setJumpRulerOn(true);
                  setJumpOrigin({ x: pos.cx, y: pos.cy });
                },
              },
            ]
          : []),
        {
          id: 'copy-coord',
          label: `Copy Cell (${col}, ${row})`,
          separatorBefore: true,
          onSelect: () => void copyClipboardText(`(${col}, ${row})`),
        },
      ],
      cell ? `${cell.label} (${col}, ${row})` : `Cell (${col}, ${row})`
    );
  };

  const openEntityContextMenu = (e: React.MouseEvent, ent: WorldGridEntity) => {
    setSelected({ kind: 'entity', id: ent.id });
    const entKey = `${map.id}::${ent.kind}::${ent.id}`;
    const curStatus = ledgerApi.ledger.level_entity_reviews?.[entKey]?.status || 'unreviewed';
    ctxMenu.openMenu(
      e,
      [
        ...(map.editable
          ? [
              {
                id: 'dup',
                label: 'Duplicate Entity (Cmd+D)',
                onSelect: () => handleDuplicateEntity(ent),
              },
              {
                id: 'del',
                label: 'Delete Entity',
                danger: true,
                onSelect: () => handleDeleteEntity(ent),
              },
            ]
          : []),
        {
          id: 'approve',
          label: 'Approve',
          checked: curStatus === 'approved',
          separatorBefore: map.editable,
          onSelect: () => ledgerApi.setLevelEntityVerdict({ key: entKey, status: 'approved' }),
        },
        {
          id: 'edit',
          label: 'Tweak',
          checked: curStatus === 'edit',
          onSelect: () => ledgerApi.setLevelEntityVerdict({ key: entKey, status: 'edit' }),
        },
        {
          id: 'redo',
          label: 'Replace',
          checked: curStatus === 'redo',
          onSelect: () => ledgerApi.setLevelEntityVerdict({ key: entKey, status: 'redo' }),
        },
        {
          id: 'copy-ent',
          label: 'Copy Entity ID',
          separatorBefore: true,
          onSelect: () => void copyClipboardText(ent.id),
        },
      ],
      ent.label
    );
  };

  const openPinContextMenu = (e: React.MouseEvent, pin: LevelPin) => {
    setSelected({ kind: 'pin', pin });
    const nextStatus: LevelPin['status'] = pin.status === 'open' ? 'resolved' : 'open';
    ctxMenu.openMenu(
      e,
      [
        {
          id: 'toggle-pin',
          label: pin.status === 'open' ? 'Mark Resolved' : 'Re-Open Pin',
          onSelect: () => ledgerApi.saveLevelPin({ ...pin, status: nextStatus }),
        },
        {
          id: 'copy-pin',
          label: `Copy Coords (${Math.round(pin.x)}, ${Math.round(pin.y)})`,
          onSelect: () => void copyClipboardText(`(${Math.round(pin.x)}, ${Math.round(pin.y)})`),
        },
        {
          id: 'delete-pin',
          label: 'Delete Pin',
          confirmLabel: 'Click again to delete',
          danger: true,
          separatorBefore: true,
          onSelect: async () => {
            await ledgerApi.removeLevelPin(pin.id);
            if (selected?.kind === 'pin' && selected.pin.id === pin.id) setSelected(null);
          },
        },
      ],
      pin.room_id
    );
  };

  const handleCellClick = async (col: number, row: number) => {
    const pos = cellToSvg(col, row);
    if (jumpRulerOn && map.mode === 'tilemap') {
      setJumpOrigin({ x: pos.cx, y: pos.cy });
      return;
    }
    if (pinMode) {
      await dropPinAtCell(col, row);
      setPinMode(false);
      return;
    }
    setSelected({ kind: 'cell', col, row, cell: cellLookup.get(`${col},${row}`) });
  };

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 12 }}>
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
              : selected?.kind === 'pin'
                ? `pin:${selected.pin.id}`
                : selectedEntity
                  ? `entity:${map.id}::${selectedEntity.kind}::${selectedEntity.id}`
                  : null
          }
          onSelectAlert={onSelectReviewAlert}
        />
      )}

      {/* Legend */}
      {map.legend.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
            Tile Legend
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {map.legend.map((item) => (
              <div key={item.code} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5 }}>
                <span
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: 3,
                    background: item.color,
                    border: '1px solid var(--border-strong)',
                    flexShrink: 0,
                  }}
                />
                <span>{item.label}</span>
                <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 10, marginLeft: 'auto' }}>
                  {item.code}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Entities */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
          Entities ({map.entities.length})
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {map.entities.map((ent) => {
            const isSel = selected?.kind === 'entity' && selected.id === ent.id;
            const rev = ledgerApi.ledger.level_entity_reviews?.[`${map.id}::${ent.kind}::${ent.id}`];
            return (
              <button
                key={ent.id}
                type="button"
                data-testid={`scene-outliner-${ent.id}`}
                className={isSel ? 'active' : 'ghost'}
                onClick={() => {
                  onClearLevelNote?.();
                  setSelected({ kind: 'entity', id: ent.id });
                }}
                onContextMenu={(e) => openEntityContextMenu(e, ent)}
                style={{ justifyContent: 'space-between', fontSize: 11.5, gap: 4 }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, overflow: 'hidden', minWidth: 0 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: ent.color, flexShrink: 0 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ent.label}</span>
                </span>
                {rev && (rev.status !== 'unreviewed' || rev.note.trim()) ? (
                  <span className={`pill pill-${rev.status}`} style={{ fontSize: 9, padding: '0 4px', flexShrink: 0 }}>
                    {rev.status}
                  </span>
                ) : (
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0 }}>
                    ({Math.round(ent.col)},{Math.round(ent.row)})
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Spatial Pins */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
          Spatial Pins ({mapPins.length})
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {mapPins.map((pin) => (
            <button
              key={pin.id}
              type="button"
              className={selected?.kind === 'pin' && selected.pin.id === pin.id ? 'active' : 'ghost'}
              onClick={() => setSelected({ kind: 'pin', pin })}
              onContextMenu={(e) => openPinContextMenu(e, pin)}
              style={{ justifyContent: 'space-between', fontSize: 11.5 }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {pin.note || `${pin.category} @ ${pin.room_id}`}
              </span>
              <span
                className={`pill ${
                  pin.status === 'open'
                    ? pin.agent_fix?.summary
                      ? 'pill-re-review'
                      : 'pill-edit'
                    : 'pill-approved'
                }`}
              >
                {pin.status === 'open' && pin.agent_fix?.summary ? 'verify' : pin.status}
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
          padding: '7px 12px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 13 }}>{map.name}</strong>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {map.cols}×{map.rows}
            {dragPreview
              ? ` · moving (${dragPreview.col}, ${dragPreview.row})`
              : hoveredCoord
                ? ` · cell (${hoveredCoord.col}, ${hoveredCoord.row})`
                : ''}
          </span>
          {map.externalFormat === 'tiled' && (
            <span className="pill pill-unreviewed" style={{ fontSize: 9.5 }} title="Tiled .tmj file — entity objects editable">
              Tiled .tmj
            </span>
          )}
          {!map.editable && (
            <span className="pill pill-unreviewed" style={{ fontSize: 9.5 }}>
              Read-Only
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={!pinMode && !jumpRulerOn ? 'active' : 'ghost'}
            onClick={() => {
              setPinMode(false);
              setJumpRulerOn(false);
            }}
            style={{ fontSize: 11.5, padding: '3px 8px' }}
            title="Drag entities or nudge with Arrow keys (W)"
          >
            Move (W)
          </button>
          <button
            type="button"
            className={pinMode ? 'primary' : 'ghost'}
            onClick={() => {
              setPinMode((v) => !v);
              setJumpRulerOn(false);
            }}
            style={{ fontSize: 11.5, padding: '3px 8px' }}
            title="Drop a spatial note for your coding agent (P)"
          >
            {pinMode ? 'Click Tile to Pin…' : '+ Pin (P)'}
          </button>
          {map.mode === 'tilemap' && (
            <button
              type="button"
              className={jumpRulerOn ? 'active' : 'ghost'}
              onClick={() => {
                setJumpRulerOn((v) => !v);
                setPinMode(false);
              }}
              style={{ fontSize: 11.5, padding: '3px 8px' }}
            >
              Jump Ruler
            </button>
          )}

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
              aria-label="2D grid view mode"
            >
              <button
                type="button"
                data-testid="view-mode-textured"
                className={viewMode === 'textured' ? 'active' : 'ghost'}
                onClick={() => handleSetViewMode('textured')}
                style={{ border: 'none', borderRadius: 0, padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                title="WYSIWYG view with tile and sprite assets"
              >
                WYSIWYG
              </button>
              <button
                type="button"
                data-testid="view-mode-blueprint"
                className={viewMode === 'blueprint' ? 'active' : 'ghost'}
                onClick={() => handleSetViewMode('blueprint')}
                style={{ border: 'none', borderRadius: 0, padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
                title="Color-coded schematic blueprint view"
              >
                Blueprint
              </button>
            </div>
          </span>

          {map.editable && (
            <>
              <span style={{ width: 1, height: 16, background: 'var(--border-subtle)', margin: '0 2px' }} />
              <button
                type="button"
                className="ghost"
                disabled={undo.past.length === 0}
                onClick={() => setUndo((p) => undoStep(p))}
                style={{ fontSize: 11, padding: '3px 6px' }}
              >
                Undo
              </button>
              <button
                type="button"
                className="ghost"
                disabled={undo.future.length === 0}
                onClick={() => setUndo((p) => redoStep(p))}
                style={{ fontSize: 11, padding: '3px 6px' }}
              >
                Redo
              </button>
              {isDirty && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setUndo(createUndoState(savedSnapshot))}
                  style={{ fontSize: 11, padding: '3px 6px' }}
                >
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
          {statusMsg && <span style={{ fontSize: 11, color: 'var(--status-approved)' }}>{statusMsg}</span>}
          <button type="button" className="ghost" style={{ fontSize: 11 }} onClick={onCopySetupPrompt}>
            {copiedPrompt ? 'Copied!' : 'Setup'}
          </button>
        </div>
      </div>

      {jumpRulerOn && map.mode === 'tilemap' && (
        <div
          style={{
            padding: '6px 12px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-elevated)',
            display: 'flex',
            gap: 12,
            alignItems: 'center',
            flexWrap: 'wrap',
            fontSize: 11.5,
          }}
        >
          <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>Click any ledge/tile to project jump arc:</span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            Peak px:
            <input
              type="number"
              value={jumpPeakPx}
              onChange={(e) => setJumpPeakPx(Math.max(16, Number(e.target.value) || 64))}
              style={{ width: 64, padding: '2px 5px' }}
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            Span px:
            <input
              type="number"
              value={jumpSpanPx}
              onChange={(e) => setJumpSpanPx(Math.max(24, Number(e.target.value) || 120))}
              style={{ width: 64, padding: '2px 5px' }}
            />
          </label>
          <button type="button" style={{ fontSize: 11 }} onClick={() => setJumpDir((d) => (d === 1 ? -1 : 1))}>
            Dir: {jumpDir === 1 ? 'Right →' : '← Left'}
          </button>
        </div>
      )}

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
              data-testid="worldgrid-fit-btn"
              onClick={() => {
                fitToViewport();
              }}
              style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
              title="Fit entire 2D tilemap into viewport"
            >
              Fit
            </button>
          }
        >
          <svg
            ref={svgRef}
            data-view-mode={viewMode}
            width={svgSize.width}
            height={svgSize.height}
            viewBox={`0 0 ${svgSize.width} ${svgSize.height}`}
          >
            {viewMode === 'textured' && map.defaultTexture && (
              <defs data-testid="wysiwyg-defs">
                <pattern
                  id="grid_default_tex"
                  patternUnits="userSpaceOnUse"
                  width={isHex ? hexR * 2 : cellPx}
                  height={isHex ? hexR * 2 : cellPx}
                >
                  <image
                    href={gridAssetUrl(map.defaultTexture)}
                    width={isHex ? hexR * 2 : cellPx}
                    height={isHex ? hexR * 2 : cellPx}
                    preserveAspectRatio="xMidYMid slice"
                    style={{ imageRendering: 'pixelated' }}
                  />
                </pattern>
              </defs>
            )}
            {/* Grid cells */}
            {Array.from({ length: map.rows }).map((_, row) =>
              Array.from({ length: map.cols }).map((__, col) => {
                const cell = cellLookup.get(`${col},${row}`);
                const isSel = selected?.kind === 'cell' && selected.col === col && selected.row === row;
                const isDropTarget = dragPreview && dragPreview.col === col && dragPreview.row === row;
                if (isHex) {
                  const { cx, cy } = hexCenter(col, row, hexR);
                  const pts = hexPoints(cx, cy, hexR - 1);
                  const useHexTex = viewMode === 'textured' && Boolean(map.defaultTexture);
                  return (
                    <g
                      key={`${col},${row}`}
                      onMouseEnter={() => setHoveredCoord({ col, row })}
                      onClick={() => void handleCellClick(col, row)}
                      onContextMenu={(e) => openCellContextMenu(e, col, row)}
                      style={{ cursor: pinMode || jumpRulerOn ? 'crosshair' : 'pointer' }}
                    >
                      {useHexTex && <polygon points={pts} fill="url(#grid_default_tex)" />}
                      <polygon
                        points={pts}
                        fill={cell ? cell.color : '#161b26'}
                        fillOpacity={useHexTex ? (cell ? 0.56 : 0.36) : cell ? 0.85 : 0.65}
                        stroke={isDropTarget ? 'var(--accent)' : isSel ? 'var(--accent)' : 'var(--border-subtle)'}
                        strokeWidth={isDropTarget || isSel ? 2.4 : 1}
                      />
                      <text
                        x={cx}
                        y={cy + 3}
                        textAnchor="middle"
                        fill="rgba(236,239,244,0.45)"
                        fontSize={8.5}
                        fontFamily="var(--font-mono)"
                      >
                        {col},{row}
                      </text>
                    </g>
                  );
                }
                const x = 20 + col * cellPx;
                const y = 20 + row * cellPx;
                const cellTex = viewMode === 'textured' ? cell?.texture : undefined;
                const useDefaultTex = viewMode === 'textured' && !cellTex && Boolean(map.defaultTexture);
                return (
                  <g
                    key={`${col},${row}`}
                    onMouseEnter={() => setHoveredCoord({ col, row })}
                    onClick={() => void handleCellClick(col, row)}
                    onContextMenu={(e) => openCellContextMenu(e, col, row)}
                    style={{ cursor: pinMode || jumpRulerOn ? 'crosshair' : 'pointer' }}
                  >
                    {useDefaultTex && (
                      <rect x={x} y={y} width={cellPx} height={cellPx} fill="url(#grid_default_tex)" />
                    )}
                    {cellTex ? (
                      <>
                        <image
                          href={gridAssetUrl(cellTex)}
                          x={x}
                          y={y}
                          width={cellPx}
                          height={cellPx}
                          preserveAspectRatio="none"
                          style={{ imageRendering: 'pixelated' }}
                        />
                        <rect
                          x={x}
                          y={y}
                          width={cellPx}
                          height={cellPx}
                          fill="none"
                          stroke={isDropTarget ? 'var(--accent)' : isSel ? 'var(--accent)' : 'rgba(0,0,0,0.22)'}
                          strokeWidth={isDropTarget || isSel ? 2.2 : 0.7}
                        />
                      </>
                    ) : (
                      <rect
                        x={x}
                        y={y}
                        width={cellPx}
                        height={cellPx}
                        fill={cell ? cell.color : 'var(--surface-tint)'}
                        fillOpacity={useDefaultTex ? (cell ? 0.52 : 0.32) : 1}
                        stroke={isDropTarget ? 'var(--accent)' : isSel ? 'var(--accent)' : 'var(--border-subtle)'}
                        strokeWidth={isDropTarget || isSel ? 2.2 : 0.8}
                      />
                    )}
                    {map.mode === 'tactical-square' && cellPx >= 28 && (
                      <text
                        x={x + 3}
                        y={y + 10}
                        fill="rgba(236,239,244,0.35)"
                        fontSize={8}
                        fontFamily="var(--font-mono)"
                      >
                        {col},{row}
                      </text>
                    )}
                  </g>
                );
              })
            )}

            {/* Entities (directly draggable when map.editable) */}
            {map.entities.map((ent) => {
              const col = dragPreview?.id === ent.id ? dragPreview.col : ent.col;
              const row = dragPreview?.id === ent.id ? dragPreview.row : ent.row;
              const pos = cellToSvg(col, row);
              const isSel = selected?.kind === 'entity' && selected.id === ent.id;
              const useSprite = viewMode === 'textured' && Boolean(ent.sprite);
              const spriteSize = isHex ? Math.round(hexR * 1.15) : Math.max(24, Math.round(cellPx * 0.96));
              const isSheet = Boolean(ent.spriteFrameWidth && ent.spriteFrameWidth > 0);
              return (
                <g
                  key={ent.id}
                  onPointerDown={(e) => startEntityDrag(e, ent)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected({ kind: 'entity', id: ent.id });
                  }}
                  onContextMenu={(e) => openEntityContextMenu(e, ent)}
                  style={{ cursor: pinMode || jumpRulerOn ? 'crosshair' : map.editable ? 'grab' : 'pointer' }}
                >
                  {useSprite && ent.sprite ? (
                    <>
                      <image
                        href={gridAssetUrl(ent.sprite)}
                        x={pos.cx - spriteSize / 2}
                        y={pos.cy - spriteSize / 2}
                        width={spriteSize}
                        height={spriteSize}
                        preserveAspectRatio={isSheet ? 'xMinYMin slice' : 'xMidYMid meet'}
                        style={{ imageRendering: 'pixelated' }}
                      />
                      {isSel && (
                        <circle
                          cx={pos.cx}
                          cy={pos.cy}
                          r={spriteSize / 2 + 2}
                          fill="none"
                          stroke="#ffffff"
                          strokeWidth={2.2}
                        />
                      )}
                    </>
                  ) : (
                    <circle
                      cx={pos.cx}
                      cy={pos.cy}
                      r={isSel ? 11.5 : 8.5}
                      fill={ent.color}
                      stroke={isSel ? '#ffffff' : '#0b0d10'}
                      strokeWidth={isSel ? 2.6 : 1.5}
                    />
                  )}
                  <text
                    x={pos.cx}
                    y={pos.cy - (useSprite ? spriteSize / 2 + 4 : 13)}
                    textAnchor="middle"
                    fill="#eceff4"
                    fontSize={9.5}
                    fontWeight={600}
                    style={{
                      pointerEvents: 'none',
                      ...(useSprite ? { paintOrder: 'stroke', stroke: '#0a0c10', strokeWidth: 2.5 } : {}),
                    }}
                  >
                    {ent.label}
                  </text>
                </g>
              );
            })}

            {/* Jump Ruler Arc */}
            {jumpArcPath && jumpOrigin && (
              <g style={{ pointerEvents: 'none' }}>
                <path d={jumpArcPath} fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeDasharray="5 3" />
                <circle cx={jumpOrigin.x} cy={jumpOrigin.y} r={5} fill="var(--accent)" />
              </g>
            )}

            {/* Spatial Pins */}
            {mapPins.map((pin) => {
              const col = Math.floor(pin.x / Math.max(1, map.tileSize));
              const row = Math.floor(pin.y / Math.max(1, map.tileSize));
              const pos = cellToSvg(col, row);
              const isSel = selected?.kind === 'pin' && selected.pin.id === pin.id;
              return (
                <g
                  key={pin.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelected({ kind: 'pin', pin });
                  }}
                  onContextMenu={(e) => openPinContextMenu(e, pin)}
                  style={{ cursor: 'pointer' }}
                >
                  <circle
                    cx={pos.cx}
                    cy={pos.cy}
                    r={isSel ? 9 : 7}
                    fill={pin.status === 'open' ? 'var(--accent)' : 'var(--status-approved)'}
                    stroke="#ffffff"
                    strokeWidth={1.8}
                  />
                </g>
              );
            })}

            {/* Interactive 2D Axis-Locked Movement Gizmo on Selected Editable Entity */}
            {!pinMode && !jumpRulerOn && map.editable && selectedEntity && (() => {
              const col = dragPreview?.id === selectedEntity.id ? dragPreview.col : selectedEntity.col;
              const row = dragPreview?.id === selectedEntity.id ? dragPreview.row : selectedEntity.row;
              const pos = cellToSvg(col, row);
              const isDraggingSel = dragPreview?.id === selectedEntity.id;
              return (
                <Gizmo2D
                  x={pos.cx}
                  y={pos.cy}
                  yUp={false}
                  size={Math.max(32, Math.round(cellPx * 1.15))}
                  activeAxis={isDraggingSel ? dragPreview.axis : null}
                  coordLabel={isDraggingSel ? `col ${Math.round(col)}, row ${Math.round(row)}` : undefined}
                  onAxisPointerDown={(e, axis) => startEntityDrag(e, selectedEntity, axis)}
                />
              );
            })()}
          </svg>
        </CanvasStage>
      </div>
    </div>
  );

  const rightPane = (() => {
    if (selected?.kind === 'pin') {
      const pin = mapPins.find((p) => p.id === selected.pin.id) || selected.pin;
      return (
        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>Spatial Pin — {pin.room_id}</strong>
            <span
              className={`pill ${
                pin.status === 'open'
                  ? pin.agent_fix?.summary
                    ? 'pill-re-review'
                    : 'pill-edit'
                  : 'pill-approved'
              }`}
            >
              {pin.status === 'open' && pin.agent_fix?.summary ? 're-review' : pin.status}
            </span>
          </div>
          {pin.status === 'open' && Boolean(pin.agent_fix?.summary) && (
            <AgentFixBanner
              status="re-review"
              agentFix={pin.agent_fix}
              onApprove={() => void ledgerApi.saveLevelPin({ ...pin, status: 'resolved' })}
              onReopen={() => void ledgerApi.saveLevelPin({ ...pin, status: 'open', agent_fix: undefined })}
            />
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
            Category
            <select
              value={pin.category}
              onChange={(e) => void ledgerApi.saveLevelPin({ ...pin, category: e.target.value })}
            >
              {PIN_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
            Feedback for Agent
            <DebouncedLedgerTextarea
              targetKey={`grid-pin::${pin.id}`}
              rows={5}
              value={pin.note}
              onCommit={(val) => void ledgerApi.saveLevelPin({ ...pin, note: val })}
              placeholder="Describe the layout, jump clearance, or tactical issue at this cell…"
            />
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="primary"
              onClick={() =>
                void ledgerApi.saveLevelPin({ ...pin, status: pin.status === 'open' ? 'resolved' : 'open' })
              }
            >
              {pin.status === 'open' ? 'Mark Resolved' : 'Reopen'}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                void ledgerApi.removeLevelPin(pin.id);
                setSelected(null);
              }}
            >
              Delete Pin
            </button>
          </div>
        </div>
      );
    }

    if (selectedEntity) {
      const key = `${map.id}::${selectedEntity.kind}::${selectedEntity.id}`;
      const rev = ledgerApi.ledger.level_entity_reviews?.[key] || {
        status: 'unreviewed' as ReviewStatus,
        tags: [],
        note: '',
        updated_at: '',
      };
      return (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <ObjectPropertyEditor
            title={selectedEntity.label}
            subtitle={`${selectedEntity.kind} · ${map.fileRel}`}
            dimension="2d-grid"
            editable={map.editable && Boolean(selectedEntity.sourcePath)}
            readOnlyReason={map.readOnlyReason}
            position={[Math.round(selectedEntity.col), Math.round(selectedEntity.row)]}
            positionStep={1}
            basicProps={extractBasicProperties(selectedEntity.rawObject || {}, EXCLUDED_GRID_PROPS)}
            rawObject={selectedEntity.rawObject}
            fieldContext={fieldContext}
            draftData={rawDoc}
            recordPathPrefix={selectedEntity.sourcePath}
            siblingObjects={map.entities.map((e) => e.rawObject).filter((r): r is Record<string, unknown> => Boolean(r))}
            onPositionChange={(next) => moveEntityToCell(selectedEntity, next[0] ?? 0, next[1] ?? 0)}
            onPropertyChange={(propKey, val) => editEntityProperty(selectedEntity, propKey, val)}
            onDuplicate={() => handleDuplicateEntity(selectedEntity)}
            onDelete={() => handleDeleteEntity(selectedEntity)}
          />
          <Disclosure
            key={`verdict-${selectedEntity.id}-${rev.status === 're-review' || rev.status === 'edit' || rev.status === 'redo' || Boolean(rev.agent_fix?.summary) || Boolean(rev.note?.trim()) ? 'open' : 'closed'}`}
            title="Review Verdict & Notes for Agent"
            defaultOpen={
              rev.status === 're-review' ||
              rev.status === 'edit' ||
              rev.status === 'redo' ||
              Boolean(rev.agent_fix?.summary) ||
              Boolean(rev.note?.trim())
            }
          >
            <VerdictPanel
              title={`${selectedEntity.label} (${selectedEntity.kind})`}
              subtitle={`Grid (${Math.round(selectedEntity.col)}, ${Math.round(selectedEntity.row)}) · ${map.fileRel}`}
              modality="level_entity"
              showTargetTier={false}
              status={rev.status}
              tags={rev.tags}
              note={rev.note}
              replies={rev.replies}
              onDeleteReply={(rep) =>
                void ledgerApi.deleteInboxItemReply(
                  {
                    uid: `level_entity_reviews:${key}`,
                    bucket: rev.status === 're-review' ? 're-verify' : 'agent',
                    section: 'level_entity_reviews',
                    tabId: 'levels',
                    sectionLabel: 'World & Scene',
                    key,
                    title: key,
                    status: rev.status,
                    note: rev.note || '',
                    tags: rev.tags || [],
                  },
                  rep.id
                )
              }
              agentFix={rev.agent_fix}
              source={rev.source}
              onChange={(patch) => void ledgerApi.setLevelEntityVerdict({ key, ...patch })}
            />
          </Disclosure>
        </div>
      );
    }

    if (selected?.kind === 'cell') {
      const key = `${map.id}::cell::${selected.col}_${selected.row}`;
      const rev = ledgerApi.ledger.level_entity_reviews?.[key] || {
        status: 'unreviewed' as ReviewStatus,
        tags: [],
        note: '',
        updated_at: '',
      };
      return (
        <VerdictPanel
          title={`Cell (${selected.col}, ${selected.row})`}
          subtitle={`${selected.cell ? `${selected.cell.label} [${selected.cell.code}]` : 'Empty cell'} · ${map.fileRel}`}
          modality="level_entity"
          showTargetTier={false}
          status={rev.status}
          tags={rev.tags}
          note={rev.note}
          replies={rev.replies}
          onDeleteReply={(rep) =>
            void ledgerApi.deleteInboxItemReply(
              {
                uid: `level_entity_reviews:${key}`,
                bucket: rev.status === 're-review' ? 're-verify' : 'agent',
                section: 'level_entity_reviews',
                tabId: 'levels',
                sectionLabel: 'World & Scene',
                key,
                title: key,
                status: rev.status,
                note: rev.note || '',
                tags: rev.tags || [],
              },
              rep.id
            )
          }
          onChange={(patch) => void ledgerApi.setLevelEntityVerdict({ key, ...patch })}
        />
      );
    }

    if (selectedLevelNote) {
      return (
        <SceneLevelNoteInspector
          note={selectedLevelNote}
          sceneLabel={map.name}
          ledgerApi={ledgerApi}
          onClose={() => onClearLevelNote?.()}
        />
      );
    }

    return (
      <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <strong style={{ fontSize: 13 }}>World &amp; Scene — {map.name}</strong>
        <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
          Drag any entity to reposition it directly (or nudge with <strong>Arrow</strong> keys) and press{' '}
          <strong>Save</strong>. Use <strong>+ Pin (P)</strong> for structural changes you want your coding agent to
          handle.
        </p>
        <DebouncedLedgerTextarea
          targetKey={`grid-general::${map.id}`}
          rows={6}
          value={ledgerApi.ledger.level_general_feedback?.[map.id] || ''}
          onCommit={(val) => void ledgerApi.setLevelGeneralFeedback(map.id, val)}
          placeholder="Notes on pacing, jump clearances, chokepoints, or tactical variety…"
        />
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
