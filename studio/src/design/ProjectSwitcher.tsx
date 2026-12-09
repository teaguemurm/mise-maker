import React, { useEffect, useRef, useState } from 'react';
import type { StudioConfig } from '../shared/types.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface ProjectSwitcherProps {
  config: StudioConfig;
  projectsApi: ProjectsApi;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onOpenNewGame: () => void;
}

function formatGenreShort(raw: string): string {
  return raw
    .split('-')
    .map((w) => (w.toLowerCase() === '2d' || w.toLowerCase() === '3d' ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

function shortenPath(fullPath: string, defaultParentDir: string): string {
  if (defaultParentDir && fullPath.startsWith(defaultParentDir + '/')) {
    return `../${fullPath.slice(defaultParentDir.length + 1)}`;
  }
  const parts = fullPath.split('/').filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return `…/${parts.slice(-2).join('/')}`;
}

export const ProjectSwitcher: React.FC<ProjectSwitcherProps> = ({
  config,
  projectsApi,
  onSwitchProject,
  onOpenNewGame,
}) => {
  const [open, setOpen] = useState(false);
  const [showCustomPath, setShowCustomPath] = useState(false);
  const [customPath, setCustomPath] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const { refresh } = projectsApi;

  useEffect(() => {
    if (!open) return;
    void refresh();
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
  }, [open, refresh]);

  const handleSelect = async (gameDir: string) => {
    setLocalError(null);
    if (gameDir === projectsApi.activeGameDir) {
      setOpen(false);
      return;
    }
    try {
      await onSwitchProject(gameDir);
      setOpen(false);
      setShowCustomPath(false);
      setCustomPath('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customPath.trim();
    if (!trimmed) return;
    await handleSelect(trimmed);
  };

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <button
        className={open ? 'active' : 'ghost'}
        onClick={() => {
          setLocalError(null);
          setOpen((v) => !v);
        }}
        disabled={projectsApi.switching}
        title="Switch game project or start a new game"
        style={{
          padding: '4px 8px',
          fontSize: 14,
          fontWeight: 600,
          color: open ? 'var(--accent)' : 'var(--text-primary)',
          gap: 6,
        }}
      >
        <span>{projectsApi.switching ? 'Switching…' : config.title}</span>
        <span style={{ fontSize: 10, opacity: 0.7 }}>▾</span>
      </button>

      {open && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            width: 310,
            zIndex: 80,
            background: 'var(--bg-panel)',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--shadow-popover)',
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 2px' }}>
            <span style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', fontWeight: 600 }}>
              Game Projects ({projectsApi.projects.length})
            </span>
            <button
              className="ghost"
              onClick={() => void projectsApi.refresh()}
              disabled={projectsApi.loading}
              title="Rescan sibling folders"
              style={{ padding: '2px 6px', fontSize: 11 }}
            >
              ↻
            </button>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              maxHeight: 240,
              overflowY: 'auto',
            }}
          >
            {projectsApi.projects.map((p) => (
              <button
                key={p.gameDir}
                className={p.active ? 'active' : 'ghost'}
                disabled={projectsApi.switching}
                onClick={() => void handleSelect(p.gameDir)}
                style={{
                  width: '100%',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '7px 9px',
                  borderRadius: 'var(--radius-sm)',
                  textAlign: 'left',
                  border: p.active ? '1px solid rgba(240, 136, 62, 0.45)' : '1px solid transparent',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: p.active ? 'var(--accent)' : 'var(--border-strong)',
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: p.active ? 'var(--text-primary)' : 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {p.title}
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      paddingLeft: 12,
                      fontSize: 10.5,
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span>{formatGenreShort(p.genre)}</span>
                    <span>·</span>
                    <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {shortenPath(p.gameDir, projectsApi.defaultParentDir)}
                    </span>
                  </div>
                </div>
                {p.active && (
                  <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 700, flexShrink: 0 }}>
                    ✓
                  </span>
                )}
              </button>
            ))}

            {projectsApi.projects.length === 0 && !projectsApi.loading && (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: '6px 8px' }}>
                No projects discovered yet.
              </div>
            )}
          </div>

          {localError && (
            <div
              style={{
                fontSize: 11,
                color: 'var(--status-redo)',
                background: 'rgba(248, 81, 73, 0.1)',
                border: '1px solid rgba(248, 81, 73, 0.3)',
                borderRadius: 'var(--radius-sm)',
                padding: '6px 8px',
              }}
            >
              {localError}
            </div>
          )}

          {showCustomPath ? (
            <form onSubmit={(e) => void handleOpenCustom(e)} style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4, borderTop: '1px solid var(--border-subtle)' }}>
              <input
                type="text"
                autoFocus
                placeholder="/path/to/game-folder (with studio.config.json)"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                className="mono"
                style={{ width: '100%', fontSize: 11 }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setShowCustomPath(false);
                    setLocalError(null);
                  }}
                  style={{ fontSize: 11, padding: '3px 8px' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!customPath.trim() || projectsApi.switching}
                  style={{ fontSize: 11, padding: '3px 10px' }}
                >
                  Open
                </button>
              </div>
            </form>
          ) : (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingTop: 6,
                borderTop: '1px solid var(--border-subtle)',
              }}
            >
              <button
                className="primary"
                onClick={() => {
                  setOpen(false);
                  onOpenNewGame();
                }}
                style={{ width: '100%', justifyContent: 'center', padding: '7px 10px', fontSize: 12 }}
              >
                + New Game…
              </button>
              <button
                className="ghost"
                onClick={() => setShowCustomPath(true)}
                style={{ width: '100%', justifyContent: 'center', padding: '4px 8px', fontSize: 11 }}
              >
                Open another folder path…
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
