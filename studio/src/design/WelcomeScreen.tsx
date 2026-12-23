import React, { useEffect, useState } from 'react';
import type { NewGameEngine, ProjectSummary, ToolchainReport } from '../shared/types.ts';
import { MiseMascot } from './MiseMascot.tsx';
import { MiseWordmark } from './MiseWordmark.tsx';
import type { OnboardingApi } from './useOnboarding.ts';
import type { ProjectsApi } from './useProjects.ts';
import { useTheme } from './useTheme.ts';
import { MISE_TAGLINE, WelcomeSetupWizard, type WizardStep } from './WelcomeSetupWizard.tsx';

export interface WelcomeScreenProps {
  projectsApi: ProjectsApi;
  onboarding: OnboardingApi;
  wizardStep: WizardStep;
  onWizardStepChange: (step: WizardStep) => void;
  onOpenNewGame: () => void;
  onOpenAttachProject: (initialPath?: string) => void;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onStartGuidedDemo: (project: ProjectSummary) => Promise<void>;
  onRequestRemoveProject: (project: ProjectSummary) => void;
  onRequestResetDemo?: (project: ProjectSummary) => void;
  onOpenFeedback?: () => void;
}

function formatStackBadge(stack?: NewGameEngine): string | null {
  if (stack === 'phaser') return 'TS + Phaser';
  if (stack === 'three') return 'TS + Three.js';
  if (stack === 'monogame') return 'C# + MonoGame';
  if (stack === 'bevy') return 'Rust + Bevy';
  if (stack === 'unity') return 'Unity (C#)';
  if (stack === 'godot') return 'Godot 4';
  return null;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  projectsApi,
  onboarding,
  wizardStep,
  onWizardStepChange,
  onOpenNewGame,
  onOpenAttachProject,
  onSwitchProject,
  onStartGuidedDemo,
  onRequestRemoveProject,
  onRequestResetDemo,
  onOpenFeedback,
}) => {
  const userProjects = projectsApi.projects.filter((p) => !p.isExample);
  const bundledDemos = projectsApi.projects.filter((p) => p.isExample);
  const tourDemo = bundledDemos.find((p) => p.project === 'cinder-hop') || bundledDemos[0] || null;
  const { isLight, toggleTheme } = useTheme();
  const [toolchains, setToolchains] = useState<ToolchainReport | null>(null);

  useEffect(() => {
    fetch('/api/system/toolchains')
      .then((r) => (r.ok ? r.json() : null))
      .then((rep: ToolchainReport | null) => {
        if (rep) setToolchains(rep);
      })
      .catch(() => {});
  }, []);

  const getDemoReadiness = (stack?: NewGameEngine): { label: string; ready: boolean } | null => {
    if (!toolchains || !stack) return null;
    if (stack === 'monogame') {
      const ok = toolchains.dotnet.installed && (toolchains.dotnet.majorVersion === null || toolchains.dotnet.majorVersion >= 8);
      return ok ? null : { label: 'Needs .NET 8 SDK', ready: false };
    }
    if (stack === 'bevy') {
      return toolchains.cargo.installed ? null : { label: 'Needs Rust', ready: false };
    }
    return null;
  };

  if (!onboarding.state.welcomeSetupCompleted) {
    return (
      <WelcomeSetupWizard
        onboarding={onboarding}
        bundledDemos={bundledDemos}
        toolchains={toolchains}
        projectsLoading={projectsApi.loading}
        projectsError={projectsApi.error}
        onRetryProjects={() => void projectsApi.refresh()}
        step={wizardStep}
        onStepChange={onWizardStepChange}
        onStartGuidedDemo={onStartGuidedDemo}
        onSwitchProject={onSwitchProject}
        onOpenNewGame={onOpenNewGame}
        onOpenAttachProject={() => onOpenAttachProject()}
      />
    );
  }

  const orderedDemos = [...bundledDemos].sort((a, b) =>
    a.project === 'ashenvale-chronicles' ? 1 : b.project === 'ashenvale-chronicles' ? -1 : 0
  );

  return (
    <div data-testid="welcome-screen" className="launcher-desk">
      <div className="clapper-whisper" />

      <div className="launcher-scroll">
        <div className="launcher-inner">
          {/* Quiet Desk Header */}
          <header
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 16,
              flexWrap: 'wrap',
              paddingBottom: 24,
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, minWidth: 0 }}>
              <MiseMascot mood="default" size={52} title="Mise — Mise Maker Director Mouse" />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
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

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              {onOpenFeedback && (
                <button
                  type="button"
                  data-testid="welcome-feedback-btn"
                  className="ghost"
                  onClick={onOpenFeedback}
                  title="Send Mise Maker feedback or report a Studio bug"
                  style={{
                    fontSize: 12,
                    padding: '6px 12px',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  Feedback
                </button>
              )}
              <button
                type="button"
                data-testid="welcome-reopen-setup-btn"
                className="ghost"
                onClick={() => {
                  onWizardStepChange(1);
                  onboarding.reopenWelcomeSetup();
                }}
                title="Reopen the 2-step first-launch setup guide"
                style={{
                  fontSize: 12,
                  padding: '6px 12px',
                  border: '1px solid var(--border-subtle)',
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
                style={{
                  fontSize: 12,
                  padding: '6px 12px',
                  border: '1px solid var(--border-subtle)',
                  flexShrink: 0,
                  gap: 6,
                }}
              >
                {isLight ? (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5Z" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="8" cy="8" r="3" />
                    <path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3" />
                  </svg>
                )}
                <span>{isLight ? 'Matte Slate' : 'Poster Light'}</span>
              </button>
            </div>
          </header>

          {projectsApi.error && (
            <div
              data-testid="welcome-projects-error"
              style={{
                padding: '12px 14px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--status-redo-soft)',
                border: '1px solid var(--status-redo-border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: 1 }}>
                <strong style={{ fontSize: 12.5, color: 'var(--status-redo)' }}>
                  Could not load local projects or bundled demos
                </strong>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  {projectsApi.error}
                </span>
              </div>
              <button
                type="button"
                data-testid="welcome-projects-retry-btn"
                className="ghost"
                onClick={() => void projectsApi.refresh()}
                style={{
                  fontSize: 12,
                  padding: '6px 12px',
                  border: '1px solid var(--border-strong)',
                  flexShrink: 0,
                }}
              >
                Retry
              </button>
            </div>
          )}

          {/* Asymmetrical 2-Column Studio Desk */}
          <div className="launcher-grid">
            {/* Left Column: Primary Actions, Nearby Detection, Recent Projects */}
            <div
              data-testid="welcome-dashboard"
              style={{ display: 'flex', flexDirection: 'column', gap: 24, minWidth: 0 }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="section-heading">Start a workspace</div>

                <button
                  type="button"
                  className="launcher-action-card"
                  data-primary="true"
                  onClick={onOpenNewGame}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      width: '100%',
                    }}
                  >
                    <strong style={{ fontSize: 15, letterSpacing: '-0.01em', color: 'var(--accent-text)' }}>
                      + Create New Game
                    </strong>
                    <span className="pill pill-edit">Start fresh</span>
                  </div>
                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    Create a game folder with agent instructions, asset tracking, and a kickoff prompt ready to paste.
                  </span>
                </button>

                <button
                  type="button"
                  className="launcher-action-card"
                  onClick={() => onOpenAttachProject()}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      width: '100%',
                    }}
                  >
                    <strong style={{ fontSize: 15, letterSpacing: '-0.01em', color: 'var(--text-primary)' }}>
                      Attach Existing Project
                    </strong>
                    <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>Non-destructive</span>
                  </div>
                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    Point at an existing game folder to detect its engine, assets, and data without modifying game code.
                  </span>
                </button>
              </div>

              {projectsApi.unattachedSiblings.length > 0 && (
                <div
                  data-testid="welcome-detected-nearby"
                  style={{
                    paddingTop: 20,
                    borderTop: '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                    <span className="section-heading">Detected nearby</span>
                    <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>Click to attach</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {projectsApi.unattachedSiblings.map((sib) => (
                      <button
                        key={sib.gameDir}
                        type="button"
                        onClick={() => onOpenAttachProject(sib.gameDir)}
                        title={`Attach ${sib.gameDir}`}
                        style={{
                          fontSize: 12,
                          padding: '6px 10px',
                          gap: 6,
                        }}
                      >
                        <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{sib.name}</span>
                        <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{sib.detectedEngine}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {userProjects.length > 0 && (
                <div
                  style={{
                    paddingTop: 20,
                    borderTop: '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <span className="section-heading">Recent projects</span>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    {userProjects.map((p, idx) => (
                      <div
                        key={p.gameDir}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '8px 0',
                          borderBottom: idx < userProjects.length - 1 ? '1px solid var(--border-subtle)' : 'none',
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
                            padding: '6px 8px',
                            textAlign: 'left',
                          }}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                            <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>{p.title}</strong>
                            <span
                              className="mono"
                              style={{
                                fontSize: 11,
                                color: 'var(--text-tertiary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {p.gameDir}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            {p.queue && p.queue.reVerify > 0 && (
                              <span
                                data-testid={`welcome-queue-verify-${p.project}`}
                                className="pill pill-re-review num"
                                title={`${p.queue.reVerify} ready for your sign-off`}
                                style={{ fontSize: 10.5, padding: '0 6px' }}
                              >
                                {p.queue.reVerify} to verify
                              </span>
                            )}
                            {p.queue && p.queue.forAgent > 0 && (
                              <span
                                data-testid={`welcome-queue-agent-${p.project}`}
                                className="pill pill-edit num"
                                title={`${p.queue.forAgent} open for agent`}
                                style={{ fontSize: 10.5, padding: '0 6px' }}
                              >
                                {p.queue.forAgent} open
                              </span>
                            )}
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)', flexShrink: 0 }}>Open</span>
                          </div>
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          aria-label={`Remove ${p.title}`}
                          title={`Remove ${p.title} from Studio…`}
                          onClick={() => onRequestRemoveProject(p)}
                          style={{
                            padding: '6px 10px',
                            fontSize: 12,
                            color: 'var(--text-tertiary)',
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
            </div>

            {/* Right Column: Tour Spotlight + Hairline-Separated Bundled Demos Shelf */}
            <div className="launcher-shelf">
              {projectsApi.hideDemos && bundledDemos.length > 0 ? (
                <div
                  data-testid="welcome-demos-hidden"
                  style={{
                    padding: '14px 16px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-elevated)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                      Bundled demos hidden ({bundledDemos.length})
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      Demo projects are hidden from the launcher and switcher.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ghost"
                    data-testid="welcome-show-demos-btn"
                    onClick={() => void projectsApi.setHideDemos(false)}
                    style={{ fontSize: 12, padding: '6px 10px', flexShrink: 0 }}
                  >
                    Show demos
                  </button>
                </div>
              ) : (
                <>
                  {tourDemo && (
                    <div
                      data-testid="cinder-hop-quick-tour"
                      style={{
                        padding: 16,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--accent-soft)',
                        border: '1px solid var(--accent-border)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 16,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: 1 }}>
                        <strong style={{ fontSize: 13.5, color: 'var(--accent-text)' }}>
                          2-minute guided tour
                        </strong>
                        <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                          Walk through Play, live capture cropping, and Review &amp; Notes in {tourDemo.title}.
                        </span>
                      </div>
                      <button
                        type="button"
                        className="primary"
                        onClick={() => void onStartGuidedDemo(tourDemo)}
                        style={{
                          fontSize: 12,
                          padding: '6px 12px',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        Start Tour
                      </button>
                    </div>
                  )}

                  {orderedDemos.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '0 4px',
                        }}
                      >
                        <span className="section-heading">Bundled demos</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="num" style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                            {orderedDemos.length} resettable projects
                          </span>
                          <button
                            type="button"
                            className="ghost"
                            data-testid="welcome-hide-demos-btn"
                            onClick={() => void projectsApi.setHideDemos(true)}
                            style={{ fontSize: 11, padding: '2px 7px', color: 'var(--text-tertiary)' }}
                          >
                            Hide demos
                          </button>
                        </div>
                      </div>

                      <div style={{ borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column' }}>
                        {orderedDemos.map((p) => {
                          const stackLabel = formatStackBadge(p.demo?.stack);
                          const readiness = getDemoReadiness(p.demo?.stack);
                          const isShowcase = p.project === 'ashenvale-chronicles';
                          return (
                            <div key={p.gameDir} className="demo-row-wrap">
                              <button
                                type="button"
                                data-testid={`welcome-demo-${p.project}`}
                                className="demo-row"
                                onClick={() => void onSwitchProject(p.gameDir)}
                              >
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: 1 }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>{p.title}</strong>
                                    {stackLabel && (
                                      <span
                                        data-testid={`welcome-demo-stack-${p.project}`}
                                        className="badge-neutral"
                                      >
                                        {stackLabel}
                                      </span>
                                    )}
                                    {readiness && !readiness.ready && (
                                      <span
                                        className="badge-neutral"
                                        title="All Studio tabs work without this runtime; install it to click Play."
                                        style={{ fontSize: 10.5, gap: 4 }}
                                      >
                                        <span
                                          style={{
                                            width: 6,
                                            height: 6,
                                            borderRadius: '50%',
                                            background: 'var(--accent)',
                                          }}
                                        />
                                        {readiness.label}
                                      </span>
                                    )}
                                    {isShowcase && <span className="pill pill-edit">Full showcase</span>}
                                    {p.demoDirty && <span className="pill pill-edit">Modified</span>}
                                  </div>
                                  <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                                    {p.demo?.tagline || p.genre}
                                  </span>
                                </div>
                                <span
                                  className="num"
                                  style={{ fontSize: 11.5, color: 'var(--text-tertiary)', flexShrink: 0 }}
                                >
                                  {p.tabs.length} tabs
                                </span>
                              </button>

                              {p.demoDirty && onRequestResetDemo && (
                                <div
                                  style={{
                                    padding: '0 12px 10px',
                                    display: 'flex',
                                    justifyContent: 'flex-end',
                                  }}
                                >
                                  <button
                                    type="button"
                                    className="ghost"
                                    aria-label={`Reset ${p.title}`}
                                    onClick={() => onRequestResetDemo(p)}
                                    style={{ padding: '4px 8px', fontSize: 11.5, color: 'var(--accent-text)' }}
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
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
