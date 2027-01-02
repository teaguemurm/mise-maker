import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentFixBanner } from '../design/AgentFixBanner.tsx';
import type { StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import {
  FeedbackIntentBadge,
  FeedbackIntentToggle,
} from '../design/FeedbackIntentToggle.tsx';
import { Lightbox } from '../design/Lightbox.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import { ReviewReplyThread } from '../design/ReviewReplyComponents.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { subscribeSse } from '../design/sseHub.ts';
import { useHotkeys } from '../design/useHotkeys.ts';
import { pickDirectoryOnDisk } from '../design/useProjects.ts';
import { appendTranscript } from '../design/useVoiceDictation.ts';
import { VoiceInputButton } from '../design/VoiceInputButton.tsx';
import {
  computeShapeCropRect,
  extract2DCameraMeta,
  extract3DCameraPos,
  formatAnnotationShapeLabel,
  projectCaptureAnnotationContext,
  renderAnnotatedCropPng,
  renderAnnotatedOverviewPng,
} from '../shared/captureGeometry.ts';
import { formatCaptureStatus } from '../shared/reviewLabels.ts';
import { countOpenCaptureIssues, hasWholeCaptureTask } from '../shared/reviewQueue.ts';
import type {
  AgentFixMetadata,
  CaptureAnnotation,
  CaptureAnnotationShape,
  CaptureCropRect,
  CaptureGalleryItem,
  CaptureMeta,
  CaptureReviewEntry,
  CaptureSessionSummary,
  CaptureViewpoint,
  CaptureWatchStatus,
  ReviewStatus,
} from '../shared/types.ts';
import { CaptureCompareStage, type CompareMode } from './CaptureCompareStage.tsx';
import {
  type ActiveShapeDraft,
  CaptureMarkupOverlay,
  type RulerLineState,
  type StageTool,
} from './CaptureMarkupOverlay.tsx';
import type { StudioTabContext } from './registry.ts';

const CATEGORIES = [
  { value: 'visual', label: 'Visual / Art' },
  { value: 'collision', label: 'Collision / Physics' },
  { value: 'lighting', label: 'Lighting / Shader' },
  { value: 'animation', label: 'Animation' },
  { value: 'ui', label: 'UI / HUD' },
  { value: 'layout', label: 'Level Layout' },
  { value: 'gameplay', label: 'Gameplay / Feel' },
  { value: 'other', label: 'Other' },
];

function stripCaptureExt(nameOrRel: string): string {
  return nameOrRel.replace(/\.[^.]+$/, '');
}

function captureFileUrl(rel: string, cacheBust?: string | number): string {
  const encoded = rel.split('/').map(encodeURIComponent).join('/');
  return cacheBust !== undefined ? `/api/files/capture/${encoded}?t=${cacheBust}` : `/api/files/capture/${encoded}`;
}

type FilterMode = 'all' | 're-review' | 'unreviewed' | 'open' | 'approved';
type MediaFilterMode = 'all' | 'image' | 'video';

function deriveEffectiveCaptureStatus(cap: CaptureGalleryItem): ReviewStatus {
  if (cap.review.status === 're-review') return 're-review';
  const openAnns = (cap.review.annotations || []).filter((a) => a.status === 'open');
  if (openAnns.some((a) => Boolean(a.agent_fix?.summary))) return 're-review';
  if (hasWholeCaptureTask(cap.review) || openAnns.length > 0 || cap.review.status === 'redo') {
    return 'edit';
  }
  if (cap.review.status === 'approved') return 'approved';
  return 'unreviewed';
}

const NEUTRAL_TOGGLE_ACTIVE_STYLE: React.CSSProperties = {
  background: 'var(--bg-elevated)',
  borderColor: 'var(--border-strong)',
  color: 'var(--text-primary)',
  fontWeight: 600,
};

const PanToolIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 2v12M2 8h12" />
    <path d="M6 4l2-2 2 2M6 12l2 2 2-2M4 6l-2 2 2 2M12 6l2 2-2 2" />
  </svg>
);
type DragAction =
  | { kind: 'shape'; tool: 'rect' | 'ellipse' | 'arrow' | 'freehand'; startX: number; startY: number; curX: number; curY: number; points: Array<[number, number]> }
  | { kind: 'ruler'; startX: number; startY: number; curX: number; curY: number }
  | { kind: 'move'; annId: string; startX: number; startY: number; orig: CaptureCropRect }
  | {
      kind: 'resize';
      annId: string;
      handle: 'nw' | 'ne' | 'sw' | 'se';
      startX: number;
      startY: number;
      orig: CaptureCropRect;
    };

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function formatKeyCodeLabel(code: string): string {
  const map: Record<string, string> = {
    Backslash: '\\',
    Backquote: '`',
    Slash: '/',
    BracketLeft: '[',
    BracketRight: ']',
    Minus: '-',
    Equal: '=',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Space: 'Space',
  };
  if (map[code]) return map[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
}

function formatTimeAgo(ms: number): string {
  if (!ms) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(ms).toLocaleDateString();
}

function formatTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.00';
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  const whole = Math.floor(rem);
  const hundredths = Math.floor((rem - whole) * 100);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

function extractPlayerPosLabel(player: CaptureMeta['player'] | null | undefined): string | null {
  if (!player) return null;
  if (Array.isArray(player.world_pos) && player.world_pos.length >= 3) {
    return `(${player.world_pos.map((n) => Number(n).toFixed(1)).join(', ')})`;
  }
  if (typeof player.x === 'number' && typeof player.y === 'number') {
    if (typeof player.z === 'number') {
      return `(${player.x.toFixed(1)}, ${player.y.toFixed(1)}, ${player.z.toFixed(1)})`;
    }
    return `(${Math.round(player.x)}, ${Math.round(player.y)})`;
  }
  return null;
}

function formatMetaExtraValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function parseCaptureNavKey(rawKey: string): {
  rel: string;
  annotationId: string | null;
  compareMode: Exclude<CompareMode, 'off'> | null;
} {
  let working = rawKey;
  let compareMode: Exclude<CompareMode, 'off'> | null = null;
  const cmpIdx = working.indexOf('::compare::');
  if (cmpIdx >= 0) {
    const rawMode = working.slice(cmpIdx + '::compare::'.length).trim();
    if (rawMode === 'diff' || rawMode === 'swipe' || rawMode === 'side-by-side' || rawMode === 'blink') {
      compareMode = rawMode;
    }
    working = working.slice(0, cmpIdx);
  }
  const idx = working.indexOf('::ann::');
  const rawRel = (idx >= 0 ? working.slice(0, idx) : working)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/^docs\/captures\//, '')
    .replace(/^captures\//, '');
  const annotationId = idx >= 0 ? working.slice(idx + '::ann::'.length).trim() || null : null;
  return { rel: rawRel, annotationId, compareMode };
}

function matchCaptureTarget(list: CaptureGalleryItem[], rawKey: string): CaptureGalleryItem | undefined {
  const { rel } = parseCaptureNavKey(rawKey);
  if (!rel) return undefined;
  const base = rel.split('/').pop() || rel;
  const stem = stripCaptureExt(base);
  return (
    list.find((c) => c.rel === rel || c.rel === rawKey) ||
    list.find((c) => c.name === rel || c.name === stem || c.rel.endsWith(`/${base}`))
  );
}

export const CapturesTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  updateCaptureConfig,
  navigationTarget,
}) => {
  const [captures, setCaptures] = useState<CaptureGalleryItem[]>([]);
  const [sessions, setSessions] = useState<CaptureSessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<string>('');
  const [archivedSessionCount, setArchivedSessionCount] = useState<number>(0);
  const [showArchived, setShowArchived] = useState<boolean>(() =>
    Boolean(
      navigationTarget?.tabId === 'captures' &&
        navigationTarget.key &&
        parseCaptureNavKey(navigationTarget.key).rel.startsWith('_archive/')
    )
  );
  const [collapsedSessions, setCollapsedSessions] = useState<Set<string>>(new Set());
  const ctxMenu = useContextMenu();
  const [loading, setLoading] = useState(true);
  const [selectedRel, setSelectedRel] = useState<string>('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [mediaFilter, setMediaFilter] = useState<MediaFilterMode>('all');
  const [search, setSearch] = useState('');
  const lastHandledNavNonceRef = useRef<number>(-1);
  const pendingNavAnnRef = useRef<{ rel: string; annId: string } | null>(null);
  const pendingNavCompareRef = useRef<{ rel: string; mode: Exclude<CompareMode, 'off'> } | null>(null);
  const navigationTargetRef = useRef(navigationTarget);
  navigationTargetRef.current = navigationTarget;
  const captureRowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const [tool, setTool] = useState<StageTool>('rect');
  const [showBoxes, setShowBoxes] = useState(true);
  const [showOnImageText, setShowOnImageText] = useState(true);
  const [commentOnDraw, setCommentOnDraw] = useState(true);
  const [inlineEditAnnId, setInlineEditAnnId] = useState<string | null>(null);
  const [rulerLine, setRulerLine] = useState<RulerLineState | null>(null);
  const [inspectReadout, setInspectReadout] = useState<{ text: string; insertValue: string; swatch?: string } | null>(null);
  const [pixelCrisp, setPixelCrisp] = useState(true);
  const [zoom, setZoom] = useState<number>(1);
  const [fitMode, setFitMode] = useState(true);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxBackdrop, setLightboxBackdrop] = useState<StageBackdrop>('dark');
  const [naturalSize, setNaturalSize] = useState({ w: 0, h: 0 });
  const [stageSize, setStageSize] = useState({ w: 800, h: 520 });
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [hoveredAnnId, setHoveredAnnId] = useState<string | null>(null);
  const [dragAction, setDragAction] = useState<DragAction | null>(null);
  const [liveCropOverride, setLiveCropOverride] = useState<{
    annId: string;
    crop: CaptureCropRect;
  } | null>(null);
  const [cropVersion, setCropVersion] = useState(1);
  const [snapping, setSnapping] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [statusBannerUndo, setStatusBannerUndo] = useState<(() => Promise<void>) | null>(null);
  const statusBannerTimerRef = useRef<number | null>(null);
  const [confirmDeleteRel, setConfirmDeleteRel] = useState<string | null>(null);
  const [recordingHotkey, setRecordingHotkey] = useState<'silent' | 'pause' | null>(null);
  const [compareMode, setCompareMode] = useState<CompareMode>('off');
  const [compareAfterRel, setCompareAfterRel] = useState<string>('');
  const [compareSwapped, setCompareSwapped] = useState(false);
  const [swipePct, setSwipePct] = useState<number>(50);
  const [diffThreshold, setDiffThreshold] = useState<number>(24);
  const [blinkShowAfter, setBlinkShowAfter] = useState<boolean>(true);
  const [onionOpacity, setOnionOpacity] = useState<number>(50);
  const [selectMode, setSelectMode] = useState<boolean>(false);
  const [selectedRels, setSelectedRels] = useState<Set<string>>(new Set());
  const lastClickedRelRef = useRef<string | null>(null);
  const [viewpoints, setViewpoints] = useState<CaptureViewpoint[]>([]);
  const [snappingViewpoints, setSnappingViewpoints] = useState<boolean>(false);
  const refInputRef = useRef<HTMLInputElement | null>(null);
  const pendingRefAnnIdRef = useRef<string | null>(null);
  const [recapturing, setRecapturing] = useState(false);
  const [reproCopied, setReproCopied] = useState(false);
  const [metaCopied, setMetaCopied] = useState(false);
  const [scaffoldingUnityBridge, setScaffoldingUnityBridge] = useState(false);
  const [unityScaffoldMsg, setUnityScaffoldMsg] = useState<string | null>(null);
  const [watchStatus, setWatchStatus] = useState<CaptureWatchStatus | null>(null);
  const [watchDirDraft, setWatchDirDraft] = useState<string>(config.capture?.watchDir || '');
  const [savingWatchDir, setSavingWatchDir] = useState(false);
  const [pickingWatchDir, setPickingWatchDir] = useState(false);
  const [importingExistingWatch, setImportingExistingWatch] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [dragOverMedia, setDragOverMedia] = useState(false);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoTime, setVideoTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoRate, setVideoRate] = useState(1);

  // Local editable drafts for smooth typing
  const [wholeNoteDraft, setWholeNoteDraft] = useState('');
  const [annNoteDrafts, setAnnNoteDrafts] = useState<Record<string, string>>({});
  const [wholeUndo, setWholeUndo] = useState<{
    rel: string;
    archivedRel?: string;
    label: string;
    snapshot: CaptureReviewEntry;
  } | null>(null);
  const [annUndo, setAnnUndo] = useState<
    Record<string, { rel: string; archivedRel?: string; label: string; snapshot: CaptureAnnotation }>
  >({});

  const searchRef = useRef<HTMLInputElement | null>(null);
  const wholeNoteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgFrameRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const annInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const annNoteDraftsRef = useRef<Record<string, string>>({});
  const noteSaveTimersRef = useRef<Record<string, number>>({});
  const pendingAnnSavesRef = useRef<Record<string, () => void>>({});
  const wholeNoteSaveTimerRef = useRef<number | null>(null);
  const pendingWholeNoteSaveRef = useRef<(() => void) | null>(null);
  const panDragRef = useRef<{ active: boolean; sx: number; sy: number; px: number; py: number }>({
    active: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
  });
  const knownRelsRef = useRef<Set<string>>(new Set());
  const autoFocusRef = useRef<boolean>(config.capture?.autoFocusNew ?? true);
  const recapturingRef = useRef<boolean>(false);
  const suppressAutoFocusUntilRef = useRef<number>(0);

  useEffect(() => {
    autoFocusRef.current = config.capture?.autoFocusNew ?? true;
  }, [config.capture?.autoFocusNew]);

  useEffect(() => {
    setWatchDirDraft(config.capture?.watchDir || '');
  }, [config.capture?.watchDir]);

  const refreshWatchStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/captures/watch-status');
      if (!resp.ok) return;
      const data = (await resp.json()) as CaptureWatchStatus;
      setWatchStatus(data);
    } catch {
      // ignore offline sidecar
    }
  }, []);

  const refreshViewpoints = useCallback(async () => {
    try {
      const resp = await fetch('/api/captures/viewpoints');
      if (!resp.ok) return;
      const data = (await resp.json()) as { viewpoints?: CaptureViewpoint[] };
      setViewpoints(data.viewpoints || []);
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    void refreshWatchStatus();
    void refreshViewpoints();
  }, [refreshWatchStatus, refreshViewpoints, config.project, config.capture?.watchDir]);

  const showBanner = useCallback((msg: string, undoFn?: () => Promise<void>) => {
    if (statusBannerTimerRef.current !== null) {
      window.clearTimeout(statusBannerTimerRef.current);
      statusBannerTimerRef.current = null;
    }
    setStatusBanner(msg);
    setStatusBannerUndo(() => undoFn || null);
    statusBannerTimerRef.current = window.setTimeout(
      () => {
        statusBannerTimerRef.current = null;
        setStatusBanner((prev) => (prev === msg ? null : prev));
        setStatusBannerUndo(null);
      },
      undoFn ? 7000 : 2600
    );
  }, []);

  const fetchAbortRef = useRef<AbortController | null>(null);
  const fetchSeqRef = useRef(0);

  const fetchCaptures = useCallback(
    async (preferRel?: string, fromLiveEvent = false) => {
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      const seq = ++fetchSeqRef.current;
      try {
        const resp = await fetch(`/api/captures${showArchived ? '?includeArchived=1' : ''}`, {
          signal: controller.signal,
        });
        if (!resp.ok || seq !== fetchSeqRef.current || controller.signal.aborted) return;
        const data = (await resp.json()) as {
          captures: CaptureGalleryItem[];
          sessions?: CaptureSessionSummary[];
          activeSession?: string;
          archivedSessionCount?: number;
        };
        if (seq !== fetchSeqRef.current || controller.signal.aborted) return;
        const list = data.captures || [];
        const prevKnown = knownRelsRef.current;
        const hadKnown = prevKnown.size > 0;
        const brandNew = hadKnown ? list.find((c) => !prevKnown.has(c.rel)) : undefined;
        knownRelsRef.current = new Set(list.map((c) => c.rel));

        const nav = navigationTargetRef.current;
        const navMatch =
          nav &&
          nav.tabId === 'captures' &&
          nav.key &&
          nav.nonce !== lastHandledNavNonceRef.current
            ? matchCaptureTarget(list, nav.key)
            : undefined;

        setCaptures(list);
        setSessions(data.sessions || []);
        if (typeof data.activeSession === 'string') setActiveSession(data.activeSession);
        if (typeof data.archivedSessionCount === 'number') setArchivedSessionCount(data.archivedSessionCount);
        setSelectedRel((cur) => {
          if (preferRel && list.some((c) => c.rel === preferRel)) return preferRel;
          if (navMatch) return navMatch.rel;
          if (fromLiveEvent && autoFocusRef.current && brandNew) {
            showBanner(`New capture: ${brandNew.name}`);
            return brandNew.rel;
          }
          if (cur && list.some((c) => c.rel === cur)) return cur;
          return list[0]?.rel || '';
        });
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        showBanner('Could not refresh captures');
      } finally {
        if (seq === fetchSeqRef.current) setLoading(false);
      }
    },
    [showBanner, showArchived]
  );

  const handleSaveWatchDir = useCallback(
    async (nextDir: string) => {
      setSavingWatchDir(true);
      try {
        const cleaned = nextDir.trim();
        await updateCaptureConfig({ watchDir: cleaned });
        setWatchDirDraft(cleaned);
        await refreshWatchStatus();
        showBanner(cleaned ? 'Watching clips folder' : 'Stopped watching clips folder');
      } catch (err) {
        showBanner(`Watch folder update failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setSavingWatchDir(false);
      }
    },
    [updateCaptureConfig, refreshWatchStatus, showBanner]
  );

  const handlePickWatchFolder = useCallback(async () => {
    setPickingWatchDir(true);
    try {
      const picked = await pickDirectoryOnDisk({
        prompt: 'Choose OBS / video recordings folder to auto-import into Mise Maker',
        defaultPath: watchDirDraft || undefined,
      });
      if (picked) {
        await handleSaveWatchDir(picked);
      }
    } catch (err) {
      showBanner(`Could not pick folder: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPickingWatchDir(false);
    }
  }, [watchDirDraft, handleSaveWatchDir, showBanner]);

  const handleImportExistingFromWatch = useCallback(
    async (limit = 1) => {
      setImportingExistingWatch(true);
      try {
        const resp = await fetch('/api/captures/watch-import-existing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit }),
        });
        if (!resp.ok) return;
        const data = (await resp.json()) as { imported?: string[]; watchStatus?: CaptureWatchStatus };
        if (data.watchStatus) setWatchStatus(data.watchStatus);
        const count = data.imported?.length || 0;
        if (count > 0) {
          showBanner(`Imported ${count} clip${count === 1 ? '' : 's'} from watched folder`);
          await fetchCaptures(data.imported![0]);
        } else {
          showBanner('No clips found to import');
        }
      } finally {
        setImportingExistingWatch(false);
      }
    },
    [fetchCaptures, showBanner]
  );

  const handleNewSession = useCallback(async () => {
    try {
      const resp = await fetch('/api/captures/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { activeSession?: string };
        if (data.activeSession) {
          setActiveSession(data.activeSession);
          showBanner(`Started session: ${data.activeSession}`);
        }
        await fetchCaptures();
      }
    } catch {
      // ignore
    }
  }, [fetchCaptures, showBanner]);

  const handleArchiveSession = useCallback(
    async (sessionId: string, archived: boolean) => {
      try {
        const resp = await fetch('/api/captures/session/archive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session: sessionId, archived }),
        });
        if (resp.ok) {
          showBanner(archived ? `Archived session ${sessionId}` : `Restored session ${sessionId}`);
          await ledgerApi.refresh();
          await fetchCaptures();
        }
      } catch {
        // ignore
      }
    },
    [fetchCaptures, ledgerApi, showBanner]
  );

  const applyCaptureArchiveResult = useCallback(
    async (
      rel: string,
      archived: boolean,
      nextRel: string | null,
      labelPrefix: string,
      undoFn?: () => Promise<void>
    ) => {
      if (!nextRel) return;
      showBanner(`${labelPrefix} ${rel.split('/').pop() || rel}`, undoFn);
      if (selectedRel === rel) {
        setSelectedRel(archived && !showArchived ? '' : nextRel);
      }
      await fetchCaptures();
    },
    [fetchCaptures, selectedRel, showArchived, showBanner]
  );

  const handleArchiveCapture = useCallback(
    async (rel: string, archived: boolean) => {
      try {
        const nextRel = await ledgerApi.archiveCapture(rel, archived);
        await applyCaptureArchiveResult(rel, archived, nextRel, archived ? 'Archived' : 'Restored');
      } catch (err) {
        if (err instanceof Error && err.message) {
          showBanner(err.message);
        }
      }
    },
    [applyCaptureArchiveResult, ledgerApi, showBanner]
  );

  // Initial load + shared SSE live feed + focus refresh
  useEffect(() => {
    void fetchCaptures();

    const unsub = subscribeSse(
      '/api/captures/events',
      (ev) => {
        try {
          const payload = JSON.parse(ev.data) as { type?: string; rel?: string };
          const suppressAutoFocus =
            recapturingRef.current || Date.now() < suppressAutoFocusUntilRef.current;
          void fetchCaptures(
            !suppressAutoFocus && payload.type === 'added_or_updated' && autoFocusRef.current
              ? payload.rel
              : undefined,
            !suppressAutoFocus
          );
        } catch {
          const suppressAutoFocus =
            recapturingRef.current || Date.now() < suppressAutoFocusUntilRef.current;
          void fetchCaptures(undefined, !suppressAutoFocus);
        }
      },
      'capture'
    );

    const onFocus = () => void fetchCaptures();
    window.addEventListener('focus', onFocus);
    return () => {
      unsub();
      window.removeEventListener('focus', onFocus);
    };
  }, [fetchCaptures]);

  // Measure center stage for accurate Fit zoom
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setStageSize({
          w: Math.max(200, entry.contentRect.width),
          h: Math.max(180, entry.contentRect.height),
        });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Join live capture list with freshest ledger reviews
  const mergedCaptures = useMemo(() => {
    return captures.map((c) => {
      const ledgerRev = ledgerApi.ledger.capture_reviews?.[c.rel];
      return {
        ...c,
        review: ledgerRev || c.review,
      };
    });
  }, [captures, ledgerApi.ledger.capture_reviews]);

  const toVerifyCaptureCount = useMemo(
    () => mergedCaptures.filter((c) => deriveEffectiveCaptureStatus(c) === 're-review').length,
    [mergedCaptures]
  );

  const filteredCaptures = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mergedCaptures.filter((c) => {
      const kind = c.mediaType === 'video' ? 'video' : 'image';
      if (mediaFilter !== 'all' && kind !== mediaFilter) return false;
      const effStatus = deriveEffectiveCaptureStatus(c);
      const openAnns = (c.review.annotations || []).filter((a) => a.status === 'open').length;
      if (filterMode === 're-review' && effStatus !== 're-review') return false;
      if (filterMode === 'unreviewed' && effStatus !== 'unreviewed') return false;
      if (
        filterMode === 'open' &&
        openAnns === 0 &&
        effStatus !== 'edit' &&
        effStatus !== 're-review'
      ) {
        return false;
      }
      if (filterMode === 'approved' && effStatus !== 'approved') return false;
      if (!q) return true;
      const hay = [
        c.rel,
        c.name,
        c.meta?.engine || '',
        c.meta?.scene || '',
        c.meta?.level_id || '',
        c.meta?.room_id || '',
        c.review.note || '',
        ...(c.review.annotations || []).map((a) => `${a.category} ${a.note} ${a.tags.join(' ')}`),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [mergedCaptures, filterMode, mediaFilter, search]);

  const selected = useMemo(
    () =>
      filteredCaptures.find((c) => c.rel === selectedRel) ||
      mergedCaptures.find((c) => c.rel === selectedRel) ||
      filteredCaptures[0] ||
      null,
    [filteredCaptures, mergedCaptures, selectedRel]
  );

  const flushPendingNoteSaves = useCallback(() => {
    if (wholeNoteSaveTimerRef.current !== null) {
      window.clearTimeout(wholeNoteSaveTimerRef.current);
      wholeNoteSaveTimerRef.current = null;
    }
    if (pendingWholeNoteSaveRef.current) {
      const fn = pendingWholeNoteSaveRef.current;
      pendingWholeNoteSaveRef.current = null;
      fn();
    }
    for (const [id, timer] of Object.entries(noteSaveTimersRef.current)) {
      window.clearTimeout(timer);
      delete noteSaveTimersRef.current[id];
    }
    for (const [id, fn] of Object.entries(pendingAnnSavesRef.current)) {
      delete pendingAnnSavesRef.current[id];
      fn();
    }
  }, []);

  // Sync note drafts & video state when switching captures
  useEffect(() => {
    flushPendingNoteSaves();
    const pendingAnn =
      pendingNavAnnRef.current && selected?.rel === pendingNavAnnRef.current.rel
        ? pendingNavAnnRef.current.annId
        : null;
    if (pendingAnn) {
      pendingNavAnnRef.current = null;
    }
    setSelectedAnnId(pendingAnn);
    setInlineEditAnnId(null);
    setRulerLine(null);
    setInspectReadout(null);
    setConfirmDeleteRel(null);
    setPan({ x: 0, y: 0 });
    setFitMode(true);
    const pendingCmp =
      pendingNavCompareRef.current && selected?.rel === pendingNavCompareRef.current.rel
        ? pendingNavCompareRef.current.mode
        : null;
    if (pendingCmp) {
      pendingNavCompareRef.current = null;
      setCompareMode(pendingCmp);
      setSwipePct(50);
    } else {
      setCompareMode('off');
    }
    setSwipePct(50);
    setVideoPlaying(false);
    setVideoTime(0);
    setVideoDuration(0);
    setVideoRate(1);
    setNaturalSize({ w: 0, h: 0 });
    setWholeNoteDraft(selected?.review.note || '');
    const map: Record<string, string> = {};
    for (const a of selected?.review.annotations || []) {
      map[a.id] = a.note || '';
    }
    setAnnNoteDrafts(map);
    if (selected?.rel) {
      const targetRel = selected.rel;
      window.requestAnimationFrame(() => {
        captureRowRefs.current.get(targetRel)?.scrollIntoView({ block: 'nearest' });
      });
    }
  }, [selected?.rel, flushPendingNoteSaves]);

  // Deep-link into a specific capture (and optional crop annotation) from Review & Notes / Home / Queue
  useEffect(() => {
    if (!navigationTarget || navigationTarget.tabId !== 'captures' || !navigationTarget.key) return;
    if (navigationTarget.nonce === lastHandledNavNonceRef.current) return;
    if (loading) return;
    const { rel: parsedRel, annotationId, compareMode: navCompareMode } = parseCaptureNavKey(navigationTarget.key);
    const match = matchCaptureTarget(captures, navigationTarget.key);
    if (!match) {
      if (!showArchived && (parsedRel.startsWith('_archive/') || archivedSessionCount > 0)) {
        setShowArchived(true);
        return;
      }
      lastHandledNavNonceRef.current = navigationTarget.nonce;
      return;
    }
    lastHandledNavNonceRef.current = navigationTarget.nonce;
    setFilterMode('all');
    setMediaFilter('all');
    setSearch('');
    const groupKey = `${match.archived ? 'arch:' : ''}${match.session}`;
    setCollapsedSessions((prev) => {
      if (!prev.has(groupKey)) return prev;
      const next = new Set(prev);
      next.delete(groupKey);
      return next;
    });
    if (navCompareMode) {
      const targetAnn = annotationId
        ? (match.review.annotations || []).find((a) => a.id === annotationId)
        : undefined;
      const verifyTarget =
        targetAnn?.agent_fix?.verification_capture || match.review.agent_fix?.verification_capture;
      if (verifyTarget) setCompareAfterRel(verifyTarget);
      if (selected?.rel === match.rel) {
        pendingNavCompareRef.current = null;
        setCompareMode(navCompareMode);
        setSwipePct(50);
      } else {
        pendingNavCompareRef.current = { rel: match.rel, mode: navCompareMode };
      }
    }
    if (annotationId) {
      if (selected?.rel === match.rel) {
        pendingNavAnnRef.current = null;
        setSelectedAnnId(annotationId);
      } else {
        pendingNavAnnRef.current = { rel: match.rel, annId: annotationId };
      }
    } else {
      pendingNavAnnRef.current = null;
    }
    setSelectedRel(match.rel);
  }, [navigationTarget, captures, loading, showArchived, archivedSessionCount, selected?.rel]);

  // Keep whole-frame note synced if cleared externally (e.g. removed from Agent Queue)
  useEffect(() => {
    if (wholeNoteSaveTimerRef.current !== null) return;
    setWholeNoteDraft(selected?.review.note || '');
  }, [selected?.review.note]);

  const isSelectedVideo = selected?.mediaType === 'video';

  const seekVideoTo = useCallback((tSec: number, pauseAfter = true) => {
    const v = videoRef.current;
    if (!v) return;
    const clamped = Math.max(0, Math.min(v.duration || tSec, tSec));
    v.currentTime = clamped;
    setVideoTime(clamped);
    if (pauseAfter && !v.paused) {
      v.pause();
      setVideoPlaying(false);
    }
  }, []);

  const toggleVideoPlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const stepVideoFrames = useCallback(
    (deltaFrames: number) => {
      const v = videoRef.current;
      if (!v) return;
      const fps = selected?.meta?.fps && selected.meta.fps > 0 ? selected.meta.fps : 30;
      seekVideoTo(v.currentTime + deltaFrames / fps, true);
    },
    [selected?.meta?.fps, seekVideoTo]
  );

  const handleImportMediaFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      setUploadingMedia(true);
      let lastRel = '';
      let importedCount = 0;
      try {
        for (const file of files) {
          const buf = await file.arrayBuffer();
          const resp = await fetch('/api/captures/ingest-media', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Mise-Filename': file.name,
              ...(activeSession ? { 'X-Mise-Session': activeSession } : {}),
            },
            body: buf,
          });
          if (resp.ok) {
            const data = (await resp.json()) as { rel?: string };
            if (data.rel) lastRel = data.rel;
            importedCount += 1;
          } else {
            const err = (await resp.json().catch(() => ({}))) as { error?: string };
            showBanner(err.error || `Failed to import ${file.name}`);
          }
        }
        if (importedCount > 0) {
          showBanner(`Imported ${importedCount} capture${importedCount === 1 ? '' : 's'}`);
          await fetchCaptures(lastRel || undefined);
        }
      } finally {
        setUploadingMedia(false);
      }
    },
    [activeSession, fetchCaptures, showBanner]
  );

  const suggestedAfterRel = useMemo(() => {
    if (!selected) return '';
    if (selected.review.agent_fix?.verification_capture) {
      return selected.review.agent_fix.verification_capture;
    }
    const annFix = (selected.review.annotations || []).find(
      (a) => a.agent_fix?.verification_capture
    );
    if (annFix?.agent_fix?.verification_capture) {
      return annFix.agent_fix.verification_capture;
    }
    const other = mergedCaptures.find((c) => c.rel !== selected.rel);
    return other?.rel || '';
  }, [selected, mergedCaptures]);

  const effectiveCompareAfterRel = useMemo(() => {
    if (compareAfterRel && mergedCaptures.some((c) => c.rel === compareAfterRel)) {
      return compareAfterRel;
    }
    return suggestedAfterRel;
  }, [compareAfterRel, mergedCaptures, suggestedAfterRel]);

  const openCompare = useCallback(
    (targetAfterRel?: string, mode: Exclude<CompareMode, 'off'> = 'swipe') => {
      const resolved = targetAfterRel?.trim() || suggestedAfterRel;
      if (resolved) setCompareAfterRel(resolved);
      const partner = mergedCaptures.find((c) => c.rel === resolved);
      const shouldSwap = Boolean(selected && partner && selected.mtimeMs > partner.mtimeMs);
      setCompareSwapped(shouldSwap);
      setCompareMode(mode);
      setSwipePct(50);
    },
    [suggestedAfterRel, mergedCaptures, selected]
  );

  const handleRecaptureAndCompare = useCallback(async () => {
    if (!selected) return;
    const beforeRel = selected.rel;
    const beforeName = selected.name;
    const beforeCamera = selected.meta?.camera;
    recapturingRef.current = true;
    suppressAutoFocusUntilRef.current = Date.now() + 8000;
    setRecapturing(true);
    try {
      const cam2d = extract2DCameraMeta(beforeCamera);
      const cam3d = extract3DCameraPos(beforeCamera);
      if (bevyApi.connected && cam3d) {
        await bevyApi.teleportCameraPose({
          position: cam3d,
          ...(Array.isArray(beforeCamera?.target) ? { target: beforeCamera!.target } : {}),
          ...(typeof beforeCamera?.fov === 'number' ? { fov: beforeCamera.fov } : {}),
        });
      } else if (bevyApi.connected && cam2d) {
        await bevyApi.teleportCamera(cam2d.x, cam2d.y, cam2d.zoom);
      }
      const resp = await fetch('/api/captures/snap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          namePrefix: `verify_${beforeName.replace(/\.[^.]+$/, '')}`,
          pause: false,
        }),
      });
      if (!resp.ok) {
        showBanner('Live re-capture failed (is the game bridge connected?)');
        return;
      }
      const data = (await resp.json()) as { rel?: string };
      suppressAutoFocusUntilRef.current = Date.now() + 2500;
      await fetchCaptures(beforeRel, false);
      if (data.rel) {
        setCompareAfterRel(data.rel);
        setCompareSwapped(false);
        setCompareMode('swipe');
        setSwipePct(50);
        showBanner(`Captured verification frame: ${data.rel}`);
      }
    } finally {
      recapturingRef.current = false;
      setRecapturing(false);
    }
  }, [selected, bevyApi, fetchCaptures, showBanner]);

  useEffect(() => {
    annNoteDraftsRef.current = annNoteDrafts;
  }, [annNoteDrafts]);

  useEffect(() => {
    return () => {
      flushPendingNoteSaves();
    };
  }, [flushPendingNoteSaves]);

  // Keep annNoteDrafts synced when new annotations appear
  useEffect(() => {
    if (!selected) return;
    setAnnNoteDrafts((prev) => {
      const next = { ...prev };
      for (const a of selected.review.annotations || []) {
        if (!(a.id in next)) next[a.id] = a.note || '';
      }
      return next;
    });
  }, [selected?.review.annotations]);

  const effectiveScale = useMemo(() => {
    if (!naturalSize.w || !naturalSize.h) return 1;
    if (!fitMode) return zoom;
    const padW = Math.max(120, stageSize.w - 40);
    const padH = Math.max(120, stageSize.h - 40);
    return Math.min(padW / naturalSize.w, padH / naturalSize.h, 2);
  }, [fitMode, zoom, naturalSize, stageSize]);

  const handleSnap = useCallback(
    async (pause: boolean) => {
      if (snapping) return;
      setSnapping(true);
      try {
        const resp = await fetch('/api/captures/snap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pause,
            includeUi: config.capture.includeUi !== false,
          }),
        });
        const data = (await resp.json()) as { ok?: boolean; rel?: string; error?: string };
        if (data.ok && data.rel) {
          showBanner(pause ? 'Paused & captured frame' : 'Captured live frame');
          await fetchCaptures(data.rel, false);
          void bevyApi.pollNow();
        } else {
          showBanner(data.error || 'Game is offline — press Play to capture live');
        }
      } catch (err) {
        showBanner(err instanceof Error ? err.message : 'Capture failed');
      } finally {
        setSnapping(false);
      }
    },
    [snapping, fetchCaptures, bevyApi, showBanner]
  );

  // Hotkey recorder & space-pan / configured capture key listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (recordingHotkey) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
          setRecordingHotkey(null);
          return;
        }
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
        const patch =
          recordingHotkey === 'silent'
            ? { silentHotkey: e.code }
            : { pauseHotkey: e.code };
        void updateCaptureConfig(patch);
        showBanner(
          `Saved ${recordingHotkey === 'silent' ? 'Silent' : 'Pause'} capture hotkey: ${formatKeyCodeLabel(e.code)}`
        );
        setRecordingHotkey(null);
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (isEditing) return;

      if (e.code === 'Space' && !e.repeat) {
        if (isSelectedVideo) {
          e.preventDefault();
          toggleVideoPlay();
        } else {
          setSpaceDown(true);
        }
      }

      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.code === config.capture.silentHotkey && bevyApi.connected) {
          e.preventDefault();
          void handleSnap(false);
        } else if (e.code === config.capture.pauseHotkey && bevyApi.connected) {
          e.preventDefault();
          void handleSnap(true);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    const onWindowBlur = () => {
      setSpaceDown(false);
      panDragRef.current.active = false;
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [
    recordingHotkey,
    updateCaptureConfig,
    config.capture.silentHotkey,
    config.capture.pauseHotkey,
    bevyApi.connected,
    handleSnap,
    showBanner,
    isSelectedVideo,
    toggleVideoPlay,
  ]);

  const stepSelection = useCallback(
    (delta: number) => {
      if (filteredCaptures.length === 0) return;
      const idx = filteredCaptures.findIndex((c) => c.rel === selected?.rel);
      const next = (idx + delta + filteredCaptures.length) % filteredCaptures.length;
      setSelectedRel(filteredCaptures[next].rel);
    },
    [filteredCaptures, selected]
  );

  const setWholeStatus = useCallback(
    async (status: ReviewStatus, undoLabel?: string) => {
      if (!selected) return;
      const origRel = selected.rel;
      const prev = selected.review;
      const snapshot: CaptureReviewEntry = {
        ...prev,
        tags: [...(prev.tags || [])],
        annotations: prev.annotations || [],
        ...(prev.agent_fix ? { agent_fix: { ...prev.agent_fix } } : {}),
        ...(prev.previous_agent_fixes?.length
          ? { previous_agent_fixes: prev.previous_agent_fixes.map((f) => ({ ...f })) }
          : {}),
      };
      const label =
        undoLabel ||
        (prev.status === 're-review' && status === 'edit'
          ? 'Re-opened — moved back to Open'
          : status === 'approved'
            ? 'Marked Resolved'
            : status === 'edit'
              ? 'Flagged Open'
              : 'Updated status');
      const res = await ledgerApi.setCaptureVerdict({ rel: origRel, status });
      const restoreWhole = async (archivedRel?: string) => {
        if (archivedRel) {
          await ledgerApi.archiveCapture(archivedRel, false);
        }
        setWholeNoteDraft(snapshot.note || '');
        await ledgerApi.restoreCaptureState({
          rel: origRel,
          whole: {
            status: snapshot.status,
            tags: snapshot.tags,
            note: snapshot.note,
            agent_fix: snapshot.agent_fix ?? null,
            previous_agent_fixes: snapshot.previous_agent_fixes || [],
          },
        });
        if (archivedRel) {
          setSelectedRel(origRel);
          await fetchCaptures(origRel);
        }
      };
      if (res.autoArchived) {
        setWholeUndo({
          rel: res.rel,
          archivedRel: res.rel,
          label: `${label} — capture archived`,
          snapshot,
        });
        await applyCaptureArchiveResult(
          origRel,
          true,
          res.rel,
          'Resolved & archived',
          () => restoreWhole(res.rel)
        );
      } else {
        setWholeUndo({
          rel: origRel,
          label,
          snapshot,
        });
      }
    },
    [selected, ledgerApi, applyCaptureArchiveResult, fetchCaptures]
  );

  const handleUndoWhole = useCallback(async () => {
    if (!wholeUndo) return;
    const snap = wholeUndo.snapshot;
    const archivedRel = wholeUndo.archivedRel;
    const targetRel = archivedRel ? archivedRel.replace(/^_archive\//, '') : wholeUndo.rel;
    setWholeUndo(null);
    if (archivedRel) {
      await ledgerApi.archiveCapture(archivedRel, false);
    }
    setWholeNoteDraft(snap.note || '');
    await ledgerApi.restoreCaptureState({
      rel: targetRel,
      whole: {
        status: snap.status,
        tags: snap.tags,
        note: snap.note,
        agent_fix: snap.agent_fix ?? null,
        previous_agent_fixes: snap.previous_agent_fixes || [],
      },
    });
    if (archivedRel) {
      setSelectedRel(targetRel);
      await fetchCaptures(targetRel);
    }
  }, [wholeUndo, ledgerApi, fetchCaptures]);

  const handleRestoreWholeToVerify = useCallback(async () => {
    if (!selected) return;
    const prevFixes = selected.review.previous_agent_fixes || [];
    if (prevFixes.length === 0) return;
    const lastFix = prevFixes[prevFixes.length - 1];
    const remaining = prevFixes.slice(0, -1);
    setWholeUndo(null);
    await ledgerApi.restoreCaptureState({
      rel: selected.rel,
      whole: {
        status: 're-review',
        tags: selected.review.tags,
        note: selected.review.note,
        agent_fix: lastFix,
        previous_agent_fixes: remaining,
      },
    });
  }, [selected, ledgerApi]);

  const handleUndoAnnotation = useCallback(
    async (annId: string) => {
      const entry = annUndo[annId];
      if (!entry) return;
      setAnnUndo((prev) => {
        const next = { ...prev };
        delete next[annId];
        return next;
      });
      const snap = entry.snapshot;
      const archivedRel = entry.archivedRel;
      const targetRel = archivedRel ? archivedRel.replace(/^_archive\//, '') : entry.rel;
      if (archivedRel) {
        await ledgerApi.archiveCapture(archivedRel, false);
      }
      await ledgerApi.restoreCaptureState({
        rel: targetRel,
        annotationId: annId,
        annotation: {
          status: snap.status,
          note: snap.note,
          tags: snap.tags,
          category: snap.category,
          agent_fix: snap.agent_fix ?? null,
          previous_agent_fixes: snap.previous_agent_fixes || [],
        },
      });
      if (archivedRel) {
        setSelectedRel(targetRel);
        await fetchCaptures(targetRel);
      }
    },
    [annUndo, ledgerApi, fetchCaptures]
  );

  const handleSaveAnnotationStatus = useCallback(
    async (
      origRel: string,
      prevAnn: CaptureAnnotation,
      nextAnn: CaptureAnnotation,
      undoLabel?: string
    ) => {
      const snapshot: CaptureAnnotation = { ...prevAnn };
      const res = await ledgerApi.saveCaptureAnnotation({
        rel: origRel,
        annotation: nextAnn,
      });
      if (res?.autoArchived) {
        const archivedRel = res.rel;
        const restoreAnn = async () => {
          await ledgerApi.archiveCapture(archivedRel, false);
          await ledgerApi.restoreCaptureState({
            rel: origRel,
            annotationId: snapshot.id,
            annotation: {
              status: snapshot.status,
              note: snapshot.note,
              tags: snapshot.tags,
              category: snapshot.category,
              agent_fix: snapshot.agent_fix ?? null,
              previous_agent_fixes: snapshot.previous_agent_fixes || [],
            },
          });
          setSelectedRel(origRel);
          await fetchCaptures(origRel);
        };
        if (undoLabel) {
          setAnnUndo((prev) => ({
            ...prev,
            [snapshot.id]: {
              rel: archivedRel,
              archivedRel,
              label: `${undoLabel} — capture archived`,
              snapshot,
            },
          }));
        }
        await applyCaptureArchiveResult(
          origRel,
          true,
          archivedRel,
          'Resolved & archived',
          restoreAnn
        );
      } else if (undoLabel) {
        setAnnUndo((prev) => ({
          ...prev,
          [snapshot.id]: {
            rel: origRel,
            label: undoLabel,
            snapshot,
          },
        }));
      }
    },
    [ledgerApi, applyCaptureArchiveResult, fetchCaptures]
  );

  const handleRestoreAnnotationToVerify = useCallback(
    async (ann: CaptureAnnotation) => {
      if (!selected) return;
      const prevFixes = ann.previous_agent_fixes || [];
      if (prevFixes.length === 0) return;
      const lastFix = prevFixes[prevFixes.length - 1];
      const remaining = prevFixes.slice(0, -1);
      setAnnUndo((prev) => {
        const next = { ...prev };
        delete next[ann.id];
        return next;
      });
      await ledgerApi.restoreCaptureState({
        rel: selected.rel,
        annotationId: ann.id,
        annotation: {
          status: 'open',
          note: ann.note,
          tags: ann.tags,
          category: ann.category,
          agent_fix: lastFix,
          previous_agent_fixes: remaining,
        },
      });
    },
    [selected, ledgerApi]
  );

  const handleToggleGoldenViewpoint = useCallback(async () => {
    if (!selected) return;
    const existing = viewpoints.find((v) => v.captureRel === selected.rel || v.name === selected.name);
    if (existing) {
      const resp = await fetch(`/api/captures/viewpoints/${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
      if (resp.ok) {
        const data = (await resp.json()) as { viewpoints?: CaptureViewpoint[] };
        setViewpoints(data.viewpoints || []);
        showBanner(`Removed Golden Viewpoint: ${existing.name}`);
      }
      return;
    }
    const resp = await fetch('/api/captures/viewpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: selected.name,
        captureRel: selected.rel,
        level_id: selected.meta?.level_id,
        scene: selected.meta?.scene,
        camera: selected.meta?.camera,
        repro: selected.meta?.repro,
        includeUi: config.capture.includeUi !== false,
      }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { viewpoint?: CaptureViewpoint; viewpoints?: CaptureViewpoint[] };
      setViewpoints(data.viewpoints || []);
      showBanner(`Saved Golden Viewpoint: ${data.viewpoint?.name || selected.name}`);
    }
  }, [selected, viewpoints, config.capture.includeUi, showBanner]);

  const handleSnapViewpoints = useCallback(async (id?: string) => {
    if (snappingViewpoints) return;
    setSnappingViewpoints(true);
    try {
      const resp = await fetch('/api/captures/viewpoints/snap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(id ? { id } : {}),
      });
      const data = (await resp.json().catch(() => ({}))) as { results?: Array<{ ok: boolean; rel?: string }> };
      const okCount = (data.results || []).filter((r) => r.ok).length;
      if (okCount > 0) {
        const lastRel = [...(data.results || [])].reverse().find((r) => r.ok && r.rel)?.rel;
        showBanner(`Snapped ${okCount} Golden Viewpoint${okCount === 1 ? '' : 's'}`);
        await fetchCaptures(lastRel, false);
      } else {
        showBanner('Viewpoint snap failed (is the game bridge connected?)');
      }
    } finally {
      setSnappingViewpoints(false);
    }
  }, [snappingViewpoints, fetchCaptures, showBanner]);

  const handleBulkAction = useCallback(
    async (action: 'resolve' | 'archive' | 'delete' | 'move_session') => {
      const rels = Array.from(selectedRels);
      if (rels.length === 0) return;
      const res = await ledgerApi.bulkCapturesAction({
        action,
        rels,
        ...(action === 'archive' ? { force: true } : {}),
      });
      if (res?.ok) {
        setSelectedRels(new Set());
        setSelectMode(false);
        const label =
          action === 'resolve'
            ? `Resolved ${rels.length} capture${rels.length === 1 ? '' : 's'}`
            : action === 'archive'
              ? `Archived ${res.moved?.length ?? rels.length} capture${rels.length === 1 ? '' : 's'}`
              : action === 'delete'
                ? `Deleted ${res.deleted?.length ?? rels.length} capture${rels.length === 1 ? '' : 's'}`
                : `Moved ${res.moved?.length ?? rels.length} capture${rels.length === 1 ? '' : 's'} to new session`;
        showBanner(label);
        await fetchCaptures();
      }
    },
    [selectedRels, ledgerApi, fetchCaptures, showBanner]
  );

  const handleAttachRefFile = useCallback(
    async (annId: string, file: File) => {
      if (!selected) return;
      const reader = new FileReader();
      const dataUrl = await new Promise<string | null>((resolve) => {
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });
      if (!dataUrl) return;
      const refRel = await ledgerApi.attachCaptureReference(selected.rel, annId, dataUrl);
      if (refRel) showBanner('Attached reference image');
    },
    [selected, ledgerApi, showBanner]
  );

  // Global Cmd+V clipboard image paste (attaches to selected annotation if focused inside inspector, else ingests capture)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imgItem = Array.from(items).find((it) => it.type.startsWith('image/'));
      if (!imgItem) return;
      const file = imgItem.getAsFile();
      if (!file) return;
      const target = e.target as HTMLElement | null;
      const inInspector = Boolean(target?.closest?.('[data-ann-card-id]'));
      const annId =
        inInspector
          ? target?.closest?.('[data-ann-card-id]')?.getAttribute('data-ann-card-id') || null
          : pendingRefAnnIdRef.current;
      if (annId && selected) {
        e.preventDefault();
        pendingRefAnnIdRef.current = null;
        void handleAttachRefFile(annId, file);
        return;
      }
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      e.preventDefault();
      void handleImportMediaFiles([
        new File([file], `clipboard_${Date.now().toString(36)}.png`, { type: file.type || 'image/png' }),
      ]);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [selected, handleAttachRefFile, handleImportMediaFiles]);

  useHotkeys(
    {
      j: () => stepSelection(1),
      ArrowDown: () => stepSelection(1),
      k: () => stepSelection(-1),
      ArrowUp: () => stepSelection(-1),
      a: () => void setWholeStatus('approved'),
      e: () => {
        void setWholeStatus('edit');
        wholeNoteInputRef.current?.focus();
      },
      x: () => setTool('rect'),
      o: () => setTool('ellipse'),
      v: () => setTool('arrow'),
      t: () => setTool('pin'),
      d: () => setTool('freehand'),
      m: () => {
        setTool('ruler');
        setInspectReadout({ text: 'Drag anywhere on the screenshot to measure pixels…', insertValue: '' });
      },
      i: () => {
        setTool('eyedropper');
        setInspectReadout({ text: 'Click any pixel to sample #hex color…', insertValue: '' });
      },
      h: () => setTool('pan'),
      c: () => {
        if (!selected || isSelectedVideo) return;
        if (compareMode !== 'off') {
          const pendingCmp =
      pendingNavCompareRef.current && selected?.rel === pendingNavCompareRef.current.rel
        ? pendingNavCompareRef.current.mode
        : null;
    if (pendingCmp) {
      pendingNavCompareRef.current = null;
      setCompareMode(pendingCmp);
      setSwipePct(50);
    } else {
      setCompareMode('off');
    }
          return;
        }
        const idx = filteredCaptures.findIndex((c) => c.rel === selected.rel);
        const prevShot = filteredCaptures[idx + 1] || filteredCaptures[idx - 1];
        const target = suggestedAfterRel || prevShot?.rel;
        if (target) openCompare(target, 'swipe');
      },
      b: () => {
        if (compareMode === 'blink') {
          setBlinkShowAfter((v) => !v);
        } else if (compareMode !== 'off') {
          setCompareMode('blink');
          setBlinkShowAfter((v) => !v);
        }
      },
      f: () => {
        if (selected && !isSelectedVideo) setLightboxOpen((v) => !v);
      },
      ',': () => {
        if (isSelectedVideo) stepVideoFrames(-1);
      },
      '.': () => {
        if (isSelectedVideo) stepVideoFrames(1);
      },
      '/': () => searchRef.current?.focus(),
    },
    !lightboxOpen && !recordingHotkey && !inlineEditAnnId
  );

  const getNormCoords = useCallback((clientX: number, clientY: number) => {
    const el = imgFrameRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height),
    };
  }, []);

  const commitAnnotationCrop = useCallback(
    async (
      rel: string,
      crop: CaptureCropRect,
      existingAnn?: CaptureAnnotation,
      shapeOverride?: CaptureAnnotationShape
    ) => {
      const mediaSource = selected?.mediaType === 'video' ? videoRef.current : imgRef.current;
      const shape = shapeOverride ?? existingAnn?.shape ?? { kind: 'rect' as const };
      const finalCrop = shape.kind === 'rect' ? crop : computeShapeCropRect(shape, crop);
      const nextLabel = existingAnn?.label || `#${(selected?.review.annotations || []).length + 1}`;
      const cropPngBase64 = renderAnnotatedCropPng(mediaSource, finalCrop, {
        shape,
        label: nextLabel,
        status:
          existingAnn?.status === 'resolved'
            ? 'resolved'
            : existingAnn?.agent_fix?.summary
              ? 're-review'
              : 'open',
      });
      const timestampSec =
        selected?.mediaType === 'video'
          ? existingAnn?.timestamp_sec ??
            (videoRef.current ? Math.round(videoRef.current.currentTime * 100) / 100 : undefined)
          : existingAnn?.timestamp_sec;
      const { worldPos, worldPos3d, nearbyEntities, uiHits } = projectCaptureAnnotationContext(
        finalCrop,
        selected?.meta || null,
        naturalSize
      );
      const previewList = existingAnn
        ? (selected?.review.annotations || []).map((a) =>
            a.id === existingAnn.id ? { ...a, crop: finalCrop, shape } : a
          )
        : [
            ...(selected?.review.annotations || []),
            {
              id: 'preview',
              label: nextLabel,
              crop: finalCrop,
              shape,
              category: 'visual',
              tags: [],
              note: '',
              status: 'open' as const,
              updated_at: '',
            },
          ];
      const overviewPngBase64 = renderAnnotatedOverviewPng(mediaSource, previewList, 960);
      const savedRes = await ledgerApi.saveCaptureAnnotation({
        rel,
        annotation: existingAnn
          ? {
              ...existingAnn,
              crop: finalCrop,
              shape,
              ...(typeof timestampSec === 'number' ? { timestamp_sec: timestampSec } : {}),
              world_pos: worldPos,
              world_pos_3d: worldPos3d,
              ui_hits: uiHits,
              nearby_entities: nearbyEntities,
            }
          : {
              crop: finalCrop,
              shape,
              ...(typeof timestampSec === 'number' ? { timestamp_sec: timestampSec } : {}),
              category: 'visual',
              tags: [],
              note: '',
              status: 'open',
              world_pos: worldPos,
              world_pos_3d: worldPos3d,
              ui_hits: uiHits,
              nearby_entities: nearbyEntities,
            },
        cropPngBase64,
        overviewPngBase64,
      });
      const saved = savedRes?.annotation ?? null;
      setCropVersion((v) => v + 1);
      if (saved) {
        setSelectedAnnId(saved.id);
        if (!existingAnn) {
          setAnnNoteDrafts((prev) => ({ ...prev, [saved.id]: saved.note || '' }));
          if (commentOnDraw) {
            setInlineEditAnnId(saved.id);
          } else {
            window.requestAnimationFrame(() => {
              annInputRefs.current[saved.id]?.focus();
            });
          }
        }
      }
    },
    [ledgerApi, selected?.meta, selected?.mediaType, selected?.review.annotations, naturalSize, commentOnDraw]
  );

  const samplePixelColor = useCallback(
    (pt: { x: number; y: number }) => {
      const imgEl = imgRef.current;
      if (!imgEl || !imgEl.complete || imgEl.naturalWidth <= 0 || imgEl.naturalHeight <= 0) return;
      const sx = Math.max(0, Math.min(imgEl.naturalWidth - 1, Math.round(pt.x * imgEl.naturalWidth)));
      const sy = Math.max(0, Math.min(imgEl.naturalHeight - 1, Math.round(pt.y * imgEl.naturalHeight)));
      const c = document.createElement('canvas');
      c.width = imgEl.naturalWidth;
      c.height = imgEl.naturalHeight;
      const ctx2d = c.getContext('2d');
      if (!ctx2d) return;
      ctx2d.drawImage(imgEl, 0, 0);
      try {
        const px = ctx2d.getImageData(sx, sy, 1, 1).data;
        const hex = `#${[px[0], px[1], px[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        setInspectReadout({
          text: `${hex}  rgb(${px[0]}, ${px[1]}, ${px[2]})  @ (${sx}, ${sy})`,
          insertValue: hex,
          swatch: hex,
        });
      } catch {
        setInspectReadout({ text: 'Cannot read pixel color', insertValue: '' });
      }
    },
    []
  );

  // Stage pointer handlers (Pan, Ruler, Eyedropper & Unified Shape Annotations)
  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button === 1 || tool === 'pan' || spaceDown) {
      e.preventDefault();
      panDragRef.current = {
        active: true,
        sx: e.clientX,
        sy: e.clientY,
        px: pan.x,
        py: pan.y,
      };
      return;
    }
    if (e.button !== 0 || !selected) return;
    const pt = getNormCoords(e.clientX, e.clientY);
    if (!pt) return;
    setInlineEditAnnId(null);

    if (tool === 'eyedropper') {
      samplePixelColor(pt);
      return;
    }
    if (tool === 'pin') {
      e.preventDefault();
      const shape: CaptureAnnotationShape = { kind: 'pin', x: pt.x, y: pt.y };
      const crop = computeShapeCropRect(shape);
      void commitAnnotationCrop(selected.rel, crop, undefined, shape);
      return;
    }
    if (tool === 'ruler') {
      e.preventDefault();
      setDragAction({ kind: 'ruler', startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
      return;
    }
    if (selected.mediaType === 'video' && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
      setVideoPlaying(false);
    }
    e.preventDefault();
    setDragAction({
      kind: 'shape',
      tool,
      startX: pt.x,
      startY: pt.y,
      curX: pt.x,
      curY: pt.y,
      points: [[pt.x, pt.y]],
    });
  };

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (panDragRef.current.active) {
      const dx = e.clientX - panDragRef.current.sx;
      const dy = e.clientY - panDragRef.current.sy;
      setPan({ x: panDragRef.current.px + dx, y: panDragRef.current.py + dy });
      return;
    }
    if (!dragAction) return;
    const pt = getNormCoords(e.clientX, e.clientY);
    if (!pt) return;

    if (dragAction.kind === 'shape') {
      const nextPts =
        dragAction.tool === 'freehand' && dragAction.points.length < 360
          ? [...dragAction.points, [pt.x, pt.y] as [number, number]]
          : dragAction.points;
      setDragAction({ ...dragAction, curX: pt.x, curY: pt.y, points: nextPts });
      return;
    }

    if (dragAction.kind === 'ruler') {
      setDragAction({ ...dragAction, curX: pt.x, curY: pt.y });
      setRulerLine({ x1: dragAction.startX, y1: dragAction.startY, x2: pt.x, y2: pt.y });
      const dx = Math.round((pt.x - dragAction.startX) * (naturalSize.w || 1000));
      const dy = Math.round((pt.y - dragAction.startY) * (naturalSize.h || 600));
      const dist = Math.round(Math.hypot(dx, dy));
      setInspectReadout({
        text: `${dist}px (dx: ${dx}px, dy: ${dy}px)`,
        insertValue: `${dist}px (dx ${dx}px, dy ${dy}px)`,
      });
      return;
    }

    if (dragAction.kind === 'move') {
      const dx = pt.x - dragAction.startX;
      const dy = pt.y - dragAction.startY;
      const nx = Math.max(0, Math.min(1 - dragAction.orig.w, dragAction.orig.x + dx));
      const ny = Math.max(0, Math.min(1 - dragAction.orig.h, dragAction.orig.y + dy));
      setLiveCropOverride({
        annId: dragAction.annId,
        crop: { ...dragAction.orig, x: nx, y: ny },
      });
      return;
    }

    if (dragAction.kind === 'resize') {
      const o = dragAction.orig;
      let left = o.x;
      let top = o.y;
      let right = o.x + o.w;
      let bottom = o.y + o.h;
      const minSize = 0.015;
      if (dragAction.handle.includes('w')) left = Math.min(right - minSize, pt.x);
      if (dragAction.handle.includes('e')) right = Math.max(left + minSize, pt.x);
      if (dragAction.handle.includes('n')) top = Math.min(bottom - minSize, pt.y);
      if (dragAction.handle.includes('s')) bottom = Math.max(top + minSize, pt.y);
      setLiveCropOverride({
        annId: dragAction.annId,
        crop: { x: left, y: top, w: right - left, h: bottom - top },
      });
    }
  };

  const handleStageMouseUp = () => {
    if (panDragRef.current.active) {
      panDragRef.current.active = false;
      return;
    }
    if (!dragAction || !selected) {
      setDragAction(null);
      setLiveCropOverride(null);
      return;
    }

    if (dragAction.kind === 'ruler') {
      const { startX, startY, curX, curY } = dragAction;
      setDragAction(null);
      setRulerLine({ x1: startX, y1: startY, x2: curX, y2: curY });
      return;
    }

    if (dragAction.kind === 'shape') {
      const { tool: shapeTool, startX, startY, curX, curY, points } = dragAction;
      setDragAction(null);
      const x = Math.min(startX, curX);
      const y = Math.min(startY, curY);
      const w = Math.abs(curX - startX);
      const h = Math.abs(curY - startY);
      const pxW = w * (naturalSize.w || 1000);
      const pxH = h * (naturalSize.h || 600);
      if (Math.hypot(pxW, pxH) < 10) return;

      if (shapeTool === 'rect') {
        if (pxW < 8 || pxH < 8) return;
        void commitAnnotationCrop(selected.rel, { x, y, w, h }, undefined, { kind: 'rect' });
      } else if (shapeTool === 'ellipse') {
        const shape: CaptureAnnotationShape = {
          kind: 'ellipse',
          cx: (startX + curX) / 2,
          cy: (startY + curY) / 2,
          rx: Math.max(0.01, w / 2),
          ry: Math.max(0.01, h / 2),
        };
        void commitAnnotationCrop(selected.rel, computeShapeCropRect(shape), undefined, shape);
      } else if (shapeTool === 'arrow') {
        const shape: CaptureAnnotationShape = {
          kind: 'arrow',
          x1: startX,
          y1: startY,
          x2: curX,
          y2: curY,
        };
        void commitAnnotationCrop(selected.rel, computeShapeCropRect(shape), undefined, shape);
      } else if (shapeTool === 'freehand') {
        const shape: CaptureAnnotationShape = { kind: 'freehand', points };
        void commitAnnotationCrop(selected.rel, computeShapeCropRect(shape), undefined, shape);
      }
      return;
    }

    if ((dragAction.kind === 'move' || dragAction.kind === 'resize') && liveCropOverride) {
      const ann = (selected.review.annotations || []).find((a) => a.id === dragAction.annId);
      const nextCrop = liveCropOverride.crop;
      setDragAction(null);
      setLiveCropOverride(null);
      if (ann) {
        void commitAnnotationCrop(selected.rel, nextCrop, ann, ann.shape);
      }
      return;
    }

    setDragAction(null);
    setLiveCropOverride(null);
  };

  const effectiveScaleRef = useRef(effectiveScale);
  effectiveScaleRef.current = effectiveScale;

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const base = effectiveScaleRef.current;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const next = Math.max(0.25, Math.min(8, Number((base * factor).toFixed(3))));
      setFitMode(false);
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handleDeleteCapture = async (rel: string) => {
    const resp = await fetch(`/api/captures/${encodeURIComponent(rel)}`, {
      method: 'DELETE',
    });
    if (resp.ok) {
      setConfirmDeleteRel(null);
      showBanner(`Deleted ${rel}`);
      await ledgerApi.refresh();
      await fetchCaptures();
    }
  };

  const handlePromoteToWorldPin = async (ann: CaptureAnnotation) => {
    if (!selected?.meta?.level_id || !ann.world_pos) return;
    const latestNote = annNoteDraftsRef.current[ann.id] ?? ann.note ?? '';
    const pinId = ann.linked_pin_id || `pin_cap_${ann.id}`;
    await ledgerApi.saveLevelPin({
      id: pinId,
      level: selected.meta.level_id,
      room_id: selected.meta.room_id || 'playtest',
      x: ann.world_pos.x,
      y: ann.world_pos.y,
      elevation: selected.meta.player?.elevation ?? 0,
      status: ann.status,
      category: ann.category,
      note: `[Capture ${selected.name} ${ann.label}] ${latestNote || '(see crop)'}`,
    });
    await ledgerApi.saveCaptureAnnotation({
      rel: selected.rel,
      annotation: { ...ann, note: latestNote, linked_pin_id: pinId },
    });
    showBanner(`Pinned ${ann.label} onto World map`);
  };

  const activeDraft: ActiveShapeDraft | null = useMemo(() => {
    if (!dragAction || dragAction.kind !== 'shape') return null;
    return {
      tool: dragAction.tool,
      startX: dragAction.startX,
      startY: dragAction.startY,
      curX: dragAction.curX,
      curY: dragAction.curY,
      points: dragAction.points,
    };
  }, [dragAction]);

  const activeDraftWorldLabel = useMemo(() => {
    if (!activeDraft || activeDraft.tool !== 'rect' || !selected?.meta?.camera) return null;
    const rect: CaptureCropRect = {
      x: Math.min(activeDraft.startX, activeDraft.curX),
      y: Math.min(activeDraft.startY, activeDraft.curY),
      w: Math.abs(activeDraft.curX - activeDraft.startX),
      h: Math.abs(activeDraft.curY - activeDraft.startY),
    };
    const p = projectCaptureAnnotationContext(rect, selected.meta, naturalSize);
    if (p.worldPos3d) return `3D (${p.worldPos3d[0]}, ${p.worldPos3d[1]}, ${p.worldPos3d[2]})`;
    if (p.worldPos) return `world (${p.worldPos.x}, ${p.worldPos.y})`;
    return null;
  }, [activeDraft, selected?.meta, naturalSize]);

  const isSelectedGolden = useMemo(
    () => Boolean(selected && viewpoints.some((v) => v.captureRel === selected.rel || v.name === selected.name)),
    [selected, viewpoints]
  );

  const annotations = selected?.review.annotations || [];
  const imgUrl = selected ? captureFileUrl(selected.rel, selected.mtimeMs) : '';
  const isPaused = Boolean(bevyApi.snapshot?.debug?.paused);

  const groupedSessions = useMemo(() => {
    const byKey = new Map<
      string,
      { id: string; label: string; archived: boolean; active: boolean; items: CaptureGalleryItem[] }
    >();
    for (const s of sessions) {
      const key = `${s.archived ? 'arch:' : ''}${s.id}`;
      byKey.set(key, { id: s.id, label: s.label, archived: s.archived, active: s.active, items: [] });
    }
    for (const cap of filteredCaptures) {
      const key = `${cap.archived ? 'arch:' : ''}${cap.session}`;
      let grp = byKey.get(key);
      if (!grp) {
        grp = {
          id: cap.session,
          label: cap.session,
          archived: Boolean(cap.archived),
          active: !cap.archived && cap.session === activeSession,
          items: [],
        };
        byKey.set(key, grp);
      }
      grp.items.push(cap);
    }
    return Array.from(byKey.values()).filter((g) => g.items.length > 0 || (g.active && filterMode === 'all' && !search.trim()));
  }, [sessions, filteredCaptures, activeSession, filterMode, search]);

  const toggleSessionCollapse = useCallback((key: string) => {
    setCollapsedSessions((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const videoCount = useMemo(
    () => mergedCaptures.filter((c) => c.mediaType === 'video').length,
    [mergedCaptures]
  );

  // LEFT FILMSTRIP
  const leftPanel = (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        position: 'relative',
        outline: dragOverMedia ? '2px dashed var(--accent)' : 'none',
        outlineOffset: -3,
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOverMedia(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOverMedia(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          setDragOverMedia(false);
          void handleImportMediaFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".png,.jpg,.jpeg,.webp,.mp4,.webm,.mov,image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleImportMediaFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      <div
        style={{
          padding: 10,
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', gap: 5 }}>
          <button
            className={bevyApi.connected ? 'primary' : ''}
            disabled={!bevyApi.connected || snapping}
            onClick={() => void handleSnap(false)}
            title={
              bevyApi.connected
                ? `Capture live frame (${formatKeyCodeLabel(config.capture.silentHotkey)})`
                : config.engine === 'unity'
                  ? 'Press Play in Unity Editor with MiseBridge.cs attached to enable remote Snap Now'
                  : 'Press Play in top bar to capture live frames'
            }
            style={{
              flex: 1,
              justifyContent: 'center',
              fontSize: 12,
              ...(!bevyApi.connected
                ? {
                    background: 'var(--bg-elevated)',
                    color: 'var(--text-muted)',
                    borderColor: 'var(--border-subtle)',
                  }
                : {}),
            }}
          >
            {snapping ? 'Snapping…' : 'Snap Now'}
          </button>
          <button
            disabled={!bevyApi.connected || snapping}
            onClick={() => void handleSnap(true)}
            title={`Pause game & capture (${formatKeyCodeLabel(config.capture.pauseHotkey)})`}
            style={{ fontSize: 12, padding: '5px 8px' }}
          >
            ❚❚ Snap
          </button>
        </div>

        <input
          ref={searchRef}
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter captures or notes… (/)"
          style={{ width: '100%', fontSize: 12 }}
        />

        <div
          style={{
            display: 'flex',
            flexWrap: 'nowrap',
            gap: 2,
            padding: 2,
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-input)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {(
            [
              ['all', `All (${mergedCaptures.length})`],
              ...(toVerifyCaptureCount > 0 || filterMode === 're-review'
                ? ([['re-review', `Verify (${toVerifyCaptureCount})`]] as Array<[FilterMode, string]>)
                : []),
              ['unreviewed', 'New'],
              ['open', 'Open'],
              ['approved', 'Resolved'],
            ] as Array<[FilterMode, string]>
          ).map(([mode, label]) => {
            const isActive = filterMode === mode;
            const isVerifyChip = mode === 're-review';
            return (
              <button
                key={mode}
                type="button"
                className="ghost"
                onClick={() => setFilterMode(mode)}
                title={mode === 'unreviewed' ? 'Unreviewed captures' : undefined}
                style={{
                  flex: '1 1 auto',
                  minWidth: 0,
                  justifyContent: 'center',
                  padding: '3px 4px',
                  fontSize: 10.5,
                  whiteSpace: 'nowrap',
                  ...(isActive
                    ? isVerifyChip
                      ? {
                          background: 'var(--accent-cyan-soft)',
                          borderColor: 'var(--accent-cyan-border)',
                          color: 'var(--accent-cyan)',
                          fontWeight: 600,
                        }
                      : NEUTRAL_TOGGLE_ACTIVE_STYLE
                    : isVerifyChip
                      ? { color: 'var(--accent-cyan)' }
                      : {}),
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {videoCount > 0 && (
          <div
            style={{
              display: 'flex',
              gap: 2,
              padding: 2,
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            {(
              [
                ['all', 'All Media'],
                ['image', `Images (${mergedCaptures.length - videoCount})`],
                ['video', `Videos (${videoCount})`],
              ] as Array<[MediaFilterMode, string]>
            ).map(([mMode, mLabel]) => (
              <button
                key={mMode}
                type="button"
                data-testid={`captures-media-filter-${mMode}`}
                className="ghost"
                onClick={() => setMediaFilter(mMode)}
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  padding: '2px 4px',
                  fontSize: 10.5,
                  ...(mediaFilter === mMode ? NEUTRAL_TOGGLE_ACTIVE_STYLE : {}),
                }}
              >
                {mLabel}
              </button>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ghost"
              data-testid="captures-import-media-btn"
              disabled={uploadingMedia}
              onClick={() => fileInputRef.current?.click()}
              title="Import screenshot (.png/.jpg/.webp) or playtest video clip (.mp4/.webm/.mov)"
              style={{ fontSize: 11, padding: '3px 7px' }}
            >
              {uploadingMedia ? 'Importing…' : '+ Import Media'}
            </button>
            <PopoverMenu
              align="left"
              width={324}
              title="Automatically import new OBS or screen recording clips from a local folder"
              label={
                <span
                  data-testid="captures-watch-folder-btn"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11 }}
                >
                  {watchStatus?.configured && (
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: watchStatus.active ? 'var(--status-approved)' : 'var(--status-redo)',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span>{watchStatus?.active ? 'Watching' : 'Watch Clips'}</span>
                </span>
              }
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                    Auto-Import Video &amp; OBS Clips
                  </strong>
                  {watchStatus?.configured && (
                    <span
                      className={`pill ${watchStatus.active ? 'pill-approved' : 'pill-redo'}`}
                      style={{ fontSize: 10 }}
                    >
                      {watchStatus.active ? 'Watching' : 'Missing folder'}
                    </span>
                  )}
                </div>

                {!watchStatus?.configured ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    <div>
                      <strong>1.</strong> Point to the folder where <strong>OBS</strong> (<em>Settings → Output → Recording Path</em>) or your screen recorder saves clips.
                    </div>
                    <div>
                      <strong>2.</strong> Record or save a replay — Mise Maker waits for writing to finish and loads new <code className="mono">.mp4</code>, <code className="mono">.webm</code>, <code className="mono">.mov</code>, or <code className="mono">.png</code> files straight into your active session.
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      Existing files already in the folder are skipped automatically unless you click Import.
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div
                      className="mono"
                      title={watchStatus.resolvedDir}
                      style={{
                        fontSize: 11,
                        padding: '6px 8px',
                        borderRadius: 'var(--radius-xs)',
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-primary)',
                        wordBreak: 'break-all',
                      }}
                    >
                      {watchStatus.watchDir}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span>New clips auto-imported: {watchStatus.ingestedCount}</span>
                      <span>In folder: {watchStatus.existingMediaCount}</span>
                    </div>
                    {watchStatus.lastError && (
                      <div style={{ fontSize: 11, color: 'var(--status-redo)', lineHeight: 1.4 }}>
                        {watchStatus.lastError}
                      </div>
                    )}
                    {watchStatus.active && watchStatus.existingMediaCount > 0 && (
                      <button
                        type="button"
                        className="ghost"
                        data-testid="captures-watch-import-latest-btn"
                        disabled={importingExistingWatch}
                        onClick={() => void handleImportExistingFromWatch(1)}
                        style={{
                          fontSize: 11,
                          padding: '4px 8px',
                          justifyContent: 'center',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        {importingExistingWatch ? 'Importing…' : 'Import latest clip already in folder'}
                      </button>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className={watchStatus?.configured ? 'ghost' : 'primary'}
                    data-testid="captures-watch-pick-dir-btn"
                    disabled={pickingWatchDir || savingWatchDir}
                    onClick={() => void handlePickWatchFolder()}
                    style={{
                      flex: 1,
                      justifyContent: 'center',
                      fontSize: 11.5,
                      padding: '5px 10px',
                      ...(watchStatus?.configured ? { border: '1px solid var(--border-subtle)' } : {}),
                    }}
                  >
                    {pickingWatchDir
                      ? 'Opening picker…'
                      : watchStatus?.configured
                        ? 'Change Folder…'
                        : 'Choose Folder…'}
                  </button>
                  {watchStatus?.configured && (
                    <button
                      type="button"
                      className="ghost"
                      data-testid="captures-watch-stop-btn"
                      disabled={savingWatchDir}
                      onClick={() => void handleSaveWatchDir('')}
                      style={{ fontSize: 11.5, padding: '5px 9px', color: 'var(--status-redo)' }}
                    >
                      Stop
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 4 }}>
                  <input
                    type="text"
                    data-testid="captures-watch-dir-input"
                    value={watchDirDraft}
                    onChange={(e) => setWatchDirDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && watchDirDraft.trim()) {
                        void handleSaveWatchDir(watchDirDraft);
                      }
                    }}
                    placeholder="Or paste folder path (e.g. ~/Movies/OBS)"
                    style={{ flex: 1, fontSize: 11, padding: '4px 7px' }}
                  />
                  <button
                    type="button"
                    className="ghost"
                    data-testid="captures-watch-save-btn"
                    disabled={savingWatchDir || !watchDirDraft.trim() || watchDirDraft.trim() === (watchStatus?.watchDir || '')}
                    onClick={() => void handleSaveWatchDir(watchDirDraft)}
                    style={{ fontSize: 11, padding: '4px 8px', border: '1px solid var(--border-subtle)' }}
                  >
                    Save
                  </button>
                </div>
              </div>
            </PopoverMenu>
            <button
              type="button"
              className="ghost"
              data-testid="captures-new-session-btn"
              onClick={() => void handleNewSession()}
              title="Start a fresh capture session folder inside docs/captures/"
              style={{ fontSize: 11, padding: '3px 7px' }}
            >
              + Session
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <PopoverMenu
              align="left"
              width={300}
              title="Saved Golden Viewpoints for visual regression recaptures"
              label={
                <span data-testid="captures-viewpoints-btn" style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ color: viewpoints.length > 0 ? 'var(--accent)' : 'var(--text-muted)' }}>★</span>
                  <span>Viewpoints ({viewpoints.length})</span>
                </span>
              }
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <strong style={{ fontSize: 12, color: 'var(--text-primary)' }}>Golden Viewpoints</strong>
                  {viewpoints.length > 0 && bevyApi.connected && (
                    <button
                      type="button"
                      className="primary"
                      disabled={snappingViewpoints}
                      onClick={() => void handleSnapViewpoints()}
                      style={{ fontSize: 11, padding: '3px 8px' }}
                    >
                      {snappingViewpoints ? 'Snapping…' : `▶ Snap All (${viewpoints.length})`}
                    </button>
                  )}
                </div>
                {viewpoints.length === 0 ? (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                    Click <strong>★ Golden</strong> in the toolbar to save a capture&apos;s camera pose &amp; repro state for one-click regression checks.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {viewpoints.map((vp) => (
                      <div
                        key={vp.id}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-input)',
                          border: '1px solid var(--border-subtle)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {vp.name}
                          </div>
                          <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {vp.scene || vp.level_id || 'saved pose'}
                            {vp.repro?.seed !== undefined ? ` · seed ${vp.repro.seed}` : ''}
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                          {bevyApi.connected && (
                            <button
                              type="button"
                              className="ghost"
                              disabled={snappingViewpoints}
                              onClick={() => void handleSnapViewpoints(vp.id)}
                              style={{ fontSize: 10.5, padding: '2px 6px' }}
                            >
                              Snap
                            </button>
                          )}
                          <button
                            type="button"
                            className="ghost"
                            onClick={async () => {
                              const resp = await fetch(`/api/captures/viewpoints/${encodeURIComponent(vp.id)}`, { method: 'DELETE' });
                              if (resp.ok) {
                                const data = (await resp.json()) as { viewpoints?: CaptureViewpoint[] };
                                setViewpoints(data.viewpoints || []);
                              }
                            }}
                            style={{ fontSize: 10.5, padding: '2px 5px', color: 'var(--text-muted)' }}
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </PopoverMenu>
            <button
              type="button"
              className={selectMode ? 'active' : 'ghost'}
              data-testid="captures-select-mode-btn"
              onClick={() => {
                setSelectMode((v) => {
                  const next = !v;
                  if (!next) setSelectedRels(new Set());
                  return next;
                });
              }}
              title="Multi-select captures for bulk Resolve, Archive, Move Session, or Delete"
              style={{ fontSize: 10.5, padding: '3px 7px' }}
            >
              {selectMode ? 'Done' : 'Select'}
            </button>
            {(archivedSessionCount > 0 || showArchived) && (
              <button
                type="button"
                className={showArchived ? 'active' : 'ghost'}
                data-testid="captures-toggle-archived-btn"
                onClick={() => setShowArchived((v) => !v)}
                style={{ fontSize: 10.5, padding: '3px 7px' }}
              >
                {showArchived ? 'Hide Archived' : `Archived (${archivedSessionCount})`}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Docked Bulk Selection Action Bar */}
      {selectedRels.size > 0 && (
        <div
          data-testid="captures-bulk-bar"
          style={{
            padding: '7px 10px',
            borderBottom: '1px solid var(--border-strong)',
            background: 'var(--bg-elevated)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
            <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
              {selectedRels.size} selected
            </span>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setSelectedRels(new Set());
                setSelectMode(false);
              }}
              style={{ fontSize: 10.5, padding: '1px 6px' }}
            >
              Clear
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
            <button type="button" data-testid="captures-bulk-resolve" onClick={() => void handleBulkAction('resolve')} style={{ fontSize: 11, justifyContent: 'center', padding: '4px 6px' }}>
              ✓ Resolve
            </button>
            <button type="button" data-testid="captures-bulk-archive" onClick={() => void handleBulkAction('archive')} style={{ fontSize: 11, justifyContent: 'center', padding: '4px 6px' }}>
              Archive
            </button>
            <button type="button" data-testid="captures-bulk-move" onClick={() => void handleBulkAction('move_session')} style={{ fontSize: 11, justifyContent: 'center', padding: '4px 6px' }}>
              Move Session
            </button>
            <button type="button" data-testid="captures-bulk-delete" onClick={() => void handleBulkAction('delete')} style={{ fontSize: 11, justifyContent: 'center', padding: '4px 6px', color: 'var(--status-redo)', borderColor: 'var(--status-redo-border)' }}>
              Delete
            </button>
          </div>
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {loading && (
          <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
            Loading captures…
          </div>
        )}
        {!loading && groupedSessions.length === 0 && (
          <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.55 }}>
            {mergedCaptures.length === 0 ? (
              <>
                No screenshots in <code className="mono">{config.capturesDir}</code> yet.
                <br />
                <br />
                Press <span className="kbd">{formatKeyCodeLabel(config.capture.silentHotkey)}</span>{' '}
                in-game, click <strong>Snap Now</strong> while playing, or run{' '}
                <strong>Take Screenshots</strong> in the bottom bar.
              </>
            ) : (
              'No captures match the current filter.'
            )}
          </div>
        )}

        {groupedSessions.map((grp) => {
          const groupKey = `${grp.archived ? 'arch:' : ''}${grp.id}`;
          const isCollapsed = collapsedSessions.has(groupKey);
          const groupVerifyCount = grp.items.reduce(
            (acc, c) =>
              acc +
              (c.review.annotations || []).filter((a) => a.status === 'open' && Boolean(a.agent_fix)).length,
            0
          );
          const groupOpenCount = grp.items.reduce(
            (acc, c) =>
              acc +
              (c.review.annotations || []).filter((a) => a.status === 'open' && !a.agent_fix).length,
            0
          );
          return (
            <div key={groupKey} data-testid={`capture-session-${grp.id}`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '3px 4px',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  className="ghost"
                  onClick={() => toggleSessionCollapse(groupKey)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    justifyContent: 'flex-start',
                    padding: '2px 4px',
                    fontSize: 11,
                    gap: 5,
                    color: grp.archived ? 'var(--text-muted)' : 'var(--text-secondary)',
                  }}
                >
                  <span style={{ fontSize: 9 }}>{isCollapsed ? '▸' : '▾'}</span>
                  {grp.active && (
                    <span
                      title="Active capture session"
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: 'var(--status-approved)',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span
                    className="mono"
                    title={grp.id}
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}
                  >
                    {grp.label}
                  </span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0 }}>
                    ({grp.items.length})
                  </span>
                  {groupVerifyCount > 0 && (
                    <span
                      title={`${groupVerifyCount} agent fix${groupVerifyCount === 1 ? '' : 'es'} ready to verify`}
                      style={{
                        fontSize: 9.5,
                        fontWeight: 700,
                        padding: '0 5px',
                        borderRadius: 999,
                        background: 'var(--accent-cyan-soft)',
                        border: '1px solid var(--accent-cyan-border)',
                        color: 'var(--accent-cyan)',
                        flexShrink: 0,
                      }}
                    >
                      {groupVerifyCount}
                    </span>
                  )}
                  {groupOpenCount > 0 && (
                    <span
                      title={`${groupOpenCount} open annotation${groupOpenCount === 1 ? '' : 's'} for agent`}
                      style={{
                        fontSize: 9.5,
                        fontWeight: 700,
                        padding: '0 5px',
                        borderRadius: 999,
                        background: 'var(--accent)',
                        color: 'var(--accent-ink)',
                        flexShrink: 0,
                      }}
                    >
                      {groupOpenCount}
                    </span>
                  )}
                </button>
                {grp.items.length > 0 && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void handleArchiveSession(grp.id, !grp.archived)}
                    title={grp.archived ? 'Restore session from _archive' : 'Move session into _archive'}
                    style={{ fontSize: 10, padding: '2px 5px', color: 'var(--text-muted)', flexShrink: 0 }}
                  >
                    {grp.archived ? 'Restore' : 'Archive'}
                  </button>
                )}
              </div>

              {!isCollapsed && grp.items.length === 0 && (
                <div style={{ padding: '4px 8px', fontSize: 11, color: 'var(--text-muted)' }}>
                  Empty session — press <span className="kbd">{formatKeyCodeLabel(config.capture.silentHotkey)}</span> or click Snap Now.
                </div>
              )}

              {!isCollapsed &&
                grp.items.map((cap) => {
                  const isSel = selected?.rel === cap.rel;
                  const effStatus = deriveEffectiveCaptureStatus(cap);
                  const verifyCount = (cap.review.annotations || []).filter(
                    (a) => a.status === 'open' && Boolean(a.agent_fix)
                  ).length;
                  const openCount = (cap.review.annotations || []).filter(
                    (a) => a.status === 'open' && !a.agent_fix
                  ).length;
                  const totalAnns = (cap.review.annotations || []).length;
                  const sourceLabel =
                    cap.mediaType === 'video'
                      ? `▶ VIDEO${typeof cap.meta?.duration_sec === 'number' ? ` · ${formatTimecode(cap.meta.duration_sec).slice(0, 5)}` : ''}`
                      : cap.meta?.source === 'watch_folder'
                      ? 'Watch Folder'
                      : cap.meta?.source === 'hotkey'
                      ? 'Playtest'
                      : cap.meta?.source === 'studio'
                      ? 'Live Snap'
                      : cap.name.startsWith('playtest_')
                      ? 'Playtest'
                      : 'View';

                  const isMultiChecked = selectedRels.has(cap.rel);
                  const isGoldenItem = viewpoints.some((v) => v.captureRel === cap.rel || v.name === cap.name);
                  const itemIdxInGroup = grp.items.indexOf(cap);
                  const prevInGroup = itemIdxInGroup > 0 ? grp.items[itemIdxInGroup - 1] : null;
                  const nextInGroup = itemIdxInGroup < grp.items.length - 1 ? grp.items[itemIdxInGroup + 1] : null;
                  const isBurstWithPrev = Boolean(prevInGroup && Math.abs(prevInGroup.mtimeMs - cap.mtimeMs) <= 20_000);
                  const isBurstWithNext = Boolean(nextInGroup && Math.abs(cap.mtimeMs - nextInGroup.mtimeMs) <= 20_000);

                  return (
                    <button
                      key={cap.rel}
                      ref={(el) => {
                        if (el) captureRowRefs.current.set(cap.rel, el);
                        else captureRowRefs.current.delete(cap.rel);
                      }}
                      data-testid={`capture-item-${cap.rel}`}
                      data-selected={isSel ? 'true' : 'false'}
                      onClick={(e) => {
                        if (selectMode || e.metaKey || e.ctrlKey) {
                          e.preventDefault();
                          setSelectedRels((prev) => {
                            const next = new Set(prev);
                            if (next.has(cap.rel)) next.delete(cap.rel);
                            else next.add(cap.rel);
                            return next;
                          });
                          lastClickedRelRef.current = cap.rel;
                          return;
                        }
                        if (e.shiftKey && lastClickedRelRef.current) {
                          e.preventDefault();
                          const a = filteredCaptures.findIndex((c) => c.rel === lastClickedRelRef.current);
                          const b = filteredCaptures.findIndex((c) => c.rel === cap.rel);
                          if (a >= 0 && b >= 0) {
                            const [lo, hi] = a <= b ? [a, b] : [b, a];
                            setSelectedRels(new Set(filteredCaptures.slice(lo, hi + 1).map((c) => c.rel)));
                            setSelectMode(true);
                            return;
                          }
                        }
                        lastClickedRelRef.current = cap.rel;
                        setSelectedRel(cap.rel);
                      }}
                      onContextMenu={(e) => {
                        setSelectedRel(cap.rel);
                        ctxMenu.openMenu(
                          e,
                          [
                            {
                              id: 'resolve',
                              label: 'Mark Resolved',
                              shortcut: 'A',
                              checked: cap.review.status === 'approved',
                              onSelect: () => ledgerApi.setCaptureVerdict({ rel: cap.rel, status: 'approved' }),
                            },
                            {
                              id: 'open',
                              label: 'Flag Open',
                              shortcut: 'E',
                              checked: cap.review.status === 'edit' || cap.review.status === 'redo',
                              onSelect: () => {
                                void ledgerApi.setCaptureVerdict({ rel: cap.rel, status: 'edit' });
                                wholeNoteInputRef.current?.focus();
                              },
                            },
                            {
                              id: 'fullscreen',
                              label: 'Open Fullscreen',
                              shortcut: 'F',
                              separatorBefore: true,
                              onSelect: () => {
                                setSelectedRel(cap.rel);
                                setLightboxOpen(true);
                              },
                            },
                            {
                              id: 'copy-path',
                              label: 'Copy Capture Path',
                              onSelect: () => void copyClipboardText(`docs/captures/${cap.rel}`),
                            },
                            {
                              id: 'archive',
                              label: cap.archived
                                ? 'Restore from Archive'
                                : countOpenCaptureIssues(cap.review) > 0
                                  ? `Archive Capture (resolve ${countOpenCaptureIssues(cap.review)} open first)`
                                  : 'Archive Capture',
                              disabled: !cap.archived && countOpenCaptureIssues(cap.review) > 0,
                              separatorBefore: true,
                              onSelect: () => void handleArchiveCapture(cap.rel, !cap.archived),
                            },
                            {
                              id: 'delete',
                              label: 'Delete Capture',
                              confirmLabel: 'Click again to delete',
                              danger: true,
                              onSelect: () => handleDeleteCapture(cap.rel),
                            },
                          ],
                          cap.name
                        );
                      }}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'stretch',
                        gap: 6,
                        padding: 7,
                        textAlign: 'left',
                        borderRadius: 'var(--radius-md)',
                        background: isMultiChecked ? 'var(--accent-soft)' : isSel ? 'var(--bg-hover)' : 'var(--bg-elevated)',
                        borderColor: isMultiChecked || isSel ? 'var(--accent)' : 'var(--border-subtle)',
                        marginLeft: isBurstWithPrev || isBurstWithNext ? 6 : 0,
                        boxShadow: isBurstWithPrev || isBurstWithNext ? '-3px 0 0 0 var(--border-strong)' : undefined,
                        opacity: cap.archived ? 0.78 : 1,
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          width: '100%',
                          height: 92,
                          borderRadius: 4,
                          overflow: 'hidden',
                          background: '#080a0e',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        {cap.mediaType === 'video' ? (
                          <div
                            style={{
                              width: '100%',
                              height: '100%',
                              position: 'relative',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              background: '#171615',
                            }}
                          >
                            {isSel ? (
                              <video
                                src={captureFileUrl(cap.rel, cap.mtimeMs)}
                                muted
                                preload="metadata"
                                playsInline
                                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', pointerEvents: 'none' }}
                              />
                            ) : (
                              <div
                                style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  alignItems: 'center',
                                  gap: 4,
                                  color: 'var(--text-muted)',
                                }}
                              >
                                <span
                                  style={{
                                    width: 28,
                                    height: 28,
                                    borderRadius: '50%',
                                    background: 'rgba(255,255,255,0.1)',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontSize: 11,
                                    color: '#f4efe6',
                                  }}
                                >
                                  ▶
                                </span>
                                <span className="mono" style={{ fontSize: 9.5, color: 'rgba(244,239,230,0.72)' }}>
                                  VIDEO
                                </span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <img
                            src={captureFileUrl(cap.rel, cap.mtimeMs)}
                            alt={cap.name}
                            className="pixelated"
                            loading="lazy"
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                        )}
                        <span
                          style={{
                            position: 'absolute',
                            top: 4,
                            left: 4,
                            fontSize: 9.5,
                            fontWeight: 600,
                            padding: '1px 6px',
                            borderRadius: 4,
                            background: 'rgba(20, 19, 18, 0.88)',
                            color: '#f4efe6',
                          }}
                        >
                          {sourceLabel}
                        </span>
                        {verifyCount > 0 ? (
                          <span
                            style={{
                              position: 'absolute',
                              top: 4,
                              right: 4,
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: 'rgba(20, 19, 18, 0.9)',
                              border: '1px solid rgba(110, 231, 224, 0.45)',
                              color: '#6ee7e0',
                            }}
                          >
                            {verifyCount} to verify
                          </span>
                        ) : openCount > 0 ? (
                          <span
                            style={{
                              position: 'absolute',
                              top: 4,
                              right: 4,
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: 'var(--accent)',
                              color: 'var(--accent-ink)',
                            }}
                          >
                            {openCount} crop{openCount === 1 ? '' : 's'}
                          </span>
                        ) : null}
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            minWidth: 0,
                          }}
                        >
                          {selectMode && (
                            <input
                              type="checkbox"
                              checked={isMultiChecked}
                              readOnly
                              style={{ pointerEvents: 'none', margin: 0 }}
                            />
                          )}
                          {isGoldenItem && (
                            <span title="Golden Viewpoint" style={{ color: 'var(--accent)', fontSize: 11, flexShrink: 0 }}>
                              ★
                            </span>
                          )}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {cap.name}
                          </span>
                        </span>
                        <span className={`pill pill-${effStatus}`} style={{ flexShrink: 0 }}>
                          {formatCaptureStatus(effStatus)}
                        </span>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 10,
                          color: 'var(--text-muted)',
                        }}
                      >
                        <span>
                          {cap.meta?.level_id
                            ? `${cap.meta.level_id}${cap.meta.room_id ? ` / ${cap.meta.room_id}` : ''}`
                            : `${totalAnns} region${totalAnns === 1 ? '' : 's'}`}
                        </span>
                        <span>{formatTimeAgo(cap.mtimeMs)}</span>
                      </div>
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>
    </div>
  );

  // CENTER INTERACTIVE CROP & ANNOTATE STAGE
  const centerPanel = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Responsive Contextual Toolbar */}
      <div
        style={{
          minHeight: 34,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '4px 6px',
          padding: '4px 8px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          flexShrink: 0,
          minWidth: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 3, minWidth: 0 }}>
          {compareMode === 'off' ? (
            <>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                  padding: 2,
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {(
                  [
                    ['rect', 'Box', 'X', 'Box / Crop annotation (X)'],
                    ['ellipse', 'Circle', 'O', 'Circle annotation (O)'],
                    ['arrow', 'Arrow', 'V', 'Arrow annotation (V)'],
                    ['pin', 'Pin', 'T', 'Pin / Comment annotation (T)'],
                    ['freehand', 'Draw', 'D', 'Freehand sketch annotation (D)'],
                  ] as Array<[StageTool, string, string, string]>
                ).map(([tId, tLabel, tKey, tTitle]) => (
                  <button
                    key={tId}
                    type="button"
                    data-testid={`capture-tool-${tId}`}
                    className={tool === tId ? 'active' : 'ghost'}
                    onClick={() => {
                      setTool(tId);
                      setInspectReadout(null);
                    }}
                    title={tTitle}
                    style={{ fontSize: 11, padding: '3px 6px', whiteSpace: 'nowrap', gap: 3 }}
                  >
                    <span>{tLabel}</span>
                    <span className="kbd" style={{ fontSize: 9.5, padding: '0 3px' }}>{tKey}</span>
                  </button>
                ))}
              </div>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 2,
                  padding: 2,
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  data-testid="capture-tool-ruler"
                  className={tool === 'ruler' ? 'active' : 'ghost'}
                  onClick={() => {
                    setTool('ruler');
                    setInspectReadout({ text: 'Drag anywhere to measure pixels…', insertValue: '' });
                  }}
                  title="Pixel Distance Ruler (M)"
                  style={{ fontSize: 11, padding: '3px 6px', whiteSpace: 'nowrap' }}
                >
                  ↔ <span className="kbd" style={{ fontSize: 9.5, padding: '0 3px' }}>M</span>
                </button>
                <button
                  type="button"
                  data-testid="capture-tool-eyedropper"
                  className={tool === 'eyedropper' ? 'active' : 'ghost'}
                  onClick={() => {
                    setTool('eyedropper');
                    setInspectReadout({ text: 'Click any pixel to sample #hex…', insertValue: '' });
                  }}
                  title="Color Eyedropper (I)"
                  style={{ fontSize: 11, padding: '3px 6px', whiteSpace: 'nowrap' }}
                >
                  ◉ <span className="kbd" style={{ fontSize: 9.5, padding: '0 3px' }}>I</span>
                </button>
                <button
                  type="button"
                  data-testid="capture-tool-pan"
                  className={tool === 'pan' ? 'active' : 'ghost'}
                  onClick={() => {
                    setTool('pan');
                    setInspectReadout(null);
                  }}
                  title="Drag to pan canvas (H or hold Space)"
                  style={{ fontSize: 11, padding: '3px 6px', whiteSpace: 'nowrap' }}
                >
                  <PanToolIcon />
                </button>
              </div>
              <span style={{ width: 1, height: 15, background: 'var(--border-subtle)', margin: '0 2px', flexShrink: 0 }} />
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 10.5,
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  padding: '2px 5px',
                  whiteSpace: 'nowrap',
                }}
                title="Automatically open inline comment box right on the image after drawing any shape"
              >
                <input
                  type="checkbox"
                  checked={commentOnDraw}
                  onChange={(e) => setCommentOnDraw(e.target.checked)}
                  style={{ margin: 0 }}
                />
                <span>Auto-note</span>
              </label>
              <button
                type="button"
                className="ghost"
                onClick={() => setShowOnImageText((v) => !v)}
                title="Toggle note text preview beside #N tags on the screenshot"
                style={{
                  fontSize: 10.5,
                  padding: '3px 6px',
                  whiteSpace: 'nowrap',
                  ...(showOnImageText ? NEUTRAL_TOGGLE_ACTIVE_STYLE : {}),
                }}
              >
                {showOnImageText ? 'Text: On' : '# Only'}
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => setShowBoxes((v) => !v)}
                style={{
                  fontSize: 11,
                  padding: '3px 7px',
                  whiteSpace: 'nowrap',
                  ...(showBoxes ? NEUTRAL_TOGGLE_ACTIVE_STYLE : {}),
                }}
              >
                Shapes ({annotations.length})
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="ghost"
            onClick={() => setPixelCrisp((v) => !v)}
            title="Toggle crisp nearest-neighbor pixel rendering"
            style={{
              fontSize: 11,
              padding: '3px 7px',
              whiteSpace: 'nowrap',
              ...(pixelCrisp ? NEUTRAL_TOGGLE_ACTIVE_STYLE : {}),
            }}
          >
            Crisp
          </button>

          {selected && !isSelectedVideo && (mergedCaptures.length > 1 || Boolean(suggestedAfterRel)) && (
            <>
              <span style={{ width: 1, height: 15, background: 'var(--border-subtle)', margin: '0 2px', flexShrink: 0 }} />
              <button
                type="button"
                data-testid="capture-compare-toggle"
                className={compareMode !== 'off' ? 'active' : 'ghost'}
                onClick={() => {
                  if (compareMode === 'off') openCompare(effectiveCompareAfterRel, 'swipe');
                  else setCompareMode('off');
                }}
                title="Compare Before vs. After capture with swipe slider or side-by-side"
                style={{
                  fontSize: 11,
                  padding: '3px 8px',
                  whiteSpace: 'nowrap',
                }}
              >
                ⇄ {compareMode === 'off' ? 'Compare' : 'Exit Compare'}
              </button>
              {compareMode !== 'off' && (
                <>
                  <button
                    type="button"
                    data-testid="capture-compare-mode-swipe"
                    className={compareMode === 'swipe' ? 'active' : 'ghost'}
                    onClick={() => setCompareMode('swipe')}
                    style={{ fontSize: 10.5, padding: '2px 7px', whiteSpace: 'nowrap' }}
                  >
                    Swipe
                  </button>
                  <button
                    type="button"
                    data-testid="capture-compare-mode-side"
                    className={compareMode === 'side-by-side' ? 'active' : 'ghost'}
                    onClick={() => setCompareMode('side-by-side')}
                    style={{ fontSize: 10.5, padding: '2px 7px', whiteSpace: 'nowrap' }}
                  >
                    Side-by-Side
                  </button>
                  <button
                    type="button"
                    data-testid="capture-compare-mode-diff"
                    className={compareMode === 'diff' ? 'active' : 'ghost'}
                    onClick={() => setCompareMode('diff')}
                    style={{ fontSize: 10.5, padding: '2px 7px', whiteSpace: 'nowrap' }}
                  >
                    Pixel Diff
                  </button>
                  <button
                    type="button"
                    data-testid="capture-compare-mode-blink"
                    className={compareMode === 'blink' ? 'active' : 'ghost'}
                    onClick={() => setCompareMode('blink')}
                    title="Onion-skin / Blink compare (B)"
                    style={{ fontSize: 10.5, padding: '2px 7px', whiteSpace: 'nowrap' }}
                  >
                    Blink
                  </button>
                  <select
                    data-testid="capture-compare-select"
                    value={effectiveCompareAfterRel}
                    onChange={(e) => {
                      const nextRel = e.target.value;
                      setCompareAfterRel(nextRel);
                      const partner = mergedCaptures.find((c) => c.rel === nextRel);
                      if (selected && partner) {
                        setCompareSwapped(selected.mtimeMs > partner.mtimeMs);
                      }
                    }}
                    title="Select second capture to compare against"
                    style={{
                      fontSize: 11,
                      height: 26,
                      padding: '2px 24px 2px 7px',
                      minWidth: 110,
                      maxWidth: 180,
                      overflow: 'hidden',
                      whiteSpace: 'nowrap',
                      textOverflow: 'ellipsis',
                      flexShrink: 1,
                    }}
                  >
                    {mergedCaptures.map((c) => {
                      const isAgentVer =
                        c.rel === selected.review.agent_fix?.verification_capture ||
                        (selected.review.annotations || []).some(
                          (a) => a.agent_fix?.verification_capture === c.rel
                        );
                      return (
                        <option key={c.rel} value={c.rel}>
                          {isAgentVer ? `★ ${c.name} (Agent Fix)` : c.name}
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    data-testid="capture-compare-swap"
                    className="ghost"
                    onClick={() => setCompareSwapped((v) => !v)}
                    title="Swap Before and After captures"
                    style={{ fontSize: 10.5, padding: '2px 7px', whiteSpace: 'nowrap' }}
                  >
                    Swap ⇄
                  </button>
                </>
              )}
            </>
          )}

          {selected && !isSelectedVideo && (
            <button
              type="button"
              data-testid="capture-golden-star-btn"
              className={isSelectedGolden ? 'active' : 'ghost'}
              onClick={() => void handleToggleGoldenViewpoint()}
              title="Bookmark camera pose & repro state as a Golden Viewpoint"
              style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
            >
              <span>{isSelectedGolden ? '★' : '☆'}</span> Golden
            </button>
          )}
          {bevyApi.connected && selected && (
            <button
              type="button"
              className="ghost"
              disabled={recapturing}
              onClick={() => void handleRecaptureAndCompare()}
              title="Re-capture at saved camera pose and open Before/After comparison"
              style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap' }}
            >
              {recapturing ? 'Re-capturing…' : '↻ Re-Capture'}
            </button>
          )}

          {bevyApi.connected && isPaused && (
            <button
              className="primary"
              onClick={() => {
                void bevyApi.setDebug({ paused: false });
                showBanner('Resumed live game');
              }}
              style={{
                marginLeft: 6,
                fontSize: 11,
                padding: '4px 10px',
                background: 'var(--status-approved)',
                borderColor: 'var(--status-approved)',
              }}
            >
              ▶ Resume Game
            </button>
          )}

          {bevyApi.connected &&
            extract2DCameraMeta(selected?.meta?.camera) && (
              <button
                className="ghost"
                onClick={() => {
                  const cam2d = extract2DCameraMeta(selected?.meta?.camera)!;
                  void bevyApi.teleportCamera(cam2d.x, cam2d.y, cam2d.zoom);
                  showBanner(`Teleported camera to (${Math.round(cam2d.x)}, ${Math.round(cam2d.y)})`);
                }}
                title="Move live camera to where this screenshot was taken"
                style={{ fontSize: 11, padding: '4px 8px', whiteSpace: 'nowrap' }}
              >
                ⌖ Teleport Camera
              </button>
            )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: 2,
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setFitMode(true);
                setPan({ x: 0, y: 0 });
              }}
              style={{
                fontSize: 11,
                padding: '3px 7px',
                ...(fitMode ? NEUTRAL_TOGGLE_ACTIVE_STYLE : {}),
              }}
            >
              Fit
            </button>
            {[1, 2, 4].map((z) => (
              <button
                key={z}
                type="button"
                className="ghost"
                onClick={() => {
                  setFitMode(false);
                  setZoom(z);
                }}
                style={{
                  fontSize: 11,
                  padding: '3px 6px',
                  ...(!fitMode && Math.abs(zoom - z) < 0.05 ? NEUTRAL_TOGGLE_ACTIVE_STYLE : {}),
                }}
              >
                {z}×
              </button>
            ))}
          </div>
          {selected && !isSelectedVideo && (
            <button
              className="ghost"
              onClick={() => setLightboxOpen(true)}
              title="Fullscreen preview (F)"
              style={{ fontSize: 11, padding: '4px 7px', minWidth: 26, justifyContent: 'center' }}
            >
              ⤢
            </button>
          )}

          {/* Configurable Capture Hotkeys Popover */}
          <PopoverMenu
            label={
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                <span>Hotkeys</span>
                <span className="kbd">{formatKeyCodeLabel(config.capture.silentHotkey)}</span>
              </span>
            }
            align="right"
            width={290}
            title="Configure playtest capture hotkeys (saved to studio.config.json)"
          >
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)' }}>
              Playtest Capture Hotkeys
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
              Saved to <code className="mono">studio.config.json</code>. Works live here and can be
              read by your Bevy game.
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 500 }}>Silent Capture</div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>Keep playing, review after</div>
                </div>
                <button
                  className={recordingHotkey === 'silent' ? 'primary' : ''}
                  onClick={() =>
                    setRecordingHotkey((cur) => (cur === 'silent' ? null : 'silent'))
                  }
                  style={{ minWidth: 96, justifyContent: 'center', fontSize: 11 }}
                >
                  {recordingHotkey === 'silent'
                    ? 'Press key…'
                    : `${formatKeyCodeLabel(config.capture.silentHotkey)} (${config.capture.silentHotkey})`}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 500 }}>Pause & Capture</div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>Freeze frame, comment now</div>
                </div>
                <button
                  className={recordingHotkey === 'pause' ? 'primary' : ''}
                  onClick={() =>
                    setRecordingHotkey((cur) => (cur === 'pause' ? null : 'pause'))
                  }
                  style={{ minWidth: 96, justifyContent: 'center', fontSize: 11 }}
                >
                  {recordingHotkey === 'pause'
                    ? 'Press key…'
                    : `${formatKeyCodeLabel(config.capture.pauseHotkey)} (${config.capture.pauseHotkey})`}
                </button>
              </div>
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                paddingTop: 8,
                borderTop: '1px solid var(--border-subtle)',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={config.capture.autoFocusNew}
                onChange={(e) => void updateCaptureConfig({ autoFocusNew: e.target.checked })}
              />
              <span>Auto-focus newest screenshot on arrival</span>
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="capture-include-ui-toggle"
                checked={config.capture.includeUi !== false}
                onChange={(e) => void updateCaptureConfig({ includeUi: e.target.checked })}
              />
              <span>Include UI / HUD in screenshots</span>
            </label>

            <button
              className="ghost"
              onClick={() => {
                setRecordingHotkey(null);
                void updateCaptureConfig({
                  silentHotkey: 'Backslash',
                  pauseHotkey: 'F10',
                  autoFocusNew: true,
                  includeUi: true,
                });
                showBanner('Reset capture hotkeys to defaults (\\ / F10)');
              }}
              style={{ justifyContent: 'center', fontSize: 11 }}
            >
              Reset Defaults (\ & F10)
            </button>
          </PopoverMenu>
        </div>
      </div>

      {/* Interactive Canvas Viewport */}
      <div
        ref={stageRef}
        className="backdrop-dark"
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={handleStageMouseUp}
        onMouseLeave={handleStageMouseUp}
        style={{
          position: 'relative',
          flex: 1,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          userSelect: 'none',
          cursor:
            tool === 'pan' || spaceDown || panDragRef.current.active
              ? panDragRef.current.active
                ? 'grabbing'
                : 'grab'
              : 'crosshair',
        }}
      >
        {inspectReadout && compareMode === 'off' && (tool === 'ruler' || tool === 'eyedropper') && (
          <div
            data-testid="capture-inspect-hud-pill"
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              top: inspectReadout && compareMode === 'off' && (tool === 'ruler' || tool === 'eyedropper') ? 48 : 12,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 28,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 999,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-popover)',
              fontSize: 11,
              whiteSpace: 'nowrap',
              maxWidth: 'calc(100% - 20px)',
            }}
          >
            {inspectReadout.swatch && (
              <span
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 3,
                  background: inspectReadout.swatch,
                  border: '1px solid var(--border-strong)',
                  flexShrink: 0,
                }}
              />
            )}
            <span className="mono" style={{ color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {inspectReadout.text}
            </span>
            {inspectReadout.insertValue && (
              <button
                type="button"
                className="active"
                data-testid="capture-inspect-insert-btn"
                onClick={() => {
                  if (!selected) return;
                  const targetAnn = selected.review.annotations?.find((a) => a.id === selectedAnnId) || selected.review.annotations?.[0];
                  if (targetAnn) {
                    const cur = annNoteDraftsRef.current[targetAnn.id] ?? targetAnn.note ?? '';
                    const next = `${cur.trim()}${cur.trim() ? ' ' : ''}[${inspectReadout.insertValue}]`;
                    annNoteDraftsRef.current = { ...annNoteDraftsRef.current, [targetAnn.id]: next };
                    setAnnNoteDrafts((prev) => ({ ...prev, [targetAnn.id]: next }));
                    void ledgerApi.saveCaptureAnnotation({ rel: selected.rel, annotation: { ...targetAnn, note: next } });
                    showBanner(`Inserted ${inspectReadout.insertValue} into ${targetAnn.label}`);
                  } else {
                    const next = `${wholeNoteDraft.trim()}${wholeNoteDraft.trim() ? ' ' : ''}[${inspectReadout.insertValue}]`;
                    setWholeNoteDraft(next);
                    void ledgerApi.setCaptureVerdict({ rel: selected.rel, note: next });
                    showBanner(`Inserted ${inspectReadout.insertValue} into capture note`);
                  }
                }}
                style={{ fontSize: 10.5, padding: '2px 7px' }}
              >
                + Insert into note
              </button>
            )}
          </div>
        )}
        {statusBanner && (
          <div
            data-testid="capture-status-banner"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              top: inspectReadout && compareMode === 'off' && (tool === 'ruler' || tool === 'eyedropper') ? 48 : 12,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 25,
              fontSize: 11.5,
              color: 'var(--status-approved)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-card)',
              borderRadius: 999,
              padding: '4px 11px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              maxWidth: 'calc(100% - 32px)',
              whiteSpace: 'nowrap',
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{statusBanner}</span>
            {statusBannerUndo && (
              <button
                type="button"
                data-testid="capture-banner-undo-btn"
                className="ghost"
                onClick={() => {
                  const fn = statusBannerUndo;
                  setStatusBanner(null);
                  setStatusBannerUndo(null);
                  void fn();
                }}
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  padding: '1px 7px',
                  color: 'var(--accent-text)',
                  borderColor: 'var(--accent-border)',
                  flexShrink: 0,
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
        {!selected ? (
          <div
            style={{
              textAlign: 'center',
              color: 'var(--text-secondary)',
              maxWidth: 380,
              padding: '22px 24px',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 8 }}>
              No Screenshot Selected
            </div>
            <div style={{ fontSize: 12, lineHeight: 1.55 }}>
              Click <strong>Snap Now</strong> while the game is running, press your capture hotkey (
              <span className="kbd">{formatKeyCodeLabel(config.capture.silentHotkey)}</span>), or link an{' '}
              <strong>OBS / screen recorder</strong> folder so new clips appear automatically.
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
              <button
                type="button"
                className="ghost"
                data-testid="captures-empty-watch-folder-btn"
                disabled={pickingWatchDir}
                onClick={() => void handlePickWatchFolder()}
                style={{ fontSize: 12, border: '1px solid var(--border-subtle)' }}
              >
                {watchStatus?.active ? `Watching ${watchStatus.watchDir}` : 'Watch OBS / Video Folder…'}
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => fileInputRef.current?.click()}
                style={{ fontSize: 12, border: '1px solid var(--border-subtle)' }}
              >
                + Import Media
              </button>
            </div>
            {(config.engine === 'unity' || config.assetsDir.startsWith('Assets')) && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, marginTop: 10 }}>
                <button
                  type="button"
                  className="primary"
                  data-testid="captures-scaffold-unity-bridge-btn"
                  disabled={scaffoldingUnityBridge}
                  onClick={async () => {
                    setScaffoldingUnityBridge(true);
                    setUnityScaffoldMsg(null);
                    try {
                      const resp = await fetch('/api/unity/scaffold-bridge', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ bridge: true, tuningSync: false }),
                      });
                      const data = (await resp.json()) as { created?: string[]; skipped?: string[]; error?: string };
                      if (!resp.ok) {
                        setUnityScaffoldMsg(data.error || 'Failed to scaffold MiseBridge.cs');
                      } else if ((data.created?.length || 0) > 0) {
                        setUnityScaffoldMsg(`Created ${data.created!.join(', ')} — attach to a startup GameObject and enter Play Mode.`);
                      } else {
                        setUnityScaffoldMsg('Assets/MiseMaker/MiseBridge.cs already exists in this project.');
                      }
                    } catch (err) {
                      setUnityScaffoldMsg(err instanceof Error ? err.message : String(err));
                    } finally {
                      setScaffoldingUnityBridge(false);
                    }
                  }}
                  style={{ fontSize: 12 }}
                >
                  {scaffoldingUnityBridge ? 'Scaffolding…' : 'Scaffold Assets/MiseMaker/MiseBridge.cs'}
                </button>
                {unityScaffoldMsg && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--status-approved)', maxWidth: 440 }}>
                    {unityScaffoldMsg}
                  </div>
                )}
              </div>
            )}
            {config.engine === 'godot' && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, marginTop: 10 }}>
                <button
                  type="button"
                  className="primary"
                  data-testid="captures-scaffold-godot-bridge-btn"
                  disabled={scaffoldingUnityBridge}
                  onClick={async () => {
                    setScaffoldingUnityBridge(true);
                    setUnityScaffoldMsg(null);
                    try {
                      const resp = await fetch('/api/godot/scaffold-bridge', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ registerAutoload: true }),
                      });
                      const data = (await resp.json()) as { created?: string[]; skipped?: string[]; error?: string };
                      if (!resp.ok) {
                        setUnityScaffoldMsg(data.error || 'Failed to scaffold mise_bridge.gd');
                      } else if ((data.created?.length || 0) > 0) {
                        setUnityScaffoldMsg(`Created ${data.created!.join(', ')} — run the game and press \\ or F10.`);
                      } else {
                        setUnityScaffoldMsg('addons/mise_maker/mise_bridge.gd already exists in this project.');
                      }
                    } catch (err) {
                      setUnityScaffoldMsg(err instanceof Error ? err.message : String(err));
                    } finally {
                      setScaffoldingUnityBridge(false);
                    }
                  }}
                  style={{ fontSize: 12 }}
                >
                  {scaffoldingUnityBridge ? 'Scaffolding…' : 'Scaffold addons/mise_maker/mise_bridge.gd'}
                </button>
                {unityScaffoldMsg && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--status-approved)', maxWidth: 440 }}>
                    {unityScaffoldMsg}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : compareMode !== 'off' && effectiveCompareAfterRel ? (
          (() => {
            const partnerItem = mergedCaptures.find((c) => c.rel === effectiveCompareAfterRel);
            const partnerUrl = captureFileUrl(effectiveCompareAfterRel, partnerItem?.mtimeMs);
            const selectedLabel = stripCaptureExt(selected.name);
            const partnerLabel = stripCaptureExt(
              effectiveCompareAfterRel.split('/').pop() || effectiveCompareAfterRel
            );
            const beforeUrl = compareSwapped ? partnerUrl : imgUrl;
            const afterUrl = compareSwapped ? imgUrl : partnerUrl;
            const beforeLabel = compareSwapped ? partnerLabel : selectedLabel;
            const afterLabel = compareSwapped ? selectedLabel : partnerLabel;
            return (
              <CaptureCompareStage
                mode={compareMode}
                beforeUrl={beforeUrl}
                afterUrl={afterUrl}
                beforeLabel={beforeLabel}
                afterLabel={afterLabel}
                pixelCrisp={pixelCrisp}
                naturalSize={naturalSize}
                effectiveScale={effectiveScale}
                swipePct={swipePct}
                onSwipePctChange={setSwipePct}
                diffThreshold={diffThreshold}
                onDiffThresholdChange={setDiffThreshold}
                blinkShowAfter={blinkShowAfter}
                onToggleBlink={() => setBlinkShowAfter((v) => !v)}
                onionOpacity={onionOpacity}
                onOnionOpacityChange={setOnionOpacity}
              />
            );
          })()
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, maxWidth: '100%', maxHeight: '100%' }}>
          <div
            ref={imgFrameRef}
            data-testid={isSelectedVideo ? 'capture-stage-video' : 'capture-stage-img'}
            style={{
              position: 'relative',
              transform: `translate(${pan.x}px, ${pan.y}px)`,
              width: naturalSize.w ? Math.round(naturalSize.w * effectiveScale) : isSelectedVideo ? Math.min(720, stageSize.w - 40) : 'auto',
              height: naturalSize.h ? Math.round(naturalSize.h * effectiveScale) : isSelectedVideo ? Math.min(405, stageSize.h - 110) : 'auto',
              boxShadow: 'var(--shadow-popover)',
              flexShrink: 0,
              background: isSelectedVideo ? '#0e0d0c' : undefined,
            }}
          >
            {isSelectedVideo ? (
              <video
                ref={videoRef}
                key={selected.rel}
                src={imgUrl}
                preload="metadata"
                playsInline
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget;
                  if (el.videoWidth > 0 && el.videoHeight > 0) {
                    setNaturalSize({ w: el.videoWidth, h: el.videoHeight });
                  }
                  if (Number.isFinite(el.duration)) setVideoDuration(el.duration);
                  el.playbackRate = videoRate;
                }}
                onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
                onPlay={() => setVideoPlaying(true)}
                onPause={() => setVideoPlaying(false)}
                onEnded={() => setVideoPlaying(false)}
                style={{
                  display: 'block',
                  width: '100%',
                  height: '100%',
                  pointerEvents: 'none',
                }}
              />
            ) : (
              <img
                ref={imgRef}
                src={imgUrl}
                alt={selected.name}
                draggable={false}
                className={pixelCrisp ? 'pixelated' : ''}
                onLoad={(e) => {
                  const el = e.currentTarget;
                  setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                }}
                style={{
                  display: 'block',
                  width: '100%',
                  height: '100%',
                  pointerEvents: 'none',
                }}
              />
            )}

            <CaptureMarkupOverlay
              annotations={annotations}
              tool={tool}
              spaceDown={spaceDown}
              showBoxes={showBoxes}
              showOnImageText={showOnImageText}
              selectedAnnId={selectedAnnId}
              hoveredAnnId={hoveredAnnId}
              inlineEditAnnId={inlineEditAnnId}
              annNoteDrafts={annNoteDrafts}
              liveCropOverride={liveCropOverride}
              activeDraft={activeDraft}
              activeDraftWorldLabel={activeDraftWorldLabel}
              rulerLine={tool === 'ruler' ? rulerLine : null}
              naturalSize={naturalSize}
              onSelectAnn={(annId) => setSelectedAnnId(annId)}
              onHoverAnn={(annId) => setHoveredAnnId(annId)}
              onStartMoveRect={(ann, clientX, clientY) => {
                const pt = getNormCoords(clientX, clientY);
                if (!pt) return;
                setDragAction({
                  kind: 'move',
                  annId: ann.id,
                  startX: pt.x,
                  startY: pt.y,
                  orig: { ...ann.crop },
                });
              }}
              onStartResizeRect={(ann, handle, clientX, clientY) => {
                const pt = getNormCoords(clientX, clientY);
                if (!pt) return;
                setDragAction({
                  kind: 'resize',
                  annId: ann.id,
                  handle,
                  startX: pt.x,
                  startY: pt.y,
                  orig: { ...ann.crop },
                });
              }}
              onOpenInlineEdit={(annId) => setInlineEditAnnId(annId)}
              onCloseInlineEdit={() => setInlineEditAnnId(null)}
              onChangeInlineNote={(ann, value) => {
                annNoteDraftsRef.current = { ...annNoteDraftsRef.current, [ann.id]: value };
                setAnnNoteDrafts((prev) => ({ ...prev, [ann.id]: value }));
              }}
              onChangeInlineIntent={(ann, intent) => {
                void ledgerApi.saveCaptureAnnotation({
                  rel: selected.rel,
                  annotation: {
                    ...ann,
                    note: annNoteDraftsRef.current[ann.id] ?? ann.note,
                    intent,
                  },
                });
              }}
              onCommitInlineNote={(ann, value) => {
                const trimmed = value.trim();
                annNoteDraftsRef.current = { ...annNoteDraftsRef.current, [ann.id]: trimmed };
                setAnnNoteDrafts((prev) => ({ ...prev, [ann.id]: trimmed }));
                setInlineEditAnnId(null);
                const nextList = annotations.map((a) => (a.id === ann.id ? { ...a, note: trimmed } : a));
                const mediaSource = selected?.mediaType === 'video' ? videoRef.current : imgRef.current;
                const overviewPngBase64 = renderAnnotatedOverviewPng(mediaSource, nextList, 960);
                void ledgerApi.saveCaptureAnnotation({
                  rel: selected.rel,
                  annotation: { ...ann, note: trimmed },
                  overviewPngBase64,
                });
                showBanner(`Saved ${ann.label}`);
              }}
              onDeleteAnn={(annId) => {
                void ledgerApi.removeCaptureAnnotation(selected.rel, annId);
                if (selectedAnnId === annId) setSelectedAnnId(null);
              }}
            />
          </div>

          {/* Video Transport, Frame Stepper & Annotated Scrubber */}
          {isSelectedVideo && (
            <div
              data-testid="capture-video-transport"
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: 740,
                padding: '9px 12px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                zIndex: 25,
              }}
            >
              {/* Scrubber with clickable annotation timestamp pins */}
              <div
                style={{ position: 'relative', height: 18, display: 'flex', alignItems: 'center', cursor: 'pointer' }}
                onClick={(e) => {
                  if (videoDuration <= 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pct = clamp01((e.clientX - rect.left) / rect.width);
                  seekVideoTo(pct * videoDuration, false);
                }}
              >
                <div
                  style={{
                    width: '100%',
                    height: 5,
                    borderRadius: 99,
                    background: 'var(--bg-input)',
                    border: '1px solid var(--border-subtle)',
                    position: 'relative',
                  }}
                >
                  <div
                    style={{
                      width: `${videoDuration > 0 ? clamp01(videoTime / videoDuration) * 100 : 0}%`,
                      height: '100%',
                      borderRadius: 99,
                      background: 'var(--accent)',
                    }}
                  />
                  {videoDuration > 0 &&
                    annotations
                      .filter((a) => typeof a.timestamp_sec === 'number')
                      .map((a) => {
                        const pct = clamp01((a.timestamp_sec || 0) / videoDuration) * 100;
                        return (
                          <button
                            key={a.id}
                            type="button"
                            title={`${a.label} @ ${formatTimecode(a.timestamp_sec || 0)} — ${a.note || a.category}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedAnnId(a.id);
                              seekVideoTo(a.timestamp_sec || 0, true);
                            }}
                            style={{
                              position: 'absolute',
                              left: `${pct}%`,
                              top: '50%',
                              transform: 'translate(-50%, -50%)',
                              width: 11,
                              height: 11,
                              padding: 0,
                              borderRadius: 99,
                              border: '2px solid var(--bg-elevated)',
                              background: a.status === 'resolved' ? 'var(--status-approved)' : 'var(--accent)',
                            }}
                          />
                        );
                      })}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <button
                    type="button"
                    data-testid="capture-video-play-btn"
                    onClick={toggleVideoPlay}
                    style={{ padding: '3px 9px', fontSize: 11.5 }}
                  >
                    {videoPlaying ? '❚❚ Pause' : '▶ Play'}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    title="Step back 1 frame (,)"
                    onClick={() => stepVideoFrames(-1)}
                    style={{ padding: '3px 7px', fontSize: 11 }}
                  >
                    ◀ -1f
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    title="Step forward 1 frame (.)"
                    onClick={() => stepVideoFrames(1)}
                    style={{ padding: '3px 7px', fontSize: 11 }}
                  >
                    +1f ▶
                  </button>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginLeft: 4 }}>
                    {formatTimecode(videoTime)} / {formatTimecode(videoDuration || selected.meta?.duration_sec || 0)}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Speed:</span>
                  {[0.25, 0.5, 1].map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={videoRate === r ? 'active' : 'ghost'}
                      onClick={() => {
                        setVideoRate(r);
                        if (videoRef.current) videoRef.current.playbackRate = r;
                      }}
                      style={{ padding: '2px 6px', fontSize: 10.5 }}
                    >
                      {r}×
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          </div>
        )}

        {/* Subtle Bottom Instruction Pill */}
        {selected && !isSelectedVideo && (
          <div
            style={{
              position: 'absolute',
              bottom: 10,
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '4px 10px',
              borderRadius: 999,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              boxShadow: 'var(--shadow-card)',
              fontSize: 11,
              color: 'var(--text-secondary)',
              pointerEvents: 'none',
              maxWidth: 'calc(100% - 24px)',
              textAlign: 'center',
            }}
          >
            {tool === 'rect'
              ? 'Drag a Box (X), Circle (O), Arrow (V), Pin (T), or Draw (D) · Click any #N tag to comment · Hold Space to pan'
              : tool === 'pan'
                ? 'Drag to pan · Press X for Box tool'
                : tool === 'ruler'
                  ? 'Drag anywhere to measure pixels (px) · Press X for Box tool'
                  : tool === 'eyedropper'
                    ? 'Click any pixel to sample #hex color · Press X for Box tool'
                    : tool === 'pin'
                      ? 'Click anywhere to drop a numbered Pin annotation · Hold Space to pan'
                      : `Draw ${tool === 'ellipse' ? 'a Circle' : tool === 'arrow' ? 'an Arrow' : 'a Freehand sketch'} to create a numbered annotation · Hold Space to pan`}
          </div>
        )}
      </div>
    </div>
  );

  // RIGHT INSPECTOR & REGION COMMENTS
  const rightPanel = selected ? (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Capture Header & Context Metadata */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              title={selected.name}
              style={{
                fontWeight: 600,
                fontSize: 13,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {selected.name}
            </div>
            <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>
              {naturalSize.w > 0 ? `${naturalSize.w}×${naturalSize.h}` : '…'} ·{' '}
              {new Date(selected.mtimeMs).toLocaleTimeString()}
            </div>
          </div>

          {confirmDeleteRel === selected.rel ? (
            <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
              <button
                onClick={() => void handleDeleteCapture(selected.rel)}
                style={{
                  fontSize: 11,
                  padding: '3px 7px',
                  background: 'rgba(248, 81, 73, 0.2)',
                  borderColor: 'var(--status-redo)',
                  color: 'var(--status-redo)',
                }}
              >
                Confirm
              </button>
              <button
                className="ghost"
                onClick={() => setConfirmDeleteRel(null)}
                style={{ fontSize: 11, padding: '3px 6px' }}
              >
                Cancel
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
              {(() => {
                const openCount = countOpenCaptureIssues(selected.review);
                const archiveBlocked = !selected.archived && openCount > 0;
                return (
                  <button
                    type="button"
                    className="ghost"
                    data-testid="capture-archive-btn"
                    disabled={archiveBlocked}
                    onClick={() => void handleArchiveCapture(selected.rel, !selected.archived)}
                    title={
                      selected.archived
                        ? 'Restore screenshot from _archive'
                        : archiveBlocked
                          ? `Resolve ${openCount} open issue${openCount === 1 ? '' : 's'} before archiving (captures auto-archive when the last issue is resolved)`
                          : 'Move screenshot into _archive'
                    }
                    style={{
                      fontSize: 11,
                      padding: '3px 6px',
                      color: 'var(--text-muted)',
                      opacity: archiveBlocked ? 0.45 : 1,
                    }}
                  >
                    {selected.archived ? 'Restore' : 'Archive'}
                  </button>
                );
              })()}
              <button
                className="ghost"
                onClick={() => setConfirmDeleteRel(selected.rel)}
                title="Delete screenshot and its crops"
                style={{ fontSize: 11, padding: '3px 6px', color: 'var(--text-muted)' }}
              >
                Delete
              </button>
            </div>
          )}
        </div>

        {/* Structured Capture Metadata Card (when .meta.json is present) */}
        {selected.meta && (() => {
          const m = selected.meta!;
          const cam3dPos = extract3DCameraPos(m.camera);
          const cam2d = extract2DCameraMeta(m.camera);
          const playerPos = extractPlayerPosLabel(m.player);
          const sceneLabel = [m.scene || m.level_id, m.room_id].filter(Boolean).join(' / ');
          const extraEntries = m.extra ? Object.entries(m.extra).slice(0, 6) : [];
          const rows: Array<{ k: string; v: string }> = [];
          if (m.engine) rows.push({ k: 'Engine', v: m.engine });
          if (sceneLabel) rows.push({ k: 'Scene', v: sceneLabel });
          if (cam3dPos) {
            rows.push({
              k: 'Camera 3D',
              v: `(${cam3dPos.map((n) => n.toFixed(1)).join(', ')})${typeof m.camera?.fov === 'number' ? ` · FOV ${Math.round(m.camera.fov)}°` : ''}`,
            });
          } else if (cam2d) {
            rows.push({
              k: 'Camera 2D',
              v: `(${Math.round(cam2d.x)}, ${Math.round(cam2d.y)}) · ×${cam2d.zoom.toFixed(2)}`,
            });
          }
          if (m.player) {
            const parts: string[] = [];
            if (playerPos) parts.push(playerPos);
            if (typeof m.player.hp === 'number' && typeof m.player.max_hp === 'number') {
              parts.push(`HP ${Math.round(m.player.hp)}/${Math.round(m.player.max_hp)}`);
            }
            if (m.player.weapon) parts.push(String(m.player.weapon));
            if (m.player.state) parts.push(String(m.player.state));
            if (parts.length > 0) rows.push({ k: 'Player', v: parts.join(' · ') });
          }
          if (m.viewport?.width && m.viewport?.height) {
            rows.push({ k: 'Viewport', v: `${m.viewport.width}×${m.viewport.height}` });
          }
          if (Array.isArray(m.entities) && m.entities.length > 0) {
            rows.push({ k: 'Entities', v: `${m.entities.length} tracked` });
          }
          if (extraEntries.length > 0) {
            rows.push({
              k: 'Context',
              v: extraEntries.map(([ek, ev]) => `${ek}=${formatMetaExtraValue(ev)}`).join(' · '),
            });
          }
          if (m.source && m.source !== 'unknown') {
            rows.push({
              k: 'Captured',
              v: `${m.source}${m.paused_on_capture ? ' (paused)' : ''}${typeof m.fps === 'number' ? ` · ${Math.round(m.fps)}fps` : ''}`,
            });
          }

          return (
            <div
              data-testid="capture-metadata-card"
              style={{
                padding: '9px 10px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span className="section-heading">Capture Metadata</span>
                  {m.git?.head && (
                    <span className="pill pill-unreviewed mono" style={{ fontSize: 10, padding: '0 5px' }} title={m.git.branch ? `Branch: ${m.git.branch}` : undefined}>
                      git {m.git.head}{m.git.dirty ? '*' : ''}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    void copyClipboardText(JSON.stringify(m, null, 2));
                    setMetaCopied(true);
                    window.setTimeout(() => setMetaCopied(false), 1600);
                  }}
                  style={{ fontSize: 10.5, padding: '1px 6px' }}
                >
                  {metaCopied ? 'Copied ✓' : 'Copy JSON'}
                </button>
              </div>
              {rows.length > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: '76px minmax(0, 1fr)', gap: '4px 8px', fontSize: 11.5 }}>
                  {rows.map((r) => (
                    <React.Fragment key={r.k}>
                      <span style={{ color: 'var(--text-muted)' }}>{r.k}</span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-primary)', wordBreak: 'break-word' }}>
                        {r.v}
                      </span>
                    </React.Fragment>
                  ))}
                </div>
              )}
              {m.logs_tail && m.logs_tail.length > 0 && (
                <Disclosure
                  title={`Runtime logs (${m.logs_tail.length}${m.logs_tail.some((l) => l.level === 'error') ? ' · errors' : ''})`}
                  defaultOpen={false}
                >
                  <div
                    className="mono"
                    style={{
                      marginTop: 4,
                      padding: '6px 8px',
                      borderRadius: 4,
                      background: 'var(--bg-input)',
                      fontSize: 10.5,
                      maxHeight: 130,
                      overflow: 'auto',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    {m.logs_tail.map((line, li) => (
                      <div
                        key={li}
                        style={{
                          color:
                            line.level === 'error'
                              ? 'var(--status-redo)'
                              : line.level === 'warn'
                                ? 'var(--accent-text)'
                                : 'var(--text-secondary)',
                          wordBreak: 'break-word',
                        }}
                      >
                        [{line.level}] {line.text}
                      </div>
                    ))}
                  </div>
                </Disclosure>
              )}
              {m.repro && (
                <span
                  data-testid="capture-repro-pill"
                  className="pill pill-unreviewed"
                  style={{ alignSelf: 'flex-start', marginTop: 2 }}
                >
                  Repro State{m.repro.seed !== undefined ? ` · seed ${m.repro.seed}` : ''}
                </span>
              )}
            </div>
          );
        })()}

        {selected.meta?.repro && (
          <div
            style={{
              padding: '7px 9px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <Disclosure title="Repro State Snapshot" defaultOpen={false}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6 }}>
                {selected.meta.repro.replay_cmd && (
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-primary)' }}>
                    {selected.meta.repro.replay_cmd}
                  </div>
                )}
                <pre
                  className="mono"
                  style={{
                    margin: 0,
                    padding: 7,
                    fontSize: 10.5,
                    maxHeight: 140,
                    overflow: 'auto',
                    background: 'var(--bg-input)',
                    borderRadius: 4,
                    color: 'var(--text-secondary)',
                  }}
                >
                  {JSON.stringify(selected.meta.repro, null, 2)}
                </pre>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    void copyClipboardText(JSON.stringify(selected.meta!.repro, null, 2));
                    setReproCopied(true);
                    window.setTimeout(() => setReproCopied(false), 1600);
                  }}
                  style={{ fontSize: 10.5, padding: '2px 8px', alignSelf: 'flex-start' }}
                >
                  {reproCopied ? 'Copied Repro JSON ✓' : 'Copy Repro JSON'}
                </button>
              </div>
            </Disclosure>
          </div>
        )}
      </div>

      {/* Whole-Capture Agent Fix Re-Verify Banner */}
      <AgentFixBanner
        status={selected.review.status}
        agentFix={selected.review.agent_fix}
        compact
        approveLabel="Resolve"
        onApprove={() => void setWholeStatus('approved', 'Marked Resolved')}
        onReopen={() => void setWholeStatus('edit', 'Re-opened — moved back to Open')}
        onCompareCapture={(verCap) => openCompare(verCap, 'swipe')}
      />

      {/* Inline Undo Bar for Whole-Capture Actions */}
      {wholeUndo && wholeUndo.rel === selected.rel && (
        <div
          data-testid="capture-whole-undo-bar"
          style={{
            padding: '7px 10px',
            borderRadius: 'var(--radius-md)',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{wholeUndo.label}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="capture-whole-undo-btn"
              onClick={() => void handleUndoWhole()}
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '3px 9px',
                background: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--accent-text)',
              }}
            >
              Undo
            </button>
            <button
              type="button"
              className="ghost"
              aria-label="Dismiss undo notice"
              onClick={() => setWholeUndo(null)}
              style={{ fontSize: 11, padding: '2px 5px', color: 'var(--text-muted)' }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Whole-Frame Status & General Note */}
      <div
        style={{
          padding: 12,
          borderRadius: 'var(--radius-md)',
          background: 'var(--bg-elevated)',
          boxShadow: 'var(--shadow-card)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {(() => {
          const wholeStatus: ReviewStatus =
            selected.review.status === 'unreviewed' && hasWholeCaptureTask(selected.review)
              ? 'edit'
              : selected.review.status === 'redo'
                ? 'edit'
                : selected.review.status === 'deferred'
                  ? 'unreviewed'
                  : selected.review.status;
          const openCropCount = annotations.filter((a) => a.status === 'open').length;

          return (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="section-heading">
                  {isSelectedVideo ? 'Whole-Video Feedback' : 'Whole-Screenshot Feedback'}
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <VoiceInputButton
                    compact
                    testId="capture-whole-voice-btn"
                    targetRef={wholeNoteInputRef}
                    onTranscript={(spoken) => {
                      const nextVal = appendTranscript(wholeNoteDraft, spoken);
                      setWholeNoteDraft(nextVal);
                      void ledgerApi.setCaptureVerdict({ rel: selected.rel, note: nextVal });
                    }}
                  />
                  <span className={`pill pill-${wholeStatus}`}>{formatCaptureStatus(wholeStatus)}</span>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <button
                  type="button"
                  className="triage-btn"
                  data-verdict="open"
                  data-selected={wholeStatus === 'edit' ? 'true' : 'false'}
                  onClick={() => {
                    void setWholeStatus('edit');
                    wholeNoteInputRef.current?.focus();
                  }}
                >
                  <span>Open</span>
                  <span className="kbd">E</span>
                </button>
                <button
                  type="button"
                  className="triage-btn"
                  data-verdict="resolved"
                  data-selected={wholeStatus === 'approved' ? 'true' : 'false'}
                  onClick={() => void setWholeStatus('approved')}
                >
                  <span>{wholeStatus === 'approved' ? 'Resolved' : 'Resolve'}</span>
                  <span className="kbd">A</span>
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Agent mode</span>
                <FeedbackIntentToggle
                  value={selected.review.intent === 'discuss' ? 'discuss' : 'implement'}
                  onChange={(next) => void ledgerApi.setCaptureVerdict({ rel: selected.rel, intent: next })}
                  size="xs"
                  testIdPrefix="capture-whole-intent"
                />
              </div>

              <textarea
                ref={wholeNoteInputRef}
                rows={2}
                data-testid="capture-whole-note-input"
                value={wholeNoteDraft}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setWholeNoteDraft(nextVal);
                  if (wholeNoteSaveTimerRef.current !== null) {
                    window.clearTimeout(wholeNoteSaveTimerRef.current);
                  }
                  const targetRel = selected.rel;
                  const commit = () => {
                    void ledgerApi.setCaptureVerdict({ rel: targetRel, note: nextVal });
                  };
                  pendingWholeNoteSaveRef.current = commit;
                  wholeNoteSaveTimerRef.current = window.setTimeout(() => {
                    wholeNoteSaveTimerRef.current = null;
                    pendingWholeNoteSaveRef.current = null;
                    commit();
                  }, 400);
                }}
                onBlur={() => {
                  if (wholeNoteSaveTimerRef.current !== null) {
                    window.clearTimeout(wholeNoteSaveTimerRef.current);
                    wholeNoteSaveTimerRef.current = null;
                  }
                  pendingWholeNoteSaveRef.current = null;
                  if (wholeNoteDraft !== (selected.review.note || '')) {
                    void ledgerApi.setCaptureVerdict({ rel: selected.rel, note: wholeNoteDraft });
                  }
                }}
                placeholder={
                  selected.review.intent === 'discuss'
                    ? isSelectedVideo
                      ? 'Issue or question about the whole video to spar about first…'
                      : 'Issue or question about the whole screenshot to spar about first…'
                    : isSelectedVideo
                      ? 'Feedback for the whole video clip (opens a task for the agent)…'
                      : 'Feedback for the whole screenshot (opens a task for the agent)…'
                }
                style={{ width: '100%', fontSize: 12, resize: 'vertical' }}
              />

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {wholeStatus === 'approved' && openCropCount > 0
                    ? `Whole-frame resolved · ${openCropCount} cropped region${openCropCount === 1 ? '' : 's'} still open`
                    : 'Tracked as its own task alongside cropped regions'}
                </span>
                {(wholeNoteDraft.trim() || hasWholeCaptureTask(selected.review)) && (
                  <button
                    type="button"
                    className="btn-remove-ghost"
                    onClick={() => {
                      if (wholeNoteSaveTimerRef.current !== null) {
                        window.clearTimeout(wholeNoteSaveTimerRef.current);
                        wholeNoteSaveTimerRef.current = null;
                      }
                      pendingWholeNoteSaveRef.current = null;
                      setWholeUndo({
                        rel: selected.rel,
                        label: 'Cleared whole-screenshot note',
                        snapshot: {
                          ...selected.review,
                          tags: [...(selected.review.tags || [])],
                          annotations: selected.review.annotations || [],
                          ...(selected.review.agent_fix ? { agent_fix: { ...selected.review.agent_fix } } : {}),
                          ...(selected.review.previous_agent_fixes?.length
                            ? { previous_agent_fixes: selected.review.previous_agent_fixes.map((f) => ({ ...f })) }
                            : {}),
                        },
                      });
                      setWholeNoteDraft('');
                      void ledgerApi.setCaptureVerdict({
                        rel: selected.rel,
                        status: 'unreviewed',
                        note: '',
                        tags: [],
                        intent: 'implement',
                      });
                    }}
                    style={{ fontSize: 11, padding: '2px 7px' }}
                  >
                    Clear note
                  </button>
                )}
              </div>

              {/* Preserved Previous Agent Reply (remains visible after Re-open / Resolve) */}
              {wholeStatus !== 're-review' &&
                selected.review.previous_agent_fixes &&
                selected.review.previous_agent_fixes.length > 0 && (() => {
                  const history = selected.review.previous_agent_fixes!;
                  const latest: AgentFixMetadata = history[history.length - 1];
                  const older = history.slice(0, -1).reverse();
                  const latestTime = latest.addressed_at
                    ? new Date(latest.addressed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : '';
                  return (
                    <div
                      data-testid="capture-whole-prev-reply"
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border-subtle)',
                        borderLeft: '2px solid var(--accent-cyan-border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                            Previous agent reply
                          </span>
                          {latestTime && (
                            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                              {latestTime}
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          {latest.verification_capture && (
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => openCompare(latest.verification_capture!, 'swipe')}
                              style={{ fontSize: 10.5, padding: '1px 6px', color: 'var(--accent-cyan)' }}
                            >
                              Compare
                            </button>
                          )}
                          <button
                            type="button"
                            className="ghost"
                            data-testid="capture-whole-restore-verify"
                            onClick={() => void handleRestoreWholeToVerify()}
                            style={{ fontSize: 10.5, padding: '1px 6px', color: 'var(--text-tertiary)' }}
                          >
                            Restore to verify
                          </button>
                        </div>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                        {latest.summary}
                      </div>
                      {older.length > 0 && (
                        <Disclosure title={`Earlier replies (${older.length})`} defaultOpen={false}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
                            {older.map((fx, idx) => (
                              <div
                                key={`${fx.addressed_at}-${idx}`}
                                style={{
                                  fontSize: 11,
                                  color: 'var(--text-tertiary)',
                                  paddingTop: idx > 0 ? 4 : 0,
                                  borderTop: idx > 0 ? '1px solid var(--border-subtle)' : undefined,
                                }}
                              >
                                {fx.addressed_at && (
                                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', marginRight: 6 }}>
                                    {new Date(fx.addressed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                  </span>
                                )}
                                {fx.summary}
                              </div>
                            ))}
                          </div>
                        </Disclosure>
                      )}
                    </div>
                  );
                })()}

              {selected.review.replies && selected.review.replies.length > 0 && (
                <ReviewReplyThread
                  replies={selected.review.replies}
                  showPreviousFixes={false}
                  compact
                  onDeleteReply={(rep) => {
                    const asInbox = {
                      uid: `capture:${selected.rel}`,
                      bucket: selected.review.status === 're-review' ? 're-verify' : 'agent',
                      section: 'capture_reviews',
                      tabId: 'captures',
                      sectionLabel: 'Captures',
                      key: selected.rel,
                      title: selected.rel,
                      status: selected.review.status,
                      note: selected.review.note || '',
                      tags: selected.review.tags || [],
                      captureRel: selected.rel,
                    } as const;
                    void ledgerApi.deleteInboxItemReply(asInbox, rep.id);
                  }}
                />
              )}
            </>
          );
        })()}
      </div>

      {/* Cropped Region Annotations */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 12 }}>Cropped Regions ({annotations.length})</strong>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Drag on image to add</span>
        </div>

        {annotations.length === 0 ? (
          <div
            style={{
              padding: 14,
              borderRadius: 'var(--radius-md)',
              border: '1px dashed var(--border-strong)',
              color: 'var(--text-muted)',
              fontSize: 12,
              lineHeight: 1.5,
              textAlign: 'center',
            }}
          >
            Click and drag anywhere on the screenshot to crop a section and leave a comment for the
            agent.
          </div>
        ) : (
          annotations.map((ann) => {
            const isSel = selectedAnnId === ann.id;
            const pxW = Math.round(ann.crop.w * naturalSize.w);
            const pxH = Math.round(ann.crop.h * naturalSize.h);
            const noteVal = annNoteDrafts[ann.id] ?? ann.note ?? '';
            const mergedAnn = (patch: Partial<CaptureAnnotation>): CaptureAnnotation => ({
              ...ann,
              note: annNoteDraftsRef.current[ann.id] ?? noteVal,
              ...patch,
            });

            const saveNote = (explicitText?: string) => {
              const existingTimer = noteSaveTimersRef.current[ann.id];
              if (existingTimer) {
                window.clearTimeout(existingTimer);
                delete noteSaveTimersRef.current[ann.id];
              }
              delete pendingAnnSavesRef.current[ann.id];
              const nextText = explicitText ?? annNoteDraftsRef.current[ann.id] ?? noteVal;
              if (nextText !== ann.note) {
                void ledgerApi.saveCaptureAnnotation({
                  rel: selected.rel,
                  annotation: mergedAnn({ note: nextText }),
                });
              }
            };

            const scheduleSaveNote = (nextText: string) => {
              const existingTimer = noteSaveTimersRef.current[ann.id];
              if (existingTimer) window.clearTimeout(existingTimer);
              const targetRel = selected.rel;
              const payloadAnn = mergedAnn({ note: nextText });
              const commit = () => {
                void ledgerApi.saveCaptureAnnotation({
                  rel: targetRel,
                  annotation: payloadAnn,
                });
              };
              pendingAnnSavesRef.current[ann.id] = commit;
              noteSaveTimersRef.current[ann.id] = window.setTimeout(() => {
                delete noteSaveTimersRef.current[ann.id];
                delete pendingAnnSavesRef.current[ann.id];
                commit();
              }, 400);
            };

            return (
              <div
                key={ann.id}
                data-ann-card-id={ann.id}
                onMouseEnter={() => setHoveredAnnId(ann.id)}
                onMouseLeave={() => setHoveredAnnId((cur) => (cur === ann.id ? null : cur))}
                onClick={() => {
                  setSelectedAnnId(ann.id);
                  if (isSelectedVideo && typeof ann.timestamp_sec === 'number') {
                    seekVideoTo(ann.timestamp_sec, true);
                  }
                }}
                onContextMenu={(e) => {
                  setSelectedAnnId(ann.id);
                  const nextStatus = ann.status === 'open' ? 'resolved' : 'open';
                  ctxMenu.openMenu(
                    e,
                    [
                      {
                        id: 'toggle-status',
                        label: ann.status === 'open' ? 'Mark Resolved' : 'Re-Open Annotation',
                        onSelect: () =>
                          void handleSaveAnnotationStatus(
                            selected.rel,
                            ann,
                            mergedAnn({ status: nextStatus }),
                            nextStatus === 'resolved' ? `Marked ${ann.label} Resolved` : undefined
                          ),
                      },
                      ...(ann.world_pos
                        ? [
                            {
                              id: 'copy-world',
                              label: `Copy World (${Math.round(ann.world_pos.x)}, ${Math.round(ann.world_pos.y)})`,
                              onSelect: () =>
                                void copyClipboardText(
                                  `(${Math.round(ann.world_pos!.x)}, ${Math.round(ann.world_pos!.y)})`
                                ),
                            },
                          ]
                        : []),
                      {
                        id: 'delete-ann',
                        label: 'Delete Annotation',
                        confirmLabel: 'Click again to delete',
                        danger: true,
                        separatorBefore: true,
                        onSelect: async () => {
                          await ledgerApi.removeCaptureAnnotation(selected.rel, ann.id);
                          if (selectedAnnId === ann.id) setSelectedAnnId(null);
                        },
                      },
                    ],
                    ann.label
                  );
                }}
                style={{
                  padding: 10,
                  borderRadius: 'var(--radius-md)',
                  background: isSel ? 'var(--bg-hover)' : 'var(--bg-elevated)',
                  border: `1px solid ${isSel ? 'var(--accent)' : 'var(--border-subtle)'}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        padding: '1px 6px',
                        borderRadius: 4,
                        background:
                          ann.status === 'resolved'
                            ? 'var(--status-approved)'
                            : ann.agent_fix?.summary
                              ? 'var(--accent-cyan)'
                              : 'var(--accent)',
                        color:
                          ann.status === 'resolved' ? 'var(--status-approved-ink)' : 'var(--accent-ink)',
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      {ann.label}
                    </span>
                    <span className="pill pill-unreviewed" style={{ fontSize: 10, padding: '0 5px' }}>
                      {formatAnnotationShapeLabel(ann.shape)}
                    </span>
                    <FeedbackIntentBadge
                      intent={ann.intent}
                      compact
                      testId={`capture-ann-discuss-badge-${ann.id}`}
                    />
                    {typeof ann.timestamp_sec === 'number' && (
                      <span className="pill pill-unreviewed mono" style={{ fontSize: 10, padding: '0px 5px' }}>
                        @ {formatTimecode(ann.timestamp_sec)}
                      </span>
                    )}
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {naturalSize.w ? `${pxW}×${pxH}px` : `${Math.round(ann.crop.w * 100)}%×${Math.round(ann.crop.h * 100)}%`}
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <button
                      type="button"
                      className="ghost"
                      title={`Edit ${ann.label} comment directly on the screenshot`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedAnnId(ann.id);
                        setInlineEditAnnId(ann.id);
                      }}
                      style={{ fontSize: 10.5, padding: '2px 5px' }}
                    >
                      💬
                    </button>
                    <button
                      className="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        const nextStatus = ann.status === 'open' ? 'resolved' : 'open';
                        void handleSaveAnnotationStatus(
                          selected.rel,
                          ann,
                          mergedAnn({ status: nextStatus }),
                          nextStatus === 'resolved' ? `Marked ${ann.label} Resolved` : undefined
                        );
                      }}
                      style={{
                        fontSize: 10,
                        padding: '2px 7px',
                        color:
                          ann.status === 'resolved'
                            ? 'var(--status-approved)'
                            : 'var(--status-edit)',
                      }}
                    >
                      {ann.status === 'resolved' ? 'Resolved' : 'Open'}
                    </button>
                    <button
                      className="ghost"
                      title="Delete crop region"
                      onClick={(e) => {
                        e.stopPropagation();
                        void ledgerApi.removeCaptureAnnotation(selected.rel, ann.id);
                        if (selectedAnnId === ann.id) setSelectedAnnId(null);
                      }}
                      style={{ fontSize: 11, padding: '2px 5px', color: 'var(--text-muted)' }}
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {ann.status === 'open' && ann.agent_fix?.summary && (
                  <AgentFixBanner
                    status="re-review"
                    agentFix={ann.agent_fix}
                    compact
                    approveLabel="Resolve"
                    onApprove={() => {
                      void handleSaveAnnotationStatus(
                        selected.rel,
                        ann,
                        mergedAnn({ status: 'resolved' }),
                        `Marked ${ann.label} Resolved`
                      );
                    }}
                    onReopen={() => {
                      setAnnUndo((prev) => ({
                        ...prev,
                        [ann.id]: {
                          rel: selected.rel,
                          label: `Re-opened ${ann.label} — moved back to Open`,
                          snapshot: { ...ann },
                        },
                      }));
                      void ledgerApi.saveCaptureAnnotation({
                        rel: selected.rel,
                        annotation: mergedAnn({ status: 'open' }),
                        clearAgentFix: true,
                      });
                    }}
                    onCompareCapture={(verCap) => openCompare(verCap, 'swipe')}
                  />
                )}

                {annUndo[ann.id] && annUndo[ann.id].rel === selected.rel && (
                  <div
                    data-testid={`capture-crop-undo-bar-${ann.id}`}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border-strong)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{annUndo[ann.id].label}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        data-testid={`capture-crop-undo-btn-${ann.id}`}
                        onClick={() => void handleUndoAnnotation(ann.id)}
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          padding: '2px 8px',
                          background: 'var(--accent-soft)',
                          borderColor: 'var(--accent-border)',
                          color: 'var(--accent-text)',
                        }}
                      >
                        Undo
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() =>
                          setAnnUndo((prev) => {
                            const next = { ...prev };
                            delete next[ann.id];
                            return next;
                          })
                        }
                        style={{ fontSize: 10.5, padding: '1px 4px', color: 'var(--text-muted)' }}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                )}

                {!(ann.status === 'open' && ann.agent_fix?.summary) &&
                  ann.previous_agent_fixes &&
                  ann.previous_agent_fixes.length > 0 && (() => {
                    const history = ann.previous_agent_fixes!;
                    const latest = history[history.length - 1];
                    const older = history.slice(0, -1).reverse();
                    const latestTime = latest.addressed_at
                      ? new Date(latest.addressed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                      : '';
                    return (
                      <div
                        data-testid={`capture-crop-prev-reply-${ann.id}`}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          padding: '7px 9px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-input)',
                          border: '1px solid var(--border-subtle)',
                          borderLeft: '2px solid var(--accent-cyan-border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                            Previous agent reply
                            {latestTime && (
                              <span className="mono" style={{ fontWeight: 400, fontSize: 10, color: 'var(--text-muted)', marginLeft: 5 }}>
                                {latestTime}
                              </span>
                            )}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            {latest.verification_capture && (
                              <button
                                type="button"
                                className="ghost"
                                onClick={() => openCompare(latest.verification_capture!, 'swipe')}
                                style={{ fontSize: 10, padding: '1px 5px', color: 'var(--accent-cyan)' }}
                              >
                                Compare
                              </button>
                            )}
                            <button
                              type="button"
                              className="ghost"
                              data-testid={`capture-crop-restore-verify-${ann.id}`}
                              onClick={() => void handleRestoreAnnotationToVerify(ann)}
                              style={{ fontSize: 10, padding: '1px 5px', color: 'var(--text-tertiary)' }}
                            >
                              Restore to verify
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                          {latest.summary}
                        </div>
                        {older.length > 0 && (
                          <Disclosure title={`Earlier replies (${older.length})`} defaultOpen={false}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 4 }}>
                              {older.map((fx, idx) => (
                                <div key={`${fx.addressed_at}-${idx}`} style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                                  {fx.summary}
                                </div>
                              ))}
                            </div>
                          </Disclosure>
                        )}
                      </div>
                    );
                  })()}

                {ann.replies && ann.replies.length > 0 && (
                  <ReviewReplyThread
                    replies={ann.replies}
                    showPreviousFixes={false}
                    compact
                    onDeleteReply={(rep) => {
                      const asInbox = {
                        uid: `capture_ann:${selected.rel}:${ann.id}`,
                        bucket: ann.agent_fix?.summary ? 're-verify' : 'agent',
                        section: 'capture_annotation',
                        tabId: 'captures',
                        sectionLabel: 'Captures',
                        key: selected.rel,
                        title: selected.rel,
                        status: ann.status,
                        note: ann.note || '',
                        tags: ann.tags || [],
                        captureRel: selected.rel,
                        annotation: ann,
                      } as const;
                      void ledgerApi.deleteInboxItemReply(asInbox, rep.id);
                    }}
                  />
                )}

                {/* Cropped Cutout Thumbnail (or Before/After pair when verification_capture exists) */}
                {ann.agent_fix?.verification_capture && ann.crop_image ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <div
                      style={{
                        borderRadius: 4,
                        overflow: 'hidden',
                        background: '#080a0e',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <img
                        src={`/api/files/capture/${ann.crop_image}?v=${cropVersion}`}
                        alt={`Before ${ann.label}`}
                        className={pixelCrisp ? 'pixelated' : ''}
                        style={{ width: '100%', height: 76, objectFit: 'contain', display: 'block' }}
                      />
                      <div className="mono" style={{ padding: '2px 5px', fontSize: 9.5, color: 'var(--accent-text)', background: 'var(--bg-input)' }}>
                        BEFORE
                      </div>
                    </div>
                    <button
                      type="button"
                      className="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        openCompare(ann.agent_fix!.verification_capture!, 'diff');
                      }}
                      title="Open Pixel Diff compare"
                      style={{
                        padding: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'stretch',
                        borderRadius: 4,
                        overflow: 'hidden',
                        background: '#080a0e',
                        border: '1px solid var(--status-approved-border)',
                      }}
                    >
                      <img
                        src={captureFileUrl(ann.agent_fix.verification_capture)}
                        alt={`After ${ann.label}`}
                        className={pixelCrisp ? 'pixelated' : ''}
                        style={{ width: '100%', height: 76, objectFit: 'cover', display: 'block' }}
                      />
                      <div className="mono" style={{ padding: '2px 5px', fontSize: 9.5, color: 'var(--status-approved)', background: 'var(--bg-input)', textAlign: 'left' }}>
                        AFTER · Diff →
                      </div>
                    </button>
                  </div>
                ) : ann.crop_image ? (
                  <div
                    style={{
                      width: '100%',
                      maxHeight: 130,
                      borderRadius: 4,
                      overflow: 'hidden',
                      background: '#080a0e',
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: 4,
                    }}
                  >
                    <img
                      src={`/api/files/capture/${ann.crop_image}?v=${cropVersion}`}
                      alt={`Crop ${ann.label}`}
                      className={pixelCrisp ? 'pixelated' : ''}
                      style={{
                        maxWidth: '100%',
                        maxHeight: 120,
                        objectFit: 'contain',
                        display: 'block',
                      }}
                    />
                  </div>
                ) : null}

                {/* Matched DOM / UI Hit-Test Chips */}
                {ann.ui_hits && ann.ui_hits.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>DOM:</span>
                    {ann.ui_hits.map((hit) => (
                      <span
                        key={hit}
                        className="mono"
                        style={{
                          fontSize: 10,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: 'var(--bg-input)',
                          border: '1px solid var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {hit}
                      </span>
                    ))}
                  </div>
                )}

                {/* Category Select + Agent Mode Toggle + Voice Dictation */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <select
                    value={ann.category}
                    onChange={(e) =>
                      void ledgerApi.saveCaptureAnnotation({
                        rel: selected.rel,
                        annotation: mergedAnn({ category: e.target.value }),
                      })
                    }
                    style={{ flex: 1, minWidth: 96, fontSize: 12 }}
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <FeedbackIntentToggle
                    value={ann.intent === 'discuss' ? 'discuss' : 'implement'}
                    onChange={(next) =>
                      void ledgerApi.saveCaptureAnnotation({
                        rel: selected.rel,
                        annotation: mergedAnn({ intent: next }),
                      })
                    }
                    size="xs"
                    stopPropagation
                    testIdPrefix={`capture-ann-intent-${ann.id}`}
                  />
                  <VoiceInputButton
                    compact
                    testId={`capture-crop-voice-btn-${ann.id}`}
                    onTranscript={(spoken) => {
                      const current = annNoteDraftsRef.current[ann.id] ?? noteVal;
                      const nextText = appendTranscript(current, spoken);
                      annNoteDraftsRef.current = { ...annNoteDraftsRef.current, [ann.id]: nextText };
                      setAnnNoteDrafts((prev) => ({ ...prev, [ann.id]: nextText }));
                      saveNote(nextText);
                      annInputRefs.current[ann.id]?.focus();
                    }}
                  />
                </div>

                {/* Comment Textarea */}
                <textarea
                  ref={(el) => {
                    if (el) annInputRefs.current[ann.id] = el;
                    else delete annInputRefs.current[ann.id];
                  }}
                  rows={3}
                  value={noteVal}
                  onChange={(e) => {
                    const nextText = e.target.value;
                    annNoteDraftsRef.current = { ...annNoteDraftsRef.current, [ann.id]: nextText };
                    setAnnNoteDrafts((prev) => ({ ...prev, [ann.id]: nextText }));
                    scheduleSaveNote(nextText);
                  }}
                  onBlur={() => saveNote()}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      saveNote(e.currentTarget.value);
                      e.currentTarget.blur();
                      showBanner(`Saved ${ann.label}`);
                    }
                  }}
                  placeholder={
                    ann.intent === 'discuss'
                      ? 'Describe an issue or question to spar about before implementing… (Cmd+Enter saves)'
                      : "Describe what's wrong or what should change here… (Cmd+Enter saves)"
                  }
                  style={{ width: '100%', fontSize: 12, resize: 'vertical' }}
                />

                {/* Reference Images Strip & Projected World Coordinates */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {(ann.reference_images || []).length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {(ann.reference_images || []).map((refRel) => (
                        <div
                          key={refRel}
                          style={{
                            position: 'relative',
                            width: 56,
                            height: 40,
                            borderRadius: 4,
                            overflow: 'hidden',
                            border: '1px solid var(--border-strong)',
                            background: 'var(--bg-input)',
                          }}
                        >
                          <img
                            src={captureFileUrl(refRel)}
                            alt="Reference"
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                          <button
                            type="button"
                            className="ghost"
                            title="Remove reference image"
                            onClick={(e) => {
                              e.stopPropagation();
                              void ledgerApi.removeCaptureReference(selected.rel, ann.id, refRel);
                            }}
                            style={{
                              position: 'absolute',
                              top: 1,
                              right: 1,
                              padding: '0 3px',
                              fontSize: 9,
                              lineHeight: '14px',
                              background: 'rgba(18,17,16,0.85)',
                              color: '#f4efe6',
                              borderRadius: 3,
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                      paddingTop: 4,
                      borderTop: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ann.world_pos_3d
                        ? `3D (${ann.world_pos_3d[0]}, ${ann.world_pos_3d[1]}, ${ann.world_pos_3d[2]})`
                        : ann.world_pos
                          ? `world (${ann.world_pos.x}, ${ann.world_pos.y})`
                          : `${Math.round(ann.crop.w * (naturalSize.w || 100))}×${Math.round(ann.crop.h * (naturalSize.h || 100))}${naturalSize.w ? 'px' : '%'}`}
                      {ann.nearby_entities?.length ? ` · ${ann.nearby_entities[0]}` : ''}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      {(ann.reference_images?.length || 0) < 4 && (
                        <button
                          type="button"
                          className="ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            pendingRefAnnIdRef.current = ann.id;
                            refInputRef.current?.click();
                          }}
                          title="Attach a reference image (or Cmd+V while focused in this card)"
                          style={{ fontSize: 10, padding: '2px 5px' }}
                        >
                          + Ref
                        </button>
                      )}
                      {ann.world_pos && selected.meta?.level_id && (
                        <button
                          className={ann.linked_pin_id ? 'active' : 'ghost'}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handlePromoteToWorldPin(ann);
                          }}
                          style={{ fontSize: 10, padding: '2px 6px' }}
                        >
                          {ann.linked_pin_id ? 'Pinned ✓' : 'Pin on World'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  ) : (
    <div style={{ padding: 16, color: 'var(--text-muted)', fontSize: 12 }}>
      Select a screenshot to inspect metadata and annotate cropped regions.
    </div>
  );

  return (
    <>
      <input
        ref={refInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          const annId = pendingRefAnnIdRef.current;
          pendingRefAnnIdRef.current = null;
          if (file && annId) void handleAttachRefFile(annId, file);
          e.target.value = '';
        }}
      />
      <SplitInspector
        left={leftPanel}
        center={centerPanel}
        right={rightPanel}
        leftWidth={280}
        rightWidth={360}
      />
      {selected && (
        <Lightbox
          open={lightboxOpen}
          onClose={() => setLightboxOpen(false)}
          imageUrl={imgUrl}
          title={`${selected.name} (${naturalSize.w}×${naturalSize.h})`}
          tilePreview={false}
          onToggleTilePreview={() => {}}
          backdrop={lightboxBackdrop}
          onBackdropChange={setLightboxBackdrop}
        />
      )}
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
