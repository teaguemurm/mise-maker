import React, { useRef, useState } from 'react';
import { formatReviewStatus } from '../shared/reviewLabels.ts';
import type {
  AgentFixMetadata,
  AssetModality,
  GeneralNoteSource,
  PreviousNote,
  ReviewReply,
  ReviewStatus,
} from '../shared/types.ts';
import { AgentFixBanner } from './AgentFixBanner.tsx';
import { Disclosure } from './Disclosure.tsx';
import { ReviewReplyThread } from './ReviewReplyComponents.tsx';

const VISUAL_TIERS = [
  { value: '', label: 'Auto (Agent decides)' },
  { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder' },
  { value: 'tier0-opensource', label: 'Find Open-Source / CC0' },
  { value: 'tier0-paid', label: 'Scout Paid Pack' },
  { value: 'ai-generate-fast', label: 'AI Generate (Fast / Local)' },
  { value: 'ai-generate-hero', label: 'AI Generate (Hero / API)' },
  { value: 'pixelize-cutout', label: 'Re-Finish / Cutout' },
  { value: 'pack-spritesheet', label: 'Re-Pack Sprite Sheet' },
  { value: 'manual-provide', label: 'Provide Your Own Asset' },
];

const MODEL_TIERS = [
  { value: '', label: 'Auto (Agent decides)' },
  { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder' },
  { value: 'tier0-opensource', label: 'Find Open-Source 3D Model' },
  { value: 'tier0-paid', label: 'Scout Paid 3D Pack' },
  { value: 'mesh-cleanup', label: 'Clean Up Mesh / UV' },
  { value: 'ai-3d', label: 'AI Generate 3D Model' },
  { value: 'manual-provide', label: 'Provide Your Own Asset' },
];

const AUDIO_TIERS = [
  { value: '', label: 'Auto (Agent decides)' },
  { value: 'tier0-local-library', label: 'Reuse from Local Asset Folder' },
  { value: 'tier0-opensource', label: 'Find Open-Source / CC0 Audio' },
  { value: 'tier0-paid', label: 'Scout Paid Audio Pack' },
  { value: 'procedural-audio', label: 'Generate Audio (Procedural / Synth)' },
  { value: 'tier1-dsp', label: 'Audio Mastering / EQ' },
  { value: 'ai-sfx', label: 'AI Generate SFX / Foley' },
  { value: 'ai-music-voice', label: 'AI Generate Music / Voice' },
  { value: 'manual-provide', label: 'Provide Your Own Asset' },
];

const TAGS_BY_MODALITY: Record<
  AssetModality | 'animation' | 'combat' | 'level_entity' | 'tuning' | 'simulation' | 'narrative' | 'performance',
  string[]
> = {
  visual: ['edge-fringe', 'seam-visible', 'color-off', 'silhouette', 'crop', 'too-noisy'],
  model: ['uv-stretch', 'scale-off', 'poly-budget', 'pivot-off', 'blurry'],
  audio: ['tonal-bleed', 'click-onset', 'loop-seam', 'pitch-weird', 'too-long', 'too-quiet'],
  animation: ['foot-jitter', 'too-slow', 'too-fast', 'hitbox-offset', 'pose-read'],
  combat: ['windup-short', 'windup-long', 'recovery-heavy', 'reach-short', 'stamina-heavy', 'parry-tight'],
  level_entity: ['layout', 'lighting', 'sightline', 'encounter', 'clearance', 'polish'],
  tuning: ['too-high', 'too-low', 'pacing', 'balance', 'economy', 'feel'],
  simulation: ['overtuned', 'undertuned', 'swingy-rng', 'ai-smell', 'timeout', 'economy-trap'],
  narrative: ['pacing-slow', 'wall-of-text', 'out-of-character', 'choice-fake', 'tone-off', 'broken-flag'],
  performance: ['cpu-spike', 'gpu-bound', 'draw-calls', 'gc-pause', 'memory-leak', 'oversized-asset', 'o-n2-loop', 'shader-cost'],
};

export interface VerdictPanelProps {
  title: string;
  subtitle?: string;
  modality?: AssetModality | 'animation' | 'combat' | 'level_entity' | 'tuning' | 'simulation' | 'narrative' | 'performance';
  status?: ReviewStatus;
  tags?: string[];
  note?: string;
  targetTier?: string;
  tierOptionsOverride?: Array<{ value: string; label: string }>;
  tagsOverride?: string[];
  /** Alias for tagsOverride (used by custom tabs) */
  tagSuggestions?: string[];
  showTargetTier?: boolean;
  group?: string | null;
  availableGroups?: Array<{ name: string; count: number }>;
  onGroupChange?: (group: string | null) => void;
  previousNotes?: PreviousNote[];
  replies?: ReviewReply[];
  onDeleteReply?: (reply: ReviewReply) => void;
  agentFix?: AgentFixMetadata;
  source?: GeneralNoteSource;
  /** Suppress the default AgentFixBanner (e.g., when a custom proposal panel renders in topSlot). */
  hideAgentFixBanner?: boolean;
  /** Optional panel rendered above verdict buttons (e.g., Agent-Proposed Options controls). */
  topSlot?: React.ReactNode;
  /** Optional custom placeholder for the Notes for Agent textarea. */
  notePlaceholder?: string;
  noteInputRef?: React.RefObject<HTMLTextAreaElement | null>;
  /** Automatically move keyboard focus into Notes for Agent when clicking one of these verdicts (default: edit, redo). */
  focusNoteOnVerdict?: ReviewStatus[];
  /** Invoked on Cmd/Ctrl+Enter inside the Notes for Agent textarea so keyboard triage can advance cleanly. */
  onNoteSubmitAndAdvance?: () => void;
  onChange: (patch: {
    status?: ReviewStatus;
    tags?: string[];
    note?: string;
    target_tier?: string;
  }) => void;
  extra?: React.ReactNode;
}

export const VerdictPanel: React.FC<VerdictPanelProps> = ({
  title,
  subtitle,
  modality = 'tuning',
  status = 'unreviewed',
  tags: rawTags,
  note = '',
  targetTier = '',
  tierOptionsOverride,
  tagsOverride,
  tagSuggestions,
  showTargetTier = true,
  group,
  availableGroups = [],
  onGroupChange,
  previousNotes = [],
  replies = [],
  onDeleteReply,
  agentFix,
  source,
  hideAgentFixBanner = false,
  topSlot,
  notePlaceholder,
  noteInputRef,
  focusNoteOnVerdict = ['edit', 'redo'],
  onNoteSubmitAndAdvance,
  onChange,
  extra,
}) => {
  const internalNoteRef = useRef<HTMLTextAreaElement | null>(null);
  const resolvedNoteRef = noteInputRef || internalNoteRef;
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupDraft, setNewGroupDraft] = useState('');

  const focusNotes = () => {
    window.requestAnimationFrame(() => {
      const ta = resolvedNoteRef.current;
      if (!ta) return;
      ta.focus();
      const end = ta.value.length;
      try {
        ta.setSelectionRange(end, end);
      } catch {
        // ignore selection range issues
      }
    });
  };
  const tags = Array.isArray(rawTags) ? rawTags : [];
  const tierOptions =
    tierOptionsOverride ||
    (modality === 'audio' ? AUDIO_TIERS : modality === 'model' ? MODEL_TIERS : VISUAL_TIERS);
  const customTags = tagsOverride && tagsOverride.length > 0 ? tagsOverride : tagSuggestions && tagSuggestions.length > 0 ? tagSuggestions : null;
  const tagChoices = customTags || TAGS_BY_MODALITY[modality] || TAGS_BY_MODALITY.tuning;

  const toggleTag = (tag: string) => {
    const next = tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
    onChange({ tags: next });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 16 }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong
            title={title}
            style={{
              fontSize: 13.5,
              lineHeight: 1.35,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </strong>
          <span className={`pill pill-${status}`} style={{ flexShrink: 0 }}>
            {formatReviewStatus(status)}
          </span>
        </div>
        {subtitle && (
          <div
            title={subtitle}
            style={{
              color: 'var(--text-tertiary)',
              fontSize: 11.5,
              marginTop: 4,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {subtitle}
          </div>
        )}
      </div>

      {!hideAgentFixBanner && (
        <AgentFixBanner
          status={status}
          agentFix={agentFix}
          isAgentDelivery={source === 'agent'}
          compact
          onApprove={() => onChange({ status: 'approved' })}
          onReopen={() => onChange({ status: 'edit' })}
        />
      )}

      {topSlot}

      {/* Verdict Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {(
          [
            ['approved', 'Approve', 'A'],
            ['edit', 'Edit', 'E'],
            ['redo', 'Replace', 'R'],
            ['deferred', 'Later', 'D'],
          ] as const
        ).map(([val, label, key]) => (
          <button
            key={val}
            className="verdict-btn"
            data-verdict={val}
            data-selected={status === val ? 'true' : 'false'}
            onClick={() => {
              onChange({ status: val });
              if (focusNoteOnVerdict.includes(val)) {
                focusNotes();
              }
            }}
          >
            <span>{label}</span>
            <span className="kbd">{key}</span>
          </button>
        ))}
      </div>

      {/* Approach / Source Selector */}
      {showTargetTier && (modality === 'visual' || modality === 'audio' || modality === 'model') && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500 }}>
            Preferred Approach
          </span>
          <select
            value={targetTier}
            onChange={(e) => onChange({ target_tier: e.target.value })}
          >
            {tierOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      )}

      {/* Asset Group Assignment */}
      {onGroupChange && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500 }}>
              Asset Group
            </span>
            <button
              type="button"
              data-testid="verdict-new-group-btn"
              className="ghost"
              onClick={() => {
                setCreatingGroup((v) => !v);
                setNewGroupDraft('');
              }}
              style={{ padding: '1px 6px', fontSize: 11, color: 'var(--accent-text)' }}
            >
              {creatingGroup ? 'Cancel' : '+ New group'}
            </button>
          </div>
          {creatingGroup ? (
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                data-testid="verdict-new-group-input"
                autoFocus
                value={newGroupDraft}
                onChange={(e) => setNewGroupDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const trimmed = newGroupDraft.trim();
                    if (trimmed) {
                      onGroupChange(trimmed);
                      setCreatingGroup(false);
                      setNewGroupDraft('');
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setCreatingGroup(false);
                    setNewGroupDraft('');
                  }
                }}
                placeholder="e.g. GunSFX, Character Models"
                style={{ flex: 1, minWidth: 0 }}
              />
              <button
                type="button"
                data-testid="verdict-new-group-save"
                className="primary"
                onClick={() => {
                  const trimmed = newGroupDraft.trim();
                  if (!trimmed) return;
                  onGroupChange(trimmed);
                  setCreatingGroup(false);
                  setNewGroupDraft('');
                }}
                style={{ padding: '4px 10px', fontSize: 11.5 }}
              >
                Add
              </button>
            </div>
          ) : (
            <select
              data-testid="verdict-group-select"
              value={group || ''}
              onChange={(e) => onGroupChange(e.target.value || null)}
            >
              <option value="">Ungrouped</option>
              {availableGroups.map((g) => (
                <option key={g.name} value={g.name}>
                  {g.name} ({g.count})
                </option>
              ))}
              {group && !availableGroups.some((g) => g.name === group) && (
                <option value={group}>{group}</option>
              )}
            </select>
          )}
        </div>
      )}

      {/* Quick Issue Tags */}
      <div>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500, marginBottom: 6 }}>
          Tags
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {tagChoices.map((tag) => {
            const active = tags.includes(tag);
            return (
              <button
                key={tag}
                onClick={() => toggleTag(tag)}
                className={active ? 'active' : 'ghost'}
                style={{
                  padding: '2px 8px',
                  fontSize: 11,
                  border: active ? '1px solid var(--accent-border)' : '1px solid var(--border-subtle)',
                }}
              >
                {tag}
              </button>
            );
          })}
        </div>
      </div>

      {/* Direction Notes */}
      <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500 }}>
            Notes for Agent
          </span>
          <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
            <span className="kbd">Esc</span> exit{onNoteSubmitAndAdvance ? <> · <span className="kbd">⌘↵</span> next</> : null}
          </span>
        </div>
        <textarea
          ref={resolvedNoteRef}
          data-testid="verdict-notes-textarea"
          rows={4}
          value={note}
          onChange={(e) => onChange({ note: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.currentTarget.blur();
            } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && onNoteSubmitAndAdvance) {
              e.preventDefault();
              e.currentTarget.blur();
              onNoteSubmitAndAdvance();
            }
          }}
          placeholder={
            notePlaceholder || 'Describe what to change or how it should feel. Auto-saved to your Agent Queue.'
          }
          style={{ resize: 'vertical', lineHeight: 1.45 }}
        />
      </label>

      {replies.length > 0 && (
        <ReviewReplyThread
          replies={replies}
          showPreviousFixes={false}
          compact
          onDeleteReply={onDeleteReply}
        />
      )}

      {extra}

      {previousNotes.length > 0 && (
        <Disclosure title={`Previous Notes (${previousNotes.length})`}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {previousNotes.map((pn, i) => (
              <div
                key={i}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  padding: 8,
                  fontSize: 11,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span className={`pill pill-${pn.status}`}>{formatReviewStatus(pn.status)}</span>
                  <span className="mono" style={{ color: 'var(--text-tertiary)' }}>
                    {pn.updated_at?.slice(0, 16)}
                  </span>
                </div>
                {pn.note && <div style={{ color: 'var(--text-secondary)' }}>{pn.note}</div>}
              </div>
            ))}
          </div>
        </Disclosure>
      )}
    </div>
  );
};
