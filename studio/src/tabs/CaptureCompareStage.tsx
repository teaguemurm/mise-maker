import React, { useEffect, useRef, useState } from 'react';
import { computePixelDiff } from '../shared/captureGeometry.ts';

export type CompareMode = 'off' | 'swipe' | 'side-by-side' | 'diff' | 'blink';

interface CaptureCompareStageProps {
  mode: Exclude<CompareMode, 'off'>;
  beforeUrl: string;
  afterUrl: string;
  beforeLabel: string;
  afterLabel: string;
  pixelCrisp: boolean;
  naturalSize: { w: number; h: number };
  effectiveScale: number;
  swipePct: number;
  onSwipePctChange: (pct: number) => void;
  diffThreshold: number;
  onDiffThresholdChange: (threshold: number) => void;
  blinkShowAfter: boolean;
  onToggleBlink: () => void;
  onionOpacity: number;
  onOnionOpacityChange: (pct: number) => void;
}

export const CaptureCompareStage: React.FC<CaptureCompareStageProps> = ({
  mode,
  beforeUrl,
  afterUrl,
  beforeLabel,
  afterLabel,
  pixelCrisp,
  naturalSize,
  effectiveScale,
  swipePct,
  onSwipePctChange,
  diffThreshold,
  onDiffThresholdChange,
  blinkShowAfter,
  onToggleBlink,
  onionOpacity,
  onOnionOpacityChange,
}) => {
  const diffCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [diffPct, setDiffPct] = useState<number | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffDims, setDiffDims] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    if (mode !== 'diff') return;
    let cancelled = false;
    setDiffError(null);

    const loadImg = (src: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('Could not load image for pixel diff'));
        im.src = src;
      });

    void Promise.all([loadImg(beforeUrl), loadImg(afterUrl)])
      .then(([imBefore, imAfter]) => {
        if (cancelled) return;
        const maxW = 960;
        const srcW = Math.max(imBefore.naturalWidth || 1, imAfter.naturalWidth || 1);
        const srcH = Math.max(imBefore.naturalHeight || 1, imAfter.naturalHeight || 1);
        const scale = srcW > maxW ? maxW / srcW : 1;
        const w = Math.max(2, Math.round(srcW * scale));
        const h = Math.max(2, Math.round(srcH * scale));

        const cBefore = document.createElement('canvas');
        cBefore.width = w;
        cBefore.height = h;
        const ctxB = cBefore.getContext('2d');
        const cAfter = document.createElement('canvas');
        cAfter.width = w;
        cAfter.height = h;
        const ctxA = cAfter.getContext('2d');
        if (!ctxB || !ctxA) return;
        ctxB.drawImage(imBefore, 0, 0, w, h);
        ctxA.drawImage(imAfter, 0, 0, w, h);

        const dataB = ctxB.getImageData(0, 0, w, h);
        const dataA = ctxA.getImageData(0, 0, w, h);
        const result = computePixelDiff(dataB.data, dataA.data, w, h, diffThreshold);

        const canvas = diffCanvasRef.current;
        if (canvas) {
          canvas.width = w;
          canvas.height = h;
          const outCtx = canvas.getContext('2d');
          if (outCtx) {
            const imgData = new ImageData(new Uint8ClampedArray(result.diffRgba), w, h);
            outCtx.putImageData(imgData, 0, 0);
          }
        }
        setDiffDims({ w, h });
        setDiffPct(result.changedPct);
      })
      .catch((err) => {
        if (cancelled) return;
        setDiffError(err instanceof Error ? err.message : 'Pixel diff failed');
      });

    return () => {
      cancelled = true;
    };
  }, [mode, beforeUrl, afterUrl, diffThreshold]);

  if (mode === 'side-by-side') {
    return (
      <div
        data-testid="capture-compare-side"
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 12,
          width: '100%',
          maxWidth: '96%',
          maxHeight: '92%',
          alignItems: 'center',
        }}
      >
        {[
          { label: `BEFORE · ${beforeLabel}`, url: beforeUrl, col: 'var(--accent-text)', border: 'var(--accent-border)' },
          { label: `AFTER · ${afterLabel}`, url: afterUrl, col: 'var(--status-approved)', border: 'var(--status-approved-border)' },
        ].map((pane) => (
          <div key={pane.label} style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <span className="mono" style={{ fontSize: 10.5, fontWeight: 700, color: pane.col, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {pane.label}
            </span>
            <div style={{ border: `1px solid ${pane.border}`, borderRadius: 6, overflow: 'hidden', background: '#0e0d0c', boxShadow: 'var(--shadow-popover)' }}>
              <img
                src={pane.url}
                alt={pane.label}
                className={pixelCrisp ? 'pixelated' : ''}
                style={{ width: '100%', height: 'auto', maxHeight: '62vh', objectFit: 'contain', display: 'block' }}
              />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (mode === 'diff') {
    return (
      <div
        data-testid="capture-compare-diff"
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
          maxWidth: '94%',
          maxHeight: '94%',
        }}
      >
        <div
          style={{
            position: 'relative',
            borderRadius: 6,
            overflow: 'hidden',
            boxShadow: 'var(--shadow-popover)',
            border: '1px solid var(--border-strong)',
            background: '#0e0d0c',
            maxWidth: '100%',
          }}
        >
          <canvas
            ref={diffCanvasRef}
            className={pixelCrisp ? 'pixelated' : ''}
            style={{
              display: 'block',
              width: diffDims && naturalSize.w ? Math.round(naturalSize.w * effectiveScale) : 'auto',
              height: diffDims && naturalSize.h ? Math.round(naturalSize.h * effectiveScale) : 'auto',
              maxWidth: '100%',
              maxHeight: '66vh',
              objectFit: 'contain',
            }}
          />
          <span
            className="mono"
            style={{
              position: 'absolute',
              top: 8,
              left: 8,
              fontSize: 10,
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: 4,
              background: 'rgba(20, 19, 18, 0.9)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-strong)',
            }}
          >
            PIXEL DIFF · Δ ≥ {diffThreshold}
          </span>
          {diffPct !== null && (
            <span
              data-testid="capture-diff-pct-badge"
              className="mono"
              style={{
                position: 'absolute',
                top: 8,
                right: 8,
                fontSize: 10,
                fontWeight: 700,
                padding: '2px 7px',
                borderRadius: 4,
                background: 'rgba(20, 19, 18, 0.92)',
                color: diffPct > 0 ? 'var(--status-redo)' : 'var(--status-approved)',
                border: `1px solid ${diffPct > 0 ? 'var(--status-redo-border)' : 'var(--status-approved-border)'}`,
              }}
            >
              {diffPct.toFixed(1)}% changed
            </span>
          )}
        </div>
        {diffError ? (
          <span style={{ fontSize: 11.5, color: 'var(--status-redo)' }}>{diffError}</span>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 420 }}>
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
              Sensitivity
            </span>
            <input
              data-testid="capture-diff-threshold"
              type="range"
              min={5}
              max={80}
              value={diffThreshold}
              onChange={(e) => onDiffThresholdChange(Number(e.target.value))}
              style={{ flex: 1 }}
            />
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', minWidth: 42, textAlign: 'right' }}>
              Δ ≥ {diffThreshold}
            </span>
          </div>
        )}
      </div>
    );
  }

  if (mode === 'blink') {
    return (
      <div
        data-testid="capture-compare-blink"
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
          maxWidth: '94%',
          maxHeight: '94%',
        }}
      >
        <div
          onClick={onToggleBlink}
          title="Click or press B to blink between Before and After"
          style={{
            position: 'relative',
            width: naturalSize.w ? Math.round(naturalSize.w * effectiveScale) : 'auto',
            height: naturalSize.h ? Math.round(naturalSize.h * effectiveScale) : 'auto',
            boxShadow: 'var(--shadow-popover)',
            border: '1px solid var(--border-strong)',
            borderRadius: 6,
            overflow: 'hidden',
            cursor: 'pointer',
            userSelect: 'none',
          }}
        >
          <img
            src={beforeUrl}
            alt={`Before: ${beforeLabel}`}
            draggable={false}
            className={pixelCrisp ? 'pixelated' : ''}
            style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }}
          />
          <img
            src={afterUrl}
            alt={`After: ${afterLabel}`}
            draggable={false}
            className={pixelCrisp ? 'pixelated' : ''}
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              opacity: blinkShowAfter ? onionOpacity / 100 : 0,
            }}
          />
          <span
            className="mono"
            style={{
              position: 'absolute',
              top: 8,
              left: 8,
              fontSize: 10,
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: 4,
              background: 'rgba(20, 19, 18, 0.9)',
              color: blinkShowAfter ? 'var(--status-approved)' : 'var(--accent-text)',
              border: '1px solid var(--border-strong)',
            }}
          >
            {blinkShowAfter ? `ONION · ${onionOpacity}% AFTER` : 'BLINK · BEFORE ONLY'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 460 }}>
          <button
            type="button"
            data-testid="capture-blink-toggle-btn"
            onClick={onToggleBlink}
            style={{ fontSize: 11, padding: '3px 9px' }}
          >
            {blinkShowAfter ? 'Showing: AFTER (B)' : 'Showing: BEFORE (B)'}
          </button>
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
            Onion
          </span>
          <input
            data-testid="capture-onion-slider"
            type="range"
            min={0}
            max={100}
            value={onionOpacity}
            onChange={(e) => onOnionOpacityChange(Number(e.target.value))}
            style={{ flex: 1 }}
          />
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', minWidth: 34, textAlign: 'right' }}>
            {onionOpacity}%
          </span>
        </div>
      </div>
    );
  }

  // Default: 'swipe'
  return (
    <div
      data-testid="capture-compare-swipe"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 10,
        maxWidth: '94%',
        maxHeight: '94%',
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div
        style={{
          position: 'relative',
          width: naturalSize.w ? Math.round(naturalSize.w * effectiveScale) : 'auto',
          height: naturalSize.h ? Math.round(naturalSize.h * effectiveScale) : 'auto',
          boxShadow: 'var(--shadow-popover)',
          border: '1px solid var(--border-strong)',
          borderRadius: 6,
          overflow: 'hidden',
          userSelect: 'none',
        }}
      >
        <img
          src={beforeUrl}
          alt={`Before: ${beforeLabel}`}
          draggable={false}
          className={pixelCrisp ? 'pixelated' : ''}
          style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }}
        />
        <img
          src={afterUrl}
          alt={`After: ${afterLabel}`}
          draggable={false}
          className={pixelCrisp ? 'pixelated' : ''}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            clipPath: `inset(0 0 0 ${swipePct}%)`,
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: `${swipePct}%`,
            width: 2,
            background: 'var(--accent)',
            boxShadow: '0 0 8px rgba(0, 0, 0, 0.7)',
            pointerEvents: 'none',
          }}
        />
        <span
          style={{
            position: 'absolute',
            top: 8,
            left: 8,
            maxWidth: '46%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 10,
            fontWeight: 700,
            padding: '2px 7px',
            borderRadius: 4,
            background: 'rgba(20, 19, 18, 0.88)',
            color: 'var(--accent-text)',
            border: '1px solid var(--accent-border)',
          }}
        >
          BEFORE · {beforeLabel}
        </span>
        <span
          style={{
            position: 'absolute',
            top: 8,
            right: 8,
            maxWidth: '46%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 10,
            fontWeight: 700,
            padding: '2px 7px',
            borderRadius: 4,
            background: 'rgba(20, 19, 18, 0.88)',
            color: 'var(--status-approved)',
            border: '1px solid var(--status-approved-border)',
          }}
        >
          AFTER · {afterLabel}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 420 }}>
        <span className="mono" style={{ fontSize: 10.5, color: 'var(--accent-text)' }}>
          Before
        </span>
        <input
          data-testid="capture-compare-slider"
          type="range"
          min={0}
          max={100}
          value={swipePct}
          onChange={(e) => onSwipePctChange(Number(e.target.value))}
          style={{ flex: 1 }}
        />
        <span className="mono" style={{ fontSize: 10.5, color: 'var(--status-approved)' }}>
          After ({100 - swipePct}%)
        </span>
      </div>
    </div>
  );
};
