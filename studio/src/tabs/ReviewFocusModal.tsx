import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FeedbackIntentBadge,
  FeedbackIntentToggle,
} from '../design/FeedbackIntentToggle.tsx';
import {
  ReviewInlineReplyComposer,
  ReviewReplyThread,
} from '../design/ReviewReplyComponents.tsx';
import { VerifyJumpButton } from '../design/VerifyJumpButton.tsx';
import type { BevyRemoteApi } from '../design/useBevyRemote.ts';
import type { GameProcessApi } from '../design/useGameProcess.ts';
import { useHotkeys } from '../design/useHotkeys.ts';
import { formatCaptureStatus, formatReviewStatus } from '../shared/reviewLabels.ts';
import type { InboxItem, ResolvedReviewItem } from '../shared/reviewQueue.ts';
import type {
  AssetItem,
  CaptureAnnotation,
  CaptureAnnotationShape,
  CaptureMeta,
  DecisionNoteMatch,
  FeedbackCommitRef,
  FeedbackIntent,
  GeneralFeedbackNote,
  LevelPin,
  ReviewReply,
} from '../shared/types.ts';
import {
  resolveEffectiveVerifyTarget,
  resolveJumpDispatchMethod,
} from '../shared/verifyTarget.ts';
import { CaptureCompareStage, type CompareMode } from './CaptureCompareStage.tsx';

export type ReviewFocusEntry =
  | { kind: 'inbox'; item: InboxItem }
  | { kind: 'resolved'; item: ResolvedReviewItem };

export type ReviewFocusInitialView =
  | 'compare'
  | 'before'
  | 'after'
  | { captureRel: string };

type StageMode = Exclude<CompareMode, 'off'> | 'before' | 'after';
type ZoomMode = 'fit' | '100' | '200';

export interface ReviewFocusModalProps {
  open: boolean;
  entries: ReviewFocusEntry[];
  activeUid: string | null;
  initialFocus?: ReviewFocusInitialView;
  assetItems: AssetItem[];
  bevyApi?: BevyRemoteApi;
  gameProcApi?: GameProcessApi;
  engine?: string;
  hasPlayCommand?: boolean;
  captureMetaByRel?: Record<string, CaptureMeta | null>;
  busy: boolean;
  actionError?: string | null;
  deletingReplyId: string | null;
  decisionMatch?: DecisionNoteMatch;
  reconciling: boolean;
  undoLabel?: string | null;
  onUndo?: () => Promise<void> | void;
  onJumpNextReview?: (currentUid: string) => Promise<void> | void;
  onApproveAndJumpNext?: (item: InboxItem, note?: GeneralFeedbackNote) => Promise<void> | void;
  onSelectUid: (uid: string) => void;
  onClose: () => void;
  onNavigate: (tabId: string, targetKey?: string) => void;
  onApproveInbox: (item: InboxItem) => Promise<void>;
  onReopenInbox: (item: InboxItem) => Promise<void>;
  onDismissInbox: (item: InboxItem) => Promise<void>;
  onApproveNote: (note: GeneralFeedbackNote) => Promise<void>;
  onReopenNote: (note: GeneralFeedbackNote) => Promise<void>;
  onRemoveNote: (noteId: string) => Promise<void>;
  onReopenResolved: (item: ResolvedReviewItem) => Promise<void>;
  onSubmitInboxReply: (item: InboxItem, text: string, reopen: boolean) => Promise<boolean>;
  onSubmitNoteReply: (note: GeneralFeedbackNote, text: string) => Promise<boolean>;
  onSubmitResolvedReply: (item: ResolvedReviewItem, text: string) => Promise<boolean>;
  onDeleteInboxReply: (item: InboxItem, reply: ReviewReply) => Promise<void>;
  onReconcileDecisionMatch?: (match: DecisionNoteMatch, item: InboxItem) => Promise<void>;
  onChangeIntent?: (item: InboxItem, intent: FeedbackIntent) => Promise<void>;
}

function encodeRelPath(rel: string): string {
  return rel
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
}

function captureFileUrl(rel: string): string {
  return `/api/files/capture/${encodeRelPath(rel)}`;
}

function assetFileUrl(rel: string): string {
  return `/api/files/asset/${encodeRelPath(rel)}`;
}

function isVideoRel(rel: string): boolean {
  return /\.(mp4|webm|mov)$/i.test(rel);
}

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 14) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

function getAnnColorToken(ann: CaptureAnnotation): string {
  if (ann.status === 'resolved') return 'var(--status-approved)';
  if (ann.agent_fix?.summary) return 'var(--accent-cyan)';
  return 'var(--accent)';
}

function getAnnStrokeHex(ann: CaptureAnnotation): string {
  if (ann.status === 'resolved') return '#52c47d';
  if (ann.agent_fix?.summary) return '#4ecdc4';
  return '#f4c430';
}

function resolveDeepLinkKey(entry: ReviewFocusEntry): string | undefined {
  const { item } = entry;
  if (item.section === 'capture_reviews' || item.section === 'capture_annotation') {
    const rel = item.captureRel || item.key;
    if (rel && item.annotation?.id) return `${rel}::ann::${item.annotation.id}`;
    return rel;
  }
  if (item.section === 'level_pins') {
    const lvl = item.pin?.level || item.key;
    if (lvl && item.pin?.id) return `${lvl}::pin::${item.pin.id}`;
    return lvl;
  }
  if (item.section === 'general_notes') {
    return item.generalNote?.level_id || item.key;
  }
  return item.key || undefined;
}

function resolvedToInboxItem(item: ResolvedReviewItem): InboxItem {
  return {
    uid: item.uid,
    bucket: 'agent',
    section: item.section,
    tabId: item.tabId,
    sectionLabel: item.sectionLabel,
    key: item.section === 'capture_annotation' ? item.captureRel || item.key : item.key,
    title: item.title,
    status: item.section === 'general_notes' ? 'approved' : 'resolved',
    note: item.note,
    tags: [],
    captureRel: item.captureRel,
    annotation: item.annotation,
    generalNote: item.generalNote,
    pin: item.pin,
    customTabId: item.customTabId,
  };
}

interface AnnotationHighlightProps {
  annotation: CaptureAnnotation;
}

const ReadOnlyAnnotationHighlight: React.FC<AnnotationHighlightProps> = ({ annotation }) => {
  const shape: CaptureAnnotationShape | undefined = annotation.shape;
  const col = getAnnColorToken(annotation);
  const stroke = getAnnStrokeHex(annotation);
  const crop = annotation.crop;
  const isRect = !shape || shape.kind === 'rect';

  const anchorX = shape
    ? shape.kind === 'pin'
      ? shape.x
      : shape.kind === 'arrow'
        ? shape.x1
        : shape.kind === 'ellipse'
          ? shape.cx
          : shape.kind === 'freehand'
            ? shape.points[0]?.[0] ?? crop.x
            : crop.x
    : crop.x;
  const anchorY = shape
    ? shape.kind === 'pin'
      ? shape.y
      : shape.kind === 'arrow'
        ? shape.y1
        : shape.kind === 'ellipse'
          ? Math.max(0.02, shape.cy - shape.ry)
          : shape.kind === 'freehand'
            ? shape.points[0]?.[1] ?? crop.y
            : crop.y
    : crop.y;

  const markerId =
    annotation.status === 'resolved'
      ? 'rfm-arr-green'
      : annotation.agent_fix?.summary
        ? 'rfm-arr-cyan'
        : 'rfm-arr-gold';

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      {!isRect && shape && (
        <svg
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }}
        >
          <defs>
            <marker id="rfm-arr-gold" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
              <polygon points="0 0, 8 3, 0 6" fill="#f4c430" />
            </marker>
            <marker id="rfm-arr-cyan" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
              <polygon points="0 0, 8 3, 0 6" fill="#4ecdc4" />
            </marker>
            <marker id="rfm-arr-green" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
              <polygon points="0 0, 8 3, 0 6" fill="#52c47d" />
            </marker>
          </defs>
          {shape.kind === 'ellipse' && (
            <ellipse
              cx={shape.cx * 1000}
              cy={shape.cy * 1000}
              rx={shape.rx * 1000}
              ry={shape.ry * 1000}
              fill={`${stroke}20`}
              stroke={stroke}
              strokeWidth={3.5}
              vectorEffect="non-scaling-stroke"
            />
          )}
          {shape.kind === 'arrow' && (
            <line
              x1={shape.x1 * 1000}
              y1={shape.y1 * 1000}
              x2={shape.x2 * 1000}
              y2={shape.y2 * 1000}
              stroke={stroke}
              strokeWidth={4}
              strokeLinecap="round"
              markerEnd={`url(#${markerId})`}
              vectorEffect="non-scaling-stroke"
            />
          )}
          {shape.kind === 'pin' && (
            <circle
              cx={shape.x * 1000}
              cy={shape.y * 1000}
              r={10}
              fill={stroke}
              stroke="#141312"
              strokeWidth={3}
              vectorEffect="non-scaling-stroke"
            />
          )}
          {shape.kind === 'freehand' && shape.points.length > 0 && (
            <path
              d={shape.points.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px * 1000},${py * 1000}`).join(' ')}
              fill="none"
              stroke={stroke}
              strokeWidth={3.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      )}
      {isRect && (
        <div
          style={{
            position: 'absolute',
            left: `${crop.x * 100}%`,
            top: `${crop.y * 100}%`,
            width: `${crop.w * 100}%`,
            height: `${crop.h * 100}%`,
            border: `2px solid ${col}`,
            background: 'rgba(244, 196, 48, 0.12)',
            boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.65)',
          }}
        />
      )}
      <span
        className="mono"
        style={{
          position: 'absolute',
          left: `${Math.max(1, Math.min(92, anchorX * 100))}%`,
          top: `${Math.max(5, Math.min(96, anchorY * 100))}%`,
          transform: 'translate(-2px, -100%)',
          padding: '1px 6px',
          borderRadius: 4,
          background: col,
          color: '#141312',
          fontSize: 10.5,
          fontWeight: 700,
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.55)',
          whiteSpace: 'nowrap',
        }}
      >
        {annotation.label}
      </span>
    </div>
  );
};

interface NormalizedFocusItem {
  uid: string;
  isInbox: boolean;
  isResolved: boolean;
  isReVerify: boolean;
  isAgentOrigin: boolean;
  isCapture: boolean;
  section: InboxItem['section'];
  sectionLabel: string;
  tabId: string;
  title: string;
  isPathTitle: boolean;
  taskBadge?: string;
  statusLabel: string;
  statusPillClass: string;
  note: string;
  intent?: FeedbackIntent;
  tags: string[];
  agentSummary?: string;
  verifyHint?: string;
  addressedAt?: string;
  timestampLabel?: string;
  commitRef?: FeedbackCommitRef;
  previousAgentFixes?: InboxItem['previousAgentFixes'];
  replies?: ReviewReply[];
  generalNote?: GeneralFeedbackNote;
  annotation?: CaptureAnnotation;
  pin?: LevelPin;
  assetItem?: AssetItem;
  issueFullRel?: string;
  issueCropRel?: string;
  verifyRel?: string;
  archivedCapture?: boolean;
  targetKey?: string;
  inboxItem?: InboxItem;
  resolvedItem?: ResolvedReviewItem;
}

function normalizeEntry(entry: ReviewFocusEntry, assetItems: AssetItem[]): NormalizedFocusItem {
  const { item } = entry;
  const isInbox = entry.kind === 'inbox';
  const isResolved = entry.kind === 'resolved';
  const isReVerify = entry.kind === 'inbox' && entry.item.bucket === 're-verify';
  const isCapture = item.section === 'capture_reviews' || item.section === 'capture_annotation';
  const generalNote = item.generalNote;
  const annotation = item.annotation;
  const pin = item.pin;
  const assetItem =
    item.section === 'assets' ? assetItems.find((a) => a.key === item.key) : undefined;

  const issueFullRel = isCapture ? item.captureRel || item.key : undefined;
  const issueCropRel = isCapture && annotation?.crop_image ? annotation.crop_image : undefined;
  const rawVerifyRel =
    entry.kind === 'inbox'
      ? entry.item.agentFix?.verification_capture || generalNote?.agent_fix?.verification_capture
      : entry.item.verificationCapture;
  const verifyRel = rawVerifyRel && rawVerifyRel !== issueFullRel ? rawVerifyRel : undefined;

  const isAgentOrigin =
    entry.kind === 'inbox'
      ? entry.item.source === 'agent' || generalNote?.source === 'agent'
      : entry.item.origin === 'agent';

  const statusLabel = isResolved
    ? entry.item.statusLabel
    : isReVerify
      ? 'Ready to verify'
      : isCapture
        ? formatCaptureStatus(entry.item.status)
        : formatReviewStatus(entry.item.status);

  const statusPillClass = isResolved
    ? 'pill-approved'
    : isReVerify
      ? 'pill-re-review'
      : entry.item.status === 'redo'
        ? 'pill-redo'
        : 'pill-edit';

  const agentSummary =
    entry.kind === 'inbox'
      ? entry.item.agentFix?.summary ||
        generalNote?.agent_fix?.summary ||
        (isReVerify
          ? entry.item.section === 'assets' &&
            !(assetItem?.previous_notes && assetItem.previous_notes.length > 0)
            ? 'New asset — ready for verification.'
            : 'Addressed by agent — ready for verification.'
          : undefined)
      : entry.item.agentSummary;

  const verifyHint =
    entry.kind === 'inbox'
      ? entry.item.agentFix?.verify_hint || generalNote?.agent_fix?.verify_hint
      : entry.item.verifyHint;

  const addressedAt =
    entry.kind === 'inbox'
      ? entry.item.agentFix?.addressed_at || generalNote?.agent_fix?.addressed_at
      : undefined;

  const timestampLabel = isResolved
    ? entry.item.resolvedAt
      ? `${entry.item.statusLabel} ${formatRelativeTime(entry.item.resolvedAt)}`
      : ''
    : formatRelativeTime(
        addressedAt || generalNote?.updated_at || generalNote?.created_at || ''
      );

  const commitRef =
    entry.kind === 'inbox'
      ? entry.item.agentFix?.commit || generalNote?.commit
      : entry.item.commit;

  return {
    uid: item.uid,
    isInbox,
    isResolved,
    isReVerify,
    isAgentOrigin,
    isCapture,
    section: item.section,
    sectionLabel: item.sectionLabel,
    tabId: item.tabId,
    title: item.title,
    isPathTitle: Boolean(item.isPathTitle),
    taskBadge: item.taskBadge,
    statusLabel,
    statusPillClass,
    note: item.note || '',
    intent: item.intent,
    tags: entry.kind === 'inbox' ? entry.item.tags || [] : [],
    agentSummary,
    verifyHint,
    addressedAt,
    timestampLabel,
    commitRef,
    previousAgentFixes: item.previousAgentFixes,
    replies: item.replies,
    generalNote,
    annotation,
    pin,
    assetItem,
    issueFullRel,
    issueCropRel,
    verifyRel,
    archivedCapture: entry.kind === 'resolved' ? entry.item.archivedCapture : false,
    targetKey: resolveDeepLinkKey(entry),
    inboxItem: entry.kind === 'inbox' ? entry.item : undefined,
    resolvedItem: entry.kind === 'resolved' ? entry.item : undefined,
  };
}

export const ReviewFocusModal: React.FC<ReviewFocusModalProps> = ({
  open,
  entries,
  activeUid,
  initialFocus,
  assetItems,
  bevyApi,
  gameProcApi,
  engine,
  hasPlayCommand = false,
  captureMetaByRel,
  busy,
  actionError,
  deletingReplyId,
  decisionMatch,
  reconciling,
  undoLabel,
  onUndo,
  onJumpNextReview,
  onApproveAndJumpNext,
  onSelectUid,
  onClose,
  onNavigate,
  onApproveInbox,
  onReopenInbox,
  onDismissInbox,
  onApproveNote,
  onReopenNote,
  onRemoveNote,
  onReopenResolved,
  onSubmitInboxReply,
  onSubmitNoteReply,
  onSubmitResolvedReply,
  onDeleteInboxReply,
  onReconcileDecisionMatch,
  onChangeIntent,
}) => {
  const activeIndex = useMemo(
    () => (activeUid ? entries.findIndex((e) => e.item.uid === activeUid) : -1),
    [entries, activeUid]
  );

  const activeEntry = activeIndex >= 0 ? entries[activeIndex] : null;
  const info = useMemo(
    () => (activeEntry ? normalizeEntry(activeEntry, assetItems) : null),
    [activeEntry, assetItems]
  );

  const [stageMode, setStageMode] = useState<StageMode>('before');
  const [cropView, setCropView] = useState<'crop' | 'full'>('crop');
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit');
  const [pixelCrisp, setPixelCrisp] = useState(true);
  const [swipePct, setSwipePct] = useState(50);
  const [diffThreshold, setDiffThreshold] = useState(24);
  const [blinkShowAfter, setBlinkShowAfter] = useState(true);
  const [onionOpacity, setOnionOpacity] = useState(100);
  const [historicalCaptureRel, setHistoricalCaptureRel] = useState<string | null>(null);
  const [refPreviewRel, setRefPreviewRel] = useState<string | null>(null);

  const [replyOpen, setReplyOpen] = useState(false);
  const [replyDraft, setReplyDraft] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pendingApproveWithDraft, setPendingApproveWithDraft] = useState<null | 'approve' | 'approve-jump-next'>(null);
  const [imgErrorRel, setImgErrorRel] = useState<string | null>(null);
  const [imgRetryNonce, setImgRetryNonce] = useState(0);

  const stageViewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 800, h: 520 });
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 960, h: 540 });

  const hasCropToggle = Boolean(
    info?.issueCropRel && info?.issueFullRel && info.issueCropRel !== info.issueFullRel
  );
  const beforeRel = info
    ? hasCropToggle && cropView === 'full'
      ? info.issueFullRel
      : info.issueCropRel || info.issueFullRel
    : undefined;
  const afterRel = info?.verifyRel;

  const beforeIsVideo = Boolean(beforeRel && isVideoRel(beforeRel));
  const afterIsVideo = Boolean(afterRel && isVideoRel(afterRel));
  const canImageCompare = Boolean(beforeRel && afterRel && !beforeIsVideo && !afterIsVideo);
  const hasBothSides = Boolean(beforeRel && afterRel);

  const assetModality = info?.assetItem?.modality;
  const hasCaptureMedia = Boolean(
    info && (info.issueFullRel || info.issueCropRel || info.verifyRel || historicalCaptureRel || refPreviewRel)
  );
  const hasAssetMedia = Boolean(
    info?.assetItem && (assetModality === 'visual' || assetModality === 'audio')
  );
  const hasMedia = hasCaptureMedia || hasAssetMedia;

  // Reset modal view state cleanly when switching active item or initialFocus
  useEffect(() => {
    if (!open || !info) return;
    setReplyOpen(false);
    setReplyDraft('');
    setConfirmRemove(false);
    setPendingApproveWithDraft(null);
    setImgErrorRel(null);
    setZoomMode('fit');
    setSwipePct(50);
    setBlinkShowAfter(true);
    setOnionOpacity(100);
    setRefPreviewRel(null);

    if (initialFocus && typeof initialFocus === 'object' && initialFocus.captureRel) {
      setHistoricalCaptureRel(initialFocus.captureRel);
    } else {
      setHistoricalCaptureRel(null);
    }

    const cropAvailable = Boolean(
      info.issueCropRel && info.issueFullRel && info.issueCropRel !== info.issueFullRel
    );
    setCropView(cropAvailable ? 'crop' : 'full');

    const bRel = info.issueCropRel || info.issueFullRel;
    const aRel = info.verifyRel;
    const both = Boolean(bRel && aRel);
    const imgCompare = both && !isVideoRel(bRel!) && !isVideoRel(aRel!);

    if (initialFocus === 'before' && bRel) {
      setStageMode('before');
    } else if (initialFocus === 'after' && aRel) {
      setStageMode('after');
    } else if (imgCompare) {
      setStageMode('side-by-side');
    } else if (both) {
      setStageMode('side-by-side');
    } else if (aRel) {
      setStageMode('after');
    } else {
      setStageMode('before');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeUid, initialFocus]);

  // Measure the visual stage viewport for accurate fitScale in CaptureCompareStage
  useEffect(() => {
    if (!open || !hasMedia) return;
    const el = stageViewportRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ w: rect.width, h: rect.height });
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, hasMedia, activeUid]);

  // Determine the primary image URL whose natural dimensions drive CaptureCompareStage
  const probeUrl = useMemo(() => {
    if (refPreviewRel && !isVideoRel(refPreviewRel)) return captureFileUrl(refPreviewRel);
    if (historicalCaptureRel && !isVideoRel(historicalCaptureRel)) {
      return captureFileUrl(historicalCaptureRel);
    }
    if (stageMode === 'after' && afterRel && !afterIsVideo) return captureFileUrl(afterRel);
    if (beforeRel && !beforeIsVideo) return captureFileUrl(beforeRel);
    if (afterRel && !afterIsVideo) return captureFileUrl(afterRel);
    if (info?.assetItem?.modality === 'visual') return assetFileUrl(info.assetItem.rel);
    return null;
  }, [refPreviewRel, historicalCaptureRel, stageMode, afterRel, afterIsVideo, beforeRel, beforeIsVideo, info?.assetItem]);

  useEffect(() => {
    if (!open || !probeUrl) return;
    let cancelled = false;
    const im = new Image();
    im.onload = () => {
      if (cancelled) return;
      if (im.naturalWidth > 0 && im.naturalHeight > 0) {
        setNaturalSize({ w: im.naturalWidth, h: im.naturalHeight });
      }
    };
    im.src = probeUrl;
    return () => {
      cancelled = true;
    };
  }, [open, probeUrl]);

  const fitScale = useMemo(() => {
    const padW = Math.max(200, viewportSize.w - 48);
    const padH = Math.max(180, viewportSize.h - 104);
    const raw = Math.min(padW / Math.max(1, naturalSize.w), padH / Math.max(1, naturalSize.h));
    return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 2) : 1;
  }, [viewportSize, naturalSize]);

  const effectiveScale = zoomMode === 'fit' ? fitScale : zoomMode === '100' ? 1 : 2;

  const canPrev = activeIndex > 0;
  const canNext = activeIndex >= 0 && activeIndex < entries.length - 1;

  const stepPrev = () => {
    if (canPrev) onSelectUid(entries[activeIndex - 1].item.uid);
  };
  const stepNext = () => {
    if (canNext) onSelectUid(entries[activeIndex + 1].item.uid);
  };

  useHotkeys(
    {
      Escape: () => {
        if (refPreviewRel) setRefPreviewRel(null);
        else if (confirmRemove) setConfirmRemove(false);
        else if (pendingApproveWithDraft) setPendingApproveWithDraft(null);
        else onClose();
      },
      ArrowLeft: stepPrev,
      k: stepPrev,
      ArrowRight: stepNext,
      j: stepNext,
      b: () => {
        if (canImageCompare && stageMode === 'blink') {
          setBlinkShowAfter((prev) => !prev);
        }
      },
      '1': () => {
        if (canImageCompare) setStageMode('side-by-side');
      },
      '2': () => {
        if (canImageCompare) setStageMode('swipe');
      },
      '3': () => {
        if (canImageCompare) setStageMode('blink');
      },
      '4': () => {
        if (canImageCompare) setStageMode('diff');
      },
    },
    open && Boolean(info)
  );

  const effectiveVerifyTarget = useMemo(() => {
    if (!info) return null;
    const capRel = info.inboxItem?.captureRel || info.resolvedItem?.captureRel;
    const capMeta = capRel && captureMetaByRel ? captureMetaByRel[capRel] ?? null : null;
    const agentFix =
      info.inboxItem?.agentFix ||
      info.generalNote?.agent_fix ||
      (info.resolvedItem?.verifyTarget
        ? {
            summary: info.resolvedItem.agentSummary || 'Resolved',
            verify_target: info.resolvedItem.verifyTarget,
            addressed_at: info.resolvedItem.resolvedAt,
          }
        : undefined);
    return resolveEffectiveVerifyTarget(
      { agentFix, pin: info.pin, annotation: info.annotation },
      capMeta
    );
  }, [info, captureMetaByRel]);

  const hasOtherJumpableInList = useMemo(() => {
    if (!info || !info.isReVerify) return false;
    return entries.some((e) => {
      if (e.kind !== 'inbox' || e.item.uid === info.uid || e.item.bucket !== 're-verify') return false;
      const capMeta = e.item.captureRel && captureMetaByRel ? captureMetaByRel[e.item.captureRel] ?? null : null;
      return Boolean(
        resolveEffectiveVerifyTarget(
          { agentFix: e.item.agentFix, pin: e.item.pin, annotation: e.item.annotation },
          capMeta
        )
      );
    });
  }, [entries, info, captureMetaByRel]);

  const canLiveJumpNow = useMemo(() => {
    if (!bevyApi?.connected || !effectiveVerifyTarget) return false;
    return Boolean(
      resolveJumpDispatchMethod(effectiveVerifyTarget.target, bevyApi.snapshot?.capabilities)
    );
  }, [bevyApi?.connected, bevyApi?.snapshot?.capabilities, effectiveVerifyTarget]);

  if (!open || !info) return null;

  const handleSubmitReply = async () => {
    const trimmed = replyDraft.trim();
    if (!trimmed || busy) return;
    let ok = false;
    if (info.isResolved && info.resolvedItem) {
      ok = await onSubmitResolvedReply(info.resolvedItem, trimmed);
    } else if (info.generalNote) {
      ok = await onSubmitNoteReply(info.generalNote, trimmed);
    } else if (info.inboxItem) {
      ok = await onSubmitInboxReply(info.inboxItem, trimmed, info.isReVerify);
    }
    if (ok) {
      setReplyOpen(false);
      setReplyDraft('');
    }
  };

  const executePrimaryApprove = async () => {
    setPendingApproveWithDraft(null);
    setReplyOpen(false);
    setReplyDraft('');
    if (info.generalNote) {
      await onApproveNote(info.generalNote);
    } else if (info.inboxItem) {
      await onApproveInbox(info.inboxItem);
    }
  };

  const handlePrimaryApprove = async () => {
    if (busy) return;
    if (replyOpen && replyDraft.trim().length > 0) {
      setPendingApproveWithDraft('approve');
      return;
    }
    await executePrimaryApprove();
  };

  const handleApproveAndJumpNextClick = async () => {
    if (busy || !onApproveAndJumpNext || !info.inboxItem) return;
    if (replyOpen && replyDraft.trim().length > 0) {
      setPendingApproveWithDraft('approve-jump-next');
      return;
    }
    setPendingApproveWithDraft(null);
    setReplyOpen(false);
    setReplyDraft('');
    await onApproveAndJumpNext(info.inboxItem, info.generalNote);
  };

  const handleReopen = async () => {
    if (busy) return;
    if (info.isResolved && info.resolvedItem) {
      await onReopenResolved(info.resolvedItem);
    } else if (info.generalNote) {
      await onReopenNote(info.generalNote);
    } else if (info.inboxItem) {
      await onReopenInbox(info.inboxItem);
    }
  };

  const handleConfirmDelete = async () => {
    if (busy) return;
    setConfirmRemove(false);
    if (info.generalNote) {
      await onRemoveNote(info.generalNote.id);
    } else if (info.inboxItem) {
      await onDismissInbox(info.inboxItem);
    }
  };

  const renderSingleCaptureMedia = (
    rel: string,
    label: string,
    options?: { showCropOverlay?: boolean; accentColor?: string; borderColor?: string }
  ) => {
    const isVid = isVideoRel(rel);
    const url = captureFileUrl(rel);
    const showOverlay = Boolean(options?.showCropOverlay && info.annotation && !isVid);
    return (
      <div
        style={{
          position: 'relative',
          display: 'inline-flex',
          flexDirection: 'column',
          gap: 6,
          maxWidth: zoomMode === 'fit' ? '100%' : 'none',
          maxHeight: zoomMode === 'fit' ? '100%' : 'none',
          alignItems: 'center',
        }}
      >
        <div
          style={{
            position: 'relative',
            borderRadius: 'var(--radius-sm)',
            border: `1px solid ${options?.borderColor || 'var(--border-strong)'}`,
            overflow: 'hidden',
            background: '#0e0d0c',
            boxShadow: 'var(--shadow-popover)',
            lineHeight: 0,
          }}
        >
          {isVid ? (
            <video
              src={url}
              controls
              preload="metadata"
              onLoadedMetadata={(e) => {
                const ts = info.annotation?.timestamp_sec;
                if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
                  e.currentTarget.currentTime = ts;
                }
              }}
              style={{
                display: 'block',
                maxWidth: zoomMode === 'fit' ? 'min(100%, 880px)' : 'none',
                maxHeight: zoomMode === 'fit' ? '66vh' : 'none',
              }}
            />
          ) : imgErrorRel === rel ? (
            <div
              data-testid="review-focus-img-error"
              style={{
                minWidth: 280,
                minHeight: 160,
                padding: '20px 24px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                color: 'var(--text-secondary)',
                fontSize: 12.5,
                lineHeight: 1.4,
              }}
            >
              <span>Could not load capture preview</span>
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setImgErrorRel(null);
                  setImgRetryNonce((n) => n + 1);
                }}
                style={{ fontSize: 12, padding: '4px 10px', border: '1px solid var(--border-subtle)' }}
              >
                Retry
              </button>
            </div>
          ) : (
            <img
              key={`${url}:${imgRetryNonce}`}
              src={url}
              alt={label}
              className={pixelCrisp ? 'pixelated' : ''}
              onError={() => setImgErrorRel(rel)}
              onLoad={() => setImgErrorRel((cur) => (cur === rel ? null : cur))}
              style={{
                display: 'block',
                width:
                  zoomMode === 'fit'
                    ? 'auto'
                    : naturalSize.w
                      ? Math.round(naturalSize.w * (zoomMode === '200' ? 2 : 1))
                      : 'auto',
                height: 'auto',
                maxWidth: zoomMode === 'fit' ? '100%' : 'none',
                maxHeight: zoomMode === 'fit' ? '66vh' : 'none',
                objectFit: 'contain',
              }}
            />
          )}
          {showOverlay && info.annotation && (
            <ReadOnlyAnnotationHighlight annotation={info.annotation} />
          )}
        </div>
        <div
          className="mono"
          style={{
            fontSize: 11,
            color: options?.accentColor || 'var(--text-tertiary)',
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={rel}
        >
          {label}
        </div>
      </div>
    );
  };

  const renderStageContent = () => {
    // 1. Reference image override preview
    if (refPreviewRel) {
      return renderSingleCaptureMedia(refPreviewRel, `REFERENCE · ${refPreviewRel}`, {
        borderColor: 'var(--border-strong)',
      });
    }

    // 2. Historical round verification capture override
    if (historicalCaptureRel) {
      return renderSingleCaptureMedia(
        historicalCaptureRel,
        `HISTORICAL · ${historicalCaptureRel}`,
        { borderColor: 'var(--accent-cyan-border)' }
      );
    }

    // 3. Asset review item preview (image / audio)
    if (!hasCaptureMedia && info.assetItem) {
      const a = info.assetItem;
      const url = assetFileUrl(a.rel);
      if (a.modality === 'audio') {
        return (
          <div
            style={{
              width: 'min(480px, 90%)',
              padding: 24,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-card)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              alignItems: 'stretch',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="badge-neutral">Audio</span>
              <span className="badge-neutral">{a.category}</span>
            </div>
            <div
              className="mono"
              style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', wordBreak: 'break-all' }}
            >
              {a.rel}
            </div>
            <audio controls src={url} style={{ width: '100%' }} />
          </div>
        );
      }
      if (a.modality === 'visual') {
        return (
          <div
            style={{
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-panel)',
              padding: 16,
              boxShadow: 'var(--shadow-popover)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <img
              src={url}
              alt={a.rel}
              className={pixelCrisp ? 'pixelated' : ''}
              style={{
                display: 'block',
                width:
                  zoomMode === 'fit'
                    ? 'auto'
                    : naturalSize.w
                      ? Math.round(naturalSize.w * (zoomMode === '200' ? 2 : 1))
                      : 'auto',
                maxWidth: zoomMode === 'fit' ? '100%' : 'none',
                maxHeight: zoomMode === 'fit' ? '64vh' : 'none',
                objectFit: 'contain',
              }}
            />
          </div>
        );
      }
    }

    // 4. Side-by-side when BOTH exist and either (a) video is involved or (b) Crop full-frame overlay is active
    if (
      stageMode === 'side-by-side' &&
      hasBothSides &&
      beforeRel &&
      afterRel &&
      (beforeIsVideo || afterIsVideo || (hasCropToggle && cropView === 'full'))
    ) {
      const beforeBadge =
        hasCropToggle && cropView === 'crop'
          ? `BEFORE · ${info.annotation?.label || 'Crop'}`
          : 'BEFORE · Issue';
      return (
        <div
          data-testid="capture-compare-side"
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            gap: 14,
            width: '100%',
            maxWidth: '96%',
            alignItems: 'start',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <span
              className="mono"
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                color: 'var(--accent-text)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {beforeBadge} · {beforeRel.split('/').pop()}
            </span>
            <div
              style={{
                position: 'relative',
                border: '1px solid var(--accent-border)',
                borderRadius: 6,
                overflow: 'hidden',
                background: '#0e0d0c',
                boxShadow: 'var(--shadow-popover)',
                lineHeight: 0,
              }}
            >
              {beforeIsVideo ? (
                <video
                  src={captureFileUrl(beforeRel)}
                  controls
                  preload="metadata"
                  style={{ width: '100%', maxHeight: '62vh', display: 'block' }}
                />
              ) : (
                <img
                  src={captureFileUrl(beforeRel)}
                  alt={`Before: ${beforeRel}`}
                  className={pixelCrisp ? 'pixelated' : ''}
                  style={{ width: '100%', height: 'auto', maxHeight: '62vh', objectFit: 'contain', display: 'block' }}
                />
              )}
              {!beforeIsVideo && hasCropToggle && cropView === 'full' && info.annotation && (
                <ReadOnlyAnnotationHighlight annotation={info.annotation} />
              )}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <span
              className="mono"
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                color: 'var(--status-approved)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              AFTER · Verify · {afterRel.split('/').pop()}
            </span>
            <div
              style={{
                border: '1px solid var(--status-approved-border)',
                borderRadius: 6,
                overflow: 'hidden',
                background: '#0e0d0c',
                boxShadow: 'var(--shadow-popover)',
                lineHeight: 0,
              }}
            >
              {afterIsVideo ? (
                <video
                  src={captureFileUrl(afterRel)}
                  controls
                  preload="metadata"
                  style={{ width: '100%', maxHeight: '62vh', display: 'block' }}
                />
              ) : (
                <img
                  src={captureFileUrl(afterRel)}
                  alt={`After: ${afterRel}`}
                  className={pixelCrisp ? 'pixelated' : ''}
                  style={{ width: '100%', height: 'auto', maxHeight: '62vh', objectFit: 'contain', display: 'block' }}
                />
              )}
            </div>
          </div>
        </div>
      );
    }

    // 5. Image compare stage (reuses CaptureCompareStage directly!)
    if (
      canImageCompare &&
      beforeRel &&
      afterRel &&
      (stageMode === 'side-by-side' ||
        stageMode === 'swipe' ||
        stageMode === 'blink' ||
        stageMode === 'diff')
    ) {
      return (
        <CaptureCompareStage
          mode={stageMode}
          beforeUrl={captureFileUrl(beforeRel)}
          afterUrl={captureFileUrl(afterRel)}
          beforeLabel={
            hasCropToggle && cropView === 'crop'
              ? `${info.annotation?.label || 'Crop'} · ${info.issueFullRel?.split('/').pop() || beforeRel.split('/').pop()}`
              : beforeRel.split('/').pop() || beforeRel
          }
          afterLabel={afterRel.split('/').pop() || afterRel}
          pixelCrisp={pixelCrisp}
          naturalSize={naturalSize}
          effectiveScale={effectiveScale}
          swipePct={swipePct}
          onSwipePctChange={setSwipePct}
          diffThreshold={diffThreshold}
          onDiffThresholdChange={setDiffThreshold}
          blinkShowAfter={blinkShowAfter}
          onToggleBlink={() => setBlinkShowAfter((prev) => !prev)}
          onionOpacity={onionOpacity}
          onOnionOpacityChange={setOnionOpacity}
        />
      );
    }

    // 6. Single BEFORE capture
    if ((stageMode === 'before' || !afterRel) && beforeRel) {
      const caption =
        hasCropToggle && cropView === 'crop'
          ? `BEFORE · ${info.annotation?.label || 'Crop'} · ${info.issueFullRel || beforeRel}`
          : `BEFORE · ${beforeRel}`;
      return renderSingleCaptureMedia(beforeRel, caption, {
        showCropOverlay: hasCropToggle && cropView === 'full',
        accentColor: 'var(--accent-text)',
        borderColor: 'var(--accent-border)',
      });
    }

    // 7. Single AFTER capture
    if (afterRel) {
      return renderSingleCaptureMedia(afterRel, `AFTER · ${afterRel}`, {
        accentColor: 'var(--status-approved)',
        borderColor: 'var(--status-approved-border)',
      });
    }

    return null;
  };

  const replyComposerMode: 'reverify' | 'agent' | 'resolved' = info.isResolved
    ? 'resolved'
    : info.isReVerify
      ? 'reverify'
      : 'agent';

  const compareModes: Array<{ id: Exclude<CompareMode, 'off'>; label: string; keyHint: string }> = [
    { id: 'side-by-side', label: 'Side-by-side', keyHint: '1' },
    { id: 'swipe', label: 'Swipe', keyHint: '2' },
    { id: 'blink', label: 'Blink', keyHint: '3' },
    { id: 'diff', label: 'Diff', keyHint: '4' },
  ];

  const metaRows: Array<{ label: string; value: React.ReactNode }> = [];
  if (info.issueFullRel) {
    metaRows.push({
      label: 'Capture',
      value: <span className="mono" style={{ wordBreak: 'break-all' }}>{info.issueFullRel}</span>,
    });
  }
  if (info.verifyRel) {
    metaRows.push({
      label: 'Verify shot',
      value: <span className="mono" style={{ wordBreak: 'break-all' }}>{info.verifyRel}</span>,
    });
  }
  if (info.annotation) {
    const c = info.annotation.crop;
    metaRows.push({
      label: 'Region',
      value: (
        <span className="mono">
          {info.annotation.label} · {Math.round(c.w * 100)}%×{Math.round(c.h * 100)}% at ({Math.round(c.x * 100)}%, {Math.round(c.y * 100)}%)
        </span>
      ),
    });
    if (typeof info.annotation.timestamp_sec === 'number') {
      metaRows.push({
        label: 'Timestamp',
        value: <span className="mono">{info.annotation.timestamp_sec.toFixed(1)}s</span>,
      });
    }
    if (info.annotation.world_pos_3d) {
      metaRows.push({
        label: 'World 3D',
        value: <span className="mono">({info.annotation.world_pos_3d.map((n) => n.toFixed(2)).join(', ')})</span>,
      });
    } else if (info.annotation.world_pos) {
      metaRows.push({
        label: 'World 2D',
        value: <span className="mono">({Math.round(info.annotation.world_pos.x)}, {Math.round(info.annotation.world_pos.y)})</span>,
      });
    }
    if (info.annotation.ui_hits?.length) {
      metaRows.push({
        label: 'UI hits',
        value: <span className="mono">{info.annotation.ui_hits.join(', ')}</span>,
      });
    }
    if (info.annotation.nearby_entities?.length) {
      metaRows.push({
        label: 'Nearby',
        value: <span className="mono">{info.annotation.nearby_entities.join(', ')}</span>,
      });
    }
  }
  if (info.pin) {
    metaRows.push({
      label: 'Pin',
      value: (
        <span className="mono">
          {info.pin.level} · {info.pin.room_id} (
          {typeof info.pin.z === 'number'
            ? `${info.pin.x}, ${info.pin.y}, ${info.pin.z}`
            : `${info.pin.x}, ${info.pin.y}`}
          )
        </span>
      ),
    });
  }
  if (info.assetItem) {
    metaRows.push({ label: 'Modality', value: info.assetItem.modality });
    metaRows.push({ label: 'Category', value: info.assetItem.category });
    metaRows.push({ label: 'References', value: `${info.assetItem.ref_count} refs` });
    if (info.assetItem.target_tier) {
      metaRows.push({ label: 'Target tier', value: info.assetItem.target_tier });
    }
    if (info.assetItem.candidates?.length) {
      metaRows.push({ label: 'Candidates', value: `${info.assetItem.candidates.length} staged` });
    }
  }
  if (info.commitRef) {
    metaRows.push({
      label: 'Commit',
      value: (
        <span>
          <span className="mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
            {info.commitRef.shortSha}
          </span>
          {info.commitRef.subject ? ` — ${info.commitRef.subject}` : ''}
          {info.commitRef.author ? (
            <span style={{ color: 'var(--text-muted)' }}> ({info.commitRef.author})</span>
          ) : null}
        </span>
      ),
    });
  }

  return (
    <div
      data-testid="review-focus-backdrop"
      className="review-focus-backdrop"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Review item: ${info.title}`}
        data-testid="review-focus-modal"
        className={`review-focus-dialog${hasMedia ? '' : ' review-focus-dialog--compact'}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Bar */}
        <header className="review-focus-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
            {info.isAgentOrigin && (
              <span className="pill pill-re-review" title="Logged proactively by coding agent via MCP">
                Agent delivery
              </span>
            )}
            <span className="badge-neutral">{info.sectionLabel}</span>
            {info.taskBadge && <span className="badge-neutral">{info.taskBadge}</span>}
            <FeedbackIntentBadge intent={info.intent} compact />
            <span className={`pill ${info.statusPillClass}`}>{info.statusLabel}</span>
            {info.archivedCapture && <span className="badge-neutral">Archived</span>}
            <span
              className={info.isPathTitle ? 'mono' : ''}
              title={info.title}
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                color: 'var(--text-primary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                minWidth: 0,
              }}
            >
              {info.title}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
            {undoLabel && onUndo && (
              <button
                type="button"
                data-testid="review-focus-undo"
                onClick={() => void onUndo()}
                title={undoLabel}
                style={{
                  height: 26,
                  padding: '0 9px',
                  fontSize: 11.5,
                  fontWeight: 600,
                  background: 'var(--accent-soft)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--accent-text)',
                }}
              >
                Undo
              </button>
            )}

            {entries.length > 1 && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 4px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-panel)',
                }}
              >
                <button
                  type="button"
                  className="ghost"
                  data-testid="review-focus-prev"
                  disabled={!canPrev}
                  onClick={stepPrev}
                  title="Previous item (← or K)"
                  style={{ height: 22, padding: '0 7px', fontSize: 11.5 }}
                >
                  ← Prev
                </button>
                <span
                  data-testid="review-focus-counter"
                  className="mono num"
                  style={{ fontSize: 11, color: 'var(--text-secondary)', padding: '0 5px' }}
                >
                  {activeIndex + 1} / {entries.length}
                </span>
                <button
                  type="button"
                  className="ghost"
                  data-testid="review-focus-next"
                  disabled={!canNext}
                  onClick={stepNext}
                  title="Next item (→ or J)"
                  style={{ height: 22, padding: '0 7px', fontSize: 11.5 }}
                >
                  Next →
                </button>
              </div>
            )}

            {info.tabId && info.tabId !== 'general' && (
              <button
                type="button"
                data-testid="review-focus-open-tab"
                onClick={() => {
                  const tab = info.tabId;
                  const target = info.targetKey;
                  onClose();
                  onNavigate(tab, target);
                }}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                Open in {info.sectionLabel} →
              </button>
            )}

            <button
              type="button"
              className="ghost"
              data-testid="review-focus-close"
              onClick={onClose}
              style={{ height: 28, padding: '0 9px', fontSize: 12 }}
            >
              Close <span className="kbd" style={{ marginLeft: 4 }}>Esc</span>
            </button>
          </div>
        </header>

        {/* Body */}
        <div className="review-focus-body">
          {/* Left Visual Stage */}
          {hasMedia && (
            <div
              data-testid={hasCaptureMedia ? 'review-capture-lightbox' : 'review-focus-stage'}
              className="review-focus-stage"
            >
              {/* Stage Toolbar */}
              <div className="review-focus-stage-toolbar">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {refPreviewRel ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="badge-neutral">Reference image</span>
                      <button
                        type="button"
                        onClick={() => setRefPreviewRel(null)}
                        style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      >
                        ← Back to current
                      </button>
                    </div>
                  ) : historicalCaptureRel ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="badge-neutral">Historical capture</span>
                      <button
                        type="button"
                        onClick={() => setHistoricalCaptureRel(null)}
                        style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      >
                        ← Back to current
                      </button>
                    </div>
                  ) : (
                    <>
                      {canImageCompare && (
                        <div className="seg-track" role="tablist" aria-label="Comparison mode">
                          {compareModes.map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              role="tab"
                              data-testid={`review-focus-mode-${m.id}`}
                              aria-selected={stageMode === m.id}
                              className="seg-btn"
                              data-active={stageMode === m.id ? 'true' : 'false'}
                              onClick={() => setStageMode(m.id)}
                              title={`${m.label} (${m.keyHint})`}
                              style={{ fontSize: 11, padding: '3px 8px' }}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                      )}

                      {hasBothSides && (
                        <div className="seg-track" role="tablist" aria-label="Single frame view">
                          <button
                            type="button"
                            role="tab"
                            data-testid="review-focus-mode-before"
                            aria-selected={stageMode === 'before'}
                            className="seg-btn"
                            data-active={stageMode === 'before' ? 'true' : 'false'}
                            onClick={() => setStageMode('before')}
                            style={{ fontSize: 11, padding: '3px 8px' }}
                          >
                            Before
                          </button>
                          <button
                            type="button"
                            role="tab"
                            data-testid="review-focus-mode-after"
                            aria-selected={stageMode === 'after'}
                            className="seg-btn"
                            data-active={stageMode === 'after' ? 'true' : 'false'}
                            onClick={() => setStageMode('after')}
                            style={{ fontSize: 11, padding: '3px 8px' }}
                          >
                            After
                          </button>
                        </div>
                      )}

                      {hasCropToggle && stageMode !== 'after' && (
                        <div className="seg-track" role="tablist" aria-label="Crop context">
                          <button
                            type="button"
                            role="tab"
                            data-testid="review-focus-crop-toggle-crop"
                            aria-selected={cropView === 'crop'}
                            className="seg-btn"
                            data-active={cropView === 'crop' ? 'true' : 'false'}
                            onClick={() => setCropView('crop')}
                            style={{ fontSize: 11, padding: '3px 8px' }}
                          >
                            Crop
                          </button>
                          <button
                            type="button"
                            role="tab"
                            data-testid="review-focus-crop-toggle-full"
                            aria-selected={cropView === 'full'}
                            className="seg-btn"
                            data-active={cropView === 'full' ? 'true' : 'false'}
                            onClick={() => setCropView('full')}
                            style={{ fontSize: 11, padding: '3px 8px' }}
                          >
                            Full frame
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Zoom & Crisp controls (for images) */}
                {probeUrl && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <div className="seg-track" role="group" aria-label="Zoom level">
                      {(
                        [
                          ['fit', 'Fit'],
                          ['100', '100%'],
                          ['200', '200%'],
                        ] as Array<[ZoomMode, string]>
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          data-testid={`review-focus-zoom-${id}`}
                          className="seg-btn"
                          data-active={zoomMode === id ? 'true' : 'false'}
                          onClick={() => setZoomMode(id)}
                          style={{ fontSize: 11, padding: '3px 7px' }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      data-testid="review-focus-crisp-toggle"
                      className={pixelCrisp ? 'active' : 'ghost'}
                      onClick={() => setPixelCrisp((prev) => !prev)}
                      title="Toggle nearest-neighbor crisp pixel rendering"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    >
                      Crisp
                    </button>
                  </div>
                )}
              </div>

              {/* Stage Viewport */}
              <div ref={stageViewportRef} className="review-focus-stage-viewport">
                {renderStageContent()}
              </div>

              {/* Reference Images Strip (if any) */}
              {info.annotation?.reference_images && info.annotation.reference_images.length > 0 && (
                <div
                  style={{
                    padding: '8px 14px',
                    borderTop: '1px solid var(--border-subtle)',
                    background: 'var(--bg-panel)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    overflowX: 'auto',
                  }}
                >
                  <span className="section-heading" style={{ flexShrink: 0 }}>Refs</span>
                  {info.annotation.reference_images.map((refRel) => (
                    <button
                      key={refRel}
                      type="button"
                      className={refPreviewRel === refRel ? 'active' : 'ghost'}
                      onClick={() =>
                        setRefPreviewRel((cur) => (cur === refRel ? null : refRel))
                      }
                      style={{ padding: 2, borderRadius: 4, flexShrink: 0 }}
                      title={refRel}
                    >
                      <img
                        src={captureFileUrl(refRel)}
                        alt={refRel}
                        style={{ width: 56, height: 34, objectFit: 'cover', borderRadius: 3, display: 'block' }}
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Right Inspector Sidebar */}
          <aside className="review-focus-sidebar">
            <div className="review-focus-sidebar-scroll">
              {/* Headline & Original Note */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className="section-heading">
                    {info.isAgentOrigin ? 'Delivery' : 'Request / Note'}
                  </span>
                  {info.timestampLabel && (
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {info.timestampLabel}
                    </span>
                  )}
                </div>
                <div
                  className={info.isPathTitle ? 'mono' : ''}
                  style={{
                    fontSize: info.isPathTitle ? 12.5 : 13.5,
                    fontWeight: 600,
                    color: 'var(--text-primary)',
                    lineHeight: 1.45,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {info.title}
                </div>
                {info.note && (
                  <div
                    style={{
                      fontSize: 12.5,
                      color: 'var(--text-secondary)',
                      lineHeight: 1.5,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {info.note}
                  </div>
                )}
                {info.tags.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                    {info.tags.map((tag) => (
                      <span key={tag} className="badge-neutral">{tag}</span>
                    ))}
                  </div>
                )}
              </div>

              {/* Agent Fix / Delivery Summary */}
              {info.agentSummary && (
                <div
                  data-testid="review-focus-agent-fix"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--accent-cyan-soft)',
                    border: '1px solid var(--accent-cyan-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    fontSize: 12.5,
                    color: 'var(--text-primary)',
                    lineHeight: 1.5,
                  }}
                >
                  <div>
                    <strong style={{ color: 'var(--accent-cyan)', fontSize: 11.5 }}>
                      {info.isAgentOrigin ? 'Delivery summary: ' : 'Agent fix: '}
                    </strong>
                    {info.agentSummary}
                  </div>
                  {info.verifyHint && (
                    <div
                      style={{
                        paddingTop: 6,
                        borderTop: '1px solid var(--accent-cyan-border)',
                        fontSize: 12,
                        color: 'var(--text-secondary)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div>
                        <strong style={{ color: 'var(--text-primary)', fontSize: 11.5 }}>
                          Verify:{' '}
                        </strong>
                        {info.verifyHint}
                      </div>
                      {effectiveVerifyTarget && bevyApi && (
                        <VerifyJumpButton
                          target={effectiveVerifyTarget.target}
                          origin={effectiveVerifyTarget.origin}
                          reviewUid={info.uid}
                          bevyApi={bevyApi}
                          gameProcApi={gameProcApi}
                          engine={engine}
                          hasPlayCommand={hasPlayCommand}
                        />
                      )}
                    </div>
                  )}
                  {!info.verifyHint && effectiveVerifyTarget && bevyApi && (
                    <div
                      style={{
                        paddingTop: 6,
                        borderTop: '1px solid var(--accent-cyan-border)',
                      }}
                    >
                      <VerifyJumpButton
                        target={effectiveVerifyTarget.target}
                        origin={effectiveVerifyTarget.origin}
                        reviewUid={info.uid}
                        bevyApi={bevyApi}
                        gameProcApi={gameProcApi}
                        engine={engine}
                        hasPlayCommand={hasPlayCommand}
                      />
                    </div>
                  )}
                </div>
              )}

              {!info.agentSummary && effectiveVerifyTarget && bevyApi && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <VerifyJumpButton
                    target={effectiveVerifyTarget.target}
                    origin={effectiveVerifyTarget.origin}
                    reviewUid={info.uid}
                    bevyApi={bevyApi}
                    gameProcApi={gameProcApi}
                    engine={engine}
                    hasPlayCommand={hasPlayCommand}
                  />
                </div>
              )}

              {/* Asset Warnings */}
              {info.assetItem?.warnings && info.assetItem.warnings.length > 0 && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--status-redo-soft)',
                    border: '1px solid var(--status-redo-border)',
                    fontSize: 11.5,
                    color: 'var(--status-redo)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  {info.assetItem.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              )}

              {info.isInbox &&
                !info.isReVerify &&
                info.inboxItem &&
                onChangeIntent &&
                (info.section === 'general_notes' ||
                  info.section === 'capture_annotation' ||
                  info.section === 'capture_reviews') && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-panel)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>
                      Agent mode
                    </span>
                    <FeedbackIntentToggle
                      value={info.intent === 'discuss' ? 'discuss' : 'implement'}
                      onChange={(next) => void onChangeIntent(info.inboxItem!, next)}
                      size="xs"
                      disabled={busy}
                      testIdPrefix="review-focus-intent"
                    />
                  </div>
                )}

              {/* Metadata Grid */}
              {metaRows.length > 0 && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <span className="section-heading">Details</span>
                  <dl
                    style={{
                      margin: 0,
                      display: 'grid',
                      gridTemplateColumns: '84px minmax(0, 1fr)',
                      gap: '5px 10px',
                      fontSize: 11.5,
                      lineHeight: 1.4,
                    }}
                  >
                    {metaRows.map((row) => (
                      <React.Fragment key={row.label}>
                        <dt style={{ color: 'var(--text-muted)' }}>{row.label}</dt>
                        <dd style={{ margin: 0, color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
                          {row.value}
                        </dd>
                      </React.Fragment>
                    ))}
                  </dl>
                </div>
              )}

              {/* Previous Rounds & Replies */}
              {((info.previousAgentFixes && info.previousAgentFixes.length > 0) ||
                (info.replies && info.replies.length > 0)) && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="section-heading">History &amp; thread</span>
                  <ReviewReplyThread
                    previousAgentFixes={info.previousAgentFixes}
                    replies={info.replies}
                    approvedMode={info.isResolved}
                    deletingReplyId={deletingReplyId}
                    itemIdForTestId={info.generalNote?.id}
                    renderCaptureThumb={(rel) => (
                      <button
                        type="button"
                        onClick={() => {
                          setRefPreviewRel(null);
                          setHistoricalCaptureRel(rel);
                        }}
                        style={{
                          padding: 0,
                          border: 'none',
                          background: 'transparent',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: 11,
                          color: 'var(--text-secondary)',
                          alignSelf: 'flex-start',
                        }}
                      >
                        {isVideoRel(rel) ? (
                          <video
                            src={captureFileUrl(rel)}
                            muted
                            preload="metadata"
                            style={{ width: 92, height: 54, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--border-subtle)' }}
                          />
                        ) : (
                          <img
                            src={captureFileUrl(rel)}
                            alt={rel}
                            style={{ width: 92, height: 54, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--border-subtle)' }}
                          />
                        )}
                        <span className="mono">View shot</span>
                      </button>
                    )}
                    onDeleteReply={(rep) => {
                      const target = info.inboxItem || (info.resolvedItem ? resolvedToInboxItem(info.resolvedItem) : null);
                      if (target) void onDeleteInboxReply(target, rep);
                    }}
                  />
                </div>
              )}

              {/* Inline Reply Composer */}
              {replyOpen && (
                <ReviewInlineReplyComposer
                  mode={replyComposerMode}
                  value={replyDraft}
                  onChange={setReplyDraft}
                  busy={busy}
                  inputTestId="review-focus-reply-input"
                  submitTestId="review-focus-reply-submit"
                  bareSendBackTestId="review-focus-sendback-bare"
                  onSubmit={() => void handleSubmitReply()}
                  onCancel={() => {
                    setPendingApproveWithDraft(null);
                    setReplyOpen(false);
                    setReplyDraft('');
                  }}
                  onSendBackWithoutNote={
                    replyComposerMode === 'reverify' && info.isInbox
                      ? () => void handleReopen()
                      : undefined
                  }
                />
              )}
            </div>

            {actionError && (
              <div
                data-testid="review-focus-action-error"
                style={{
                  padding: '8px 16px',
                  fontSize: 11.5,
                  color: 'var(--status-redo)',
                  background: 'var(--status-redo-soft)',
                  borderTop: '1px solid var(--status-redo-border)',
                  wordBreak: 'break-word',
                }}
              >
                {actionError}
              </div>
            )}

            {/* Sticky Action Footer */}
            <footer className="review-focus-footer">
              {confirmRemove ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, width: '100%' }}>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy}
                    onClick={() => setConfirmRemove(false)}
                    style={{ fontSize: 12, padding: '5px 10px' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={busy}
                    onClick={() => void handleConfirmDelete()}
                    style={{ fontSize: 12, padding: '5px 12px' }}
                  >
                    Confirm remove
                  </button>
                </div>
              ) : pendingApproveWithDraft ? (
                <div
                  data-testid="review-focus-unsent-guard"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    width: '100%',
                  }}
                >
                  <span style={{ fontSize: 11.5, color: 'var(--accent-text)', fontWeight: 500 }}>
                    Unsent reply draft — send it or discard &amp; {info.isCapture ? 'resolve' : 'approve'}?
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="ghost"
                      data-testid="review-focus-unsent-cancel"
                      disabled={busy}
                      onClick={() => setPendingApproveWithDraft(null)}
                      style={{ fontSize: 12, padding: '5px 10px' }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      data-testid="review-focus-unsent-send"
                      disabled={busy}
                      onClick={() => {
                        setPendingApproveWithDraft(null);
                        void handleSubmitReply();
                      }}
                      style={{
                        fontSize: 12,
                        padding: '5px 10px',
                        border: '1px solid var(--accent-border)',
                        background: 'var(--accent-soft)',
                        color: 'var(--accent-text)',
                      }}
                    >
                      Send Reply Instead
                    </button>
                    <button
                      type="button"
                      className="btn-approve"
                      data-testid="review-focus-unsent-discard-approve"
                      disabled={busy}
                      onClick={() => {
                        const mode = pendingApproveWithDraft;
                        setPendingApproveWithDraft(null);
                        setReplyOpen(false);
                        setReplyDraft('');
                        if (mode === 'approve-jump-next' && onApproveAndJumpNext && info.inboxItem) {
                          void onApproveAndJumpNext(info.inboxItem, info.generalNote);
                        } else {
                          void executePrimaryApprove();
                        }
                      }}
                      style={{ fontSize: 12, padding: '5px 12px' }}
                    >
                      {info.isCapture ? 'Discard & Resolve' : 'Discard & Approve'}
                    </button>
                  </div>
                </div>
              ) : info.isReVerify ? (
                <>
                  <div>
                    {info.generalNote && (
                      <button
                        type="button"
                        className="btn-remove-ghost"
                        disabled={busy}
                        onClick={() => setConfirmRemove(true)}
                        style={{ fontSize: 12, padding: '5px 9px' }}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {hasOtherJumpableInList && onJumpNextReview && (
                      <button
                        type="button"
                        className="ghost"
                        data-testid="review-focus-jump-next-btn"
                        disabled={busy}
                        onClick={() => void onJumpNextReview(info.uid)}
                        style={{ fontSize: 12, padding: '5px 10px', border: '1px solid var(--border-subtle)' }}
                      >
                        ⤳ Jump to next
                      </button>
                    )}
                    {!replyOpen && (
                      <button
                        type="button"
                        className="ghost"
                        data-testid="review-focus-reply-btn"
                        disabled={busy}
                        onClick={() => {
                          setReplyOpen(true);
                          setReplyDraft('');
                        }}
                        style={{ fontSize: 12, padding: '5px 10px', color: 'var(--accent-text)' }}
                      >
                        Reply
                      </button>
                    )}
                    {hasOtherJumpableInList && canLiveJumpNow && onApproveAndJumpNext && info.inboxItem && (
                      <button
                        type="button"
                        className="ghost"
                        data-testid="review-focus-approve-jump-next-btn"
                        disabled={busy}
                        onClick={() => void handleApproveAndJumpNextClick()}
                        style={{ fontSize: 12, padding: '5px 12px', border: '1px solid var(--status-approved)', color: 'var(--status-approved)' }}
                      >
                        Approve &amp; Jump Next
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-approve"
                      data-testid="review-focus-resolve-btn"
                      disabled={busy}
                      onClick={() => void handlePrimaryApprove()}
                      style={{ fontSize: 12, padding: '5px 14px' }}
                    >
                      {busy
                        ? info.isCapture
                          ? 'Resolving…'
                          : 'Approving…'
                        : info.isCapture
                          ? 'Resolve'
                          : 'Approve'}
                    </button>
                  </div>
                </>
              ) : info.isResolved ? (
                <>
                  <div>
                    {info.generalNote && (
                      <button
                        type="button"
                        className="btn-remove-ghost"
                        disabled={busy}
                        onClick={() => setConfirmRemove(true)}
                        style={{ fontSize: 12, padding: '5px 9px' }}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {!replyOpen && (
                      <button
                        type="button"
                        className="ghost"
                        data-testid="review-focus-reply-btn"
                        disabled={busy}
                        onClick={() => {
                          setReplyOpen(true);
                          setReplyDraft('');
                        }}
                        style={{ fontSize: 12, padding: '5px 10px', color: 'var(--accent-text)' }}
                      >
                        Reply &amp; Re-open
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="review-focus-reopen-btn"
                      disabled={busy}
                      onClick={() => void handleReopen()}
                      style={{ fontSize: 12, padding: '5px 12px' }}
                    >
                      Re-open
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn-remove-ghost"
                    disabled={busy}
                    onClick={() => setConfirmRemove(true)}
                    style={{ fontSize: 12, padding: '5px 9px' }}
                  >
                    Remove
                  </button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {decisionMatch && info.inboxItem && onReconcileDecisionMatch && (
                      <button
                        type="button"
                        disabled={busy || reconciling}
                        onClick={() => void onReconcileDecisionMatch(decisionMatch, info.inboxItem!)}
                        style={{ fontSize: 12, padding: '5px 9px' }}
                      >
                        {reconciling ? 'Moving…' : 'Move to Your Review'}
                      </button>
                    )}
                    {!replyOpen && (
                      <button
                        type="button"
                        className="ghost"
                        data-testid="review-focus-reply-btn"
                        disabled={busy}
                        onClick={() => {
                          setReplyOpen(true);
                          setReplyDraft('');
                        }}
                        style={{ fontSize: 12, padding: '5px 10px', color: 'var(--accent-text)' }}
                      >
                        Comment
                      </button>
                    )}
                    {info.generalNote && (
                      <button
                        type="button"
                        className="btn-approve"
                        data-testid="review-focus-resolve-btn"
                        disabled={busy}
                        onClick={() => void handlePrimaryApprove()}
                        style={{ fontSize: 12, padding: '5px 12px' }}
                      >
                        {busy ? 'Approving…' : 'Approve'}
                      </button>
                    )}
                  </div>
                </>
              )}
            </footer>
          </aside>
        </div>
      </div>
    </div>
  );
};
