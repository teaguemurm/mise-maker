import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AssetItem, StagingCandidate } from '../shared/types.ts';
import { CanvasStage, type StageBackdrop } from './CanvasStage.tsx';

const Model3DPreview = React.lazy(() =>
  import('./Model3DPreview.tsx').then((m) => ({ default: m.Model3DPreview }))
);

let sharedDecodeAudioCtx: AudioContext | null = null;
function getSharedDecodeAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedDecodeAudioCtx && sharedDecodeAudioCtx.state !== 'closed') {
    return sharedDecodeAudioCtx;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    sharedDecodeAudioCtx = new AudioCtx();
    return sharedDecodeAudioCtx;
  } catch {
    return null;
  }
}

function buildSlotUrl(slot: string, rel: string, cacheKey?: string): string {
  const encoded = rel
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `/api/files/${encodeURIComponent(slot)}/${encoded}${cacheKey ? `?t=${encodeURIComponent(cacheKey)}` : ''}`;
}

function formatCandidateSpec(modality: AssetItem['modality'], meta: Record<string, unknown>): string {
  if (modality === 'visual') {
    const w = meta.width;
    const h = meta.height;
    if (w && h) return `${w} × ${h} px`;
    return typeof meta.ext === 'string' ? meta.ext.toUpperCase() : 'Image';
  }
  if (modality === 'audio') {
    const parts: string[] = [];
    if (typeof meta.duration_sec === 'number') parts.push(`${meta.duration_sec.toFixed(2)}s`);
    if (typeof meta.peak_db === 'number') parts.push(`${meta.peak_db} dB`);
    if (parts.length > 0) return parts.join(' · ');
    return typeof meta.ext === 'string' ? meta.ext.toUpperCase() : 'Audio';
  }
  const parts: string[] = [];
  if (typeof meta.triangles === 'number') parts.push(`${meta.triangles} tris`);
  if (typeof meta.nodes === 'number') parts.push(`${meta.nodes} nodes`);
  if (parts.length > 0) return parts.join(' · ');
  return typeof meta.ext === 'string' ? meta.ext.toUpperCase() : '3D Model';
}

function backdropClassName(backdrop: StageBackdrop): string {
  if (backdrop === 'dark') return 'backdrop-dark';
  if (backdrop === 'light') return 'backdrop-light';
  if (backdrop === 'crypt') return 'backdrop-crypt';
  return 'backdrop-checker';
}

/**
 * Compact Web Audio waveform preview card for Audio Contact Sheet Grid items.
 * Uses warm neutral stone for unplayed bars and Canary Gold for played bars (zero cyan noise).
 */
const CompactAudioWaveform: React.FC<{
  url: string;
  playing: boolean;
  progress: number;
  onDecoded?: (durationSec: number) => void;
}> = ({ url, playing, progress, onDecoded }) => {
  const [peaks, setPeaks] = useState<number[]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onDecodedRef = useRef(onDecoded);
  onDecodedRef.current = onDecoded;

  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    setPeaks([]);
    fetch(url, { signal: ac.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then(async (buf) => {
        if (cancelled) return;
        const ctx = getSharedDecodeAudioContext();
        if (!ctx) return;
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        if (cancelled) return;
        const channel = decoded.getChannelData(0);
        const bins = 48;
        const step = Math.max(1, Math.floor(channel.length / bins));
        const raw: number[] = [];
        let maxPeak = 0.001;
        for (let b = 0; b < bins; b++) {
          const start = b * step;
          const end = Math.min(channel.length, start + step);
          let peak = 0;
          for (let i = start; i < end; i++) {
            const v = Math.abs(channel[i] || 0);
            if (v > peak) peak = v;
          }
          if (peak > maxPeak) maxPeak = peak;
          raw.push(peak);
        }
        setPeaks(raw.map((p) => Math.max(0.06, p / maxPeak)));
        onDecodedRef.current?.(decoded.duration);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [url]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = isLight ? '#e5ddd0' : '#100f0e';
    ctx.fillRect(0, 0, w, h);

    const bars = peaks.length > 0 ? peaks : new Array(48).fill(0.14);
    const barW = w / bars.length;
    const playX = playing ? progress * w : -1;
    const playedColor = isLight ? '#e6ac14' : '#f4c430';
    const unplayedColor = isLight ? '#9e9588' : '#5e5952';

    for (let i = 0; i < bars.length; i++) {
      const amp = Math.max(0.06, Math.min(1, bars[i] || 0));
      const bh = amp * (h * 0.78);
      const x = i * barW;
      ctx.fillStyle = x <= playX ? playedColor : unplayedColor;
      ctx.fillRect(x + 0.5, (h - bh) / 2, Math.max(1.5, barW - 1.5), bh);
    }
  }, [peaks, playing, progress]);

  return (
    <div
      style={{
        borderRadius: 'var(--radius-sm)',
        border: '1px solid var(--border-subtle)',
        overflow: 'hidden',
      }}
    >
      <canvas ref={canvasRef} width={280} height={64} style={{ width: '100%', height: 64, display: 'block' }} />
    </div>
  );
};

export interface AssetOptionsStageProps {
  item: AssetItem;
  candidates: StagingCandidate[];
  viewMode: 'grid' | 'focus';
  onViewModeChange: (mode: 'grid' | 'focus') => void;
  /** 0..candidates.length-1 for a proposed option, or -1 for Current on disk */
  activeIndex: number;
  onSelectIndex: (idx: number) => void;
  backdrop: StageBackdrop;
  onBackdropChange: (b: StageBackdrop) => void;
  zoom: number;
  onZoomChange: (z: number) => void;
  tilePreview: boolean;
  onToggleTilePreview: () => void;
  onOpenLightbox: (url: string, title: string) => void;
  promoting: boolean;
  onPromoteOption: (cand: StagingCandidate, approve: boolean) => void;
  onCandidateContextMenu?: (e: React.MouseEvent, cand: StagingCandidate) => void;
  renderAudioFocus: (slot: string, rel: string, label: string) => React.ReactNode;
  onModelStats?: (stats: { triangles: number; nodes: number }) => void;
}

export const AssetOptionsStage: React.FC<AssetOptionsStageProps> = ({
  item,
  candidates,
  viewMode,
  onViewModeChange,
  activeIndex,
  onSelectIndex,
  backdrop,
  onBackdropChange,
  zoom,
  onZoomChange,
  tilePreview,
  onToggleTilePreview,
  onOpenLightbox,
  promoting,
  onPromoteOption,
  onCandidateContextMenu,
  renderAudioFocus,
  onModelStats,
}) => {
  const hasCurrent = !item.is_new_proposal;
  const [showCurrent, setShowCurrent] = useState(true);

  // Shared single AudioContext for Grid-mode quick auditioning
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [playProgress, setPlayProgress] = useState(0);
  const [decodedDurByKey, setDecodedDurByKey] = useState<Record<string, number>>({});
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioSrcRef = useRef<AudioBufferSourceNode | null>(null);
  const playGenRef = useRef(0);
  const rafRef = useRef<number>(0);

  const stopGridAudio = useCallback(() => {
    playGenRef.current += 1;
    if (audioSrcRef.current) {
      try {
        audioSrcRef.current.onended = null;
        audioSrcRef.current.stop();
        audioSrcRef.current.disconnect();
      } catch {
        // ignore
      }
      audioSrcRef.current = null;
    }
    cancelAnimationFrame(rafRef.current);
    setPlayingKey(null);
    setPlayProgress(0);
  }, []);

  useEffect(() => {
    stopGridAudio();
  }, [item.key, viewMode, stopGridAudio]);

  useEffect(
    () => () => {
      stopGridAudio();
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx) void ctx.close().catch(() => {});
    },
    [stopGridAudio]
  );

  const toggleGridAudio = useCallback(
    async (key: string, url: string) => {
      if (playingKey === key) {
        stopGridAudio();
        return;
      }
      stopGridAudio();
      const gen = playGenRef.current;
      try {
        const resp = await fetch(url);
        const buf = await resp.arrayBuffer();
        if (playGenRef.current !== gen) return;
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioCtx();
        }
        if (audioCtxRef.current.state === 'suspended') {
          await audioCtxRef.current.resume();
        }
        if (playGenRef.current !== gen || !audioCtxRef.current) return;
        const decoded = await audioCtxRef.current.decodeAudioData(buf.slice(0));
        if (playGenRef.current !== gen || !audioCtxRef.current) return;
        const src = audioCtxRef.current.createBufferSource();
        src.buffer = decoded;
        src.connect(audioCtxRef.current.destination);
        const startedAt = audioCtxRef.current.currentTime;
        src.start(0);
        audioSrcRef.current = src;
        setPlayingKey(key);
        setPlayProgress(0);
        src.onended = () => {
          if (audioSrcRef.current === src) {
            audioSrcRef.current = null;
            cancelAnimationFrame(rafRef.current);
            setPlayingKey(null);
            setPlayProgress(0);
          }
        };
        const tick = () => {
          if (!audioCtxRef.current || !audioSrcRef.current || playGenRef.current !== gen) return;
          const elapsed = audioCtxRef.current.currentTime - startedAt;
          setPlayProgress(Math.min(1, elapsed / Math.max(0.01, decoded.duration)));
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch {
        if (playGenRef.current === gen) stopGridAudio();
      }
    },
    [playingKey, stopGridAudio]
  );

  const clampedIdx =
    activeIndex === -1 && hasCurrent
      ? -1
      : Math.max(0, Math.min(candidates.length - 1, activeIndex < 0 ? 0 : activeIndex));
  const activeCand = clampedIdx >= 0 ? candidates[clampedIdx] : null;
  const activeSlot = activeCand ? activeCand.slot : item.slot;
  const activeRel = activeCand ? activeCand.rel : item.rel;
  const activeUrl = buildSlotUrl(activeSlot, activeRel, activeCand ? undefined : item.sha256);
  const activeLabel = activeCand
    ? `Option ${clampedIdx + 1} — ${activeCand.label}`
    : 'Current on disk';

  const renderVisualThumb = (url: string, alt: string, sizePx: number) =>
    tilePreview ? (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          width: sizePx,
          height: sizePx,
          lineHeight: 0,
        }}
      >
        {[0, 1, 2, 3].map((i) => (
          <img
            key={i}
            src={url}
            alt={alt}
            className="pixelated"
            draggable={false}
            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
          />
        ))}
      </div>
    ) : (
      <img
        src={url}
        alt={alt}
        className="pixelated"
        draggable={false}
        style={{ width: sizePx, height: sizePx, objectFit: 'contain' }}
      />
    );

  // Slim 38px toolbar matching CanvasStage chrome
  const toolbar = (
    <div
      data-testid="asset-options-toolbar"
      style={{
        minHeight: 38,
        padding: '4px 12px',
        background: 'var(--bg-panel)',
        borderBottom: '1px solid var(--border-subtle)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 8,
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <div className="seg-track" role="group" aria-label="Comparison view mode">
          <button
            type="button"
            data-testid="options-mode-grid"
            className="seg-btn"
            data-active={viewMode === 'grid' ? 'true' : 'false'}
            onClick={() => onViewModeChange('grid')}
            title="Compare all options side by side (G)"
          >
            Compare Grid
          </button>
          <button
            type="button"
            data-testid="options-mode-focus"
            className="seg-btn"
            data-active={viewMode === 'focus' ? 'true' : 'false'}
            onClick={() => onViewModeChange('focus')}
            title="Inspect one option full-stage with filmstrip (G)"
          >
            Focus
          </button>
        </div>

        {hasCurrent && viewMode === 'grid' && (
          <button
            type="button"
            data-testid="options-toggle-current"
            className={showCurrent ? 'active' : 'ghost'}
            onClick={() => setShowCurrent((v) => !v)}
            style={{ padding: '3px 8px', fontSize: 11.5 }}
          >
            Compare Current
          </button>
        )}

        {item.modality === 'visual' && viewMode === 'grid' && (
          <>
            <button
              type="button"
              className={tilePreview ? 'active' : 'ghost'}
              onClick={onToggleTilePreview}
              style={{ padding: '3px 8px', fontSize: 11.5 }}
              title="2×2 Tile Seam Preview (T)"
            >
              2×2 Tile
            </button>
            <div className="seg-track" role="group" aria-label="Inspection backdrop">
              {(
                [
                  ['checker', 'Checker'],
                  ['dark', 'Dark'],
                  ['light', 'Light'],
                ] as const
              ).map(([bgKey, bgLabel]) => (
                <button
                  key={bgKey}
                  type="button"
                  className="seg-btn"
                  data-active={backdrop === bgKey ? 'true' : 'false'}
                  onClick={() => onBackdropChange(bgKey)}
                  style={{ fontSize: 11, padding: '0 7px' }}
                >
                  {bgLabel}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {activeCand ? (
          <button
            type="button"
            data-testid="options-toolbar-approve"
            className="btn-approve"
            disabled={promoting}
            onClick={() => onPromoteOption(activeCand, true)}
            style={{ padding: '4px 10px', fontSize: 11.5 }}
          >
            {promoting ? 'Promoting…' : `Use Option ${clampedIdx + 1} & Approve`}
          </button>
        ) : (
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            Inspecting current file
          </span>
        )}
      </div>
    </div>
  );

  // Docked Options Filmstrip (Focus mode)
  const filmstrip = (
    <div
      data-testid="asset-options-filmstrip"
      style={{
        padding: '10px 14px',
        background: 'var(--bg-panel)',
        borderTop: '1px solid var(--border-subtle)',
        flexShrink: 0,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 8,
          gap: 8,
        }}
      >
        <span className="section-heading">Options</span>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          Keys <span className="kbd">1</span>–<span className="kbd">{candidates.length}</span>
          {hasCurrent ? (
            <>
              {' '}
              · <span className="kbd">0</span> Current
            </>
          ) : null}
        </span>
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))',
          gap: 8,
        }}
      >
        {hasCurrent && (
          <button
            type="button"
            className="option-filmstrip-btn"
            data-selected={clampedIdx === -1 ? 'true' : 'false'}
            onClick={() => onSelectIndex(-1)}
          >
            {item.modality === 'visual' ? (
              <img
                src={buildSlotUrl(item.slot, item.rel, item.sha256)}
                alt=""
                className="pixelated backdrop-checker"
                style={{ width: 34, height: 34, borderRadius: 4, objectFit: 'contain', flexShrink: 0 }}
              />
            ) : (
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 4,
                  background: 'var(--bg-input)',
                  color: 'var(--text-tertiary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {item.modality === 'audio' ? '♪' : '◈'}
              </div>
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span className="kbd">0</span>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 500,
                    color: clampedIdx === -1 ? 'var(--accent-text)' : 'var(--text-primary)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Current
                </span>
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                On disk
              </div>
            </div>
          </button>
        )}

        {candidates.map((cand, idx) => {
          const isSel = clampedIdx === idx;
          const url = buildSlotUrl(cand.slot, cand.rel);
          return (
            <button
              key={cand.key}
              type="button"
              data-testid={`options-filmstrip-${idx + 1}`}
              className="option-filmstrip-btn"
              data-selected={isSel ? 'true' : 'false'}
              onClick={() => onSelectIndex(idx)}
              onContextMenu={(e) => onCandidateContextMenu?.(e, cand)}
            >
              {item.modality === 'visual' ? (
                <img
                  src={url}
                  alt=""
                  className="pixelated backdrop-checker"
                  style={{ width: 34, height: 34, borderRadius: 4, objectFit: 'contain', flexShrink: 0 }}
                />
              ) : (
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 4,
                    background: 'var(--bg-input)',
                    color: 'var(--text-tertiary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {item.modality === 'audio' ? '♪' : '◈'}
                </div>
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span className="kbd">{idx + 1}</span>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      color: isSel ? 'var(--accent-text)' : 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {cand.label}
                  </span>
                </div>
                <div
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    color: 'var(--text-muted)',
                    marginTop: 2,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {formatCandidateSpec(item.modality, cand.meta)}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );

  if (viewMode === 'grid') {
    const currentUrl = hasCurrent ? buildSlotUrl(item.slot, item.rel, item.sha256) : '';
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
        {toolbar}
        <div
          data-testid="asset-options-grid"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: 20,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 14 }}>{item.rel}</strong>
              <span className="badge-neutral num">
                {candidates.length} proposed option{candidates.length === 1 ? '' : 's'}
              </span>
              {item.is_new_proposal && <span className="badge-neutral">New slot</span>}
            </div>
            {item.proposal?.summary && (
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                {item.proposal.summary}
              </p>
            )}
          </div>

          <div className="options-grid">
            {hasCurrent && showCurrent && (
              <div
                data-testid="option-card-current"
                className="option-card"
                data-selected={clampedIdx === -1 ? 'true' : 'false'}
                onClick={() => onSelectIndex(-1)}
                onDoubleClick={() => {
                  onSelectIndex(-1);
                  onViewModeChange('focus');
                }}
                style={{ opacity: 0.92 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="kbd">0</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Current</span>
                  </div>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {formatCandidateSpec(item.modality, item.meta)}
                  </span>
                </div>

                {item.modality === 'visual' ? (
                  <div
                    className={`img-frame ${backdropClassName(backdrop)}`}
                    style={{
                      minHeight: 172,
                      padding: 16,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {renderVisualThumb(currentUrl, item.key, 136)}
                  </div>
                ) : item.modality === 'audio' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <CompactAudioWaveform
                      url={currentUrl}
                      playing={playingKey === 'current'}
                      progress={playingKey === 'current' ? playProgress : 0}
                      onDecoded={(d) =>
                        setDecodedDurByKey((prev) => (prev.current === d ? prev : { ...prev, current: d }))
                      }
                    />
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <button
                        type="button"
                        className={playingKey === 'current' ? 'active' : ''}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectIndex(-1);
                          void toggleGridAudio('current', currentUrl);
                        }}
                        style={{ padding: '3px 9px', fontSize: 11.5 }}
                      >
                        {playingKey === 'current' ? 'Pause' : 'Play current'}
                      </button>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {decodedDurByKey.current !== undefined
                          ? `${decodedDurByKey.current.toFixed(2)}s`
                          : formatCandidateSpec('audio', item.meta)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div
                    className="img-frame"
                    style={{
                      minHeight: 140,
                      padding: 16,
                      background: 'var(--bg-input)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                    }}
                  >
                    <span style={{ fontSize: 24, color: 'var(--text-tertiary)' }}>◈</span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                      {formatCandidateSpec('model', item.meta)}
                    </span>
                    <button
                      type="button"
                      className="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectIndex(-1);
                        onViewModeChange('focus');
                      }}
                      style={{ padding: '3px 9px', fontSize: 11.5 }}
                    >
                      Inspect 3D
                    </button>
                  </div>
                )}

                <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-tertiary)', flex: 1 }}>
                  Existing canonical file on disk.
                </p>
              </div>
            )}

            {candidates.map((cand, idx) => {
              const isSel = clampedIdx === idx;
              const url = buildSlotUrl(cand.slot, cand.rel);
              const spec = formatCandidateSpec(item.modality, cand.meta);
              const audioDur = decodedDurByKey[cand.key];
              return (
                <div
                  key={cand.key}
                  data-testid={`option-card-${idx + 1}`}
                  className="option-card"
                  data-selected={isSel ? 'true' : 'false'}
                  onClick={() => onSelectIndex(idx)}
                  onDoubleClick={() => {
                    onSelectIndex(idx);
                    onViewModeChange('focus');
                  }}
                  onContextMenu={(e) => onCandidateContextMenu?.(e, cand)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span className="kbd">{idx + 1}</span>
                      <strong
                        title={cand.label}
                        style={{
                          fontSize: 12.5,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {cand.label}
                      </strong>
                    </div>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                      {item.modality === 'audio' && audioDur !== undefined && typeof cand.meta.duration_sec !== 'number'
                        ? `${audioDur.toFixed(2)}s`
                        : spec}
                    </span>
                  </div>

                  {item.modality === 'visual' ? (
                    <div
                      className={`img-frame ${backdropClassName(backdrop)}`}
                      style={{
                        minHeight: 172,
                        padding: 16,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {renderVisualThumb(url, cand.label, 136)}
                    </div>
                  ) : item.modality === 'audio' ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <CompactAudioWaveform
                        url={url}
                        playing={playingKey === cand.key}
                        progress={playingKey === cand.key ? playProgress : 0}
                        onDecoded={(d) =>
                          setDecodedDurByKey((prev) =>
                            prev[cand.key] === d ? prev : { ...prev, [cand.key]: d }
                          )
                        }
                      />
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <button
                          type="button"
                          className={playingKey === cand.key ? 'active' : ''}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectIndex(idx);
                            void toggleGridAudio(cand.key, url);
                          }}
                          style={{ padding: '3px 9px', fontSize: 11.5 }}
                        >
                          {playingKey === cand.key ? 'Pause' : 'Play take'}
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectIndex(idx);
                            onViewModeChange('focus');
                          }}
                          style={{ padding: '3px 8px', fontSize: 11 }}
                        >
                          Pitch test
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      className="img-frame"
                      style={{
                        minHeight: 140,
                        padding: 16,
                        background: 'var(--bg-input)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                      }}
                    >
                      <span style={{ fontSize: 24, color: isSel ? 'var(--accent-text)' : 'var(--text-tertiary)' }}>
                        ◈
                      </span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        {spec}
                      </span>
                      <button
                        type="button"
                        className="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectIndex(idx);
                          onViewModeChange('focus');
                        }}
                        style={{ padding: '3px 9px', fontSize: 11.5 }}
                      >
                        Inspect 3D
                      </button>
                    </div>
                  )}

                  {cand.note && (
                    <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45, flex: 1 }}>
                      {cand.note}
                    </p>
                  )}
                  {!cand.note && <div style={{ flex: 1 }} />}

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      paddingTop: 8,
                      borderTop: '1px solid var(--border-subtle)',
                    }}
                  >
                    <span
                      className="mono"
                      title={cand.source || cand.rel}
                      style={{
                        fontSize: 11,
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                      }}
                    >
                      {cand.source || cand.rel}
                    </span>
                    <button
                      type="button"
                      data-testid={`option-use-btn-${idx + 1}`}
                      className={isSel ? 'primary' : ''}
                      disabled={promoting}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPromoteOption(cand, true);
                      }}
                      style={{ padding: '3px 10px', fontSize: 11.5, flexShrink: 0 }}
                    >
                      Use option
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // FOCUS MODE (Full-stage single inspection + docked Options filmstrip)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {toolbar}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {item.modality === 'visual' ? (
          <div style={{ flex: 1, minHeight: 0 }}>
            <CanvasStage
              backdrop={backdrop}
              onBackdropChange={onBackdropChange}
              zoom={zoom}
              onZoomChange={onZoomChange}
              leftToolbar={
                <>
                  <strong style={{ fontSize: 12, marginRight: 4 }}>{activeLabel}</strong>
                  <button
                    type="button"
                    className={tilePreview ? 'active' : 'ghost'}
                    onClick={onToggleTilePreview}
                    style={{ padding: '3px 8px', fontSize: 11.5 }}
                    title="2×2 Tile Seam Preview (T)"
                  >
                    2×2 Tile
                  </button>
                  <div className="seg-track">
                    {(
                      [
                        ['checker', 'Checker'],
                        ['dark', 'Dark'],
                        ['light', 'Light'],
                      ] as const
                    ).map(([bgKey, bgLabel]) => (
                      <button
                        key={bgKey}
                        type="button"
                        className="seg-btn"
                        data-active={backdrop === bgKey ? 'true' : 'false'}
                        onClick={() => onBackdropChange(bgKey)}
                        style={{ fontSize: 11, padding: '0 7px' }}
                      >
                        {bgLabel}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => onOpenLightbox(activeUrl, `${item.key} (${activeLabel})`)}
                    style={{ padding: '3px 8px', fontSize: 11.5 }}
                    title="Fullscreen Preview (F)"
                  >
                    Fullscreen
                  </button>
                </>
              }
            >
              {tilePreview ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', lineHeight: 0 }}>
                  {[0, 1, 2, 3].map((i) => (
                    <img key={i} src={activeUrl} alt={activeLabel} className="pixelated" draggable={false} />
                  ))}
                </div>
              ) : (
                <img src={activeUrl} alt={activeLabel} className="pixelated" draggable={false} />
              )}
            </CanvasStage>
          </div>
        ) : item.modality === 'audio' ? (
          <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
            {renderAudioFocus(activeSlot, activeRel, activeLabel)}
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              overflow: 'auto',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <strong style={{ fontSize: 13.5 }}>{activeLabel}</strong>
                {activeCand?.note && (
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)', marginLeft: 8 }}>
                    {activeCand.note}
                  </span>
                )}
              </div>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                {formatCandidateSpec('model', activeCand ? activeCand.meta : item.meta)}
              </span>
            </div>
            {/\.(glb|gltf|fbx|obj)$/i.test(activeRel) ? (
              <React.Suspense
                fallback={
                  <div style={{ flex: 1, minHeight: 280, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                    Loading 3D viewer…
                  </div>
                }
              >
                <Model3DPreview
                  url={activeUrl}
                  ext={activeRel.split('.').pop()?.toLowerCase()}
                  label={activeLabel}
                  onStats={onModelStats}
                />
              </React.Suspense>
            ) : (
              <div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>
                3D orbit preview supports .glb, .gltf, .fbx, and .obj files.
              </div>
            )}
          </div>
        )}
      </div>
      {filmstrip}
    </div>
  );
};
