import React from 'react';
import type { NewGameEngine, ProjectSummary } from '../shared/types.ts';
import { MiseMascot } from './MiseMascot.tsx';
import { MiseWordmark } from './MiseWordmark.tsx';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { OnboardingApi } from './useOnboarding.ts';
import type { ProjectsApi } from './useProjects.ts';
import { useTheme } from './useTheme.ts';
import { MISE_TAGLINE, WelcomeSetupWizard, type WizardStep } from './WelcomeSetupWizard.tsx';

export interface WelcomeScreenProps {
  projectsApi: ProjectsApi;
  onboarding: OnboardingApi;
  mcpStatusApi: McpStatusApi;
  wizardStep: WizardStep;
  onWizardStepChange: (step: WizardStep) => void;
  onOpenNewGame: () => void;
  onOpenAttachProject: (initialPath?: string) => void;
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
  wizardStep,
  onWizardStepChange,
  onOpenNewGame,
  onOpenAttachProject,
  onSwitchProject,
  onStartGuidedDemo,
  onRequestRemoveProject,
  onRequestResetDemo,
}) => {
  const userProjects = projectsApi.projects.filter((p) => !p.isExample);
  const bundledDemos = projectsApi.projects.filter((p) => p.isExample);
  const tourDemo = bundledDemos.find((p) => p.project === 'cinder-hop') || bundledDemos[0] || null;
  const { isLight, toggleTheme } = useTheme();

  if (!onboarding.state.welcomeSetupCompleted) {
    return (
      <WelcomeSetupWizard
        onboarding={onboarding}
        mcpStatusApi={mcpStatusApi}
        toolRoot={projectsApi.toolRoot}
        bundledDemos={bundledDemos}
        step={wizardStep}
        onStepChange={onWizardStepChange}
        onStartGuidedDemo={onStartGuidedDemo}
        onSwitchProject={onSwitchProject}
        onOpenNewGame={onOpenNewGame}
        onOpenAttachProject={() => onOpenAttachProject()}
      />
    );
  }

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
              <MiseMascot mood="default" size={56} title="Mise — Mise Maker Director Mouse" />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <MiseWordmark variant="hero" subtitle={MISE_TAGLINE} />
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
                  Mise Maker — {MISE_TAGLINE}
                </h1>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                data-testid="welcome-reopen-setup-btn"
                className="ghost"
                onClick={() => {
                  onWizardStepChange(1);
                  onboarding.reopenWelcomeSetup();
                }}
                title="Reopen the 3-step first-launch setup guide"
                style={{
                  fontSize: 11.5,
                  padding: '5px 9px',
                  border: '1px solid var(--accent-cyan-border)',
                  color: 'var(--accent-cyan)',
                }}
              >
                Setup Guide
              </button>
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

          <div
            data-testid="welcome-dashboard"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}
          >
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
              </div>
              <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Scaffold <span className="mono">studio.config.json</span>, <span className="mono">AGENTS.md</span>,{' '}
                <span className="mono">CLAUDE.md</span>, optional local asset library inventory, and copy a kickoff prompt
                into your coding agent.
              </span>
            </button>

            <button
              type="button"
              onClick={() => onOpenAttachProject()}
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

          {projectsApi.unattachedSiblings.length > 0 && (
            <div
              data-testid="welcome-detected-nearby"
              style={{
                padding: '10px 14px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <strong style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Detected Nearby — Click to Attach
              </strong>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {projectsApi.unattachedSiblings.map((sib) => (
                  <button
                    key={sib.gameDir}
                    type="button"
                    className="ghost mono"
                    onClick={() => onOpenAttachProject(sib.gameDir)}
                    title={`Attach ${sib.gameDir}`}
                    style={{
                      fontSize: 11,
                      padding: '4px 9px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-panel)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    <span style={{ color: 'var(--text-primary)' }}>{sib.name}</span>
                    <span style={{ color: 'var(--text-muted)' }}>({sib.detectedEngine})</span>
                    <span style={{ color: 'var(--accent-cyan)' }}>→</span>
                  </button>
                ))}
              </div>
            </div>
          )}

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

        {tourDemo && (
          <div
            data-testid="cinder-hop-quick-tour"
            style={{
              padding: '12px 16px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--accent-cyan-soft)',
              border: '1px solid var(--accent-cyan-border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <strong style={{ fontSize: 13, color: 'var(--accent-cyan)' }}>
                60-Second Tour
              </strong>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Launch a quick interactive walkthrough in {tourDemo.title}.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void onStartGuidedDemo(tourDemo)}
              style={{
                fontSize: 12,
                padding: '6px 12px',
                borderColor: 'var(--accent-cyan-border)',
                color: 'var(--accent-cyan)',
                background: 'var(--bg-panel)',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              Start Tour →
            </button>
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
                Bundled Demos
              </strong>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 8 }}>
              {[...bundledDemos]
                .sort((a, b) => (a.project === 'ashenvale-chronicles' ? 1 : b.project === 'ashenvale-chronicles' ? -1 : 0))
                .map((p, idx, arr) => {
                const stackLabel = formatStackBadge(p.demo?.stack);
                const isShowcaseSpan = arr.length % 2 === 1 && idx === arr.length - 1;
                return (
                  <div
                    key={p.gameDir}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      border: `1px solid ${isShowcaseSpan ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      overflow: 'hidden',
                      ...(isShowcaseSpan ? { gridColumn: '1 / -1' } : {}),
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
        </div>
      </div>
    </div>
  );
};
