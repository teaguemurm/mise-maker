import React, { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeSse } from './sseHub.ts';

export interface ExternalFileGuardState {
  hasConflict: boolean;
  syncedMessage: string | null;
  reloadFromDisk: () => void;
  keepLocalEdits: () => void;
}

export function useExternalFileGuard(opts: {
  fileRel: string | null | undefined;
  isDirty: boolean;
  onReload: () => void | Promise<void>;
}): ExternalFileGuardState {
  const { fileRel, isDirty, onReload } = opts;
  const [hasConflict, setHasConflict] = useState(false);
  const [syncedMessage, setSyncedMessage] = useState<string | null>(null);
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;

  useEffect(() => {
    setHasConflict(false);
    setSyncedMessage(null);
  }, [fileRel]);

  useEffect(() => {
    if (!isDirty) setHasConflict(false);
  }, [isDirty]);

  useEffect(() => {
    if (!fileRel) return;
    let active = true;
    const normTarget = fileRel.replace(/\\/g, '/').replace(/^\/+/, '');
    let toastTimer: number | null = null;
    const unsubscribe = subscribeSse('/api/scene/events', (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string; path?: string };
        if (msg.type !== 'external_file_changed' || typeof msg.path !== 'string') return;
        const changedPath = msg.path.replace(/\\/g, '/').replace(/^\/+/, '');
        if (changedPath !== normTarget) return;
        if (isDirtyRef.current) {
          setHasConflict(true);
        } else {
          void Promise.resolve(onReloadRef.current())
            .then(() => {
              if (!active) return;
              setSyncedMessage('Updated from disk');
              if (toastTimer) window.clearTimeout(toastTimer);
              toastTimer = window.setTimeout(() => {
                if (active) setSyncedMessage(null);
              }, 4000);
            })
            .catch(() => {
              // ignore transient reload errors
            });
        }
      } catch {
        // ignore malformed SSE payloads
      }
    });
    return () => {
      active = false;
      if (toastTimer) window.clearTimeout(toastTimer);
      unsubscribe();
    };
  }, [fileRel]);

  const reloadFromDisk = useCallback(() => {
    setHasConflict(false);
    void onReloadRef.current();
  }, []);

  const keepLocalEdits = useCallback(() => {
    setHasConflict(false);
  }, []);

  return { hasConflict, syncedMessage, reloadFromDisk, keepLocalEdits };
}

export const ExternalEditBanner: React.FC<{
  guard: ExternalFileGuardState;
  fileLabel?: string;
}> = ({ guard, fileLabel }) => {
  if (!guard.hasConflict && !guard.syncedMessage) return null;

  if (guard.hasConflict) {
    return (
      <div
        data-testid="external-edit-conflict-banner"
        style={{
          padding: '6px 12px',
          background: 'var(--status-edit-soft)',
          borderBottom: '1px solid var(--status-edit-border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          fontSize: 11.5,
          flexShrink: 0,
        }}
      >
        <span style={{ color: 'var(--text-primary)' }}>
          <strong style={{ color: 'var(--accent-text)' }}>Updated on disk</strong>
          {fileLabel ? ` (${fileLabel})` : ''} — changed externally while you have unsaved edits.
        </span>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="primary"
            data-testid="external-edit-reload-btn"
            onClick={guard.reloadFromDisk}
            style={{ fontSize: 11, padding: '3px 9px' }}
          >
            Reload from Disk
          </button>
          <button
            type="button"
            className="ghost"
            data-testid="external-edit-keep-btn"
            onClick={guard.keepLocalEdits}
            style={{ fontSize: 11, padding: '3px 9px' }}
          >
            Keep My Edits
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="external-edit-synced-toast"
      style={{
        padding: '4px 12px',
        background: 'var(--accent-cyan-soft)',
        borderBottom: '1px solid var(--accent-cyan-border)',
        fontSize: 11,
        color: 'var(--accent-cyan)',
        flexShrink: 0,
      }}
    >
      ↻ {guard.syncedMessage}
      {fileLabel ? ` (${fileLabel})` : ''}
    </div>
  );
};
