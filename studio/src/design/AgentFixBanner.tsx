import React from 'react';
import type { AgentFixMetadata } from '../shared/types.ts';

export interface AgentFixBannerProps {
  status?: string;
  agentFix?: AgentFixMetadata;
  onApprove: () => void;
  onReopen: () => void;
  onCompareCapture?: (verificationCapture: string) => void;
  approveLabel?: string;
  compact?: boolean;
}

/**
 * High-signal Human Quality Gate banner shown inside Core workspaces whenever an item
 * is in `re-review` or carries `agent_fix` metadata from MCP `review_mark_addressed`.
 */
export const AgentFixBanner: React.FC<AgentFixBannerProps> = ({
  status,
  agentFix,
  onApprove,
  onReopen,
  onCompareCapture,
  approveLabel = 'Approve ✓',
  compact = false,
}) => {
  const isReReview = status === 're-review' || Boolean(agentFix?.summary);
  if (!isReReview) return null;

  const addressedLabel = agentFix?.addressed_at
    ? new Date(agentFix.addressed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <div
      data-testid="agent-fix-banner"
      style={{
        padding: compact ? '8px 10px' : '10px 12px',
        borderRadius: 'var(--radius-md)',
        background: 'rgba(88, 209, 235, 0.08)',
        border: '1px solid rgba(88, 209, 235, 0.42)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            className="pill"
            style={{
              background: 'rgba(88, 209, 235, 0.2)',
              color: 'var(--accent-cyan)',
              borderColor: 'rgba(88, 209, 235, 0.45)',
              fontWeight: 700,
              fontSize: 10,
            }}
          >
            READY FOR RE-VERIFY
          </span>
          {addressedLabel && (
            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
              addressed {addressedLabel}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {agentFix?.verification_capture && onCompareCapture && (
            <button
              type="button"
              className="ghost"
              onClick={() => onCompareCapture(agentFix.verification_capture!)}
              style={{
                fontSize: 11,
                padding: '3px 8px',
                color: 'var(--accent-cyan)',
                borderColor: 'rgba(88, 209, 235, 0.35)',
              }}
            >
              Compare Before/After
            </button>
          )}
          <button
            type="button"
            className="ghost"
            onClick={onReopen}
            style={{ fontSize: 11, padding: '3px 8px', color: 'var(--status-edit)' }}
          >
            Re-open
          </button>
          <button
            type="button"
            className="primary"
            onClick={onApprove}
            style={{
              fontSize: 11,
              padding: '3px 9px',
              background: 'var(--status-approved)',
              borderColor: 'var(--status-approved)',
              color: '#0b0d10',
            }}
          >
            {approveLabel}
          </button>
        </div>
      </div>

      {agentFix?.summary ? (
        <div style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.45 }}>
          <strong style={{ color: 'var(--accent-cyan)', fontSize: 11 }}>Agent Fix: </strong>
          {agentFix.summary}
        </div>
      ) : (
        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
          File changed on disk (SHA-256 mismatch) — verify the updated asset before approving.
        </div>
      )}

      {agentFix?.verification_capture && (
        <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
          Verification capture: {agentFix.verification_capture}
        </div>
      )}
    </div>
  );
};
