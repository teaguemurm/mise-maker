import React, { useMemo, useState } from 'react';
import { copyPromptText } from '../shared/labSetupPrompts.ts';
import { buildMcpSnippets } from '../shared/mcpSnippets.ts';
import type { NewGameEngine, ProjectSummary } from '../shared/types.ts';
import { MiseMascot } from './MiseMascot.tsx';
import { MiseWordmark } from './MiseWordmark.tsx';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { OnboardingApi } from './useOnboarding.ts';
import { useTheme } from './useTheme.ts';

export const MISE_TAGLINE = "Add the director's touch to your agents";

export interface WelcomeSetupWizardProps {
  onboarding: OnboardingApi;
  mcpStatusApi: McpStatusApi;
  toolRoot?: string;
  bundledDemos: ProjectSummary[];
  onStartGuidedDemo: (project: ProjectSummary) => Promise<void>;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
}

type WizardStep = 1 | 2 | 3;
type McpTabId = 'claude' | 'http-json' | 'codex' | 'ask-agent' | 'stdio';

const WIZARD_STEPS: Array<{ num: WizardStep; label: string }> = [
  { num: 1, label: 'How it Works' },
  { num: 2, label: 'Connect Agent' },
  { num: 3, label: 'Pick a Project' },
];

const ARCHITECTURE_NODES = [
  {
    step: '01',
    title: 'Your Game Repo',
    accent: 'var(--text-primary)',
    files: 'studio.config.json · data/ · assets/ · docs/review_ledger.json',
    detail: 'Plain git-tracked files on disk — works with Phaser, Three.js, MonoGame, Bevy, or custom stacks.',
  },
  {
    step: '02',
    title: 'Mise Maker Studio',
    accent: 'var(--accent-text)',
    files: '▶ Play · \\ capture & crop · World gizmos · Tuning · Review Queue',
    detail: 'Tweak placement and data directly, audition assets, and flag runtime or visual bugs as you play.',
  },
  {
    step: '03',
    title: 'Your Coding Agent',
    accent: 'var(--accent-cyan)',
    files: 'Local MCP (/mcp) or Copy for Agent prompt',
    detail: 'Reads open crops & notes, fixes code, and marks re-review — only you hold the Approve gate.',
  },
] as const;

function formatStackShort(stack?: NewGameEngine): string | null {
  if (stack === 'phaser') return 'TS + Phaser';
  if (stack === 'three') return 'TS + Three.js';
  if (stack === 'monogame') return 'C# + MonoGame';
  if (stack === 'bevy') return 'Rust + Bevy';
  return null;
}

export const WelcomeSetupWizard: React.FC<WelcomeSetupWizardProps> = ({
  onboarding,
  mcpStatusApi,
  toolRoot,
  bundledDemos,
  onStartGuidedDemo,
  onSwitchProject,
  onOpenNewGame,
  onOpenAttachProject,
}) => {
  const [step, setStep] = useState<WizardStep>(1);
  const [mcpTab, setMcpTab] = useState<McpTabId>('claude');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { isLight, toggleTheme } = useTheme();

  const snippets = useMemo(
    () =>
      buildMcpSnippets({
        endpoint: mcpStatusApi.status?.endpoint,
        toolRoot,
      }),
    [mcpStatusApi.status?.endpoint, toolRoot]
  );

  const cinderHopDemo = bundledDemos.find((p) => p.project === 'cinder-hop');
  const otherDemos = bundledDemos.filter((p) => p.project !== 'cinder-hop');

  const mcpConnected = Boolean(mcpStatusApi.status?.connected);
  const clientLabel = mcpStatusApi.status?.lastClient?.name
    ? `${mcpStatusApi.status.lastClient.name}${
        mcpStatusApi.status.lastClient.version ? ` v${mcpStatusApi.status.lastClient.version}` : ''
      }`
    : null;

  const activeSnippet = useMemo(() => {
    switch (mcpTab) {
      case 'claude':
        return {
          label: 'Run in your terminal:',
          code: snippets.claudeHttpCmd,
          copyLabel: 'Copy Command',
        };
      case 'http-json':
        return {
          label: 'Add to your Cursor / Antigravity MCP config:',
          code: snippets.httpJsonConfig,
          copyLabel: 'Copy JSON',
        };
      case 'codex':
        return {
          label: 'Add to ~/.codex/config.toml:',
          code: snippets.codexTomlConfig,
          copyLabel: 'Copy TOML',
        };
      case 'ask-agent':
        return {
          label: 'Or simply paste this to your coding agent:',
          code: snippets.askAgentPrompt,
          copyLabel: 'Copy Message',
        };
      case 'stdio':
        return {
          label: 'Offline stdio fallback (works even when the studio is closed):',
          code: snippets.stdioJsonConfig,
          copyLabel: 'Copy Stdio JSON',
        };
    }
  }, [mcpTab, snippets]);

  const handleCopy = async (key: string, text: string) => {
    await copyPromptText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  };

  return (
    <div
      data-testid="welcome-screen"
      style={{
        height: '100%',
        overflowY: 'auto',
        background: 'var(--bg-base)',
        color: 'var(--text-primary)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        data-testid="welcome-setup-wizard"
        style={{
          width: 680,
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

        {/* Header */}
        <div
          style={{
            padding: '20px 26px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
            <MiseMascot mood={mcpConnected && step === 2 ? 'approve' : 'default'} size={48} title="Mise — Mise Maker Director Mouse" />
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

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="welcome-skip-to-dashboard-btn"
              className="ghost"
              onClick={onboarding.completeWelcomeSetup}
              style={{
                fontSize: 11.5,
                padding: '5px 10px',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              Skip to Dashboard →
            </button>
            <button
              type="button"
              data-testid="welcome-theme-toggle"
              className="ghost"
              onClick={toggleTheme}
              title={isLight ? 'Switch to Matte Slate (Dark)' : 'Switch to Poster Light (Light)'}
              style={{ fontSize: 11.5, padding: '5px 9px', border: '1px solid var(--border-subtle)' }}
            >
              {isLight ? '☾ Dark' : '☀ Light'}
            </button>
          </div>
        </div>

        {/* Stepper Bar */}
        <div
          style={{
            padding: '10px 26px',
            background: 'var(--bg-base)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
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
                onClick={() => setStep(s.num)}
                style={{
                  padding: '6px 10px',
                  justifyContent: 'flex-start',
                  gap: 8,
                  borderRadius: 'var(--radius-sm)',
                  background: active ? 'var(--bg-elevated)' : 'transparent',
                  border: `1px solid ${active ? 'var(--accent-cyan-border)' : 'transparent'}`,
                  color: active ? 'var(--text-primary)' : past ? 'var(--text-secondary)' : 'var(--text-muted)',
                }}
              >
                <span
                  className="mono"
                  style={{
                    width: 19,
                    height: 19,
                    borderRadius: 999,
                    fontSize: 10.5,
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    background: active
                      ? 'var(--accent-cyan)'
                      : past
                        ? 'var(--status-approved-soft)'
                        : 'var(--bg-elevated)',
                    color: active
                      ? 'var(--accent-ink)'
                      : past
                        ? 'var(--status-approved)'
                        : 'var(--text-muted)',
                    border: past ? '1px solid var(--status-approved-border)' : 'none',
                  }}
                >
                  {past ? '✓' : s.num}
                </span>
                <span style={{ fontSize: 12, fontWeight: active ? 600 : 500, whiteSpace: 'nowrap' }}>
                  {s.label}
                </span>
              </button>
            );
          })}
        </div>

        {/* Step Body */}
        <div
          style={{
            padding: '24px 26px',
            minHeight: 310,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 20,
          }}
        >
          {/* STEP 1: HOW IT WORKS */}
          {step === 1 && (
            <div data-testid="wizard-step-1" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 650, color: 'var(--text-primary)' }}>
                  A local studio companion for agent-built games
                </h2>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  Use Mise Maker alongside <strong>Claude Code</strong>, <strong>Cursor</strong>,{' '}
                  <strong>Codex</strong>, or <strong>Antigravity</strong> to inspect assets, tweak scenes directly,
                  and turn playtest captures into structured fixes.
                </p>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {ARCHITECTURE_NODES.map((node) => (
                  <div
                    key={node.step}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 12,
                    }}
                  >
                    <span
                      className="mono"
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: node.accent,
                        paddingTop: 2,
                        flexShrink: 0,
                      }}
                    >
                      {node.step}
                    </span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 13, color: node.accent }}>{node.title}</strong>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {node.files}
                        </span>
                      </div>
                      <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                        {node.detail}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* STEP 2: CONNECT AGENT (OPTIONAL) */}
          {step === 2 && (
            <div data-testid="wizard-step-2" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <h2 style={{ margin: 0, fontSize: 18, fontWeight: 650, color: 'var(--text-primary)' }}>
                    Connect your coding agent
                  </h2>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    Optional · Skip to use Copy Prompt
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  A local MCP server is already running alongside the studio. Wire it once so your agent can inspect
                  cropped captures, edit data, and queue fixes for your re-verification.
                </p>
              </div>

              {/* Live Connection Status Bar */}
              <div
                data-testid="wizard-mcp-status-bar"
                style={{
                  padding: '9px 12px',
                  borderRadius: 'var(--radius-md)',
                  background: mcpConnected ? 'var(--status-approved-soft)' : 'var(--bg-base)',
                  border: `1px solid ${mcpConnected ? 'var(--status-approved-border)' : 'var(--border-subtle)'}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: mcpConnected ? 'var(--status-approved)' : 'var(--accent-cyan)',
                    }}
                  />
                  <strong
                    data-testid="mcp-live-status-pill"
                    style={{
                      fontSize: 12,
                      color: mcpConnected ? 'var(--status-approved)' : 'var(--text-primary)',
                    }}
                  >
                    {mcpConnected
                      ? clientLabel
                        ? `Agent Connected (${clientLabel})`
                        : 'Agent Connected'
                      : 'Live on /mcp · Waiting for agent'}
                  </strong>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--accent-cyan)' }}>
                    {snippets.endpoint}
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void mcpStatusApi.refresh()}
                    title="Refresh live MCP connection status"
                    style={{ padding: '2px 6px', fontSize: 11 }}
                  >
                    ↻
                  </button>
                </div>
              </div>

              {/* Tabbed Single-Snippet Picker */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(
                    [
                      ['claude', 'Claude Code'],
                      ['http-json', 'Cursor / Antigravity'],
                      ['codex', 'Codex'],
                      ['ask-agent', 'Ask Agent'],
                      ['stdio', 'Stdio (Offline)'],
                    ] as Array<[McpTabId, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      data-testid={`wizard-mcp-tab-${id}`}
                      className={mcpTab === id ? 'active' : 'ghost'}
                      onClick={() => setMcpTab(id)}
                      style={{
                        fontSize: 11.5,
                        padding: '5px 10px',
                        border:
                          mcpTab === id
                            ? '1px solid var(--accent-border)'
                            : '1px solid var(--border-subtle)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div
                  style={{
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{activeSnippet.label}</span>
                  <pre
                    data-testid="wizard-mcp-code"
                    className="mono"
                    style={{
                      margin: 0,
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 11.5,
                      color: 'var(--text-primary)',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      lineHeight: 1.5,
                    }}
                  >
                    {activeSnippet.code}
                  </pre>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      data-testid="wizard-mcp-copy-btn"
                      className="primary"
                      onClick={() => void handleCopy(`tab-${mcpTab}`, activeSnippet.code)}
                      style={{ fontSize: 11.5, padding: '5px 12px' }}
                    >
                      {copiedKey === `tab-${mcpTab}` ? 'Copied ✓' : activeSnippet.copyLabel}
                    </button>
                    {mcpTab !== 'ask-agent' && (
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => void handleCopy('smoke', snippets.smokeTestPrompt)}
                        style={{
                          fontSize: 11.5,
                          padding: '5px 10px',
                          borderColor: 'var(--accent-cyan-border)',
                          color: 'var(--accent-cyan)',
                        }}
                      >
                        {copiedKey === 'smoke' ? 'Test Prompt Copied ✓' : 'Copy Test Prompt'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: PICK A PROJECT */}
          {step === 3 && (
            <div data-testid="wizard-step-3" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 650, color: 'var(--text-primary)' }}>
                  Choose where to start
                </h2>
                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  Take a 2-minute test drive in a bundled demo (easily resettable anytime), or jump straight into your
                  own project.
                </p>
              </div>

              {/* Primary Recommended Demo Card */}
              {cinderHopDemo && (
                <div
                  style={{
                    padding: 16,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--accent-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 15, color: 'var(--text-primary)' }}>{cinderHopDemo.title}</strong>
                      <span
                        className="mono"
                        style={{
                          fontSize: 10,
                          fontWeight: 600,
                          padding: '2px 7px',
                          borderRadius: 999,
                          background: 'var(--accent-cyan-soft)',
                          border: '1px solid var(--accent-cyan-border)',
                          color: 'var(--accent-cyan)',
                        }}
                      >
                        TS + Phaser · Node.js only
                      </span>
                    </div>
                    <span className="pill pill-approved" style={{ fontSize: 10.5 }}>Recommended Test Drive</span>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    Opens with the non-blocking Quickstart checklist so you can hit <strong>▶ Play</strong>, snap a
                    capture (<span className="kbd">\</span>), crop an issue, and try the Review Queue live.
                  </span>
                  <div>
                    <button
                      type="button"
                      data-testid="welcome-start-guided-btn"
                      className="primary"
                      onClick={() => void onStartGuidedDemo(cinderHopDemo)}
                      style={{ fontSize: 12.5, padding: '7px 14px' }}
                    >
                      Start Guided Test in Cinder Hop →
                    </button>
                  </div>
                </div>
              )}

              {/* Other Flagship Demos (Compact) */}
              {otherDemos.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', fontWeight: 600 }}>
                    Or explore another stack demo
                  </span>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 8 }}>
                    {otherDemos.map((demo) => {
                      const stackLabel = formatStackShort(demo.demo?.stack);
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
                            gap: 3,
                            padding: '9px 11px',
                            background: 'var(--bg-base)',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 'var(--radius-sm)',
                            textAlign: 'left',
                          }}
                        >
                          <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>{demo.title}</strong>
                          {stackLabel && (
                            <span className="mono" style={{ fontSize: 10, color: 'var(--accent-cyan)' }}>
                              {stackLabel}
                            </span>
                          )}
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
                  gap: 10,
                  flexWrap: 'wrap',
                  paddingTop: 6,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Ready for your own codebase?</span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    data-testid="wizard-new-game-btn"
                    className="ghost"
                    onClick={() => {
                      onboarding.completeWelcomeSetup();
                      onOpenNewGame();
                    }}
                    style={{ fontSize: 12, padding: '6px 11px', border: '1px solid var(--border-strong)' }}
                  >
                    + Create New Game
                  </button>
                  <button
                    type="button"
                    data-testid="wizard-attach-btn"
                    className="ghost"
                    onClick={() => {
                      onboarding.completeWelcomeSetup();
                      onOpenAttachProject();
                    }}
                    style={{ fontSize: 12, padding: '6px 11px', border: '1px solid var(--border-strong)' }}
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
              gap: 10,
              paddingTop: 14,
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <div>
              {step > 1 ? (
                <button
                  type="button"
                  data-testid="wizard-back-btn"
                  className="ghost"
                  onClick={() => setStep((s) => (s > 1 ? ((s - 1) as WizardStep) : s))}
                  style={{ fontSize: 12, padding: '6px 11px' }}
                >
                  ← Back
                </button>
              ) : (
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Step 1 of 3
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {step === 1 && (
                <button
                  type="button"
                  data-testid="wizard-next-btn"
                  className="primary"
                  onClick={() => setStep(2)}
                  style={{ fontSize: 12.5, padding: '7px 15px' }}
                >
                  Next: Connect Agent →
                </button>
              )}
              {step === 2 && (
                <>
                  {!mcpConnected && (
                    <button
                      type="button"
                      data-testid="wizard-skip-mcp-btn"
                      className="ghost"
                      onClick={() => setStep(3)}
                      style={{ fontSize: 12, padding: '6px 10px', color: 'var(--text-muted)' }}
                    >
                      Skip for now
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="wizard-next-btn"
                    className="primary"
                    onClick={() => setStep(3)}
                    style={{ fontSize: 12.5, padding: '7px 15px' }}
                  >
                    {mcpConnected ? 'Continue: Pick a Project →' : 'Next: Pick a Project →'}
                  </button>
                </>
              )}
              {step === 3 && (
                <button
                  type="button"
                  data-testid="wizard-open-dashboard-btn"
                  className="ghost"
                  onClick={onboarding.completeWelcomeSetup}
                  style={{ fontSize: 12, padding: '6px 11px', color: 'var(--text-secondary)' }}
                >
                  Open Project Dashboard →
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
