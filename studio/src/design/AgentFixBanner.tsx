import React from 'react';
import type { AgentFixMetadata } from '../shared/types.ts';
import { MiseMascot } from './MiseMascot.tsx';

export interface AgentFixBannerProps {
  status?: string;
  agentFix?: AgentFixMetadata;
  isAgentDelivery?: boolean;
  onApprove: () => void;
  onApproveAndArchive?: () => void;
  onReopen: () => void;
  onCompareCapture?: (verificationCapture: string) => void;
  approveLabel?: string;
  approveOnlyLabel?: string;
  approveArchiveLabel?: string;
  compact?: boolean;
}

/**
 * High-signal Human Quality Gate banner shown inside Core workspaces whenever an item
 * is in `re-review` or carries `agent_fix` metadata from MCP `review_mark_addressed`.
 */
export const AgentFixBanner: React.FC<AgentFixBannerProps> = ({
  status,
  agentFix,
  isAgentDelivery = false,
  onApprove,
  onApproveAndArchive,
  onReopen,
  onCompareCapture,
  approveLabel = 'Approve',
  approveOnlyLabel = 'Approve',
  approveArchiveLabel = 'Approve & Archive',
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
        background: 'var(--accent-cyan-soft)',
        border: '1px solid var(--accent-cyan-border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          {!compact && <MiseMascot mood="inspect" size={24} />}
          {isAgentDelivery && (
            <span className="pill pill-re-review" title="Logged proactively by coding agent via MCP">
              Agent delivery
            </span>
          )}
          <span className="pill pill-re-review">
            Ready to verify
          </span>
          {addressedLabel && (
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
              addressed {addressedLabel}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {agentFix?.verification_capture && onCompareCapture && (
            <button
              type="button"
              className="ghost"
              onClick={() => onCompareCapture(agentFix.verification_capture!)}
              style={{
                fontSize: 11.5,
                padding: '4px 8px',
                color: 'var(--accent-cyan)',
                borderColor: 'var(--accent-cyan-border)',
              }}
            >
              Compare Before/After
            </button>
          )}
          <button
            type="button"
            className="ghost"
            onClick={onReopen}
            style={{ fontSize: 11.5, padding: '4px 8px', color: 'var(--accent-text)' }}
          >
            Re-open
          </button>
          {onApproveAndArchive ? (
            <>
              <button
                type="button"
                onClick={onApprove}
                style={{ fontSize: 11.5, padding: '4px 8px' }}
              >
                {approveOnlyLabel}
              </button>
              <button
                type="button"
                className="btn-approve"
                onClick={onApproveAndArchive}
                style={{ fontSize: 11.5, padding: '4px 10px' }}
              >
                {approveArchiveLabel}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn-approve"
              onClick={onApprove}
              style={{ fontSize: 11.5, padding: '4px 10px' }}
            >
              {approveLabel}
            </button>
          )}
        </div>
      </div>

      {agentFix?.summary ? (
        <div style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.45 }}>
          <strong style={{ color: 'var(--accent-cyan)', fontSize: 11.5 }}>
            {isAgentDelivery ? 'Delivery summary: ' : 'Agent fix: '}
          </strong>
          {agentFix.summary}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          File updated on disk — check the updated asset before approving.
        </div>
      )}

      {agentFix?.verify_hint && (
        <div
          data-testid="agent-fix-verify-hint"
          style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}
        >
          <strong style={{ color: 'var(--text-primary)', fontSize: 11 }}>Verify: </strong>
          {agentFix.verify_hint}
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
