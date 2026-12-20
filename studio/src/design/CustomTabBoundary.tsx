import React from 'react';
import { copyToClipboard } from '../shared/clipboard.ts';
import { MiseMascot } from './MiseMascot.tsx';

interface ErrorPanelProps {
  tabId: string;
  file: string;
  kind: 'compile' | 'runtime';
  message: string;
  onRetry?: () => void;
}

export const CustomTabErrorCard: React.FC<ErrorPanelProps> = ({
  tabId,
  file,
  kind,
  message,
  onRetry,
}) => {
  const [copied, setCopied] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);
  React.useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const handleCopy = async () => {
    const prompt = [
      `Please fix the ${kind} error in my custom Mise Maker tab \`${file}\` (tab id: \`${tabId}\`):`,
      '',
      '```',
      message,
      '```',
      '',
      'Keep imports restricted to `react` and `@mise-maker/sdk` (see `docs/agent/CUSTOM_TABS.md`).',
    ].join('\n');
    const ok = await copyToClipboard(prompt);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div style={{ padding: 24, maxWidth: 820, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div
        style={{
          padding: 16,
          borderRadius: 'var(--radius-md)',
          background: 'var(--status-redo-soft)',
          border: '1px solid var(--status-redo-border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <MiseMascot mood="alarm" size={46} title="Mise dismayed by custom tab error" />
            <div style={{ minWidth: 0 }}>
              <strong style={{ color: 'var(--status-redo)', fontSize: 14 }}>
                Custom Tab {kind === 'compile' ? 'Compile' : 'Runtime'} Error
              </strong>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                {file}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="primary" onClick={() => void handleCopy()}>
              {copied ? 'Copied!' : 'Copy Error for Agent'}
            </button>
            {onRetry && (
              <button className="ghost" onClick={onRetry}>
                Retry
              </button>
            )}
          </div>
        </div>
        <pre
          className="mono"
          style={{
            margin: 0,
            padding: 12,
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-base)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-primary)',
            fontSize: 11.5,
            overflowX: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {message}
        </pre>
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
          Edit <span className="mono">{file}</span> and save — Mise Maker will automatically recompile and hot-reload this tab.
        </div>
      </div>
    </div>
  );
};

interface BoundaryProps {
  tabId: string;
  file: string;
  versionKey: number;
  children: React.ReactNode;
}

interface BoundaryState {
  error: Error | null;
}

export class CustomTabBoundary extends React.Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error): void {
    const message = error.stack || error.message || String(error);
    fetch('/api/custom-tabs/runtime-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tabId: this.props.tabId,
        file: this.props.file,
        message,
      }),
    }).catch(() => {
      // non-fatal if sidecar is temporarily unreachable
    });
  }

  componentDidUpdate(prevProps: BoundaryProps): void {
    if (prevProps.versionKey !== this.props.versionKey && this.state.error) {
      this.setState({ error: null });
      fetch(`/api/custom-tabs/runtime-error/${encodeURIComponent(this.props.tabId)}`, {
        method: 'DELETE',
      }).catch(() => {
        // non-fatal
      });
    }
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <CustomTabErrorCard
          tabId={this.props.tabId}
          file={this.props.file}
          kind="runtime"
          message={this.state.error.stack || this.state.error.message}
          onRetry={() => {
            this.setState({ error: null });
            fetch(`/api/custom-tabs/runtime-error/${encodeURIComponent(this.props.tabId)}`, {
              method: 'DELETE',
            }).catch(() => {});
          }}
        />
      );
    }
    return this.props.children;
  }
}
