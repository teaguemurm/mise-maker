import type {
  AgentFixMetadata,
  AssetItem,
  CaptureAnnotation,
  CaptureReviewEntry,
  FeedbackCommitRef,
  FeedbackIntent,
  GeneralFeedbackNote,
  GeneralNoteSource,
  LevelPin,
  ReviewLedger,
  ReviewReply,
  ReviewStatus,
  SimpleReviewEntry,
  VerifyTarget,
} from './types.ts';
import { sanitizeVerifyTarget } from './verifyTarget.ts';

export type InboxBucket = 're-verify' | 'agent';

export type InboxItemSection =
  | 'assets'
  | 'data_reviews'
  | 'perf_reviews'
  | 'capture_reviews'
  | 'capture_annotation'
  | 'general_notes'
  | 'custom_reviews'
  | 'design_reviews'
  | 'simulation_reviews'
  | 'narrative_reviews'
  | 'animation_reviews'
  | 'level_entity_reviews'
  | 'level_pins'
  | 'combat_reviews';

export interface InboxItem {
  uid: string;
  bucket: InboxBucket;
  section: InboxItemSection;
  tabId: string;
  sectionLabel: string;
  key: string;
  title: string;
  status: string;
  note: string;
  intent?: FeedbackIntent;
  tags: string[];
  agentFix?: AgentFixMetadata;
  previousAgentFixes?: AgentFixMetadata[];
  /** Threaded human/agent comments attached to this review item */
  replies?: ReviewReply[];
  /** Origin when proactively logged by an agent outside the review queue */
  source?: GeneralNoteSource;
  /** Compact neutral context badge (e.g. 'Whole screenshot', 'Crop #1 · collision', 'Gameplay') */
  taskBadge?: string;
  /** True when the title is a workspace file/asset path suitable for monospace styling */
  isPathTitle?: boolean;
  /** For capture annotations & captures */
  captureRel?: string;
  annotation?: CaptureAnnotation;
  /** For first-class general feedback notes */
  generalNote?: GeneralFeedbackNote;
  /** For level pins */
  pin?: LevelPin;
  /** For custom_reviews */
  customTabId?: string;
  /** Number of staged agent-proposed options waiting on an asset */
  optionCount?: number;
}

export function isArchivedCaptureRel(rel: string): boolean {
  return String(rel || '').replace(/\\/g, '/').startsWith('_archive/');
}

/**
 * Determines whether a capture entry has an independent whole-screenshot feedback task
 * (separate from any cropped region annotations on the same screenshot).
 *
 * Legacy ledgers auto-set `status: 'edit'` when adding crops without whole-frame notes;
 * those empty-note/empty-tag entries with existing annotations do not emit a phantom task.
 */
export function hasWholeCaptureTask(rev: CaptureReviewEntry | undefined): boolean {
  if (!rev) return false;
  const st = String(rev.status || 'unreviewed');
  if (st === 're-review') return true;
  if (st === 'approved' || st === 'resolved' || st === 'deferred') return false;
  if (rev.note?.trim()) return true;
  if (st === 'redo' || st === 'open') return true;
  if (st === 'edit') {
    const hasAnns = Array.isArray(rev.annotations) && rev.annotations.length > 0;
    return !hasAnns || Boolean(rev.tags?.length);
  }
  return false;
}

/**
 * Counts all open (unresolved) issues on a capture — both open crop annotations
 * (including those in agent re-review) and an independent open/re-review whole-capture task.
 */
export function countOpenCaptureIssues(rev: CaptureReviewEntry | undefined): number {
  if (!rev || typeof rev !== 'object') return 0;
  const openAnns = (Array.isArray(rev.annotations) ? rev.annotations : []).filter(
    (a) => a && typeof a === 'object' && a.status === 'open'
  ).length;
  return openAnns + (hasWholeCaptureTask(rev) ? 1 : 0);
}

export const GENERAL_NOTE_CATEGORIES = [
  'Gameplay',
  'Game Feel',
  'Visual',
  'UI / HUD',
  'Audio',
  'Bug',
  'Other',
] as const;

export interface TabBadgeBreakdown {
  reVerify: number;
  forAgent: number;
  total: number;
}

export interface InboxSummary {
  reVerify: InboxItem[];
  forAgent: InboxItem[];
  byTab: Record<string, TabBadgeBreakdown>;
  counts: {
    reVerify: number;
    forAgent: number;
    total: number;
  };
}

const SIMPLE_SECTION_META: Array<{
  section:
    | 'data_reviews'
    | 'perf_reviews'
    | 'design_reviews'
    | 'simulation_reviews'
    | 'narrative_reviews'
    | 'animation_reviews'
    | 'level_entity_reviews'
    | 'combat_reviews';
  tabId: string;
  label: string;
}> = [
  { section: 'data_reviews', tabId: 'tuning', label: 'Tuning & Data' },
  { section: 'perf_reviews', tabId: 'performance', label: 'Performance' },
  { section: 'design_reviews', tabId: 'design', label: 'Design Audit' },
  { section: 'simulation_reviews', tabId: 'simulations', label: 'Simulations' },
  { section: 'narrative_reviews', tabId: 'narrative', label: 'Narrative' },
  { section: 'animation_reviews', tabId: 'sprites', label: '2D Sprite Lab' },
  { section: 'level_entity_reviews', tabId: 'levels', label: 'World & Scene' },
  { section: 'combat_reviews', tabId: 'combat', label: 'Action & Feel Lab' },
];

function classifySimpleEntry(entry: SimpleReviewEntry): InboxBucket | null {
  if (entry.status === 're-review') return 're-verify';
  if (entry.status === 'edit' || entry.status === 'redo') return 'agent';
  if (entry.status !== 'approved' && entry.status !== 'deferred' && entry.note?.trim()) {
    return 'agent';
  }
  return null;
}

function asCommitRef(raw: unknown): FeedbackCommitRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.sha !== 'string' || !obj.sha.trim()) return undefined;
  const shortSha =
    typeof obj.shortSha === 'string' && obj.shortSha.trim() ? obj.shortSha.trim() : obj.sha.trim().slice(0, 7);
  return {
    sha: obj.sha.trim(),
    shortSha,
    subject: typeof obj.subject === 'string' ? obj.subject : '',
    ...(typeof obj.author === 'string' ? { author: obj.author } : {}),
    ...(typeof obj.at === 'string' ? { at: obj.at } : {}),
  };
}

function asAgentFix(raw: unknown): AgentFixMetadata | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.summary !== 'string' || !obj.summary.trim()) return undefined;
  const commit = asCommitRef(obj.commit);
  const verifyTarget = sanitizeVerifyTarget(obj.verify_target);
  return {
    summary: obj.summary,
    ...(typeof obj.verify_hint === 'string' && obj.verify_hint.trim()
      ? { verify_hint: obj.verify_hint.trim() }
      : {}),
    ...(verifyTarget ? { verify_target: verifyTarget } : {}),
    ...(typeof obj.verification_capture === 'string' && obj.verification_capture.trim()
      ? { verification_capture: obj.verification_capture.trim() }
      : {}),
    addressed_at: typeof obj.addressed_at === 'string' ? obj.addressed_at : '',
    ...(commit ? { commit } : {}),
  };
}

function asAgentFixList(raw: unknown): AgentFixMetadata[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentFixMetadata[] = [];
  for (const entry of raw) {
    const parsed = asAgentFix(entry);
    if (parsed) out.push(parsed);
  }
  return out;
}

function asReplyList(raw: unknown): ReviewReply[] {
  if (!Array.isArray(raw)) return [];
  const out: ReviewReply[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !obj.id.trim()) continue;
    if (typeof obj.text !== 'string' || !obj.text.trim()) continue;
    const commit = asCommitRef(obj.commit);
    out.push({
      id: obj.id.trim(),
      author: obj.author === 'agent' ? 'agent' : 'human',
      text: obj.text,
      at: typeof obj.at === 'string' ? obj.at : '',
      ...(commit ? { commit } : {}),
    });
  }
  return out;
}

/**
 * Classifies every open item in the review ledger into two unmistakable handoff buckets:
 *  - `re-verify`: Ready for human sign-off (agent marked addressed / `re-review`, or SHA-256 changed)
 *  - `agent`: Waiting on the coding agent (`edit`, `redo`, open crops/pins, or unaddressed human notes)
 */
export function buildInboxBuckets(ledger: ReviewLedger, items: AssetItem[]): InboxSummary {
  const reVerify: InboxItem[] = [];
  const forAgent: InboxItem[] = [];

  const push = (item: InboxItem) => {
    if (item.bucket === 're-verify') reVerify.push(item);
    else forAgent.push(item);
  };

  // 1. Assets (Core)
  for (const it of items) {
    const raw = ledger.assets?.[it.key] as Record<string, unknown> | undefined;
    const agentFix = asAgentFix(raw?.agent_fix);
    const prevFixes = asAgentFixList(raw?.previous_agent_fixes);
    const replies = asReplyList(raw?.replies);
    const status = (it.status || (raw?.status as ReviewStatus) || 'unreviewed') as ReviewStatus;
    const optionCount = it.candidates && it.candidates.length > 0 ? it.candidates.length : undefined;
    if (status === 're-review') {
      push({
        uid: `assets:${it.key}`,
        bucket: 're-verify',
        section: 'assets',
        tabId: 'assets',
        sectionLabel: 'Assets',
        key: it.key,
        title: it.rel || it.key,
        isPathTitle: true,
        status,
        note: it.note || '',
        tags: it.tags || [],
        agentFix,
        ...(prevFixes.length > 0 ? { previousAgentFixes: prevFixes } : {}),
        ...(replies.length > 0 ? { replies } : {}),
        ...(optionCount ? { optionCount } : {}),
      });
    } else if (
      status === 'edit' ||
      status === 'redo' ||
      (status !== 'approved' && status !== 'deferred' && it.note?.trim())
    ) {
      push({
        uid: `assets:${it.key}`,
        bucket: 'agent',
        section: 'assets',
        tabId: 'assets',
        sectionLabel: 'Assets',
        key: it.key,
        title: it.rel || it.key,
        isPathTitle: true,
        status,
        note: it.note || '',
        tags: it.tags || [],
        ...(prevFixes.length > 0 ? { previousAgentFixes: prevFixes } : {}),
        ...(replies.length > 0 ? { replies } : {}),
        ...(optionCount ? { optionCount } : {}),
      });
    }
  }

  // 2. Playtest Captures & Crop Annotations (Core)
  // Archived capture sessions (`_archive/...`) stay out of active queues until restored.
  // Multiple crop regions AND whole-screenshot feedback on the same capture produce independent tasks.
  for (const [rel, rev] of Object.entries(ledger.capture_reviews || {})) {
    if (isArchivedCaptureRel(rel) || !rev || typeof rev !== 'object') continue;

    const openAnns = (rev.annotations || []).filter((a) => a && a.status === 'open');
    for (const ann of openAnns) {
      const hasFix = Boolean(ann.agent_fix?.summary);
      push({
        uid: `capture_ann:${rel}:${ann.id}`,
        bucket: hasFix ? 're-verify' : 'agent',
        section: 'capture_annotation',
        tabId: 'captures',
        sectionLabel: 'Captures',
        key: rel,
        title: rel,
        isPathTitle: true,
        taskBadge: `Crop ${ann.label} · ${ann.category}`,
        status: hasFix ? 're-review' : 'open',
        note: ann.note || '',
        ...(ann.intent === 'discuss' ? { intent: 'discuss' as const } : {}),
        tags: ann.tags || [],
        agentFix: ann.agent_fix,
        ...(ann.previous_agent_fixes?.length ? { previousAgentFixes: ann.previous_agent_fixes } : {}),
        ...(ann.replies?.length ? { replies: ann.replies } : {}),
        captureRel: rel,
        annotation: ann,
      });
    }

    if (hasWholeCaptureTask(rev)) {
      if (rev.status === 're-review') {
        push({
          uid: `capture:${rel}`,
          bucket: 're-verify',
          section: 'capture_reviews',
          tabId: 'captures',
          sectionLabel: 'Captures',
          key: rel,
          title: rel,
          isPathTitle: true,
          taskBadge: 'Whole screenshot',
          status: rev.status,
          note: rev.note || '',
          ...(rev.intent === 'discuss' ? { intent: 'discuss' as const } : {}),
          tags: rev.tags || [],
          agentFix: rev.agent_fix,
          ...(rev.previous_agent_fixes?.length ? { previousAgentFixes: rev.previous_agent_fixes } : {}),
          ...(rev.replies?.length ? { replies: rev.replies } : {}),
          captureRel: rel,
        });
      } else {
        push({
          uid: `capture:${rel}`,
          bucket: 'agent',
          section: 'capture_reviews',
          tabId: 'captures',
          sectionLabel: 'Captures',
          key: rel,
          title: rel,
          isPathTitle: true,
          taskBadge: 'Whole screenshot',
          status: 'open',
          note: rev.note || '',
          ...(rev.intent === 'discuss' ? { intent: 'discuss' as const } : {}),
          tags: rev.tags || [],
          ...(rev.previous_agent_fixes?.length ? { previousAgentFixes: rev.previous_agent_fixes } : {}),
          ...(rev.replies?.length ? { replies: rev.replies } : {}),
          captureRel: rel,
        });
      }
    }
  }

  // 2b. First-Class General Feedback Notes & Agent Deliveries
  for (const gnote of ledger.general_notes || []) {
    if (!gnote || gnote.status === 'approved') continue;
    const isReVerify = gnote.status === 're-review' || Boolean(gnote.agent_fix?.summary);
    const isAgentDelivery = gnote.source === 'agent';
    const scopeSuffix = gnote.scope === 'level' && gnote.level_id ? ` · ${gnote.level_id}` : '';
    const firstLine = String(gnote.note || '').split(/\r?\n/)[0].trim();
    const headline =
      isAgentDelivery && firstLine
        ? firstLine.length > 96
          ? `${firstLine.slice(0, 95)}…`
          : firstLine
        : `General note${scopeSuffix}`;
    push({
      uid: `general_notes:${gnote.id}`,
      bucket: isReVerify ? 're-verify' : 'agent',
      section: 'general_notes',
      tabId: gnote.scope === 'level' ? 'levels' : 'general',
      sectionLabel: isAgentDelivery ? 'Agent Delivery' : 'General Feedback',
      key: gnote.id,
      title: headline,
      isPathTitle: false,
      taskBadge: gnote.category || 'Gameplay',
      status: isReVerify ? 're-review' : 'open',
      ...(gnote.source ? { source: gnote.source } : {}),
      note: gnote.note || '',
      ...(gnote.intent === 'discuss' ? { intent: 'discuss' as const } : {}),
      tags: [],
      agentFix: gnote.agent_fix,
      ...(gnote.previous_agent_fixes?.length ? { previousAgentFixes: gnote.previous_agent_fixes } : {}),
      ...(gnote.replies?.length ? { replies: gnote.replies } : {}),
      generalNote: gnote,
    });
  }

  // 3. Simple Ledger Sections (Tuning, Performance, plus optional labs)
  for (const meta of SIMPLE_SECTION_META) {
    const record = ledger[meta.section] || {};
    for (const [key, entry] of Object.entries(record)) {
      if (!entry || typeof entry !== 'object') continue;
      const bucket = classifySimpleEntry(entry);
      if (!bucket) continue;
      push({
        uid: `${meta.section}:${key}`,
        bucket,
        section: meta.section,
        tabId: meta.tabId,
        sectionLabel: meta.label,
        key,
        title: key,
        isPathTitle: true,
        status: entry.status,
        ...(entry.source ? { source: entry.source } : {}),
        note: entry.note || '',
        tags: entry.tags || [],
        agentFix: entry.agent_fix,
        ...(entry.previous_agent_fixes?.length ? { previousAgentFixes: entry.previous_agent_fixes } : {}),
        ...(entry.replies?.length ? { replies: entry.replies } : {}),
      });
    }
  }

  // 4. Per-Game Custom Tabs (custom_reviews)
  for (const [customTabId, entries] of Object.entries(ledger.custom_reviews || {})) {
    for (const [key, entry] of Object.entries(entries || {})) {
      if (!entry || typeof entry !== 'object') continue;
      const bucket = classifySimpleEntry(entry);
      if (!bucket) continue;
      push({
        uid: `custom:${customTabId}:${key}`,
        bucket,
        section: 'custom_reviews',
        tabId: customTabId,
        sectionLabel: `Custom · ${customTabId}`,
        key,
        title: key,
        isPathTitle: true,
        status: entry.status,
        ...(entry.source ? { source: entry.source } : {}),
        note: entry.note || '',
        tags: entry.tags || [],
        agentFix: entry.agent_fix,
        ...(entry.previous_agent_fixes?.length ? { previousAgentFixes: entry.previous_agent_fixes } : {}),
        ...(entry.replies?.length ? { replies: entry.replies } : {}),
        customTabId,
      });
    }
  }

  // 5. Level Spatial Pins
  for (const pin of ledger.level_pins || []) {
    if (!pin || pin.status !== 'open') continue;
    const hasFix = Boolean(pin.agent_fix?.summary);
    push({
      uid: `pin:${pin.id}`,
      bucket: hasFix ? 're-verify' : 'agent',
      section: 'level_pins',
      tabId: 'levels',
      sectionLabel: 'World & Scene',
      key: pin.id,
      title:
        typeof pin.z === 'number'
          ? `3D Pin · ${!pin.room_id || pin.room_id.startsWith('pt_') || pin.room_id.startsWith('world (') ? `(${pin.x}, ${pin.y}, ${pin.z})` : `${pin.room_id} (${pin.x}, ${pin.y}, ${pin.z})`} (${pin.category})`
          : `Pin in ${pin.room_id} (${pin.category})`,
      isPathTitle: false,
      taskBadge: `Pin · ${pin.category}`,
      status: hasFix ? 're-review' : 'open',
      note: pin.note || '',
      tags: [],
      agentFix: pin.agent_fix,
      ...(pin.previous_agent_fixes?.length ? { previousAgentFixes: pin.previous_agent_fixes } : {}),
      ...(pin.replies?.length ? { replies: pin.replies } : {}),
      pin,
    });
  }

  const byTab: Record<string, TabBadgeBreakdown> = {};
  const bumpTab = (tabId: string, bucket: InboxBucket) => {
    if (!tabId || tabId === 'general') return;
    const cur = byTab[tabId] || { reVerify: 0, forAgent: 0, total: 0 };
    if (bucket === 're-verify') cur.reVerify += 1;
    else cur.forAgent += 1;
    cur.total += 1;
    byTab[tabId] = cur;
  };
  for (const it of reVerify) bumpTab(it.tabId, 're-verify');
  for (const it of forAgent) bumpTab(it.tabId, 'agent');

  return {
    reVerify,
    forAgent,
    byTab,
    counts: {
      reVerify: reVerify.length,
      forAgent: forAgent.length,
      total: reVerify.length + forAgent.length,
    },
  };
}

export type ResolvedArchiveGroup = 'notes' | 'captures' | 'other';

export interface ResolvedReviewItem {
  uid: string;
  section: InboxItemSection;
  archiveGroup: ResolvedArchiveGroup;
  tabId: string;
  sectionLabel: string;
  key: string;
  title: string;
  isPathTitle?: boolean;
  taskBadge?: string;
  statusLabel: string;
  note: string;
  intent?: FeedbackIntent;
  origin: 'agent' | 'human';
  resolvedAt: string;
  agentSummary?: string;
  verifyHint?: string;
  verifyTarget?: VerifyTarget;
  verificationCapture?: string;
  issueThumbRel?: string;
  archivedCapture?: boolean;
  previousAgentFixes?: AgentFixMetadata[];
  replies?: ReviewReply[];
  captureRel?: string;
  annotation?: CaptureAnnotation;
  generalNote?: GeneralFeedbackNote;
  pin?: LevelPin;
  customTabId?: string;
  commit?: FeedbackCommitRef;
}

function latestFixFrom(
  current?: AgentFixMetadata,
  previous?: AgentFixMetadata[]
): AgentFixMetadata | undefined {
  if (current?.summary?.trim()) return current;
  if (previous && previous.length > 0) {
    for (let i = previous.length - 1; i >= 0; i -= 1) {
      if (previous[i]?.summary?.trim()) return previous[i];
    }
  }
  return undefined;
}

function formatPinTitle(pin: LevelPin): string {
  return typeof pin.z === 'number'
    ? `3D Pin · ${!pin.room_id || pin.room_id.startsWith('pt_') || pin.room_id.startsWith('world (') ? `(${pin.x}, ${pin.y}, ${pin.z})` : `${pin.room_id} (${pin.x}, ${pin.y}, ${pin.z})`} (${pin.category})`
    : `Pin in ${pin.room_id} (${pin.category})`;
}

/**
 * Collects past/resolved review interactions across the ledger for the hidden-by-default
 * collapsible archive on Review & Notes.
 *
 * Strictly disjoint from `buildInboxBuckets` (only completed `approved`/`resolved` entries)
 * and intentionally excludes untouched bulk-approved assets/files that never carried critique
 * or an agent fix, so large asset libraries never drown real review history.
 */
export function buildResolvedReviews(ledger: ReviewLedger, items: AssetItem[]): ResolvedReviewItem[] {
  const resolved: ResolvedReviewItem[] = [];

  // 1. Approved General Notes & Proactive Agent Deliveries
  for (const gnote of ledger.general_notes || []) {
    if (!gnote || gnote.status !== 'approved') continue;
    const isAgent = gnote.source === 'agent';
    const fix = latestFixFrom(gnote.agent_fix, gnote.previous_agent_fixes);
    const scopeSuffix = gnote.scope === 'level' && gnote.level_id ? ` · ${gnote.level_id}` : '';
    resolved.push({
      uid: `resolved:general_notes:${gnote.id}`,
      section: 'general_notes',
      archiveGroup: 'notes',
      tabId: gnote.scope === 'level' ? 'levels' : 'general',
      sectionLabel: isAgent ? 'Agent Delivery' : 'General notes',
      key: gnote.id,
      title: gnote.note || `General note${scopeSuffix}`,
      isPathTitle: false,
      taskBadge: gnote.category || 'Gameplay',
      statusLabel: 'Approved',
      note: gnote.note || '',
      ...(gnote.intent === 'discuss' ? { intent: 'discuss' as const } : {}),
      origin: isAgent ? 'agent' : 'human',
      resolvedAt: gnote.approved_at || gnote.updated_at || gnote.created_at || '',
      agentSummary: fix?.summary,
      verifyHint: fix?.verify_hint,
      ...(fix?.verify_target ? { verifyTarget: fix.verify_target } : {}),
      verificationCapture: fix?.verification_capture,
      previousAgentFixes: gnote.previous_agent_fixes,
      ...(gnote.replies?.length ? { replies: gnote.replies } : {}),
      generalNote: gnote,
      commit: gnote.commit || fix?.commit,
    });
  }

  // 2. Resolved Capture Annotations & Approved Whole-Capture Reviews (including archived captures)
  for (const [rel, rev] of Object.entries(ledger.capture_reviews || {})) {
    if (!rev) continue;
    const archivedCapture = isArchivedCaptureRel(rel);
    const resolvedAnns = (rev.annotations || []).filter((a) => a && a.status === 'resolved');
    for (const ann of resolvedAnns) {
      const fix = latestFixFrom(ann.agent_fix, ann.previous_agent_fixes);
      resolved.push({
        uid: `resolved:capture_ann:${rel}:${ann.id}`,
        section: 'capture_annotation',
        archiveGroup: 'captures',
        tabId: 'captures',
        sectionLabel: 'Captures',
        key: rel,
        title: rel,
        isPathTitle: true,
        taskBadge: `Crop ${ann.label} · ${ann.category}`,
        statusLabel: 'Resolved',
        note: ann.note || '',
        ...(ann.intent === 'discuss' ? { intent: 'discuss' as const } : {}),
        origin: 'human',
        resolvedAt: ann.updated_at || fix?.addressed_at || rev.updated_at || '',
        agentSummary: fix?.summary,
        verifyHint: fix?.verify_hint,
        ...(fix?.verify_target ? { verifyTarget: fix.verify_target } : {}),
        verificationCapture: fix?.verification_capture,
        issueThumbRel: ann.crop_image || rel,
        archivedCapture,
        previousAgentFixes: ann.previous_agent_fixes,
        ...(ann.replies?.length ? { replies: ann.replies } : {}),
        captureRel: rel,
        annotation: ann,
        commit: fix?.commit,
      });
    }

    const wholeFix = latestFixFrom(rev.agent_fix, rev.previous_agent_fixes);
    const hasWholeHistory = Boolean(
      rev.note?.trim() ||
        wholeFix?.summary ||
        (rev.previous_agent_fixes && rev.previous_agent_fixes.length > 0) ||
        (rev.replies && rev.replies.length > 0)
    );
    if (rev.status === 'approved' && hasWholeHistory) {
      resolved.push({
        uid: `resolved:capture:${rel}`,
        section: 'capture_reviews',
        archiveGroup: 'captures',
        tabId: 'captures',
        sectionLabel: 'Captures',
        key: rel,
        title: rel,
        isPathTitle: true,
        taskBadge: 'Whole screenshot',
        statusLabel: 'Resolved',
        note: rev.note || '',
        ...(rev.intent === 'discuss' ? { intent: 'discuss' as const } : {}),
        origin: 'human',
        resolvedAt: rev.updated_at || wholeFix?.addressed_at || '',
        agentSummary: wholeFix?.summary,
        verifyHint: wholeFix?.verify_hint,
        ...(wholeFix?.verify_target ? { verifyTarget: wholeFix.verify_target } : {}),
        verificationCapture: wholeFix?.verification_capture,
        issueThumbRel: rel,
        archivedCapture,
        previousAgentFixes: rev.previous_agent_fixes,
        ...(rev.replies?.length ? { replies: rev.replies } : {}),
        captureRel: rel,
        commit: wholeFix?.commit,
      });
    }
  }

  // 3. Resolved Level Spatial Pins
  for (const pin of ledger.level_pins || []) {
    if (!pin || pin.status !== 'resolved') continue;
    const fix = latestFixFrom(pin.agent_fix, pin.previous_agent_fixes);
    resolved.push({
      uid: `resolved:pin:${pin.id}`,
      section: 'level_pins',
      archiveGroup: 'other',
      tabId: 'levels',
      sectionLabel: 'World & Scene',
      key: pin.id,
      title: formatPinTitle(pin),
      isPathTitle: false,
      taskBadge: `Pin · ${pin.category}`,
      statusLabel: 'Resolved',
      note: pin.note || '',
      origin: 'human',
      resolvedAt: pin.updated_at || fix?.addressed_at || '',
      agentSummary: fix?.summary,
      verifyHint: fix?.verify_hint,
      ...(fix?.verify_target ? { verifyTarget: fix.verify_target } : {}),
      verificationCapture: fix?.verification_capture,
      previousAgentFixes: pin.previous_agent_fixes,
      ...(pin.replies?.length ? { replies: pin.replies } : {}),
      pin,
      commit: fix?.commit,
    });
  }

  // 4. Approved Assets that carry review history (skip untouched bulk-approved assets)
  for (const it of items) {
    const raw = ledger.assets?.[it.key] as Record<string, unknown> | undefined;
    const status = (it.status || (raw?.status as ReviewStatus) || 'unreviewed') as ReviewStatus;
    if (status !== 'approved') continue;
    const currentFix = asAgentFix(raw?.agent_fix);
    const prevFixes = asAgentFixList(raw?.previous_agent_fixes);
    const replies = asReplyList(raw?.replies);
    const fix = latestFixFrom(currentFix, prevFixes);
    const noteText =
      (it.note || '').trim() ||
      (it.previous_notes && it.previous_notes.length > 0
        ? (it.previous_notes[it.previous_notes.length - 1]?.note || '').trim()
        : '');
    const hasHistory = Boolean(
      noteText || fix?.summary || prevFixes.length > 0 || replies.length > 0 || (it.previous_notes?.length || 0) > 0
    );
    if (!hasHistory) continue;
    const updatedAt =
      (typeof raw?.updated_at === 'string' && raw.updated_at) || it.updated_at || fix?.addressed_at || '';
    resolved.push({
      uid: `resolved:assets:${it.key}`,
      section: 'assets',
      archiveGroup: 'other',
      tabId: 'assets',
      sectionLabel: 'Assets',
      key: it.key,
      title: it.rel || it.key,
      isPathTitle: true,
      taskBadge: it.modality ? it.modality[0].toUpperCase() + it.modality.slice(1) : undefined,
      statusLabel: 'Approved',
      note: noteText,
      origin: 'human',
      resolvedAt: updatedAt,
      agentSummary: fix?.summary,
      verifyHint: fix?.verify_hint,
      ...(fix?.verify_target ? { verifyTarget: fix.verify_target } : {}),
      verificationCapture: fix?.verification_capture,
      previousAgentFixes: prevFixes.length > 0 ? prevFixes : undefined,
      ...(replies.length > 0 ? { replies } : {}),
      commit: fix?.commit,
    });
  }

  // 5. Simple Ledger Sections (Tuning, Performance, World entities, Starter Labs) with history
  for (const meta of SIMPLE_SECTION_META) {
    const record = ledger[meta.section] || {};
    for (const [key, entry] of Object.entries(record)) {
      if (!entry || entry.status !== 'approved') continue;
      const fix = latestFixFrom(entry.agent_fix, entry.previous_agent_fixes);
      const hasHistory = Boolean(
        entry.note?.trim() ||
          fix?.summary ||
          (entry.previous_agent_fixes?.length || 0) > 0 ||
          (entry.replies?.length || 0) > 0
      );
      if (!hasHistory) continue;
      resolved.push({
        uid: `resolved:${meta.section}:${key}`,
        section: meta.section,
        archiveGroup: 'other',
        tabId: meta.tabId,
        sectionLabel: meta.label,
        key,
        title: key,
        isPathTitle: true,
        statusLabel: 'Approved',
        note: entry.note || '',
        origin: entry.source === 'agent' ? 'agent' : 'human',
        resolvedAt: entry.updated_at || fix?.addressed_at || '',
        agentSummary: fix?.summary,
        verifyHint: fix?.verify_hint,
        ...(fix?.verify_target ? { verifyTarget: fix.verify_target } : {}),
        verificationCapture: fix?.verification_capture,
        previousAgentFixes: entry.previous_agent_fixes,
        ...(entry.replies?.length ? { replies: entry.replies } : {}),
        commit: fix?.commit,
      });
    }
  }

  // 6. Per-Game Custom Tabs (custom_reviews) with history
  for (const [customTabId, entries] of Object.entries(ledger.custom_reviews || {})) {
    for (const [key, entry] of Object.entries(entries || {})) {
      if (!entry || entry.status !== 'approved') continue;
      const fix = latestFixFrom(entry.agent_fix, entry.previous_agent_fixes);
      const hasHistory = Boolean(
        entry.note?.trim() ||
          fix?.summary ||
          (entry.previous_agent_fixes?.length || 0) > 0 ||
          (entry.replies?.length || 0) > 0
      );
      if (!hasHistory) continue;
      resolved.push({
        uid: `resolved:custom:${customTabId}:${key}`,
        section: 'custom_reviews',
        archiveGroup: 'other',
        tabId: customTabId,
        sectionLabel: `Custom · ${customTabId}`,
        key,
        title: key,
        isPathTitle: true,
        statusLabel: 'Approved',
        note: entry.note || '',
        origin: entry.source === 'agent' ? 'agent' : 'human',
        resolvedAt: entry.updated_at || fix?.addressed_at || '',
        agentSummary: fix?.summary,
        verifyHint: fix?.verify_hint,
        ...(fix?.verify_target ? { verifyTarget: fix.verify_target } : {}),
        verificationCapture: fix?.verification_capture,
        previousAgentFixes: entry.previous_agent_fixes,
        ...(entry.replies?.length ? { replies: entry.replies } : {}),
        customTabId,
        commit: fix?.commit,
      });
    }
  }

  resolved.sort((a, b) => {
    const bTs = Date.parse(b.resolvedAt || '') || 0;
    const aTs = Date.parse(a.resolvedAt || '') || 0;
    if (bTs !== aTs) return bTs - aTs;
    return a.uid.localeCompare(b.uid);
  });

  return resolved;
}
