import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentFixBanner } from '../design/AgentFixBanner.tsx';
import type { StageBackdrop } from '../design/CanvasStage.tsx';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { Lightbox } from '../design/Lightbox.tsx';
import { PopoverMenu } from '../design/PopoverMenu.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { useHotkeys } from '../design/useHotkeys.ts';
import type {
  CaptureAnnotation,
  CaptureCropRect,
  CaptureGalleryItem,
  CaptureMeta,
  CaptureSessionSummary,
  ReviewStatus,
} from '../shared/types.ts';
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

const QUICK_TAGS = [
  'clipping',
  'misaligned',
  'seam',
  'too dark',
  'wrong sprite',
  'hitbox',
  'z-order',
  'scale',
];

const QUICK_TAGS_3D = [
  'clipping',
  'lighting',
  'scale',
  'camera-angle',
  'collider',
  'material',
  'ui-overlap',
  'too dark',
];

function stripCaptureExt(nameOrRel: string): string {
  return nameOrRel.replace(/\.[^.]+$/, '');
}

function captureFileUrl(rel: string, cacheBust?: string | number): string {
  const encoded = rel.split('/').map(encodeURIComponent).join('/');
  return cacheBust !== undefined ? `/api/files/capture/${encoded}?t=${cacheBust}` : `/api/files/capture/${encoded}`;
}

type FilterMode = 'all' | 'unreviewed' | 'open' | 'approved';
type StageTool = 'crop' | 'pan';
type CompareMode = 'off' | 'swipe' | 'side-by-side';
type DragAction =
  | { kind: 'new'; startX: number; startY: number; curX: number; curY: number }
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

function is3DCameraMeta(cam: CaptureMeta['camera'] | null | undefined): boolean {
  return Boolean(cam && Array.isArray(cam.position) && cam.position.length >= 3);
}

function extract2DCameraMeta(
  cam: CaptureMeta['camera'] | null | undefined
): { x: number; y: number; zoom: number } | null {
  if (!cam || is3DCameraMeta(cam)) return null;
  const pos = Array.isArray(cam.position) ? (cam.position as unknown as number[]) : null;
  const x = typeof cam.x === 'number' ? cam.x : pos && pos.length === 2 && typeof pos[0] === 'number' ? pos[0] : null;
  const y = typeof cam.y === 'number' ? cam.y : pos && pos.length === 2 && typeof pos[1] === 'number' ? pos[1] : null;
  if (x === null || y === null) return null;
  const zoom = typeof cam.zoom === 'number' && Number.isFinite(cam.zoom) && cam.zoom > 0 ? cam.zoom : 1;
  return { x, y, zoom };
}

function projectCropContext(
  crop: CaptureCropRect,
  meta: CaptureMeta | null,
  naturalSize: { w: number; h: number }
): { worldPos: { x: number; y: number } | null; nearbyEntities: string[] } {
  const cam2d = extract2DCameraMeta(meta?.camera);
  if (!cam2d) {
    return { worldPos: null, nearbyEntities: [] };
  }
  const vpW = meta?.viewport?.width || naturalSize.w || 1120;
  const vpH = meta?.viewport?.height || naturalSize.h || 640;
  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;
  const wx = Math.round((cam2d.x + (cx - 0.5) * vpW * cam2d.zoom) * 10) / 10;
  const wy = Math.round((cam2d.y - (cy - 0.5) * vpH * cam2d.zoom) * 10) / 10;

  const nearby: Array<{ label: string; dist: number }> = [];
  for (const ent of meta?.entities || []) {
    if (typeof ent.x !== 'number' || typeof ent.y !== 'number') continue;
    const dx = ent.x - wx;
    const dy = ent.y - wy;
    const dist = Math.hypot(dx, dy);
    if (dist <= 160) {
      nearby.push({ label: `${ent.id} (${ent.kind})`, dist });
    }
  }
  nearby.sort((a, b) => a.dist - b.dist);
  return {
    worldPos: { x: wx, y: wy },
    nearbyEntities: nearby.slice(0, 3).map((e) => e.label),
  };
}

function renderCropToPngBase64(
  img: HTMLImageElement | null,
  crop: CaptureCropRect
): string | undefined {
  if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return undefined;
  }
  const sx = Math.max(0, Math.floor(crop.x * img.naturalWidth));
  const sy = Math.max(0, Math.floor(crop.y * img.naturalHeight));
  const sw = Math.max(
    2,
    Math.min(img.naturalWidth - sx, Math.round(crop.w * img.naturalWidth))
  );
  const sh = Math.max(
    2,
    Math.min(img.naturalHeight - sy, Math.round(crop.h * img.naturalHeight))
  );
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) return undefined;
  ctx2d.imageSmoothingEnabled = false;
  ctx2d.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  try {
    return canvas.toDataURL('image/png');
  } catch {
    return undefined;
  }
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
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [collapsedSessions, setCollapsedSessions] = useState<Set<string>>(new Set());
  const ctxMenu = useContextMenu();
  const [loading, setLoading] = useState(true);
  const [selectedRel, setSelectedRel] = useState<string>('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!navigationTarget || navigationTarget.tabId !== 'captures' || !navigationTarget.key) return;
    const raw = navigationTarget.key.replace(/^docs\/captures\//, '');
    const match = captures.find((c) => c.rel === raw || c.rel === navigationTarget.key || c.name === raw);
    if (match) {
      setFilterMode('all');
      setSearch('');
      setSelectedRel(match.rel);
    }
  }, [navigationTarget, captures]);
  const [tool, setTool] = useState<StageTool>('crop');
  const [showBoxes, setShowBoxes] = useState(true);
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
  const [confirmDeleteRel, setConfirmDeleteRel] = useState<string | null>(null);
  const [recordingHotkey, setRecordingHotkey] = useState<'silent' | 'pause' | null>(null);
  const [compareMode, setCompareMode] = useState<CompareMode>('off');
  const [compareAfterRel, setCompareAfterRel] = useState<string>('');
  const [compareSwapped, setCompareSwapped] = useState(false);
  const [swipePct, setSwipePct] = useState<number>(50);
  const [recapturing, setRecapturing] = useState(false);
  const [reproCopied, setReproCopied] = useState(false);

  // Local editable drafts for smooth typing
  const [wholeNoteDraft, setWholeNoteDraft] = useState('');
  const [annNoteDrafts, setAnnNoteDrafts] = useState<Record<string, string>>({});

  const searchRef = useRef<HTMLInputElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgFrameRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const annInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const annNoteDraftsRef = useRef<Record<string, string>>({});
  const noteSaveTimersRef = useRef<Record<string, number>>({});
  const panDragRef = useRef<{ active: boolean; sx: number; sy: number; px: number; py: number }>({
    active: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
  });
  const knownRelsRef = useRef<Set<string>>(new Set());
  const autoFocusRef = useRef<boolean>(config.capture?.autoFocusNew ?? true);

  useEffect(() => {
    autoFocusRef.current = config.capture?.autoFocusNew ?? true;
  }, [config.capture?.autoFocusNew]);

  const showBanner = useCallback((msg: string) => {
    setStatusBanner(msg);
    window.setTimeout(() => {
      setStatusBanner((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const fetchCaptures = useCallback(
    async (preferRel?: string, fromLiveEvent = false) => {
      try {
        const resp = await fetch(`/api/captures${showArchived ? '?includeArchived=1' : ''}`);
        if (!resp.ok) return;
        const data = (await resp.json()) as {
          captures: CaptureGalleryItem[];
          sessions?: CaptureSessionSummary[];
          activeSession?: string;
          archivedSessionCount?: number;
        };
        const list = data.captures || [];
        const prevKnown = knownRelsRef.current;
        const brandNew = list.find((c) => !prevKnown.has(c.rel));
        knownRelsRef.current = new Set(list.map((c) => c.rel));

        setCaptures(list);
        setSessions(data.sessions || []);
        if (typeof data.activeSession === 'string') setActiveSession(data.activeSession);
        if (typeof data.archivedSessionCount === 'number') setArchivedSessionCount(data.archivedSessionCount);
        setSelectedRel((cur) => {
          if (preferRel && list.some((c) => c.rel === preferRel)) return preferRel;
          if (fromLiveEvent && autoFocusRef.current && brandNew) {
            showBanner(`New capture: ${brandNew.name}`);
            return brandNew.rel;
          }
          if (cur && list.some((c) => c.rel === cur)) return cur;
          return list[0]?.rel || '';
        });
      } finally {
        setLoading(false);
      }
    },
    [showBanner, showArchived]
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

  // Initial load + SSE live feed + focus refresh
  useEffect(() => {
    void fetchCaptures();

    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/captures/events');
      es.addEventListener('capture', (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as { type?: string; rel?: string };
          void fetchCaptures(
            payload.type === 'added_or_updated' && autoFocusRef.current ? payload.rel : undefined,
            true
          );
        } catch {
          void fetchCaptures(undefined, true);
        }
      });
    } catch {
      // SSE fallback handled by focus listener
    }

    const onFocus = () => void fetchCaptures();
    window.addEventListener('focus', onFocus);
    return () => {
      es?.close();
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

  const filteredCaptures = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mergedCaptures.filter((c) => {
      const openAnns = (c.review.annotations || []).filter((a) => a.status === 'open').length;
      if (filterMode === 'unreviewed' && c.review.status !== 'unreviewed') return false;
      if (
        filterMode === 'open' &&
        openAnns === 0 &&
        c.review.status !== 'edit' &&
        c.review.status !== 'redo' &&
        c.review.status !== 're-review'
      ) {
        return false;
      }
      if (filterMode === 'approved' && c.review.status !== 'approved') return false;
      if (!q) return true;
      const hay = [
        c.rel,
        c.name,
        c.meta?.level_id || '',
        c.meta?.room_id || '',
        c.review.note || '',
        ...(c.review.annotations || []).map((a) => `${a.category} ${a.note} ${a.tags.join(' ')}`),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [mergedCaptures, filterMode, search]);

  const selected = useMemo(
    () =>
      filteredCaptures.find((c) => c.rel === selectedRel) ||
      mergedCaptures.find((c) => c.rel === selectedRel) ||
      filteredCaptures[0] ||
      null,
    [filteredCaptures, mergedCaptures, selectedRel]
  );

  // Sync note drafts when switching screenshots
  useEffect(() => {
    setSelectedAnnId(null);
    setConfirmDeleteRel(null);
    setPan({ x: 0, y: 0 });
    setFitMode(true);
    setCompareMode('off');
    setSwipePct(50);
    setWholeNoteDraft(selected?.review.note || '');
    const map: Record<string, string> = {};
    for (const a of selected?.review.annotations || []) {
      map[a.id] = a.note || '';
    }
    setAnnNoteDrafts(map);
  }, [selected?.rel]);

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
    (targetAfterRel?: string, mode: 'swipe' | 'side-by-side' = 'swipe') => {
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
    setRecapturing(true);
    try {
      const cam2d = extract2DCameraMeta(selected.meta?.camera);
      if (bevyApi.connected && cam2d) {
        await bevyApi.teleportCamera(cam2d.x, cam2d.y, cam2d.zoom);
      }
      const resp = await fetch('/api/captures/snap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: `verify_${selected.name.replace(/\.[^.]+$/, '')}`,
          pause: false,
        }),
      });
      if (!resp.ok) {
        showBanner('Live re-capture failed (is the game bridge connected?)');
        return;
      }
      const data = (await resp.json()) as { rel?: string };
      await fetchCaptures(selected.rel, false);
      if (data.rel) {
        setCompareAfterRel(data.rel);
        setCompareMode('swipe');
        setSwipePct(50);
        showBanner(`Captured verification frame: ${data.rel}`);
      }
    } finally {
      setRecapturing(false);
    }
  }, [selected, bevyApi, fetchCaptures, showBanner]);

  useEffect(() => {
    annNoteDraftsRef.current = annNoteDrafts;
  }, [annNoteDrafts]);

  useEffect(() => {
    return () => {
      for (const t of Object.values(noteSaveTimersRef.current)) {
        window.clearTimeout(t);
      }
    };
  }, []);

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
          body: JSON.stringify({ pause }),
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
        setSpaceDown(true);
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

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    recordingHotkey,
    updateCaptureConfig,
    config.capture.silentHotkey,
    config.capture.pauseHotkey,
    bevyApi.connected,
    handleSnap,
    showBanner,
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
    async (status: ReviewStatus) => {
      if (!selected) return;
      await ledgerApi.setCaptureVerdict({ rel: selected.rel, status });
    },
    [selected, ledgerApi]
  );

  useHotkeys(
    {
      j: () => stepSelection(1),
      ArrowDown: () => stepSelection(1),
      k: () => stepSelection(-1),
      ArrowUp: () => stepSelection(-1),
      a: () => void setWholeStatus('approved'),
      e: () => void setWholeStatus('edit'),
      r: () => void setWholeStatus('redo'),
      d: () => void setWholeStatus('deferred'),
      x: () => setTool('crop'),
      h: () => setTool('pan'),
      f: () => {
        if (selected) setLightboxOpen((v) => !v);
      },
      '/': () => searchRef.current?.focus(),
    },
    !lightboxOpen && !recordingHotkey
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
      existingAnn?: CaptureAnnotation
    ) => {
      const cropPngBase64 = renderCropToPngBase64(imgRef.current, crop);
      const { worldPos, nearbyEntities } = projectCropContext(
        crop,
        selected?.meta || null,
        naturalSize
      );
      const saved = await ledgerApi.saveCaptureAnnotation({
        rel,
        annotation: existingAnn
          ? {
              ...existingAnn,
              crop,
              world_pos: worldPos,
              nearby_entities: nearbyEntities,
            }
          : {
              crop,
              category: 'visual',
              tags: [],
              note: '',
              status: 'open',
              world_pos: worldPos,
              nearby_entities: nearbyEntities,
            },
        cropPngBase64,
      });
      setCropVersion((v) => v + 1);
      if (saved) {
        setSelectedAnnId(saved.id);
        if (!existingAnn) {
          setAnnNoteDrafts((prev) => ({ ...prev, [saved.id]: saved.note || '' }));
          window.requestAnimationFrame(() => {
            annInputRefs.current[saved.id]?.focus();
          });
        }
      }
    },
    [ledgerApi, selected?.meta, naturalSize]
  );

  // Stage pointer handlers (Pan & Draw/Move/Resize Crop)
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
    e.preventDefault();
    setDragAction({ kind: 'new', startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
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

    if (dragAction.kind === 'new') {
      setDragAction({ ...dragAction, curX: pt.x, curY: pt.y });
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

    if (dragAction.kind === 'new') {
      const x = Math.min(dragAction.startX, dragAction.curX);
      const y = Math.min(dragAction.startY, dragAction.curY);
      const w = Math.abs(dragAction.curX - dragAction.startX);
      const h = Math.abs(dragAction.curY - dragAction.startY);
      setDragAction(null);
      // Require meaningful drag (> ~8px in natural image or > 1% of frame)
      const pxW = w * (naturalSize.w || 1000);
      const pxH = h * (naturalSize.h || 600);
      if (pxW >= 8 && pxH >= 8) {
        void commitAnnotationCrop(selected.rel, { x, y, w, h });
      }
      return;
    }

    if (
      (dragAction.kind === 'move' || dragAction.kind === 'resize') &&
      liveCropOverride
    ) {
      const ann = (selected.review.annotations || []).find((a) => a.id === dragAction.annId);
      const nextCrop = liveCropOverride.crop;
      setDragAction(null);
      setLiveCropOverride(null);
      if (ann) {
        void commitAnnotationCrop(selected.rel, nextCrop, ann);
      }
      return;
    }

    setDragAction(null);
    setLiveCropOverride(null);
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const base = effectiveScale;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const next = Math.max(0.25, Math.min(8, Number((base * factor).toFixed(3))));
    setFitMode(false);
    setZoom(next);
  };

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

  const activeDraftRect: CaptureCropRect | null = useMemo(() => {
    if (!dragAction || dragAction.kind !== 'new') return null;
    return {
      x: Math.min(dragAction.startX, dragAction.curX),
      y: Math.min(dragAction.startY, dragAction.curY),
      w: Math.abs(dragAction.curX - dragAction.startX),
      h: Math.abs(dragAction.curY - dragAction.startY),
    };
  }, [dragAction]);

  const activeDraftWorld = useMemo(() => {
    if (!activeDraftRect || !selected?.meta?.camera) return null;
    return projectCropContext(activeDraftRect, selected.meta, naturalSize).worldPos;
  }, [activeDraftRect, selected?.meta, naturalSize]);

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

  // LEFT FILMSTRIP
  const leftPanel = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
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
            className="primary"
            disabled={!bevyApi.connected || snapping}
            onClick={() => void handleSnap(false)}
            title={
              bevyApi.connected
                ? `Capture live frame (${formatKeyCodeLabel(config.capture.silentHotkey)})`
                : 'Press Play in top bar to capture live frames'
            }
            style={{ flex: 1, justifyContent: 'center', fontSize: 12 }}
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

        <div style={{ display: 'flex', gap: 4 }}>
          {(
            [
              ['all', `All (${mergedCaptures.length})`],
              ['unreviewed', 'New'],
              ['open', 'Open'],
              ['approved', 'Clean'],
            ] as Array<[FilterMode, string]>
          ).map(([mode, label]) => (
            <button
              key={mode}
              className={filterMode === mode ? 'active' : 'ghost'}
              onClick={() => setFilterMode(mode)}
              style={{
                flex: 1,
                justifyContent: 'center',
                padding: '3px 4px',
                fontSize: 11,
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <button
            type="button"
            className="ghost"
            data-testid="captures-new-session-btn"
            onClick={() => void handleNewSession()}
            title="Start a fresh capture session folder inside docs/captures/"
            style={{ fontSize: 11, padding: '3px 7px' }}
          >
            + New Session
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
          const groupOpenCount = grp.items.reduce(
            (acc, c) => acc + (c.review.annotations || []).filter((a) => a.status === 'open').length,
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
                  {groupOpenCount > 0 && (
                    <span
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
                  const openCount = (cap.review.annotations || []).filter((a) => a.status === 'open').length;
                  const totalAnns = (cap.review.annotations || []).length;
                  const sourceLabel =
                    cap.meta?.source === 'hotkey'
                      ? 'Playtest'
                      : cap.meta?.source === 'studio'
                      ? 'Live Snap'
                      : cap.name.startsWith('playtest_')
                      ? 'Playtest'
                      : 'View';

                  return (
                    <button
                      key={cap.rel}
                      onClick={() => setSelectedRel(cap.rel)}
                      onContextMenu={(e) => {
                        setSelectedRel(cap.rel);
                        ctxMenu.openMenu(
                          e,
                          [
                            {
                              id: 'approve',
                              label: 'Approve',
                              shortcut: 'A',
                              checked: cap.review.status === 'approved',
                              onSelect: () => ledgerApi.setCaptureVerdict({ rel: cap.rel, status: 'approved' }),
                            },
                            {
                              id: 'edit',
                              label: 'Tweak',
                              shortcut: 'E',
                              checked: cap.review.status === 'edit',
                              onSelect: () => ledgerApi.setCaptureVerdict({ rel: cap.rel, status: 'edit' }),
                            },
                            {
                              id: 'redo',
                              label: 'Replace',
                              shortcut: 'R',
                              checked: cap.review.status === 'redo',
                              onSelect: () => ledgerApi.setCaptureVerdict({ rel: cap.rel, status: 'redo' }),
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
                              id: 'delete',
                              label: 'Delete Capture',
                              confirmLabel: 'Click again to delete',
                              danger: true,
                              separatorBefore: true,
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
                        background: isSel ? 'var(--bg-hover)' : 'var(--bg-elevated)',
                        borderColor: isSel ? 'var(--accent)' : 'var(--border-subtle)',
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
                        <img
                          src={captureFileUrl(cap.rel, cap.mtimeMs)}
                          alt={cap.name}
                          className="pixelated"
                          loading="lazy"
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        />
                        <span
                          style={{
                            position: 'absolute',
                            top: 4,
                            left: 4,
                            fontSize: 9,
                            fontWeight: 600,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: 'rgba(20, 19, 18, 0.84)',
                            color: '#f4efe6',
                          }}
                        >
                          {sourceLabel}
                        </span>
                        {openCount > 0 && (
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
                        )}
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {cap.name}
                        </span>
                        <span className={`pill pill-${cap.review.status}`} style={{ flexShrink: 0 }}>
                          {cap.review.status}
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
          minHeight: 38,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '5px 8px',
          padding: '5px 8px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          flexShrink: 0,
          minWidth: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, minWidth: 0 }}>
          {compareMode === 'off' ? (
            <>
              <button
                className={tool === 'crop' ? 'active' : 'ghost'}
                onClick={() => setTool('crop')}
                title="Drag anywhere on screenshot to crop & comment (X)"
                style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
              >
                ⬚ Crop
              </button>
              <button
                className={tool === 'pan' ? 'active' : 'ghost'}
                onClick={() => setTool('pan')}
                title="Drag to pan canvas (H or hold Space)"
                style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
              >
                ✋ Pan
              </button>
              <span style={{ width: 1, height: 15, background: 'var(--border-subtle)', margin: '0 2px', flexShrink: 0 }} />
              <button
                className={showBoxes ? 'active' : 'ghost'}
                onClick={() => setShowBoxes((v) => !v)}
                style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
              >
                Boxes ({annotations.length})
              </button>
            </>
          ) : null}
          <button
            className={pixelCrisp ? 'active' : 'ghost'}
            onClick={() => setPixelCrisp((v) => !v)}
            title="Toggle crisp nearest-neighbor pixel rendering"
            style={{ fontSize: 11, padding: '3px 7px', whiteSpace: 'nowrap' }}
          >
            Crisp
          </button>

          {selected && (mergedCaptures.length > 1 || Boolean(suggestedAfterRel)) && (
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
                  color: compareMode !== 'off' ? 'var(--accent-cyan)' : undefined,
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
                    style={{ fontSize: 11, padding: '2px 6px', maxWidth: 165, textOverflow: 'ellipsis' }}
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

          {bevyApi.connected && selected && (
            <button
              type="button"
              className="ghost"
              disabled={recapturing}
              onClick={() => void handleRecaptureAndCompare()}
              title="Re-capture at saved camera pose and open Before/After comparison"
              style={{ fontSize: 11, padding: '3px 8px', color: 'var(--accent-cyan)', whiteSpace: 'nowrap' }}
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
                style={{ fontSize: 11, padding: '4px 8px', color: 'var(--accent-cyan)', whiteSpace: 'nowrap' }}
              >
                ⌖ Teleport Camera
              </button>
            )}

          {statusBanner && (
            <span
              style={{
                marginLeft: 6,
                fontSize: 11,
                color: 'var(--accent-cyan)',
                background: 'rgba(88, 209, 235, 0.1)',
                border: '1px solid rgba(88, 209, 235, 0.25)',
                borderRadius: 999,
                padding: '2px 8px',
              }}
            >
              {statusBanner}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className={fitMode ? 'active' : 'ghost'}
            onClick={() => {
              setFitMode(true);
              setPan({ x: 0, y: 0 });
            }}
            style={{ fontSize: 11, padding: '4px 7px' }}
          >
            Fit
          </button>
          {[1, 2, 4].map((z) => (
            <button
              key={z}
              className={!fitMode && Math.abs(zoom - z) < 0.05 ? 'active' : 'ghost'}
              onClick={() => {
                setFitMode(false);
                setZoom(z);
              }}
              style={{ fontSize: 11, padding: '4px 6px' }}
            >
              {z}×
            </button>
          ))}
          {selected && (
            <button
              className="ghost"
              onClick={() => setLightboxOpen(true)}
              title="Fullscreen preview (F)"
              style={{ fontSize: 11, padding: '4px 7px' }}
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

            <button
              className="ghost"
              onClick={() => {
                setRecordingHotkey(null);
                void updateCaptureConfig({
                  silentHotkey: 'Backslash',
                  pauseHotkey: 'F10',
                  autoFocusNew: true,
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
        onWheel={handleStageWheel}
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
        {!selected ? (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', maxWidth: 360, padding: 24 }}>
            <div style={{ fontSize: 15, color: 'var(--text-secondary)', marginBottom: 8 }}>
              No Screenshot Selected
            </div>
            <div style={{ fontSize: 12, lineHeight: 1.55 }}>
              Click <strong>Snap Now</strong> while the game is running, press your capture hotkey (
              <span className="kbd">{formatKeyCodeLabel(config.capture.silentHotkey)}</span>), or drop
              PNGs into <code className="mono">{config.capturesDir}</code>.
            </div>
          </div>
        ) : compareMode !== 'off' && effectiveCompareAfterRel ? (
          (() => {
            const partnerUrl = `/api/files/capture/${effectiveCompareAfterRel
              .split('/')
              .map(encodeURIComponent)
              .join('/')}`;
            const selectedLabel = stripCaptureExt(selected.name);
            const partnerLabel = stripCaptureExt(effectiveCompareAfterRel);
            const beforeUrl = compareSwapped ? partnerUrl : imgUrl;
            const afterUrl = compareSwapped ? imgUrl : partnerUrl;
            const beforeLabel = compareSwapped ? partnerLabel : selectedLabel;
            const afterLabel = compareSwapped ? selectedLabel : partnerLabel;
            if (compareMode === 'side-by-side') {
              return (
                <div
                  data-testid="capture-compare-side"
                  style={{
                    width: '100%',
                    height: '100%',
                    padding: 16,
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 12,
                    alignItems: 'center',
                    justifyItems: 'center',
                    overflow: 'auto',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: '100%', alignItems: 'center' }}>
                    <span className="pill pill-edit" style={{ fontSize: 10 }}>
                      BEFORE · {beforeLabel}
                    </span>
                    <img
                      src={beforeUrl}
                      alt={`Before: ${beforeLabel}`}
                      className={pixelCrisp ? 'pixelated' : ''}
                      style={{ maxWidth: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border-strong)' }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: '100%', alignItems: 'center' }}>
                    <span
                      className="pill"
                      style={{
                        fontSize: 10,
                        background: 'rgba(88, 209, 235, 0.2)',
                        color: 'var(--accent-cyan)',
                        borderColor: 'rgba(88, 209, 235, 0.45)',
                      }}
                    >
                      AFTER · {afterLabel}
                    </span>
                    <img
                      src={afterUrl}
                      alt={`After: ${afterLabel}`}
                      className={pixelCrisp ? 'pixelated' : ''}
                      style={{ maxWidth: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: 6, border: '1px solid rgba(88, 209, 235, 0.5)' }}
                    />
                  </div>
                </div>
              );
            }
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
                    boxShadow: '0 16px 48px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(88, 209, 235, 0.35)',
                    overflow: 'hidden',
                    userSelect: 'none',
                  }}
                >
                  {/* Before (left/full base) */}
                  <img
                    src={beforeUrl}
                    alt={`Before: ${beforeLabel}`}
                    draggable={false}
                    className={pixelCrisp ? 'pixelated' : ''}
                    style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }}
                  />
                  {/* After (right reveal clipped by swipePct) */}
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
                  {/* Divider line */}
                  <div
                    style={{
                      position: 'absolute',
                      top: 0,
                      bottom: 0,
                      left: `${swipePct}%`,
                      width: 2,
                      background: 'var(--accent-cyan)',
                      boxShadow: '0 0 10px rgba(88, 209, 235, 0.8)',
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
                      background: 'rgba(13, 15, 20, 0.85)',
                      color: 'var(--status-edit)',
                      border: '1px solid rgba(210, 153, 34, 0.5)',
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
                      background: 'rgba(13, 15, 20, 0.85)',
                      color: 'var(--accent-cyan)',
                      border: '1px solid rgba(88, 209, 235, 0.5)',
                    }}
                  >
                    AFTER · {afterLabel}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 420 }}>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--status-edit)' }}>
                    Before
                  </span>
                  <input
                    data-testid="capture-compare-slider"
                    type="range"
                    min={0}
                    max={100}
                    value={swipePct}
                    onChange={(e) => setSwipePct(Number(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--accent-cyan)' }}>
                    After ({100 - swipePct}%)
                  </span>
                </div>
              </div>
            );
          })()
        ) : (
          <div
            ref={imgFrameRef}
            data-testid="capture-stage-img"
            style={{
              position: 'relative',
              transform: `translate(${pan.x}px, ${pan.y}px)`,
              width: naturalSize.w ? Math.round(naturalSize.w * effectiveScale) : 'auto',
              height: naturalSize.h ? Math.round(naturalSize.h * effectiveScale) : 'auto',
              boxShadow: 'var(--shadow-popover)',
              flexShrink: 0,
            }}
          >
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

            {/* Existing Crop Boxes Overlay */}
            {showBoxes &&
              annotations.map((ann) => {
                const crop =
                  liveCropOverride?.annId === ann.id ? liveCropOverride.crop : ann.crop;
                const isSel = selectedAnnId === ann.id;
                const isHov = hoveredAnnId === ann.id;
                const borderCol =
                  ann.status === 'resolved'
                    ? 'var(--status-approved)'
                    : isSel
                    ? '#ffb86c'
                    : 'var(--accent)';

                return (
                  <div
                    key={ann.id}
                    onMouseEnter={() => setHoveredAnnId(ann.id)}
                    onMouseLeave={() => setHoveredAnnId((cur) => (cur === ann.id ? null : cur))}
                    onMouseDown={(e) => {
                      if (tool === 'pan' || spaceDown || e.button !== 0) return;
                      e.stopPropagation();
                      setSelectedAnnId(ann.id);
                      const pt = getNormCoords(e.clientX, e.clientY);
                      if (!pt) return;
                      setDragAction({
                        kind: 'move',
                        annId: ann.id,
                        startX: pt.x,
                        startY: pt.y,
                        orig: { ...ann.crop },
                      });
                    }}
                    style={{
                      position: 'absolute',
                      left: `${crop.x * 100}%`,
                      top: `${crop.y * 100}%`,
                      width: `${crop.w * 100}%`,
                      height: `${crop.h * 100}%`,
                      border: `2px solid ${borderCol}`,
                      background: isSel
                        ? 'rgba(244, 196, 48, 0.16)'
                        : isHov
                        ? 'rgba(244, 196, 48, 0.11)'
                        : 'rgba(244, 196, 48, 0.05)',
                      boxShadow: isSel
                        ? '0 0 0 1px rgba(0,0,0,0.7), inset 0 0 0 1px rgba(0,0,0,0.35)'
                        : '0 0 0 1px rgba(0,0,0,0.6)',
                      cursor: tool === 'crop' && !spaceDown ? 'move' : 'inherit',
                      zIndex: isSel ? 12 : 8,
                    }}
                  >
                    <span
                      style={{
                        position: 'absolute',
                        top: -19,
                        left: -2,
                        padding: '1px 6px',
                        borderRadius: '3px 3px 3px 0',
                        background: borderCol,
                        color: '#0b0d10',
                        fontSize: 10,
                        fontWeight: 700,
                        whiteSpace: 'nowrap',
                        pointerEvents: 'none',
                      }}
                    >
                      {ann.label} {ann.category}
                    </span>

                    {/* 4 Corner Resize Handles when selected */}
                    {isSel &&
                      tool === 'crop' &&
                      !spaceDown &&
                      (['nw', 'ne', 'sw', 'se'] as const).map((handle) => (
                        <div
                          key={handle}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            const pt = getNormCoords(e.clientX, e.clientY);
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
                          style={{
                            position: 'absolute',
                            width: 10,
                            height: 10,
                            background: '#fff',
                            border: `2px solid ${borderCol}`,
                            borderRadius: 2,
                            left: handle.includes('w') ? -6 : undefined,
                            right: handle.includes('e') ? -6 : undefined,
                            top: handle.includes('n') ? -6 : undefined,
                            bottom: handle.includes('s') ? -6 : undefined,
                            cursor: `${handle}-resize`,
                            zIndex: 20,
                          }}
                        />
                      ))}
                  </div>
                );
              })}

            {/* Active Marquee Crop Preview */}
            {activeDraftRect && (
              <>
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    background: 'rgba(5, 7, 10, 0.48)',
                    pointerEvents: 'none',
                    zIndex: 15,
                    clipPath: `polygon(
                      0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%,
                      ${activeDraftRect.x * 100}% ${activeDraftRect.y * 100}%,
                      ${activeDraftRect.x * 100}% ${(activeDraftRect.y + activeDraftRect.h) * 100}%,
                      ${(activeDraftRect.x + activeDraftRect.w) * 100}% ${(activeDraftRect.y + activeDraftRect.h) * 100}%,
                      ${(activeDraftRect.x + activeDraftRect.w) * 100}% ${activeDraftRect.y * 100}%,
                      ${activeDraftRect.x * 100}% ${activeDraftRect.y * 100}%
                    )`,
                  }}
                />
                <div
                  style={{
                    position: 'absolute',
                    left: `${activeDraftRect.x * 100}%`,
                    top: `${activeDraftRect.y * 100}%`,
                    width: `${activeDraftRect.w * 100}%`,
                    height: `${activeDraftRect.h * 100}%`,
                    border: '2px dashed var(--accent)',
                    boxShadow: '0 0 0 1px rgba(0,0,0,0.8)',
                    pointerEvents: 'none',
                    zIndex: 16,
                  }}
                >
                  <span
                    className="mono"
                    style={{
                      position: 'absolute',
                      bottom: -22,
                      left: 0,
                      padding: '2px 6px',
                      borderRadius: 4,
                      background: 'rgba(11, 13, 16, 0.92)',
                      border: '1px solid var(--border-strong)',
                      color: 'var(--text-primary)',
                      fontSize: 10,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {Math.round(activeDraftRect.w * naturalSize.w)}×
                    {Math.round(activeDraftRect.h * naturalSize.h)} px
                    {activeDraftWorld ? ` · world (${activeDraftWorld.x}, ${activeDraftWorld.y})` : ''}
                  </span>
                </div>
              </>
            )}
          </div>
        )}

        {/* Subtle Bottom Instruction Pill */}
        {selected && (
          <div
            style={{
              position: 'absolute',
              bottom: 10,
              left: '50%',
              transform: 'translateX(-50%)',
              padding: '4px 10px',
              borderRadius: 999,
              background: 'rgba(13, 15, 20, 0.85)',
              border: '1px solid var(--border-subtle)',
              fontSize: 11,
              color: 'var(--text-secondary)',
              pointerEvents: 'none',
            }}
          >
            {tool === 'crop'
              ? 'Drag on screenshot to crop & comment · Hold Space to pan · Scroll to zoom'
              : 'Drag to pan · Press X to switch back to Crop tool'}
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
            <button
              className="ghost"
              onClick={() => setConfirmDeleteRel(selected.rel)}
              title="Delete screenshot and its crops"
              style={{ fontSize: 11, padding: '3px 6px', color: 'var(--text-muted)' }}
            >
              Delete
            </button>
          )}
        </div>

        {/* Engine Metadata Chips (when .meta.json is present) */}
        {selected.meta && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {(selected.meta.level_id || selected.meta.scene) && (
              <span className="pill pill-unreviewed">
                Scene: {selected.meta.level_id || selected.meta.scene}
                {selected.meta.room_id ? ` / ${selected.meta.room_id}` : ''}
              </span>
            )}
            {is3DCameraMeta(selected.meta.camera) ? (
              <span className="pill pill-unreviewed mono">
                Cam3D ({selected.meta.camera!.position!.map((n) => Number(n).toFixed(1)).join(', ')})
                {typeof selected.meta.camera!.fov === 'number' ? ` · FOV ${Math.round(selected.meta.camera!.fov)}°` : ''}
              </span>
            ) : (() => {
              const cam2d = extract2DCameraMeta(selected.meta.camera);
              if (!cam2d) return null;
              return (
                <span className="pill pill-unreviewed mono">
                  Cam2D ({Math.round(cam2d.x)}, {Math.round(cam2d.y)})
                  {` ×${cam2d.zoom.toFixed(2)}`}
                </span>
              );
            })()}
            {selected.meta.player &&
              (typeof selected.meta.player.hp === 'number' || Array.isArray(selected.meta.player.world_pos)) && (
                <span className="pill pill-unreviewed">
                  {typeof selected.meta.player.hp === 'number' && typeof selected.meta.player.max_hp === 'number'
                    ? `HP ${Math.round(selected.meta.player.hp)}/${Math.round(selected.meta.player.max_hp)}`
                    : ''}
                  {selected.meta.player.weapon
                    ? `${typeof selected.meta.player.hp === 'number' ? ' · ' : ''}${selected.meta.player.weapon}`
                    : ''}
                  {!selected.meta.player.weapon &&
                  typeof selected.meta.player.hp !== 'number' &&
                  Array.isArray(selected.meta.player.world_pos)
                    ? `Player (${selected.meta.player.world_pos.map((n) => Number(n).toFixed(1)).join(', ')})`
                    : ''}
                </span>
              )}
            {selected.meta.repro && (
              <span
                data-testid="capture-repro-pill"
                className="pill"
                style={{
                  background: 'rgba(88, 209, 235, 0.16)',
                  color: 'var(--accent-cyan)',
                  borderColor: 'rgba(88, 209, 235, 0.4)',
                }}
              >
                Repro State{selected.meta.repro.seed !== undefined ? ` · seed ${selected.meta.repro.seed}` : ''}
              </span>
            )}
          </div>
        )}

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
                  <div className="mono" style={{ fontSize: 10.5, color: 'var(--accent-cyan)' }}>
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
        onApprove={() => void setWholeStatus('approved')}
        onReopen={() => void setWholeStatus('edit')}
        onCompareCapture={(verCap) => openCompare(verCap, 'swipe')}
      />

      {/* Whole-Frame Status & General Note */}
      <div
        style={{
          padding: 10,
          borderRadius: 'var(--radius-md)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Screenshot Verdict
          </span>
          <span className={`pill pill-${selected.review.status}`}>{selected.review.status}</span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(60px, 1fr))', gap: 4 }}>
          {(
            [
              ['approved', 'Clean', 'A'],
              ['edit', 'Edit', 'E'],
              ['redo', 'Redo', 'R'],
              ['deferred', 'Defer', 'D'],
            ] as Array<[ReviewStatus, string, string]>
          ).map(([st, label, key]) => (
            <button
              key={st}
              className={selected.review.status === st ? 'active' : ''}
              onClick={() => void setWholeStatus(st)}
              style={{ justifyContent: 'center', fontSize: 11, padding: '4px 4px' }}
            >
              {label} <span className="kbd">{key}</span>
            </button>
          ))}
        </div>

        <textarea
          rows={2}
          value={wholeNoteDraft}
          onChange={(e) => setWholeNoteDraft(e.target.value)}
          onBlur={() => {
            if (wholeNoteDraft !== (selected.review.note || '')) {
              void ledgerApi.setCaptureVerdict({ rel: selected.rel, note: wholeNoteDraft });
            }
          }}
          placeholder="Optional note for the whole screenshot…"
          style={{ width: '100%', fontSize: 12, resize: 'vertical' }}
        />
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
              noteSaveTimersRef.current[ann.id] = window.setTimeout(() => {
                delete noteSaveTimersRef.current[ann.id];
                void ledgerApi.saveCaptureAnnotation({
                  rel: selected.rel,
                  annotation: mergedAnn({ note: nextText }),
                });
              }, 400);
            };

            const toggleTag = (tag: string) => {
              const existingTimer = noteSaveTimersRef.current[ann.id];
              if (existingTimer) {
                window.clearTimeout(existingTimer);
                delete noteSaveTimersRef.current[ann.id];
              }
              const has = ann.tags.includes(tag);
              const nextTags = has ? ann.tags.filter((t) => t !== tag) : [...ann.tags, tag];
              void ledgerApi.saveCaptureAnnotation({
                rel: selected.rel,
                annotation: mergedAnn({ tags: nextTags }),
              });
            };

            return (
              <div
                key={ann.id}
                onMouseEnter={() => setHoveredAnnId(ann.id)}
                onMouseLeave={() => setHoveredAnnId((cur) => (cur === ann.id ? null : cur))}
                onClick={() => setSelectedAnnId(ann.id)}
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
                          ledgerApi.saveCaptureAnnotation({
                            rel: selected.rel,
                            annotation: mergedAnn({ status: nextStatus }),
                          }),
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
                          ann.status === 'resolved' ? 'var(--status-approved)' : 'var(--accent)',
                        color:
                          ann.status === 'resolved' ? 'var(--status-approved-ink)' : 'var(--accent-ink)',
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      {ann.label}
                    </span>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {naturalSize.w ? `${pxW}×${pxH}px` : `${Math.round(ann.crop.w * 100)}%×${Math.round(ann.crop.h * 100)}%`}
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <button
                      className="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        const nextStatus = ann.status === 'open' ? 'resolved' : 'open';
                        void ledgerApi.saveCaptureAnnotation({
                          rel: selected.rel,
                          annotation: mergedAnn({ status: nextStatus }),
                        });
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
                      {ann.status === 'resolved' ? '✓ Resolved' : 'Open'}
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
                    approveLabel="Resolve ✓"
                    onApprove={() =>
                      void ledgerApi.saveCaptureAnnotation({
                        rel: selected.rel,
                        annotation: mergedAnn({ status: 'resolved' }),
                      })
                    }
                    onReopen={() =>
                      void ledgerApi.saveCaptureAnnotation({
                        rel: selected.rel,
                        annotation: mergedAnn({ status: 'open' }),
                      })
                    }
                    onCompareCapture={(verCap) => openCompare(verCap, 'swipe')}
                  />
                )}

                {/* Cropped Cutout Thumbnail */}
                {ann.crop_image && (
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
                )}

                {/* Category Select */}
                <select
                  value={ann.category}
                  onChange={(e) =>
                    void ledgerApi.saveCaptureAnnotation({
                      rel: selected.rel,
                      annotation: mergedAnn({ category: e.target.value }),
                    })
                  }
                  style={{ width: '100%', fontSize: 12 }}
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>

                {/* Quick Tag Chips */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {(is3DCameraMeta(selected.meta?.camera) || selected.meta?.player?.world_pos ? QUICK_TAGS_3D : QUICK_TAGS).map((tag) => {
                    const active = ann.tags.includes(tag);
                    return (
                      <button
                        key={tag}
                        className={active ? 'active' : 'ghost'}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleTag(tag);
                        }}
                        style={{
                          fontSize: 10,
                          padding: '2px 6px',
                          border: active
                            ? '1px solid var(--accent-border)'
                            : '1px solid var(--border-subtle)',
                        }}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>

                {/* Comment Textarea */}
                <textarea
                  ref={(el) => {
                    annInputRefs.current[ann.id] = el;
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
                  placeholder="Describe what's wrong or what should change here… (Cmd+Enter saves)"
                  style={{ width: '100%', fontSize: 12, resize: 'vertical' }}
                />

                {/* Projected World Coordinates & Pin Promotion */}
                {ann.world_pos && (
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
                    <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      world ({ann.world_pos.x}, {ann.world_pos.y})
                      {ann.nearby_entities?.length
                        ? ` · near ${ann.nearby_entities[0]}`
                        : ''}
                    </div>
                    {selected.meta?.level_id && (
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
                )}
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
