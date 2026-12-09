import React from 'react';
import type { AssetModality, PreviousNote, ReviewStatus } from '../shared/types.ts';

const VISUAL_TIERS = [
  { value: '', label: 'Auto / Agent decides' },
  { value: 'tier1-mflux', label: 'Tier 1: Local mflux + LoRA' },
  { value: 'tier2-colab', label: 'Tier 2: Colab LoRA / Batch' },
  { value: 'tier3-nano-banana', label: 'Tier 3: Nano Banana 3' },
  { value: 'pixelize-cutout', label: 'Refinish: pixelize.py / Cutout' },
  { value: 'pack-spritesheet', label: 'Repack: pack_spritesheet.py' },
];

const MODEL_TIERS = [
  { value: '', label: 'Auto / Agent decides' },
  { value: 'blockbench', label: 'Blockbench MCP Cleanup / UV' },
  { value: 'tier2-trellis', label: 'Tier 2: TRELLIS.2 Image-to-3D' },
  { value: 'tier3-concept', label: 'Tier 3: New Concept -> 3D' },
];

const AUDIO_TIERS = [
  { value: '', label: 'Auto / Agent decides' },
  { value: 'tier1-dsp', label: 'Tier 1: Local ffmpeg DSP / Layer' },
  { value: 'tier2-tangoflux', label: 'Tier 2: Colab TangoFlux Multi-Seed' },
  { value: 'tier2-acestep', label: 'Tier 2: Colab ACE-Step Music Loop' },
  { value: 'tier3-lyria', label: 'Tier 3: Lyria 3.5 Score' },
  { value: 'tier3-tts', label: 'Tier 3: Gemini TTS Vocal' },
];

const TAGS_BY_MODALITY: Record<AssetModality | 'animation' | 'combat' | 'level_entity', string[]> = {
  visual: ['alpha-halo', 'seam-visible', 'palette-drift', 'silhouette', 'crop', 'too-noisy'],
  model: ['uv-stretch', 'scale-off', 'poly-budget', 'pivot-off', 'texture-blur'],
  audio: ['musical-bleed', 'click-onset', 'loop-seam', 'pitch-weird', 'too-long', 'too-quiet'],
  animation: ['foot-jitter', 'timing-slow', 'timing-fast', 'hitbox-offset', 'pose-read'],
  combat: ['windup-short', 'windup-long', 'recovery-punish', 'reach-short', 'stamina-heavy', 'parry-tight'],
  level_entity: ['layout', 'lighting', 'sightline', 'encounter', 'clearance', 'polish'],
};

export interface VerdictPanelProps {
  title: string;
  subtitle?: string;
  modality: AssetModality | 'animation' | 'combat' | 'level_entity';
  status: ReviewStatus;
  tags: string[];
  note: string;
  targetTier?: string;
  showTargetTier?: boolean;
  previousNotes?: PreviousNote[];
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
  modality,
  status,
  tags,
  note,
  targetTier = '',
  showTargetTier = true,
  previousNotes = [],
  onChange,
  extra,
}) => {
  const tierOptions =
    modality === 'audio' ? AUDIO_TIERS : modality === 'model' ? MODEL_TIERS : VISUAL_TIERS;
  const tagChoices = TAGS_BY_MODALITY[modality] || TAGS_BY_MODALITY.visual;

  const toggleTag = (tag: string) => {
    const next = tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
    onChange({ tags: next });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12 }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong style={{ fontSize: 13, overflowWrap: 'anywhere', lineHeight: 1.3 }}>{title}</strong>
          <span className={`pill pill-${status}`}>{status}</span>
        </div>
        {subtitle && (
          <div className="mono" style={{ color: 'var(--text-muted)', fontSize: 11, marginTop: 2 }}>
            {subtitle}
          </div>
        )}
      </div>

      {/* Verdict Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        {(
          [
            ['approved', 'Approve', 'A', 'var(--status-approved)'],
            ['edit', 'Edit', 'E', 'var(--status-edit)'],
            ['redo', 'Redo', 'R', 'var(--status-redo)'],
            ['deferred', 'Defer', 'D', 'var(--status-deferred)'],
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
              fontWeight: status === val ? 700 : 500,
            }}
          >
            <span>{label}</span>
            <span className="kbd">{key}</span>
          </button>
        ))}
      </div>

      {/* Modality-Filtered Target Tier */}
      {showTargetTier && (modality === 'visual' || modality === 'audio' || modality === 'model') && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
            Target Pipeline Tier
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
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase', marginBottom: 5 }}>
          Quick Tags
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {tagChoices.map((tag) => {
            const active = tags.includes(tag);
            return (
              <button
                key={tag}
                onClick={() => toggleTag(tag)}
                className={active ? 'active' : ''}
                style={{ padding: '2px 7px', fontSize: 11 }}
              >
                {tag}
              </button>
            );
          })}
        </div>
      </div>

      {/* Feedback for Agent */}
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
          Feedback for Agent (auto-saved to ledger)
        </span>
        <textarea
          rows={4}
          value={note}
          onChange={(e) => onChange({ note: e.target.value })}
          placeholder="Describe what feels wrong or what to improve. The agent translates this into positive prompts / DSP / RON changes."
          style={{ resize: 'vertical', lineHeight: 1.4 }}
        />
      </label>

      {extra}

      {/* Previous Notes History */}
      {previousNotes.length > 0 && (
        <details style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
          <summary style={{ cursor: 'pointer', color: 'var(--accent-cyan)', fontSize: 12 }}>
            Previous Review History ({previousNotes.length})
          </summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
            {previousNotes.map((pn, i) => (
              <div
                key={i}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  padding: 7,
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
        </details>
      )}
    </div>
  );
};
