import React, { useState } from 'react';
import { getOnboardingStepCopy, ONBOARDING_STEPS, type OnboardingStepId } from '../shared/onboarding.ts';
import type { StudioConfig } from '../shared/types.ts';
import { McpConnectPanel } from './McpConnectPanel.tsx';
import { MiseMascot } from './MiseMascot.tsx';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { OnboardingApi } from './useOnboarding.ts';

export interface OnboardingDrawerProps {
  config: StudioConfig;
  toolRoot?: string;
  onboarding: OnboardingApi;
  mcpStatusApi: McpStatusApi;
  isGameRunning: boolean;
  hasCaptureToast?: boolean;
  onPlayGame: () => Promise<void>;
  onOpenUnityEditor?: () => void;
  openingUnity?: boolean;
  onSelectTab: (tabId: string) => void;
  onOpenReviewQueue: () => void;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onOpenHotkeys: () => void;
}

export const OnboardingDrawer: React.FC<OnboardingDrawerProps> = ({
  config,
  toolRoot,
  onboarding,
  mcpStatusApi,
  isGameRunning,
  hasCaptureToast = false,
  onPlayGame,
  onOpenUnityEditor,
  openingUnity = false,
  onSelectTab,
  onOpenReviewQueue,
  onOpenNewGame,
  onOpenAttachProject,
  onOpenHotkeys,
}) => {
  const [mcpExpanded, setMcpExpanded] = useState(true);
  const [mentalModelOpen, setMentalModelOpen] = useState(false);

  const { state, progress } = onboarding;
  const mcpConnected = Boolean(mcpStatusApi.status?.connected);

  if (!state.drawerOpen) {
    if (state.workspacePromptDismissed || progress.allDone) {
      return null;
    }
    return (
      <div
        data-testid="onboarding-floating-pill"
        role="region"
        aria-label="Mise Maker Quickstart Prompt"
        style={{
          position: 'fixed',
          right: 12,
          bottom: hasCaptureToast ? 104 : 34,
          zIndex: 60,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          padding: '4px 8px',
          borderRadius: 999,
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          boxShadow: 'var(--shadow-popover)',
          maxWidth: 'calc(100vw - 24px)',
          transition: 'bottom 160ms var(--ease-out)',
        }}
      >
        <MiseMascot mood="inspect" size={20} />
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
          Quickstart
        </span>
        <span className="num" style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
          {progress.completed}/{progress.total}
        </span>
        <span
          title={mcpConnected ? 'MCP Agent Connected' : 'MCP Waiting for Agent'}
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: mcpConnected ? 'var(--accent-cyan)' : 'var(--text-muted)',
            flexShrink: 0,
          }}
        />
        <button
          type="button"
          data-testid="onboarding-pill-open-btn"
          className="primary"
          onClick={onboarding.openDrawer}
          style={{ fontSize: 11, padding: '3px 9px', borderRadius: 999 }}
        >
          Open Guide
        </button>
        <button
          type="button"
          data-testid="onboarding-pill-dismiss-btn"
          className="ghost"
          onClick={onboarding.dismissWorkspacePrompt}
          title="Dismiss prompt (reopen anytime from Quickstart in the left sidebar)"
          aria-label="Dismiss Quickstart prompt"
          style={{ padding: '2px 5px', fontSize: 11, color: 'var(--text-muted)' }}
        >
          ✕
        </button>
      </div>
    );
  }

  const renderStepActions = (stepId: OnboardingStepId) => {
    if (stepId === 'open-project') {
      return (
        <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
          Active: <strong style={{ color: 'var(--text-secondary)' }}>{config.title}</strong> ({config.project})
        </div>
      );
    }

    if (stepId === 'connect-mcp') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ghost"
              onClick={() => setMcpExpanded((v) => !v)}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              {mcpExpanded ? 'Hide MCP Snippets' : 'Show MCP Snippets'}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => onSelectTab('pipeline')}
              style={{ fontSize: 11, padding: '3px 8px', color: 'var(--text-muted)' }}
            >
              Settings (,)
            </button>
          </div>
          {mcpExpanded && (
            <McpConnectPanel
              status={mcpStatusApi.status}
              toolRoot={toolRoot}
              gameDir={config.gameDir}
              variant="compact"
              title="Local Bundled MCP"
              onRefreshStatus={mcpStatusApi.refresh}
              dataTestId="onboarding-mcp-panel"
            />
          )}
        </div>
      );
    }

    if (stepId === 'play-game') {
      if (config.engine === 'unity' && !config.commands?.play?.length && onOpenUnityEditor) {
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <button
              type="button"
              data-testid="onboarding-action-open-unity"
              className="primary"
              disabled={openingUnity}
              onClick={onOpenUnityEditor}
              style={{ fontSize: 11, padding: '3px 9px' }}
            >
              {openingUnity ? 'Opening Unity…' : 'Open in Unity ↗'}
            </button>
          </div>
        );
      }
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
          <button
            type="button"
            data-testid="onboarding-action-play"
            className={isGameRunning ? 'ghost' : 'primary'}
            disabled={isGameRunning}
            onClick={() => void onPlayGame()}
            style={{ fontSize: 11, padding: '3px 9px' }}
          >
            {isGameRunning ? '● Game Running' : '▶ Play'}
          </button>
        </div>
      );
    }

    if (stepId === 'capture-and-annotate') {
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
          <button
            type="button"
            data-testid="onboarding-action-captures"
            className="ghost"
            onClick={() => onSelectTab('captures')}
            style={{ fontSize: 11, padding: '3px 8px' }}
          >
            Open Captures
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => onSelectTab('assets')}
            style={{ fontSize: 11, padding: '3px 8px', color: 'var(--text-muted)' }}
          >
            Open Assets
          </button>
        </div>
      );
    }

    if (stepId === 'review-handoff') {
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
          <button
            type="button"
            data-testid="onboarding-action-review-notes"
            className="ghost"
            onClick={() => {
              onboarding.markAutoSteps({ 'review-handoff': true });
              onSelectTab('review');
            }}
            style={{
              fontSize: 11,
              padding: '3px 8px',
            }}
          >
            Open Review &amp; Notes (Q)
          </button>
          <button
            type="button"
            data-testid="onboarding-action-review-queue"
            className="ghost"
            onClick={onOpenReviewQueue}
            style={{
              fontSize: 11,
              padding: '3px 8px',
              color: 'var(--text-muted)',
            }}
          >
            Open Review Queue
          </button>
        </div>
      );
    }

    if (stepId === 'own-project') {
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
          <button
            type="button"
            data-testid="onboarding-action-new-game"
            className="ghost"
            onClick={onOpenNewGame}
            style={{ fontSize: 11, padding: '3px 8px' }}
          >
            + New Game
          </button>
          <button
            type="button"
            data-testid="onboarding-action-attach"
            className="ghost"
            onClick={onOpenAttachProject}
            style={{ fontSize: 11, padding: '3px 8px' }}
          >
            Attach Existing Repo
          </button>
        </div>
      );
    }

    return null;
  };

  return (
    <aside
      data-testid="onboarding-drawer"
      role="complementary"
      aria-label="Mise Maker Quickstart Guide"
      className="drawer-surface"
      style={{
        position: 'fixed',
        top: 44,
        bottom: 28,
        right: 0,
        width: 400,
        maxWidth: '94vw',
        zIndex: 65,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '12px 16px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <MiseMascot mood={progress.allDone ? 'approve' : 'inspect'} size={30} />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <strong style={{ fontSize: 13.5 }}>Quickstart</strong>
              <span
                data-testid="onboarding-progress-badge"
                className={`pill ${progress.allDone ? 'pill-approved' : 'pill-unreviewed'}`}
                style={{ fontSize: 10.5, padding: '1px 6px' }}
              >
                {progress.completed}/{progress.total}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 2 }}>
              {progress.allDone
                ? 'Core loop verified — ready to build.'
                : 'Stay here while you interact with the studio.'}
            </div>
          </div>
        </div>
        <button
          type="button"
          data-testid="onboarding-drawer-close-btn"
          className="ghost icon-btn"
          onClick={onboarding.closeDrawer}
          title="Close Quickstart Guide"
          aria-label="Close Quickstart Guide"
          style={{ fontSize: 12 }}
        >
          ✕
        </button>
      </div>

      {/* Progress Bar (Canary -> Emerald; never cyan) */}
      <div
        style={{
          height: 3,
          background: 'var(--bg-elevated)',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            height: '100%',
            width: `${progress.percent}%`,
            background: progress.allDone ? 'var(--status-approved)' : 'var(--accent)',
            transition: 'width 180ms var(--ease-out)',
          }}
        />
      </div>

      {/* Scrollable Content */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '12px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {/* Collapsible Mental Model */}
        <div
          style={{
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-base)',
            border: '1px solid var(--border-subtle)',
            overflow: 'hidden',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            className="ghost"
            onClick={() => setMentalModelOpen((v) => !v)}
            style={{
              width: '100%',
              justifyContent: 'space-between',
              padding: '7px 10px',
              borderRadius: 0,
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--text-secondary)',
            }}
          >
            <span>Mental Model: Files, Sidecar &amp; Human Gate</span>
            <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{mentalModelOpen ? '▾' : '▸'}</span>
          </button>
          {mentalModelOpen && (
            <div
              style={{
                padding: '0 10px 9px',
                fontSize: 11,
                color: 'var(--text-secondary)',
                lineHeight: 1.5,
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                borderTop: '1px solid var(--border-subtle)',
                paddingTop: 7,
              }}
            >
              <div>
                • <strong>Files on disk:</strong> <span className="mono">docs/review_ledger.json</span> stores every
                verdict, crop, and pin; <span className="mono">data/</span> &amp; <span className="mono">assets/</span>{' '}
                stay plain git files.
              </div>
              <div>
                • <strong>MCP boundary:</strong> Coding agents call <span className="mono">review_get_queue</span> and{' '}
                <span className="mono">review_mark_addressed</span> (moving items to{' '}
                <span className="mono">re-review</span>), but can <strong>never</strong> self-approve.
              </div>
              <div>
                • <strong>Self-mutating UI:</strong> Ask your agent to build game-specific tabs in{' '}
                <span className="mono">.mise-maker/tabs/*.tsx</span> — hot-reloaded live.
              </div>
            </div>
          )}
        </div>

        {/* Interactive Checklist */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}>
          {ONBOARDING_STEPS.map((step, index) => {
            const done = onboarding.isCompleted(step.id);
            const auto = onboarding.isAutoDetected(step.id);
            const copy = getOnboardingStepCopy(step, config);
            return (
              <div
                key={step.id}
                data-testid={`onboarding-step-${step.id}`}
                data-completed={done ? 'true' : 'false'}
                style={{
                  padding: '9px 10px',
                  borderRadius: 'var(--radius-md)',
                  background: done ? 'var(--status-approved-soft)' : 'var(--bg-elevated)',
                  border: `1px solid ${done ? 'var(--status-approved-border)' : 'var(--border-subtle)'}`,
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 9,
                }}
              >
                <button
                  type="button"
                  data-testid={`onboarding-toggle-${step.id}`}
                  onClick={() => onboarding.toggleStep(step.id)}
                  aria-pressed={done}
                  aria-label={`Mark "${step.title}" as ${done ? 'incomplete' : 'complete'}`}
                  title={done ? 'Click to uncheck' : 'Click to mark done'}
                  style={{
                    width: 20,
                    height: 20,
                    padding: 0,
                    marginTop: 1,
                    borderRadius: 5,
                    flexShrink: 0,
                    justifyContent: 'center',
                    fontSize: 11,
                    fontWeight: 700,
                    background: done ? 'var(--status-approved)' : 'var(--bg-input)',
                    color: done ? 'var(--status-approved-ink)' : 'var(--text-muted)',
                    border: `1px solid ${done ? 'var(--status-approved)' : 'var(--border-strong)'}`,
                  }}
                >
                  {done ? '✓' : index + 1}
                </button>
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <strong
                      style={{
                        fontSize: 12,
                        color: 'var(--text-primary)',
                        textDecoration: done ? 'line-through' : 'none',
                        opacity: done ? 0.85 : 1,
                      }}
                    >
                      {copy.title}
                    </strong>
                    {auto && (
                      <span
                        className="mono"
                        style={{
                          fontSize: 9.5,
                          color: 'var(--status-approved)',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        auto
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    {copy.summary}
                  </span>
                  {renderStepActions(step.id)}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Footer */}
      <div
        style={{
          padding: '8px 14px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--bg-rail)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          data-testid="onboarding-reset-btn"
          className="ghost"
          onClick={onboarding.resetChecklist}
          style={{ fontSize: 11, padding: '3px 7px', color: 'var(--text-muted)' }}
        >
          ↺ Reset Checklist
        </button>
        <button
          type="button"
          className="ghost"
          onClick={onOpenHotkeys}
          style={{ fontSize: 11, padding: '3px 7px', color: 'var(--text-secondary)' }}
        >
          Shortcuts <span className="kbd">?</span>
        </button>
      </div>
    </aside>
  );
};
