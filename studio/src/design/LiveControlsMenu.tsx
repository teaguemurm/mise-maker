import React, { useEffect, useRef, useState } from 'react';
import type { BevyRemoteApi } from './useBevyRemote.ts';
import type { LiveControlCapability } from '../shared/types.ts';

export interface LiveControlsMenuProps {
  bevyApi: BevyRemoteApi;
  isGameRunning: boolean;
  busy?: boolean;
  onPlay: () => void;
}

export const LiveControlsMenu: React.FC<LiveControlsMenuProps> = ({
  bevyApi,
  isGameRunning,
}) => {
  const [open, setOpen] = useState(false);
  const [flashMsg, setFlashMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const flashTimer = useRef<number | null>(null);

  const debugState = bevyApi.snapshot?.debug;
  const isPaused = Boolean(debugState?.paused);
  const anyOverrideOn = Boolean(debugState?.paused || debugState?.god_mode || debugState?.show_gizmos);
  const caps = new Set<LiveControlCapability>(
    bevyApi.connected && Array.isArray(bevyApi.snapshot?.capabilities)
      ? bevyApi.snapshot.capabilities
      : []
  );
  const hasCap = (c: LiveControlCapability) => caps.has(c);

  const hasGridControls =
    hasCap('pause') ||
    hasCap('step_frame') ||
    hasCap('debug_overlays') ||
    hasCap('god_mode') ||
    hasCap('refill_vitals') ||
    hasCap('respawn_enemies');
  const hasFooterControls = hasCap('follow_player') || hasCap('reload_data');
  const hasJumpCap = hasCap('jump_to');
  const checkpoints = Array.isArray(bevyApi.snapshot?.checkpoints)
    ? bevyApi.snapshot!.checkpoints!
    : [];
  const hasAnyControl = hasGridControls || hasFooterControls || hasJumpCap;

  useEffect(() => {
    if (!hasAnyControl && open) setOpen(false);
  }, [hasAnyControl, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    };
  }, []);

  if (!bevyApi.connected || !hasAnyControl) {
    return null;
  }

  const showFlash = (text: string, isError = false) => {
    setFlashMsg({ text, isError });
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashMsg(null), 1800);
  };

  const dotColor = anyOverrideOn
    ? 'var(--accent)'
    : isGameRunning || bevyApi.connected
      ? 'var(--status-approved)'
      : undefined;

  const runCmd = async (label: string, fn: () => Promise<boolean | { connected: boolean; error?: string }>) => {
    try {
      const res = await fn();
      if (res === false) {
        showFlash('Command not supported', true);
        return;
      }
      if (typeof res === 'object' && res !== null && res.error) {
        showFlash(res.error, true);
        return;
      }
      showFlash(label);
    } catch (err) {
      showFlash(err instanceof Error ? err.message : 'Live command failed', true);
    }
  };

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        data-testid="topbar-live-controls-btn"
        className={open || anyOverrideOn ? 'active' : 'ghost'}
        onClick={() => setOpen((v) => !v)}
        title={`Live runtime controls (${bevyApi.snapshot?.engine || 'live bridge'})`}
        style={{
          padding: '5px 9px',
          fontSize: 12,
          gap: 6,
          border: `1px solid ${open || anyOverrideOn ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
        }}
      >
        {dotColor && (
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: dotColor,
              display: 'inline-block',
              flexShrink: 0,
            }}
          />
        )}
        <span>Live Controls</span>
        {isPaused && (
          <span className="pill pill-edit" style={{ fontSize: 9.5, padding: '0 5px' }}>
            Paused
          </span>
        )}
        <span style={{ fontSize: 9, opacity: 0.65 }}>▾</span>
      </button>

      {open && (
        <div
          data-testid="live-controls-popover"
          role="dialog"
          aria-label="Live Game Controls"
          className="popover-surface"
          data-align="right"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            width: 272,
            zIndex: 75,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <strong style={{ fontSize: 12.5 }}>Live Controls</strong>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                {`Connected (${bevyApi.snapshot?.engine || 'live bridge'})`}
              </span>
            </div>
          </div>

          {(bevyApi.snapshot?.level_id || bevyApi.snapshot?.player) && (
            <div
              className="mono"
              style={{
                fontSize: 11,
                color: 'var(--text-secondary)',
                background: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                padding: '6px 8px',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              {bevyApi.snapshot?.level_id && <span>Scene: {bevyApi.snapshot.level_id}</span>}
              {bevyApi.snapshot?.player &&
                typeof bevyApi.snapshot.player.x === 'number' &&
                typeof bevyApi.snapshot.player.y === 'number' && (
                  <span style={{ color: 'var(--text-primary)' }}>
                    Pos ({bevyApi.snapshot.player.x.toFixed(1)}, {bevyApi.snapshot.player.y.toFixed(1)})
                  </span>
                )}
            </div>
          )}

          {hasGridControls && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {hasCap('pause') && (
                <button
                  type="button"
                  data-testid="live-ctrl-pause"
                  className={isPaused ? 'active' : ''}
                  onClick={() =>
                    void runCmd(isPaused ? 'Resumed' : 'Paused', () => bevyApi.setDebug({ paused: !isPaused }))
                  }
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  {isPaused ? '▶ Resume' : '⏸ Pause'}
                </button>
              )}
              {hasCap('step_frame') && (
                <button
                  type="button"
                  data-testid="live-ctrl-step"
                  onClick={() => void runCmd('Stepped +1f', () => bevyApi.stepFrame(1))}
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  Step +1f
                </button>
              )}
              {hasCap('debug_overlays') && (
                <button
                  type="button"
                  data-testid="live-ctrl-gizmos"
                  className={debugState?.show_gizmos ? 'active' : ''}
                  onClick={() =>
                    void runCmd(
                      debugState?.show_gizmos ? 'Debug overlays off' : 'Debug overlays on',
                      () => bevyApi.setDebug({ show_gizmos: !debugState?.show_gizmos })
                    )
                  }
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  Debug Overlays
                </button>
              )}
              {hasCap('god_mode') && (
                <button
                  type="button"
                  data-testid="live-ctrl-god"
                  className={debugState?.god_mode ? 'active' : ''}
                  onClick={() =>
                    void runCmd(
                      debugState?.god_mode ? 'Invincible off' : 'Invincible on',
                      () => bevyApi.setDebug({ god_mode: !debugState?.god_mode })
                    )
                  }
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  Invincible
                </button>
              )}
              {hasCap('refill_vitals') && (
                <button
                  type="button"
                  data-testid="live-ctrl-refill"
                  onClick={() => void runCmd('Vitals refilled', () => bevyApi.refillVitals())}
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  Refill Health
                </button>
              )}
              {hasCap('respawn_enemies') && (
                <button
                  type="button"
                  data-testid="live-ctrl-respawn"
                  onClick={() => void runCmd('Foes respawned', () => bevyApi.respawnEnemies())}
                  style={{ justifyContent: 'center', fontSize: 11.5 }}
                >
                  Respawn Foes
                </button>
              )}
            </div>
          )}

          {hasFooterControls && (
            <div
              style={{
                display: 'flex',
                gap: 6,
                borderTop: hasGridControls ? '1px solid var(--border-subtle)' : undefined,
                paddingTop: hasGridControls ? 8 : 0,
              }}
            >
              {hasCap('follow_player') && (
                <button
                  type="button"
                  data-testid="live-ctrl-follow"
                  onClick={() =>
                    void runCmd('Following player', () =>
                      bevyApi.callRpc('mise/teleport_camera', { follow_player: true })
                    )
                  }
                  style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
                >
                  Follow Player
                </button>
              )}
              {hasCap('reload_data') && (
                <button
                  type="button"
                  data-testid="live-ctrl-reload"
                  onClick={() => void runCmd('Data reloaded', () => bevyApi.reloadData())}
                  style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
                >
                  ↻ Reload Data
                </button>
              )}
            </div>
          )}

          {hasJumpCap && (
            <div
              data-testid="live-ctrl-jump-section"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                borderTop: hasGridControls || hasFooterControls ? '1px solid var(--border-subtle)' : undefined,
                paddingTop: hasGridControls || hasFooterControls ? 8 : 0,
              }}
            >
              <button
                type="button"
                data-testid="live-ctrl-next-review"
                onClick={() => {
                  void bevyApi
                    .verifyJumpNext({ autoStart: false })
                    .then((res) => {
                      if (!res.ok) {
                        showFlash(
                          res.reason === 'no_jumpable_items'
                            ? 'No jumpable review items'
                            : res.error || 'Jump failed',
                          true
                        );
                        return;
                      }
                      showFlash(
                        res.item?.title ? `Jumped: ${res.item.title}` : 'Jumped to next review'
                      );
                    })
                    .catch((err) => {
                      showFlash(err instanceof Error ? err.message : 'Jump failed', true);
                    });
                }}
                style={{ width: '100%', justifyContent: 'center', fontSize: 11.5 }}
              >
                ⤳ Jump to Next Review Point
              </button>
              {checkpoints.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span
                    style={{
                      fontSize: 10,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: 'var(--text-tertiary)',
                      fontWeight: 600,
                    }}
                  >
                    Checkpoints
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 168, overflowY: 'auto' }}>
                    {checkpoints.map((cp) => (
                      <button
                        key={cp.id}
                        type="button"
                        className="ghost"
                        data-testid={`live-ctrl-checkpoint-${cp.id}`}
                        onClick={() =>
                          void runCmd(`Jumped: ${cp.label}`, async () => {
                            const res = await bevyApi.verifyJump({
                              checkpoint: cp.id,
                              ...(cp.scene ? { scene: cp.scene } : {}),
                              label: cp.label,
                            });
                            return res.ok
                              ? { connected: true }
                              : { connected: true, error: res.error || 'Checkpoint failed' };
                          })
                        }
                        title={cp.description || cp.id}
                        style={{
                          width: '100%',
                          justifyContent: 'space-between',
                          fontSize: 11.5,
                          padding: '4px 7px',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {cp.label}
                        </span>
                        {cp.scene && (
                          <span className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                            {cp.scene}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {flashMsg && (
            <div
              style={{
                fontSize: 11,
                color: flashMsg.isError ? 'var(--status-redo)' : 'var(--status-approved)',
                textAlign: 'center',
              }}
            >
              {flashMsg.text}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
