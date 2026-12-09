import React, { useState } from 'react';

export interface LabEmptyStateProps {
  title: string;
  description: string;
  expectedPath: string;
  hint?: string;
  wiringPrompt: string;
  onOpenTuning: () => void;
  onOpenSettings: () => void;
}

export const LabEmptyState: React.FC<LabEmptyStateProps> = ({
  title,
  description,
  expectedPath,
  hint,
  wiringPrompt,
  onOpenTuning,
  onOpenSettings,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(wiringPrompt);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = wiringPrompt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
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
          maxWidth: 520,
          width: '100%',
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
          padding: '22px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong style={{ fontSize: 15 }}>{title}</strong>
          <span className="pill pill-unreviewed">Specialized Lab</span>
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
            Expected schema files: <span className="mono" style={{ color: 'var(--text-primary)' }}>{expectedPath}</span>
          </div>
          {hint && (
            <div style={{ color: 'var(--status-edit)', fontSize: 11 }}>
              Detail: {hint}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
          <button type="button" className="primary" onClick={() => void handleCopyPrompt()}>
            {copied ? 'Copied Prompt!' : 'Copy Agent Prompt to Wire Lab'}
          </button>
          <button type="button" onClick={onOpenTuning}>
            Open Tuning Tab
          </button>
          <button type="button" className="ghost" onClick={onOpenSettings}>
            Hide in Settings
          </button>
        </div>
      </div>
    </div>
  );
};
