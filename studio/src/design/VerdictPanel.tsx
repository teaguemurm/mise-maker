import React from 'react';
import type { AgentFixMetadata, AssetModality, PreviousNote, ReviewStatus } from '../shared/types.ts';
import { AgentFixBanner } from './AgentFixBanner.tsx';
import { Disclosure } from './Disclosure.tsx';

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
  previousNotes?: PreviousNote[];
  agentFix?: AgentFixMetadata;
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
  previousNotes = [],
  agentFix,
  onChange,
  extra,
}) => {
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: 14 }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong
            title={title}
            style={{
              fontSize: 13,
              lineHeight: 1.35,
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </strong>
          <span className={`pill pill-${status}`} style={{ flexShrink: 0 }}>{status}</span>
        </div>
        {subtitle && (
          <div
            title={subtitle}
            style={{
              color: 'var(--text-muted)',
              fontSize: 11,
              marginTop: 3,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {subtitle}
          </div>
        )}
      </div>

      <AgentFixBanner
        status={status}
        agentFix={agentFix}
        compact
        onApprove={() => onChange({ status: 'approved' })}
        onReopen={() => onChange({ status: 'edit' })}
      />

      {/* Verdict Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        {(
          [
            ['approved', 'Approve', 'A', 'var(--status-approved)'],
            ['edit', 'Edit', 'E', 'var(--status-edit)'],
            ['redo', 'Replace', 'R', 'var(--status-redo)'],
            ['deferred', 'Later', 'D', 'var(--status-deferred)'],
          ] as const
        ).map(([val, label, key, color]) => (
          <button
            key={val}
            onClick={() => onChange({ status: val })}
            style={{
              justifyContent: 'space-between',
              borderColor: status === val ? color : 'var(--border-subtle)',
              background: status === val ? 'var(--bg-hover)' : 'var(--bg-elevated)',
              color: status === val ? color : 'var(--text-primary)',
              fontWeight: status === val ? 600 : 500,
              padding: '6px 9px',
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
        <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500 }}>
          Notes for Agent
        </span>
        <textarea
          rows={4}
          value={note}
          onChange={(e) => onChange({ note: e.target.value })}
          placeholder="Describe what to change or how it should feel. Auto-saved to your Review Queue."
          style={{ resize: 'vertical', lineHeight: 1.45 }}
        />
      </label>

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
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                  <span className={`pill pill-${pn.status}`}>{pn.status}</span>
                  <span className="mono" style={{ color: 'var(--text-muted)' }}>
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
