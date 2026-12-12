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

export type WizardStep = 1 | 2 | 3;

export interface WelcomeSetupWizardProps {
  onboarding: OnboardingApi;
  mcpStatusApi: McpStatusApi;
  toolRoot?: string;
  bundledDemos: ProjectSummary[];
  step: WizardStep;
  onStepChange: (step: WizardStep) => void;
  onStartGuidedDemo: (project: ProjectSummary) => Promise<void>;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
}

type McpTabId = 'claude' | 'http-json' | 'codex' | 'ask-agent' | 'stdio';

const WIZARD_STEPS: Array<{ num: WizardStep; label: string }> = [
  { num: 1, label: 'How it works' },
  { num: 2, label: 'Connect agent' },
  { num: 3, label: 'Pick a project' },
];

const LOOP_NODES = [
  {
    id: 'repo',
    title: 'Your game repo',
    role: 'Files on disk',
    topBar: undefined as string | undefined,
    titleColor: 'var(--text-primary)',
    roleColor: 'var(--text-tertiary)',
    detail: 'Plain git-tracked assets, JSON data, and review ledger. Works with Phaser, Three.js, MonoGame, Bevy, or custom stacks.',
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
    detail: 'Reads cropped captures and notes, edits code, and marks fixes ready for your sign-off. Agents never self-approve.',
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
  return null;
}

export const WelcomeSetupWizard: React.FC<WelcomeSetupWizardProps> = ({
  onboarding,
  mcpStatusApi,
  toolRoot,
  bundledDemos,
  step,
  onStepChange,
  onStartGuidedDemo,
  onSwitchProject,
  onOpenNewGame,
  onOpenAttachProject,
}) => {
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
          label: 'Add to your Cursor or Antigravity MCP config:',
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
          label: 'Or paste this message to your coding agent:',
          code: snippets.askAgentPrompt,
          copyLabel: 'Copy Message',
        };
      case 'stdio':
        return {
          label: 'Offline stdio fallback (works even when Studio is closed):',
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
              <MiseMascot
                mood={mcpConnected && step === 2 ? 'approve' : 'default'}
                size={48}
                title="Mise — Mise Maker Director Mouse"
              />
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
                style={{ fontSize: 12, padding: '6px 12px', border: '1px solid var(--border-subtle)' }}
              >
                {isLight ? '☾ Dark' : '☀ Light'}
              </button>
            </div>
          </header>

          {/* Stepper Bar (Canary Gold active step — never cyan) */}
          <div
            style={{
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
            {/* STEP 1: HOW IT WORKS (Unnumbered horizontal 3-node studio loop) */}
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
                    and turn playtest captures into structured fixes.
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

            {/* STEP 2: CONNECT AGENT (OPTIONAL — Blueprint Teal properly reserved for MCP) */}
            {step === 2 && (
              <div data-testid="wizard-step-2" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <h2
                      style={{
                        margin: 0,
                        fontSize: 'var(--text-lg)',
                        fontWeight: 600,
                        letterSpacing: '-0.02em',
                        color: 'var(--text-primary)',
                      }}
                    >
                      Connect your coding agent
                    </h2>
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      Optional — you can also copy prompts later
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    A local MCP server runs alongside Mise Maker so your agent can inspect cropped captures, edit data,
                    and mark fixes ready for your sign-off.
                  </p>
                </div>

                {/* Live Connection Status Bar */}
                <div
                  data-testid="wizard-mcp-status-bar"
                  style={{
                    padding: '10px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: mcpConnected ? 'var(--status-approved-soft)' : 'var(--accent-cyan-soft)',
                    border: `1px solid ${mcpConnected ? 'var(--status-approved-border)' : 'var(--accent-cyan-border)'}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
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
                        fontSize: 12.5,
                        color: mcpConnected ? 'var(--status-approved)' : 'var(--accent-cyan)',
                      }}
                    >
                      {mcpConnected
                        ? clientLabel
                          ? `Agent Connected (${clientLabel})`
                          : 'Agent Connected'
                        : 'Local MCP ready — waiting for agent'}
                    </strong>
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--accent-cyan)' }}>
                      {snippets.endpoint}
                    </span>
                    <button
                      type="button"
                      className="ghost icon-btn"
                      onClick={() => void mcpStatusApi.refresh()}
                      title="Refresh live MCP connection status"
                      style={{ fontSize: 12 }}
                    >
                      ↻
                    </button>
                  </div>
                </div>

                {/* Tabbed Single-Snippet Picker */}
                <div
                  style={{
                    padding: 16,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-elevated)',
                    boxShadow: 'var(--shadow-card)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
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
                          fontSize: 12,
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

                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{activeSnippet.label}</span>
                  <pre
                    data-testid="wizard-mcp-code"
                    className="mono"
                    style={{
                      margin: 0,
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 12,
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
                      style={{ fontSize: 12, padding: '6px 12px' }}
                    >
                      {copiedKey === `tab-${mcpTab}` ? 'Copied ✓' : activeSnippet.copyLabel}
                    </button>
                    {mcpTab !== 'ask-agent' && (
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => void handleCopy('smoke', snippets.smokeTestPrompt)}
                        style={{
                          fontSize: 12,
                          padding: '6px 10px',
                          borderColor: 'var(--accent-cyan-border)',
                          color: 'var(--accent-cyan)',
                        }}
                      >
                        {copiedKey === 'smoke' ? 'Test prompt copied ✓' : 'Copy Test Prompt'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* STEP 3: PICK A PROJECT */}
            {step === 3 && (
              <div data-testid="wizard-step-3" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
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
                    Take a 2-minute guided tour in a resettable demo, or jump straight into your own repository.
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
                      <span className="pill pill-approved">Recommended tour</span>
                    </div>
                    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      Opens with the non-blocking Quickstart checklist so you can hit <strong>Play</strong>, snap a
                      capture (<span className="kbd">\</span>), crop an issue, and try the Review Queue live.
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
                            {stackLabel && (
                              <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{stackLabel}</span>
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
                    onClick={() => onStepChange(step > 1 ? ((step - 1) as WizardStep) : step)}
                    style={{ fontSize: 12.5, padding: '6px 12px' }}
                  >
                    Back
                  </button>
                ) : (
                  <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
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
                    onClick={() => onStepChange(2)}
                    style={{ fontSize: 12.5, padding: '8px 16px' }}
                  >
                    Next: Connect Agent
                  </button>
                )}
                {step === 2 && (
                  <>
                    {!mcpConnected && (
                      <button
                        type="button"
                        data-testid="wizard-skip-mcp-btn"
                        className="ghost"
                        onClick={() => onStepChange(3)}
                        style={{ fontSize: 12, padding: '6px 12px', color: 'var(--text-tertiary)' }}
                      >
                        Skip for now
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="wizard-next-btn"
                      className="primary"
                      onClick={() => onStepChange(3)}
                      style={{ fontSize: 12.5, padding: '8px 16px' }}
                    >
                      {mcpConnected ? 'Continue: Pick a Project' : 'Next: Pick a Project'}
                    </button>
                  </>
                )}
                {step === 3 && (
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
