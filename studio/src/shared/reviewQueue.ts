import type {
  AgentFixMetadata,
  AssetItem,
  CaptureAnnotation,
  CaptureReviewEntry,
  GeneralFeedbackNote,
  LevelPin,
  ReviewLedger,
  ReviewStatus,
  SimpleReviewEntry,
} from './types.ts';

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
  tags: string[];
  agentFix?: AgentFixMetadata;
  previousAgentFixes?: AgentFixMetadata[];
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

function asAgentFix(raw: unknown): AgentFixMetadata | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.summary !== 'string' || !obj.summary.trim()) return undefined;
  return {
    summary: obj.summary,
    ...(typeof obj.verification_capture === 'string' && obj.verification_capture.trim()
      ? { verification_capture: obj.verification_capture.trim() }
      : {}),
    addressed_at: typeof obj.addressed_at === 'string' ? obj.addressed_at : '',
  };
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
        ...(optionCount ? { optionCount } : {}),
      });
    }
  }

  // 2. Playtest Captures & Crop Annotations (Core)
  // Archived capture sessions (`_archive/...`) stay out of active queues until restored.
  // Multiple crop regions AND whole-screenshot feedback on the same capture produce independent tasks.
  for (const [rel, rev] of Object.entries(ledger.capture_reviews || {})) {
    if (isArchivedCaptureRel(rel)) continue;

    const openAnns = (rev.annotations || []).filter((a) => a.status === 'open');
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
        tags: ann.tags || [],
        agentFix: ann.agent_fix,
        ...(ann.previous_agent_fixes?.length ? { previousAgentFixes: ann.previous_agent_fixes } : {}),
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
          tags: rev.tags || [],
          agentFix: rev.agent_fix,
          ...(rev.previous_agent_fixes?.length ? { previousAgentFixes: rev.previous_agent_fixes } : {}),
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
          tags: rev.tags || [],
          ...(rev.previous_agent_fixes?.length ? { previousAgentFixes: rev.previous_agent_fixes } : {}),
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
      note: gnote.note || '',
      tags: [],
      agentFix: gnote.agent_fix,
      ...(gnote.previous_agent_fixes?.length ? { previousAgentFixes: gnote.previous_agent_fixes } : {}),
      generalNote: gnote,
    });
  }

  // 3. Simple Ledger Sections (Tuning, Performance, plus optional labs)
  for (const meta of SIMPLE_SECTION_META) {
    const record = ledger[meta.section] || {};
    for (const [key, entry] of Object.entries(record)) {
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
        note: entry.note || '',
        tags: entry.tags || [],
        agentFix: entry.agent_fix,
      });
    }
  }

  // 4. Per-Game Custom Tabs (custom_reviews)
  for (const [customTabId, entries] of Object.entries(ledger.custom_reviews || {})) {
    for (const [key, entry] of Object.entries(entries || {})) {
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
        note: entry.note || '',
        tags: entry.tags || [],
        agentFix: entry.agent_fix,
        customTabId,
      });
    }
  }

  // 5. Level Spatial Pins
  for (const pin of ledger.level_pins || []) {
    if (pin.status !== 'open') continue;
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
