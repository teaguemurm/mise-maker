import React, { useState } from 'react';
import { BACKDROP_ORDER, CanvasStage, type StageBackdrop } from './CanvasStage.tsx';
import { useHotkeys } from './useHotkeys.ts';

export interface LightboxProps {
  open: boolean;
  title: string;
  imageUrl: string;
  tilePreview: boolean;
  onToggleTilePreview: () => void;
  backdrop: StageBackdrop;
  onBackdropChange: (b: StageBackdrop) => void;
  onClose: () => void;
}

export const Lightbox: React.FC<LightboxProps> = ({
  open,
  title,
  imageUrl,
  tilePreview,
  onToggleTilePreview,
  backdrop,
  onBackdropChange,
  onClose,
}) => {
  const [zoom, setZoom] = useState(4);

  useHotkeys(
    {
      Escape: onClose,
      f: onClose,
      t: onToggleTilePreview,
      c: () => {
        const idx = BACKDROP_ORDER.indexOf(backdrop);
        onBackdropChange(BACKDROP_ORDER[(idx + 1) % BACKDROP_ORDER.length]);
      },
    },
    open
  );

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        background: 'var(--bg-overlay, rgba(6, 8, 12, 0.94))',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong>{title}</strong>
          <span className="kbd">Esc</span>
          <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Wheel zoom • Drag pan</span>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className={tilePreview ? 'active' : ''} onClick={onToggleTilePreview}>
            2×2 Tile Seam <span className="kbd">T</span>
          </button>
          <button onClick={onClose}>Close</button>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        <CanvasStage
          backdrop={backdrop}
          onBackdropChange={onBackdropChange}
          zoom={zoom}
          onZoomChange={setZoom}
        >
          {tilePreview ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', lineHeight: 0 }}>
              {[0, 1, 2, 3].map((i) => (
                <img key={i} src={imageUrl} alt={title} className="pixelated" draggable={false} />
              ))}
            </div>
          ) : (
            <img src={imageUrl} alt={title} className="pixelated" draggable={false} />
          )}
        </CanvasStage>
      </div>
    </div>
  );
};
