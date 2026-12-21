import React, { useRef } from 'react';
import type { AgentFixMetadata, ReviewReply } from '../shared/types.ts';
import { appendTranscript } from './useVoiceDictation.ts';
import { VoiceInputButton } from './VoiceInputButton.tsx';

function formatReplyRelativeTime(iso: string): string {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay}d ago`;
}

export interface ReviewReplyThreadProps {
  previousAgentFixes?: AgentFixMetadata[];
  replies?: ReviewReply[];
  showPreviousFixes?: boolean;
  approvedMode?: boolean;
  compact?: boolean;
  renderCaptureThumb?: (rel: string) => React.ReactNode;
  onDeleteReply?: (reply: ReviewReply) => void;
  deletingReplyId?: string | null;
  itemIdForTestId?: string;
}

/**
 * Shared thread renderer for `previous_agent_fixes[]` (cyan left rule, agent context)
 * and `replies[]` (canary left rule, human follow-up comments with delete button).
 */
export const ReviewReplyThread: React.FC<ReviewReplyThreadProps> = ({
  previousAgentFixes,
  replies,
  showPreviousFixes = true,
  approvedMode = false,
  compact = false,
  renderCaptureThumb,
  onDeleteReply,
  deletingReplyId = null,
  itemIdForTestId,
}) => {
  const hasPrev = Boolean(showPreviousFixes && previousAgentFixes && previousAgentFixes.length > 0);
  const hasReplies = Boolean(replies && replies.length > 0);
  if (!hasPrev && !hasReplies) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 4 : 6 }}>
      {hasPrev &&
        previousAgentFixes!.map((fx, idx) => (
          <div
            key={`${fx.addressed_at}-${idx}`}
            data-testid={
              itemIdForTestId ? `review-note-prev-fix-${itemIdForTestId}-${idx}` : undefined
            }
            style={{
              padding: compact ? '5px 8px' : '7px 10px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
              borderLeft: '2px solid var(--accent-cyan-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: compact ? 3 : 5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
                {approvedMode ? 'Agent implementation' : 'Previous agent reply'}
              </span>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                {fx.commit ? `${fx.commit.shortSha} · ` : ''}
                {formatReplyRelativeTime(fx.addressed_at)}
              </span>
            </div>
            <div style={{ fontSize: compact ? 11.5 : 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              {fx.summary}
            </div>
            {fx.verify_hint && (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', lineHeight: 1.4 }}>
                <strong style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Verify: </strong>
                {fx.verify_hint}
              </div>
            )}
            {fx.verification_capture && renderCaptureThumb && renderCaptureThumb(fx.verification_capture)}
          </div>
        ))}

      {hasReplies &&
        replies!.map((rep) => {
          const isDeleting = deletingReplyId === rep.id;
          const timeLabel = formatReplyRelativeTime(rep.at);
          return (
            <div
              key={rep.id}
              data-testid={`review-reply-item-${rep.id}`}
              style={{
                padding: compact ? '5px 8px' : '7px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderLeft:
                  rep.author === 'agent'
                    ? '2px solid var(--accent-cyan-border)'
                    : '2px solid var(--accent-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: compact ? 2 : 3,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: rep.author === 'agent' ? 'var(--accent-cyan)' : 'var(--accent-text)',
                  }}
                >
                  {rep.author === 'agent' ? 'Agent note' : compact ? 'Your comment' : 'Follow-up note'}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  {timeLabel && (
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {timeLabel}
                    </span>
                  )}
                  {onDeleteReply && (
                    <button
                      type="button"
                      className="ghost"
                      aria-label="Delete comment"
                      title="Delete comment"
                      data-testid={`review-reply-delete-${rep.id}`}
                      disabled={isDeleting}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteReply(rep);
                      }}
                      style={{
                        minWidth: 20,
                        minHeight: 20,
                        height: 20,
                        width: 20,
                        padding: 0,
                        fontSize: 13,
                        lineHeight: 1,
                        color: 'var(--text-muted)',
                        borderRadius: 'var(--radius-xs)',
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
              <div
                style={{
                  fontSize: compact ? 11.5 : 12,
                  color: 'var(--text-secondary)',
                  lineHeight: 1.45,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {rep.text}
              </div>
            </div>
          );
        })}
    </div>
  );
};

export interface ReviewInlineReplyComposerProps {
  mode: 'reverify' | 'agent' | 'resolved';
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  onSendBackWithoutNote?: () => void;
  busy?: boolean;
  inputTestId?: string;
  submitTestId?: string;
  bareSendBackTestId?: string;
}

/**
 * Unified inline reply/comment composer used on Home, Review & Notes, and Review Queue Drawer.
 * - `reverify`: primary "Reply & Send Back" + quiet left-aligned "Send back without note".
 * - `agent`: primary "Add comment" (keeps item's open/edit/redo status unchanged).
 * - `resolved`: primary "Reply & Re-open".
 */
export const ReviewInlineReplyComposer: React.FC<ReviewInlineReplyComposerProps> = ({
  mode,
  value,
  onChange,
  onSubmit,
  onCancel,
  onSendBackWithoutNote,
  busy = false,
  inputTestId,
  submitTestId,
  bareSendBackTestId,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const submitLabel =
    mode === 'agent'
      ? 'Add comment'
      : mode === 'resolved'
        ? 'Reply & Re-open'
        : 'Reply & Send Back';
  const placeholder =
    mode === 'agent'
      ? 'Add follow-up context or steering for your coding agent…'
      : mode === 'resolved'
        ? 'Explain what to revisit (re-opens this item for the agent)…'
        : 'Explain what still needs adjustment (moves this item back to Agent Review with your note)…';

  return (
    <div
      style={{
        padding: '8px 10px',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--bg-panel)',
        border: '1px solid var(--border-strong)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <textarea
        ref={textareaRef}
        rows={2}
        autoFocus
        data-testid={inputTestId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            if (value.trim() && !busy) onSubmit();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          }
        }}
        placeholder={placeholder}
        style={{ width: '100%', fontSize: 12, resize: 'vertical' }}
      />
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
        }}
      >
        <div>
          {mode === 'reverify' && onSendBackWithoutNote ? (
            <button
              type="button"
              className="ghost"
              data-testid={bareSendBackTestId}
              disabled={busy}
              onClick={onSendBackWithoutNote}
              title="Move back to Agent Review without adding a follow-up note"
              style={{ fontSize: 11.5, padding: '3px 7px', color: 'var(--text-tertiary)' }}
            >
              Send back without note
            </button>
          ) : mode === 'agent' ? (
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              ⌘↵ to add comment
            </span>
          ) : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <VoiceInputButton
            compact
            testId="reply-voice-btn"
            targetRef={textareaRef}
            disabled={busy}
            onTranscript={(spoken) => onChange(appendTranscript(value, spoken))}
          />
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={onCancel}
            style={{ fontSize: 11.5, padding: '3px 8px' }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            data-testid={submitTestId}
            disabled={!value.trim() || busy}
            onClick={onSubmit}
            style={{ fontSize: 11.5, padding: '3px 9px' }}
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
