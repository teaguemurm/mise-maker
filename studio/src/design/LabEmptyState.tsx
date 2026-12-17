import React, { useState } from 'react';
import { copyPromptText, type SetupPromptAction } from '../shared/labSetupPrompts.ts';
import { MiseMascot } from './MiseMascot.tsx';

export interface LabEmptyStateProps {
  title: string;
  description: string;
  expectedPath: string;
  contractDoc?: string | null;
  hint?: string;
  wiringPrompt: string;
  promptActions?: SetupPromptAction[];
  isCore?: boolean;
  extraContent?: React.ReactNode;
  onRetry?: () => void;
  onOpenTuning: () => void;
  onOpenSettings: () => void;
}

export const LabEmptyState: React.FC<LabEmptyStateProps> = ({
  title,
  description,
  expectedPath,
  contractDoc,
  hint,
  wiringPrompt,
  promptActions,
  isCore = false,
  extraContent,
  onRetry,
  onOpenTuning,
  onOpenSettings,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const actions: SetupPromptAction[] =
    promptActions && promptActions.length > 0
      ? promptActions
      : [{ id: 'default', label: 'Copy setup prompt', prompt: wiringPrompt, primary: true }];

  const handleCopyPrompt = async (id: string, text: string) => {
    await copyPromptText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
  };

  return (
    <div
      style={{
        height: '100%',
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        style={{
          maxWidth: 560,
          width: '100%',
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
          padding: '20px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          boxShadow: 'var(--shadow-card)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <MiseMascot mood="inspect" size={46} title="Mise inspecting unwired lab" />
            <strong style={{ fontSize: 15 }}>{title}</strong>
          </div>
          <span className="pill pill-unreviewed" style={{ flexShrink: 0 }}>
            {isCore ? 'Core Workspace' : 'Optional Lab'}
          </span>
        </div>

        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          {description}
        </p>

        <div
          style={{
            padding: '9px 11px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-subtle)',
            fontSize: 11.5,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div style={{ color: 'var(--text-muted)' }}>
            Expected files: <span className="mono" style={{ color: 'var(--text-primary)' }}>{expectedPath}</span>
          </div>
          {contractDoc && (
            <div style={{ color: 'var(--text-muted)' }}>
              Agent contract: <span className="mono" style={{ color: 'var(--text-secondary)' }}>{contractDoc}</span>
            </div>
          )}
          {hint && (
            <div style={{ color: 'var(--status-edit)', fontSize: 11 }}>
              Detail: {hint}
            </div>
          )}
        </div>

        {extraContent}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
          {actions.map((act, idx) => (
            <button
              key={act.id}
              type="button"
              className={act.primary === true || (act.primary !== false && idx === 0) ? 'primary' : ''}
              onClick={() => void handleCopyPrompt(act.id, act.prompt)}
            >
              {copiedId === act.id ? 'Prompt copied' : act.label}
            </button>
          ))}
          {onRetry && (
            <button type="button" data-testid="lab-empty-retry-btn" onClick={onRetry}>
              Retry
            </button>
          )}
          <button type="button" onClick={onOpenTuning}>
            Open Tuning Tab
          </button>
          {!isCore && (
            <button type="button" className="ghost" onClick={onOpenSettings}>
              Hide in Settings
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
