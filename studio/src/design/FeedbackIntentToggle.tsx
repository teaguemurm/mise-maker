import React from 'react';
import type { FeedbackIntent } from '../shared/types.ts';

export interface FeedbackIntentToggleProps {
  value: FeedbackIntent;
  onChange: (next: FeedbackIntent) => void;
  size?: 'sm' | 'xs';
  disabled?: boolean;
  testIdPrefix?: string;
  stopPropagation?: boolean;
}

const INTENT_OPTIONS: Array<{
  id: FeedbackIntent;
  label: string;
  title: string;
}> = [
  {
    id: 'implement',
    label: 'Implement',
    title: 'Agent should implement this change directly and queue it for your review',
  },
  {
    id: 'discuss',
    label: 'Discuss',
    title: 'Agent should investigate and spar with you on options & tradeoffs first — without editing code yet',
  },
];

export const FeedbackIntentToggle: React.FC<FeedbackIntentToggleProps> = ({
  value,
  onChange,
  size = 'sm',
  disabled = false,
  testIdPrefix,
  stopPropagation = false,
}) => {
  const isXs = size === 'xs';

  return (
    <div
      role="group"
      aria-label="Agent mode"
      data-testid={testIdPrefix}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation();
      }}
      onMouseDown={(e) => {
        if (stopPropagation) e.stopPropagation();
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: 2,
        gap: 2,
        borderRadius: 'var(--radius-sm)',
        background: 'var(--bg-input)',
        border: '1px solid var(--border-subtle)',
        flexShrink: 0,
        opacity: disabled ? 0.6 : 1,
      }}
    >
      {INTENT_OPTIONS.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            title={opt.title}
            data-testid={testIdPrefix ? `${testIdPrefix}-${opt.id}` : undefined}
            onClick={(e) => {
              if (stopPropagation) e.stopPropagation();
              if (!active) onChange(opt.id);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: isXs ? 20 : 24,
              padding: isXs ? '1px 6px' : '2px 8px',
              fontSize: isXs ? 10.5 : 11,
              fontWeight: active ? 600 : 500,
              lineHeight: 1.2,
              borderRadius: 'calc(var(--radius-sm) - 2px)',
              border: active ? '1px solid var(--accent-border)' : '1px solid transparent',
              background: active ? 'var(--accent-soft)' : 'transparent',
              color: active ? 'var(--accent-text)' : 'var(--text-muted)',
              cursor: disabled ? 'not-allowed' : 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
};

export interface FeedbackIntentBadgeProps {
  intent?: FeedbackIntent;
  compact?: boolean;
  testId?: string;
}

export const FeedbackIntentBadge: React.FC<FeedbackIntentBadgeProps> = ({
  intent,
  compact = false,
  testId,
}) => {
  if (intent !== 'discuss') return null;
  return (
    <span
      className="badge-neutral"
      data-testid={testId}
      title="Discuss options & tradeoffs with agent before implementing"
      style={{
        fontSize: compact ? 10 : 11,
        borderColor: 'var(--border-strong)',
        color: 'var(--text-secondary)',
        whiteSpace: 'nowrap',
      }}
    >
      Discuss first
    </span>
  );
};
