import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BACKDROP_ORDER, CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { Lightbox } from '../design/Lightbox.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { formatReviewStatus } from '../shared/reviewLabels.ts';
import type { AssetItem, CommandResult, ReviewStatus } from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

const Model3DPreview = React.lazy(() =>
  import('../design/Model3DPreview.tsx').then((m) => ({ default: m.Model3DPreview }))
);

const AudioPlayerStage: React.FC<{
  item: AssetItem;
  onSelectWinner: (candRel: string) => void;
  onPromoteSeed: (candRel: string, targetRel: string) => Promise<CommandResult>;
  onCandidateContextMenu?: (e: React.MouseEvent, candRel: string, candLabel: string) => void;
  onDecodedAudioMeta?: (meta: { duration_sec: number; sample_rate: number; channels: number; peak_db: number }) => void;
}> = ({ item, onSelectWinner, onPromoteSeed, onCandidateContextMenu, onDecodedAudioMeta }) => {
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
  const [decodedMeta, setDecodedMeta] = useState<{
    duration_sec?: number;
    sample_rate?: number;
    channels?: number;
    peak_db?: number;
  }>({});
  const [volume, setVolume] = useState<number>(1);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [pitch, setPitch] = useState(1.0);
  const [progress, setProgress] = useState(0);
  const [promoting, setPromoting] = useState(false);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const bufferRef = useRef<AudioBuffer | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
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

  // Decode AudioBuffer in-browser via Web Audio API for waveform peaks + pitch-shifted stress testing
  useEffect(() => {
    let cancelled = false;
    stopPlayback();
    offsetRef.current = 0;
    setProgress(0);
    setWaveform([]);
    bufferRef.current = null;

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
          const channel = decoded.getChannelData(0);
          const bins = 120;
          const step = Math.max(1, Math.floor(channel.length / bins));
          const peaks: number[] = [];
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
            peaks.push(peak);
          }
          setWaveform(peaks.map((p) => Math.max(0.03, p / maxPeak)));
          const peakDb = maxPeak > 1e-6 ? Number((20 * Math.log10(maxPeak)).toFixed(1)) : -96;
          const nextMeta = {
            duration_sec: Number(decoded.duration.toFixed(3)),
            sample_rate: decoded.sampleRate,
            channels: decoded.numberOfChannels,
            peak_db: peakDb,
          };
          setDecodedMeta(nextMeta);
          onDecodedAudioMeta?.(nextMeta);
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
      const gain = audioCtxRef.current.createGain();
      gain.gain.value = volume;
      gainNodeRef.current = gain;
      src.connect(gain);
      gain.connect(audioCtxRef.current.destination);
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
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volume;
    }
  }, [pitch, loop, volume]);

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
      ctx.fillStyle = x <= playX ? '#f4c430' : '#4ecdc4';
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
            {duration.toFixed(2)}s • {String(item.meta?.sample_rate ?? decodedMeta.sample_rate ?? '—')} Hz •{' '}
            {String(item.meta?.channels ?? decodedMeta.channels ?? '—')}ch • Peak{' '}
            {String(item.meta?.peak_db ?? decodedMeta.peak_db ?? '—')} dB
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
            <span className="section-heading">
              Multi-seed candidates
            </span>
            {candidates.map((c, idx) => (
              <button
                key={c.key}
                className={idx === activeCandIdx ? 'active' : ''}
                onClick={() => {
                  setActiveCandIdx(idx);
                  onSelectWinner(c.rel);
                }}
                onContextMenu={(e) => onCandidateContextMenu?.(e, c.rel, c.label)}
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

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '8px 12px',
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
        }}
      >
        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
          Audition Volume
        </span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.02}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          style={{ flex: 1, accentColor: 'var(--accent)' }}
        />
        <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', minWidth: 38, textAlign: 'right' }}>
          {Math.round(volume * 100)}%
        </span>
        <a
          href={fileUrl}
          download={item.key.split('/').pop()}
          style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-secondary)', textDecoration: 'none', whiteSpace: 'nowrap' }}
        >
          Download
        </a>
      </div>
    </div>
  );
};

export const AssetReviewTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  pipelineApi,
  runAction,
  navigationTarget,
}) => {
  const [search, setSearch] = useState('');
  const [modalityFilter, setModalityFilter] = useState<'all' | 'visual' | 'audio' | 'model'>('all');
  const [decodedAudioByKey, setDecodedAudioByKey] = useState<
    Record<string, { duration_sec: number; sample_rate: number; channels: number; peak_db: number }>
  >({});
  const [liveModelStatsByKey, setLiveModelStatsByKey] = useState<
    Record<string, { triangles: number; nodes: number }>
  >({});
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
  const [dragOverImport, setDragOverImport] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const ctxMenu = useContextMenu();

  useEffect(() => {
    if (!navigationTarget || navigationTarget.tabId !== 'assets' || !navigationTarget.key) return;
    const raw = navigationTarget.key.replace(/^assets\//, '');
    const match = ledgerApi.items.find(
      (i) => i.key === navigationTarget.key || i.key === raw || i.rel === raw || i.rel === navigationTarget.key
    );
    if (match) {
      setSearch('');
      setModalityFilter('all');
      setStatusFilter('all');
      setSelectedKey(match.key);
    }
  }, [navigationTarget, ledgerApi.items]);

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      setImporting(true);
      setImportMsg(null);
      let importedCount = 0;
      let lastKey = '';
      try {
        for (const file of list) {
          const dataBase64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Failed to read file'));
            reader.readAsDataURL(file);
          });
          const resp = await fetch('/api/assets/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fileName: file.name, dataBase64 }),
          });
          if (resp.ok) {
            const data = (await resp.json()) as { rel?: string; item?: { key?: string } };
            importedCount += 1;
            if (data.item?.key) lastKey = data.item.key;
          }
        }
        await ledgerApi.refresh();
        if (lastKey) setSelectedKey(lastKey);
        if (importedCount > 0) {
          setImportMsg(`Imported ${importedCount} file${importedCount === 1 ? '' : 's'}`);
          window.setTimeout(() => setImportMsg(null), 2600);
        }
      } finally {
        setImporting(false);
      }
    },
    [ledgerApi]
  );

  const revealInOs = useCallback(async (rel: string) => {
    try {
      await fetch('/api/system/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot: 'asset', rel }),
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (pipelineApi.config) {
      setRefinishAlpha(pipelineApi.config.visual.pixelize.alpha_threshold);
      setRefinishCutout(pipelineApi.config.visual.pixelize.auto_cutout_bg);
    }
  }, [pipelineApi.config?.visual.pixelize.alpha_threshold, pipelineApi.config?.visual.pixelize.auto_cutout_bg]);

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
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        position: 'relative',
        outline: dragOverImport ? '2px dashed var(--accent-cyan)' : undefined,
        outlineOffset: -3,
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOverImport(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOverImport(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOverImport(false);
        if (e.dataTransfer.files?.length) {
          void uploadFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={importInputRef}
        type="file"
        multiple
        accept=".png,.jpg,.jpeg,.webp,.svg,.glb,.gltf,.wav,.ogg,.mp3,.flac"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) {
            void uploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      {dragOverImport && (
        <div
          style={{
            position: 'absolute',
            inset: 6,
            zIndex: 20,
            borderRadius: 'var(--radius-md)',
            background: 'rgba(13, 17, 23, 0.9)',
            border: '2px dashed var(--accent-cyan)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            pointerEvents: 'none',
            color: 'var(--accent-cyan)',
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          Drop PNG, GLB, or WAV files
          <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-secondary)' }}>
            Imports directly into {config.assetsDir}/
          </span>
        </div>
      )}
      <div style={{ padding: 10, borderBottom: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search assets or tags… (/)"
            style={{ flex: 1, minWidth: 0 }}
          />
          <button
            type="button"
            data-testid="assets-import-btn"
            className="ghost"
            disabled={importing}
            onClick={() => importInputRef.current?.click()}
            title="Import PNG, GLB, or WAV files (or drag & drop onto this list)"
            style={{ fontSize: 11, padding: '4px 8px', whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            {importing ? 'Importing…' : '+ Import'}
          </button>
        </div>
        {importMsg && (
          <div style={{ fontSize: 11, color: 'var(--accent-cyan)' }}>{importMsg}</div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="section-heading">
            Type
          </span>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} role="group" aria-label="Filter by asset type">
            {(['all', 'visual', 'audio', 'model'] as const).map((m) => {
              const count =
                m === 'all'
                  ? ledgerApi.items.length
                  : ledgerApi.items.filter((i) => i.modality === m).length;
              return (
                <button
                  key={m}
                  className={modalityFilter === m ? 'active' : ''}
                  onClick={() => setModalityFilter(m)}
                  style={{ padding: '3px 7px', fontSize: 11, textTransform: 'capitalize' }}
                >
                  {m} ({count})
                </button>
              );
            })}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span className="section-heading">
            Status
          </span>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} role="group" aria-label="Filter by review status">
            {(
              [
                ['all', 'All'],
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
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {filtered.map((it) => {
          const active = it.key === selected?.key;
          return (
            <div
              key={it.key}
              onClick={() => setSelectedKey(it.key)}
              onContextMenu={(e) => {
                setSelectedKey(it.key);
                ctxMenu.openMenu(
                  e,
                  [
                    {
                      id: 'approve',
                      label: 'Approve',
                      shortcut: 'A',
                      checked: it.status === 'approved',
                      onSelect: () => ledgerApi.setAssetVerdict({ key: it.key, status: 'approved' }),
                    },
                    {
                      id: 'edit',
                      label: 'Tweak',
                      shortcut: 'E',
                      checked: it.status === 'edit',
                      onSelect: () => ledgerApi.setAssetVerdict({ key: it.key, status: 'edit' }),
                    },
                    {
                      id: 'redo',
                      label: 'Replace',
                      shortcut: 'R',
                      checked: it.status === 'redo',
                      onSelect: () => ledgerApi.setAssetVerdict({ key: it.key, status: 'redo' }),
                    },
                    {
                      id: 'deferred',
                      label: 'Later',
                      shortcut: 'D',
                      checked: it.status === 'deferred',
                      onSelect: () => ledgerApi.setAssetVerdict({ key: it.key, status: 'deferred' }),
                    },
                    ...(it.modality === 'visual'
                      ? [
                          {
                            id: 'fullscreen',
                            label: 'Open Fullscreen',
                            shortcut: 'F',
                            separatorBefore: true,
                            onSelect: () => {
                              setSelectedKey(it.key);
                              setLightboxOpen(true);
                            },
                          },
                        ]
                      : []),
                    {
                      id: 'copy-path',
                      label: 'Copy Asset Path',
                      separatorBefore: it.modality !== 'visual',
                      onSelect: () => void copyClipboardText(it.key),
                    },
                    {
                      id: 'reset',
                      label: 'Reset to Unreviewed',
                      separatorBefore: true,
                      disabled: it.status === 'unreviewed',
                      onSelect: () => ledgerApi.setAssetVerdict({ key: it.key, status: 'unreviewed' }),
                    },
                  ],
                  it.key
                );
              }}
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
                  <span className={`pill pill-${it.status}`} style={{ fontSize: 10, padding: '1px 6px' }}>
                    {formatReviewStatus(it.status)}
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
          <div style={{ padding: 20, color: 'var(--text-muted)', textAlign: 'center', fontSize: 12 }}>
            {ledgerApi.items.length === 0
              ? `No assets in ${config.assetsDir}/ yet.`
              : 'No assets match filters.'}
          </div>
        )}
      </div>
    </div>
  );

  const centerPane = !selected ? (
    ledgerApi.items.length === 0 ? (
      <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div
          style={{
            maxWidth: 500,
            width: '100%',
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
            padding: '22px 24px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 15 }}>Asset Review Queue</strong>
            <span className="pill pill-unreviewed">{config.assetsDir}/</span>
          </div>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            No playable visual, 3D, or audio files found in <span className="mono">{config.assetsDir}/</span> yet.
            Add <span className="mono">.png</span> textures/sprites, <span className="mono">.glb</span> models, or{' '}
            <span className="mono">.wav/.ogg</span> SFX (or ask your coding agent to generate/source them) to review,
            audition, and track SHA-256 revisions here.
          </p>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button type="button" className="primary" onClick={() => void runAction('rescan')}>
              Rescan {config.assetsDir}/
            </button>
          </div>
        </div>
      </div>
    ) : (
      <div style={{ padding: 32, color: 'var(--text-muted)' }}>Select an asset to review.</div>
    )
  ) : selected.modality === 'audio' ? (
    <AudioPlayerStage
      item={selected}
      onDecodedAudioMeta={(meta) =>
        setDecodedAudioByKey((prev) => ({ ...prev, [selected.key]: meta }))
      }
      onSelectWinner={(candRel) => void ledgerApi.setAssetVerdict({ key: selected.key, winner_candidate: candRel })}
      onPromoteSeed={(candRel, targetRel) => runAction('promote-seed', { candidateRel: candRel, targetRel })}
      onCandidateContextMenu={(e, candRel, candLabel) =>
        ctxMenu.openMenu(
          e,
          [
            {
              id: 'select-winner',
              label: 'Mark as Winner ★',
              checked: selected.winner_candidate === candRel,
              onSelect: () => ledgerApi.setAssetVerdict({ key: selected.key, winner_candidate: candRel }),
            },
            {
              id: 'promote',
              label: 'Promote to Canonical Audio',
              separatorBefore: true,
              onSelect: async () => {
                const targetRel = `audio/${candRel.replace(/(_seed\d+|_c\d+)(?=\.[^.]+$)/i, '')}`;
                await runAction('promote-seed', { candidateRel: candRel, targetRel });
              },
            },
            {
              id: 'copy-cand',
              label: 'Copy Staging Path',
              separatorBefore: true,
              onSelect: () => void copyClipboardText(`assets/_staging/${candRel}`),
            },
          ],
          candLabel
        )
      }
    />
  ) : selected.modality === 'model' ? (
    <div style={{ padding: 20, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 14, height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 15 }}>{selected.key}</strong>
        <div className="mono" style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
          Triangles: {String(selected.meta?.triangles ?? liveModelStatsByKey[selected.key]?.triangles ?? '—')} • Nodes:{' '}
          {String(selected.meta?.nodes ?? liveModelStatsByKey[selected.key]?.nodes ?? '—')}
          {selected.meta?.has_bbmodel ? ' • .bbmodel source: Present' : ''}
        </div>
      </div>
      <React.Suspense
        fallback={
          <div style={{ height: 340, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
            Loading 3D viewer…
          </div>
        }
      >
        <Model3DPreview
          url={`/api/files/${encodeURIComponent(selected.slot)}/${selected.rel
            .split('/')
            .map(encodeURIComponent)
            .join('/')}?t=${encodeURIComponent(selected.sha256 || '')}`}
          label={selected.rel}
          onStats={(st) => setLiveModelStatsByKey((prev) => ({ ...prev, [selected.key]: st }))}
        />
      </React.Suspense>
      {((selected.meta?.textures as string[]) || []).length > 0 && (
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
      )}
    </div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, minHeight: 0 }}>
        <CanvasStage
          backdrop={backdrop}
          onBackdropChange={setBackdrop}
          zoom={zoom}
          onZoomChange={setZoom}
          leftToolbar={
            <>
              <button
                className={tilePreview ? 'active' : 'ghost'}
                onClick={() => setTilePreview((v) => !v)}
                style={{ padding: '4px 8px', fontSize: 12 }}
                title="2×2 Tile Seam Preview (T)"
              >
                2×2 Tile
              </button>
              <div style={{ display: 'inline-flex', gap: 2, border: '1px solid var(--border-subtle)', borderRadius: 6, padding: 1 }}>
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
                    className={backdrop === bgKey ? 'active' : 'ghost'}
                    onClick={() => setBackdrop(bgKey)}
                    style={{ padding: '2px 6px', fontSize: 11 }}
                    title={`Inspect transparency on ${bgLabel.toLowerCase()} backdrop`}
                  >
                    {bgLabel}
                  </button>
                ))}
              </div>
              <button
                className="ghost"
                onClick={() => setLightboxOpen(true)}
                style={{ padding: '4px 8px', fontSize: 12 }}
                title="Fullscreen Preview (F)"
              >
                Fullscreen
              </button>
              {selected.raw_rel && (
                <button
                  className={showRaw ? 'active' : 'ghost'}
                  onClick={() => setShowRaw((v) => !v)}
                  style={{ padding: '4px 8px', fontSize: 12 }}
                >
                  {showRaw ? 'Original' : 'Compare Original'}
                </button>
              )}
              {previewUrl && (
                <button className="ghost" onClick={() => setPreviewUrl(null)} style={{ padding: '4px 8px', fontSize: 12 }}>
                  Clear Preview
                </button>
              )}
            </>
          }
          toolbarExtra={
            <PopoverMenu label="Finishing" active={Boolean(previewUrl)} align="right" width={240}>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500 }}>
                Pixel &amp; Transparency Preview
              </div>
              <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
                <span>Alpha Cutoff</span>
                <input
                  type="number"
                  min={0}
                  max={255}
                  value={refinishAlpha}
                  onChange={(e) => setRefinishAlpha(Number(e.target.value))}
                  style={{ width: 68, padding: '3px 6px' }}
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={refinishCutout}
                  onChange={(e) => setRefinishCutout(e.target.checked)}
                />
                Remove matte background
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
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
                  Preview
                </button>
                {previewUrl && (
                  <button
                    className="primary"
                    style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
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
                    Apply
                  </button>
                )}
              </div>
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
                <div className="section-heading" style={{ marginBottom: 6 }}>
                  UI slot preview
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {['#12151c', '#26201c', '#3c2b20'].map((bg) => (
                    <div
                      key={bg}
                      style={{
                        background: bg,
                        border: '1px solid var(--border-strong)',
                        borderRadius: 5,
                        padding: 5,
                        display: 'inline-flex',
                      }}
                    >
                      <img src={assetImageUrl} alt="" className="pixelated" style={{ width: 22, height: 22, objectFit: 'contain' }} />
                    </div>
                  ))}
                </div>
              </div>
            </PopoverMenu>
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
    </div>
  );

  const selectedProv = selected ? pipelineApi.provenance.assets[selected.rel] : undefined;

  const rightPane = selected ? (
    <VerdictPanel
      title={selected.key.split('/').pop() || selected.key}
      subtitle={
        selected.modality === 'visual'
          ? `${selected.meta?.width ?? '?'} × ${selected.meta?.height ?? '?'} px`
          : selected.modality === 'audio'
          ? `${Number(selected.meta?.duration_sec ?? decodedAudioByKey[selected.key]?.duration_sec ?? 0).toFixed(2)}s audio`
          : selected.meta?.triangles !== undefined || liveModelStatsByKey[selected.key]?.triangles !== undefined
          ? `3D Model · ${selected.meta?.triangles ?? liveModelStatsByKey[selected.key]?.triangles} tris`
          : '3D Model'
      }
      modality={selected.modality}
      status={selected.status}
      tags={selected.tags}
      note={selected.note}
      targetTier={selected.target_tier}
      tierOptionsOverride={pipelineApi.getTargetTiers(selected.modality)}
      previousNotes={selected.previous_notes}
      agentFix={(ledgerApi.ledger.assets?.[selected.key]?.agent_fix as import('../shared/types.ts').AgentFixMetadata | undefined)}
      onChange={(patch) => void ledgerApi.setAssetVerdict({ key: selected.key, ...patch })}
      extra={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              data-testid="asset-reveal-btn"
              className="ghost"
              onClick={() => void revealInOs(selected.rel)}
              title={`Reveal ${selected.rel} in Finder / Explorer`}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              Reveal in OS ↗
            </button>
          </div>
          <Disclosure title="Technical Details">
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div>Path: {selected.key}</div>
              <div>Hash: {selected.sha256.slice(0, 12)}</div>
              {selectedProv && (
                <div>
                  Source: {selectedProv.pack_name || selectedProv.source_type} ({selectedProv.license}) · Author: {selectedProv.author}
                </div>
              )}
              {selected.modality === 'visual' && (
                <div>
                  Mode: {String(selected.meta?.mode ?? '—')} · Colors: {String(selected.meta?.colors ?? '—')} · Alpha:{' '}
                  {selected.meta?.has_alpha ? 'yes' : 'no'}
                </div>
              )}
              {selected.refs.length > 0 && (
                <div style={{ marginTop: 4 }}>
                  <div style={{ color: 'var(--text-secondary)', marginBottom: 2 }}>Used in ({selected.ref_count}):</div>
                  {selected.refs.map((r) => (
                    <div key={r}>{r}</div>
                  ))}
                </div>
              )}
            </div>
          </Disclosure>
        </div>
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
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
