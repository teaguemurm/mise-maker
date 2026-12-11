import React from 'react';
import type { ProjectSummary } from '../shared/types.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface WelcomeScreenProps {
  projectsApi: ProjectsApi;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onRequestRemoveProject: (project: ProjectSummary) => void;
}

function formatStrategyBadge(strategy?: 'open-source' | 'generated' | 'mixed'): { label: string; className: string } | null {
  if (strategy === 'open-source') return { label: 'Open-Source CC0', className: 'pill pill-approved' };
  if (strategy === 'generated') return { label: 'AI-Generated', className: 'pill pill-edit' };
  if (strategy === 'mixed') return { label: 'Mixed Pipeline', className: 'pill pill-unreviewed' };
  return null;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  projectsApi,
  onOpenNewGame,
  onOpenAttachProject,
  onSwitchProject,
  onRequestRemoveProject,
}) => {
  const userProjects = projectsApi.projects.filter((p) => !p.isExample);
  const bundledDemos = projectsApi.projects.filter((p) => p.isExample);

  return (
    <div
      data-testid="welcome-screen"
      style={{
        minHeight: '100vh',
        background: 'var(--bg-base)',
        color: 'var(--text-primary)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        style={{
          width: 760,
          maxWidth: '100%',
          display: 'flex',
          flexDirection: 'column',
          gap: 20,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: 'var(--accent)',
              }}
            />
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Director&apos;s Console
            </span>
          </div>
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, letterSpacing: '-0.02em' }}>
            Agent-Native Game Studio
          </h1>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.55, maxWidth: 640 }}>
            Works with any coding agent — <strong>Claude Code</strong>, <strong>Cursor</strong>,{' '}
            <strong>Codex</strong>, or <strong>Antigravity</strong>. Create a new project or attach an existing repo
            to scaffold baseline <span className="mono">AGENTS.md</span> / <span className="mono">CLAUDE.md</span>{' '}
            files, review assets &amp; playtest captures, and evolve custom studio tabs per game.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
          <button
            type="button"
            onClick={onOpenNewGame}
            style={{
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 8,
              padding: 18,
              textAlign: 'left',
              background: 'var(--bg-panel)',
              border: '1px solid rgba(240, 136, 62, 0.5)',
              borderRadius: 'var(--radius-lg)',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
              <strong style={{ fontSize: 15, color: 'var(--accent)' }}>+ Create New Game</strong>
              <span className="pill pill-approved" style={{ fontSize: 10 }}>TS + Phaser / Bevy</span>
            </div>
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Scaffold <span className="mono">studio.config.json</span>, <span className="mono">AGENTS.md</span>,{' '}
              <span className="mono">CLAUDE.md</span>, optional local asset library inventory, and copy a kickoff prompt
              into your coding agent.
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenAttachProject}
            style={{
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 8,
              padding: 18,
              textAlign: 'left',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-strong)',
              borderRadius: 'var(--radius-lg)',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
              <strong style={{ fontSize: 15, color: 'var(--text-primary)' }}>Attach Existing Project</strong>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Non-destructive</span>
            </div>
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Point at an existing game folder to auto-detect engine, assets, and data, add non-destructive docs, and
              get a tailored integration prompt.
            </span>
          </button>
        </div>

        {userProjects.length > 0 && (
          <div
            style={{
              padding: 14,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <strong style={{ fontSize: 12, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Recent Projects
            </strong>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {userProjects.map((p) => (
                <div
                  key={p.gameDir}
                  style={{
                    display: 'flex',
                    alignItems: 'stretch',
                    gap: 6,
                  }}
                >
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void onSwitchProject(p.gameDir)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                      <strong style={{ fontSize: 13 }}>{p.title}</strong>
                      <span
                        className="mono"
                        style={{
                          fontSize: 11,
                          color: 'var(--text-muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {p.gameDir}
                      </span>
                    </div>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--accent-cyan)', flexShrink: 0 }}>
                      Open →
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    aria-label={`Remove ${p.title}`}
                    title={`Remove ${p.title} from Console…`}
                    onClick={() => onRequestRemoveProject(p)}
                    style={{
                      padding: '0 10px',
                      fontSize: 11.5,
                      color: 'var(--text-muted)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      flexShrink: 0,
                    }}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {bundledDemos.length > 0 && (
          <div
            style={{
              padding: 14,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <strong style={{ fontSize: 12, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Bundled Demo Games
              </strong>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                Playable examples · Open-Source, Generated &amp; Mixed assets
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(215px, 1fr))', gap: 8 }}>
              {bundledDemos.map((p) => {
                const badge = formatStrategyBadge(p.demo?.assetStrategy);
                return (
                  <button
                    key={p.gameDir}
                    type="button"
                    data-testid={`welcome-demo-${p.project}`}
                    className="ghost"
                    onClick={() => void onSwitchProject(p.gameDir)}
                    style={{
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '11px 12px',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      textAlign: 'left',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, width: '100%' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                        <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>{p.title}</strong>
                        {badge && (
                          <span className={badge.className} style={{ fontSize: 9.5, padding: '1px 6px', whiteSpace: 'nowrap' }}>
                            {badge.label}
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                        {p.demo?.tagline || p.genre}
                      </span>
                      {p.project === 'cinder-hop' && (
                        <div
                          data-testid="cinder-hop-quick-tour"
                          style={{
                            marginTop: 4,
                            padding: '6px 8px',
                            borderRadius: 5,
                            background: 'rgba(88, 209, 235, 0.08)',
                            border: '1px solid rgba(88, 209, 235, 0.25)',
                            fontSize: 10.5,
                            color: 'var(--text-secondary)',
                            lineHeight: 1.45,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                          }}
                        >
                          <strong style={{ fontSize: 10, color: 'var(--accent-cyan)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                            60-Second Tour
                          </strong>
                          <span>1. Hit <strong>▶ Play</strong> in the top bar</span>
                          <span>2. Press <span className="kbd">\</span> in-game to snap a capture</span>
                          <span>3. Open <strong>Captures</strong> &amp; drag-crop an issue</span>
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                      <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                        {p.tabs.length} tabs
                      </span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--accent-cyan)' }}>
                        Open Demo →
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {projectsApi.unattachedSiblings.length > 0 && (
          <div
            style={{
              padding: 14,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <strong style={{ fontSize: 12, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Detected Folders Nearby (Click Attach Above)
            </strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {projectsApi.unattachedSiblings.map((sib) => (
                <span
                  key={sib.gameDir}
                  className="mono"
                  style={{
                    fontSize: 11,
                    padding: '4px 8px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {sib.name} ({sib.detectedEngine})
                </span>
              ))}
            </div>
          </div>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 10,
            paddingTop: 4,
          }}
        >
          {[
            ['1. Scaffold', 'Create or attach a folder to write studio.config.json & AGENTS.md / CLAUDE.md.'],
            ['2. Paste Prompt', 'Copy the tailored kickoff or integration prompt into your coding harness.'],
            ['3. Mutate Tabs', 'Ask your agent to build per-game tabs in .director/tabs/*.tsx — live hot-reloaded.'],
          ].map(([title, desc]) => (
            <div
              key={title}
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <strong style={{ fontSize: 12 }}>{title}</strong>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>{desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
