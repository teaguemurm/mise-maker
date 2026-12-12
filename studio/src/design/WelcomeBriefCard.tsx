import React from 'react';
import type { ProjectSummary } from '../shared/types.ts';
import { McpConnectPanel } from './McpConnectPanel.tsx';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { OnboardingApi } from './useOnboarding.ts';

export interface WelcomeBriefCardProps {
  onboarding: OnboardingApi;
  mcpStatusApi: McpStatusApi;
  toolRoot?: string;
  cinderHopDemo?: ProjectSummary;
  onStartGuidedDemo?: (project: ProjectSummary) => Promise<void>;
}

const ARCHITECTURE_NODES = [
  {
    step: '01',
    title: 'Game Repo on Disk',
    accent: 'var(--text-primary)',
    files: 'studio.config.json · data/ · assets/ · docs/review_ledger.json',
    detail: 'Plain git-tracked files — zero proprietary engine lock-in.',
  },
  {
    step: '02',
    title: 'Local Studio + Sidecar',
    accent: 'var(--accent-text)',
    files: '▶ Play · \\ capture & crop · SSE scene sync · Review Queue',
    detail: 'Inspect assets, tune data, and flag playtest bugs in one place.',
  },
  {
    step: '03',
    title: 'Coding Agent (MCP / Prompt)',
    accent: 'var(--accent-cyan)',
    files: 'mise_status · review_get_queue · review_mark_addressed',
    detail: 'Reads crops & fixes code, marks re-review — never self-approves.',
  },
] as const;

export const WelcomeBriefCard: React.FC<WelcomeBriefCardProps> = ({
  onboarding,
  mcpStatusApi,
  toolRoot,
  cinderHopDemo,
  onStartGuidedDemo,
}) => {
  return (
    <section
      data-testid="welcome-onboarding-brief"
      aria-label="Developer Quickstart Brief"
      style={{
        padding: 14,
        borderRadius: 'var(--radius-md)',
        background: 'var(--bg-base)',
        border: '1px solid var(--accent-cyan-border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span
            className="mono"
            style={{
              fontSize: 10,
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.06em',
              padding: '2px 7px',
              borderRadius: 999,
              background: 'var(--accent-cyan-soft)',
              border: '1px solid var(--accent-cyan-border)',
              color: 'var(--accent-cyan)',
            }}
          >
            Start Here
          </span>
          <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>
            How Mise Maker Works (2-Minute Test Drive)
          </strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {onboarding.progress.completed > 0 && (
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              {onboarding.progress.completed}/{onboarding.progress.total} tried
            </span>
          )}
          <button
            type="button"
            data-testid="welcome-brief-hide-btn"
            className="ghost"
            onClick={onboarding.dismissWelcomeBrief}
            style={{ fontSize: 11, padding: '3px 8px', color: 'var(--text-muted)' }}
          >
            Hide brief
          </button>
        </div>
      </div>

      {/* 3-Node Mental Model Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(205px, 1fr))',
          gap: 8,
        }}
      >
        {ARCHITECTURE_NODES.map((node) => (
          <div
            key={node.step}
            style={{
              padding: '9px 11px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                {node.step}
              </span>
              <strong style={{ fontSize: 12, color: node.accent }}>{node.title}</strong>
            </div>
            <span
              className="mono"
              style={{
                fontSize: 10,
                color: 'var(--text-muted)',
                lineHeight: 1.4,
              }}
            >
              {node.files}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
              {node.detail}
            </span>
          </div>
        ))}
      </div>

      {/* Live MCP Setup Right on Welcome */}
      <McpConnectPanel
        status={mcpStatusApi.status}
        toolRoot={toolRoot}
        variant="compact"
        title="Wire Your Coding Agent (Optional — Live MCP)"
        onRefreshStatus={mcpStatusApi.refresh}
        dataTestId="welcome-mcp-panel"
      />

      {/* Recommended Guided Demo CTA */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          paddingTop: 2,
        }}
      >
        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          Fastest evaluation: open <strong>Cinder Hop</strong> (Node.js only), hit <strong>▶ Play</strong>, press{' '}
          <span className="kbd">\</span> to capture, crop an issue, and inspect <strong>Review Queue</strong>.
        </span>
        {cinderHopDemo && onStartGuidedDemo && (
          <button
            type="button"
            data-testid="welcome-start-guided-btn"
            className="primary"
            onClick={() => void onStartGuidedDemo(cinderHopDemo)}
            style={{ fontSize: 12, padding: '6px 12px', flexShrink: 0 }}
          >
            Start Guided Test in Cinder Hop →
          </button>
        )}
      </div>
    </section>
  );
};
