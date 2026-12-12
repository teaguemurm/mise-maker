import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BACKDROP_ORDER, type StageBackdrop } from '../design/CanvasStage.tsx';
import {
  ContextMenu,
  type ContextMenuItem,
  copyClipboardText,
  useContextMenu,
} from '../design/ContextMenu.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import {
  extractNarrativeEdges,
  getInputPinLocalPos,
  getNarrativeNodeHeight,
  getOutputPinLocalPos,
  hasNodeMetaRow,
  NARRATIVE_BODY_H,
  NARRATIVE_HEADER_H,
  NARRATIVE_META_H,
  NARRATIVE_NODE_W,
  NARRATIVE_PIN_ROW_H,
  type NarrativeEdge,
  type NarrativeGraph,
  type NarrativeLintIssue,
  type NarrativeNode,
  type NarrativePinRef,
  type NarrativePoint,
} from '../shared/narrativeGraph.ts';
import type { ReviewStatus } from '../shared/types.ts';

export type NodeSpawnKind = 'dialogue' | 'branch' | 'end';

export interface NarrativeGraphCanvasProps {
  graph: NarrativeGraph;
  positions: Record<string, NarrativePoint>;
  autoPlacedIds: string[];
  selectedNodeId: string;
  selectedEdgeId: string | null;
  playTrail: string[];
  issuesByNode: Map<string, NarrativeLintIssue[]>;
  reviewStatusByNode: Map<string, ReviewStatus>;
  backdrop: StageBackdrop;
  onBackdropChange: (b: StageBackdrop) => void;
  leftToolbar?: React.ReactNode;
  rightToolbar?: React.ReactNode;
  onSelectNode: (nodeId: string) => void;
  onSelectEdge: (edge: NarrativeEdge | null) => void;
  onFocusNodeEditor: (nodeId: string, choiceIndex?: number | null) => void;
  onMoveNode: (nodeId: string, pos: NarrativePoint) => void;
  onConnectPin: (source: NarrativePinRef, targetNodeId: string | null) => void;
  onAddNodeAt: (kind: NodeSpawnKind, pos: NarrativePoint) => void;
  onSpawnAndConnect: (source: NarrativePinRef, kind: NodeSpawnKind, pos: NarrativePoint) => void;
  onInsertNodeOnEdge: (source: NarrativePinRef, targetNodeId: string, pos: NarrativePoint) => void;
  onAddChoice: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onSetStartNode: (nodeId: string) => void;
  onToggleEndNode: (nodeId: string) => void;
  onDisconnectNodeLinks: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onAutoLayout: () => void;
  onStartPlaythroughFrom: (nodeId: string) => void;
  onSetNodeVerdict: (nodeId: string, status: ReviewStatus) => void;
  onSwitchToRaw: () => void;
}

const BACKDROP_LABELS: Record<StageBackdrop, string> = {
  checker: 'Grid',
  dark: 'Dark',
  crypt: 'Warm',
  light: 'Light',
};

const SNAP_GRID = 16;

function snapVal(v: number, enabled: boolean): number {
  return enabled ? Math.round(v / SNAP_GRID) * SNAP_GRID : Math.round(v);
}

function clipText(str: string, max: number): string {
  if (str.length <= max) return str;
  return `${str.slice(0, Math.max(1, max - 1))}…`;
}

function splitTwoLines(text: string, maxPerLine = 32): [string, string] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return ['(empty dialogue)', ''];
  if (clean.length <= maxPerLine) return [clean, ''];
  const cut = clean.lastIndexOf(' ', maxPerLine);
  const splitAt = cut > 10 ? cut : maxPerLine;
  const line1 = clean.slice(0, splitAt).trim();
  const rest = clean.slice(splitAt).trim();
  return [line1, clipText(rest, maxPerLine)];
}

function buildWirePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  isSelfLoop = false
): { d: string; labelX: number; labelY: number } {
  if (isSelfLoop) {
    const loopH = 58;
    const d = `M ${x1} ${y1} C ${x1 + 78} ${y1 + 8}, ${x1 + 78} ${y1 - loopH}, ${(x1 + x2) / 2} ${y1 - loopH} C ${x2 - 78} ${y1 - loopH}, ${x2 - 78} ${y2 - 8}, ${x2} ${y2}`;
    return { d, labelX: (x1 + x2) / 2, labelY: y1 - loopH - 6 };
  }
  if (x2 >= x1 - 24) {
    const dx = Math.max(54, Math.min(220, Math.abs(x2 - x1) * 0.48));
    const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    return { d, labelX: (x1 + x2) / 2, labelY: (y1 + y2) / 2 - 7 };
  }
  // Back-edge / cycle: arc cleanly around rather than cutting straight across cards
  const dy = Math.abs(y2 - y1);
  const arcDir = y2 >= y1 ? 1 : -1;
  const bendY = dy < 90 ? (y1 + y2) / 2 + arcDir * 72 : (y1 + y2) / 2;
  const d = `M ${x1} ${y1} C ${x1 + 92} ${y1}, ${x1 + 92} ${bendY}, ${(x1 + x2) / 2} ${bendY} C ${x2 - 92} ${bendY}, ${x2 - 92} ${y2}, ${x2} ${y2}`;
  return { d, labelX: (x1 + x2) / 2, labelY: bendY - 7 };
}

export const NarrativeGraphCanvas: React.FC<NarrativeGraphCanvasProps> = ({
  graph,
  positions,
  autoPlacedIds,
  selectedNodeId,
  selectedEdgeId,
  playTrail,
  issuesByNode,
  reviewStatusByNode,
  backdrop,
  onBackdropChange,
  leftToolbar,
  rightToolbar,
  onSelectNode,
  onSelectEdge,
  onFocusNodeEditor,
  onMoveNode,
  onConnectPin,
  onAddNodeAt,
  onSpawnAndConnect,
  onInsertNodeOnEdge,
  onAddChoice,
  onDuplicateNode,
  onSetStartNode,
  onToggleEndNode,
  onDisconnectNodeLinks,
  onDeleteNode,
  onAutoLayout,
  onStartPlaythroughFrom,
  onSetNodeVerdict,
  onSwitchToRaw,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ panX: 24, panY: 24, zoom: 1 });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const [snapOn, setSnapOn] = useState(true);
  const [spacePanning, setSpacePanning] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [dragNodePreview, setDragNodePreview] = useState<{
    nodeId: string;
    x: number;
    y: number;
  } | null>(null);
  const [wireDrag, setWireDrag] = useState<{
    source: NarrativePinRef;
    startWorld: NarrativePoint;
    curWorld: NarrativePoint;
    hoverTargetId: string | null;
    wasWired: boolean;
  } | null>(null);

  const ctxMenu = useContextMenu();
  const autoPlacedSet = useMemo(() => new Set(autoPlacedIds), [autoPlacedIds]);
  const edges = useMemo(() => extractNarrativeEdges(graph), [graph]);

  const effectivePos = useCallback(
    (nodeId: string): NarrativePoint => {
      if (dragNodePreview && dragNodePreview.nodeId === nodeId) {
        return { x: dragNodePreview.x, y: dragNodePreview.y };
      }
      return positions[nodeId] || graph.layout[nodeId] || { x: 40, y: 40 };
    },
    [dragNodePreview, positions, graph.layout]
  );

  const screenToWorld = useCallback((clientX: number, clientY: number): NarrativePoint => {
    const el = stageRef.current;
    if (!el) return { x: 40, y: 40 };
    const rect = el.getBoundingClientRect();
    const vp = viewportRef.current;
    return {
      x: (clientX - rect.left - vp.panX) / vp.zoom,
      y: (clientY - rect.top - vp.panY) / vp.zoom,
    };
  }, []);

  const fitToView = useCallback(() => {
    const el = stageRef.current;
    if (!el || graph.nodes.length === 0) {
      setViewport({ panX: 24, panY: 24, zoom: 1 });
      return;
    }
    const rect = el.getBoundingClientRect();
    const w = Math.max(320, rect.width);
    const h = Math.max(240, rect.height);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of graph.nodes) {
      const p = positions[n.id] || graph.layout[n.id] || { x: 40, y: 40 };
      const nh = getNarrativeNodeHeight(n);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + NARRATIVE_NODE_W);
      maxY = Math.max(maxY, p.y + nh);
    }

    const contentW = Math.max(260, maxX - minX);
    const contentH = Math.max(180, maxY - minY);
    const pad = 48;
    const zoom = Math.max(
      0.25,
      Math.min(1.05, Math.min((w - pad * 2) / contentW, (h - pad * 2) / contentH))
    );
    const cleanZoom = Math.round(zoom * 100) / 100;
    const centeredPanX = Math.round((w - contentW * cleanZoom) / 2 - minX * cleanZoom);
    const centeredPanY = Math.round((h - contentH * cleanZoom) / 2 - minY * cleanZoom);
    const panX = Math.max(Math.round(24 - minX * cleanZoom), centeredPanX);
    const panY = Math.max(Math.round(24 - minY * cleanZoom), centeredPanY);
    setViewport({ panX, panY, zoom: cleanZoom });
  }, [graph, positions]);

  // Fit graph once per file switch (set ref inside rAF so async position loads don't cancel before fitting)
  const lastFittedGraphIdRef = useRef<string>('');
  useEffect(() => {
    if (!graph.id || lastFittedGraphIdRef.current === graph.id) return;
    const raf = window.requestAnimationFrame(() => {
      fitToView();
      lastFittedGraphIdRef.current = graph.id;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [graph.id, fitToView]);

  // Spacebar panning state
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          setSpacePanning(true);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePanning(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    setViewport((prev) => {
      const factor = e.deltaY < 0 ? 1.13 : 1 / 1.13;
      const nextZoom = Math.max(0.28, Math.min(2.4, Math.round(prev.zoom * factor * 1000) / 1000));
      const worldX = (mx - prev.panX) / prev.zoom;
      const worldY = (my - prev.panY) / prev.zoom;
      return {
        zoom: nextZoom,
        panX: mx - worldX * nextZoom,
        panY: my - worldY * nextZoom,
      };
    });
  }, []);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Allow left-drag on empty canvas, middle-mouse anywhere, or Space+left-drag
    const isMiddle = e.button === 1;
    const isLeft = e.button === 0;
    if (!isMiddle && !isLeft) return;
    if (isLeft && !spacePanning) {
      const target = e.target as HTMLElement | SVGElement | null;
      if (target?.closest('[data-narr-interactive="true"]')) return;
    }

    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origPanX = viewportRef.current.panX;
    const origPanY = viewportRef.current.panY;
    let moved = false;
    setIsPanning(true);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      setViewport((prev) => ({ ...prev, panX: origPanX + dx, panY: origPanY + dy }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setIsPanning(false);
      if (!moved) {
        onSelectEdge(null);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleStageContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | SVGElement | null;
    if (target?.closest('[data-narr-interactive="true"]')) return;
    const worldPt = screenToWorld(e.clientX, e.clientY);
    const spawnPos = {
      x: snapVal(worldPt.x, snapOn),
      y: snapVal(worldPt.y, snapOn),
    };
    ctxMenu.openMenu(
      e,
      [
        {
          id: 'add-dialogue',
          label: 'Add Dialogue Node Here',
          onSelect: () => onAddNodeAt('dialogue', spawnPos),
        },
        {
          id: 'add-branch',
          label: 'Add Branching Node (2 Choices)',
          onSelect: () => onAddNodeAt('branch', spawnPos),
        },
        {
          id: 'add-end',
          label: 'Add End Node Here',
          onSelect: () => onAddNodeAt('end', spawnPos),
        },
        {
          id: 'auto-layout',
          label: 'Auto-Layout Graph',
          separatorBefore: true,
          onSelect: onAutoLayout,
        },
        {
          id: 'fit-view',
          label: 'Fit Graph to View',
          onSelect: fitToView,
        },
        {
          id: 'open-raw',
          label: 'Open Raw Data Editor',
          separatorBefore: true,
          onSelect: onSwitchToRaw,
        },
      ],
      'Narrative Canvas'
    );
  };

  const handleNodePointerDown = (e: React.PointerEvent, node: NarrativeNode) => {
    if (e.button !== 0 || spacePanning) return;
    const target = e.target as HTMLElement | SVGElement | null;
    if (target?.closest('[data-narr-pin="true"]') || target?.closest('[data-narr-btn="true"]')) {
      return;
    }
    e.stopPropagation();
    onSelectNode(node.id);
    onSelectEdge(null);

    const startWorld = screenToWorld(e.clientX, e.clientY);
    const orig = effectivePos(node.id);
    let latestX = orig.x;
    let latestY = orig.y;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const cur = screenToWorld(ev.clientX, ev.clientY);
      const useSnap = ev.shiftKey ? !snapOn : snapOn;
      const nx = snapVal(orig.x + (cur.x - startWorld.x), useSnap);
      const ny = snapVal(orig.y + (cur.y - startWorld.y), useSnap);
      if (nx !== latestX || ny !== latestY) {
        moved = true;
        latestX = nx;
        latestY = ny;
        setDragNodePreview({ nodeId: node.id, x: nx, y: ny });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDragNodePreview(null);
      if (moved) {
        onMoveNode(node.id, { x: latestX, y: latestY });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const findDropTargetNode = useCallback(
    (worldPt: NarrativePoint): string | null => {
      // Check input pins first with generous hit radius, then node card body
      for (const n of graph.nodes) {
        const p = effectivePos(n.id);
        const pin = getInputPinLocalPos(n);
        const dx = worldPt.x - (p.x + pin.x);
        const dy = worldPt.y - (p.y + pin.y);
        if (dx * dx + dy * dy <= 24 * 24) return n.id;
      }
      for (const n of graph.nodes) {
        const p = effectivePos(n.id);
        const h = getNarrativeNodeHeight(n);
        if (
          worldPt.x >= p.x - 10 &&
          worldPt.x <= p.x + NARRATIVE_NODE_W + 6 &&
          worldPt.y >= p.y - 6 &&
          worldPt.y <= p.y + h + 6
        ) {
          return n.id;
        }
      }
      return null;
    },
    [graph.nodes, effectivePos]
  );

  const handleOutputPinPointerDown = (
    e: React.PointerEvent,
    node: NarrativeNode,
    choiceIndex: number | null,
    isWired: boolean
  ) => {
    if (e.button !== 0 || spacePanning) return;
    e.stopPropagation();
    e.preventDefault();

    const source: NarrativePinRef = { nodeId: node.id, choiceIndex };
    // Unreal Blueprint shortcut: Alt+Click pin breaks wire immediately
    if (e.altKey) {
      if (isWired) onConnectPin(source, null);
      return;
    }

    onSelectNode(node.id);
    const nodePos = effectivePos(node.id);
    const localPin = getOutputPinLocalPos(node, choiceIndex);
    const startWorld = { x: nodePos.x + localPin.x, y: nodePos.y + localPin.y };
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    let latestWorld = startWorld;
    let latestHover: string | null = null;

    setWireDrag({
      source,
      startWorld,
      curWorld: startWorld,
      hoverTargetId: null,
      wasWired: isWired,
    });

    const onMove = (ev: PointerEvent) => {
      const worldPt = screenToWorld(ev.clientX, ev.clientY);
      const hoverId = findDropTargetNode(worldPt);
      latestWorld = worldPt;
      latestHover = hoverId;
      setWireDrag({
        source,
        startWorld,
        curWorld: worldPt,
        hoverTargetId: hoverId,
        wasWired: isWired,
      });
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setWireDrag(null);

      const dist = Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY);
      if (latestHover) {
        onConnectPin(source, latestHover);
        return;
      }
      if (dist >= 16) {
        // Blueprint Spawn & Connect menu right where the wire was released!
        const spawnPos = {
          x: snapVal(latestWorld.x, snapOn),
          y: snapVal(latestWorld.y - Math.round(NARRATIVE_HEADER_H / 2), snapOn),
        };
        const items: ContextMenuItem[] = [
          {
            id: 'spawn-dialogue',
            label: 'New Dialogue Node',
            onSelect: () => onSpawnAndConnect(source, 'dialogue', spawnPos),
          },
          {
            id: 'spawn-branch',
            label: 'New Branching Node (2 Choices)',
            onSelect: () => onSpawnAndConnect(source, 'branch', spawnPos),
          },
          {
            id: 'spawn-end',
            label: 'New End Node',
            onSelect: () => onSpawnAndConnect(source, 'end', spawnPos),
          },
        ];
        if (isWired) {
          items.push({
            id: 'break-existing',
            label: 'Break Existing Link',
            separatorBefore: true,
            danger: true,
            onSelect: () => onConnectPin(source, null),
          });
        }
        ctxMenu.openMenu(
          {
            clientX: ev.clientX,
            clientY: ev.clientY,
            shiftKey: false,
            target: ev.target,
            preventDefault: () => {},
            stopPropagation: () => {},
          } as unknown as React.MouseEvent,
          items,
          'Connect Wire To…'
        );
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const openPinContextMenu = (
    e: React.MouseEvent,
    node: NarrativeNode,
    choiceIndex: number | null,
    isWired: boolean
  ) => {
    const source: NarrativePinRef = { nodeId: node.id, choiceIndex };
    const pos = effectivePos(node.id);
    const spawnPos = {
      x: snapVal(pos.x + NARRATIVE_NODE_W + 70, snapOn),
      y: snapVal(pos.y + (choiceIndex ?? 0) * 60, snapOn),
    };
    const items: ContextMenuItem[] = [
      {
        id: 'pin-spawn-dialogue',
        label: 'Create & Connect Dialogue Node',
        onSelect: () => onSpawnAndConnect(source, 'dialogue', spawnPos),
      },
      {
        id: 'pin-spawn-end',
        label: 'Create & Connect End Node',
        onSelect: () => onSpawnAndConnect(source, 'end', spawnPos),
      },
    ];
    if (isWired) {
      items.push({
        id: 'pin-break',
        label: 'Break Link',
        shortcut: 'Alt+Click',
        separatorBefore: true,
        danger: true,
        onSelect: () => onConnectPin(source, null),
      });
    }
    ctxMenu.openMenu(
      e,
      items,
      choiceIndex === null ? `${node.id} · Next Pin` : `${node.id} · Choice #${choiceIndex + 1}`
    );
  };

  const openNodeContextMenu = (e: React.MouseEvent, node: NarrativeNode) => {
    onSelectNode(node.id);
    const isStart = node.id === graph.startId;
    const curStatus = reviewStatusByNode.get(node.id) || 'unreviewed';
    const hasOutgoing = Boolean(node.next || node.choices.some((c) => c.next));
    ctxMenu.openMenu(
      e,
      [
        {
          id: 'add-choice',
          label: 'Add Choice',
          onSelect: () => onAddChoice(node.id),
        },
        {
          id: 'duplicate-node',
          label: 'Duplicate Node',
          onSelect: () => onDuplicateNode(node.id),
        },
        {
          id: 'set-start',
          label: 'Set as Start Node',
          disabled: isStart,
          checked: isStart,
          onSelect: () => onSetStartNode(node.id),
        },
        {
          id: 'toggle-end',
          label: 'Mark as End Node',
          checked: node.end,
          onSelect: () => onToggleEndNode(node.id),
        },
        {
          id: 'disconnect-all',
          label: 'Disconnect All Links',
          separatorBefore: true,
          disabled: !hasOutgoing && !edges.some((ed) => ed.targetNodeId === node.id),
          onSelect: () => onDisconnectNodeLinks(node.id),
        },
        {
          id: 'delete-node',
          label: 'Delete Node',
          danger: true,
          disabled: graph.nodes.length <= 1,
          confirmLabel: `Confirm Delete "${node.id}"?`,
          onSelect: () => onDeleteNode(node.id),
        },
        {
          id: 'play-from',
          label: 'Start Playthrough from Here',
          separatorBefore: true,
          onSelect: () => onStartPlaythroughFrom(node.id),
        },
        {
          id: 'approve',
          label: 'Approve',
          separatorBefore: true,
          checked: curStatus === 'approved',
          onSelect: () => onSetNodeVerdict(node.id, 'approved'),
        },
        {
          id: 'edit',
          label: 'Tweak',
          checked: curStatus === 'edit',
          onSelect: () => onSetNodeVerdict(node.id, 'edit'),
        },
        {
          id: 'redo',
          label: 'Replace',
          checked: curStatus === 'redo',
          onSelect: () => onSetNodeVerdict(node.id, 'redo'),
        },
        {
          id: 'copy-id',
          label: 'Copy Node ID',
          separatorBefore: true,
          onSelect: () => void copyClipboardText(node.id),
        },
      ],
      node.id
    );
  };

  const openEdgeContextMenu = (
    e: React.MouseEvent,
    edge: NarrativeEdge,
    srcPos: NarrativePoint,
    dstPos: NarrativePoint
  ) => {
    onSelectEdge(edge);
    const midPos = {
      x: snapVal((srcPos.x + dstPos.x) / 2, snapOn),
      y: snapVal((srcPos.y + dstPos.y) / 2, snapOn),
    };
    const source: NarrativePinRef = {
      nodeId: edge.sourceNodeId,
      choiceIndex: edge.choiceIndex,
    };
    ctxMenu.openMenu(
      e,
      [
        {
          id: 'insert-between',
          label: 'Insert Node Between',
          onSelect: () => onInsertNodeOnEdge(source, edge.targetNodeId, midPos),
        },
        {
          id: 'edit-source',
          label: edge.choiceIndex !== null ? 'Edit Source Choice' : 'Edit Source Node',
          onSelect: () => onFocusNodeEditor(edge.sourceNodeId, edge.choiceIndex),
        },
        {
          id: 'break-edge',
          label: 'Break Link',
          shortcut: 'Alt+Click',
          separatorBefore: true,
          danger: true,
          onSelect: () => onConnectPin(source, null),
        },
      ],
      `${edge.sourceNodeId} → ${edge.targetNodeId}`
    );
  };

  const nodeMap = useMemo(() => {
    const m = new Map<string, NarrativeNode>();
    for (const n of graph.nodes) m.set(n.id, n);
    return m;
  }, [graph.nodes]);

  const gridSize = SNAP_GRID * viewport.zoom;
  const showDotGrid = backdrop !== 'checker';
  const dotColor = backdrop === 'light' ? 'rgba(20, 26, 38, 0.14)' : 'rgba(255, 255, 255, 0.08)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Slim Contextual Canvas Bar */}
      <div
        style={{
          minHeight: 38,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          rowGap: 4,
          columnGap: 6,
          padding: '4px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', minWidth: 0 }}>
          {leftToolbar}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, marginLeft: 'auto', minWidth: 0 }}>
          {rightToolbar}
          <button
            type="button"
            className={snapOn ? 'active' : 'ghost'}
            onClick={() => setSnapOn((s) => !s)}
            style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
            title="Snap dragged nodes to 16px grid (hold Shift to temporarily invert)"
          >
            Snap
          </button>
          <button
            type="button"
            className="ghost"
            onClick={fitToView}
            style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
            title="Fit all nodes into view"
          >
            Fit
          </button>
          <PopoverMenu
            label={<span className="mono">{Math.round(viewport.zoom * 100)}%</span>}
            align="right"
            width={215}
            title="Zoom & Canvas Backdrop"
          >
            <div style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
              Zoom
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              {[0.5, 0.75, 1, 1.5].map((z) => (
                <button
                  key={z}
                  type="button"
                  className={Math.abs(viewport.zoom - z) < 0.05 ? 'active' : ''}
                  onClick={() => setViewport((prev) => ({ ...prev, zoom: z }))}
                  style={{ flex: 1, justifyContent: 'center', padding: '4px 0', fontSize: 11 }}
                >
                  {Math.round(z * 100)}%
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={fitToView}
              style={{ justifyContent: 'center', fontSize: 11 }}
            >
              Fit to View
            </button>

            <div
              style={{
                fontSize: 10,
                textTransform: 'uppercase',
                color: 'var(--text-muted)',
                borderTop: '1px solid var(--border-subtle)',
                paddingTop: 8,
              }}
            >
              Backdrop
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
              {BACKDROP_ORDER.map((b) => (
                <button
                  key={b}
                  type="button"
                  className={backdrop === b ? 'active' : ''}
                  onClick={() => onBackdropChange(b)}
                  style={{ justifyContent: 'center', fontSize: 11 }}
                >
                  {BACKDROP_LABELS[b]}
                </button>
              ))}
            </div>
          </PopoverMenu>
        </div>
      </div>

      {/* Interactive Blueprint Viewport */}
      <div
        ref={stageRef}
        data-testid="narrative-graph-canvas"
        className={`backdrop-${backdrop}`}
        onWheel={handleWheel}
        onPointerDown={handleStagePointerDown}
        onContextMenu={handleStageContextMenu}
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          cursor: isPanning || spacePanning ? 'grabbing' : wireDrag ? 'crosshair' : 'default',
          userSelect: 'none',
          backgroundImage: showDotGrid
            ? `radial-gradient(${dotColor} 1px, transparent 1px)`
            : undefined,
          backgroundSize: showDotGrid ? `${Math.max(10, gridSize)}px ${Math.max(10, gridSize)}px` : undefined,
          backgroundPosition: showDotGrid ? `${viewport.panX}px ${viewport.panY}px` : undefined,
        }}
      >
        <svg
          width="100%"
          height="100%"
          style={{ display: 'block', overflow: 'visible' }}
        >
          <defs>
            <marker id="narr-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#6b778c" />
            </marker>
            <marker id="narr-arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#58d1eb" />
            </marker>
            <marker id="narr-arrow-cond" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#e3b341" />
            </marker>
            <marker id="narr-arrow-selected" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#f0883e" />
            </marker>
          </defs>

          <g transform={`translate(${viewport.panX}, ${viewport.panY}) scale(${viewport.zoom})`}>
            {/* Edges / Wires */}
            {edges.map((edge) => {
              if (edge.broken) return null;
              const srcNode = nodeMap.get(edge.sourceNodeId);
              const dstNode = nodeMap.get(edge.targetNodeId);
              if (!srcNode || !dstNode) return null;
              const srcPos = effectivePos(srcNode.id);
              const dstPos = effectivePos(dstNode.id);
              const outLocal = getOutputPinLocalPos(srcNode, edge.choiceIndex);
              const inLocal = getInputPinLocalPos(dstNode);
              const x1 = srcPos.x + outLocal.x;
              const y1 = srcPos.y + outLocal.y;
              const x2 = dstPos.x + inLocal.x;
              const y2 = dstPos.y + inLocal.y;

              const { d, labelX, labelY } = buildWirePath(
                x1,
                y1,
                x2,
                y2,
                edge.sourceNodeId === edge.targetNodeId
              );

              const isSel = selectedEdgeId === edge.id;
              const isHov = hoveredEdgeId === edge.id;
              const onTrail =
                playTrail.includes(edge.sourceNodeId) && playTrail.includes(edge.targetNodeId);
              const stroke = isSel
                ? '#f0883e'
                : isHov || onTrail
                ? '#58d1eb'
                : edge.condition
                ? '#b3882b'
                : '#5a667d';
              const marker = isSel
                ? 'url(#narr-arrow-selected)'
                : isHov || onTrail
                ? 'url(#narr-arrow-active)'
                : edge.condition
                ? 'url(#narr-arrow-cond)'
                : 'url(#narr-arrow)';

              return (
                <g
                  key={edge.id}
                  data-narr-interactive="true"
                  data-testid={`narr-edge-${edge.id}`}
                  onMouseEnter={() => setHoveredEdgeId(edge.id)}
                  onMouseLeave={() => setHoveredEdgeId((prev) => (prev === edge.id ? null : prev))}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (e.altKey) {
                      onConnectPin(
                        { nodeId: edge.sourceNodeId, choiceIndex: edge.choiceIndex },
                        null
                      );
                      return;
                    }
                    onSelectEdge(edge);
                  }}
                  onContextMenu={(e) => openEdgeContextMenu(e, edge, srcPos, dstPos)}
                  style={{ cursor: 'pointer' }}
                >
                  {/* Generous transparent hit target */}
                  <path d={d} fill="none" stroke="transparent" strokeWidth={14} />
                  <path
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={isSel ? 2.8 : isHov || onTrail ? 2.4 : 1.7}
                    strokeDasharray={edge.condition ? '5 3' : undefined}
                    markerEnd={marker}
                  />
                  {edge.condition && (
                    <g transform={`translate(${labelX}, ${labelY})`}>
                      <rect
                        x={-Math.min(72, edge.condition.length * 3.6 + 8)}
                        y={-9}
                        width={Math.min(144, edge.condition.length * 7.2 + 16)}
                        height={14}
                        rx={4}
                        fill="#141821"
                        stroke="#b3882b"
                        strokeWidth={0.8}
                      />
                      <text
                        x={0}
                        y={1}
                        textAnchor="middle"
                        fill="#e3b341"
                        fontSize={8.5}
                        fontFamily="var(--font-mono)"
                      >
                        {clipText(edge.condition, 20)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {/* Live Blueprint Wire Preview While Dragging */}
            {wireDrag && (() => {
              let tx = wireDrag.curWorld.x;
              let ty = wireDrag.curWorld.y;
              if (wireDrag.hoverTargetId) {
                const tn = nodeMap.get(wireDrag.hoverTargetId);
                if (tn) {
                  const tp = effectivePos(tn.id);
                  const inPin = getInputPinLocalPos(tn);
                  tx = tp.x + inPin.x;
                  ty = tp.y + inPin.y;
                }
              }
              const { d } = buildWirePath(wireDrag.startWorld.x, wireDrag.startWorld.y, tx, ty);
              return (
                <path
                  d={d}
                  fill="none"
                  stroke={wireDrag.hoverTargetId ? '#3fb950' : '#58d1eb'}
                  strokeWidth={2.4}
                  strokeDasharray="6 4"
                  pointerEvents="none"
                />
              );
            })()}

            {/* Blueprint Node Cards */}
            {graph.nodes.map((node) => {
              const pos = effectivePos(node.id);
              const h = getNarrativeNodeHeight(node);
              const isSel = node.id === selectedNodeId;
              const isStart = node.id === graph.startId;
              const isDropTarget = wireDrag?.hoverTargetId === node.id;
              const isAutoPlaced = autoPlacedSet.has(node.id);
              const isHov = hoveredNodeId === node.id;
              const nodeIssues = issuesByNode.get(node.id) || [];
              const hasErr = nodeIssues.some((i) => i.severity === 'error');
              const hasWarn = nodeIssues.some((i) => i.severity === 'warn');
              const revStatus = reviewStatusByNode.get(node.id);

              const borderColor = isDropTarget
                ? '#3fb950'
                : isSel
                ? '#f0883e'
                : hasErr
                ? '#f85149'
                : hasWarn
                ? '#e3b341'
                : isStart
                ? '#3fb950'
                : isHov
                ? '#586985'
                : '#30394d';

              const headerFill = isStart
                ? 'rgba(63, 185, 80, 0.22)'
                : node.end
                ? 'rgba(88, 209, 235, 0.16)'
                : hasErr
                ? 'rgba(248, 81, 73, 0.22)'
                : 'rgba(130, 154, 194, 0.12)';

              const revColor =
                revStatus === 'approved'
                  ? '#3fb950'
                  : revStatus === 'edit'
                  ? '#e3b341'
                  : revStatus === 'redo'
                  ? '#f85149'
                  : null;

              const [line1, line2] = splitTwoLines(node.text, 33);
              const metaRow = hasNodeMetaRow(node);
              const rowsStartY = NARRATIVE_HEADER_H + NARRATIVE_BODY_H + (metaRow ? NARRATIVE_META_H : 0);
              const inPin = getInputPinLocalPos(node);
              const hasIncoming = edges.some((ed) => !ed.broken && ed.targetNodeId === node.id);

              return (
                <g
                  key={node.id}
                  data-narr-interactive="true"
                  data-testid={`narr-node-${node.id}`}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  onPointerDown={(e) => handleNodePointerDown(e, node)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onFocusNodeEditor(node.id, null);
                  }}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                  onContextMenu={(e) => openNodeContextMenu(e, node)}
                  style={{ cursor: 'grab' }}
                >
                  {/* Card Shadow + Background */}
                  <rect
                    x={0}
                    y={0}
                    width={NARRATIVE_NODE_W}
                    height={h}
                    rx={8}
                    fill={isSel ? '#1d1917' : '#131722'}
                    stroke={borderColor}
                    strokeWidth={isDropTarget ? 2.6 : isSel ? 2.2 : 1.25}
                    strokeDasharray={isAutoPlaced && !isSel ? '5 3' : undefined}
                  />

                  {/* Tinted Blueprint Header */}
                  <path
                    d={`M 8 0 H ${NARRATIVE_NODE_W - 8} Q ${NARRATIVE_NODE_W} 0 ${NARRATIVE_NODE_W} 8 V ${NARRATIVE_HEADER_H} H 0 V 8 Q 0 0 8 0 Z`}
                    fill={headerFill}
                  />
                  <line
                    x1={0}
                    y1={NARRATIVE_HEADER_H}
                    x2={NARRATIVE_NODE_W}
                    y2={NARRATIVE_HEADER_H}
                    stroke="rgba(255,255,255,0.08)"
                    strokeWidth={1}
                  />

                  {/* Input Pin Socket (Left Header Edge) */}
                  <g
                    data-narr-pin="true"
                    data-testid={`narr-pin-in-${node.id}`}
                    transform={`translate(${inPin.x}, ${inPin.y})`}
                  >
                    <circle r={11} fill="transparent" />
                    <circle
                      r={isDropTarget ? 6.5 : 5}
                      fill={isDropTarget ? '#3fb950' : hasIncoming ? '#58d1eb' : '#131722'}
                      stroke={isDropTarget ? '#b7f5c4' : hasIncoming ? '#58d1eb' : '#7b879d'}
                      strokeWidth={1.6}
                    />
                  </g>

                  {/* Node ID Title */}
                  <text
                    x={12}
                    y={18}
                    fill="#f0f4f8"
                    fontSize={10.5}
                    fontWeight={700}
                    fontFamily="var(--font-mono)"
                  >
                    {clipText(node.id, isStart || node.end ? 19 : 24)}
                  </text>

                  {/* Status / Role Badges in Header Right */}
                  <g transform={`translate(${NARRATIVE_NODE_W - 10}, 17)`}>
                    {isStart && (
                      <text textAnchor="end" fill="#3fb950" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
                        START
                      </text>
                    )}
                    {!isStart && node.end && (
                      <text textAnchor="end" fill="#58d1eb" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)">
                        END
                      </text>
                    )}
                    {!isStart && !node.end && isAutoPlaced && (
                      <text textAnchor="end" fill="#58d1eb" fontSize={8} fontWeight={700} fontFamily="var(--font-mono)">
                        NEW
                      </text>
                    )}
                    {revColor && (
                      <circle
                        cx={isStart || node.end || isAutoPlaced ? -38 : -3}
                        cy={-3}
                        r={3.5}
                        fill={revColor}
                      />
                    )}
                  </g>

                  {/* Speaker & 2-line Dialogue Preview */}
                  <text
                    x={10}
                    y={NARRATIVE_HEADER_H + 14}
                    fill="#58d1eb"
                    fontSize={9.5}
                    fontWeight={600}
                  >
                    {clipText(node.speaker || 'Narrator', 32)}
                  </text>
                  <text x={10} y={NARRATIVE_HEADER_H + 27} fill="#a8b3c7" fontSize={9.5}>
                    {line1}
                  </text>
                  {line2 && (
                    <text x={10} y={NARRATIVE_HEADER_H + 39} fill="#8a96ad" fontSize={9.5}>
                      {line2}
                    </text>
                  )}

                  {/* Optional Condition / Effects Meta Row */}
                  {metaRow && (
                    <text
                      x={10}
                      y={NARRATIVE_HEADER_H + NARRATIVE_BODY_H + 13}
                      fill={node.condition ? '#e3b341' : '#3fb950'}
                      fontSize={8.5}
                      fontFamily="var(--font-mono)"
                    >
                      {clipText(
                        [
                          node.condition ? `if ${node.condition}` : '',
                          node.effects
                            ? `set ${Object.entries(node.effects)
                                .map(([k, v]) => `${k}=${String(v)}`)
                                .join(', ')}`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · '),
                        36
                      )}
                    </text>
                  )}

                  {/* Divider above Pins */}
                  <line
                    x1={0}
                    y1={rowsStartY}
                    x2={NARRATIVE_NODE_W}
                    y2={rowsStartY}
                    stroke="rgba(255,255,255,0.08)"
                    strokeWidth={1}
                  />

                  {/* Output Pin Rows (Choices or Single Next / Terminal) */}
                  {node.choices.length > 0 ? (
                    node.choices.map((choice, cIdx) => {
                      const rowY = rowsStartY + cIdx * NARRATIVE_PIN_ROW_H;
                      const pinPos = getOutputPinLocalPos(node, cIdx);
                      const isBroken = Boolean(choice.next && !nodeMap.has(choice.next));
                      const isWired = Boolean(choice.next);
                      const pinColor = isBroken
                        ? '#f85149'
                        : choice.condition
                        ? '#e3b341'
                        : isWired
                        ? '#58d1eb'
                        : '#7b879d';
                      return (
                        <g key={cIdx}>
                          {cIdx > 0 && (
                            <line
                              x1={8}
                              y1={rowY}
                              x2={NARRATIVE_NODE_W - 8}
                              y2={rowY}
                              stroke="rgba(255,255,255,0.05)"
                              strokeWidth={1}
                            />
                          )}
                          <text
                            x={10}
                            y={rowY + 15}
                            fill={isBroken ? '#f85149' : '#d0d7e3'}
                            fontSize={9.2}
                          >
                            {choice.condition ? '⚿ ' : ''}
                            {clipText(choice.text, 28)}
                          </text>
                          <g
                            data-narr-pin="true"
                            data-testid={`narr-pin-out-${node.id}-${cIdx}`}
                            transform={`translate(${pinPos.x}, ${pinPos.y})`}
                            onPointerDown={(e) =>
                              handleOutputPinPointerDown(e, node, cIdx, isWired)
                            }
                            onContextMenu={(e) => openPinContextMenu(e, node, cIdx, isWired)}
                            style={{ cursor: 'crosshair' }}
                          >
                            <circle r={11} fill="transparent" />
                            <circle
                              r={5}
                              fill={isWired ? pinColor : '#131722'}
                              stroke={pinColor}
                              strokeWidth={1.6}
                            />
                          </g>
                        </g>
                      );
                    })
                  ) : (
                    (() => {
                      const rowY = rowsStartY;
                      const pinPos = getOutputPinLocalPos(node, null);
                      const isBroken = Boolean(node.next && !nodeMap.has(node.next));
                      const isWired = Boolean(node.next);
                      const pinColor = isBroken
                        ? '#f85149'
                        : isWired
                        ? '#58d1eb'
                        : node.end
                        ? '#3fb950'
                        : '#e3b341';
                      return (
                        <g>
                          <text
                            x={10}
                            y={rowY + 15}
                            fill={
                              isBroken
                                ? '#f85149'
                                : node.end && !isWired
                                ? '#3fb950'
                                : isWired
                                ? '#98a2b3'
                                : '#e3b341'
                            }
                            fontSize={9}
                            fontFamily="var(--font-mono)"
                          >
                            {isBroken
                              ? `✕ missing: ${clipText(node.next || '', 18)}`
                              : isWired
                              ? `Next → ${clipText(node.next || '', 21)}`
                              : node.end
                              ? 'Terminal (End)'
                              : 'Dead end (drag pin →)'}
                          </text>
                          <g
                            data-narr-pin="true"
                            data-testid={`narr-pin-out-${node.id}-next`}
                            transform={`translate(${pinPos.x}, ${pinPos.y})`}
                            onPointerDown={(e) =>
                              handleOutputPinPointerDown(e, node, null, isWired)
                            }
                            onContextMenu={(e) => openPinContextMenu(e, node, null, isWired)}
                            style={{ cursor: 'crosshair' }}
                          >
                            <circle r={11} fill="transparent" />
                            <circle
                              r={5}
                              fill={isWired ? pinColor : '#131722'}
                              stroke={pinColor}
                              strokeWidth={1.6}
                            />
                          </g>
                        </g>
                      );
                    })()
                  )}

                  {/* Quick + Choice Button on Hover / Selection */}
                  {(isSel || isHov) && (
                    <g
                      data-narr-btn="true"
                      data-testid={`narr-add-choice-${node.id}`}
                      transform={`translate(${NARRATIVE_NODE_W - 64}, ${h - 11})`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddChoice(node.id);
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <rect
                        x={0}
                        y={-9}
                        width={56}
                        height={15}
                        rx={4}
                        fill="#1f2738"
                        stroke="#3b4963"
                        strokeWidth={0.9}
                      />
                      <text
                        x={28}
                        y={1.5}
                        textAnchor="middle"
                        fill="#9cc3f5"
                        fontSize={8.5}
                        fontWeight={600}
                      >
                        + Choice
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        {/* Subtle Blueprint Hints Pill (Bottom-Left Overlay) */}
        <div
          style={{
            position: 'absolute',
            left: 10,
            bottom: 10,
            padding: '4px 8px',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(13, 17, 26, 0.82)',
            border: '1px solid var(--border-subtle)',
            fontSize: 10.5,
            color: 'var(--text-muted)',
            pointerEvents: 'none',
          }}
        >
          Right-click canvas/node/wire · Drag pin to wire or spawn · Alt+Click breaks link
        </div>
      </div>

      <ContextMenu {...ctxMenu.menuProps} />
    </div>
  );
};
