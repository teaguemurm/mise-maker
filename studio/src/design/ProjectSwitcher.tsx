import React, { useEffect, useRef, useState } from 'react';
import type { NewGameEngine, ProjectSummary, StudioConfig } from '../shared/types.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface ProjectSwitcherProps {
  config: StudioConfig;
  projectsApi: ProjectsApi;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onRequestRemoveProject: (project: ProjectSummary) => void;
  onRequestResetDemo?: (project: ProjectSummary) => void;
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

function formatStrategyShort(strategy?: 'open-source' | 'generated' | 'mixed'): string | null {
  if (strategy === 'open-source') return 'CC0';
  if (strategy === 'generated') return 'Generated';
  if (strategy === 'mixed') return 'Mixed';
  return null;
}

function formatStackShort(stack?: NewGameEngine): string | null {
  if (stack === 'phaser') return 'Phaser';
  if (stack === 'three') return 'Three.js';
  if (stack === 'monogame') return 'MonoGame';
  if (stack === 'bevy') return 'Bevy';
  return null;
}

export const ProjectSwitcher: React.FC<ProjectSwitcherProps> = ({
  config,
  projectsApi,
  onSwitchProject,
  onOpenNewGame,
  onOpenAttachProject,
  onRequestRemoveProject,
  onRequestResetDemo,
}) => {
  const [open, setOpen] = useState(false);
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
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    }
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
              maxHeight: 280,
              overflowY: 'auto',
            }}
          >
            {(() => {
              const userList = projectsApi.projects.filter((p) => !p.isExample);
              const demoList = projectsApi.projects.filter((p) => p.isExample);
              const renderItem = (p: (typeof projectsApi.projects)[number]) => {
                const strat = formatStrategyShort(p.demo?.assetStrategy);
                const stackLabel = formatStackShort(p.demo?.stack);
                return (
                  <div
                    key={p.gameDir}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <button
                      className={p.active ? 'active' : 'ghost'}
                      disabled={projectsApi.switching}
                      onClick={() => void handleSelect(p.gameDir)}
                      style={{
                        flex: 1,
                        minWidth: 0,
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
                              color: 'var(--text-primary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {p.title}
                          </span>
                          {stackLabel && (
                            <span
                              className="mono"
                              style={{
                                fontSize: 9.5,
                                padding: '0 5px',
                                borderRadius: 4,
                                background: 'rgba(88, 209, 235, 0.1)',
                                border: '1px solid rgba(88, 209, 235, 0.28)',
                                color: 'var(--accent-cyan)',
                                flexShrink: 0,
                              }}
                            >
                              {stackLabel}
                            </span>
                          )}
                          {strat && (
                            <span
                              className="mono"
                              style={{
                                fontSize: 9.5,
                                padding: '0 5px',
                                borderRadius: 4,
                                background: 'var(--bg-elevated)',
                                border: '1px solid var(--border-subtle)',
                                color: 'var(--text-secondary)',
                                flexShrink: 0,
                              }}
                            >
                              {strat}
                            </span>
                          )}
                          {p.demoDirty && (
                            <span
                              className="mono"
                              style={{
                                fontSize: 9,
                                padding: '0 4px',
                                borderRadius: 4,
                                background: 'rgba(240, 136, 62, 0.14)',
                                color: 'var(--accent)',
                                flexShrink: 0,
                              }}
                            >
                              Edited
                            </span>
                          )}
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
                            {p.isExample ? `examples/${p.project}` : shortenPath(p.gameDir, projectsApi.defaultParentDir)}
                          </span>
                        </div>
                      </div>
                      {p.active && (
                        <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 700, flexShrink: 0 }}>
                          ✓
                        </span>
                      )}
                    </button>
                    {p.isExample && onRequestResetDemo && (
                      <button
                        type="button"
                        className="ghost"
                        disabled={projectsApi.switching}
                        aria-label={`Reset ${p.title} Demo`}
                        title={`Reset ${p.title} demo back to default…`}
                        onClick={() => {
                          setOpen(false);
                          onRequestResetDemo(p);
                        }}
                        style={{
                          padding: '5px 7px',
                          fontSize: 12,
                          lineHeight: 1,
                          color: p.demoDirty ? 'var(--accent)' : 'var(--text-muted)',
                          flexShrink: 0,
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        ↺
                      </button>
                    )}
                    {!p.isExample && (
                      <button
                        type="button"
                        className="ghost"
                        disabled={projectsApi.switching}
                        aria-label={`Remove ${p.title}`}
                        title={`Remove ${p.title} from Console…`}
                        onClick={() => {
                          setOpen(false);
                          onRequestRemoveProject(p);
                        }}
                        style={{
                          padding: '5px 7px',
                          fontSize: 13,
                          lineHeight: 1,
                          color: 'var(--text-muted)',
                          flexShrink: 0,
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              };

              return (
                <>
                  {userList.map(renderItem)}
                  {demoList.length > 0 && (
                    <>
                      <div
                        style={{
                          fontSize: 10,
                          textTransform: 'uppercase',
                          letterSpacing: '0.05em',
                          color: 'var(--text-muted)',
                          fontWeight: 600,
                          padding: userList.length > 0 ? '8px 4px 2px' : '2px 4px',
                          borderTop: userList.length > 0 ? '1px solid var(--border-subtle)' : 'none',
                          marginTop: userList.length > 0 ? 4 : 0,
                        }}
                      >
                        Bundled Demos ({demoList.length})
                      </div>
                      {demoList.map(renderItem)}
                    </>
                  )}
                </>
              );
            })()}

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
              onClick={() => {
                setOpen(false);
                onOpenAttachProject();
              }}
              style={{ width: '100%', justifyContent: 'center', gap: 6, padding: '5px 8px', fontSize: 11.5 }}
            >
              <span>Attach Existing Folder…</span>
              {projectsApi.unattachedSiblings.length > 0 && (
                <span className="pill pill-unreviewed" style={{ fontSize: 9.5, padding: '0 5px' }}>
                  {projectsApi.unattachedSiblings.length} found
                </span>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
