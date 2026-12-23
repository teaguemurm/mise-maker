import React, { useEffect, useRef, useState } from 'react';
import type { NewGameEngine, ProjectSummary, StudioConfig } from '../shared/types.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface ProjectSwitcherProps {
  config: StudioConfig;
  projectsApi: ProjectsApi;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onReturnToLauncher?: () => void;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onRequestRemoveProject: (project: ProjectSummary) => void;
  onRequestResetDemo?: (project: ProjectSummary) => void;
}

function formatGenreShort(raw: string): string {
  const UPPER_TOKENS = new Set(['2d', '2.5d', '3d', 'rpg', 'fps', 'rts', 'ui']);
  return raw
    .split('-')
    .map((w) => (UPPER_TOKENS.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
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

function formatStackShort(stack?: NewGameEngine): string | null {
  if (stack === 'phaser') return 'Phaser';
  if (stack === 'three') return 'Three.js';
  if (stack === 'monogame') return 'MonoGame';
  if (stack === 'bevy') return 'Bevy';
  if (stack === 'unity') return 'Unity';
  if (stack === 'godot') return 'Godot 4';
  return null;
}

export const ProjectSwitcher: React.FC<ProjectSwitcherProps> = ({
  config,
  projectsApi,
  onSwitchProject,
  onReturnToLauncher,
  onOpenNewGame,
  onOpenAttachProject,
  onRequestRemoveProject,
  onRequestResetDemo,
}) => {
  const [open, setOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const { refresh, hideDemos, setHideDemos } = projectsApi;

  const toggleHideDemos = () => {
    void setHideDemos(!hideDemos);
  };

  const userList = projectsApi.projects.filter((p) => !p.isExample);
  const demoList = projectsApi.projects.filter((p) => p.isExample);
  const visibleList = hideDemos ? userList : projectsApi.projects;
  const visibleCount = visibleList.length;

  let otherReVerify = 0;
  let otherForAgent = 0;
  for (const p of visibleList) {
    if (p.active || !p.queue) continue;
    otherReVerify += p.queue.reVerify || 0;
    otherForAgent += p.queue.forAgent || 0;
  }
  const hasOtherQueue = otherReVerify > 0 || otherForAgent > 0;
  const otherQueueTooltipParts: string[] = [];
  if (otherReVerify > 0) otherQueueTooltipParts.push(`${otherReVerify} to verify`);
  if (otherForAgent > 0) otherQueueTooltipParts.push(`${otherForAgent} open for agent`);
  const triggerTooltip = hasOtherQueue
    ? `Switch game project (other projects: ${otherQueueTooltipParts.join(' · ')})`
    : 'Switch game project or start a new game';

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
    <div
      ref={rootRef}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        minWidth: 0,
        maxWidth: '100%',
      }}
    >
      <button
        type="button"
        data-testid="project-switcher-trigger"
        className={open ? 'active' : 'ghost'}
        onClick={() => {
          setLocalError(null);
          setOpen((v) => !v);
        }}
        disabled={projectsApi.switching}
        title={triggerTooltip}
        style={{
          padding: '4px 8px',
          fontSize: 13.5,
          fontWeight: 600,
          color: open ? 'var(--accent-text)' : 'var(--text-primary)',
          gap: 7,
          minWidth: 0,
          maxWidth: 280,
        }}
      >
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0,
          }}
        >
          {projectsApi.switching ? 'Switching…' : config.title}
        </span>
        {hasOtherQueue && (
          <span
            data-testid="project-switcher-other-queue-dot"
            aria-hidden="true"
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: otherReVerify > 0 ? 'var(--accent-cyan)' : 'var(--accent)',
              flexShrink: 0,
            }}
          />
        )}
        <span style={{ fontSize: 10, opacity: 0.7, flexShrink: 0 }}>▾</span>
      </button>

      {open && (
        <div
          className="popover-surface"
          data-align="left"
          data-testid="project-switcher-popover"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            width: 360,
            zIndex: 80,
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 4px 0',
              gap: 6,
            }}
          >
            <span className="section-heading num">
              Game projects ({visibleCount})
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {demoList.length > 0 && (
                <button
                  type="button"
                  className="ghost"
                  data-testid="switcher-toggle-demos-btn"
                  aria-pressed={hideDemos}
                  onClick={toggleHideDemos}
                  title={hideDemos ? `Show ${demoList.length} bundled demos` : 'Hide bundled demo games'}
                  style={{
                    fontSize: 11,
                    padding: '3px 7px',
                    borderRadius: 'var(--radius-sm)',
                    color: hideDemos ? 'var(--text-primary)' : 'var(--text-tertiary)',
                    background: hideDemos ? 'var(--surface-tint)' : 'transparent',
                    border: hideDemos ? '1px solid var(--border-subtle)' : '1px solid transparent',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {hideDemos ? `Show demos (${demoList.length})` : 'Hide demos'}
                </button>
              )}
              <button
                type="button"
                className="ghost icon-btn"
                onClick={() => void projectsApi.refresh()}
                disabled={projectsApi.loading}
                title="Rescan sibling folders"
                style={{ fontSize: 12 }}
              >
                ↻
              </button>
            </div>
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
              const renderItem = (p: (typeof projectsApi.projects)[number]) => {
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
                        border: p.active ? '1px solid var(--accent-border)' : '1px solid transparent',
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
                              className="badge-neutral"
                              style={{
                                fontSize: 10,
                                padding: '0 6px',
                              }}
                            >
                              {stackLabel}
                            </span>
                          )}
                          {p.demoDirty && (
                            <span
                              className="pill pill-edit"
                              style={{
                                fontSize: 10,
                                padding: '0 6px',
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
                            gap: 8,
                            paddingLeft: 12,
                            fontSize: 11,
                            color: 'var(--text-tertiary)',
                          }}
                        >
                          <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>{formatGenreShort(p.genre)}</span>
                          <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {p.isExample ? `examples/${p.project}` : shortenPath(p.gameDir, projectsApi.defaultParentDir)}
                          </span>
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        {p.queue && p.queue.reVerify > 0 && (
                          <span
                            data-testid={`switcher-queue-verify-${p.project}`}
                            className="pill pill-re-review num"
                            title={`${p.queue.reVerify} ready for your sign-off`}
                            style={{ fontSize: 10, padding: '0 5px', flexShrink: 0 }}
                          >
                            {p.queue.reVerify}
                          </span>
                        )}
                        {p.queue && p.queue.forAgent > 0 && (
                          <span
                            data-testid={`switcher-queue-agent-${p.project}`}
                            className="pill pill-edit num"
                            title={`${p.queue.forAgent} open for agent`}
                            style={{ fontSize: 10, padding: '0 5px', flexShrink: 0 }}
                          >
                            {p.queue.forAgent}
                          </span>
                        )}
                        {p.active && (
                          <span style={{ fontSize: 11, color: 'var(--accent-text)', fontWeight: 700, flexShrink: 0 }}>
                            ✓
                          </span>
                        )}
                      </div>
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
                          padding: '4px 6px',
                          fontSize: 12,
                          lineHeight: 1,
                          color: p.demoDirty ? 'var(--accent-text)' : 'var(--text-tertiary)',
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
                        title={`Remove ${p.title} from Studio…`}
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
                  {!hideDemos && demoList.length > 0 && (
                    <>
                      <div
                        className="section-heading num"
                        style={{
                          padding: userList.length > 0 ? '8px 4px 2px' : '4px 4px 2px',
                          borderTop: userList.length > 0 ? '1px solid var(--border-subtle)' : 'none',
                          marginTop: userList.length > 0 ? 4 : 0,
                        }}
                      >
                        Bundled demos ({demoList.length})
                      </div>
                      {demoList.map(renderItem)}
                    </>
                  )}
                </>
              );
            })()}

            {userList.length === 0 && hideDemos && demoList.length > 0 && !projectsApi.loading && (
              <div
                data-testid="switcher-demos-hidden-empty"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 11.5,
                  color: 'var(--text-muted)',
                  padding: '8px 6px',
                }}
              >
                <span>No user projects yet ({demoList.length} demos hidden).</span>
                <button
                  type="button"
                  className="ghost"
                  onClick={toggleHideDemos}
                  style={{ fontSize: 11, padding: '2px 7px', color: 'var(--text-secondary)', flexShrink: 0 }}
                >
                  Show
                </button>
              </div>
            )}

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
                background: 'var(--status-redo-soft)',
                border: '1px solid var(--status-redo-border)',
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
            {onReturnToLauncher && (
              <button
                className="ghost"
                data-testid="switcher-welcome-launcher-btn"
                onClick={() => {
                  setOpen(false);
                  onReturnToLauncher();
                }}
                style={{ width: '100%', justifyContent: 'center', padding: '4px 8px', fontSize: 11, color: 'var(--text-muted)' }}
              >
                ⌂ Welcome Launcher
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
