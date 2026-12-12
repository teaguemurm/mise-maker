import React, { useEffect, useState } from 'react';
import type { ProjectSummary, RemoveProjectResponse } from '../shared/types.ts';
import { ModalShell } from './ModalShell.tsx';
import { useHotkeys } from './useHotkeys.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface RemoveProjectModalProps {
  project: ProjectSummary | null;
  onClose: () => void;
  projectsApi: ProjectsApi;
  onRemoved: (res: RemoveProjectResponse) => void;
}

export const RemoveProjectModal: React.FC<RemoveProjectModalProps> = ({
  project,
  onClose,
  projectsApi,
  onRemoved,
}) => {
  const [deleteStudioConfig, setDeleteStudioConfig] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!project) return;
    setDeleteStudioConfig(false);
    setRemoving(false);
    setError(null);
  }, [project]);

  useHotkeys({ Escape: onClose }, Boolean(project));

  if (!project) return null;

  const handleConfirm = async () => {
    setRemoving(true);
    setError(null);
    try {
      const res = await projectsApi.removeProject({
        gameDir: project.gameDir,
        deleteStudioConfig,
      });
      onRemoved(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <ModalShell onClose={onClose} ariaLabelledBy="remove-project-title" width={480} zIndex={120}>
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
          <strong id="remove-project-title" style={{ fontSize: 15 }}>
            Remove Project from Console
          </strong>
          <button className="ghost" onClick={onClose} disabled={removing} style={{ padding: '4px 8px', fontSize: 12 }}>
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
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', wordBreak: 'break-all' }}>
              {project.gameDir}
            </span>
          </div>

          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Removes this project from Mise Maker&apos;s project switcher and recent list. None of your
            game code, assets, data, or docs are deleted—you can re-attach the folder anytime.
          </p>

          {project.active && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--accent-soft)',
                border: '1px solid var(--accent-border)',
                color: 'var(--accent)',
                fontSize: 11.5,
              }}
            >
              This project is currently active. Removing it will stop any running play session and return to the
              Welcome Launcher.
            </div>
          )}

          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '9px 10px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              fontSize: 12,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={deleteStudioConfig}
              onChange={(e) => setDeleteStudioConfig(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span>
              Also delete <span className="mono">studio.config.json</span> from disk (detaches Console config; keeps
              all game files, assets, and docs intact)
            </span>
          </label>

          {error && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(248, 81, 73, 0.12)',
                border: '1px solid rgba(248, 81, 73, 0.35)',
                color: 'var(--status-redo)',
                fontSize: 12,
              }}
            >
              {error}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
            <button type="button" className="ghost" onClick={onClose} disabled={removing}>
              Cancel
            </button>
            <button
              type="button"
              disabled={removing}
              onClick={() => void handleConfirm()}
              style={{
                background: 'rgba(248, 81, 73, 0.18)',
                border: '1px solid rgba(248, 81, 73, 0.55)',
                color: 'var(--status-redo)',
                fontWeight: 600,
              }}
            >
              {removing ? 'Removing…' : deleteStudioConfig ? 'Remove & Delete Config' : 'Remove Project'}
            </button>
          </div>
        </div>
    </ModalShell>
  );
};
