import React, { useMemo, useState } from 'react';
import { copyPromptText } from '../shared/labSetupPrompts.ts';
import { buildMcpSnippets } from '../shared/mcpSnippets.ts';
import type { McpConnectionStatus } from '../shared/types.ts';

export interface McpConnectPanelProps {
  status: McpConnectionStatus | null;
  toolRoot?: string;
  gameDir?: string | null;
  variant?: 'compact' | 'full';
  title?: string;
  onRefreshStatus?: () => Promise<void>;
  dataTestId?: string;
}

export const McpConnectPanel: React.FC<McpConnectPanelProps> = ({
  status,
  toolRoot,
  gameDir,
  variant = 'full',
  title = 'Connect Your Agent (Local Bundled MCP)',
  onRefreshStatus,
  dataTestId,
}) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showStdio, setShowStdio] = useState(false);

  const snippets = useMemo(
    () =>
      buildMcpSnippets({
        endpoint: status?.endpoint,
        toolRoot,
        gameDir,
      }),
    [status?.endpoint, toolRoot, gameDir]
  );

  const handleCopy = async (key: string, text: string) => {
    await copyPromptText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  };

  const isConnected = Boolean(status?.connected);
  const clientLabel = status?.lastClient?.name
    ? `${status.lastClient.name}${status.lastClient.version ? ` v${status.lastClient.version}` : ''}`
    : null;
  const isCompact = variant === 'compact';

  return (
    <div
      data-testid={dataTestId || 'mcp-connect-panel'}
      style={{
        padding: isCompact ? '10px 12px' : 12,
        borderRadius: 'var(--radius-md)',
        background: isCompact ? 'var(--bg-elevated)' : 'var(--bg-panel)',
        border: `1px solid ${isConnected ? 'var(--status-approved-border)' : 'var(--border-subtle)'}`,
        display: 'flex',
        flexDirection: 'column',
        gap: isCompact ? 7 : 8,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', minWidth: 0 }}>
          <strong style={{ fontSize: isCompact ? 12 : 12.5 }}>{title}</strong>
          {isConnected ? (
            <span
              data-testid="mcp-live-status-pill"
              className="pill pill-approved"
              style={{ fontSize: 10.5, gap: 5 }}
            >
              <span>●</span>
              <span>{clientLabel ? `Agent Connected (${clientLabel})` : 'Agent Connected'}</span>
            </span>
          ) : (
            <span
              data-testid="mcp-live-status-pill"
              className="pill"
              style={{
                fontSize: 10.5,
                background: 'var(--accent-cyan-soft)',
                color: 'var(--accent-cyan)',
                borderColor: 'var(--accent-cyan-border)',
              }}
            >
              Live on /mcp · Waiting for agent
            </span>
          )}
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--accent-cyan)' }}>
            {snippets.endpoint}
          </span>
          {onRefreshStatus && (
            <button
              type="button"
              className="ghost"
              onClick={() => void onRefreshStatus()}
              title="Refresh live MCP connection status"
              style={{ padding: '1px 5px', fontSize: 11 }}
            >
              ↻
            </button>
          )}
        </div>
      </div>

      {!isCompact && (
        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
          Zero-dependency local MCP server launched automatically with the studio. Agents can inspect captures,
          tune data, run smoke checks, and mark fixes ready for <span className="mono">re-review</span> — while never
          self-approving human verdicts.
        </span>
      )}

      {isConnected && status?.lastToolCall && (
        <div
          className="mono"
          style={{
            fontSize: 10.5,
            color: 'var(--status-approved)',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <span>Last tool call: {status.lastToolCall.name}</span>
          <span>·</span>
          <span>
            {status.totalRequests} req{status.totalRequests === 1 ? '' : 's'}
          </span>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button
          type="button"
          className="primary"
          style={{ fontSize: 11, padding: '4px 9px' }}
          onClick={() => void handleCopy('claude-http', snippets.claudeHttpCmd)}
        >
          {copiedKey === 'claude-http' ? 'Copied ✓' : 'Copy Claude Code (HTTP)'}
        </button>
        <button
          type="button"
          className="ghost"
          style={{ fontSize: 11, padding: '4px 9px' }}
          onClick={() => void handleCopy('codex-toml', snippets.codexTomlConfig)}
        >
          {copiedKey === 'codex-toml' ? 'Copied ✓' : 'Copy Codex (TOML)'}
        </button>
        <button
          type="button"
          className="ghost"
          style={{ fontSize: 11, padding: '4px 9px' }}
          onClick={() => void handleCopy('http-json', snippets.httpJsonConfig)}
        >
          {copiedKey === 'http-json'
            ? 'Copied ✓'
            : isCompact
              ? 'Copy Cursor / Antigravity'
              : 'Copy HTTP MCP JSON (Cursor / Antigravity)'}
        </button>
        {!isCompact ? (
          <button
            type="button"
            className="ghost"
            style={{ fontSize: 11, padding: '4px 9px' }}
            onClick={() => void handleCopy('stdio-json', snippets.stdioJsonConfig)}
          >
            {copiedKey === 'stdio-json' ? 'Copied ✓' : 'Copy Stdio MCP JSON (Offline Fallback)'}
          </button>
        ) : (
          <button
            type="button"
            className="ghost"
            style={{ fontSize: 11, padding: '4px 8px', color: 'var(--text-muted)' }}
            onClick={() => setShowStdio((v) => !v)}
          >
            {showStdio ? 'Hide Stdio' : 'Stdio…'}
          </button>
        )}
        <button
          type="button"
          className="ghost"
          style={{
            fontSize: 11,
            padding: '4px 9px',
            borderColor: 'var(--accent-cyan-border)',
            color: 'var(--accent-cyan)',
          }}
          title="Copy a quick prompt to verify your agent can call mise_status and review_get_queue"
          onClick={() => void handleCopy('smoke-prompt', snippets.smokeTestPrompt)}
        >
          {copiedKey === 'smoke-prompt' ? 'Prompt Copied ✓' : 'Copy Test Prompt'}
        </button>
      </div>

      {isCompact && showStdio && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingTop: 4,
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            Need offline fallback when sidecar is stopped? Use <span className="mono">stdio</span> JSON:
          </span>
          <button
            type="button"
            className="ghost"
            style={{ fontSize: 10.5, padding: '3px 8px', flexShrink: 0 }}
            onClick={() => void handleCopy('stdio-json', snippets.stdioJsonConfig)}
          >
            {copiedKey === 'stdio-json' ? 'Copied ✓' : 'Copy Stdio JSON'}
          </button>
        </div>
      )}
    </div>
  );
};
