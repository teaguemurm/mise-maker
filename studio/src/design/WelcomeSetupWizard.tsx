import React from 'react';
import type { NewGameEngine, ProjectSummary, ToolchainReport } from '../shared/types.ts';
import { MiseMascot } from './MiseMascot.tsx';
import { MiseWordmark } from './MiseWordmark.tsx';
import type { OnboardingApi } from './useOnboarding.ts';
import { useTheme } from './useTheme.ts';

export const MISE_TAGLINE = "Add the director's touch to your agents";

export type WizardStep = 1 | 2;

export interface WelcomeSetupWizardProps {
  onboarding: OnboardingApi;
  bundledDemos: ProjectSummary[];
  toolchains?: ToolchainReport | null;
  projectsLoading?: boolean;
  projectsError?: string | null;
  onRetryProjects?: () => void;
  step: WizardStep;
  onStepChange: (step: WizardStep) => void;
  onStartGuidedDemo: (project: ProjectSummary) => Promise<void>;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
}

const WIZARD_STEPS: Array<{ num: WizardStep; label: string }> = [
  { num: 1, label: 'How it works' },
  { num: 2, label: 'Pick a project' },
];

const LOOP_NODES = [
  {
    id: 'repo',
    title: 'Your game repo',
    role: 'Files on disk',
    topBar: undefined as string | undefined,
    titleColor: 'var(--text-primary)',
    roleColor: 'var(--text-tertiary)',
    detail: 'Plain git-tracked assets, data, and review ledger. Works with Unity, Phaser, Three.js, MonoGame, Bevy, Godot, or custom stacks.',
    footer: 'data/  assets/  docs/review_ledger.json',
    footerMono: true,
    footerColor: 'var(--text-tertiary)',
  },
  {
    id: 'studio',
    title: 'Mise Maker Studio',
    role: 'Your booth',
    topBar: 'var(--accent)',
    titleColor: 'var(--accent-text)',
    roleColor: 'var(--text-tertiary)',
    detail: 'Playtest live, snap and crop issues, audition art and audio, tune scenes directly, and hold the final approval gate.',
    footer: 'Play, Captures, World gizmos, Tuning',
    footerMono: false,
    footerColor: 'var(--text-tertiary)',
  },
  {
    id: 'agent',
    title: 'Your coding agent',
    role: 'MCP loop',
    topBar: 'var(--accent-cyan)',
    titleColor: 'var(--accent-cyan)',
    roleColor: 'var(--accent-cyan)',
    detail: 'Connects when you create or attach a project. Reads cropped captures and notes, edits code, and marks fixes ready for your sign-off.',
    footer: 'Local MCP (/mcp) or Copy for Agent',
    footerMono: true,
    footerColor: 'var(--accent-cyan)',
  },
] as const;

function formatStackShort(stack?: NewGameEngine): string | null {
  if (stack === 'phaser') return 'TS + Phaser';
  if (stack === 'three') return 'TS + Three.js';
  if (stack === 'monogame') return 'C# + MonoGame';
  if (stack === 'bevy') return 'Rust + Bevy';
  if (stack === 'unity') return 'Unity (C#)';
  if (stack === 'godot') return 'Godot 4';
  return null;
}

export const WelcomeSetupWizard: React.FC<WelcomeSetupWizardProps> = ({
  onboarding,
  bundledDemos,
  toolchains = null,
  projectsLoading = false,
  projectsError = null,
  onRetryProjects,
  step,
  onStepChange,
  onStartGuidedDemo,
  onSwitchProject,
  onOpenNewGame,
  onOpenAttachProject,
}) => {
  const { isLight, toggleTheme } = useTheme();

  const cinderHopDemo = bundledDemos.find((p) => p.project === 'cinder-hop');
  const otherDemos = bundledDemos.filter((p) => p.project !== 'cinder-hop');

  const getDemoReadiness = (stack?: NewGameEngine): { label: string } | null => {
    if (!toolchains || !stack) return null;
    if (stack === 'monogame') {
      const ok = toolchains.dotnet.installed && (toolchains.dotnet.majorVersion === null || toolchains.dotnet.majorVersion >= 8);
      return ok ? null : { label: 'Needs .NET 8 SDK' };
    }
    if (stack === 'bevy') {
      return toolchains.cargo.installed ? null : { label: 'Needs Rust' };
    }
    return null;
  };

  return (
    <div data-testid="welcome-screen" className="launcher-desk">
      <div className="clapper-whisper" />

      <div
        className="launcher-scroll"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      >
        <div
          data-testid="welcome-setup-wizard"
          style={{
            width: 760,
            maxWidth: '100%',
            margin: 'auto 0',
            display: 'flex',
            flexDirection: 'column',
            gap: 24,
          }}
        >
          {/* Header */}
          <header
            style={{
              paddingBottom: 20,
              borderBottom: '1px solid var(--border-subtle)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 16,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, minWidth: 0 }}>
              <MiseMascot mood="default" size={48} title="Mise — Mise Maker Director Mouse" />
              <div style={{ minWidth: 0 }}>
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
              <button
                type="button"
                data-testid="welcome-skip-to-dashboard-btn"
                className="ghost"
                onClick={onboarding.completeWelcomeSetup}
                style={{
                  fontSize: 12,
                  padding: '6px 12px',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                Skip to Studio
              </button>
              <button
                type="button"
                data-testid="welcome-theme-toggle"
                className="ghost"
                onClick={toggleTheme}
                title={isLight ? 'Switch to Matte Slate (Dark)' : 'Switch to Poster Light (Light)'}
                style={{ fontSize: 12, padding: '6px 12px', border: '1px solid var(--border-subtle)', gap: 6 }}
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
                <span>{isLight ? 'Dark' : 'Light'}</span>
              </button>
            </div>
          </header>

          {/* 2-Step Stepper Bar (Canary Gold active step — never cyan) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 8,
            }}
          >
            {WIZARD_STEPS.map((s) => {
              const active = step === s.num;
              const past = step > s.num;
              return (
                <button
                  key={s.num}
                  type="button"
                  data-testid={`wizard-nav-step-${s.num}`}
                  className="ghost"
                  onClick={() => onStepChange(s.num)}
                  style={{
                    padding: '8px 12px',
                    justifyContent: 'flex-start',
                    gap: 8,
                    borderRadius: 'var(--radius-sm)',
                    background: active ? 'var(--bg-elevated)' : 'transparent',
                    border: `1px solid ${active ? 'var(--accent-border)' : 'transparent'}`,
                    boxShadow: active ? 'var(--shadow-card)' : undefined,
                    color: active ? 'var(--text-primary)' : past ? 'var(--text-secondary)' : 'var(--text-tertiary)',
                  }}
                >
                  <span
                    className="num"
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      background: active
                        ? 'var(--accent)'
                        : past
                          ? 'var(--status-approved-soft)'
                          : 'var(--bg-panel)',
                      color: active
                        ? 'var(--accent-ink)'
                        : past
                          ? 'var(--status-approved)'
                          : 'var(--text-tertiary)',
                      border: past ? '1px solid var(--status-approved-border)' : 'none',
                    }}
                  >
                    {past ? '✓' : s.num}
                  </span>
                  <span style={{ fontSize: 12.5, fontWeight: active ? 600 : 500, whiteSpace: 'nowrap' }}>
                    {s.label}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Step Body */}
          <div
            style={{
              minHeight: 300,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 24,
            }}
          >
            {/* STEP 1: HOW IT WORKS */}
            {step === 1 && (
              <div data-testid="wizard-step-1" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <h2
                    style={{
                      margin: 0,
                      fontSize: 'var(--text-lg)',
                      fontWeight: 600,
                      letterSpacing: '-0.02em',
                      color: 'var(--text-primary)',
                    }}
                  >
                    A local studio companion for agent-built games
                  </h2>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55, maxWidth: '64ch' }}>
                    Run Mise Maker alongside <strong>Claude Code</strong>, <strong>Cursor</strong>,{' '}
                    <strong>Codex</strong>, or <strong>Antigravity</strong> to inspect assets, tweak scenes directly,
                    and turn playtest captures into structured fixes. Agent MCP setup happens naturally when you create
                    or attach a project.
                  </p>
                </div>

                <div className="loop-strip">
                  {LOOP_NODES.map((node) => (
                    <div
                      key={node.id}
                      style={{
                        padding: 16,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-elevated)',
                        boxShadow: node.topBar
                          ? `inset 0 2px 0 ${node.topBar}, var(--shadow-card)`
                          : 'var(--shadow-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                        <strong style={{ fontSize: 13.5, color: node.titleColor }}>{node.title}</strong>
                        <span style={{ fontSize: 11, color: node.roleColor }}>{node.role}</span>
                      </div>
                      <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                        {node.detail}
                      </p>
                      <div
                        className={node.footerMono ? 'mono' : undefined}
                        style={{
                          marginTop: 'auto',
                          paddingTop: 8,
                          borderTop: '1px solid var(--border-subtle)',
                          fontSize: 11,
                          color: node.footerColor,
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {node.footer}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* STEP 2: PICK A PROJECT */}
            {step === 2 && (
              <div data-testid="wizard-step-2" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <h2
                    style={{
                      margin: 0,
                      fontSize: 'var(--text-lg)',
                      fontWeight: 600,
                      letterSpacing: '-0.02em',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Choose where to start
                  </h2>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    Take a 2-minute guided tour in a resettable demo, or jump straight into your own repository (including Unity, Phaser, Three.js, MonoGame, Bevy, or Godot).
                  </p>
                </div>

                {projectsError && (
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
                        {projectsError}
                      </span>
                    </div>
                    {onRetryProjects && (
                      <button
                        type="button"
                        data-testid="welcome-projects-retry-btn"
                        className="ghost"
                        onClick={onRetryProjects}
                        style={{
                          fontSize: 12,
                          padding: '6px 12px',
                          border: '1px solid var(--border-strong)',
                          flexShrink: 0,
                        }}
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}

                {!projectsError && projectsLoading && bundledDemos.length === 0 && (
                  <div
                    style={{
                      padding: '14px 16px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 12.5,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    Loading local projects and bundled demos…
                  </div>
                )}

                {/* Primary Recommended Demo Card */}
                {cinderHopDemo && (
                  <div
                    style={{
                      padding: 16,
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--accent-border)',
                      boxShadow: 'var(--shadow-card)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 15, color: 'var(--text-primary)' }}>{cinderHopDemo.title}</strong>
                        <span className="badge-neutral">TS + Phaser</span>
                        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>Node.js only</span>
                      </div>
                      <span className="pill pill-edit">Recommended tour</span>
                    </div>
                    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      Opens with the non-blocking Quickstart checklist so you can hit <strong>Play</strong>, snap a
                      capture (<span className="kbd">\</span> or <span className="kbd">F10</span>), crop an issue, and try{' '}
                      <strong>Review &amp; Notes</strong> live.
                    </span>
                    <div>
                      <button
                        type="button"
                        data-testid="welcome-start-guided-btn"
                        className="primary"
                        onClick={() => void onStartGuidedDemo(cinderHopDemo)}
                        style={{ fontSize: 12.5, padding: '8px 16px' }}
                      >
                        Start Guided Test in Cinder Hop
                      </button>
                    </div>
                  </div>
                )}

                {/* Other Bundled Demos */}
                {otherDemos.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <span className="section-heading">Or explore another stack demo</span>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(176px, 1fr))', gap: 8 }}>
                      {otherDemos.map((demo) => {
                        const stackLabel = formatStackShort(demo.demo?.stack);
                        const readiness = getDemoReadiness(demo.demo?.stack);
                        return (
                          <button
                            key={demo.gameDir}
                            type="button"
                            className="ghost"
                            onClick={() => {
                              onboarding.completeWelcomeSetup();
                              void onSwitchProject(demo.gameDir);
                            }}
                            style={{
                              flexDirection: 'column',
                              alignItems: 'flex-start',
                              gap: 4,
                              padding: '10px 12px',
                              background: 'var(--bg-panel)',
                              border: '1px solid var(--border-subtle)',
                              borderRadius: 'var(--radius-sm)',
                              textAlign: 'left',
                            }}
                          >
                            <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>{demo.title}</strong>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              {stackLabel && (
                                <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{stackLabel}</span>
                              )}
                              {readiness && (
                                <span
                                  className="badge-neutral"
                                  title="All Studio tabs work without this runtime; install it to click Play."
                                  style={{ fontSize: 10, padding: '1px 6px', gap: 4 }}
                                >
                                  <span
                                    style={{
                                      width: 5,
                                      height: 5,
                                      borderRadius: '50%',
                                      background: 'var(--accent)',
                                    }}
                                  />
                                  {readiness.label}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Or Your Own Repo */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                    paddingTop: 12,
                    borderTop: '1px solid var(--border-subtle)',
                  }}
                >
                  <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Ready for your own codebase?</span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      data-testid="wizard-new-game-btn"
                      className="ghost"
                      onClick={onOpenNewGame}
                      style={{ fontSize: 12, padding: '6px 12px', border: '1px solid var(--border-strong)' }}
                    >
                      + Create New Game
                    </button>
                    <button
                      type="button"
                      data-testid="wizard-attach-btn"
                      className="ghost"
                      onClick={onOpenAttachProject}
                      style={{ fontSize: 12, padding: '6px 12px', border: '1px solid var(--border-strong)' }}
                    >
                      Attach Existing Repo
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Footer Navigation */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingTop: 16,
                borderTop: '1px solid var(--border-subtle)',
              }}
            >
              <div>
                {step > 1 ? (
                  <button
                    type="button"
                    data-testid="wizard-back-btn"
                    className="ghost"
                    onClick={() => onStepChange(1)}
                    style={{ fontSize: 12.5, padding: '6px 12px' }}
                  >
                    Back
                  </button>
                ) : (
                  <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    Step 1 of 2
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {step === 1 && (
                  <button
                    type="button"
                    data-testid="wizard-next-btn"
                    className="primary"
                    onClick={() => onStepChange(2)}
                    style={{ fontSize: 12.5, padding: '8px 16px' }}
                  >
                    Next: Pick a Project
                  </button>
                )}
                {step === 2 && (
                  <button
                    type="button"
                    data-testid="wizard-open-dashboard-btn"
                    className="ghost"
                    onClick={onboarding.completeWelcomeSetup}
                    style={{ fontSize: 12.5, padding: '6px 12px', color: 'var(--text-secondary)' }}
                  >
                    Open Studio
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
