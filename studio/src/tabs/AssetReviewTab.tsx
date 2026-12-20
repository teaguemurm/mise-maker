import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AssetOptionsStage } from '../design/AssetOptionsStage.tsx';
import { BACKDROP_ORDER, CanvasStage, type StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { Lightbox } from '../design/Lightbox.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { formatReviewStatus } from '../shared/reviewLabels.ts';
import type {
  AssetItem,
  AssetModality,
  ReplaceAssetConfirmationResponse,
  ReviewStatus,
  StagingCandidate,
} from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

function acceptForModality(modality: AssetModality): string {
  if (modality === 'audio') return '.wav,.ogg,.mp3,.flac,.m4a';
  if (modality === 'model') return '.glb,.gltf,.fbx,.obj';
  return '.png,.jpg,.jpeg,.webp,.svg,.gif';
}

function getUnityReplaceBlockReason(engine: string | undefined, item: AssetItem | null): string | null {
  if (engine !== 'unity' || !item) return null;
  if (item.modality === 'model') {
    return 'Unity 3D models carry .meta sub-asset links (Mesh, Material, Avatar, AnimationClip). Replace inside Unity Editor (or via Reveal in OS ↗) to keep prefab and Animator references intact.';
  }
  if (item.modality === 'visual' && item.meta?.unity_sprite_mode === 'multiple') {
    return 'This Unity texture uses Multiple sprite mode (spriteMode: 2 in .meta). Replace or re-slice it inside Unity Editor to preserve sub-sprite references.';
  }
  return null;
}

type AssetSortBy = 'date' | 'name' | 'type' | 'status' | 'size';
type AssetSortDir = 'asc' | 'desc';
type AssetGroupBy = 'group' | 'folder' | 'type' | 'status' | 'none';

interface AssetsViewPrefs {
  sortBy: AssetSortBy;
  sortDir: AssetSortDir;
  groupBy: AssetGroupBy;
  collapsedGroups: string[];
}

const STATUS_PRIORITY: Record<ReviewStatus, number> = {
  're-review': 0,
  redo: 1,
  edit: 2,
  unreviewed: 3,
  deferred: 4,
  approved: 5,
};

function loadAssetsPrefs(projectKey: string): AssetsViewPrefs {
  try {
    const raw = window.localStorage.getItem(`mise-assets-prefs:${projectKey}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AssetsViewPrefs>;
      const sortBy: AssetSortBy =
        parsed.sortBy === 'date' ||
        parsed.sortBy === 'name' ||
        parsed.sortBy === 'type' ||
        parsed.sortBy === 'status' ||
        parsed.sortBy === 'size'
          ? parsed.sortBy
          : 'date';
      const sortDir: AssetSortDir = parsed.sortDir === 'asc' || parsed.sortDir === 'desc' ? parsed.sortDir : 'desc';
      const groupBy: AssetGroupBy =
        parsed.groupBy === 'group' ||
        parsed.groupBy === 'folder' ||
        parsed.groupBy === 'type' ||
        parsed.groupBy === 'status' ||
        parsed.groupBy === 'none'
          ? parsed.groupBy
          : 'group';
      const collapsedGroups = Array.isArray(parsed.collapsedGroups)
        ? parsed.collapsedGroups.filter((g): g is string => typeof g === 'string')
        : [];
      return { sortBy, sortDir, groupBy, collapsedGroups };
    }
  } catch {
    // ignore storage failures
  }
  return { sortBy: 'date', sortDir: 'desc', groupBy: 'group', collapsedGroups: [] };
}

function formatAssetAge(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatAssetBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function normalizeAssetMatchPath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function matchAssetTarget(items: AssetItem[], targetKey: string): AssetItem | undefined {
  const norm = normalizeAssetMatchPath(targetKey);
  if (!norm) return undefined;
  const stripped = norm.replace(/^assets\//, '');
  return items.find((i) => {
    const ik = normalizeAssetMatchPath(i.key);
    const ir = normalizeAssetMatchPath(i.rel);
    return (
      i.key === targetKey ||
      i.rel === targetKey ||
      ik === norm ||
      ik === stripped ||
      ir === norm ||
      ir === stripped ||
      ik.replace(/^assets\//, '') === stripped
    );
  });
}

function computeAssetBucketId(item: AssetItem, groupBy: AssetGroupBy): string | null {
  if (groupBy === 'none') return null;
  let label = 'Ungrouped';
  if (groupBy === 'group') {
    label = item.group?.trim() || 'Ungrouped';
  } else if (groupBy === 'folder') {
    const parts = item.rel.split('/');
    label = parts.length > 1 ? parts[0] : 'root';
  } else if (groupBy === 'type') {
    label = item.modality === 'visual' ? 'Visual (2D)' : item.modality === 'audio' ? 'Audio' : '3D Models';
  } else if (groupBy === 'status') {
    label = formatReviewStatus(item.status);
  }
  return `${groupBy}:${label}`;
}

const Model3DPreview = React.lazy(() =>
  import('../design/Model3DPreview.tsx').then((m) => ({ default: m.Model3DPreview }))
);

const AudioPlayerStage: React.FC<{
  item: AssetItem;
  overrideSlot?: string;
  overrideRel?: string;
  overrideTitle?: string;
  onDecodedAudioMeta?: (meta: { duration_sec: number; sample_rate: number; channels: number; peak_db: number }) => void;
}> = ({ item, overrideSlot, overrideRel, overrideTitle, onDecodedAudioMeta }) => {
  const activeSlot = overrideSlot || item.slot;
  const activeRel = overrideRel || item.rel;
  const cacheBust = !overrideRel && item.sha256 ? `?t=${encodeURIComponent(item.sha256)}` : '';
  const fileUrl = `/api/files/${encodeURIComponent(activeSlot)}/${activeRel
    .split('/')
    .map(encodeURIComponent)
    .join('/')}${cacheBust}`;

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

  const audioCtxRef = useRef<AudioContext | null>(null);
  const bufferRef = useRef<AudioBuffer | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const playSeqRef = useRef(0);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const playPosSecRef = useRef<number>(0);
  const lastTickTimeRef = useRef<number>(0);
  const rafRef = useRef<number>(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onDecodedMetaRef = useRef(onDecodedAudioMeta);
  onDecodedMetaRef.current = onDecodedAudioMeta;

  const stopPlayback = useCallback(() => {
    playSeqRef.current += 1;
    if (sourceRef.current) {
      try {
        sourceRef.current.onended = null;
        sourceRef.current.stop();
        sourceRef.current.disconnect();
      } catch {
        // ignore
      }
      sourceRef.current = null;
    }
    if (gainNodeRef.current) {
      try {
        gainNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      gainNodeRef.current = null;
    }
    cancelAnimationFrame(rafRef.current);
    setPlaying(false);
  }, []);

  // Close AudioContext on unmount so repeated asset selection never exhausts browser audio threads
  useEffect(
    () => () => {
      stopPlayback();
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx) void ctx.close().catch(() => {});
    },
    [stopPlayback]
  );

  // Decode AudioBuffer in-browser via Web Audio API for waveform peaks + pitch-shifted stress testing
  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    stopPlayback();
    playPosSecRef.current = 0;
    setProgress(0);
    setWaveform([]);
    bufferRef.current = null;

    fetch(fileUrl, { signal: ac.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then(async (buf) => {
        if (cancelled) return;
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioCtx();
        }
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
          onDecodedMetaRef.current?.(nextMeta);
        }
      })
      .catch(() => {
        // Ignore aborted fetches or undecodable formats cleanly
      });

    return () => {
      cancelled = true;
      ac.abort();
      stopPlayback();
    };
  }, [fileUrl, activeSlot, activeRel, stopPlayback]);

  const startAt = useCallback(
    async (offsetSec: number) => {
      const buf = bufferRef.current;
      if (!buf) return;
      stopPlayback();
      const seq = playSeqRef.current;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        await audioCtxRef.current.resume();
      }
      if (playSeqRef.current !== seq || !audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        return;
      }
      const src = audioCtxRef.current.createBufferSource();
      src.buffer = buf;
      src.loop = loop;
      src.playbackRate.value = pitch;
      const gain = audioCtxRef.current.createGain();
      gain.gain.value = volumeRef.current;
      gainNodeRef.current = gain;
      src.connect(gain);
      gain.connect(audioCtxRef.current.destination);
      const clamped = Math.max(0, Math.min(buf.duration - 0.005, offsetSec));
      playPosSecRef.current = clamped;
      lastTickTimeRef.current = audioCtxRef.current.currentTime;
      src.start(0, clamped);
      sourceRef.current = src;
      setPlaying(true);

      src.onended = () => {
        if (sourceRef.current === src) {
          sourceRef.current = null;
          setPlaying(false);
          setProgress(0);
          playPosSecRef.current = 0;
        }
      };

      const tick = () => {
        if (!audioCtxRef.current || !sourceRef.current || playSeqRef.current !== seq) return;
        const now = audioCtxRef.current.currentTime;
        const dt = Math.max(0, now - lastTickTimeRef.current);
        lastTickTimeRef.current = now;
        playPosSecRef.current += dt * src.playbackRate.value;
        const pos = loop
          ? (playPosSecRef.current % buf.duration) / buf.duration
          : Math.min(1, playPosSecRef.current / buf.duration);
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

  // Render waveform canvas (warm neutral stone + Canary Gold played bars — zero cyan)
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

    // Center baseline
    ctx.strokeStyle = isLight ? 'rgba(23,22,20,0.12)' : 'rgba(244,239,230,0.08)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    const peaks = waveform.length > 0 ? waveform : new Array(120).fill(0.05);
    const barW = w / peaks.length;
    const playX = progress * w;
    const playedColor = isLight ? '#e6ac14' : '#f4c430';
    const unplayedColor = isLight ? '#9e9588' : '#5e5952';

    for (let i = 0; i < peaks.length; i++) {
      const amp = Math.max(0.03, Math.min(1, Number(peaks[i]) || 0));
      const bh = amp * (h * 0.84);
      const x = i * barW;
      ctx.fillStyle = x <= playX ? playedColor : unplayedColor;
      ctx.fillRect(x, (h - bh) / 2, Math.max(1.5, barW - 1), bh);
    }

    // Playhead
    ctx.strokeStyle = isLight ? '#171614' : '#f4efe6';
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
          <strong style={{ fontSize: 15 }}>{overrideTitle || item.key}</strong>
          <div className="mono" style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>
            {duration.toFixed(2)}s • {String(decodedMeta.sample_rate ?? item.meta?.sample_rate ?? '—')} Hz •{' '}
            {String(decodedMeta.channels ?? item.meta?.channels ?? '—')}ch • Peak{' '}
            {String(decodedMeta.peak_db ?? item.meta?.peak_db ?? '—')} dB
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

      {/* Interactive Scrubbing Waveform */}
      <div
        style={{
          border: '1px solid var(--border-strong)',
          borderRadius: 'var(--radius-md)',
          overflow: 'hidden',
          background: 'var(--bg-input)',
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
          flexWrap: 'wrap',
          rowGap: 6,
          columnGap: 10,
          minWidth: 0,
          padding: '8px 12px',
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
        }}
      >
        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap', flexShrink: 0 }}>
          Audition Volume
        </span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.02}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          style={{ flex: '1 1 80px', minWidth: 80, accentColor: 'var(--accent)' }}
        />
        <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', minWidth: 38, textAlign: 'right', flexShrink: 0 }}>
          {Math.round(volume * 100)}%
        </span>
        <a
          href={fileUrl}
          download={item.key.split('/').pop()}
          style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-secondary)', textDecoration: 'none', whiteSpace: 'nowrap', flexShrink: 0 }}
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
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'options' | 're-review' | 'agent' | 'unreviewed' | 'approved'
  >('all');
  const [gitOnly, setGitOnly] = useState(false);
  const [sinceCheckInPaths, setSinceCheckInPaths] = useState<string[] | null>(null);
  const initialPrefs = useMemo(() => loadAssetsPrefs(config.project), [config.project]);
  const [sortBy, setSortBy] = useState<AssetSortBy>(initialPrefs.sortBy);
  const [sortDir, setSortDir] = useState<AssetSortDir>(initialPrefs.sortDir);
  const [groupBy, setGroupBy] = useState<AssetGroupBy>(initialPrefs.groupBy);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => {
    const initial = new Set(initialPrefs.collapsedGroups);
    if (navigationTarget?.tabId === 'assets' && navigationTarget.key) {
      const m = matchAssetTarget(ledgerApi.items, navigationTarget.key);
      const b = m ? computeAssetBucketId(m, initialPrefs.groupBy) : null;
      if (b) initial.delete(b);
    }
    return initial;
  });
  const prevProjectRef = useRef<string>(config.project);
  const [selectMode, setSelectMode] = useState(false);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [groupDialog, setGroupDialog] = useState<
    | { mode: 'create'; keys: string[] }
    | { mode: 'rename'; fromGroup: string }
    | null
  >(null);
  const [groupDialogInput, setGroupDialogInput] = useState('');
  const [selectedKey, setSelectedKey] = useState<string>(() => {
    if (navigationTarget?.tabId === 'assets' && navigationTarget.key) {
      return matchAssetTarget(ledgerApi.items, navigationTarget.key)?.key || '';
    }
    return '';
  });
  const lastHandledNavNonceRef = useRef<number>(-1);
  const pendingDeepLinkKeyRef = useRef<string | null>(null);
  const [optionsViewMode, setOptionsViewMode] = useState<'grid' | 'focus'>('grid');
  const [activeOptionIdx, setActiveOptionIdx] = useState<number>(0);
  const [cleanupUnchosen, setCleanupUnchosen] = useState<boolean>(true);
  const [promoting, setPromoting] = useState<boolean>(false);
  const [promoteFeedback, setPromoteFeedback] = useState<{ kind: 'approved' | 'edit'; text: string } | null>(null);
  const [backdrop, setBackdrop] = useState<StageBackdrop>('checker');
  const [zoom, setZoom] = useState(4);
  const [tilePreview, setTilePreview] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxOverride, setLightboxOverride] = useState<{ url: string; title: string } | null>(null);
  const [dragOverImport, setDragOverImport] = useState(false);
  const [dragOverReplace, setDragOverReplace] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [undoingReplace, setUndoingReplace] = useState(false);
  const [replaceConfirm, setReplaceConfirm] = useState<{
    item: AssetItem;
    fileName: string;
    dataBase64: string;
    confirmation: ReplaceAssetConfirmationResponse;
    queueIntegration: boolean;
  } | null>(null);
  const [replaceBanner, setReplaceBanner] = useState<
    | {
        kind: 'success';
        text: string;
        backupId: string;
        suggestedIntegrationPrompt?: string | null;
        integrationQueued?: boolean;
      }
    | {
        kind: 'error';
        text: string;
        mismatchFile?: File;
      }
    | {
        kind: 'undone';
        text: string;
      }
    | null
  >(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceTargetRef = useRef<AssetItem | null>(null);
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const ctxMenu = useContextMenu();

  useEffect(() => {
    if (prevProjectRef.current === config.project) return;
    prevProjectRef.current = config.project;
    const loaded = loadAssetsPrefs(config.project);
    setSortBy(loaded.sortBy);
    setSortDir(loaded.sortDir);
    setGroupBy(loaded.groupBy);
    setCollapsedGroups(new Set(loaded.collapsedGroups));
    setCheckedKeys(new Set());
    setSelectMode(false);
    setReplaceConfirm(null);
    setReplaceBanner(null);
    setDragOverReplace(false);
  }, [config.project]);

  useEffect(() => {
    try {
      const payload: AssetsViewPrefs = {
        sortBy,
        sortDir,
        groupBy,
        collapsedGroups: Array.from(collapsedGroups),
      };
      window.localStorage.setItem(`mise-assets-prefs:${config.project}`, JSON.stringify(payload));
    } catch {
      // ignore storage failures
    }
  }, [config.project, sortBy, sortDir, groupBy, collapsedGroups]);

  useEffect(() => {
    if (!navigationTarget || navigationTarget.tabId !== 'assets') return;
    if (navigationTarget.nonce === lastHandledNavNonceRef.current) return;
    if (navigationTarget.filter === 'since_checkin' && !navigationTarget.key) {
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      pendingDeepLinkKeyRef.current = null;
      setSearch('');
      setModalityFilter('all');
      setStatusFilter('all');
      setGitOnly(false);
      setSinceCheckInPaths(
        Array.isArray(navigationTarget.paths) && navigationTarget.paths.length > 0
          ? navigationTarget.paths
          : null
      );
      return;
    }
    if (navigationTarget.filter === 'git_changed' && !navigationTarget.key) {
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      pendingDeepLinkKeyRef.current = null;
      setSearch('');
      setModalityFilter('all');
      setStatusFilter('all');
      setSinceCheckInPaths(null);
      setGitOnly(true);
      return;
    }
    if (navigationTarget.filter === 're_review' && !navigationTarget.key) {
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      pendingDeepLinkKeyRef.current = null;
      setSearch('');
      setModalityFilter('all');
      setStatusFilter('re-review');
      setSinceCheckInPaths(null);
      setGitOnly(false);
      return;
    }
    if (!navigationTarget.key) {
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      return;
    }
    if (ledgerApi.items.length === 0) return;
    const match = matchAssetTarget(ledgerApi.items, navigationTarget.key);
    lastHandledNavNonceRef.current = navigationTarget.nonce;
    if (match) {
      pendingDeepLinkKeyRef.current = match.key;
      setSearch('');
      setModalityFilter('all');
      setStatusFilter('all');
      setGitOnly(false);
      setSelectedKey(match.key);
      const bucketId = computeAssetBucketId(match, groupBy);
      if (bucketId) {
        setCollapsedGroups((prev) => {
          if (!prev.has(bucketId)) return prev;
          const next = new Set(prev);
          next.delete(bucketId);
          return next;
        });
      }
    }
  }, [navigationTarget, ledgerApi.items, groupBy]);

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
      } catch (err) {
        setImportMsg(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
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

  const readFileAsDataUrl = useCallback(
    (file: File): Promise<string> =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read replacement file'));
        reader.readAsDataURL(file);
      }),
    []
  );

  const finalizeReplaceSuccess = useCallback(
    (
      fileName: string,
      res: Extract<import('../shared/types.ts').ReplaceAssetResponse, { ok: true }>
    ) => {
      if (res.key) setSelectedKey(res.key);
      void pipelineApi.refresh();
      const extraBits: string[] = [];
      if (res.convertedFrom) {
        const dstExt = res.targetRel.includes('.') ? `.${res.targetRel.split('.').pop()}` : '';
        extraBits.push(`converted ${res.convertedFrom} → ${dstExt}`);
      }
      extraBits.push(res.approved ? 'Approved' : 'Ready to verify');
      if (res.integrationNote) {
        extraBits.push('Integration check queued for agent');
      }
      if (res.unityReimportHint) {
        extraBits.push('Focus Unity Editor to re-import');
      }
      setReplaceBanner({
        kind: 'success',
        text: `Replaced ${res.repoRel} with ${fileName} · ${extraBits.join(' · ')}`,
        backupId: res.backupId,
        suggestedIntegrationPrompt: res.suggestedIntegrationPrompt,
        integrationQueued: Boolean(res.integrationNote),
      });
    },
    [pipelineApi]
  );

  const handleReplaceFile = useCallback(
    async (targetItem: AssetItem, file: File) => {
      const unityBlock = getUnityReplaceBlockReason(config.engine, targetItem);
      if (unityBlock) {
        setReplaceBanner({ kind: 'error', text: unityBlock });
        return;
      }
      setReplacing(true);
      setReplaceBanner(null);
      try {
        const dataBase64 = await readFileAsDataUrl(file);
        const res = await ledgerApi.replaceAssetFile({
          targetRel: targetItem.rel,
          key: targetItem.key,
          fileName: file.name,
          dataBase64,
          approve: true,
          confirmDestructive: false,
          queueIntegrationCheck: 'auto',
        });
        if (!res.ok && res.requiresConfirmation) {
          setReplaceConfirm({
            item: targetItem,
            fileName: file.name,
            dataBase64,
            confirmation: res,
            queueIntegration: res.recommendedIntegrationCheck,
          });
          return;
        }
        if (res.ok) {
          finalizeReplaceSuccess(file.name, res);
        }
      } catch (err) {
        const typedErr = err as Error & { code?: string };
        setReplaceBanner({
          kind: 'error',
          text: typedErr?.message || 'Failed to replace asset file.',
          mismatchFile: typedErr?.code === 'extension_mismatch' ? file : undefined,
        });
      } finally {
        setReplacing(false);
      }
    },
    [config.engine, finalizeReplaceSuccess, ledgerApi, readFileAsDataUrl]
  );

  const handleConfirmDestructiveReplace = useCallback(async () => {
    if (!replaceConfirm) return;
    setReplacing(true);
    try {
      const res = await ledgerApi.replaceAssetFile({
        targetRel: replaceConfirm.item.rel,
        key: replaceConfirm.item.key,
        fileName: replaceConfirm.fileName,
        dataBase64: replaceConfirm.dataBase64,
        approve: true,
        confirmDestructive: true,
        queueIntegrationCheck: replaceConfirm.queueIntegration ? 'always' : 'never',
      });
      setReplaceConfirm(null);
      if (res.ok) {
        finalizeReplaceSuccess(replaceConfirm.fileName, res);
      }
    } catch (err) {
      setReplaceConfirm(null);
      setReplaceBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to replace asset file.',
      });
    } finally {
      setReplacing(false);
    }
  }, [finalizeReplaceSuccess, ledgerApi, replaceConfirm]);

  const handleUndoReplace = useCallback(
    async (backupId: string) => {
      setUndoingReplace(true);
      try {
        const res = await ledgerApi.undoReplaceAssetFile(backupId);
        void pipelineApi.refresh();
        setReplaceBanner({
          kind: 'undone',
          text: `Restored previous ${res.repoRel}${
            res.removedIntegrationNoteId ? ' and removed auto-queued Integration check' : ''
          }.`,
        });
      } catch (err) {
        setReplaceBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to undo replacement.',
        });
      } finally {
        setUndoingReplace(false);
      }
    },
    [ledgerApi, pipelineApi]
  );

  const handleQueueOptionalIntegrationCheck = useCallback(async () => {
    if (!replaceBanner || replaceBanner.kind !== 'success' || !replaceBanner.suggestedIntegrationPrompt) return;
    try {
      await ledgerApi.saveGeneralNote({
        scope: 'game',
        category: 'Integration',
        note: replaceBanner.suggestedIntegrationPrompt,
        status: 'open',
      });
      setReplaceBanner((prev) =>
        prev && prev.kind === 'success'
          ? {
              ...prev,
              integrationQueued: true,
              suggestedIntegrationPrompt: null,
              text: `${prev.text} · Integration check queued`,
            }
          : prev
      );
    } catch (err) {
      setReplaceBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to queue integration check.',
      });
    }
  }, [ledgerApi, replaceBanner]);

  const triggerReplacePicker = useCallback((targetItem: AssetItem) => {
    const unityBlock = getUnityReplaceBlockReason(config.engine, targetItem);
    if (unityBlock) {
      setReplaceBanner({ kind: 'error', text: unityBlock });
      return;
    }
    replaceTargetRef.current = targetItem;
    if (replaceInputRef.current) {
      replaceInputRef.current.accept = acceptForModality(targetItem.modality);
      replaceInputRef.current.click();
    }
  }, [config.engine]);

  const availableGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of ledgerApi.items) {
      const grp = it.group?.trim();
      if (grp) counts.set(grp, (counts.get(grp) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  }, [ledgerApi.items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const checkInSet =
      sinceCheckInPaths && sinceCheckInPaths.length > 0
        ? new Set(
            sinceCheckInPaths.flatMap((p) => {
              const norm = normalizeAssetMatchPath(p);
              const stripped = norm.replace(/^assets\//, '');
              return [norm, stripped, `assets/${stripped}`];
            })
          )
        : null;
    const list = ledgerApi.items.filter((it) => {
      if (modalityFilter !== 'all' && it.modality !== modalityFilter) return false;
      if (gitOnly && !it.git_changed) return false;
      if (checkInSet && !checkInSet.has(normalizeAssetMatchPath(it.key)) && !checkInSet.has(normalizeAssetMatchPath(it.rel))) {
        return false;
      }
      if (statusFilter === 'options' && !(it.candidates && it.candidates.length > 0)) return false;
      if (statusFilter === 're-review' && it.status !== 're-review') return false;
      if (statusFilter === 'agent' && it.status !== 'redo' && it.status !== 'edit') return false;
      if (statusFilter === 'unreviewed' && it.status !== 'unreviewed') return false;
      if (statusFilter === 'approved' && it.status !== 'approved') return false;
      if (
        q &&
        !it.key.toLowerCase().includes(q) &&
        !(it.group || '').toLowerCase().includes(q) &&
        !it.tags.join(' ').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    const dir = sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'date') {
        cmp = (a.mtimeMs || 0) - (b.mtimeMs || 0);
      } else if (sortBy === 'name') {
        cmp = a.key.localeCompare(b.key);
      } else if (sortBy === 'type') {
        cmp = a.modality.localeCompare(b.modality) || a.key.localeCompare(b.key);
      } else if (sortBy === 'status') {
        cmp = (STATUS_PRIORITY[a.status] ?? 99) - (STATUS_PRIORITY[b.status] ?? 99);
      } else if (sortBy === 'size') {
        cmp = Number(a.meta?.size_bytes || 0) - Number(b.meta?.size_bytes || 0);
      }
      return cmp !== 0 ? cmp * dir : a.key.localeCompare(b.key);
    });
    return list;
  }, [ledgerApi.items, modalityFilter, gitOnly, sinceCheckInPaths, statusFilter, search, sortBy, sortDir]);

  const groupedBuckets = useMemo(() => {
    if (groupBy === 'none') {
      return [{ id: '__flat__', label: null as string | null, items: filtered }];
    }
    const map = new Map<string, AssetItem[]>();
    for (const it of filtered) {
      let label = 'Ungrouped';
      if (groupBy === 'group') {
        label = it.group?.trim() || 'Ungrouped';
      } else if (groupBy === 'folder') {
        const parts = it.rel.split('/');
        label = parts.length > 1 ? parts[0] : 'root';
      } else if (groupBy === 'type') {
        label = it.modality === 'visual' ? 'Visual (2D)' : it.modality === 'audio' ? 'Audio' : '3D Models';
      } else if (groupBy === 'status') {
        label = formatReviewStatus(it.status);
      }
      const arr = map.get(label);
      if (arr) arr.push(it);
      else map.set(label, [it]);
    }
    const entries = Array.from(map.entries());
    if (groupBy === 'group') {
      entries.sort((a, b) => {
        if (a[0] === 'Ungrouped') return 1;
        if (b[0] === 'Ungrouped') return -1;
        return a[0].localeCompare(b[0]);
      });
    } else if (groupBy === 'folder') {
      entries.sort((a, b) => a[0].localeCompare(b[0]));
    }
    return entries.map(([label, items]) => ({ id: `${groupBy}:${label}`, label, items }));
  }, [filtered, groupBy]);

  const orderedVisibleItems = useMemo(() => {
    const out: AssetItem[] = [];
    for (const b of groupedBuckets) {
      if (b.label && collapsedGroups.has(b.id)) continue;
      out.push(...b.items);
    }
    return out.length > 0 ? out : filtered;
  }, [groupedBuckets, collapsedGroups, filtered]);

  const statusCounts = useMemo(() => {
    let options = 0;
    let reReview = 0;
    let agent = 0;
    let unreviewed = 0;
    let approved = 0;
    let gitChanged = 0;
    for (const it of ledgerApi.items) {
      if (it.candidates && it.candidates.length > 0) options += 1;
      if (it.git_changed) gitChanged += 1;
      if (it.status === 're-review') reReview += 1;
      else if (it.status === 'edit' || it.status === 'redo') agent += 1;
      else if (it.status === 'unreviewed') unreviewed += 1;
      else if (it.status === 'approved') approved += 1;
    }
    return { options, reReview, agent, unreviewed, approved, gitChanged };
  }, [ledgerApi.items]);

  useEffect(() => {
    if (pendingDeepLinkKeyRef.current) {
      if (filtered.some((i) => i.key === pendingDeepLinkKeyRef.current)) {
        pendingDeepLinkKeyRef.current = null;
      }
      return;
    }
    if (
      navigationTarget &&
      navigationTarget.tabId === 'assets' &&
      navigationTarget.key &&
      navigationTarget.nonce !== lastHandledNavNonceRef.current
    ) {
      return;
    }
    if (filtered.length > 0 && !filtered.some((i) => i.key === selectedKey)) {
      setSelectedKey(filtered[0].key);
    }
  }, [filtered, selectedKey, navigationTarget]);

  const selected = useMemo(
    () => filtered.find((i) => i.key === selectedKey) || filtered[0] || null,
    [filtered, selectedKey]
  );

  useEffect(() => {
    if (!selected?.key) return;
    const key = selected.key;
    const raf = window.requestAnimationFrame(() => {
      rowRefs.current.get(key)?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [selected?.key, collapsedGroups]);

  useEffect(() => {
    setShowRaw(false);
    setOptionsViewMode('grid');
    setActiveOptionIdx(0);
    setLightboxOverride(null);
    const w = Number(selected?.meta?.width || 0);
    if (w >= 160) setZoom(2);
    else if (w > 0) setZoom(4);
  }, [selected?.key, selected?.meta?.width]);

  const focusNotes = useCallback(() => {
    window.requestAnimationFrame(() => {
      const ta = noteInputRef.current;
      if (!ta) return;
      ta.focus();
      const end = ta.value.length;
      try {
        ta.setSelectionRange(end, end);
      } catch {
        // ignore selection range errors
      }
    });
  }, []);

  const stepSelection = useCallback(
    (delta: number) => {
      if (orderedVisibleItems.length === 0) return;
      const idx = orderedVisibleItems.findIndex((i) => i.key === selected?.key);
      const nextIdx = (idx + delta + orderedVisibleItems.length) % orderedVisibleItems.length;
      setSelectedKey(orderedVisibleItems[nextIdx].key);
    },
    [orderedVisibleItems, selected]
  );

  const toggleGroupCollapse = useCallback((groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);

  const toggleCheckedKey = useCallback((key: string) => {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const quickVerdict = useCallback(
    (status: ReviewStatus, shouldFocusNotes = false) => {
      if (!selected) return;
      void ledgerApi.setAssetVerdict({ key: selected.key, status });
      if (shouldFocusNotes) focusNotes();
    },
    [selected, ledgerApi, focusNotes]
  );

  const selectedCandidates = selected?.candidates && selected.candidates.length > 0 ? selected.candidates : null;
  const clampedOptionIdx =
    selectedCandidates
      ? activeOptionIdx === -1 && !selected?.is_new_proposal
        ? -1
        : Math.max(0, Math.min(selectedCandidates.length - 1, activeOptionIdx < 0 ? 0 : activeOptionIdx))
      : -1;
  const activeCandidate =
    selectedCandidates && clampedOptionIdx >= 0 ? selectedCandidates[clampedOptionIdx] : null;

  const handlePromoteOption = useCallback(
    async (cand: StagingCandidate, approve: boolean) => {
      if (!selected) return;
      setPromoting(true);
      setPromoteFeedback(null);
      try {
        const res = await ledgerApi.promoteAssetOption({
          key: selected.key,
          candidateRel: cand.rel,
          targetRel: selected.rel,
          approve,
          cleanupUnchosen,
        });
        if (res.provenanceUpdated) {
          void pipelineApi.refresh();
        }
        const cleanedSuffix =
          res.cleanedFiles.length > 0
            ? ` · cleaned ${res.cleanedFiles.length} staged file${res.cleanedFiles.length === 1 ? '' : 's'}`
            : '';
        setPromoteFeedback({
          kind: 'approved',
          text: `Promoted "${cand.label}" to ${selected.rel}${approve ? ' and approved' : ''}${cleanedSuffix}.`,
        });
        window.setTimeout(() => setPromoteFeedback(null), 4500);
      } catch (err) {
        setPromoteFeedback({
          kind: 'edit',
          text: err instanceof Error ? err.message : 'Failed to promote option',
        });
      } finally {
        setPromoting(false);
      }
    },
    [selected, ledgerApi, pipelineApi, cleanupUnchosen]
  );

  const handleRequestAnotherRound = useCallback(() => {
    if (!selected) return;
    void ledgerApi.setAssetVerdict({ key: selected.key, status: 'redo' });
    setPromoteFeedback({
      kind: 'edit',
      text: `Marked ${selected.rel} as Replace — add comparative notes for the next round.`,
    });
    focusNotes();
  }, [selected, ledgerApi, focusNotes]);

  const selectOptionNumber = useCallback(
    (oneBased: number) => {
      if (!selectedCandidates) return;
      const idx = oneBased - 1;
      if (idx >= 0 && idx < selectedCandidates.length) {
        setActiveOptionIdx(idx);
      }
    },
    [selectedCandidates]
  );

  useHotkeys(
    {
      j: () => stepSelection(1),
      ArrowDown: () => stepSelection(1),
      k: () => stepSelection(-1),
      ArrowUp: () => stepSelection(-1),
      a: () => quickVerdict('approved'),
      e: () => quickVerdict('edit', true),
      r: () => quickVerdict('redo', true),
      d: () => quickVerdict('deferred'),
      n: () => focusNotes(),
      g: () => {
        if (selectedCandidates) {
          setOptionsViewMode((m) => (m === 'grid' ? 'focus' : 'grid'));
        }
      },
      '0': () => {
        if (selectedCandidates && !selected?.is_new_proposal) setActiveOptionIdx(-1);
      },
      '1': () => selectOptionNumber(1),
      '2': () => selectOptionNumber(2),
      '3': () => selectOptionNumber(3),
      '4': () => selectOptionNumber(4),
      '5': () => selectOptionNumber(5),
      '6': () => selectOptionNumber(6),
      '7': () => selectOptionNumber(7),
      '8': () => selectOptionNumber(8),
      '9': () => selectOptionNumber(9),
      f: () => {
        if (selected?.modality === 'visual') {
          setLightboxOverride(null);
          setLightboxOpen((v) => !v);
        }
      },
      t: () => setTilePreview((v) => !v),
      c: () => {
        const idx = BACKDROP_ORDER.indexOf(backdrop);
        setBackdrop(BACKDROP_ORDER[(idx + 1) % BACKDROP_ORDER.length]);
      },
      '/': () => searchRef.current?.focus(),
    },
    !lightboxOpen && !groupDialog && !replaceConfirm
  );

  const assetImageUrl = selected
    ? `/api/files/${encodeURIComponent(showRaw && selected.raw_rel ? 'raw' : selected.slot)}/${(
        (showRaw && selected.raw_rel ? selected.raw_rel : selected.rel) || ''
      )
        .split('/')
        .map(encodeURIComponent)
        .join('/')}${selected.sha256 ? `?t=${encodeURIComponent(selected.sha256)}` : ''}`
    : '';

  const leftPane = (
    <div
      data-testid="assets-list-pane"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        position: 'relative',
        outline: dragOverImport ? '2px dashed var(--accent)' : undefined,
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
        accept=".png,.jpg,.jpeg,.webp,.svg,.gif,.glb,.gltf,.fbx,.obj,.wav,.ogg,.mp3,.flac,.m4a"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) {
            void uploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={replaceInputRef}
        type="file"
        data-testid="asset-replace-input"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          const target = replaceTargetRef.current || selected;
          if (file && target) {
            void handleReplaceFile(target, file);
          }
          e.target.value = '';
        }}
      />
      {dragOverImport && (
        <div
          style={{
            position: 'absolute',
            inset: 6,
            zIndex: 20,
            borderRadius: 'var(--radius-md)',
            background: 'rgba(20, 19, 18, 0.9)',
            border: '2px dashed var(--accent)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            pointerEvents: 'none',
            color: '#f4c430',
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          Drop PNG, GLB, or WAV files
          <span style={{ fontSize: 11, fontWeight: 400, color: '#e6dfd3' }}>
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
          <div style={{ fontSize: 11, color: 'var(--status-approved)' }}>{importMsg}</div>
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
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span className="section-heading">
              Status
            </span>
            {sinceCheckInPaths && sinceCheckInPaths.length > 0 && (
              <button
                type="button"
                data-testid="assets-since-checkin-chip"
                className="active"
                onClick={() => setSinceCheckInPaths(null)}
                title="Clear Since check-in filter"
                style={{ padding: '1px 7px', fontSize: 10.5 }}
              >
                Since check-in ({filtered.length}) ×
              </button>
            )}
            {statusCounts.gitChanged > 0 && (
              <button
                type="button"
                data-testid="assets-git-filter-btn"
                className={gitOnly ? 'active' : 'ghost'}
                onClick={() => setGitOnly((v) => !v)}
                title="Show only uncommitted or untracked assets in git"
                style={{ padding: '1px 6px', fontSize: 10.5 }}
              >
                Git Changed ({statusCounts.gitChanged})
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} role="group" aria-label="Filter by review status">
            {(
              [
                ['all', 'All', ledgerApi.items.length],
                ['options', 'Options', statusCounts.options],
                ['re-review', 'To Verify', statusCounts.reReview],
                ['agent', 'For Agent', statusCounts.agent],
                ['unreviewed', 'New', statusCounts.unreviewed],
                ['approved', 'Approved', statusCounts.approved],
              ] as const
            ).map(([val, label, count]) => (
              <button
                key={val}
                data-testid={`assets-filter-${val}`}
                className={statusFilter === val ? 'active' : ''}
                onClick={() => setStatusFilter(val)}
                style={{ padding: '2px 7px', fontSize: 11 }}
              >
                {label}
                {val !== 'all' && count > 0 ? ` (${count})` : ''}
              </button>
            ))}
          </div>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
            gap: 6,
            paddingTop: 6,
            borderTop: '1px solid var(--border-subtle)',
            alignItems: 'end',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Sort</span>
            <select
              data-testid="assets-sort-select"
              value={sortBy}
              onChange={(e) => {
                const next = e.target.value as AssetSortBy;
                setSortBy(next);
                setSortDir(next === 'date' || next === 'size' ? 'desc' : 'asc');
              }}
              style={{ fontSize: 11, padding: '3px 6px', width: '100%' }}
            >
              <option value="date">Date Modified</option>
              <option value="name">Name</option>
              <option value="type">Type</option>
              <option value="status">Review Status</option>
              <option value="size">File Size</option>
            </select>
          </label>
          <button
            type="button"
            data-testid="assets-sort-dir-btn"
            className="mono"
            onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
            title={sortDir === 'desc' ? 'Descending (click to reverse)' : 'Ascending (click to reverse)'}
            style={{ fontSize: 11.5, padding: '3px 8px', height: 25 }}
          >
            {sortDir === 'desc' ? '↓' : '↑'}
          </button>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Group by</span>
            <select
              data-testid="assets-groupby-select"
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as AssetGroupBy)}
              style={{ fontSize: 11, padding: '3px 6px', width: '100%' }}
            >
              <option value="group">Groups</option>
              <option value="folder">Folder</option>
              <option value="type">Type</option>
              <option value="status">Status</option>
              <option value="none">Flat List</option>
            </select>
          </label>
        </div>
      </div>

      <div
        style={{
          padding: '5px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-elevated)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          minHeight: 30,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            data-testid="assets-select-mode-btn"
            className={selectMode ? 'active' : 'ghost'}
            onClick={() => {
              setSelectMode((v) => {
                if (v) setCheckedKeys(new Set());
                return !v;
              });
            }}
            style={{ fontSize: 11, padding: '2px 7px' }}
          >
            {selectMode ? 'Done' : 'Select'}
          </button>
          {checkedKeys.size > 0 && (
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              {checkedKeys.size} selected
            </span>
          )}
        </div>
        {checkedKeys.size > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <select
              data-testid="assets-bulk-group-select"
              value=""
              onChange={(e) => {
                const val = e.target.value;
                if (!val) return;
                const keys = Array.from(checkedKeys);
                const nextGroup = val === '__ungroup__' ? null : val;
                void ledgerApi.manageAssetGroups({ action: 'assign', keys, group: nextGroup }).then(() => {
                  setCheckedKeys(new Set());
                  setSelectMode(false);
                });
              }}
              style={{ fontSize: 11, padding: '2px 6px', maxWidth: 120 }}
            >
              <option value="">Move to group…</option>
              {availableGroups.map((g) => (
                <option key={g.name} value={g.name}>
                  {g.name}
                </option>
              ))}
              <option value="__ungroup__">Remove from group</option>
            </select>
            <button
              type="button"
              data-testid="assets-bulk-new-group-btn"
              onClick={() => {
                setGroupDialogInput('');
                setGroupDialog({ mode: 'create', keys: Array.from(checkedKeys) });
              }}
              style={{ fontSize: 11, padding: '2px 7px', whiteSpace: 'nowrap' }}
            >
              + New
            </button>
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {groupedBuckets.map((bucket) => {
          const isCollapsed = bucket.label ? collapsedGroups.has(bucket.id) : false;
          const verifyCount = bucket.items.filter((i) => i.status === 're-review').length;
          const agentCount = bucket.items.filter((i) => i.status === 'edit' || i.status === 'redo').length;
          const isCustomGroupHeader = groupBy === 'group' && Boolean(bucket.label) && bucket.label !== 'Ungrouped';

          return (
            <div key={bucket.id}>
              {bucket.label && (
                <div
                  data-testid={`assets-group-header-${bucket.label}`}
                  onContextMenu={(e) => {
                    if (!isCustomGroupHeader || !bucket.label) return;
                    const groupName = bucket.label;
                    ctxMenu.openMenu(
                      e,
                      [
                        {
                          id: 'rename-group',
                          label: 'Rename Group…',
                          onSelect: () => {
                            setGroupDialogInput(groupName);
                            setGroupDialog({ mode: 'rename', fromGroup: groupName });
                          },
                        },
                        {
                          id: 'approve-group',
                          label: `Approve All (${bucket.items.length})`,
                          onSelect: () => {
                            for (const item of bucket.items) {
                              if (item.status !== 'approved') {
                                void ledgerApi.setAssetVerdict({ key: item.key, status: 'approved' });
                              }
                            }
                          },
                        },
                        {
                          id: 'ungroup-all',
                          label: 'Ungroup All',
                          separatorBefore: true,
                          onSelect: () => void ledgerApi.manageAssetGroups({ action: 'ungroup', group: groupName }),
                        },
                      ],
                      groupName
                    );
                  }}
                  style={{
                    position: 'sticky',
                    top: 0,
                    zIndex: 5,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '4px 10px',
                    background: 'var(--bg-panel)',
                    borderBottom: '1px solid var(--border-subtle)',
                  }}
                >
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => toggleGroupCollapse(bucket.id)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      justifyContent: 'flex-start',
                      padding: '2px 2px',
                      fontSize: 11.5,
                      fontWeight: 600,
                      gap: 5,
                      color: bucket.label === 'Ungrouped' ? 'var(--text-tertiary)' : 'var(--text-secondary)',
                    }}
                  >
                    <span style={{ fontSize: 9.5 }}>{isCollapsed ? '▸' : '▾'}</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {bucket.label}
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 400 }}>
                      ({bucket.items.length})
                    </span>
                  </button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {verifyCount > 0 && (
                      <span className="pill pill-re-review" style={{ fontSize: 9.5, padding: '0 5px' }}>
                        {verifyCount}
                      </span>
                    )}
                    {agentCount > 0 && (
                      <span className="pill pill-edit" style={{ fontSize: 9.5, padding: '0 5px' }}>
                        {agentCount}
                      </span>
                    )}
                    {isCustomGroupHeader && bucket.label && (
                      <button
                        type="button"
                        className="ghost"
                        title={`Rename group "${bucket.label}"`}
                        onClick={() => {
                          setGroupDialogInput(bucket.label || '');
                          setGroupDialog({ mode: 'rename', fromGroup: bucket.label || '' });
                        }}
                        style={{ padding: '1px 4px', fontSize: 11, color: 'var(--text-muted)' }}
                      >
                        ✎
                      </button>
                    )}
                  </div>
                </div>
              )}

              {!isCollapsed &&
                bucket.items.map((it) => {
                  const active = it.key === selected?.key;
                  const isChecked = checkedKeys.has(it.key);
                  const targetKeysForRow =
                    checkedKeys.has(it.key) && checkedKeys.size > 1 ? Array.from(checkedKeys) : [it.key];
                  const secondaryReadout =
                    sortBy === 'size'
                      ? formatAssetBytes(Number(it.meta?.size_bytes || 0))
                      : formatAssetAge(it.mtimeMs);
                  return (
                    <div
                      key={it.key}
                      data-testid={`asset-row-${it.key}`}
                      data-selected={active ? 'true' : 'false'}
                      ref={(el) => {
                        if (el) rowRefs.current.set(it.key, el);
                        else rowRefs.current.delete(it.key);
                      }}
                      onClick={(e) => {
                        if (e.shiftKey || e.metaKey || e.ctrlKey) {
                          toggleCheckedKey(it.key);
                        }
                        setSelectedKey(it.key);
                      }}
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
                            {
                              id: 'new-group',
                              label:
                                targetKeysForRow.length > 1
                                  ? `Move ${targetKeysForRow.length} Selected to New Group…`
                                  : 'Assign to New Group…',
                              separatorBefore: true,
                              onSelect: () => {
                                setGroupDialogInput('');
                                setGroupDialog({ mode: 'create', keys: targetKeysForRow });
                              },
                            },
                            ...availableGroups.slice(0, 8).map((g) => ({
                              id: `group:${g.name}`,
                              label: `Group: ${g.name}`,
                              checked: it.group === g.name,
                              onSelect: () =>
                                void ledgerApi.manageAssetGroups({
                                  action: 'assign',
                                  keys: targetKeysForRow,
                                  group: g.name,
                                }),
                            })),
                            ...(it.group
                              ? [
                                  {
                                    id: 'ungroup-item',
                                    label: 'Remove from Group',
                                    onSelect: () =>
                                      void ledgerApi.manageAssetGroups({
                                        action: 'assign',
                                        keys: targetKeysForRow,
                                        group: null,
                                      }),
                                  },
                                ]
                              : []),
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
                              id: 'replace-file',
                              label: getUnityReplaceBlockReason(config.engine, it)
                                ? 'Replace File… (Use Unity Editor)'
                                : 'Replace File…',
                              separatorBefore: it.modality !== 'visual',
                              disabled: Boolean(getUnityReplaceBlockReason(config.engine, it)),
                              onSelect: () => {
                                setSelectedKey(it.key);
                                triggerReplacePicker(it);
                              },
                            },
                            {
                              id: 'copy-path',
                              label: 'Copy Asset Path',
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
                      {(selectMode || isChecked) && (
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleCheckedKey(it.key)}
                          onClick={(e) => e.stopPropagation()}
                          style={{ flexShrink: 0, accentColor: 'var(--accent)' }}
                        />
                      )}
                      {it.modality === 'visual' ? (
                        <img
                          src={
                            it.is_new_proposal && it.candidates?.[0]
                              ? `/api/files/${encodeURIComponent(it.candidates[0].slot)}/${it.candidates[0].rel
                                  .split('/')
                                  .map(encodeURIComponent)
                                  .join('/')}`
                              : `/api/files/${encodeURIComponent(it.slot)}/${it.rel
                                  .split('/')
                                  .map(encodeURIComponent)
                                  .join('/')}${it.sha256 ? `?t=${encodeURIComponent(it.sha256)}` : ''}`
                          }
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
                            color: 'var(--text-tertiary)',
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
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2, flexWrap: 'wrap' }}>
                          {it.candidates && it.candidates.length > 0 && it.status !== 'approved' && it.status !== 'redo' ? (
                            <>
                              <span
                                className="badge-neutral num"
                                style={{ fontSize: 10, padding: '1px 6px', color: 'var(--text-primary)' }}
                              >
                                {it.candidates.length} option{it.candidates.length === 1 ? '' : 's'}
                              </span>
                              {it.is_new_proposal && (
                                <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>New</span>
                              )}
                            </>
                          ) : (
                            <span className={`pill pill-${it.status}`} style={{ fontSize: 10, padding: '1px 6px' }}>
                              {formatReviewStatus(it.status)}
                            </span>
                          )}
                          {it.git_changed && (
                            <span
                              className="badge-neutral"
                              title={`Git status: ${it.git_status || 'changed'}`}
                              style={{ fontSize: 9.5, padding: '0 5px' }}
                            >
                              {it.git_status === 'untracked' || it.git_status === 'added' ? 'Git New' : 'Git Mod'}
                            </span>
                          )}
                          {groupBy !== 'group' && it.group && (
                            <span className="badge-neutral" style={{ fontSize: 9.5, padding: '0 5px' }}>
                              {it.group}
                            </span>
                          )}
                          {it.ref_count > 0 && (
                            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                              {it.ref_count} refs
                            </span>
                          )}
                          <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginLeft: 'auto' }}>
                            {secondaryReadout}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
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
      <div
        style={{
          padding: '6px 10px',
          borderTop: '1px solid var(--border-subtle)',
          fontSize: 10.5,
          color: 'var(--text-muted)',
          display: 'flex',
          flexWrap: 'wrap',
          gap: '4px 8px',
        }}
      >
        <span><span className="kbd">↑↓</span> Nav</span>
        {selectedCandidates ? (
          <>
            <span><span className="kbd">1–{Math.min(9, selectedCandidates.length)}</span> Option</span>
            {!selected?.is_new_proposal && <span><span className="kbd">0</span> Current</span>}
            <span><span className="kbd">G</span> Grid/Focus</span>
          </>
        ) : (
          <>
            <span><span className="kbd">A</span> Approve</span>
            <span><span className="kbd">E</span> Edit+Note</span>
            <span><span className="kbd">R</span> Replace</span>
            <span><span className="kbd">N</span> Note</span>
          </>
        )}
      </div>
    </div>
  );

  const promoteFeedbackBanner = promoteFeedback ? (
    <div
      data-testid="asset-promote-feedback"
      style={{
        padding: '8px 14px',
        fontSize: 12,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        flexShrink: 0,
        background:
          promoteFeedback.kind === 'approved' ? 'var(--status-approved-soft)' : 'var(--accent-soft)',
        borderBottom: `1px solid ${
          promoteFeedback.kind === 'approved' ? 'var(--status-approved-border)' : 'var(--accent-border)'
        }`,
        color: promoteFeedback.kind === 'approved' ? 'var(--status-approved)' : 'var(--accent-text)',
      }}
    >
      <span>{promoteFeedback.text}</span>
      <button
        type="button"
        className="ghost"
        onClick={() => setPromoteFeedback(null)}
        style={{ padding: '2px 6px', fontSize: 11 }}
      >
        Dismiss
      </button>
    </div>
  ) : null;

  const centerStage = !selected ? (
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
  ) : selectedCandidates ? (
    <AssetOptionsStage
      item={selected}
      candidates={selectedCandidates}
      viewMode={optionsViewMode}
      onViewModeChange={setOptionsViewMode}
      activeIndex={clampedOptionIdx}
      onSelectIndex={(idx) => setActiveOptionIdx(idx)}
      backdrop={backdrop}
      onBackdropChange={setBackdrop}
      zoom={zoom}
      onZoomChange={setZoom}
      tilePreview={tilePreview}
      onToggleTilePreview={() => setTilePreview((v) => !v)}
      onOpenLightbox={(url, title) => {
        setLightboxOverride({ url, title });
        setLightboxOpen(true);
      }}
      promoting={promoting}
      onPromoteOption={(cand, approve) => void handlePromoteOption(cand, approve)}
      onCandidateContextMenu={(e, cand) =>
        ctxMenu.openMenu(
          e,
          [
            {
              id: 'promote-approve',
              label: 'Use Option & Approve',
              onSelect: () => void handlePromoteOption(cand, true),
            },
            {
              id: 'promote-keep',
              label: 'Promote (Keep in Review)',
              onSelect: () => void handlePromoteOption(cand, false),
            },
            {
              id: 'select-winner',
              label: 'Mark as Winner ★',
              checked: selected.winner_candidate === cand.rel,
              separatorBefore: true,
              onSelect: () => ledgerApi.setAssetVerdict({ key: selected.key, winner_candidate: cand.rel }),
            },
            {
              id: 'copy-cand',
              label: 'Copy Staging Path',
              separatorBefore: true,
              onSelect: () => void copyClipboardText(`assets/_staging/${cand.rel}`),
            },
          ],
          cand.label
        )
      }
      renderAudioFocus={(slot, rel, label) => (
        <AudioPlayerStage
          item={selected}
          overrideSlot={slot}
          overrideRel={rel}
          overrideTitle={label}
          onDecodedAudioMeta={(meta) =>
            setDecodedAudioByKey((prev) => ({ ...prev, [selected.key]: meta }))
          }
        />
      )}
      onModelStats={(st) => setLiveModelStatsByKey((prev) => ({ ...prev, [selected.key]: st }))}
    />
  ) : selected.modality === 'audio' ? (
    <AudioPlayerStage
      item={selected}
      onDecodedAudioMeta={(meta) =>
        setDecodedAudioByKey((prev) => ({ ...prev, [selected.key]: meta }))
      }
    />
  ) : selected.modality === 'model' ? (
    <div style={{ padding: 20, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 14, flex: 1, minHeight: 0, height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', flexShrink: 0 }}>
        <strong style={{ fontSize: 15 }}>{selected.key}</strong>
        <div className="mono" style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
          Triangles: {String(selected.meta?.triangles ?? liveModelStatsByKey[selected.key]?.triangles ?? '—')} • Nodes:{' '}
          {String(selected.meta?.nodes ?? liveModelStatsByKey[selected.key]?.nodes ?? '—')}
          {selected.meta?.has_bbmodel ? ' • .bbmodel source: Present' : ''}
        </div>
      </div>
      {/\.(glb|gltf|fbx|obj)$/i.test(selected.rel) ? (
        <React.Suspense
          fallback={
            <div style={{ flex: 1, minHeight: 320, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
              Loading 3D viewer…
            </div>
          }
        >
          <Model3DPreview
            url={`/api/files/${encodeURIComponent(selected.slot)}/${selected.rel
              .split('/')
              .map(encodeURIComponent)
              .join('/')}?t=${encodeURIComponent(selected.sha256 || '')}`}
            ext={selected.rel.split('.').pop()?.toLowerCase()}
            label={selected.rel}
            onStats={(st) => setLiveModelStatsByKey((prev) => ({ ...prev, [selected.key]: st }))}
          />
        </React.Suspense>
      ) : (
        <div
          style={{
            padding: 20,
            borderRadius: 'var(--radius-md)',
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 13 }}>3D Model Asset ({selected.rel.split('.').pop()?.toUpperCase() || '3D'})</strong>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Interactive in-browser 3D orbit preview supports <span className="mono">.glb</span>,{' '}
            <span className="mono">.gltf</span>, <span className="mono">.fbx</span>, and{' '}
            <span className="mono">.obj</span> meshes. Other 3D formats are tracked here for review verdicts,
            SHA-256 change detection, and <span className="mono">CREDITS.md</span> provenance.
          </div>
        </div>
      )}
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
            </>
          }
          toolbarExtra={
            <PopoverMenu label="Slot Preview" align="right" width={200}>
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

  const replaceFeedbackBanner = replaceBanner ? (
    <div
      data-testid="asset-replace-feedback"
      style={{
        padding: '8px 14px',
        fontSize: 12,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        flexWrap: 'wrap',
        flexShrink: 0,
        background:
          replaceBanner.kind === 'error'
            ? 'var(--status-redo-soft)'
            : replaceBanner.kind === 'undone'
              ? 'var(--surface-tint)'
              : 'var(--status-approved-soft)',
        borderBottom: `1px solid ${
          replaceBanner.kind === 'error'
            ? 'var(--status-redo-border)'
            : replaceBanner.kind === 'undone'
              ? 'var(--border-subtle)'
              : 'var(--status-approved-border)'
        }`,
        color:
          replaceBanner.kind === 'error'
            ? 'var(--status-redo)'
            : replaceBanner.kind === 'undone'
              ? 'var(--text-secondary)'
              : 'var(--status-approved)',
      }}
    >
      <span style={{ flex: 1, minWidth: 200 }}>{replaceBanner.text}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {replaceBanner.kind === 'success' && replaceBanner.suggestedIntegrationPrompt && !replaceBanner.integrationQueued && (
          <button
            type="button"
            data-testid="asset-replace-queue-check-btn"
            className="ghost"
            onClick={() => void handleQueueOptionalIntegrationCheck()}
            style={{ padding: '2px 8px', fontSize: 11 }}
          >
            Queue integration check
          </button>
        )}
        {replaceBanner.kind === 'success' && (
          <button
            type="button"
            data-testid="asset-replace-undo-btn"
            className="ghost"
            disabled={undoingReplace}
            onClick={() => void handleUndoReplace(replaceBanner.backupId)}
            style={{ padding: '2px 8px', fontSize: 11, fontWeight: 600 }}
          >
            {undoingReplace ? 'Undoing…' : 'Undo'}
          </button>
        )}
        {replaceBanner.kind === 'error' && replaceBanner.mismatchFile && (
          <button
            type="button"
            data-testid="asset-replace-import-new-btn"
            className="ghost"
            onClick={() => {
              const file = replaceBanner.mismatchFile;
              setReplaceBanner(null);
              if (file) void uploadFiles([file]);
            }}
            style={{ padding: '2px 8px', fontSize: 11, fontWeight: 600 }}
          >
            Import as New File
          </button>
        )}
        <button
          type="button"
          className="ghost"
          onClick={() => setReplaceBanner(null)}
          style={{ padding: '2px 6px', fontSize: 11 }}
        >
          Dismiss
        </button>
      </div>
    </div>
  ) : null;

  const selectedUnityReplaceBlock = getUnityReplaceBlockReason(config.engine, selected);

  const centerPane = (
    <div
      data-testid="assets-center-stage"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        position: 'relative',
      }}
      onDragOver={(e) => {
        if (selected && !selectedUnityReplaceBlock && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOverReplace(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOverReplace(false);
      }}
      onDrop={(e) => {
        if (!selected || selectedUnityReplaceBlock) return;
        e.preventDefault();
        setDragOverReplace(false);
        const file = e.dataTransfer.files?.[0];
        if (file) {
          void handleReplaceFile(selected, file);
        }
      }}
    >
      {dragOverReplace && selected && (
        <div
          style={{
            position: 'absolute',
            inset: 8,
            zIndex: 25,
            borderRadius: 'var(--radius-md)',
            background: 'rgba(20, 19, 18, 0.88)',
            border: '2px dashed var(--accent)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            pointerEvents: 'none',
            color: '#f4c430',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          <div>Drop file to replace {selected.rel} in place</div>
          <div style={{ fontSize: 11.5, fontWeight: 400, color: '#e6dfd3' }}>
            Replaces target directly without calling an LLM · Undo backup saved automatically
          </div>
        </div>
      )}
      {replaceFeedbackBanner}
      {promoteFeedbackBanner}
      <div style={{ flex: 1, minHeight: 0 }}>{centerStage}</div>
    </div>
  );

  const selectedProv = selected ? pipelineApi.provenance.assets[selected.rel] : undefined;

  const proposedTimeLabel = selected?.proposal?.proposed_at
    ? new Date(selected.proposal.proposed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  const proposalPanel =
    selected && selectedCandidates ? (
      <div
        data-testid="asset-proposal-panel"
        style={{
          padding: 12,
          borderRadius: 'var(--radius-md)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
          boxShadow: 'var(--shadow-card)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span className="section-heading" style={{ color: 'var(--text-primary)' }}>
            Proposed options ({selectedCandidates.length})
          </span>
          {proposedTimeLabel && (
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              {proposedTimeLabel}
            </span>
          )}
        </div>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          {selected.proposal?.summary ||
            `Found ${selectedCandidates.length} staged candidate${selectedCandidates.length === 1 ? '' : 's'} in assets/_staging/. Compare them on stage and pick one to promote.`}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {activeCandidate ? (
            <>
              <button
                type="button"
                data-testid="proposal-use-approve-btn"
                className="btn-approve"
                disabled={promoting}
                onClick={() => void handlePromoteOption(activeCandidate, true)}
                style={{ width: '100%', justifyContent: 'center', padding: '7px 10px', fontSize: 12 }}
              >
                {promoting ? 'Promoting…' : `Use Option ${clampedOptionIdx + 1} & Approve`}
              </button>
              <button
                type="button"
                data-testid="proposal-promote-review-btn"
                disabled={promoting}
                onClick={() => void handlePromoteOption(activeCandidate, false)}
                style={{ width: '100%', justifyContent: 'center', padding: '6px 10px', fontSize: 11.5 }}
              >
                Promote Option {clampedOptionIdx + 1} (Keep in Review)
              </button>
            </>
          ) : (
            <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
              Select an option (1–{selectedCandidates.length}) to promote it, or keep the current file.
            </div>
          )}
          <button
            type="button"
            data-testid="proposal-request-another-round-btn"
            className="ghost"
            onClick={handleRequestAnotherRound}
            style={{
              width: '100%',
              justifyContent: 'center',
              padding: '5px 8px',
              fontSize: 11.5,
              color: 'var(--accent-text)',
            }}
          >
            None of these — Request another round
          </button>
        </div>
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 11.5,
            color: 'var(--text-tertiary)',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            data-testid="proposal-cleanup-checkbox"
            checked={cleanupUnchosen}
            onChange={(e) => setCleanupUnchosen(e.target.checked)}
          />
          Clean up staging copies after promote
        </label>
      </div>
    ) : null;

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
      group={selected.group}
      availableGroups={availableGroups}
      onGroupChange={(group) => void ledgerApi.setAssetVerdict({ key: selected.key, group })}
      previousNotes={selected.previous_notes}
      replies={selected.replies}
      onDeleteReply={(rep) =>
        void ledgerApi.deleteInboxItemReply(
          {
            uid: `assets:${selected.key}`,
            bucket: selected.status === 're-review' ? 're-verify' : 'agent',
            section: 'assets',
            tabId: 'assets',
            sectionLabel: 'Assets',
            key: selected.key,
            title: selected.rel || selected.key,
            status: selected.status,
            note: selected.note || '',
            tags: selected.tags || [],
          },
          rep.id
        )
      }
      agentFix={(ledgerApi.ledger.assets?.[selected.key]?.agent_fix as import('../shared/types.ts').AgentFixMetadata | undefined)}
      hideAgentFixBanner={Boolean(selectedCandidates)}
      topSlot={proposalPanel}
      notePlaceholder={
        selectedCandidates
          ? 'Want a hybrid? Reference Option 1, Option 2, etc. in your note.'
          : undefined
      }
      noteInputRef={noteInputRef}
      onNoteSubmitAndAdvance={() => stepSelection(1)}
      onChange={(patch) => void ledgerApi.setAssetVerdict({ key: selected.key, ...patch })}
      extra={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="asset-replace-btn"
              className="ghost"
              disabled={replacing || Boolean(selectedUnityReplaceBlock)}
              onClick={() => triggerReplacePicker(selected)}
              title={
                selectedUnityReplaceBlock ||
                `Replace ${selected.rel} in place with a local file (no LLM required)`
              }
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              {replacing ? 'Replacing…' : 'Replace File…'}
            </button>
            {!selected.is_new_proposal && (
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
            )}
          </div>
          {selectedUnityReplaceBlock && (
            <div
              data-testid="asset-unity-replace-hint"
              style={{
                fontSize: 11,
                lineHeight: 1.4,
                color: 'var(--text-muted)',
                background: 'var(--surface-tint)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                padding: '6px 8px',
              }}
            >
              {selectedUnityReplaceBlock}
            </div>
          )}
          <Disclosure title="Technical Details">
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div>Target: {selected.key}</div>
              {selected.group && <div>Group: {selected.group}</div>}
              {selected.mtimeMs > 0 && (
                <div>Modified: {new Date(selected.mtimeMs).toLocaleString()}</div>
              )}
              <div>Git: {selected.git_changed ? selected.git_status || 'changed' : 'clean'}</div>
              {selected.sha256 && <div>Hash: {selected.sha256.slice(0, 12)}</div>}
              {activeCandidate && <div>Staged: assets/_staging/{activeCandidate.rel}</div>}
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
        title={lightboxOverride?.title || selected?.key || ''}
        imageUrl={lightboxOverride?.url || assetImageUrl}
        tilePreview={tilePreview}
        onToggleTilePreview={() => setTilePreview((v) => !v)}
        backdrop={backdrop}
        onBackdropChange={setBackdrop}
        onClose={() => {
          setLightboxOpen(false);
          setLightboxOverride(null);
        }}
      />
      <ContextMenu {...ctxMenu.menuProps} />
      {replaceConfirm && (
        <div
          data-testid="asset-replace-confirm-dialog"
          onClick={() => !replacing && setReplaceConfirm(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !replacing) {
              e.preventDefault();
              setReplaceConfirm(null);
            }
          }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 110,
            background: 'var(--backdrop-scrim)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 480,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow-modal)',
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <strong style={{ fontSize: 14 }}>Confirm Asset Replacement</strong>
              <button
                type="button"
                className="ghost"
                disabled={replacing}
                onClick={() => setReplaceConfirm(null)}
                style={{ padding: '2px 6px', fontSize: 12 }}
              >
                ✕
              </button>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Replacing <span className="mono">{replaceConfirm.confirmation.repoRel}</span> with{' '}
              <span className="mono">{replaceConfirm.fileName}</span> may affect existing in-game bindings:
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {replaceConfirm.confirmation.warnings.map((w) => (
                <div
                  key={w.code}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: w.severity === 'high' ? 'var(--status-redo-soft)' : 'var(--accent-soft)',
                    border: `1px solid ${w.severity === 'high' ? 'var(--status-redo-border)' : 'var(--accent-border)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                    <span
                      style={{
                        fontSize: 10.5,
                        padding: '1px 5px',
                        borderRadius: 4,
                        background: w.severity === 'high' ? 'var(--status-redo)' : 'var(--accent)',
                        color: w.severity === 'high' ? '#fff' : '#141312',
                        fontWeight: 700,
                      }}
                    >
                      {w.severity === 'high' ? 'High risk' : 'Heads up'}
                    </span>
                    <span style={{ color: w.severity === 'high' ? 'var(--status-redo)' : 'var(--accent-text)' }}>
                      {w.title}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    {w.detail}
                  </div>
                </div>
              ))}
            </div>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: 12,
                color: 'var(--text-primary)',
                cursor: 'pointer',
                padding: '6px 8px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface-tint)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <input
                type="checkbox"
                data-testid="asset-replace-queue-integration-checkbox"
                checked={replaceConfirm.queueIntegration}
                onChange={(e) =>
                  setReplaceConfirm((prev) =>
                    prev ? { ...prev, queueIntegration: e.target.checked } : prev
                  )
                }
                style={{ marginTop: 2 }}
              />
              <span>
                <strong>Queue Integration Check for agent</strong>{' '}
                <span style={{ color: 'var(--text-secondary)' }}>
                  — keeps this asset <em>Approved</em> (do not overwrite) while asking the coding agent to verify
                  code/data bindings, slicing, animations, and colliders.
                </span>
              </span>
            </label>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              A local backup is saved automatically so you can Undo immediately after replacing.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="ghost"
                disabled={replacing}
                onClick={() => setReplaceConfirm(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="asset-replace-confirm-btn"
                className={
                  replaceConfirm.confirmation.warnings.some((w) => w.severity === 'high')
                    ? 'btn-danger'
                    : 'primary'
                }
                disabled={replacing}
                onClick={() => void handleConfirmDestructiveReplace()}
              >
                {replacing ? 'Replacing…' : 'Replace Anyway'}
              </button>
            </div>
          </div>
        </div>
      )}
      {groupDialog && (
        <div
          data-testid="assets-group-modal"
          onClick={() => setGroupDialog(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100,
            background: 'var(--backdrop-scrim)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 360,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow-modal)',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 13.5 }}>
                {groupDialog.mode === 'rename'
                  ? `Rename Group "${groupDialog.fromGroup}"`
                  : groupDialog.keys.length > 1
                    ? `Group ${groupDialog.keys.length} Selected Assets`
                    : 'Assign Asset Group'}
              </strong>
              <button
                type="button"
                className="ghost"
                onClick={() => setGroupDialog(null)}
                style={{ padding: '2px 6px', fontSize: 12 }}
              >
                ✕
              </button>
            </div>
            <input
              type="text"
              data-testid="assets-group-modal-input"
              autoFocus
              value={groupDialogInput}
              onChange={(e) => setGroupDialogInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const nextName = groupDialogInput.trim();
                  if (!nextName) return;
                  if (groupDialog.mode === 'rename') {
                    void ledgerApi.manageAssetGroups({
                      action: 'rename',
                      fromGroup: groupDialog.fromGroup,
                      toGroup: nextName,
                    });
                  } else {
                    void ledgerApi
                      .manageAssetGroups({ action: 'assign', keys: groupDialog.keys, group: nextName })
                      .then(() => {
                        setCheckedKeys(new Set());
                        setSelectMode(false);
                      });
                  }
                  setGroupDialog(null);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setGroupDialog(null);
                }
              }}
              placeholder="e.g. GunSFX, Character Models, Enemies"
              style={{ width: '100%' }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="ghost" onClick={() => setGroupDialog(null)}>
                Cancel
              </button>
              <button
                type="button"
                data-testid="assets-group-modal-save"
                className="primary"
                disabled={!groupDialogInput.trim()}
                onClick={() => {
                  const nextName = groupDialogInput.trim();
                  if (!nextName) return;
                  if (groupDialog.mode === 'rename') {
                    void ledgerApi.manageAssetGroups({
                      action: 'rename',
                      fromGroup: groupDialog.fromGroup,
                      toGroup: nextName,
                    });
                  } else {
                    void ledgerApi
                      .manageAssetGroups({ action: 'assign', keys: groupDialog.keys, group: nextName })
                      .then(() => {
                        setCheckedKeys(new Set());
                        setSelectMode(false);
                      });
                  }
                  setGroupDialog(null);
                }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
