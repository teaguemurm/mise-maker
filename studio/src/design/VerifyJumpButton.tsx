import React, { useEffect, useRef, useState } from 'react';
import type { BevyRemoteApi } from './useBevyRemote.ts';
import type { GameProcessApi } from './useGameProcess.ts';
import type { VerifyTarget } from '../shared/types.ts';
import {
  formatVerifyTargetSummary,
  resolveJumpDispatchMethod,
} from '../shared/verifyTarget.ts';

export interface VerifyJumpButtonProps {
  target: VerifyTarget;
  origin: 'agent' | 'capture' | 'pin';
  reviewUid?: string;
  bevyApi?: BevyRemoteApi;
  gameProcApi?: GameProcessApi;
  engine?: string;
  hasPlayCommand?: boolean;
  compact?: boolean;
  onJumped?: () => void;
}

/**
 * Honest one-click verification jump control.
 * - Connected & capable (`jump_to` / matching teleport cap): dispatches `mise/jump_to` immediately.
 * - Offline with `commands.play`: starts game with `MISE_VERIFY_TARGET` (+ web `?mise_jump=`) and jumps on boot.
 * - Connected without `jump_to`: never shows a broken jump button; offers quiet `Update MiseBridge` for Godot.
 */
export const VerifyJumpButton: React.FC<VerifyJumpButtonProps> = ({
  target,
  origin,
  reviewUid,
  bevyApi,
  gameProcApi,
  engine,
  hasPlayCommand = false,
  compact = false,
  onJumped,
}) => {
  const [busy, setBusy] = useState(false);
  const [updatingBridge, setUpdatingBridge] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'err' | 'muted' } | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const showFeedback = (text: string, tone: 'ok' | 'err' | 'muted', ms = 2600) => {
    setFeedback({ text, tone });
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setFeedback(null), ms);
  };

  if (!bevyApi) return null;

  const connected = bevyApi.connected;
  const caps = connected && Array.isArray(bevyApi.snapshot?.capabilities)
    ? bevyApi.snapshot!.capabilities!
    : [];
  const dispatchMethod = connected ? resolveJumpDispatchMethod(target, caps) : null;
  const targetLabel = formatVerifyTargetSummary(target);
  const isGodot =
    engine === 'godot' ||
    Boolean(bevyApi.snapshot?.engine?.toLowerCase().includes('godot'));
  const canLaunch =
    hasPlayCommand ||
    Boolean(gameProcApi?.status.command?.trim()) ||
    gameProcApi?.status.state === 'running';

  const handleJump = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      const autoStart = !connected;
      const res = await bevyApi.verifyJump(target, { autoStart, reviewUid });
      if (res.ok) {
        if (res.launchUrl && typeof window !== 'undefined') {
          window.open(res.launchUrl, '_blank', 'noopener');
        }
        showFeedback(res.mode === 'launched' ? 'Launched & jumping…' : 'Jumped ✓', 'ok', 2800);
        onJumped?.();
      } else if (res.reason === 'missing_capability') {
        showFeedback('Bridge missing jump_to', 'muted', 3200);
      } else {
        showFeedback(res.error || 'Jump failed', 'err', 3200);
      }
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Jump failed', 'err', 3200);
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateGodotBridge = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (updatingBridge) return;
    setUpdatingBridge(true);
    try {
      const resp = await fetch('/api/godot/scaffold-bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overwrite: true, registerAutoload: true }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      showFeedback('MiseBridge updated — restart game', 'ok', 4000);
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Update failed', 'err', 3200);
    } finally {
      setUpdatingBridge(false);
    }
  };

  // Connected but game bridge lacks jump_to / matching teleport capability
  if (connected && !dispatchMethod) {
    if (origin !== 'agent' && !feedback) return null;
    return (
      <span
        data-testid={`verify-jump-unsupported${reviewUid ? `-${reviewUid}` : ''}`}
        onClick={(e) => e.stopPropagation()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          flexWrap: 'wrap',
          fontSize: 11,
          color: 'var(--text-tertiary)',
        }}
      >
        <span>{feedback ? feedback.text : 'Jump not bound in game bridge'}</span>
        {isGodot && (
          <button
            type="button"
            className="ghost"
            data-testid={`verify-jump-update-bridge${reviewUid ? `-${reviewUid}` : ''}`}
            disabled={updatingBridge}
            onClick={(e) => void handleUpdateGodotBridge(e)}
            style={{
              height: compact ? 22 : 24,
              padding: '0 8px',
              fontSize: 11,
              border: '1px solid var(--border-subtle)',
            }}
          >
            {updatingBridge ? 'Updating…' : 'Update MiseBridge'}
          </button>
        )}
      </span>
    );
  }

  // Offline without a configured play command
  if (!connected && !canLaunch) {
    return null;
  }

  const label = busy
    ? connected
      ? 'Jumping…'
      : 'Launching…'
    : connected
      ? 'Jump in Game'
      : 'Play & Jump';

  return (
    <span
      onClick={(e) => e.stopPropagation()}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
    >
      <button
        type="button"
        className={compact ? '' : 'btn-primary'}
        data-testid={`verify-jump-btn${reviewUid ? `-${reviewUid}` : ''}`}
        disabled={busy}
        onClick={(e) => void handleJump(e)}
        title={`${label}: ${targetLabel}`}
        style={{
          height: compact ? 24 : 28,
          padding: compact ? '0 8px' : '0 10px',
          fontSize: compact ? 11 : 12,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          border: compact ? '1px solid var(--accent-border)' : undefined,
          background: compact ? 'var(--accent-soft)' : undefined,
          color: compact ? 'var(--accent-text)' : undefined,
        }}
      >
        <span aria-hidden="true" style={{ fontSize: 10 }}>
          {connected ? '⤳' : '▶'}
        </span>
        <span>{label}</span>
        {!compact && targetLabel && (
          <span
            className="mono"
            style={{
              fontSize: 10.5,
              opacity: 0.85,
              maxWidth: 180,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            · {targetLabel}
          </span>
        )}
      </button>
      {feedback && (
        <span
          data-testid={`verify-jump-feedback${reviewUid ? `-${reviewUid}` : ''}`}
          style={{
            fontSize: 11,
            color:
              feedback.tone === 'ok'
                ? 'var(--status-approved)'
                : feedback.tone === 'err'
                  ? 'var(--status-redo)'
                  : 'var(--text-tertiary)',
          }}
        >
          {feedback.text}
        </span>
      )}
    </span>
  );
};
