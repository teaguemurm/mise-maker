import React, { useEffect, useRef, useState } from 'react';
import type { BevyRemoteApi } from './useBevyRemote.ts';
import type { LiveControlCapability } from '../shared/types.ts';

export interface LiveControlsMenuProps {
  bevyApi: BevyRemoteApi;
  isGameRunning: boolean;
  busy?: boolean;
  onPlay: () => void;
}

const DEFAULT_CAPABILITIES: LiveControlCapability[] = [
  'pause',
  'step_frame',
  'debug_overlays',
  'god_mode',
  'refill_vitals',
  'respawn_enemies',
  'follow_player',
  'reload_data',
];

export const LiveControlsMenu: React.FC<LiveControlsMenuProps> = ({
  bevyApi,
  isGameRunning,
  busy = false,
  onPlay,
}) => {
  const [open, setOpen] = useState(false);
  const [flashMsg, setFlashMsg] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const flashTimer = useRef<number | null>(null);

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

  const showFlash = (text: string) => {
    setFlashMsg(text);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashMsg(''), 1800);
  };

  const debugState = bevyApi.snapshot?.debug;
  const isPaused = Boolean(debugState?.paused);
  const anyOverrideOn = Boolean(debugState?.paused || debugState?.god_mode || debugState?.show_gizmos);
  const caps = new Set<LiveControlCapability>(
    bevyApi.snapshot?.capabilities && bevyApi.snapshot.capabilities.length > 0
      ? bevyApi.snapshot.capabilities
      : DEFAULT_CAPABILITIES
  );
  const hasCap = (c: LiveControlCapability) => caps.has(c);

  const dotColor = bevyApi.connected
    ? anyOverrideOn
      ? 'var(--accent)'
      : 'var(--status-approved)'
    : isGameRunning
      ? 'var(--status-edit)'
      : undefined;

  const runCmd = async (label: string, fn: () => Promise<unknown>) => {
    await fn();
    showFlash(label);
  };

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        data-testid="topbar-live-controls-btn"
        className={open || anyOverrideOn ? 'active' : 'ghost'}
        onClick={() => setOpen((v) => !v)}
        title={
          bevyApi.connected
            ? `Live runtime controls (${bevyApi.snapshot?.engine || 'live bridge'})`
            : isGameRunning
              ? 'Live runtime controls (waiting for game bridge)'
              : 'Live runtime controls — launch the game to pause, step frames, toggle debug overlays & cheats'
        }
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
        {bevyApi.connected && isPaused && (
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
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            width: 266,
            zIndex: 75,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--shadow-popover)',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 9,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <strong style={{ fontSize: 12.5 }}>Live Controls</strong>
              <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                {bevyApi.connected
                  ? `Connected · ${bevyApi.snapshot?.engine || 'live bridge'}`
                  : isGameRunning
                    ? 'Game running — waiting for live bridge…'
                    : 'Launch the game to use live controls'}
              </span>
            </div>
            {!isGameRunning && !bevyApi.connected && (
              <button
                type="button"
                className="primary"
                disabled={busy}
                data-testid="live-controls-launch-btn"
                onClick={() => {
                  onPlay();
                }}
                style={{ fontSize: 11, padding: '3px 9px', flexShrink: 0 }}
              >
                ▶ Play
              </button>
            )}
          </div>

          {bevyApi.connected && (bevyApi.snapshot?.level_id || bevyApi.snapshot?.player) && (
            <div
              className="mono"
              style={{
                fontSize: 10.5,
                color: 'var(--text-secondary)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                padding: '5px 8px',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 6,
                flexWrap: 'wrap',
              }}
            >
              {bevyApi.snapshot?.level_id && <span>Scene: {bevyApi.snapshot.level_id}</span>}
              {bevyApi.snapshot?.player &&
                typeof bevyApi.snapshot.player.x === 'number' &&
                typeof bevyApi.snapshot.player.y === 'number' && (
                  <span style={{ color: 'var(--accent-cyan)' }}>
                    Pos ({bevyApi.snapshot.player.x.toFixed(1)}, {bevyApi.snapshot.player.y.toFixed(1)})
                  </span>
                )}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {hasCap('pause') && (
              <button
                type="button"
                data-testid="live-ctrl-pause"
                disabled={!bevyApi.connected}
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
                disabled={!bevyApi.connected}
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
                disabled={!bevyApi.connected}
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
                disabled={!bevyApi.connected}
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
                disabled={!bevyApi.connected}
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
                disabled={!bevyApi.connected}
                onClick={() => void runCmd('Foes respawned', () => bevyApi.respawnEnemies())}
                style={{ justifyContent: 'center', fontSize: 11.5 }}
              >
                Respawn Foes
              </button>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              gap: 6,
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: 8,
            }}
          >
            {hasCap('follow_player') && (
              <button
                type="button"
                data-testid="live-ctrl-follow"
                disabled={!bevyApi.connected}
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
                disabled={!bevyApi.connected}
                onClick={() => void runCmd('Data reloaded', () => bevyApi.reloadData())}
                style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
              >
                ↻ Reload Data
              </button>
            )}
          </div>

          {flashMsg && (
            <div style={{ fontSize: 11, color: 'var(--status-approved)', textAlign: 'center' }}>{flashMsg}</div>
          )}
        </div>
      )}
    </div>
  );
};
