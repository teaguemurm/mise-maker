import React from 'react';
import type { NewGameEngine, ProjectSummary } from '../shared/types.ts';
import { MiseMascot } from './MiseMascot.tsx';
import { MiseWordmark } from './MiseWordmark.tsx';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { OnboardingApi } from './useOnboarding.ts';
import type { ProjectsApi } from './useProjects.ts';
import { useTheme } from './useTheme.ts';
import { WelcomeBriefCard } from './WelcomeBriefCard.tsx';

export interface WelcomeScreenProps {
  projectsApi: ProjectsApi;
  onboarding: OnboardingApi;
  mcpStatusApi: McpStatusApi;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onStartGuidedDemo: (project: ProjectSummary) => Promise<void>;
  onRequestRemoveProject: (project: ProjectSummary) => void;
  onRequestResetDemo?: (project: ProjectSummary) => void;
}

function formatStackBadge(stack?: NewGameEngine): string | null {
  if (stack === 'phaser') return 'TS + Phaser';
  if (stack === 'three') return 'TS + Three.js';
  if (stack === 'monogame') return 'C# + MonoGame';
  if (stack === 'bevy') return 'Rust + Bevy';
  return null;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  projectsApi,
  onboarding,
  mcpStatusApi,
  onOpenNewGame,
  onOpenAttachProject,
  onSwitchProject,
  onStartGuidedDemo,
  onRequestRemoveProject,
  onRequestResetDemo,
}) => {
  const userProjects = projectsApi.projects.filter((p) => !p.isExample);
  const bundledDemos = projectsApi.projects.filter((p) => p.isExample);
  const cinderHopDemo = bundledDemos.find((p) => p.project === 'cinder-hop');
  const { isLight, toggleTheme } = useTheme();

  return (
    <div
      data-testid="welcome-screen"
      style={{
        height: '100%',
        overflowY: 'auto',
        background: 'var(--bg-base)',
        color: 'var(--text-primary)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        style={{
          width: 780,
          maxWidth: '100%',
          margin: 'auto 0',
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
          overflow: 'hidden',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        <div className="clapper-whisper" />
        <div
          style={{
            padding: '24px 26px',
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, minWidth: 0 }}>
              <MiseMascot mood="default" size={68} title="Mise — Mise Maker Director Mouse" />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <MiseWordmark variant="hero" subtitle="Agent-Native Game Studio" />
                <h1
                  style={{
                    position: 'absolute',
                    width: 1,
                    height: 1,
                    padding: 0,
                    margin: -1,
                    overflow: 'hidden',
                    clip: 'rect(0, 0, 0, 0)',
                    whiteSpace: 'nowrap',
                    border: 0,
                  }}
                >
                  Mise Maker — Agent-Native Game Studio
                </h1>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {onboarding.state.welcomeBriefDismissed && (
                <button
                  type="button"
                  data-testid="welcome-brief-show-btn"
                  className="ghost"
                  onClick={onboarding.showWelcomeBrief}
                  title="Show Developer Quickstart Brief"
                  style={{
                    fontSize: 11.5,
                    padding: '5px 9px',
                    border: '1px solid var(--accent-cyan-border)',
                    color: 'var(--accent-cyan)',
                  }}
                >
                  Quickstart Brief
                </button>
              )}
              <button
                type="button"
                data-testid="welcome-theme-toggle"
                className="ghost"
                onClick={toggleTheme}
                title={isLight ? 'Switch to Matte Slate (Dark)' : 'Switch to Poster Light (Light)'}
                style={{ fontSize: 11.5, padding: '5px 9px', border: '1px solid var(--border-subtle)', flexShrink: 0 }}
              >
                {isLight ? '☾ Matte Slate' : '☀ Poster Light'}
              </button>
            </div>
          </div>

          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55, maxWidth: 680 }}>
            Works with any coding agent — <strong>Claude Code</strong>, <strong>Cursor</strong>,{' '}
            <strong>Codex</strong>, or <strong>Antigravity</strong>. Create a new project or attach an existing repo
            to scaffold baseline <span className="mono">AGENTS.md</span> / <span className="mono">CLAUDE.md</span>{' '}
            files, review assets &amp; playtest captures, and evolve custom studio tabs per game.
          </p>

          {!onboarding.state.welcomeBriefDismissed && (
            <WelcomeBriefCard
              onboarding={onboarding}
              mcpStatusApi={mcpStatusApi}
              toolRoot={projectsApi.toolRoot}
              cinderHopDemo={cinderHopDemo}
              onStartGuidedDemo={onStartGuidedDemo}
            />
          )}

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
                background: 'var(--bg-elevated)',
                border: '1px solid var(--accent-border)',
                borderRadius: 'var(--radius-lg)',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                <strong style={{ fontSize: 15, color: 'var(--accent-text)' }}>+ Create New Game</strong>
                <span className="pill pill-approved" style={{ fontSize: 10.5 }}>4 Flagship Stacks</span>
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
                background: 'var(--bg-elevated)',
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
                Bundled Flagship Stack Demos
              </strong>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                Phaser · Three.js · C# + MonoGame · Rust + Bevy
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(215px, 1fr))', gap: 8 }}>
              {bundledDemos.map((p) => {
                const stackLabel = formatStackBadge(p.demo?.stack);
                return (
                  <div
                    key={p.gameDir}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid={`welcome-demo-${p.project}`}
                      className="ghost"
                      onClick={() => void onSwitchProject(p.gameDir)}
                      style={{
                        flex: 1,
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '11px 12px',
                        border: 'none',
                        borderRadius: 0,
                        background: 'transparent',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, width: '100%' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                          <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>{p.title}</strong>
                          {stackLabel && (
                            <span
                              data-testid={`welcome-demo-stack-${p.project}`}
                              className="mono"
                              style={{
                                fontSize: 9.5,
                                fontWeight: 600,
                                padding: '1px 6px',
                                borderRadius: 999,
                                background: 'var(--accent-cyan-soft)',
                                border: '1px solid var(--accent-cyan-border)',
                                color: 'var(--accent-cyan)',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {stackLabel}
                            </span>
                          )}
                        </div>
                        {p.demoDirty && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                            <span
                              className="mono"
                              style={{
                                fontSize: 10.5,
                                padding: '1px 6px',
                                borderRadius: 999,
                                background: 'var(--accent-soft)',
                                color: 'var(--accent-text)',
                              }}
                            >
                              Modified
                            </span>
                          </div>
                        )}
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
                              background: 'var(--accent-cyan-soft)',
                              border: '1px solid var(--accent-cyan-border)',
                              fontSize: 10.5,
                              color: 'var(--text-secondary)',
                              lineHeight: 1.45,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 2,
                            }}
                          >
                            <strong style={{ fontSize: 10.5, color: 'var(--accent-cyan)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                              60-Second Tour
                            </strong>
                            <span>1. Hit <strong>▶ Play</strong> in the top bar</span>
                            <span>2. Press <span className="kbd">\</span> in-game to snap a capture</span>
                            <span>3. Open <strong>Captures</strong> &amp; drag-crop an issue</span>
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {p.tabs.length} tabs
                        </span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--accent-cyan)' }}>
                          Open Demo →
                        </span>
                      </div>
                    </button>
                    {p.demoDirty && onRequestResetDemo && (
                      <div
                        style={{
                          padding: '5px 10px',
                          borderTop: '1px solid var(--border-subtle)',
                          background: 'var(--accent-soft)',
                          display: 'flex',
                          justifyContent: 'flex-end',
                        }}
                      >
                        <button
                          type="button"
                          className="ghost"
                          aria-label={`Reset ${p.title}`}
                          onClick={() => onRequestResetDemo(p)}
                          style={{ padding: '2px 7px', fontSize: 10.5, color: 'var(--accent-text)' }}
                        >
                          ↺ Reset Demo
                        </button>
                      </div>
                    )}
                  </div>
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
            ['3. Mutate Tabs', 'Ask your agent to build per-game tabs in .mise-maker/tabs/*.tsx — live hot-reloaded.'],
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
    </div>
  );
};
