import React, { useEffect, useRef, useState } from 'react';
import { PopoverMenu } from './PopoverMenu.tsx';

export type StageBackdrop = 'dark' | 'checker' | 'light' | 'crypt';

export const BACKDROP_ORDER: StageBackdrop[] = ['checker', 'dark', 'crypt', 'light'];

const BACKDROP_LABELS: Record<StageBackdrop, string> = {
  checker: 'Grid',
  dark: 'Dark',
  crypt: 'Warm',
  light: 'Light',
};

export interface CanvasStageProps {
  backdrop: StageBackdrop;
  onBackdropChange: (b: StageBackdrop) => void;
  zoom: number;
  onZoomChange: (z: number) => void;
  minZoom?: number;
  maxZoom?: number;
  leftToolbar?: React.ReactNode;
  toolbarExtra?: React.ReactNode;
  children: React.ReactNode;
  onStageClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
}

export const CanvasStage: React.FC<CanvasStageProps> = ({
  backdrop,
  onBackdropChange,
  zoom,
  onZoomChange,
  minZoom = 0.35,
  maxZoom = 16,
  leftToolbar,
  toolbarExtra,
  children,
  onStageClick,
}) => {
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; px: number; py: number; moved: boolean }>({
    active: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
    moved: false,
  });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
      const next = Math.max(minZoom, Math.min(maxZoom, Number((zoomRef.current * factor).toFixed(3))));
      onZoomChangeRef.current(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [minZoom, maxZoom]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return;
    if (e.button !== 0 && e.button !== 1) return;
    dragRef.current = {
      active: true,
      sx: e.clientX,
      sy: e.clientY,
      px: pan.x,
      py: pan.y,
      moved: false,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.sx;
    const dy = e.clientY - dragRef.current.sy;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      dragRef.current.moved = true;
    }
    setPan({ x: dragRef.current.px + dx, y: dragRef.current.py + dy });
  };

  const endDrag = () => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    setIsDragging(false);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const wasDrag = dragRef.current.moved;
    endDrag();
    if (!wasDrag && onStageClick) {
      onStageClick(e);
    }
  };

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
          columnGap: 8,
          padding: '4px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 }}>
          {leftToolbar}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, marginLeft: 'auto' }}>
          {toolbarExtra}
          <PopoverMenu
            label={<span className="mono">{Math.round(zoom * 100)}%</span>}
            align="right"
            width={215}
            title="Zoom & Canvas Backdrop (C)"
          >
            <div style={{ fontSize: 10, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
              Zoom
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              {[1, 2, 4, 8].map((z) => (
                <button
                  key={z}
                  className={Math.abs(zoom - z) < 0.05 ? 'active' : ''}
                  onClick={() => onZoomChange(z)}
                  style={{ flex: 1, justifyContent: 'center', padding: '4px 0', fontSize: 11 }}
                >
                  {z}×
                </button>
              ))}
            </div>
            <button
              onClick={() => {
                onZoomChange(1);
                setPan({ x: 0, y: 0 });
              }}
              style={{ justifyContent: 'center', fontSize: 11 }}
            >
              Reset View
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
              Backdrop (C)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
              {BACKDROP_ORDER.map((b) => (
                <button
                  key={b}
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

      <div
        ref={stageRef}
        className={`backdrop-${backdrop}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={endDrag}
        onPointerLeave={endDrag}
        style={{
          position: 'relative',
          flex: 1,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: isDragging ? 'grabbing' : 'grab',
          userSelect: 'none',
        }}
      >
        <div
          data-testid="canvas-stage-viewport"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: 'center center',
            transition: isDragging ? 'none' : 'transform 0.05s ease-out',
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
};
