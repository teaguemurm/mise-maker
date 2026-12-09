import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BACKDROP_ORDER, CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { Lightbox } from '../design/Lightbox.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import type { AssetItem, CommandResult, ReviewStatus } from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

interface WaveformData {
  peaks: number[];
  duration_sec?: number;
}

const AudioPlayerStage: React.FC<{
  item: AssetItem;
  onSelectWinner: (candRel: string) => void;
  onPromoteSeed: (candRel: string, targetRel: string) => Promise<CommandResult>;
}> = ({ item, onSelectWinner, onPromoteSeed }) => {
  const candidates = item.candidates && item.candidates.length > 0 ? item.candidates : null;
  const [activeCandIdx, setActiveCandIdx] = useState(0);
  const activeSlot = candidates ? candidates[activeCandIdx]?.slot || 'staging' : item.slot;
  const activeRel = candidates ? candidates[activeCandIdx]?.rel || item.rel : item.rel;
  const fileUrl = `/api/files/${encodeURIComponent(activeSlot)}/${activeRel
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

  const [waveform, setWaveform] = useState<number[]>([]);
  const [duration, setDuration] = useState<number>(Number(item.meta?.duration_sec || 0));
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [pitch, setPitch] = useState(1.0);
  const [progress, setProgress] = useState(0);
  const [promoting, setPromoting] = useState(false);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const bufferRef = useRef<AudioBuffer | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const startedAtRef = useRef<number>(0);
  const offsetRef = useRef<number>(0);
  const rafRef = useRef<number>(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const stopPlayback = useCallback(() => {
    if (sourceRef.current) {
      try {
        sourceRef.current.onended = null;
        sourceRef.current.stop();
      } catch {
        // ignore
      }
      sourceRef.current = null;
    }
    cancelAnimationFrame(rafRef.current);
    setPlaying(false);
  }, []);

  useEffect(() => {
    setActiveCandIdx(0);
  }, [item.key]);

  // Load waveform peaks + decode AudioBuffer for pitch-shifted Web Audio stress testing
  useEffect(() => {
    let cancelled = false;
    stopPlayback();
    offsetRef.current = 0;
    setProgress(0);
    bufferRef.current = null;

    fetch(`/api/waveform?slot=${encodeURIComponent(activeSlot)}&rel=${encodeURIComponent(activeRel)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((wf: WaveformData | null) => {
        if (!cancelled && wf && Array.isArray(wf.peaks)) {
          setWaveform(wf.peaks);
          if (wf.duration_sec) setDuration(wf.duration_sec);
        }
      })
      .catch(() => {});

    fetch(fileUrl)
      .then((r) => r.arrayBuffer())
      .then(async (buf) => {
        if (cancelled) return;
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
        const decoded = await audioCtxRef.current.decodeAudioData(buf.slice(0));
        if (!cancelled) {
          bufferRef.current = decoded;
          setDuration(decoded.duration);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      stopPlayback();
    };
  }, [fileUrl, activeSlot, activeRel, stopPlayback]);

  const startAt = useCallback(
    async (offsetSec: number) => {
      const buf = bufferRef.current;
      if (!buf) return;
      if (!audioCtxRef.current) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        await audioCtxRef.current.resume();
      }
      stopPlayback();
      const src = audioCtxRef.current.createBufferSource();
      src.buffer = buf;
      src.loop = loop;
      src.playbackRate.value = pitch;
      src.connect(audioCtxRef.current.destination);
      const clamped = Math.max(0, Math.min(buf.duration - 0.005, offsetSec));
      offsetRef.current = clamped;
      startedAtRef.current = audioCtxRef.current.currentTime;
      src.start(0, clamped);
      sourceRef.current = src;
      setPlaying(true);

      src.onended = () => {
        if (sourceRef.current === src) {
          sourceRef.current = null;
          setPlaying(false);
          setProgress(0);
          offsetRef.current = 0;
        }
      };

      const tick = () => {
        if (!audioCtxRef.current || !sourceRef.current) return;
        const elapsed = (audioCtxRef.current.currentTime - startedAtRef.current) * src.playbackRate.value;
        const cur = offsetRef.current + elapsed;
        const pos = loop ? (cur % buf.duration) / buf.duration : Math.min(1, cur / buf.duration);
        setProgress(pos);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [loop, pitch, stopPlayback]
  );

  const togglePlay = useCallback(() => {
    if (playing) stopPlayback();
    else void startAt(progress >= 0.99 ? 0 : progress * duration);
  }, [playing, stopPlayback, startAt, progress, duration]);

  // Live update playbackRate & loop while playing
  useEffect(() => {
    if (sourceRef.current) {
      sourceRef.current.playbackRate.value = pitch;
      sourceRef.current.loop = loop;
    }
  }, [pitch, loop]);

  useHotkeys({
    ' ': togglePlay,
    l: () => setLoop((v) => !v),
  });

  // Render waveform canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0c0f15';
    ctx.fillRect(0, 0, w, h);

    // Center baseline
    ctx.strokeStyle = '#252c39';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const peaks = waveform.length > 0 ? waveform : new Array(120).fill(0.05);
    const barW = w / peaks.length;
    const playX = progress * w;

    for (let i = 0; i < peaks.length; i++) {
      const amp = Math.max(0.03, Math.min(1, Number(peaks[i]) || 0));
      const bh = amp * (h * 0.84);
      const x = i * barW;
      ctx.fillStyle = x <= playX ? '#f0883e' : '#58d1eb';
      ctx.fillRect(x, (h - bh) / 2, Math.max(1.5, barW - 1), bh);
    }

    // Playhead
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, h);
    ctx.stroke();
  }, [waveform, progress]);

  const handleScrub = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setProgress(frac);
    void startAt(frac * duration);
  };

  return (
    <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16, height: '100%', overflow: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <strong style={{ fontSize: 15 }}>{item.key}</strong>
          <div className="mono" style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>
            {duration.toFixed(2)}s • {String(item.meta?.sample_rate ?? '—')} Hz •{' '}
            {String(item.meta?.channels ?? '—')}ch • Peak {String(item.meta?.peak_db ?? '—')} dB
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="primary" onClick={togglePlay}>
            {playing ? 'Pause' : 'Play'} <span className="kbd">Space</span>
          </button>
          <button className={loop ? 'active' : ''} onClick={() => setLoop((v) => !v)}>
            Seamless Loop <span className="kbd">L</span>
          </button>
        </div>
      </div>

      {/* Multi-Seed Staging Candidate Selector */}
      {candidates && (
        <div
          style={{
            padding: 10,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-md)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
              Multi-Seed Candidates:
            </span>
            {candidates.map((c, idx) => (
              <button
                key={c.key}
                className={idx === activeCandIdx ? 'active' : ''}
                onClick={() => {
                  setActiveCandIdx(idx);
                  onSelectWinner(c.rel);
                }}
              >
                {c.label} {item.winner_candidate === c.rel ? '★' : ''}
              </button>
            ))}
          </div>
          <button
            disabled={promoting}
            onClick={async () => {
              const cand = candidates[activeCandIdx];
              if (!cand) return;
              setPromoting(true);
              try {
                const targetRel = `audio/${cand.rel.replace(/_c\d+(?=\.[^.]+$)/i, '')}`;
                await onPromoteSeed(cand.rel, targetRel);
              } finally {
                setPromoting(false);
              }
            }}
          >
            {promoting ? 'Promoting…' : 'Promote Selected Audio Seed'}
          </button>
        </div>
      )}

      {/* Interactive Scrubbing Waveform */}
      <div
        style={{
          border: '1px solid var(--border-strong)',
          borderRadius: 'var(--radius-md)',
          overflow: 'hidden',
          background: '#0c0f15',
        }}
      >
        <canvas
          ref={canvasRef}
          width={920}
          height={210}
          onClick={handleScrub}
          style={{ width: '100%', height: 210, display: 'block', cursor: 'pointer' }}
        />
      </div>

      {/* Pitch-Shift Stress Tester (0.75x - 1.50x) */}
      <div
        style={{
          padding: 14,
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 12 }}>Pitch-Shift Stress-Tester (Dry-Foley Atonal Check)</strong>
          <span className="mono" style={{ color: 'var(--accent)' }}>
            {pitch.toFixed(2)}×
          </span>
        </div>
        <input
          type="range"
          min={0.75}
          max={1.5}
          step={0.01}
          value={pitch}
          onChange={(e) => setPitch(Number(e.target.value))}
          style={{ width: '100%' }}
        />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[0.75, 0.88, 1.0, 1.12, 1.25, 1.5].map((p) => (
            <button
              key={p}
              className={Math.abs(pitch - p) < 0.005 ? 'active' : ''}
              onClick={() => {
                setPitch(p);
                if (!playing) void startAt(0);
              }}
              style={{ fontSize: 11 }}
            >
              {p.toFixed(2)}×
            </button>
          ))}
        </div>
      </div>

      <audio controls src={fileUrl} style={{ width: '100%', opacity: 0.75 }} />
    </div>
  );
};

export const AssetReviewTab: React.FC<StudioTabContext> = ({ ledgerApi, runAction }) => {
  const [search, setSearch] = useState('');
  const [modalityFilter, setModalityFilter] = useState<'all' | 'visual' | 'audio' | 'model'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'queue' | 'unreviewed' | 'approved'>('all');
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [backdrop, setBackdrop] = useState<StageBackdrop>('checker');
  const [zoom, setZoom] = useState(4);
  const [tilePreview, setTilePreview] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [refinishAlpha, setRefinishAlpha] = useState(128);
  const [refinishCutout, setRefinishCutout] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ledgerApi.items.filter((it) => {
      if (modalityFilter !== 'all' && it.modality !== modalityFilter) return false;
      if (statusFilter === 'queue' && !['redo', 'edit', 're-review'].includes(it.status)) return false;
      if (statusFilter === 'unreviewed' && it.status !== 'unreviewed') return false;
      if (statusFilter === 'approved' && it.status !== 'approved') return false;
      if (q && !it.key.toLowerCase().includes(q) && !it.tags.join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [ledgerApi.items, modalityFilter, statusFilter, search]);

  useEffect(() => {
    if (filtered.length > 0 && !filtered.some((i) => i.key === selectedKey)) {
      setSelectedKey(filtered[0].key);
    }
  }, [filtered, selectedKey]);

  const selected = useMemo(
    () => filtered.find((i) => i.key === selectedKey) || filtered[0] || null,
    [filtered, selectedKey]
  );

  useEffect(() => {
    setPreviewUrl(null);
    setShowRaw(false);
    const w = Number(selected?.meta?.width || 0);
    if (w >= 160) setZoom(2);
    else if (w > 0) setZoom(4);
  }, [selected?.key, selected?.meta?.width]);

  const stepSelection = useCallback(
    (delta: number) => {
      if (filtered.length === 0) return;
      const idx = filtered.findIndex((i) => i.key === selected?.key);
      const nextIdx = (idx + delta + filtered.length) % filtered.length;
      setSelectedKey(filtered[nextIdx].key);
    },
    [filtered, selected]
  );

  const quickVerdict = useCallback(
    (status: ReviewStatus) => {
      if (!selected) return;
      void ledgerApi.setAssetVerdict({ key: selected.key, status });
    },
    [selected, ledgerApi]
  );

  useHotkeys(
    {
      j: () => stepSelection(1),
      ArrowDown: () => stepSelection(1),
      k: () => stepSelection(-1),
      ArrowUp: () => stepSelection(-1),
      a: () => quickVerdict('approved'),
      e: () => quickVerdict('edit'),
      r: () => quickVerdict('redo'),
      d: () => quickVerdict('deferred'),
      f: () => {
        if (selected?.modality === 'visual') setLightboxOpen((v) => !v);
      },
      t: () => setTilePreview((v) => !v),
      c: () => {
        const idx = BACKDROP_ORDER.indexOf(backdrop);
        setBackdrop(BACKDROP_ORDER[(idx + 1) % BACKDROP_ORDER.length]);
      },
      '/': () => searchRef.current?.focus(),
    },
    !lightboxOpen
  );

  const assetImageUrl = selected
    ? previewUrl ||
      `/api/files/${encodeURIComponent(showRaw && selected.raw_rel ? 'raw' : selected.slot)}/${(
        (showRaw && selected.raw_rel ? selected.raw_rel : selected.rel) || ''
      )
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`
    : '';

  const leftPane = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ padding: 10, borderBottom: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <input
          ref={searchRef}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search assets or tags… (/)"
        />
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {(['all', 'visual', 'audio', 'model'] as const).map((m) => (
            <button
              key={m}
              className={modalityFilter === m ? 'active' : ''}
              onClick={() => setModalityFilter(m)}
              style={{ padding: '3px 7px', fontSize: 11, textTransform: 'capitalize' }}
            >
              {m}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {(
            [
              ['all', `All (${ledgerApi.items.length})`],
              ['queue', 'Queue'],
              ['unreviewed', 'New'],
              ['approved', 'Approved'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              className={statusFilter === val ? 'active' : ''}
              onClick={() => setStatusFilter(val)}
              style={{ padding: '2px 7px', fontSize: 11 }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {filtered.map((it) => {
          const active = it.key === selected?.key;
          return (
            <div
              key={it.key}
              onClick={() => setSelectedKey(it.key)}
              style={{
                padding: '8px 10px',
                cursor: 'pointer',
                borderBottom: '1px solid var(--border-subtle)',
                background: active ? 'var(--bg-hover)' : 'transparent',
                borderLeft: active ? '3px solid var(--accent)' : '3px solid transparent',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              {it.modality === 'visual' ? (
                <img
                  src={`/api/files/${encodeURIComponent(it.slot)}/${it.rel
                    .split('/')
                    .map(encodeURIComponent)
                    .join('/')}`}
                  alt=""
                  className="pixelated backdrop-checker"
                  style={{ width: 28, height: 28, objectFit: 'contain', borderRadius: 3, flexShrink: 0 }}
                />
              ) : (
                <div
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 3,
                    background: 'var(--bg-elevated)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 12,
                    color: 'var(--accent-cyan)',
                    flexShrink: 0,
                  }}
                >
                  {it.modality === 'audio' ? '♪' : '◈'}
                </div>
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 12, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {it.key}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                  <span className={`pill pill-${it.status}`} style={{ fontSize: 9, padding: '1px 5px' }}>
                    {it.status}
                  </span>
                  {it.ref_count > 0 && (
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {it.ref_count} refs
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div style={{ padding: 20, color: 'var(--text-muted)', textAlign: 'center' }}>
            No assets match filters.
          </div>
        )}
      </div>
    </div>
  );

  const centerPane = !selected ? (
    <div style={{ padding: 32, color: 'var(--text-muted)' }}>Select an asset to review.</div>
  ) : selected.modality === 'audio' ? (
    <AudioPlayerStage
      item={selected}
      onSelectWinner={(candRel) => void ledgerApi.setAssetVerdict({ key: selected.key, winner_candidate: candRel })}
      onPromoteSeed={(candRel, targetRel) => runAction('promote-seed', { candidateRel: candRel, targetRel })}
    />
  ) : selected.modality === 'model' ? (
    <div style={{ padding: 20, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <strong style={{ fontSize: 15 }}>{selected.key}</strong>
      <div className="mono" style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
        Triangles: {String(selected.meta?.triangles ?? '—')} • Nodes: {String(selected.meta?.nodes ?? '—')} •{' '}
        .bbmodel source: {selected.meta?.has_bbmodel ? 'Present' : 'Missing'}
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {((selected.meta?.textures as string[]) || []).map((texRel) => (
          <div key={texRel} style={{ padding: 8, background: 'var(--bg-panel)', border: '1px solid var(--border-subtle)', borderRadius: 6 }}>
            <img
              src={`/api/files/asset/${texRel.split('/').map(encodeURIComponent).join('/')}`}
              alt={texRel}
              className="pixelated backdrop-checker"
              style={{ width: 128, height: 128, objectFit: 'contain' }}
            />
            <div className="mono" style={{ fontSize: 10, marginTop: 4 }}>{texRel}</div>
          </div>
        ))}
      </div>
    </div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, minHeight: 0 }}>
        <CanvasStage
          backdrop={backdrop}
          onBackdropChange={setBackdrop}
          zoom={zoom}
          onZoomChange={setZoom}
          toolbarExtra={
            <>
              <button className={tilePreview ? 'active' : ''} onClick={() => setTilePreview((v) => !v)}>
                2×2 Tile <span className="kbd">T</span>
              </button>
              <button onClick={() => setLightboxOpen(true)}>
                Lightbox <span className="kbd">F</span>
              </button>
              {selected.raw_rel && (
                <button className={showRaw ? 'active' : ''} onClick={() => setShowRaw((v) => !v)}>
                  {showRaw ? 'Viewing Raw' : 'Compare Raw'}
                </button>
              )}
              {previewUrl && (
                <button onClick={() => setPreviewUrl(null)}>Clear Preview</button>
              )}
            </>
          }
        >
          {tilePreview ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', lineHeight: 0 }}>
              {[0, 1, 2, 3].map((i) => (
                <img key={i} src={assetImageUrl} alt={selected.key} className="pixelated" draggable={false} />
              ))}
            </div>
          ) : (
            <img src={assetImageUrl} alt={selected.key} className="pixelated" draggable={false} />
          )}
        </CanvasStage>
      </div>

      {/* Bottom UI Context Swatches + Re-Finish Preview Bar */}
      <div
        style={{
          padding: '8px 12px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>UI Context:</span>
          {['#12151c', '#26201c', '#3c2b20'].map((bg) => (
            <div
              key={bg}
              style={{
                background: bg,
                border: '1px solid var(--border-strong)',
                borderRadius: 5,
                padding: '4px 8px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <img src={assetImageUrl} alt="" className="pixelated" style={{ width: 20, height: 20, objectFit: 'contain' }} />
              <span style={{ fontSize: 11 }}>Slot</span>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
            Alpha:
            <input
              type="number"
              min={0}
              max={255}
              value={refinishAlpha}
              onChange={(e) => setRefinishAlpha(Number(e.target.value))}
              style={{ width: 56, padding: '2px 5px' }}
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
            <input
              type="checkbox"
              checked={refinishCutout}
              onChange={(e) => setRefinishCutout(e.target.checked)}
            />
            Auto-Cutout BG
          </label>
          <button
            onClick={async () => {
              const res = await runAction('refinish-preview', {
                assetRel: selected.rel,
                rawRel: selected.raw_rel || '',
                alphaThreshold: refinishAlpha,
                autoCutoutBg: refinishCutout,
                size: Number(selected.meta?.width || 64),
                applyInPlace: false,
              });
              const url = res.extra?.previewUrl;
              if (res.ok && typeof url === 'string') setPreviewUrl(url);
            }}
          >
            Re-Finish Preview
          </button>
          {previewUrl && (
            <button
              className="primary"
              onClick={async () => {
                const res = await runAction('refinish-preview', {
                  assetRel: selected.rel,
                  rawRel: selected.raw_rel || '',
                  alphaThreshold: refinishAlpha,
                  autoCutoutBg: refinishCutout,
                  size: Number(selected.meta?.width || 64),
                  applyInPlace: true,
                });
                if (res.ok) {
                  setPreviewUrl(null);
                  await ledgerApi.refresh();
                }
              }}
            >
              Apply In-Place
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const rightPane = selected ? (
    <VerdictPanel
      title={selected.key}
      subtitle={
        selected.modality === 'visual'
          ? `${selected.meta?.width ?? '?'}×${selected.meta?.height ?? '?'} • ${selected.meta?.mode ?? ''} • ${
              selected.meta?.colors ?? '?'
            } colors • alpha: ${selected.meta?.has_alpha ? 'yes' : 'no'}`
          : `${selected.modality.toUpperCase()} • ${selected.sha256.slice(0, 10)}`
      }
      modality={selected.modality}
      status={selected.status}
      tags={selected.tags}
      note={selected.note}
      targetTier={selected.target_tier}
      previousNotes={selected.previous_notes}
      onChange={(patch) => void ledgerApi.setAssetVerdict({ key: selected.key, ...patch })}
      extra={
        selected.refs.length > 0 ? (
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            <div style={{ textTransform: 'uppercase', marginBottom: 4 }}>Referenced In ({selected.ref_count})</div>
            <div className="mono" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {selected.refs.map((r) => (
                <span key={r}>{r}</span>
              ))}
            </div>
          </div>
        ) : null
      }
    />
  ) : null;

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} />
      <Lightbox
        open={lightboxOpen}
        title={selected?.key || ''}
        imageUrl={assetImageUrl}
        tilePreview={tilePreview}
        onToggleTilePreview={() => setTilePreview((v) => !v)}
        backdrop={backdrop}
        onBackdropChange={setBackdrop}
        onClose={() => setLightboxOpen(false)}
      />
    </>
  );
};
