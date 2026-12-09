import React, { useCallback, useRef, useState } from 'react';

export type StageBackdrop = 'dark' | 'checker' | 'light' | 'crypt';

export const BACKDROP_ORDER: StageBackdrop[] = ['checker', 'dark', 'crypt', 'light'];

export interface CanvasStageProps {
  backdrop: StageBackdrop;
  onBackdropChange: (b: StageBackdrop) => void;
  zoom: number;
  onZoomChange: (z: number) => void;
  minZoom?: number;
  maxZoom?: number;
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
  toolbarExtra,
  children,
  onStageClick,
}) => {
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; px: number; py: number; moved: boolean }>({
    active: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
    moved: false,
  });

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const next = Math.max(minZoom, Math.min(maxZoom, Number((zoom * factor).toFixed(3))));
      onZoomChange(next);
    },
    [zoom, minZoom, maxZoom, onZoomChange]
  );

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    dragRef.current = {
      active: true,
      sx: e.clientX,
      sy: e.clientY,
      px: pan.x,
      py: pan.y,
      moved: false,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.sx;
    const dy = e.clientY - dragRef.current.sy;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      dragRef.current.moved = true;
    }
    setPan({ x: dragRef.current.px + dx, y: dragRef.current.py + dy });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    const wasDrag = dragRef.current.moved;
    dragRef.current.active = false;
    if (!wasDrag && onStageClick) {
      onStageClick(e);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '6px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {[1, 2, 4, 8].map((z) => (
            <button
              key={z}
              className={Math.abs(zoom - z) < 0.05 ? 'active' : ''}
              onClick={() => onZoomChange(z)}
              title={`Zoom ${z}×`}
            >
              {z}×
            </button>
          ))}
          <button
            onClick={() => {
              onZoomChange(1);
              setPan({ x: 0, y: 0 });
            }}
            title="Reset zoom and pan"
          >
            Reset
          </button>
          <span className="mono" style={{ color: 'var(--text-muted)', marginLeft: 4 }}>
            {Math.round(zoom * 100)}%
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {toolbarExtra}
          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            {BACKDROP_ORDER.map((b) => (
              <button
                key={b}
                className={backdrop === b ? 'active' : ''}
                onClick={() => onBackdropChange(b)}
                title={`Backdrop: ${b} (C)`}
                style={{ padding: '4px 7px', fontSize: 11, textTransform: 'capitalize' }}
              >
                {b}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        className={`backdrop-${backdrop}`}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          dragRef.current.active = false;
        }}
        style={{
          position: 'relative',
          flex: 1,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: dragRef.current.active ? 'grabbing' : 'grab',
          userSelect: 'none',
        }}
      >
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: 'center center',
            transition: dragRef.current.active ? 'none' : 'transform 0.05s ease-out',
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
};
