import React, { useEffect } from 'react';
import { formatProviderLabel, useVoiceDictation } from './useVoiceDictation.ts';

export interface VoiceInputButtonProps {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  compact?: boolean;
  testId?: string;
  /** Optional input/textarea ref; binds Alt+M while focused and refocuses after dictation lands. */
  targetRef?: React.RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

const MicIcon: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="5.5" y="1.75" width="5" height="8" rx="2.5" />
    <path d="M3 7.5a5 5 0 0 0 10 0" />
    <path d="M8 12.5v2" />
    <path d="M5.75 14.5h4.5" />
  </svg>
);

/**
 * Reusable inline voice dictation trigger for feedback inputs.
 * - Idle: neutral ghost button (`Alt+M` when paired input is focused).
 * - Recording: Signal Red stop button + live elapsed clock.
 * - Transcribing: neutral disabled status pill.
 */
export const VoiceInputButton: React.FC<VoiceInputButtonProps> = ({
  onTranscript,
  disabled = false,
  compact = false,
  testId,
  targetRef,
}) => {
  const voice = useVoiceDictation({
    onTranscript: (spoken) => {
      onTranscript(spoken);
      const el = targetRef?.current;
      if (el) {
        window.requestAnimationFrame(() => {
          el.focus();
          try {
            const end = el.value.length;
            el.setSelectionRange(end, end);
          } catch {
            // ignore non-selectable inputs
          }
        });
      }
    },
  });

  // Bind Alt+M while the paired input/textarea is focused
  useEffect(() => {
    const el = targetRef?.current;
    if (!el) return;
    const onKeyDown: EventListener = (evt) => {
      const e = evt as KeyboardEvent;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        e.stopPropagation();
        if (!disabled) voice.toggle();
      }
    };
    el.addEventListener('keydown', onKeyDown);
    return () => el.removeEventListener('keydown', onKeyDown);
  }, [targetRef, disabled, voice]);

  // Auto-dismiss transient error after 6 seconds
  useEffect(() => {
    if (!voice.error) return;
    const t = window.setTimeout(() => voice.clearError(), 6000);
    return () => window.clearTimeout(t);
  }, [voice]);

  const isRecording = voice.state === 'recording';
  const isTranscribing = voice.state === 'transcribing';
  const providerName = formatProviderLabel(voice.activeProvider);
  const titleText = voice.error
    ? voice.error
    : isRecording
      ? 'Stop dictation (Alt+M)'
      : isTranscribing
        ? `Transcribing via ${providerName}…`
        : `Dictate note via ${providerName} (Alt+M)`;

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, maxWidth: '100%' }}>
      <button
        type="button"
        data-testid={testId || 'voice-dictate-btn'}
        data-voice-state={voice.state}
        aria-label={isRecording ? 'Stop voice dictation' : 'Dictate note'}
        aria-pressed={isRecording}
        title={titleText}
        disabled={disabled || isTranscribing}
        onClick={(e) => {
          e.stopPropagation();
          voice.toggle();
        }}
        className="ghost"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          padding: compact ? '2px 6px' : '3px 8px',
          height: compact ? 22 : 26,
          fontSize: compact ? 10.5 : 11,
          lineHeight: 1,
          flexShrink: 0,
          border: isRecording
            ? '1px solid var(--status-redo)'
            : '1px solid var(--border-subtle)',
          background: isRecording ? 'rgba(248, 81, 73, 0.14)' : 'transparent',
          color: isRecording
            ? 'var(--status-redo)'
            : isTranscribing
              ? 'var(--text-muted)'
              : 'var(--text-secondary)',
        }}
      >
        {isRecording ? (
          <>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: 'var(--status-redo)',
                flexShrink: 0,
              }}
            />
            <span className="mono" style={{ fontSize: compact ? 10 : 10.5 }}>
              {formatDuration(voice.elapsedSec)}
            </span>
          </>
        ) : isTranscribing ? (
          <span>Transcribing…</span>
        ) : (
          <>
            <MicIcon size={compact ? 11 : 12} />
            {!compact && <span>Dictate</span>}
          </>
        )}
      </button>
      {voice.error && (
        <span
          role="alert"
          data-testid="voice-dictate-error"
          title={voice.error}
          style={{
            fontSize: 10.5,
            color: 'var(--status-redo)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            maxWidth: 240,
          }}
        >
          {voice.error}
        </span>
      )}
    </span>
  );
};
