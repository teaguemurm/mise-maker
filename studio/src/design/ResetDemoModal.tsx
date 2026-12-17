import React, { useEffect, useState } from 'react';
import type { ProjectSummary, ResetDemoResponse } from '../shared/types.ts';
import { ModalShell } from './ModalShell.tsx';
import { useHotkeys } from './useHotkeys.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface ResetDemoModalProps {
  project: ProjectSummary | null;
  onClose: () => void;
  projectsApi: ProjectsApi;
  onReset: (res: ResetDemoResponse) => void;
}

export const ResetDemoModal: React.FC<ResetDemoModalProps> = ({
  project,
  onClose,
  projectsApi,
  onReset,
}) => {
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!project) return;
    setResetting(false);
    setError(null);
  }, [project]);

  useHotkeys({ Escape: onClose }, Boolean(project));

  if (!project) return null;

  const handleConfirm = async () => {
    setResetting(true);
    setError(null);
    try {
      const res = await projectsApi.resetDemo(project.gameDir);
      onReset(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setResetting(false);
    }
  };

  return (
    <ModalShell onClose={onClose} ariaLabelledBy="reset-demo-title" width={480} zIndex={120}>
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <strong id="reset-demo-title" style={{ fontSize: 15 }}>
            Reset Bundled Demo Microgame
          </strong>
          <button className="ghost" onClick={onClose} disabled={resetting} style={{ padding: '4px 8px', fontSize: 12 }}>
            Close <span className="kbd">Esc</span>
          </button>
        </div>

        <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <strong style={{ fontSize: 13.5 }}>{project.title}</strong>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              examples/{project.project}
            </span>
          </div>

          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Restores all tracked files (<span className="mono">data/</span>, <span className="mono">assets/</span>,{' '}
            <span className="mono">docs/review_ledger.json</span>, and game code) back to their pristine defaults and removes untracked test captures or edits inside this demo.
          </p>

          <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            Installed dependencies and build caches (<span className="mono">node_modules/</span>,{' '}
            <span className="mono">bin/</span>, <span className="mono">obj/</span>, <span className="mono">target/</span>) are preserved so relaunching stays instant.
          </p>

          {error && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--status-redo-soft)',
                border: '1px solid var(--status-redo-border)',
                color: 'var(--status-redo)',
                fontSize: 12,
              }}
            >
              {error}
            </div>
          )}
        </div>

        <div
          style={{
            padding: '12px 18px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
            background: 'var(--bg-elevated)',
          }}
        >
          <button type="button" className="ghost" disabled={resetting} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={resetting}
            onClick={() => void handleConfirm()}
            style={{
              background: 'var(--accent)',
              color: 'var(--accent-ink)',
              fontWeight: 600,
            }}
          >
            {resetting ? 'Resetting…' : '↺ Reset Demo to Default'}
          </button>
        </div>
    </ModalShell>
  );
};
