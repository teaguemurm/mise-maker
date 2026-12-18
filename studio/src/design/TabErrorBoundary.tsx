import React from 'react';
import { copyToClipboard } from '../shared/clipboard.ts';
import type { FeedbackCrashContext } from '../shared/feedback.ts';

export interface TabErrorBoundaryProps {
  resetKey: string;
  tabLabel: string;
  onFallback?: () => void;
  fallbackLabel?: string;
  onReportBug?: (crash: FeedbackCrashContext) => void;
  children: React.ReactNode;
}

interface TabErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

export class TabErrorBoundary extends React.Component<TabErrorBoundaryProps, TabErrorBoundaryState> {
  state: TabErrorBoundaryState = { error: null, copied: false };
  private copyTimer: number | null = null;

  static getDerivedStateFromError(error: Error): Partial<TabErrorBoundaryState> {
    return { error };
  }

  componentDidUpdate(prevProps: TabErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null, copied: false });
    }
  }

  componentWillUnmount(): void {
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[Mise Maker] Tab "${this.props.tabLabel}" crashed:`, error, info.componentStack);
  }

  render(): React.ReactNode {
    const { error, copied } = this.state;
    if (!error) return this.props.children;

    const details = `${this.props.tabLabel} Error: ${error.message}\n${error.stack || ''}`.trim();

    return (
      <div
        data-testid="tab-error-boundary"
        style={{
          flex: 1,
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: 'var(--bg-base)',
        }}
      >
        <div
          style={{
            maxWidth: 560,
            width: '100%',
            background: 'var(--bg-panel)',
            border: '1px solid var(--status-redo-border)',
            borderRadius: 'var(--radius-lg)',
            padding: '20px 24px',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <strong style={{ fontSize: 14.5, color: 'var(--status-redo)' }}>
              {this.props.tabLabel} encountered a render error
            </strong>
            <span className="pill pill-redo" style={{ fontSize: 10 }}>
              Recovered
            </span>
          </div>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            The rest of Mise Maker is still running safely. You can reload this tab, copy the error for your agent, or
            switch to another workspace.
          </p>
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: 10,
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-terminal)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--log-error)',
              fontSize: 11,
              maxHeight: 160,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {error.message || String(error)}
          </pre>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="primary"
              onClick={() => this.setState({ error: null, copied: false })}
            >
              Reload Tab
            </button>
            <button
              type="button"
              onClick={() => {
                void copyToClipboard(details);
                this.setState({ copied: true });
                if (this.copyTimer !== null) window.clearTimeout(this.copyTimer);
                this.copyTimer = window.setTimeout(() => {
                  this.copyTimer = null;
                  this.setState({ copied: false });
                }, 1800);
              }}
            >
              {copied ? 'Error copied' : 'Copy Error'}
            </button>
            {this.props.onReportBug && (
              <button
                type="button"
                data-testid="tab-error-report-btn"
                onClick={() =>
                  this.props.onReportBug?.({
                    tabLabel: this.props.tabLabel,
                    message: error.message || String(error),
                    stack: error.stack,
                  })
                }
              >
                Report Studio Bug
              </button>
            )}
            {this.props.onFallback && (
              <button type="button" className="ghost" onClick={this.props.onFallback}>
                {this.props.fallbackLabel || 'Open Home'}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
