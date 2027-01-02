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
import { useHotkeys } from '../design/useHotkeys.ts';
import { useProjectOverview } from '../design/useProjectOverview.ts';
import { appendTranscript } from '../design/useVoiceDictation.ts';
import { VoiceInputButton } from '../design/VoiceInputButton.tsx';
import { copyToClipboard } from '../shared/clipboard.ts';
import { formatCaptureStatus, formatReviewStatus } from '../shared/reviewLabels.ts';
import {
  buildResolvedReviews,
  GENERAL_NOTE_CATEGORIES,
  type InboxItem,
  type ResolvedArchiveGroup,
  type ResolvedReviewItem,
} from '../shared/reviewQueue.ts';
import type {
  CaptureMeta,
  DecisionNoteMatch,
  FeedbackCommitRef,
  FeedbackIntent,
  GeneralFeedbackNote,
  OverviewCommitSummary,
  ReviewReply,
} from '../shared/types.ts';
import { resolveEffectiveVerifyTarget } from '../shared/verifyTarget.ts';
import type { StudioTabContext } from './registry.ts';
import {
  ReviewFocusModal,
  type ReviewFocusEntry,
  type ReviewFocusInitialView,
} from './ReviewFocusModal.tsx';

type ReviewQueueTab = 'reverify' | 'agent';
type FocusSource = 'reverify' | 'agent' | 'resolved';

function shouldIgnoreCardClick(e: React.MouseEvent): boolean {
  if (typeof window !== 'undefined') {
    const sel = window.getSelection()?.toString().trim();
    if (sel) return true;
  }
  const target = e.target as HTMLElement | null;
  return Boolean(
    target?.closest('button, a, input, textarea, select, label, [role="button"]')
  );
}
type ActiveSectionFilter = 'all' | 'notes' | 'captures' | 'assets' | 'levels' | 'tuning' | 'other';
type ArchiveSectionFilter = 'all' | ResolvedArchiveGroup;
type ArchiveOriginFilter = 'all' | 'agent' | 'human';

const ACTIVE_SECTION_OPTIONS: Array<{ id: ActiveSectionFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'notes', label: 'Notes' },
  { id: 'captures', label: 'Captures' },
  { id: 'assets', label: 'Assets' },
  { id: 'levels', label: 'World' },
  { id: 'tuning', label: 'Tuning' },
  { id: 'other', label: 'Other' },
];

function classifyActiveSection(item: InboxItem): Exclude<ActiveSectionFilter, 'all'> {
  if (item.section === 'general_notes') return 'notes';
  if (item.section === 'capture_reviews' || item.section === 'capture_annotation') return 'captures';
  if (item.section === 'assets') return 'assets';
  if (item.section === 'level_entity_reviews' || item.section === 'level_pins') return 'levels';
  if (item.section === 'data_reviews') return 'tuning';
  return 'other';
}

function getItemNoteCategory(item: InboxItem): string | null {
  if (item.section !== 'general_notes') return null;
  const cat = item.generalNote?.category?.trim();
  return cat || 'Gameplay';
}

function captureFileUrl(rel: string): string {
  const encoded = rel
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `/api/files/capture/${encoded}`;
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

function findSuggestedCommitForNote(
  note: GeneralFeedbackNote,
  commits: OverviewCommitSummary[]
): FeedbackCommitRef | null {
  if (note.commit || commits.length === 0) return null;
  const startIso = note.created_at || note.updated_at;
  const endIso = note.approved_at || note.agent_fix?.addressed_at || note.updated_at;
  const startMs = Date.parse(startIso || '');
  const endMs = Date.parse(endIso || '');
  if (!Number.isFinite(startMs)) return null;
  const windowEnd = (Number.isFinite(endMs) ? Math.max(startMs, endMs) : startMs) + 30 * 60 * 1000;
  const match = commits.find((c) => {
    const cMs = Date.parse(c.at || '');
    return Number.isFinite(cMs) && cMs >= startMs - 60 * 1000 && cMs <= windowEnd;
  });
  if (!match) return null;
  return {
    sha: match.sha,
    shortSha: match.shortSha,
    subject: match.subject,
    author: match.author,
    at: match.at,
  };
}

function groupOpenBySection(
  items: InboxItem[]
): Array<{ groupKey: string; tabId: string; label: string; isGeneralNotes: boolean; items: InboxItem[] }> {
  const map = new Map<
    string,
    { groupKey: string; tabId: string; label: string; isGeneralNotes: boolean; items: InboxItem[] }
  >();
  for (const item of items) {
    const isGeneral = item.section === 'general_notes';
    const groupKey = isGeneral ? 'general_notes' : `${item.tabId}:${item.sectionLabel}`;
    const label = isGeneral ? 'General notes' : item.sectionLabel;
    const group = map.get(groupKey) || {
      groupKey,
      tabId: isGeneral ? 'general' : item.tabId,
      label,
      isGeneralNotes: isGeneral,
      items: [],
    };
    group.items.push(item);
    map.set(groupKey, group);
  }
  const groups = Array.from(map.values());
  // Keep General notes first right under the composer so newly added notes are immediately visible
  groups.sort((a, b) => {
    if (a.isGeneralNotes && !b.isGeneralNotes) return -1;
    if (!a.isGeneralNotes && b.isGeneralNotes) return 1;
    return 0;
  });
  return groups;
}

function resolveTargetKey(item: InboxItem): string | undefined {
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

function resolveResolvedTargetKey(item: ResolvedReviewItem): string | undefined {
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

function isCaptureInboxItem(item: InboxItem): boolean {
  return item.section === 'capture_reviews' || item.section === 'capture_annotation';
}

export const ReviewNotesTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  bevyApi,
  gameProcApi,
  mcpStatusApi,
  onSelectTab,
  onNavigate,
  navigationTarget,
}) => {
  const [captureMetaByRel, setCaptureMetaByRel] = useState<Record<string, CaptureMeta | null>>({});
  const [lastJumpedUid, setLastJumpedUid] = useState<string | null>(null);
  const [jumpNextBusy, setJumpNextBusy] = useState(false);
  const [jumpNextNotice, setJumpNextNotice] = useState<{ text: string; isError?: boolean } | null>(null);
  const hasPlayCommand = Boolean(config.commands?.play?.length);
  const [activeQueueTab, setActiveQueueTab] = useState<ReviewQueueTab>(() =>
    ledgerApi.inbox.counts.reVerify > 0 ? 'reverify' : 'agent'
  );
  const initialTabResolvedRef = useRef(!ledgerApi.loading);

  const [activeSectionFilter, setActiveSectionFilter] = useState<ActiveSectionFilter>('all');
  const [activeCategoryFilter, setActiveCategoryFilter] = useState<string>('all');
  const [activeIntentFilter, setActiveIntentFilter] = useState<'all' | FeedbackIntent>('all');

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [renderArchiveBody, setRenderArchiveBody] = useState(false);
  const [visualArchiveOpen, setVisualArchiveOpen] = useState(false);
  const archiveFirstRenderRef = useRef(true);

  const [archiveSectionFilter, setArchiveSectionFilter] = useState<ArchiveSectionFilter>('all');
  const [archiveOriginFilter, setArchiveOriginFilter] = useState<ArchiveOriginFilter>('all');
  const [archiveSearchQuery, setArchiveSearchQuery] = useState('');

  const [newNoteCategory, setNewNoteCategory] = useState<string>(GENERAL_NOTE_CATEGORIES[0]);
  const [newNoteIntent, setNewNoteIntent] = useState<FeedbackIntent>('implement');
  const [newNoteDraft, setNewNoteDraft] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const noteComposerInputRef = useRef<HTMLInputElement | null>(null);
  const [replyingUid, setReplyingUid] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [confirmApproveDraftUid, setConfirmApproveDraftUid] = useState<string | null>(null);
  const [deletingReplyId, setDeletingReplyId] = useState<string | null>(null);
  const [reconcilingUid, setReconcilingUid] = useState<string | null>(null);
  const [linkingCommitNoteId, setLinkingCommitNoteId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [highlightedNoteId, setHighlightedNoteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [togglingPlaytest, setTogglingPlaytest] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const [focusState, setFocusState] = useState<{
    source: FocusSource;
    uid: string;
    initialFocus?: ReviewFocusInitialView;
  } | null>(null);
  const [undoEntry, setUndoEntry] = useState<{
    label: string;
    restore: () => Promise<void>;
  } | null>(null);

  // Reset active queue filters cleanly when switching projects
  useEffect(() => {
    setActiveSectionFilter('all');
    setActiveCategoryFilter('all');
    setActiveIntentFilter('all');
    setCaptureMetaByRel({});
    setLastJumpedUid(null);
    setJumpNextNotice(null);
  }, [config.gameDir]);

  // Fetch capture metadata once when capture items appear in Ready to verify
  const hasCaptureInReVerify = ledgerApi.inbox.reVerify.some((it) => Boolean(it.captureRel));
  useEffect(() => {
    if (!hasCaptureInReVerify) return;
    let cancelled = false;
    void fetch('/api/captures')
      .then(async (r) => {
        if (!r.ok || cancelled) return;
        const data = (await r.json()) as { captures?: Array<{ rel: string; meta: CaptureMeta | null }> };
        if (!cancelled && Array.isArray(data.captures)) {
          const map: Record<string, CaptureMeta | null> = {};
          for (const c of data.captures) {
            if (c && typeof c.rel === 'string') map[c.rel] = c.meta ?? null;
          }
          setCaptureMetaByRel(map);
        }
      })
      .catch(() => {
        // ignore offline capture metadata fetch
      });
    return () => {
      cancelled = true;
    };
  }, [hasCaptureInReVerify, config.gameDir, ledgerApi.inbox.counts.reVerify]);

  const jumpableReVerify = useMemo(() => {
    return ledgerApi.inbox.reVerify
      .map((item) => {
        const capMeta = item.captureRel ? captureMetaByRel[item.captureRel] ?? null : null;
        const resolved = resolveEffectiveVerifyTarget(
          { agentFix: item.agentFix, pin: item.pin, annotation: item.annotation },
          capMeta
        );
        return resolved ? { item, resolved } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [ledgerApi.inbox.reVerify, captureMetaByRel]);

  const handleJumpNextReview = async (currentUid?: string) => {
    if (jumpNextBusy) return;
    setJumpNextBusy(true);
    setJumpNextNotice(null);
    try {
      const autoStart = !bevyApi.connected;
      const res = await bevyApi.verifyJumpNext({
        currentUid: currentUid ?? lastJumpedUid ?? undefined,
        autoStart,
      });
      if (res.ok && res.item) {
        if (res.launchUrl && typeof window !== 'undefined') {
          window.open(res.launchUrl, '_blank', 'noopener');
        }
        setLastJumpedUid(res.item.uid);
        setFocusState((cur) => (cur ? { ...cur, source: 'reverify', uid: res.item!.uid, initialFocus: undefined } : cur));
        setJumpNextNotice({
          text:
            res.mode === 'launched'
              ? `Launched & jumping to ${res.item.title} (${(res.index ?? 0) + 1}/${res.total ?? jumpableReVerify.length})`
              : `Jumped to ${res.item.title} (${(res.index ?? 0) + 1}/${res.total ?? jumpableReVerify.length})`,
        });
      } else {
        setJumpNextNotice({
          text:
            res.reason === 'missing_capability'
              ? 'Running game bridge does not bind jump_to yet'
              : res.reason === 'no_jumpable_items'
                ? 'No jumpable review items'
                : res.error || 'Could not jump to next review point',
          isError: res.reason !== 'no_jumpable_items',
        });
      }
    } catch (err) {
      setJumpNextNotice({
        text: err instanceof Error ? err.message : 'Jump failed',
        isError: true,
      });
    } finally {
      setJumpNextBusy(false);
    }
  };

  const { overview, refresh: refreshOverview } = useProjectOverview({
    ledgerStamp: ledgerApi.ledger.updated_at,
    mcpRequests: mcpStatusApi?.status?.totalRequests,
  });

  const decisionMatchByUid = useMemo(() => {
    const map = new Map<string, DecisionNoteMatch>();
    for (const m of overview?.decisionTriage?.result?.noteMatches || []) {
      map.set(m.itemUid, m);
    }
    return map;
  }, [overview?.decisionTriage?.result?.noteMatches]);

  const handleReconcileDecisionMatch = async (match: DecisionNoteMatch, item: InboxItem) => {
    setReconcilingUid(match.itemUid);
    try {
      const resp = await fetch('/api/ledger/agent-addressed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          section: match.section === 'capture_annotation' ? 'capture_reviews' : match.section,
          key: match.key,
          ...(match.annotationId ? { annotationId: match.annotationId } : {}),
          ...(match.customTabId ? { tabId: match.customTabId } : {}),
          summary: `Possible fix flagged by Change Report (${Math.round(match.matchProb * 100)}% match) from ${match.sourceLabel}.`,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      await Promise.all([ledgerApi.refresh(), refreshOverview()]);
      setUndoEntry({
        label: `Moved "${match.title}" to Your Review`,
        restore: async () => {
          await ledgerApi.reopenInboxItem(item);
          await Promise.all([ledgerApi.refresh(), refreshOverview()]);
        },
      });
    } catch {
      // Non-fatal
    } finally {
      setReconcilingUid(null);
    }
  };

  // Smooth grid-row expand/collapse for the bottom Approved archive (unmounted when collapsed)
  useEffect(() => {
    if (archiveFirstRenderRef.current) {
      archiveFirstRenderRef.current = false;
      setRenderArchiveBody(archiveOpen);
      setVisualArchiveOpen(archiveOpen);
      return;
    }
    if (archiveOpen) {
      setRenderArchiveBody(true);
      setVisualArchiveOpen(false);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisualArchiveOpen(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }
    setVisualArchiveOpen(false);
    const timer = window.setTimeout(() => {
      setRenderArchiveBody(false);
    }, 230);
    return () => window.clearTimeout(timer);
  }, [archiveOpen]);

  useHotkeys(
    {
      Escape: () => {
        if (confirmRemoveId) setConfirmRemoveId(null);
      },
    },
    Boolean(confirmRemoveId && !focusState)
  );

  const { ledger, inbox } = ledgerApi;
  const commits = overview?.recentCommits || [];
  const mcpStatus = mcpStatusApi?.status || null;
  const mcpConnected = Boolean(mcpStatus?.connected);
  const mcpClientName = mcpStatus?.lastClient?.name || 'Agent connected';
  const playtestAfterFixes = Boolean(ledger.queue_preferences?.playtest_after_fixes);
  const legacyGeneralText = (ledger.general_feedback || '').trim();

  const allGeneralNotes = useMemo(
    () => (Array.isArray(ledger.general_notes) ? ledger.general_notes.filter(Boolean) : []),
    [ledger.general_notes]
  );

  // Pick initial tab once ledger finishes loading (Your Review if items wait for sign-off, else Agent Review)
  useEffect(() => {
    if (initialTabResolvedRef.current || ledgerApi.loading) return;
    initialTabResolvedRef.current = true;
    setActiveQueueTab(inbox.counts.reVerify > 0 ? 'reverify' : 'agent');
  }, [ledgerApi.loading, inbox.counts.reVerify]);

  const handleSelectQueueTab = (tab: ReviewQueueTab) => {
    initialTabResolvedRef.current = true;
    setActiveQueueTab(tab);
  };

  // Focus a specific note card or sub-tab when deep-linked from Home / Activity / Mini Queue
  useEffect(() => {
    if (!navigationTarget || navigationTarget.tabId !== 'review' || !navigationTarget.key) return;
    const targetId = navigationTarget.key;
    if (targetId === 'agent' || targetId === 'reverify') {
      initialTabResolvedRef.current = true;
      setActiveQueueTab(targetId);
      return;
    }
    const targetNote = allGeneralNotes.find((n) => n.id === targetId);
    if (targetNote?.status === 'approved') {
      setArchiveOpen(true);
      setArchiveSectionFilter('all');
      setArchiveOriginFilter('all');
      setArchiveSearchQuery('');
    } else if (targetNote) {
      const isReVerify = targetNote.status === 're-review' || Boolean(targetNote.agent_fix?.summary);
      initialTabResolvedRef.current = true;
      setActiveQueueTab(isReVerify ? 'reverify' : 'agent');
    }
    setHighlightedNoteId(targetId);
    const delay = targetNote?.status === 'approved' ? 120 : 60;
    const timer = window.setTimeout(() => {
      const escaped =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(targetId)
          : targetId.replace(/["\\]/g, '\\$&');
      const el = document.querySelector(`[data-testid="review-note-card-${escaped}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, delay);
    const clearHighlight = window.setTimeout(() => {
      setHighlightedNoteId((cur) => (cur === targetId ? null : cur));
    }, 2600);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(clearHighlight);
    };
  }, [navigationTarget?.nonce, navigationTarget?.tabId, navigationTarget?.key, allGeneralNotes]);

  const navigate = (tabId: string, targetKey?: string) => {
    if (onNavigate) {
      onNavigate(tabId, targetKey);
    } else {
      onSelectTab(tabId);
    }
  };

  // Quality gate progress bar math (matching ProjectHomeTab)
  const assetsTotal = overview?.counts.assetsTotal ?? ledgerApi.items.length;
  const assetsApproved =
    overview?.counts.assetsApproved ?? ledgerApi.items.filter((i) => i.status === 'approved').length;
  const reVerifyCount = inbox.counts.reVerify;
  const openAgentCount = inbox.counts.forAgent;
  const gateDenominator = Math.max(
    1,
    assetsTotal + Math.max(0, reVerifyCount + openAgentCount - (assetsTotal - assetsApproved))
  );
  const approvedPct = Math.min(100, Math.round((assetsApproved / gateDenominator) * 100));
  const reVerifyPct = Math.min(100 - approvedPct, Math.round((reVerifyCount / gateDenominator) * 100));
  const openAgentPct = Math.min(100 - approvedPct - reVerifyPct, Math.round((openAgentCount / gateDenominator) * 100));

  // Strictly disjoint historical bucket: all past/resolved reviews with history live in the collapsible archive
  const resolvedReviews = useMemo(
    () => buildResolvedReviews(ledger, ledgerApi.items),
    [ledger, ledgerApi.items]
  );

  const archiveSectionCounts = useMemo(
    () => ({
      all: resolvedReviews.length,
      notes: resolvedReviews.filter((r) => r.archiveGroup === 'notes').length,
      captures: resolvedReviews.filter((r) => r.archiveGroup === 'captures').length,
      other: resolvedReviews.filter((r) => r.archiveGroup === 'other').length,
    }),
    [resolvedReviews]
  );

  const sectionScopedResolved = useMemo(() => {
    if (archiveSectionFilter === 'all') return resolvedReviews;
    return resolvedReviews.filter((r) => r.archiveGroup === archiveSectionFilter);
  }, [resolvedReviews, archiveSectionFilter]);

  const archiveCounts = useMemo(
    () => ({
      all: sectionScopedResolved.length,
      agent: sectionScopedResolved.filter((r) => r.origin === 'agent').length,
      human: sectionScopedResolved.filter((r) => r.origin !== 'agent').length,
    }),
    [sectionScopedResolved]
  );

  const filteredResolvedReviews = useMemo(() => {
    const q = archiveSearchQuery.trim().toLowerCase();
    return sectionScopedResolved.filter((item) => {
      const isAgent = item.origin === 'agent';
      if (archiveOriginFilter === 'agent' && !isAgent) return false;
      if (archiveOriginFilter === 'human' && isAgent) return false;
      if (!q) return true;
      const gnote = item.generalNote;
      const hay = [
        item.sectionLabel,
        item.taskBadge || '',
        item.title,
        item.note,
        item.agentSummary || '',
        item.verifyHint || '',
        item.verificationCapture || '',
        ...(item.previousAgentFixes || []).map(
          (f) => `${f.summary} ${f.verify_hint || ''} ${f.commit?.shortSha || ''} ${f.commit?.subject || ''}`
        ),
        ...(gnote?.replies || []).map((r) => r.text),
        item.commit ? `${item.commit.sha} ${item.commit.shortSha} ${item.commit.subject}` : '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [sectionScopedResolved, archiveOriginFilter, archiveSearchQuery]);

  const currentBucketItems = activeQueueTab === 'reverify' ? inbox.reVerify : inbox.forAgent;

  const activeSectionCounts = useMemo(() => {
    const counts: Record<Exclude<ActiveSectionFilter, 'all'>, number> = {
      notes: 0,
      captures: 0,
      assets: 0,
      levels: 0,
      tuning: 0,
      other: 0,
    };
    for (const item of currentBucketItems) {
      counts[classifyActiveSection(item)] += 1;
    }
    return counts;
  }, [currentBucketItems]);

  const nonZeroActiveSections = useMemo(
    () =>
      ACTIVE_SECTION_OPTIONS.filter(
        (opt) => opt.id !== 'all' && activeSectionCounts[opt.id] > 0
      ),
    [activeSectionCounts]
  );

  const activeCategoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (activeSectionFilter !== 'all' && activeSectionFilter !== 'notes') return counts;
    for (const item of currentBucketItems) {
      const cat = getItemNoteCategory(item);
      if (!cat) continue;
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
    return counts;
  }, [currentBucketItems, activeSectionFilter]);

  const nonZeroActiveCategories = useMemo(
    () => Array.from(activeCategoryCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    [activeCategoryCounts]
  );

  const activeIntentCounts = useMemo(() => {
    let implement = 0;
    let discuss = 0;
    if (activeQueueTab === 'agent') {
      for (const item of currentBucketItems) {
        if (item.intent === 'discuss') discuss += 1;
        else implement += 1;
      }
    }
    return { implement, discuss };
  }, [activeQueueTab, currentBucketItems]);

  const showIntentFilter =
    activeQueueTab === 'agent' &&
    ((activeIntentCounts.discuss > 0 && activeIntentCounts.implement > 0) ||
      activeIntentFilter !== 'all');

  const isActiveFiltered =
    activeSectionFilter !== 'all' ||
    activeCategoryFilter !== 'all' ||
    (activeQueueTab === 'agent' && activeIntentFilter !== 'all');
  const showActiveFilterBar =
    nonZeroActiveSections.length >= 2 ||
    nonZeroActiveCategories.length >= 2 ||
    showIntentFilter ||
    isActiveFiltered;

  const applyActiveFilters = (list: InboxItem[], includeIntent: boolean) =>
    list.filter((item) => {
      if (activeSectionFilter !== 'all' && classifyActiveSection(item) !== activeSectionFilter) {
        return false;
      }
      if (activeCategoryFilter !== 'all') {
        const cat = getItemNoteCategory(item);
        if (cat !== activeCategoryFilter) return false;
      }
      if (includeIntent && activeIntentFilter !== 'all') {
        const itemIntent: FeedbackIntent = item.intent === 'discuss' ? 'discuss' : 'implement';
        if (itemIntent !== activeIntentFilter) return false;
      }
      return true;
    });

  const visibleReVerify = useMemo(
    () => applyActiveFilters(inbox.reVerify, false),
    [inbox.reVerify, activeSectionFilter, activeCategoryFilter]
  );
  const visibleForAgent = useMemo(
    () => applyActiveFilters(inbox.forAgent, true),
    [inbox.forAgent, activeSectionFilter, activeCategoryFilter, activeIntentFilter]
  );
  const agentGroups = useMemo(() => groupOpenBySection(visibleForAgent), [visibleForAgent]);

  const focusEntries = useMemo<ReviewFocusEntry[]>(() => {
    if (!focusState) return [];
    if (focusState.source === 'reverify') {
      return visibleReVerify.map((item) => ({ kind: 'inbox', item }));
    }
    if (focusState.source === 'agent') {
      return visibleForAgent.map((item) => ({ kind: 'inbox', item }));
    }
    return filteredResolvedReviews.map((item) => ({ kind: 'resolved', item }));
  }, [focusState, visibleReVerify, visibleForAgent, filteredResolvedReviews]);

  const pendingFocusAdvanceRef = useRef<{
    source: FocusSource;
    removedUid: string;
    nextUid: string | null;
  } | null>(null);

  // Close or deterministically advance focus modal when the active item leaves the current list
  useEffect(() => {
    if (!focusState) return;
    if (focusEntries.length === 0) {
      pendingFocusAdvanceRef.current = null;
      setFocusState(null);
      return;
    }
    if (!focusEntries.some((e) => e.item.uid === focusState.uid)) {
      const pending = pendingFocusAdvanceRef.current;
      if (
        pending &&
        pending.source === focusState.source &&
        pending.removedUid === focusState.uid
      ) {
        pendingFocusAdvanceRef.current = null;
        if (pending.nextUid && focusEntries.some((e) => e.item.uid === pending.nextUid)) {
          setFocusState({ source: pending.source, uid: pending.nextUid, initialFocus: undefined });
          return;
        }
        setFocusState((cur) =>
          cur ? { ...cur, uid: focusEntries[0].item.uid, initialFocus: undefined } : null
        );
        return;
      }
      setFocusState((cur) => (cur ? { ...cur, uid: focusEntries[0].item.uid, initialFocus: undefined } : null));
    }
  }, [focusState, focusEntries]);

  const getNextUidAfterRemoval = (source: FocusSource, currentUid: string): string | null => {
    const list =
      source === 'reverify'
        ? visibleReVerify
        : source === 'agent'
          ? visibleForAgent
          : filteredResolvedReviews;
    const idx = list.findIndex((x) => x.uid === currentUid);
    if (idx < 0) return list[0]?.uid ?? null;
    return list[idx + 1]?.uid ?? list[idx - 1]?.uid ?? null;
  };

  const primeFocusAdvance = (source: FocusSource, removedUid: string): string | null => {
    const nextUid = getNextUidAfterRemoval(source, removedUid);
    pendingFocusAdvanceRef.current = { source, removedUid, nextUid };
    return nextUid;
  };

  const advanceFocusAfter = (source: FocusSource, removedUid: string, nextUid: string | null) => {
    if (
      pendingFocusAdvanceRef.current?.source === source &&
      pendingFocusAdvanceRef.current?.removedUid === removedUid
    ) {
      pendingFocusAdvanceRef.current = null;
    }
    setFocusState((cur) => {
      if (!cur || cur.source !== source || cur.uid !== removedUid) return cur;
      return nextUid ? { source, uid: nextUid, initialFocus: undefined } : null;
    });
  };

  const buildUndoRestore = (item: InboxItem): (() => Promise<void>) | null => {
    if (item.section === 'capture_reviews') {
      const prev = ledger.capture_reviews?.[item.key];
      if (!prev) return null;
      const snap = JSON.parse(JSON.stringify(prev));
      return () =>
        ledgerApi.restoreCaptureState({
          rel: item.key,
          whole: {
            status: snap.status,
            tags: snap.tags,
            note: snap.note,
            agent_fix: snap.agent_fix ?? null,
            previous_agent_fixes: snap.previous_agent_fixes || [],
            replies: snap.replies || [],
          },
        });
    }
    if (item.section === 'capture_annotation' && item.captureRel && item.annotation) {
      const snap = JSON.parse(JSON.stringify(item.annotation));
      const rel = item.captureRel;
      return () =>
        ledgerApi.restoreCaptureState({
          rel,
          annotationId: snap.id,
          annotation: {
            status: snap.status,
            note: snap.note,
            tags: snap.tags,
            category: snap.category,
            agent_fix: snap.agent_fix ?? null,
            previous_agent_fixes: snap.previous_agent_fixes || [],
            replies: snap.replies || [],
          },
        });
    }
    if (item.section === 'general_notes' && item.generalNote) {
      const snap = JSON.parse(JSON.stringify(item.generalNote));
      return async () => {
        await ledgerApi.restoreGeneralNoteState({ id: snap.id, snapshot: snap });
      };
    }
    return null;
  };

  const handleApproveInbox = async (item: InboxItem): Promise<boolean> => {
    const baseRestoreFn = buildUndoRestore(item);
    setBusyId(item.uid);
    try {
      const res = await ledgerApi.approveInboxItem(item);
      if (replyingUid === item.uid || (item.generalNote && replyingUid === item.generalNote.id)) {
        setReplyingUid(null);
        setReplyDraft('');
      }
      setConfirmApproveDraftUid((cur) => (cur === item.uid || cur === item.generalNote?.id ? null : cur));
      if (baseRestoreFn) {
        const restoreFn =
          res.autoArchived && res.archivedRel
            ? async () => {
                await ledgerApi.archiveCapture(res.archivedRel!, false);
                await baseRestoreFn();
              }
            : baseRestoreFn;
        setUndoEntry({
          label: isCaptureInboxItem(item)
            ? res.autoArchived
              ? `Resolved ${item.taskBadge || item.title} — capture archived`
              : `Resolved ${item.taskBadge || item.title}`
            : item.section === 'general_notes'
              ? 'Approved — moved to Approved archive'
              : `Approved ${item.title}`,
          restore: restoreFn,
        });
      }
      await refreshOverview();
      return true;
    } catch {
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const handleReopenInbox = async (item: InboxItem) => {
    const restoreFn = buildUndoRestore(item);
    setBusyId(item.uid);
    try {
      await ledgerApi.reopenInboxItem(item);
      if (replyingUid === item.uid || (item.generalNote && replyingUid === item.generalNote.id)) {
        setReplyingUid(null);
        setReplyDraft('');
      }
      if (restoreFn) {
        setUndoEntry({
          label: 'Sent back to Open for agent — previous agent reply preserved',
          restore: restoreFn,
        });
      }
      await refreshOverview();
    } finally {
      setBusyId(null);
    }
  };

  const resolvedToInboxItem = (item: ResolvedReviewItem, keyOverride?: string): InboxItem => ({
    uid: item.uid,
    bucket: 'agent',
    section: item.section,
    tabId: item.tabId,
    sectionLabel: item.sectionLabel,
    key: keyOverride ?? (item.section === 'capture_annotation' ? item.captureRel || item.key : item.key),
    title: item.title,
    status: item.section === 'general_notes' ? 'approved' : 'resolved',
    note: item.note,
    tags: [],
    captureRel: keyOverride ?? item.captureRel,
    annotation: item.annotation,
    generalNote: item.generalNote,
    pin: item.pin,
    customTabId: item.customTabId,
  });

  const handleSubmitItemReply = async (item: InboxItem, reopen: boolean, textOverride?: string): Promise<boolean> => {
    const text = (textOverride ?? replyDraft).trim();
    if (!text) return false;
    setBusyId(item.uid);
    try {
      const res = await ledgerApi.replyToInboxItem(item, text, { reopen });
      if (!res) return false;
      setUndoEntry({
        label: reopen
          ? 'Replied & sent back to Agent Review'
          : 'Added follow-up comment',
        restore: async () => {
          await ledgerApi.deleteInboxItemReply(item, res.reply.id, {
            restoreReReview: reopen,
            previousStatus: res.previousStatus,
          });
          await refreshOverview();
        },
      });
      setReplyingUid(null);
      setReplyDraft('');
      await refreshOverview();
      return true;
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitResolvedReply = async (item: ResolvedReviewItem, textOverride?: string): Promise<boolean> => {
    const text = (textOverride ?? replyDraft).trim();
    if (!text) return false;
    setBusyId(item.uid);
    try {
      let targetKey = item.section === 'capture_annotation' ? item.captureRel || item.key : item.key;
      const wasArchived = Boolean(item.archivedCapture);
      if (wasArchived && (item.section === 'capture_reviews' || item.section === 'capture_annotation')) {
        const restoredRel = await ledgerApi.archiveCapture(targetKey, false);
        if (restoredRel) targetKey = restoredRel;
      }
      const asInbox = resolvedToInboxItem(item, targetKey);
      const res = await ledgerApi.replyToInboxItem(asInbox, text, { reopen: true });
      if (!res) return false;
      setUndoEntry({
        label: 'Added follow-up reply and re-opened into Agent Review',
        restore: async () => {
          await ledgerApi.deleteInboxItemReply(asInbox, res.reply.id, {
            restoreReReview: true,
            previousStatus: res.previousStatus,
          });
          if (wasArchived && !targetKey.startsWith('_archive/')) {
            await ledgerApi.archiveCapture(targetKey, true);
          }
          await refreshOverview();
        },
      });
      setReplyingUid(null);
      setReplyDraft('');
      await refreshOverview();
      return true;
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteInboxReply = async (item: InboxItem, reply: ReviewReply) => {
    setDeletingReplyId(reply.id);
    try {
      const removed = await ledgerApi.deleteInboxItemReply(item, reply.id);
      if (!removed) return;
      setUndoEntry({
        label: 'Deleted comment',
        restore: async () => {
          await ledgerApi.replyToInboxItem(item, removed.text, {
            reopen: false,
            replyId: removed.id,
            at: removed.at,
            author: removed.author,
          });
          await refreshOverview();
        },
      });
      await refreshOverview();
    } finally {
      setDeletingReplyId(null);
    }
  };

  const handleReopenResolved = async (item: ResolvedReviewItem) => {
    if (item.generalNote) {
      await handleNoteStatusChange(
        item.generalNote,
        'open',
        'Re-opened archived note into Agent Review'
      );
      return;
    }

    setBusyId(item.uid);
    try {
      if (item.section === 'capture_annotation' && item.captureRel && item.annotation) {
        const origRel = item.captureRel;
        const wasArchived = Boolean(item.archivedCapture);
        const snap = JSON.parse(JSON.stringify(item.annotation));
        let targetRel = origRel;
        if (wasArchived) {
          const restoredRel = await ledgerApi.archiveCapture(origRel, false);
          if (restoredRel) targetRel = restoredRel;
        }
        await ledgerApi.saveCaptureAnnotation({
          rel: targetRel,
          annotation: { ...item.annotation, status: 'open' },
          clearAgentFix: true,
        });
        setUndoEntry({
          label: `Re-opened ${item.taskBadge || item.title} into Agent Review`,
          restore: async () => {
            await ledgerApi.restoreCaptureState({
              rel: targetRel,
              annotationId: snap.id,
              annotation: {
                status: snap.status,
                note: snap.note,
                tags: snap.tags,
                category: snap.category,
                agent_fix: snap.agent_fix ?? null,
                previous_agent_fixes: snap.previous_agent_fixes || [],
              },
            });
            if (wasArchived && !targetRel.startsWith('_archive/')) {
              await ledgerApi.archiveCapture(targetRel, true);
            }
            await refreshOverview();
          },
        });
      } else if (item.section === 'capture_reviews' && item.captureRel) {
        const origRel = item.captureRel;
        const wasArchived = Boolean(item.archivedCapture);
        const prev = ledger.capture_reviews?.[origRel];
        const snap = prev ? JSON.parse(JSON.stringify(prev)) : null;
        let targetRel = origRel;
        if (wasArchived) {
          const restoredRel = await ledgerApi.archiveCapture(origRel, false);
          if (restoredRel) targetRel = restoredRel;
        }
        await ledgerApi.setCaptureVerdict({ rel: targetRel, status: 'edit' });
        if (snap) {
          setUndoEntry({
            label: `Re-opened ${item.title} into Agent Review`,
            restore: async () => {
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
              if (wasArchived && !targetRel.startsWith('_archive/')) {
                await ledgerApi.archiveCapture(targetRel, true);
              }
              await refreshOverview();
            },
          });
        }
      } else {
        const asInbox: InboxItem = {
          uid: item.uid,
          bucket: 'agent',
          section: item.section,
          tabId: item.tabId,
          sectionLabel: item.sectionLabel,
          key: item.key,
          title: item.title,
          status: 'approved',
          note: item.note,
          tags: [],
          pin: item.pin,
          customTabId: item.customTabId,
        };
        await ledgerApi.reopenInboxItem(asInbox);
        setUndoEntry({
          label: `Re-opened ${item.title} into Agent Review`,
          restore: async () => {
            await ledgerApi.approveInboxItem(asInbox);
            await refreshOverview();
          },
        });
      }
      await refreshOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleDismissInbox = async (item: InboxItem) => {
    setBusyId(item.uid);
    try {
      await ledgerApi.dismissInboxItem(item);
      setConfirmRemoveId((cur) => (cur === item.uid ? null : cur));
      await refreshOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleAddNote = async () => {
    const text = newNoteDraft.trim();
    if (!text || addingNote) return;
    setAddingNote(true);
    try {
      const created = await ledgerApi.saveGeneralNote({
        scope: 'game',
        category: newNoteCategory,
        note: text,
        intent: newNoteIntent,
        status: 'open',
      });
      if (created) {
        setNewNoteDraft('');
        setNewNoteIntent('implement');
      }
    } finally {
      setAddingNote(false);
    }
  };

  const handleChangeItemIntent = async (item: InboxItem, nextIntent: FeedbackIntent) => {
    const targetBusyId =
      item.section === 'general_notes' && item.generalNote ? item.generalNote.id : item.uid;
    setBusyId(targetBusyId);
    try {
      if (item.section === 'general_notes' && item.generalNote) {
        await ledgerApi.saveGeneralNote({ id: item.generalNote.id, intent: nextIntent });
      } else if (item.section === 'capture_annotation' && item.annotation) {
        await ledgerApi.saveCaptureAnnotation({
          rel: item.captureRel || item.key,
          annotation: { ...item.annotation, intent: nextIntent },
        });
      } else if (item.section === 'capture_reviews') {
        await ledgerApi.setCaptureVerdict({
          rel: item.captureRel || item.key,
          intent: nextIntent,
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleNoteStatusChange = async (
    note: GeneralFeedbackNote,
    nextStatus: 'open' | 'approved',
    label: string
  ): Promise<boolean> => {
    setBusyId(note.id);
    const snap: GeneralFeedbackNote = JSON.parse(JSON.stringify(note));
    try {
      const saved = await ledgerApi.saveGeneralNote({ id: note.id, status: nextStatus });
      if (!saved) return false;
      if (replyingUid === note.id) {
        setReplyingUid(null);
        setReplyDraft('');
      }
      setConfirmApproveDraftUid((cur) => (cur === note.id ? null : cur));
      setUndoEntry({
        label,
        restore: async () => {
          await ledgerApi.restoreGeneralNoteState({ id: snap.id, snapshot: snap });
          await refreshOverview();
        },
      });
      await refreshOverview();
      return true;
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitNoteReply = async (note: GeneralFeedbackNote, textOverride?: string): Promise<boolean> => {
    const text = (textOverride ?? replyDraft).trim();
    if (!text) return false;
    setBusyId(note.id);
    const snap: GeneralFeedbackNote = JSON.parse(JSON.stringify(note));
    try {
      const saved = await ledgerApi.saveGeneralNote({ id: note.id, replyText: text });
      if (!saved) return false;
      setUndoEntry({
        label:
          note.status === 'approved'
            ? 'Added follow-up reply and moved back to Open for agent'
            : 'Added follow-up reply',
        restore: async () => {
          await ledgerApi.restoreGeneralNoteState({ id: snap.id, snapshot: snap });
          await refreshOverview();
        },
      });
      setReplyingUid(null);
      setReplyDraft('');
      await refreshOverview();
      return true;
    } finally {
      setBusyId(null);
    }
  };

  const handleLinkNoteCommit = async (note: GeneralFeedbackNote, commit: FeedbackCommitRef | null) => {
    setBusyId(note.id);
    try {
      await ledgerApi.saveGeneralNote({ id: note.id, commit });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveNote = async (noteId: string) => {
    setBusyId(noteId);
    try {
      await ledgerApi.removeGeneralNote(noteId);
      setConfirmRemoveId((cur) => (cur === noteId ? null : cur));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunUndo = async () => {
    if (!undoEntry) return;
    const fn = undoEntry.restore;
    setUndoEntry(null);
    await fn();
  };

  const handleTogglePlaytest = async () => {
    if (togglingPlaytest) return;
    setTogglingPlaytest(true);
    try {
      await ledgerApi.setQueuePreferences({ playtest_after_fixes: !playtestAfterFixes });
    } finally {
      setTogglingPlaytest(false);
    }
  };

  const handleCopyForAgent = async () => {
    const md = ledgerApi.buildReviewPromptMarkdown();
    await copyToClipboard(md);
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  const handleMigrateLegacyGeneral = async () => {
    if (!legacyGeneralText || migratingLegacy) return;
    setMigratingLegacy(true);
    try {
      await ledgerApi.saveGeneralNote({
        scope: 'game',
        category: 'Gameplay',
        note: legacyGeneralText,
        status: 'open',
      });
      await ledgerApi.setGeneralFeedback('');
    } finally {
      setMigratingLegacy(false);
    }
  };

  const renderCaptureThumb = (
    rel: string,
    widthOrOpts:
      | number
      | {
          width?: number;
          height?: number;
          badgeLabel?: string;
          captionRel?: string;
          navTargetKey?: string;
          testId?: string;
          title?: string;
          onOpen?: () => void;
        } = 180,
    heightArg = 104
  ) => {
    const opts = typeof widthOrOpts === 'number' ? { width: widthOrOpts, height: heightArg } : widthOrOpts;
    const width = opts.width ?? 180;
    const height = opts.height ?? 104;
    const badgeLabel = opts.badgeLabel ?? 'Verify shot ↗';
    const captionRel = opts.captionRel || rel;
    const testId = opts.testId || `review-verify-thumb-${rel}`;
    const title = opts.title || `Inspect capture: ${captionRel}`;
    return (
      <button
        type="button"
        data-testid={testId}
        onClick={(e) => {
          e.stopPropagation();
          if (opts.onOpen) {
            opts.onOpen();
          }
        }}
        title={title}
        style={{
          padding: 0,
          border: 'none',
          background: 'transparent',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          width,
          maxWidth: '100%',
          textAlign: 'left',
          flexShrink: 0,
        }}
      >
        <div
          className="img-frame"
          style={{
            position: 'relative',
            width: '100%',
            height,
            background: 'var(--bg-input)',
            overflow: 'hidden',
          }}
        >
          {isVideoRel(rel) ? (
            <video
              src={captureFileUrl(rel)}
              muted
              preload="metadata"
              playsInline
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', pointerEvents: 'none' }}
            />
          ) : (
            <img
              src={captureFileUrl(rel)}
              alt={captionRel}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          )}
          <span
            className="mono"
            style={{
              position: 'absolute',
              bottom: 5,
              right: 5,
              fontSize: 10,
              padding: '1px 6px',
              borderRadius: 4,
              background: 'rgba(20, 19, 18, 0.84)',
              color: '#f4efe6',
            }}
          >
            {badgeLabel}
          </span>
        </div>
        <span
          className="mono"
          style={{
            fontSize: 10.5,
            color: 'var(--text-tertiary)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            width: '100%',
          }}
        >
          {captionRel.split('/').pop()}
        </span>
      </button>
    );
  };

  const renderCommitControls = (note: GeneralFeedbackNote, busy: boolean, allowSuggest: boolean) => {
    if (note.commit) {
      return (
        <span
          data-testid={`review-note-commit-${note.id}`}
          className="badge-neutral mono"
          title={`${note.commit.sha}${note.commit.subject ? ` — ${note.commit.subject}` : ''}`}
          style={{ maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis' }}
        >
          <span>{note.commit.shortSha}</span>
          <button
            type="button"
            className="ghost"
            disabled={busy}
            aria-label="Unlink commit"
            title="Unlink commit"
            onClick={() => void handleLinkNoteCommit(note, null)}
            style={{ padding: '0 2px', marginLeft: 2, fontSize: 10, color: 'var(--text-muted)' }}
          >
            ✕
          </button>
        </span>
      );
    }
    if (!allowSuggest) return null;
    const suggestedCommit = findSuggestedCommitForNote(note, commits);
    return (
      <>
        {suggestedCommit && (
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => void handleLinkNoteCommit(note, suggestedCommit)}
            title={`Pin commit ${suggestedCommit.shortSha}: ${suggestedCommit.subject}`}
            style={{
              fontSize: 10.5,
              padding: '2px 6px',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <span className="mono">{suggestedCommit.shortSha}</span> · Pin
          </button>
        )}
        {commits.length > 0 &&
          (linkingCommitNoteId === note.id ? (
            <select
              autoFocus
              aria-label="Link git commit"
              disabled={busy}
              value=""
              onBlur={() => setLinkingCommitNoteId(null)}
              onChange={(e) => {
                const picked = commits.find((c) => c.sha === e.target.value);
                setLinkingCommitNoteId(null);
                if (!picked) return;
                void handleLinkNoteCommit(note, {
                  sha: picked.sha,
                  shortSha: picked.shortSha,
                  subject: picked.subject,
                  author: picked.author,
                  at: picked.at,
                });
              }}
              style={{ fontSize: 11, padding: '2px 22px 2px 6px', maxWidth: 190 }}
            >
              <option value="">Choose commit…</option>
              {commits.map((c) => (
                <option key={c.sha} value={c.sha}>
                  {c.shortSha} — {c.subject.slice(0, 40)}
                </option>
              ))}
            </select>
          ) : (
            <button
              type="button"
              className="ghost"
              disabled={busy}
              onClick={() => setLinkingCommitNoteId(note.id)}
              style={{ fontSize: 10.5, padding: '2px 5px', color: 'var(--text-muted)' }}
            >
              + Commit
            </button>
          ))}
      </>
    );
  };

  const renderNoteHistoryBlocks = (
    note: GeneralFeedbackNote,
    inboxItem?: InboxItem,
    focusSource?: FocusSource,
    focusUid?: string
  ) => {
    const targetItem: InboxItem = inboxItem || {
      uid: `general_notes:${note.id}`,
      bucket: note.status === 're-review' ? 're-verify' : 'agent',
      section: 'general_notes',
      tabId: note.scope === 'level' ? 'levels' : 'general',
      sectionLabel: note.source === 'agent' ? 'Agent Delivery' : 'General Feedback',
      key: note.id,
      title: note.note,
      status: note.status,
      note: note.note,
      tags: [],
      generalNote: note,
    };
    return (
      <ReviewReplyThread
        previousAgentFixes={note.previous_agent_fixes}
        replies={note.replies}
        approvedMode={note.status === 'approved'}
        deletingReplyId={deletingReplyId}
        itemIdForTestId={note.id}
        renderCaptureThumb={(rel) =>
          renderCaptureThumb(rel, {
            width: 164,
            height: 92,
            onOpen:
              focusSource && focusUid
                ? () =>
                    setFocusState({
                      source: focusSource,
                      uid: focusUid,
                      initialFocus: { captureRel: rel },
                    })
                : undefined,
          })
        }
        onDeleteReply={(rep) => void handleDeleteInboxReply(targetItem, rep)}
      />
    );
  };

  const renderInlineReplyBox = (
    note: GeneralFeedbackNote,
    busy: boolean,
    mode: 'open' | 're-review' | 'approved',
    inboxItem?: InboxItem
  ) => {
    if (replyingUid !== note.id) return null;
    const composerMode = mode === 'open' ? 'agent' : mode === 'approved' ? 'resolved' : 'reverify';
    return (
      <ReviewInlineReplyComposer
        mode={composerMode}
        value={replyDraft}
        onChange={setReplyDraft}
        busy={busy}
        inputTestId={`review-note-reply-input-${note.id}`}
        submitTestId={`review-note-reply-submit-${note.id}`}
        bareSendBackTestId={`review-note-sendback-bare-${note.id}`}
        onSubmit={() => void handleSubmitNoteReply(note)}
        onCancel={() => {
          setConfirmApproveDraftUid((cur) => (cur === note.id ? null : cur));
          setReplyingUid(null);
          setReplyDraft('');
        }}
        onSendBackWithoutNote={
          composerMode === 'reverify' && inboxItem
            ? () => void handleReopenInbox(inboxItem)
            : undefined
        }
      />
    );
  };

  const latestResolvedAt = resolvedReviews[0]?.resolvedAt;

  return (
    <div data-testid="review-notes-tab" className="home-scroll">
      <div className="review-desk-inner">
        {/* Header + Controls + Signature Quality Gate Bar */}
        <header
          style={{
            paddingBottom: 20,
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <h1
                style={{
                  margin: 0,
                  fontSize: 'var(--text-lg)',
                  fontWeight: 600,
                  letterSpacing: '-0.02em',
                  color: 'var(--text-primary)',
                }}
              >
                Review &amp; Notes
              </h1>
              <span
                className="badge-neutral"
                data-testid="review-mcp-badge"
                title={mcpConnected ? `MCP agent active (${mcpClientName})` : 'No active MCP agent session'}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: mcpConnected ? 'var(--accent-cyan)' : 'var(--status-idle-dot)',
                    flexShrink: 0,
                  }}
                />
                <span>{mcpConnected ? mcpClientName : 'MCP idle'}</span>
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                role="switch"
                aria-checked={playtestAfterFixes}
                data-testid="review-playtest-toggle"
                className={playtestAfterFixes ? 'active' : ''}
                disabled={togglingPlaytest}
                onClick={() => void handleTogglePlaytest()}
                title="When on, tells the coding agent (via MCP review_get_queue & Copy for Agent) to launch/verify the running build and check runtime logs after finishing fixes."
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: playtestAfterFixes ? 'var(--accent)' : 'var(--status-idle-dot)',
                    flexShrink: 0,
                  }}
                />
                <span>Playtest after fixes{playtestAfterFixes ? ': On' : ''}</span>
              </button>
              <button
                type="button"
                data-testid="review-copy-prompt-btn"
                className={openAgentCount > 0 ? 'primary' : ''}
                onClick={() => void handleCopyForAgent()}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                {copiedPrompt ? 'Copied prompt' : 'Copy for Agent'}
              </button>
            </div>
          </div>

          {/* Two-Bucket Human Quality Gate */}
          <div data-testid="review-quality-gate" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 12,
              }}
            >
              <span className="section-heading">Human quality gate</span>
              <div className="num" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
                <span style={{ color: 'var(--status-approved)' }}>{assetsApproved} approved</span>
                <span
                  style={{
                    color: reVerifyCount > 0 ? 'var(--accent-cyan)' : 'var(--text-muted)',
                    fontWeight: reVerifyCount > 0 ? 600 : 400,
                  }}
                >
                  {reVerifyCount} ready to verify
                </span>
                <span style={{ color: openAgentCount > 0 ? 'var(--accent-text)' : 'var(--text-muted)' }}>
                  {openAgentCount} open for agent
                </span>
              </div>
            </div>
            <div
              style={{
                height: 6,
                width: '100%',
                borderRadius: 999,
                overflow: 'hidden',
                display: 'flex',
                background: 'var(--surface-tint)',
              }}
            >
              {approvedPct > 0 && <div style={{ width: `${approvedPct}%`, background: 'var(--status-approved)' }} />}
              {reVerifyPct > 0 && <div style={{ width: `${reVerifyPct}%`, background: 'var(--accent-cyan)' }} />}
              {openAgentPct > 0 && <div style={{ width: `${openAgentPct}%`, background: 'var(--accent)' }} />}
            </div>
          </div>
        </header>

        {/* Sticky Inline Undo Bar */}
        {undoEntry && (
          <div
            data-testid="review-undo-bar"
            style={{
              position: 'sticky',
              top: 8,
              zIndex: 20,
              padding: '8px 12px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-popover)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{undoEntry.label}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                data-testid="review-undo-btn"
                onClick={() => void handleRunUndo()}
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  padding: '3px 10px',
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
                onClick={() => setUndoEntry(null)}
                style={{ fontSize: 11, padding: '2px 5px', color: 'var(--text-muted)' }}
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* TWO-TAB SWITCHER: YOUR REVIEW | AGENT REVIEW */}
        <div
          className="review-tab-bar"
          role="tablist"
          aria-label="Review queue view"
          data-testid="review-queue-tablist"
        >
          <button
            type="button"
            role="tab"
            id="review-tab-reverify"
            aria-controls="review-panel-reverify"
            aria-selected={activeQueueTab === 'reverify'}
            data-testid="review-tab-reverify"
            data-active={activeQueueTab === 'reverify' ? 'true' : 'false'}
            className="review-tab-btn"
            onClick={() => handleSelectQueueTab('reverify')}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: 'var(--accent-cyan)',
                  flexShrink: 0,
                }}
              />
              <span style={{ whiteSpace: 'nowrap' }}>Your Review</span>
              <span className="review-tab-subtitle">Ready to sign off</span>
            </span>
            <span
              data-testid="review-tab-count-reverify"
              className={`pill ${reVerifyCount > 0 ? 'pill-re-review' : 'pill-approved'} num`}
            >
              {reVerifyCount}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            id="review-tab-agent"
            aria-controls="review-panel-agent"
            aria-selected={activeQueueTab === 'agent'}
            data-testid="review-tab-agent"
            data-active={activeQueueTab === 'agent' ? 'true' : 'false'}
            className="review-tab-btn"
            onClick={() => handleSelectQueueTab('agent')}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: 'var(--accent)',
                  flexShrink: 0,
                }}
              />
              <span style={{ whiteSpace: 'nowrap' }}>Agent Review</span>
              <span className="review-tab-subtitle">Open for agent</span>
            </span>
            <span
              data-testid="review-tab-count-agent"
              className={`pill ${openAgentCount > 0 ? 'pill-edit' : 'pill-approved'} num`}
            >
              {openAgentCount}
            </span>
          </button>
        </div>

        {/* Conditional lightweight active queue filter bar (shown when 2+ sections/categories exist or a filter is active) */}
        {showActiveFilterBar && (
          <div
            data-testid="review-active-filter-bar"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
              {nonZeroActiveSections.length >= 2 || activeSectionFilter !== 'all' ? (
                <>
                  <button
                    type="button"
                    data-testid="review-filter-section-all"
                    aria-pressed={activeSectionFilter === 'all'}
                    className={activeSectionFilter === 'all' ? 'active' : 'ghost'}
                    onClick={() => {
                      setActiveSectionFilter('all');
                      setActiveCategoryFilter('all');
                    }}
                    style={{ fontSize: 11, padding: '3px 8px', height: 24 }}
                  >
                    All <span className="num" style={{ opacity: 0.75 }}>{currentBucketItems.length}</span>
                  </button>
                  {nonZeroActiveSections.map((opt) => {
                    const selected = activeSectionFilter === opt.id;
                    const count = opt.id === 'all' ? currentBucketItems.length : activeSectionCounts[opt.id];
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`review-filter-section-${opt.id}`}
                        aria-pressed={selected}
                        className={selected ? 'active' : 'ghost'}
                        onClick={() => {
                          setActiveSectionFilter(selected ? 'all' : opt.id);
                          if (opt.id !== 'notes') setActiveCategoryFilter('all');
                        }}
                        style={{ fontSize: 11, padding: '3px 8px', height: 24 }}
                      >
                        {opt.label} <span className="num" style={{ opacity: 0.75 }}>{count}</span>
                      </button>
                    );
                  })}
                </>
              ) : null}

              {(nonZeroActiveCategories.length >= 2 || activeCategoryFilter !== 'all') && (
                <div
                  style={{
                    display: 'inline-flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 4,
                    paddingLeft: nonZeroActiveSections.length >= 2 || activeSectionFilter !== 'all' ? 8 : 0,
                    marginLeft: nonZeroActiveSections.length >= 2 || activeSectionFilter !== 'all' ? 4 : 0,
                    borderLeft:
                      nonZeroActiveSections.length >= 2 || activeSectionFilter !== 'all'
                        ? '1px solid var(--border-subtle)'
                        : 'none',
                  }}
                >
                  {nonZeroActiveCategories.map(([cat, count]) => {
                    const selected = activeCategoryFilter === cat;
                    const slug = cat.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                    return (
                      <button
                        key={cat}
                        type="button"
                        data-testid={`review-filter-category-${slug}`}
                        aria-pressed={selected}
                        className={selected ? 'active' : 'ghost'}
                        onClick={() => {
                          setActiveCategoryFilter(selected ? 'all' : cat);
                          if (!selected && activeSectionFilter !== 'all' && activeSectionFilter !== 'notes') {
                            setActiveSectionFilter('notes');
                          }
                        }}
                        style={{ fontSize: 11, padding: '3px 7px', height: 24 }}
                      >
                        {cat} <span className="num" style={{ opacity: 0.75 }}>{count}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {showIntentFilter && (
                <div
                  style={{
                    display: 'inline-flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 4,
                    paddingLeft:
                      nonZeroActiveSections.length >= 2 ||
                      nonZeroActiveCategories.length >= 2 ||
                      activeSectionFilter !== 'all' ||
                      activeCategoryFilter !== 'all'
                        ? 8
                        : 0,
                    marginLeft:
                      nonZeroActiveSections.length >= 2 ||
                      nonZeroActiveCategories.length >= 2 ||
                      activeSectionFilter !== 'all' ||
                      activeCategoryFilter !== 'all'
                        ? 4
                        : 0,
                    borderLeft:
                      nonZeroActiveSections.length >= 2 ||
                      nonZeroActiveCategories.length >= 2 ||
                      activeSectionFilter !== 'all' ||
                      activeCategoryFilter !== 'all'
                        ? '1px solid var(--border-subtle)'
                        : 'none',
                  }}
                >
                  {([
                    ['implement', 'Implement', activeIntentCounts.implement],
                    ['discuss', 'Discuss', activeIntentCounts.discuss],
                  ] as const).map(([id, label, count]) => {
                    const selected = activeIntentFilter === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        data-testid={`review-filter-intent-${id}`}
                        aria-pressed={selected}
                        className={selected ? 'active' : 'ghost'}
                        onClick={() => setActiveIntentFilter(selected ? 'all' : id)}
                        style={{ fontSize: 11, padding: '3px 7px', height: 24 }}
                      >
                        {label} <span className="num" style={{ opacity: 0.75 }}>{count}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {isActiveFiltered && (
              <button
                type="button"
                className="ghost"
                data-testid="review-filter-clear-btn"
                onClick={() => {
                  setActiveSectionFilter('all');
                  setActiveCategoryFilter('all');
                  setActiveIntentFilter('all');
                }}
                style={{ fontSize: 11, padding: '2px 7px', height: 24, color: 'var(--text-secondary)' }}
              >
                Clear filter
              </button>
            )}
          </div>
        )}

        {/* ACTIVE TAB PANEL (Zero Duplication) */}
        {activeQueueTab === 'reverify' ? (
          <section
            id="review-panel-reverify"
            role="tabpanel"
            aria-labelledby="review-tab-reverify"
            data-testid="review-reverify-section"
            style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}
          >
            {inbox.reVerify.length === 0 ? (
              <div
                style={{
                  padding: '16px 14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px dashed var(--border-strong)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  <strong style={{ color: 'var(--status-approved)', fontWeight: 600 }}>All caught up.</strong>{' '}
                  No agent fixes or deliveries waiting for sign-off.
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {openAgentCount > 0 && (
                    <button
                      type="button"
                      onClick={() => handleSelectQueueTab('agent')}
                      style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                    >
                      View Agent Review ({openAgentCount}) →
                    </button>
                  )}
                  <button
                    type="button"
                    className={openAgentCount > 0 ? 'ghost' : ''}
                    onClick={() => navigate('captures')}
                    style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                  >
                    Open Captures
                  </button>
                </div>
              </div>
            ) : visibleReVerify.length === 0 ? (
              <div
                style={{
                  padding: '14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px dashed var(--border-strong)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  fontSize: 12.5,
                  color: 'var(--text-tertiary)',
                }}
              >
                <span>No items awaiting verification match the current filter.</span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSectionFilter('all');
                    setActiveCategoryFilter('all');
                  }}
                  style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
                >
                  Clear filter
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {jumpableReVerify.length > 0 && (bevyApi.connected || hasPlayCommand) && (
                  <div
                    data-testid="review-jump-next-bar"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 12px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-panel)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        data-testid="review-jump-next-btn"
                        disabled={jumpNextBusy}
                        onClick={() => void handleJumpNextReview()}
                        style={{
                          height: 28,
                          padding: '0 10px',
                          fontSize: 12,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          border: '1px solid var(--accent-border)',
                          background: 'var(--accent-soft)',
                          color: 'var(--accent-text)',
                        }}
                      >
                        <span aria-hidden="true">{bevyApi.connected ? '⤳' : '▶'}</span>
                        <span>
                          {jumpNextBusy
                            ? bevyApi.connected
                              ? 'Jumping…'
                              : 'Launching…'
                            : bevyApi.connected
                              ? 'Jump to next review point'
                              : 'Play & jump to next review point'}
                        </span>
                      </button>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                        {(() => {
                          const idx = lastJumpedUid
                            ? jumpableReVerify.findIndex((x) => x.item.uid === lastJumpedUid)
                            : -1;
                          return idx >= 0
                            ? `${idx + 1} / ${jumpableReVerify.length} review points`
                            : `${jumpableReVerify.length} jumpable`;
                        })()}
                      </span>
                    </div>
                    {jumpNextNotice && (
                      <span
                        data-testid="review-jump-next-notice"
                        style={{
                          fontSize: 11.5,
                          color: jumpNextNotice.isError ? 'var(--status-redo)' : 'var(--status-approved)',
                        }}
                      >
                        {jumpNextNotice.text}
                      </span>
                    )}
                  </div>
                )}
                {visibleReVerify.map((item) => {
                  const gnote = item.section === 'general_notes' ? item.generalNote : undefined;
                  const busy = busyId === item.uid || (gnote ? busyId === gnote.id : false);
                  const isAgentDelivery = gnote?.source === 'agent';
                  const verifyRel = item.agentFix?.verification_capture || gnote?.agent_fix?.verification_capture;
                  const commitRef = item.agentFix?.commit || gnote?.commit;
                  const isCapture = isCaptureInboxItem(item);
                  const targetKey = resolveTargetKey(item);
                  const isHighlighted = gnote ? highlightedNoteId === gnote.id : false;
                  const confirmingRemove = gnote ? confirmRemoveId === gnote.id : false;

                  if (gnote) {
                    return (
                      <div key={item.uid} data-testid={`review-reverify-item-${item.uid}`}>
                        <article
                          data-testid={`review-note-card-${gnote.id}`}
                          className="review-card-clickable"
                          onClick={(e) => {
                            if (!shouldIgnoreCardClick(e)) {
                              setFocusState({ source: 'reverify', uid: item.uid });
                            }
                          }}
                          style={{
                            padding: 14,
                            borderRadius: 'var(--radius-md)',
                            background: 'var(--bg-elevated)',
                            boxShadow: isHighlighted
                              ? '0 0 0 1.5px var(--accent-cyan), var(--shadow-card)'
                              : 'var(--shadow-card)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                          }}
                        >
                          {/* Meta row */}
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
                              {isAgentDelivery ? (
                                <span className="pill pill-re-review" title="Logged proactively by coding agent via MCP">
                                  Agent delivery
                                </span>
                              ) : (
                                <span className="badge-neutral">Your note</span>
                              )}
                              <span className="badge-neutral">{gnote.category || 'Gameplay'}</span>
                              <FeedbackIntentBadge intent={gnote.intent} compact />
                              <span className="pill pill-re-review">Ready to verify</span>
                              {gnote.scope === 'level' && gnote.level_id && (
                                <span className="badge-neutral mono">{gnote.level_id}</span>
                              )}
                              {renderCommitControls(gnote, busy, true)}
                            </div>
                            <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                              {formatRelativeTime(gnote.agent_fix?.addressed_at || gnote.updated_at)}
                            </span>
                          </div>

                          {/* Body (+ optional verification capture thumbnail) */}
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 14 }}>
                            <div style={{ flex: '1 1 280px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                              <div
                                style={{
                                  fontSize: 13,
                                  fontWeight: 600,
                                  color: 'var(--text-primary)',
                                  lineHeight: 1.45,
                                  wordBreak: 'break-word',
                                }}
                              >
                                {gnote.note}
                              </div>
                              <div
                                style={{
                                  padding: '8px 10px',
                                  borderRadius: 'var(--radius-sm)',
                                  background: 'var(--accent-cyan-soft)',
                                  border: '1px solid var(--accent-cyan-border)',
                                  fontSize: 12,
                                  color: 'var(--text-primary)',
                                  lineHeight: 1.5,
                                }}
                              >
                                  <strong style={{ color: 'var(--accent-cyan)', fontSize: 11.5 }}>
                                    {isAgentDelivery ? 'Delivery summary: ' : 'Agent fix: '}
                                  </strong>
                                  {gnote.agent_fix?.summary ||
                                    'Addressed by agent — ready for your verification.'}
                                  {gnote.agent_fix?.verify_hint && (
                                    <div
                                      data-testid={`review-verify-hint-${gnote.id}`}
                                      style={{
                                        marginTop: 5,
                                        paddingTop: 5,
                                        borderTop: '1px solid var(--accent-cyan-border)',
                                        fontSize: 11.5,
                                        color: 'var(--text-secondary)',
                                      }}
                                    >
                                      <strong style={{ color: 'var(--text-primary)', fontSize: 11 }}>
                                        Verify:{' '}
                                      </strong>
                                      {gnote.agent_fix.verify_hint}
                                    </div>
                                  )}
                                  {(() => {
                                    const eff = resolveEffectiveVerifyTarget({ agentFix: gnote.agent_fix });
                                    if (!eff) return null;
                                    return (
                                      <div style={{ marginTop: 6 }}>
                                        <VerifyJumpButton
                                          target={eff.target}
                                          origin={eff.origin}
                                          reviewUid={item.uid}
                                          bevyApi={bevyApi}
                                          gameProcApi={gameProcApi}
                                          engine={config.engine}
                                          hasPlayCommand={hasPlayCommand}
                                          compact
                                          onJumped={() => setLastJumpedUid(item.uid)}
                                        />
                                      </div>
                                    );
                                  })()}
                                </div>
                            </div>

                            {verifyRel &&
                              renderCaptureThumb(verifyRel, {
                                width: 188,
                                height: 108,
                                onOpen: () =>
                                  setFocusState({
                                    source: 'reverify',
                                    uid: item.uid,
                                    initialFocus: 'after',
                                  }),
                              })}
                          </div>

                          {renderNoteHistoryBlocks(gnote, item, 'reverify', item.uid)}
                          {renderInlineReplyBox(gnote, busy, 're-review', item)}

                          {/* Actions */}
                          <div className="review-card-actions" style={{ justifyContent: 'space-between' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="ghost"
                                data-testid={`review-expand-btn-${item.uid}`}
                                onClick={() => setFocusState({ source: 'reverify', uid: item.uid })}
                                style={{ fontSize: 11.5, padding: '4px 8px' }}
                              >
                                Expand
                              </button>
                              {gnote.scope === 'level' && gnote.level_id && (
                                <button
                                  type="button"
                                  className="ghost"
                                  data-testid={`review-note-inspect-level-${gnote.id}`}
                                  disabled={busy}
                                  onClick={() => navigate('levels', gnote.level_id)}
                                  style={{ fontSize: 11.5, padding: '4px 8px' }}
                                >
                                  Inspect in World &amp; Scene →
                                </button>
                              )}
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              {confirmingRemove ? (
                                <>
                                  <button
                                    type="button"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => setConfirmRemoveId(null)}
                                    style={{ fontSize: 11.5, padding: '4px 8px' }}
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-danger"
                                    disabled={busy}
                                    onClick={() => void handleRemoveNote(gnote.id)}
                                    style={{ fontSize: 11.5, padding: '4px 9px' }}
                                  >
                                    Confirm remove
                                  </button>
                                </>
                              ) : confirmApproveDraftUid === gnote.id && replyingUid === gnote.id && replyDraft.trim().length > 0 ? (
                                <>
                                  <button
                                    type="button"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => setConfirmApproveDraftUid(null)}
                                    style={{ fontSize: 11.5, padding: '4px 8px' }}
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => {
                                      setConfirmApproveDraftUid(null);
                                      void handleSubmitNoteReply(gnote);
                                    }}
                                    style={{
                                      fontSize: 11.5,
                                      padding: '4px 9px',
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
                                    disabled={busy}
                                    onClick={() => {
                                      setConfirmApproveDraftUid(null);
                                      void handleNoteStatusChange(
                                        gnote,
                                        'approved',
                                        'Approved — moved to Approved archive'
                                      );
                                    }}
                                    style={{ fontSize: 11.5, padding: '4px 10px' }}
                                  >
                                    Discard &amp; Approve
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="btn-remove-ghost"
                                    disabled={busy}
                                    onClick={() => setConfirmRemoveId(gnote.id)}
                                    style={{ fontSize: 11.5, padding: '4px 8px' }}
                                  >
                                    Remove
                                  </button>
                                  {replyingUid !== gnote.id && (
                                    <button
                                      type="button"
                                      className="ghost"
                                      data-testid={`review-note-reply-btn-${gnote.id}`}
                                      disabled={busy}
                                      onClick={() => {
                                        setConfirmApproveDraftUid(null);
                                        setReplyingUid(gnote.id);
                                        setReplyDraft('');
                                      }}
                                      style={{ fontSize: 11.5, padding: '4px 9px', color: 'var(--accent-text)' }}
                                    >
                                      Reply
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn-approve"
                                    disabled={busy}
                                    onClick={() => {
                                      if (replyingUid === gnote.id && replyDraft.trim().length > 0) {
                                        setConfirmApproveDraftUid(gnote.id);
                                        return;
                                      }
                                      if (replyingUid === gnote.id) {
                                        setReplyingUid(null);
                                        setReplyDraft('');
                                      }
                                      void handleNoteStatusChange(
                                        gnote,
                                        'approved',
                                        'Approved — moved to Approved archive'
                                      );
                                    }}
                                    style={{ fontSize: 11.5, padding: '4px 10px' }}
                                  >
                                    {busy ? 'Approving…' : 'Approve'}
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </article>
                      </div>
                    );
                  }

                  return (
                    <article
                      key={item.uid}
                      data-testid={`review-reverify-item-${item.uid}`}
                      className="review-card-clickable"
                      onClick={(e) => {
                        if (!shouldIgnoreCardClick(e)) {
                          setFocusState({ source: 'reverify', uid: item.uid });
                        }
                      }}
                      style={{
                        padding: 14,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-elevated)',
                        boxShadow: 'var(--shadow-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      {/* Meta row */}
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          {item.source === 'agent' && (
                            <span
                              className="pill pill-re-review"
                              title="Logged proactively by coding agent via MCP"
                            >
                              Agent delivery
                            </span>
                          )}
                          <span className="badge-neutral">{item.sectionLabel}</span>
                          {item.taskBadge && <span className="badge-neutral">{item.taskBadge}</span>}
                          <FeedbackIntentBadge intent={item.intent} compact />
                          {commitRef && (
                            <span
                              className="badge-neutral mono"
                              title={`${commitRef.sha}${commitRef.subject ? ` — ${commitRef.subject}` : ''}`}
                            >
                              {commitRef.shortSha}
                            </span>
                          )}
                        </div>
                        {item.agentFix?.addressed_at && (
                          <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                            {formatRelativeTime(item.agentFix.addressed_at)}
                          </span>
                        )}
                      </div>

                      {/* Body (+ actual issue capture/crop & optional verification capture thumbnail) */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 14 }}>
                        <div style={{ flex: '1 1 280px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div
                            className={item.isPathTitle ? 'mono' : ''}
                            title={item.title}
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              color: 'var(--text-primary)',
                              lineHeight: 1.4,
                              ...(item.isPathTitle
                                ? {
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }
                                : { wordBreak: 'break-word' as const }),
                            }}
                          >
                            {item.title}
                          </div>
                          {item.note && (
                            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                              {item.note}
                            </div>
                          )}
                          <div
                            style={{
                              padding: '8px 10px',
                              borderRadius: 'var(--radius-sm)',
                              background: 'var(--accent-cyan-soft)',
                              border: '1px solid var(--accent-cyan-border)',
                              fontSize: 12,
                              color: 'var(--text-primary)',
                              lineHeight: 1.5,
                            }}
                          >
                            <strong style={{ color: 'var(--accent-cyan)', fontSize: 11.5 }}>
                              {item.source === 'agent' ? 'Delivery summary: ' : 'Agent fix: '}
                            </strong>
                            {item.agentFix?.summary ||
                              (item.section === 'assets' &&
                              !((ledgerApi.ledger.assets?.[item.key] as Record<string, unknown> | undefined)?.previous_notes as unknown[] | undefined)?.length
                                ? 'New asset — ready for verification.'
                                : 'File changed since last approval — ready for re-verification.')}
                            {item.agentFix?.verify_hint && (
                              <div
                                data-testid={`review-verify-hint-${item.uid}`}
                                style={{
                                  marginTop: 5,
                                  paddingTop: 5,
                                  borderTop: '1px solid var(--accent-cyan-border)',
                                  fontSize: 11.5,
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                <strong style={{ color: 'var(--text-primary)', fontSize: 11 }}>
                                  Verify:{' '}
                                </strong>
                                {item.agentFix.verify_hint}
                              </div>
                            )}
                            {(() => {
                              const capMeta = item.captureRel ? captureMetaByRel[item.captureRel] ?? null : null;
                              const eff = resolveEffectiveVerifyTarget(
                                { agentFix: item.agentFix, pin: item.pin, annotation: item.annotation },
                                capMeta
                              );
                              if (!eff) return null;
                              return (
                                <div style={{ marginTop: 6 }}>
                                  <VerifyJumpButton
                                    target={eff.target}
                                    origin={eff.origin}
                                    reviewUid={item.uid}
                                    bevyApi={bevyApi}
                                    gameProcApi={gameProcApi}
                                    engine={config.engine}
                                    hasPlayCommand={hasPlayCommand}
                                    compact
                                    onJumped={() => setLastJumpedUid(item.uid)}
                                  />
                                </div>
                              );
                            })()}
                          </div>
                        </div>

                        {(() => {
                          const issueRel = isCapture ? item.captureRel || item.key : undefined;
                          const issueThumbRel =
                            isCapture && item.annotation?.crop_image
                              ? item.annotation.crop_image
                              : issueRel;
                          const hasDistinctVerify = Boolean(verifyRel && verifyRel !== issueRel);
                          if (issueThumbRel && issueRel) {
                            const thumbW = hasDistinctVerify ? 148 : 188;
                            const thumbH = hasDistinctVerify ? 88 : 108;
                            const issueBadge = hasDistinctVerify
                              ? item.annotation?.crop_image
                                ? `BEFORE · ${item.annotation.label}`
                                : 'BEFORE · Issue'
                              : item.annotation?.crop_image
                                ? `Crop ${item.annotation.label} ↗`
                                : 'Issue shot ↗';
                            return (
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 5, flexShrink: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
                                  {renderCaptureThumb(issueThumbRel, {
                                    width: thumbW,
                                    height: thumbH,
                                    badgeLabel: issueBadge,
                                    captionRel: issueRel,
                                    navTargetKey: targetKey || issueRel,
                                    testId: `review-issue-thumb-${issueRel}`,
                                    title: `Inspect issue capture: ${issueRel}`,
                                    onOpen: () =>
                                      setFocusState({
                                        source: 'reverify',
                                        uid: item.uid,
                                        initialFocus: hasDistinctVerify ? 'compare' : 'before',
                                      }),
                                  })}
                                  {hasDistinctVerify &&
                                    verifyRel &&
                                    renderCaptureThumb(verifyRel, {
                                      width: thumbW,
                                      height: thumbH,
                                      badgeLabel: 'AFTER · Verify',
                                      captionRel: verifyRel,
                                      navTargetKey: verifyRel,
                                      testId: `review-verify-thumb-${verifyRel}`,
                                      title: `Inspect verification capture: ${verifyRel}`,
                                      onOpen: () =>
                                        setFocusState({
                                          source: 'reverify',
                                          uid: item.uid,
                                          initialFocus: 'compare',
                                        }),
                                    })}
                                </div>
                                {hasDistinctVerify && verifyRel && (
                                  <button
                                    type="button"
                                    className="ghost"
                                    data-testid={`review-compare-diff-${issueRel}`}
                                    onClick={() => navigate('captures', `${targetKey || issueRel}::compare::diff`)}
                                    style={{ fontSize: 10.5, padding: '2px 7px', color: 'var(--text-secondary)' }}
                                  >
                                    Compare in Captures →
                                  </button>
                                )}
                              </div>
                            );
                          }
                          return verifyRel
                            ? renderCaptureThumb(verifyRel, {
                                width: 188,
                                height: 108,
                                onOpen: () =>
                                  setFocusState({
                                    source: 'reverify',
                                    uid: item.uid,
                                    initialFocus: 'after',
                                  }),
                              })
                            : null;
                        })()}
                      </div>

                      <ReviewReplyThread
                        previousAgentFixes={item.previousAgentFixes}
                        replies={item.replies}
                        deletingReplyId={deletingReplyId}
                        renderCaptureThumb={(rel) =>
                          renderCaptureThumb(rel, {
                            width: 164,
                            height: 92,
                            onOpen: () =>
                              setFocusState({
                                source: 'reverify',
                                uid: item.uid,
                                initialFocus: { captureRel: rel },
                              }),
                          })
                        }
                        onDeleteReply={(rep) => void handleDeleteInboxReply(item, rep)}
                      />

                      {replyingUid === item.uid && (
                        <ReviewInlineReplyComposer
                          mode="reverify"
                          value={replyDraft}
                          onChange={setReplyDraft}
                          busy={busy}
                          inputTestId={`review-item-reply-input-${item.uid}`}
                          submitTestId={`review-item-reply-submit-${item.uid}`}
                          bareSendBackTestId={`review-item-sendback-bare-${item.uid}`}
                          onSubmit={() => void handleSubmitItemReply(item, true)}
                          onCancel={() => {
                            setReplyingUid(null);
                            setReplyDraft('');
                          }}
                          onSendBackWithoutNote={() => void handleReopenInbox(item)}
                        />
                      )}

                      {/* Actions */}
                      <div className="review-card-actions" style={{ justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="ghost"
                            data-testid={`review-expand-btn-${item.uid}`}
                            onClick={() => setFocusState({ source: 'reverify', uid: item.uid })}
                            style={{ fontSize: 11.5, padding: '4px 8px' }}
                          >
                            Expand
                          </button>
                          {item.tabId && item.tabId !== 'general' && (
                            <button
                              type="button"
                              className="ghost"
                              disabled={busy}
                              onClick={() => navigate(item.tabId, targetKey)}
                              style={{ fontSize: 11.5, padding: '4px 8px' }}
                            >
                              Inspect in {item.sectionLabel} →
                            </button>
                          )}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {confirmApproveDraftUid === item.uid && replyingUid === item.uid && replyDraft.trim().length > 0 ? (
                            <>
                              <button
                                type="button"
                                className="ghost"
                                disabled={busy}
                                onClick={() => setConfirmApproveDraftUid(null)}
                                style={{ fontSize: 11.5, padding: '4px 8px' }}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                className="ghost"
                                disabled={busy}
                                onClick={() => {
                                  setConfirmApproveDraftUid(null);
                                  void handleSubmitItemReply(item, true);
                                }}
                                style={{
                                  fontSize: 11.5,
                                  padding: '4px 9px',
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
                                disabled={busy}
                                onClick={() => {
                                  setConfirmApproveDraftUid(null);
                                  void handleApproveInbox(item);
                                }}
                                style={{ fontSize: 11.5, padding: '4px 10px' }}
                              >
                                {isCapture ? 'Discard & Resolve' : 'Discard & Approve'}
                              </button>
                            </>
                          ) : (
                            <>
                              {replyingUid !== item.uid && (
                                <button
                                  type="button"
                                  className="ghost"
                                  data-testid={`review-item-reply-btn-${item.uid}`}
                                  disabled={busy}
                                  onClick={() => {
                                    setConfirmApproveDraftUid(null);
                                    setReplyingUid(item.uid);
                                    setReplyDraft('');
                                  }}
                                  style={{ fontSize: 11.5, padding: '4px 9px', color: 'var(--accent-text)' }}
                                >
                                  Reply
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn-approve"
                                disabled={busy}
                                onClick={() => {
                                  if (replyingUid === item.uid && replyDraft.trim().length > 0) {
                                    setConfirmApproveDraftUid(item.uid);
                                    return;
                                  }
                                  if (replyingUid === item.uid) {
                                    setReplyingUid(null);
                                    setReplyDraft('');
                                  }
                                  void handleApproveInbox(item);
                                }}
                                style={{ fontSize: 11.5, padding: '4px 10px' }}
                              >
                                {busy ? (isCapture ? 'Resolving…' : 'Approving…') : isCapture ? 'Resolve' : 'Approve'}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <section
            id="review-panel-agent"
            role="tabpanel"
            aria-labelledby="review-tab-agent"
            data-testid="review-agent-section"
            style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}
          >
            {/* Quick-Add Note Composer inside Agent Review */}
            <div className="review-desk-composer" data-testid="review-note-composer">
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span className="section-heading">Add note for agent</span>
                  <FeedbackIntentToggle
                    value={newNoteIntent}
                    onChange={setNewNoteIntent}
                    size="sm"
                    disabled={addingNote}
                    testIdPrefix="review-note-intent"
                  />
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {newNoteIntent === 'discuss'
                    ? 'Agent will propose options first · no edits yet'
                    : 'Queues in Agent Review · archived once resolved'}
                </span>
              </div>
              <div className="review-desk-composer-row">
                <select
                  data-testid="review-note-category"
                  aria-label="General note category"
                  value={newNoteCategory}
                  onChange={(e) => setNewNoteCategory(e.target.value)}
                  style={{ width: 120, flexShrink: 0, fontSize: 12, padding: '5px 24px 5px 8px' }}
                >
                  {GENERAL_NOTE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <input
                  ref={noteComposerInputRef}
                  type="text"
                  data-testid="review-note-input"
                  value={newNoteDraft}
                  onChange={(e) => setNewNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleAddNote();
                    }
                  }}
                  placeholder={
                    newNoteIntent === 'discuss'
                      ? 'Describe an issue or question to spar about before implementing…'
                      : 'Describe a visual tweak, gameplay change, or follow-up…'
                  }
                  style={{ flex: 1, minWidth: 200, fontSize: 12, padding: '6px 9px' }}
                />
                <VoiceInputButton
                  testId="review-note-voice-btn"
                  targetRef={noteComposerInputRef}
                  disabled={addingNote}
                  onTranscript={(spoken) =>
                    setNewNoteDraft((prev) => appendTranscript(prev, spoken))
                  }
                />
                <button
                  type="button"
                  data-testid="review-note-add-btn"
                  className="primary"
                  disabled={!newNoteDraft.trim() || addingNote}
                  onClick={() => void handleAddNote()}
                  style={{ height: 30, padding: '0 13px', fontSize: 12, flexShrink: 0 }}
                >
                  {addingNote ? 'Adding…' : 'Add note'}
                </button>
              </div>
            </div>

            {legacyGeneralText && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                    Legacy general feedback note
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                    {legacyGeneralText}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={migratingLegacy}
                  onClick={() => void handleMigrateLegacyGeneral()}
                  style={{ fontSize: 11.5, padding: '4px 9px' }}
                >
                  {migratingLegacy ? 'Converting…' : 'Convert to Note'}
                </button>
              </div>
            )}

            {inbox.forAgent.length === 0 ? (
              <div
                style={{
                  padding: '14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px dashed var(--border-strong)',
                  fontSize: 12.5,
                  color: 'var(--text-tertiary)',
                }}
              >
                Agent queue is clear — add a note above or annotate a capture/asset to queue work.
              </div>
            ) : visibleForAgent.length === 0 ? (
              <div
                style={{
                  padding: '14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px dashed var(--border-strong)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  fontSize: 12.5,
                  color: 'var(--text-tertiary)',
                }}
              >
                <span>No open agent items match the current filter.</span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSectionFilter('all');
                    setActiveCategoryFilter('all');
                  }}
                  style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
                >
                  Clear filter
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                {agentGroups.map((group) => (
                  <div key={group.groupKey} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className="section-heading num">
                        {group.label} ({group.items.length})
                      </span>
                      {group.tabId && group.tabId !== 'general' && (
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => navigate(group.tabId)}
                          style={{ fontSize: 11, padding: '2px 7px' }}
                        >
                          Open tab →
                        </button>
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {group.items.map((item) => {
                        const gnote = item.section === 'general_notes' ? item.generalNote : undefined;

                        if (gnote) {
                          const busy = busyId === gnote.id || busyId === item.uid;
                          const confirmingRemove = confirmRemoveId === gnote.id;
                          const isAgentOrigin = gnote.source === 'agent';
                          const isHighlighted = highlightedNoteId === gnote.id;

                          return (
                            <div key={item.uid} data-testid={`review-agent-item-${item.uid}`}>
                              <article
                                data-testid={`review-note-card-${gnote.id}`}
                                className="review-card-clickable"
                                onClick={(e) => {
                                  if (!shouldIgnoreCardClick(e)) {
                                    setFocusState({ source: 'agent', uid: item.uid });
                                  }
                                }}
                                style={{
                                  padding: 13,
                                  borderRadius: 'var(--radius-md)',
                                  background: 'var(--bg-elevated)',
                                  boxShadow: isHighlighted
                                    ? '0 0 0 1.5px var(--accent-cyan), var(--shadow-card)'
                                    : 'var(--shadow-card)',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 9,
                                }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 6,
                                  }}
                                >
                                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                    {isAgentOrigin ? (
                                      <span className="pill pill-re-review" title="Logged proactively by coding agent via MCP">
                                        Agent delivery
                                      </span>
                                    ) : (
                                      <span className="badge-neutral">Your note</span>
                                    )}
                                    <span className="badge-neutral">{gnote.category || 'Gameplay'}</span>
                                    <FeedbackIntentBadge
                                      intent={gnote.intent}
                                      compact
                                      testId={`review-note-discuss-badge-${gnote.id}`}
                                    />
                                    <span className="pill pill-edit">Open</span>
                                    {(() => {
                                      const match = decisionMatchByUid.get(item.uid);
                                      if (!match) return null;
                                      return (
                                        <span
                                          className="pill pill-re-review num"
                                          data-testid={`review-likely-fixed-${item.key}`}
                                        >
                                          Likely fixed · {Math.round(match.matchProb * 100)}%
                                        </span>
                                      );
                                    })()}
                                    {gnote.scope === 'level' && gnote.level_id && (
                                      <span className="badge-neutral mono">{gnote.level_id}</span>
                                    )}
                                    {renderCommitControls(gnote, busy, false)}
                                  </div>
                                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                                    {formatRelativeTime(gnote.created_at || gnote.updated_at)}
                                  </span>
                                </div>

                                <div
                                  style={{
                                    fontSize: 13,
                                    fontWeight: 500,
                                    color: 'var(--text-primary)',
                                    lineHeight: 1.45,
                                    wordBreak: 'break-word',
                                  }}
                                >
                                  {gnote.note}
                                </div>

                                {renderNoteHistoryBlocks(gnote, item, 'agent', item.uid)}
                                {renderInlineReplyBox(gnote, busy, 'open', item)}

                                <div className="review-card-actions" style={{ justifyContent: 'space-between' }}>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <button
                                      type="button"
                                      className="ghost"
                                      data-testid={`review-expand-btn-${item.uid}`}
                                      onClick={() => setFocusState({ source: 'agent', uid: item.uid })}
                                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                                    >
                                      Expand
                                    </button>
                                    <FeedbackIntentToggle
                                      value={gnote.intent === 'discuss' ? 'discuss' : 'implement'}
                                      onChange={(next) => void handleChangeItemIntent(item, next)}
                                      size="xs"
                                      stopPropagation
                                      disabled={busy}
                                      testIdPrefix={`review-note-card-intent-${gnote.id}`}
                                    />
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  {confirmingRemove ? (
                                    <>
                                      <button
                                        type="button"
                                        className="ghost"
                                        disabled={busy}
                                        onClick={() => setConfirmRemoveId(null)}
                                        style={{ fontSize: 11.5, padding: '3px 8px' }}
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-danger"
                                        disabled={busy}
                                        onClick={() => void handleRemoveNote(gnote.id)}
                                        style={{ fontSize: 11.5, padding: '3px 9px' }}
                                      >
                                        Confirm remove
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      {decisionMatchByUid.has(item.uid) && (
                                        <button
                                          type="button"
                                          data-testid={`review-move-to-reverify-${item.key}`}
                                          disabled={busy || reconcilingUid === item.uid}
                                          onClick={() =>
                                            void handleReconcileDecisionMatch(decisionMatchByUid.get(item.uid)!, item)
                                          }
                                          style={{ fontSize: 11.5, padding: '3px 8px' }}
                                        >
                                          {reconcilingUid === item.uid ? 'Moving…' : 'Move to Your Review'}
                                        </button>
                                      )}
                                      {replyingUid !== gnote.id && (
                                        <button
                                          type="button"
                                          className="ghost"
                                          data-testid={`review-note-reply-btn-${gnote.id}`}
                                          disabled={busy}
                                          onClick={() => {
                                            setReplyingUid(gnote.id);
                                            setReplyDraft('');
                                          }}
                                          style={{ fontSize: 11.5, padding: '3px 8px', color: 'var(--accent-text)' }}
                                        >
                                          Comment{gnote.replies?.length ? ` (${gnote.replies.length})` : ''}
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        className="ghost"
                                        disabled={busy}
                                        onClick={() =>
                                          void handleNoteStatusChange(
                                            gnote,
                                            'approved',
                                            'Approved note — moved to Approved archive'
                                          )
                                        }
                                        style={{ fontSize: 11.5, padding: '3px 8px', color: 'var(--status-approved)' }}
                                      >
                                        Approve
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-remove-ghost"
                                        disabled={busy}
                                        onClick={() => setConfirmRemoveId(gnote.id)}
                                        style={{ fontSize: 11.5, padding: '3px 8px' }}
                                      >
                                        Remove
                                      </button>
                                    </>
                                  )}
                                  </div>
                                </div>
                              </article>
                            </div>
                          );
                        }

                        const busy = busyId === item.uid;
                        const confirmingRemove = confirmRemoveId === item.uid;
                        const isCapture = isCaptureInboxItem(item);
                        const statusLabel = isCapture
                          ? formatCaptureStatus(item.status)
                          : formatReviewStatus(item.status);
                        const pillCls = item.status === 'redo' ? 'pill-redo' : 'pill-edit';
                        const targetKey = resolveTargetKey(item);

                        return (
                          <article
                            key={item.uid}
                            data-testid={`review-agent-item-${item.uid}`}
                            className="review-card-clickable"
                            onClick={(e) => {
                              if (!shouldIgnoreCardClick(e)) {
                                setFocusState({ source: 'agent', uid: item.uid });
                              }
                            }}
                            style={{
                              padding: 12,
                              borderRadius: 'var(--radius-md)',
                              background: 'var(--bg-elevated)',
                              boxShadow: 'var(--shadow-card)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                            }}
                          >
                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12 }}>
                              <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <div
                                  style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                  }}
                                >
                                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                    <span
                                      className={item.isPathTitle ? 'mono' : ''}
                                      style={{
                                        fontSize: 12.5,
                                        fontWeight: 600,
                                        color: 'var(--text-primary)',
                                        wordBreak: 'break-word',
                                      }}
                                    >
                                      {item.title}
                                    </span>
                                    {item.taskBadge && <span className="badge-neutral">{item.taskBadge}</span>}
                                    <FeedbackIntentBadge intent={item.intent} compact />
                                    <span className={`pill ${pillCls}`}>{statusLabel}</span>
                                    {(() => {
                                      const match = decisionMatchByUid.get(item.uid);
                                      if (!match) return null;
                                      return (
                                        <span
                                          className="pill pill-re-review num"
                                          data-testid={`review-likely-fixed-${item.key}`}
                                        >
                                          Likely fixed · {Math.round(match.matchProb * 100)}%
                                        </span>
                                      );
                                    })()}
                                  </div>
                                </div>

                                {item.note && (
                                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                                    {item.note}
                                  </div>
                                )}
                              </div>

                              {isCapture &&
                                (item.annotation?.crop_image || item.captureRel || item.key) &&
                                renderCaptureThumb(item.annotation?.crop_image || item.captureRel || item.key, {
                                  width: 148,
                                  height: 84,
                                  badgeLabel: item.annotation?.crop_image
                                    ? `Crop ${item.annotation.label} ↗`
                                    : 'Issue shot ↗',
                                  captionRel: item.captureRel || item.key,
                                  navTargetKey: targetKey || item.captureRel || item.key,
                                  testId: `review-issue-thumb-${item.captureRel || item.key}`,
                                  title: `Inspect issue capture: ${item.captureRel || item.key}`,
                                  onOpen: () =>
                                    setFocusState({
                                      source: 'agent',
                                      uid: item.uid,
                                      initialFocus: 'before',
                                    }),
                                })}
                            </div>

                            <ReviewReplyThread
                              previousAgentFixes={item.previousAgentFixes}
                              replies={item.replies}
                              deletingReplyId={deletingReplyId}
                              renderCaptureThumb={(rel) =>
                                renderCaptureThumb(rel, {
                                  width: 164,
                                  height: 92,
                                  onOpen: () =>
                                    setFocusState({
                                      source: 'agent',
                                      uid: item.uid,
                                      initialFocus: { captureRel: rel },
                                    }),
                                })
                              }
                              onDeleteReply={(rep) => void handleDeleteInboxReply(item, rep)}
                            />

                            {replyingUid === item.uid && (
                              <ReviewInlineReplyComposer
                                mode="agent"
                                value={replyDraft}
                                onChange={setReplyDraft}
                                busy={busy}
                                inputTestId={`review-item-reply-input-${item.uid}`}
                                submitTestId={`review-item-reply-submit-${item.uid}`}
                                onSubmit={() => void handleSubmitItemReply(item, false)}
                                onCancel={() => {
                                  setReplyingUid(null);
                                  setReplyDraft('');
                                }}
                              />
                            )}

                            <div className="review-card-actions" style={{ justifyContent: 'space-between' }}>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="ghost"
                                  data-testid={`review-expand-btn-${item.uid}`}
                                  onClick={() => setFocusState({ source: 'agent', uid: item.uid })}
                                  style={{ fontSize: 11.5, padding: '3px 8px' }}
                                >
                                  Expand
                                </button>
                                {isCapture && (
                                  <FeedbackIntentToggle
                                    value={item.intent === 'discuss' ? 'discuss' : 'implement'}
                                    onChange={(next) => void handleChangeItemIntent(item, next)}
                                    size="xs"
                                    stopPropagation
                                    disabled={busy}
                                    testIdPrefix={`review-item-intent-${item.uid}`}
                                  />
                                )}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              {confirmingRemove ? (
                                <>
                                  <button
                                    type="button"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => setConfirmRemoveId(null)}
                                    style={{ fontSize: 11.5, padding: '3px 8px' }}
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-danger"
                                    disabled={busy}
                                    onClick={() => void handleDismissInbox(item)}
                                    style={{ fontSize: 11.5, padding: '3px 9px' }}
                                  >
                                    Confirm remove
                                  </button>
                                </>
                              ) : (
                                <>
                                  {decisionMatchByUid.has(item.uid) && (
                                    <button
                                      type="button"
                                      data-testid={`review-move-to-reverify-${item.key}`}
                                      disabled={busy || reconcilingUid === item.uid}
                                      onClick={() =>
                                        void handleReconcileDecisionMatch(decisionMatchByUid.get(item.uid)!, item)
                                      }
                                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                                    >
                                      {reconcilingUid === item.uid ? 'Moving…' : 'Move to Your Review'}
                                    </button>
                                  )}
                                  {replyingUid !== item.uid && (
                                    <button
                                      type="button"
                                      className="ghost"
                                      data-testid={`review-item-reply-btn-${item.uid}`}
                                      disabled={busy}
                                      onClick={() => {
                                        setReplyingUid(item.uid);
                                        setReplyDraft('');
                                      }}
                                      style={{ fontSize: 11.5, padding: '3px 8px', color: 'var(--accent-text)' }}
                                    >
                                      Comment{item.replies?.length ? ` (${item.replies.length})` : ''}
                                    </button>
                                  )}
                                  {item.tabId && item.tabId !== 'general' && (
                                    <button
                                      type="button"
                                      className="ghost"
                                      disabled={busy}
                                      onClick={() => navigate(item.tabId, targetKey)}
                                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                                    >
                                      Inspect →
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn-remove-ghost"
                                    disabled={busy}
                                    onClick={() => setConfirmRemoveId(item.uid)}
                                    style={{ fontSize: 11.5, padding: '3px 8px' }}
                                  >
                                    Remove
                                  </button>
                                </>
                              )}
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* COLLAPSIBLE PAST & RESOLVED REVIEWS ARCHIVE AT BOTTOM (Hidden by Default) */}
        <section className="review-archive-section" data-testid="review-archive-section">
          <button
            type="button"
            className="review-archive-toggle"
            data-testid="review-archive-toggle"
            aria-expanded={archiveOpen}
            onClick={() => setArchiveOpen((prev) => !prev)}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <span className="review-archive-chevron" data-open={archiveOpen ? 'true' : 'false'} aria-hidden="true">
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                  <path
                    d="M2.5 4.25L6 7.75L9.5 4.25"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className="section-heading" style={{ color: 'var(--text-primary)' }}>
                Past &amp; resolved reviews
              </span>
              <span className="pill pill-approved num" data-testid="review-archive-count">
                {archiveSectionCounts.all}
              </span>
              <span
                style={{
                  fontSize: 12,
                  color: 'var(--text-tertiary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {archiveSectionCounts.all > 0
                  ? `Notes, deliveries, resolved captures, pins & reviewed assets${latestResolvedAt ? ` · Last resolved ${formatRelativeTime(latestResolvedAt)}` : ''}`
                  : 'Resolved reviews appear here once approved'}
              </span>
            </div>
            <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', flexShrink: 0 }}>
              {archiveOpen ? 'Hide resolved' : 'Show resolved'}
            </span>
          </button>

          {renderArchiveBody && (
            <div
              className="review-archive-collapse"
              data-open={visualArchiveOpen ? 'true' : 'false'}
              data-testid="review-archive-body"
              onTransitionEnd={(e) => {
                if (e.target === e.currentTarget && e.propertyName === 'grid-template-rows' && !archiveOpen) {
                  setRenderArchiveBody(false);
                }
              }}
            >
              <div className="review-archive-collapse-inner">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 2 }}>
                  {/* Archive Section + Origin Filters & Search Row */}
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                      <div className="seg-track" role="tablist" aria-label="Filter resolved reviews by type">
                        {(
                          [
                            ['all', `All (${archiveSectionCounts.all})`],
                            ['notes', `Notes (${archiveSectionCounts.notes})`],
                            ['captures', `Captures (${archiveSectionCounts.captures})`],
                            ['other', `Assets & World (${archiveSectionCounts.other})`],
                          ] as Array<[ArchiveSectionFilter, string]>
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            role="tab"
                            data-testid={`review-archive-section-${id}`}
                            aria-selected={archiveSectionFilter === id}
                            className="seg-btn"
                            data-active={archiveSectionFilter === id ? 'true' : 'false'}
                            onClick={() => setArchiveSectionFilter(id)}
                            style={{ fontSize: 11.5, padding: '3px 8px' }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="seg-track" role="tablist" aria-label="Filter resolved reviews by origin">
                        {(
                          [
                            ['all', `Any (${archiveCounts.all})`],
                            ['agent', `Agent (${archiveCounts.agent})`],
                            ['human', `You (${archiveCounts.human})`],
                          ] as Array<[ArchiveOriginFilter, string]>
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            role="tab"
                            data-testid={`review-notes-origin-${id}`}
                            aria-selected={archiveOriginFilter === id}
                            className="seg-btn"
                            data-active={archiveOriginFilter === id ? 'true' : 'false'}
                            onClick={() => setArchiveOriginFilter(id)}
                            style={{ fontSize: 11.5, padding: '3px 8px' }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <input
                      type="search"
                      data-testid="review-notes-search"
                      value={archiveSearchQuery}
                      onChange={(e) => setArchiveSearchQuery(e.target.value)}
                      placeholder="Search resolved reviews, fixes, or commits…"
                      style={{ flex: '1 1 220px', maxWidth: 340, fontSize: 12, padding: '5px 9px' }}
                    />
                  </div>

                  {/* Resolved Review Cards */}
                  {filteredResolvedReviews.length === 0 ? (
                    <div
                      style={{
                        padding: '18px 14px',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-panel)',
                        border: '1px dashed var(--border-strong)',
                        fontSize: 12,
                        color: 'var(--text-tertiary)',
                        lineHeight: 1.5,
                      }}
                    >
                      {archiveSectionCounts.all === 0
                        ? 'No past or resolved reviews yet. Once you approve a note, agent delivery, capture crop, pin, or reviewed asset, it moves here with its full fix summary and commit history.'
                        : 'No resolved reviews match the current filter.'}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {filteredResolvedReviews.map((item) => {
                        const note = item.generalNote;
                        if (note) {
                          const isAgentOrigin = note.source === 'agent';
                          const busy = busyId === note.id;
                          const confirmingRemove = confirmRemoveId === note.id;
                          const isHighlighted = highlightedNoteId === note.id;

                          return (
                            <article
                              key={note.id}
                              data-testid={`review-note-card-${note.id}`}
                              className="review-archive-card review-card-clickable"
                              onClick={(e) => {
                                if (!shouldIgnoreCardClick(e)) {
                                  setFocusState({ source: 'resolved', uid: item.uid });
                                }
                              }}
                              style={
                                isHighlighted
                                  ? { boxShadow: '0 0 0 1.5px var(--accent-cyan)' }
                                  : undefined
                              }
                            >
                              {/* Header: Origin, Category, Approved Pill, Commit Link, Time */}
                              <div
                                style={{
                                  display: 'flex',
                                  flexWrap: 'wrap',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 6,
                                }}
                              >
                                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                  {isAgentOrigin ? (
                                    <span
                                      className="pill pill-re-review"
                                      title="Logged proactively by coding agent via MCP"
                                    >
                                      Agent delivery
                                    </span>
                                  ) : (
                                    <span className="badge-neutral">Your note</span>
                                  )}
                                  <span className="badge-neutral">{note.category || 'Gameplay'}</span>
                                  <FeedbackIntentBadge intent={note.intent} compact />
                                  <span className="pill pill-approved">Approved</span>
                                  {note.scope === 'level' && note.level_id && (
                                    <span className="badge-neutral mono">{note.level_id}</span>
                                  )}
                                  {renderCommitControls(note, busy, true)}
                                </div>

                                <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                                  {note.approved_at
                                    ? `Approved ${formatRelativeTime(note.approved_at)}`
                                    : formatRelativeTime(note.updated_at || note.created_at)}
                                </span>
                              </div>

                              {/* Note headline / request */}
                              <div
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: 500,
                                  color: 'var(--text-primary)',
                                  lineHeight: 1.45,
                                  wordBreak: 'break-word',
                                }}
                              >
                                {note.note}
                              </div>

                              {renderNoteHistoryBlocks(note, undefined, 'resolved', item.uid)}
                              {renderInlineReplyBox(note, busy, 'approved')}

                              {/* Card Footer Actions */}
                              <div className="review-card-actions" style={{ justifyContent: 'space-between' }}>
                                <button
                                  type="button"
                                  className="ghost"
                                  data-testid={`review-expand-btn-${item.uid}`}
                                  onClick={() => setFocusState({ source: 'resolved', uid: item.uid })}
                                  style={{ fontSize: 11.5, padding: '3px 8px' }}
                                >
                                  Expand
                                </button>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                {confirmingRemove ? (
                                  <>
                                    <button
                                      type="button"
                                      className="ghost"
                                      disabled={busy}
                                      onClick={() => setConfirmRemoveId(null)}
                                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-danger"
                                      disabled={busy}
                                      onClick={() => void handleRemoveNote(note.id)}
                                      style={{ fontSize: 11.5, padding: '3px 9px' }}
                                    >
                                      Confirm remove
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="ghost"
                                      data-testid={`review-note-reopen-${note.id}`}
                                      disabled={busy}
                                      onClick={() =>
                                        void handleNoteStatusChange(
                                          note,
                                          'open',
                                          'Re-opened archived note into Agent Review'
                                        )
                                      }
                                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                                    >
                                      Re-open
                                    </button>
                                    {replyingUid !== note.id && (
                                      <button
                                        type="button"
                                        className="ghost"
                                        data-testid={`review-note-reply-btn-${note.id}`}
                                        disabled={busy}
                                        onClick={() => {
                                          setReplyingUid(note.id);
                                          setReplyDraft('');
                                        }}
                                        style={{ fontSize: 11.5, padding: '3px 8px', color: 'var(--accent-text)' }}
                                      >
                                        Reply &amp; Re-open
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn-remove-ghost"
                                      disabled={busy}
                                      onClick={() => setConfirmRemoveId(note.id)}
                                      style={{ fontSize: 11.5, padding: '3px 8px' }}
                                    >
                                      Remove
                                    </button>
                                  </>
                                )}
                                </div>
                              </div>
                            </article>
                          );
                        }

                        const busy = busyId === item.uid;
                        const targetKey = resolveResolvedTargetKey(item);
                        const hasDistinctVerify = Boolean(
                          item.verificationCapture && item.verificationCapture !== item.captureRel
                        );

                        return (
                          <article
                            key={item.uid}
                            data-testid={`review-resolved-card-${item.uid}`}
                            className="review-archive-card review-card-clickable"
                            onClick={(e) => {
                              if (!shouldIgnoreCardClick(e)) {
                                setFocusState({ source: 'resolved', uid: item.uid });
                              }
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                flexWrap: 'wrap',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 6,
                              }}
                            >
                              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                {item.origin === 'agent' && (
                                  <span
                                    className="pill pill-re-review"
                                    title="Logged proactively by coding agent via MCP"
                                  >
                                    Agent delivery
                                  </span>
                                )}
                                <span className="badge-neutral">{item.sectionLabel}</span>
                                {item.taskBadge && <span className="badge-neutral">{item.taskBadge}</span>}
                                <FeedbackIntentBadge intent={item.intent} compact />
                                <span className="pill pill-approved">{item.statusLabel}</span>
                                {item.archivedCapture && <span className="badge-neutral">Archived</span>}
                                {item.commit && (
                                  <span
                                    className="badge-neutral mono"
                                    title={`${item.commit.sha}${item.commit.subject ? ` — ${item.commit.subject}` : ''}`}
                                  >
                                    {item.commit.shortSha}
                                  </span>
                                )}
                              </div>
                              {item.resolvedAt && (
                                <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                                  {item.statusLabel} {formatRelativeTime(item.resolvedAt)}
                                </span>
                              )}
                            </div>

                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12 }}>
                              <div style={{ flex: '1 1 240px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <div
                                  className={item.isPathTitle ? 'mono' : ''}
                                  title={item.title}
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: 600,
                                    color: 'var(--text-primary)',
                                    lineHeight: 1.4,
                                    wordBreak: 'break-word',
                                  }}
                                >
                                  {item.title}
                                </div>
                                {item.note && (
                                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                                    {item.note}
                                  </div>
                                )}
                                {item.agentSummary && (
                                  <div
                                    style={{
                                      padding: '7px 10px',
                                      borderRadius: 'var(--radius-sm)',
                                      background: 'var(--bg-input)',
                                      border: '1px solid var(--border-subtle)',
                                      borderLeft: '2px solid var(--accent-cyan-border)',
                                      fontSize: 12,
                                      color: 'var(--text-secondary)',
                                      lineHeight: 1.45,
                                    }}
                                  >
                                    <strong style={{ fontSize: 11, color: 'var(--text-primary)' }}>
                                      Agent implementation:{' '}
                                    </strong>
                                    {item.agentSummary}
                                    {item.verifyHint && (
                                      <div style={{ marginTop: 4, fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                                        <strong style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                                          Verify:{' '}
                                        </strong>
                                        {item.verifyHint}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>

                              {(item.issueThumbRel || item.verificationCapture) && (
                                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
                                  {item.issueThumbRel &&
                                    renderCaptureThumb(item.issueThumbRel, {
                                      width: 132,
                                      height: 76,
                                      badgeLabel: item.annotation?.crop_image
                                        ? `Crop ${item.annotation.label} ↗`
                                        : 'Issue shot ↗',
                                      captionRel: item.captureRel || item.issueThumbRel,
                                      navTargetKey: targetKey || item.captureRel || item.issueThumbRel,
                                      testId: `review-resolved-issue-thumb-${item.uid}`,
                                      title: `Inspect capture: ${item.captureRel || item.issueThumbRel}`,
                                      onOpen: () =>
                                        setFocusState({
                                          source: 'resolved',
                                          uid: item.uid,
                                          initialFocus: hasDistinctVerify ? 'compare' : 'before',
                                        }),
                                    })}
                                  {hasDistinctVerify &&
                                    item.verificationCapture &&
                                    renderCaptureThumb(item.verificationCapture, {
                                      width: 132,
                                      height: 76,
                                      badgeLabel: 'Verify shot ↗',
                                      captionRel: item.verificationCapture,
                                      navTargetKey: item.verificationCapture,
                                      testId: `review-resolved-verify-thumb-${item.uid}`,
                                      title: `Inspect verification capture: ${item.verificationCapture}`,
                                      onOpen: () =>
                                        setFocusState({
                                          source: 'resolved',
                                          uid: item.uid,
                                          initialFocus: 'compare',
                                        }),
                                    })}
                                </div>
                              )}
                            </div>

                            <ReviewReplyThread
                              replies={item.replies}
                              showPreviousFixes={false}
                              approvedMode
                              deletingReplyId={deletingReplyId}
                              onDeleteReply={(rep) => void handleDeleteInboxReply(resolvedToInboxItem(item), rep)}
                            />

                            {replyingUid === item.uid && (
                              <ReviewInlineReplyComposer
                                mode="resolved"
                                value={replyDraft}
                                onChange={setReplyDraft}
                                busy={busy}
                                inputTestId={`review-item-reply-input-${item.uid}`}
                                submitTestId={`review-item-reply-submit-${item.uid}`}
                                onSubmit={() => void handleSubmitResolvedReply(item)}
                                onCancel={() => {
                                  setReplyingUid(null);
                                  setReplyDraft('');
                                }}
                              />
                            )}

                            <div className="review-card-actions" style={{ justifyContent: 'space-between' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="ghost"
                                  data-testid={`review-expand-btn-${item.uid}`}
                                  onClick={() => setFocusState({ source: 'resolved', uid: item.uid })}
                                  style={{ fontSize: 11.5, padding: '3px 8px' }}
                                >
                                  Expand
                                </button>
                                {item.tabId && item.tabId !== 'general' && (
                                  <button
                                    type="button"
                                    className="ghost"
                                    disabled={busy}
                                    onClick={() => navigate(item.tabId, targetKey)}
                                    style={{ fontSize: 11.5, padding: '3px 8px' }}
                                  >
                                    Inspect in {item.sectionLabel} →
                                  </button>
                                )}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              {replyingUid !== item.uid && (
                                <button
                                  type="button"
                                  className="ghost"
                                  data-testid={`review-item-reply-btn-${item.uid}`}
                                  disabled={busy}
                                  onClick={() => {
                                    setReplyingUid(item.uid);
                                    setReplyDraft('');
                                  }}
                                  style={{ fontSize: 11.5, padding: '3px 8px', color: 'var(--accent-text)' }}
                                >
                                  Reply &amp; Re-open
                                </button>
                              )}
                              <button
                                type="button"
                                className="ghost"
                                data-testid={`review-resolved-reopen-${item.uid}`}
                                disabled={busy}
                                onClick={() => void handleReopenResolved(item)}
                                style={{ fontSize: 11.5, padding: '3px 8px' }}
                              >
                                Re-open
                              </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Focus Review Modal with Queue Stepping */}
      <ReviewFocusModal
        open={Boolean(focusState)}
        entries={focusEntries}
        activeUid={focusState?.uid ?? null}
        initialFocus={focusState?.initialFocus}
        assetItems={ledgerApi.items}
        bevyApi={bevyApi}
        gameProcApi={gameProcApi}
        engine={config.engine}
        hasPlayCommand={hasPlayCommand}
        captureMetaByRel={captureMetaByRel}
        onJumpNextReview={(currentUid) => handleJumpNextReview(currentUid)}
        onApproveAndJumpNext={async (item, note) => {
          const curIdx = jumpableReVerify.findIndex((x) => x.item.uid === item.uid);
          const nextEntry =
            jumpableReVerify.length > 1
              ? jumpableReVerify[(curIdx >= 0 ? curIdx + 1 : 0) % jumpableReVerify.length]
              : null;
          const ok = note
            ? await handleNoteStatusChange(note, 'approved', 'Approved — moved to Approved archive')
            : await handleApproveInbox(item);
          if (!ok) return;
          if (nextEntry && nextEntry.item.uid !== item.uid) {
            const res = await bevyApi.verifyJump(nextEntry.resolved.target, {
              autoStart: !bevyApi.connected,
              reviewUid: nextEntry.item.uid,
            });
            if (res.ok) {
              setLastJumpedUid(nextEntry.item.uid);
              setFocusState((cur) =>
                cur ? { ...cur, source: 'reverify', uid: nextEntry.item.uid, initialFocus: undefined } : cur
              );
              setJumpNextNotice({ text: `Jumped to ${nextEntry.item.title}` });
            }
          }
        }}
        busy={Boolean(
          focusState &&
            (busyId === focusState.uid ||
              focusEntries.some(
                (e) =>
                  e.item.uid === focusState.uid &&
                  e.item.generalNote &&
                  busyId === e.item.generalNote.id
              ))
        )}
        actionError={ledgerApi.error}
        deletingReplyId={deletingReplyId}
        decisionMatch={focusState ? decisionMatchByUid.get(focusState.uid) : undefined}
        reconciling={Boolean(focusState && reconcilingUid === focusState.uid)}
        undoLabel={undoEntry?.label ?? null}
        onUndo={undoEntry ? handleRunUndo : undefined}
        onChangeIntent={handleChangeItemIntent}
        onSelectUid={(uid) =>
          setFocusState((cur) => (cur ? { ...cur, uid, initialFocus: undefined } : null))
        }
        onClose={() => setFocusState(null)}
        onNavigate={navigate}
        onApproveInbox={async (item) => {
          const nextUid = focusState ? primeFocusAdvance(focusState.source, item.uid) : null;
          const ok = await handleApproveInbox(item);
          if (ok && focusState) advanceFocusAfter(focusState.source, item.uid, nextUid);
          else pendingFocusAdvanceRef.current = null;
        }}
        onReopenInbox={async (item) => {
          const nextUid =
            focusState && focusState.source === 'reverify'
              ? primeFocusAdvance(focusState.source, item.uid)
              : null;
          await handleReopenInbox(item);
          if (focusState && focusState.source === 'reverify') {
            advanceFocusAfter(focusState.source, item.uid, nextUid);
          }
        }}
        onDismissInbox={async (item) => {
          const nextUid = focusState ? primeFocusAdvance(focusState.source, item.uid) : null;
          await handleDismissInbox(item);
          if (focusState) advanceFocusAfter(focusState.source, item.uid, nextUid);
        }}
        onApproveNote={async (note) => {
          const uid = `general_notes:${note.id}`;
          const nextUid = focusState ? primeFocusAdvance(focusState.source, uid) : null;
          const ok = await handleNoteStatusChange(
            note,
            'approved',
            focusState?.source === 'reverify'
              ? 'Approved — moved to Approved archive'
              : 'Approved note — moved to Approved archive'
          );
          if (ok && focusState) advanceFocusAfter(focusState.source, uid, nextUid);
          else pendingFocusAdvanceRef.current = null;
        }}
        onReopenNote={async (note) => {
          const uid =
            focusState?.source === 'resolved'
              ? `resolved:general_notes:${note.id}`
              : `general_notes:${note.id}`;
          const nextUid =
            focusState && focusState.source !== 'agent'
              ? primeFocusAdvance(focusState.source, uid)
              : null;
          await handleNoteStatusChange(
            note,
            'open',
            'Re-opened archived note into Agent Review'
          );
          if (focusState && focusState.source !== 'agent') {
            advanceFocusAfter(focusState.source, uid, nextUid);
          }
        }}
        onRemoveNote={async (noteId) => {
          const uid =
            focusState?.source === 'resolved'
              ? `resolved:general_notes:${noteId}`
              : `general_notes:${noteId}`;
          const nextUid = focusState ? primeFocusAdvance(focusState.source, uid) : null;
          await handleRemoveNote(noteId);
          if (focusState) advanceFocusAfter(focusState.source, uid, nextUid);
        }}
        onReopenResolved={async (item) => {
          const nextUid = focusState ? primeFocusAdvance(focusState.source, item.uid) : null;
          await handleReopenResolved(item);
          if (focusState) advanceFocusAfter(focusState.source, item.uid, nextUid);
        }}
        onSubmitInboxReply={async (item, text, reopen) => {
          const nextUid =
            focusState && reopen && focusState.source === 'reverify'
              ? primeFocusAdvance(focusState.source, item.uid)
              : null;
          const ok = await handleSubmitItemReply(item, reopen, text);
          if (ok && focusState && reopen && focusState.source === 'reverify') {
            advanceFocusAfter(focusState.source, item.uid, nextUid);
          } else {
            pendingFocusAdvanceRef.current = null;
          }
          return ok;
        }}
        onSubmitNoteReply={async (note, text) => {
          const uid =
            focusState?.source === 'resolved'
              ? `resolved:general_notes:${note.id}`
              : `general_notes:${note.id}`;
          const willLeave = Boolean(focusState && focusState.source === 'resolved');
          const nextUid = willLeave && focusState ? primeFocusAdvance(focusState.source, uid) : null;
          const ok = await handleSubmitNoteReply(note, text);
          if (ok && willLeave && focusState) {
            advanceFocusAfter(focusState.source, uid, nextUid);
          } else {
            pendingFocusAdvanceRef.current = null;
          }
          return ok;
        }}
        onSubmitResolvedReply={async (item, text) => {
          const nextUid = focusState ? primeFocusAdvance(focusState.source, item.uid) : null;
          const ok = await handleSubmitResolvedReply(item, text);
          if (ok && focusState) {
            advanceFocusAfter(focusState.source, item.uid, nextUid);
          } else {
            pendingFocusAdvanceRef.current = null;
          }
          return ok;
        }}
        onDeleteInboxReply={handleDeleteInboxReply}
        onReconcileDecisionMatch={async (match, item) => {
          const nextUid =
            focusState && focusState.source === 'agent'
              ? primeFocusAdvance(focusState.source, item.uid)
              : null;
          await handleReconcileDecisionMatch(match, item);
          if (focusState && focusState.source === 'agent') {
            advanceFocusAfter(focusState.source, item.uid, nextUid);
          }
        }}
      />
    </div>
  );
};
