import React, { useMemo, useState } from 'react';
import { copyToClipboard } from '../shared/clipboard.ts';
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

type ClientPreset = 'claude-http' | 'http-json' | 'codex-toml' | 'stdio-json';

const CLIENT_OPTIONS: Array<{ id: ClientPreset; label: string; shortLabel: string }> = [
  { id: 'claude-http', label: 'Claude Code', shortLabel: 'Claude' },
  { id: 'http-json', label: 'Cursor / Antigravity', shortLabel: 'Cursor / AGY' },
  { id: 'codex-toml', label: 'Codex', shortLabel: 'Codex' },
  { id: 'stdio-json', label: 'Stdio (Offline)', shortLabel: 'Stdio' },
];

function formatApproxTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `~${(tokens / 1_000_000).toFixed(1)}M tok`;
  if (tokens >= 10_000) return `~${Math.round(tokens / 1000)}k tok`;
  if (tokens >= 1_000) return `~${(tokens / 1000).toFixed(1)}k tok`;
  return `~${tokens} tok`;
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
  const [client, setClient] = useState<ClientPreset>('claude-http');
  const [pinToProject, setPinToProject] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showSetupWhenConnected, setShowSetupWhenConnected] = useState(false);

  const snippets = useMemo(
    () =>
      buildMcpSnippets({
        endpoint: status?.endpoint,
        toolRoot,
        gameDir,
        pinToProject: pinToProject && client !== 'stdio-json',
      }),
    [status?.endpoint, toolRoot, gameDir, pinToProject, client]
  );

  const activeSnippet = useMemo(() => {
    if (client === 'claude-http') return snippets.claudeHttpCmd;
    if (client === 'codex-toml') return snippets.codexTomlConfig;
    if (client === 'stdio-json') return snippets.stdioJsonConfig;
    return snippets.httpJsonConfig;
  }, [client, snippets]);

  const handleCopy = async (key: string, text: string) => {
    await copyToClipboard(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  };

  const isConnected = Boolean(status?.connected);
  const clientLabel = status?.lastClient?.name
    ? `${status.lastClient.name}${status.lastClient.version ? ` v${status.lastClient.version.replace(/^v/i, '')}` : ''}`
    : null;
  const isCompact = variant === 'compact';
  const showControls = !isConnected || showSetupWhenConnected || isCompact;

  return (
    <div
      data-testid={dataTestId || 'mcp-connect-panel'}
      style={{
        padding: isCompact ? '10px 12px' : '14px 16px',
        borderRadius: 'var(--radius-md)',
        background: isCompact ? 'var(--bg-elevated)' : 'var(--bg-panel)',
        border: `1px solid ${isConnected ? 'var(--accent-cyan-border)' : 'var(--border-subtle)'}`,
        display: 'flex',
        flexDirection: 'column',
        gap: isCompact ? 8 : 10,
      }}
    >
      {/* Header Row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          <strong style={{ fontSize: isCompact ? 12 : 13, fontWeight: 600 }}>{title}</strong>
          {isConnected ? (
            <span
              data-testid="mcp-live-status-pill"
              className="pill pill-re-review"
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
                background: 'var(--bg-elevated)',
                color: 'var(--text-secondary)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              Waiting for agent
            </span>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            minWidth: 0,
            maxWidth: '100%',
            flex: '0 1 auto',
          }}
        >
          <span
            className="mono"
            title={snippets.endpoint}
            style={{
              fontSize: 11,
              color: 'var(--text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
              maxWidth: isCompact ? 220 : 380,
            }}
          >
            {snippets.endpoint}
          </span>
          {onRefreshStatus && (
            <button
              type="button"
              className="ghost icon-btn"
              onClick={() => void onRefreshStatus()}
              title="Refresh live MCP connection status"
              style={{ fontSize: 12, flexShrink: 0 }}
            >
              ↻
            </button>
          )}
          {!isCompact && isConnected && (
            <button
              type="button"
              className="ghost"
              onClick={() => setShowSetupWhenConnected((v) => !v)}
              style={{ fontSize: 11, padding: '2px 7px', color: 'var(--text-secondary)', flexShrink: 0 }}
            >
              {showSetupWhenConnected ? 'Hide setup' : 'Config ▾'}
            </button>
          )}
        </div>
      </div>

      {/* Quiet status line when connected, or short intro when waiting */}
      {isConnected && (status?.lastToolCall || (status?.totalRequests ?? 0) > 0) ? (
        <div
          data-testid="mcp-session-telemetry"
          className="mono"
          style={{ fontSize: 11, color: 'var(--text-tertiary)', display: 'flex', gap: 12, flexWrap: 'wrap' }}
        >
          {status?.lastToolCall && <span>Last call: {status.lastToolCall.name}</span>}
          <span>
            {status?.totalRequests ?? 0} request{(status?.totalRequests ?? 0) === 1 ? '' : 's'}
          </span>
          {(status?.telemetry?.approxResponseTokens ?? 0) > 0 && (
            <span
              title={`${status!.telemetry!.responseBytes.toLocaleString()} bytes returned across this session`}
            >
              {formatApproxTokens(status!.telemetry!.approxResponseTokens)} returned
            </span>
          )}
          {!isCompact && (status?.telemetry?.topTools?.length ?? 0) > 0 && (
            <span>
              Top:{' '}
              {status!.telemetry!.topTools
                .map((t) => `${t.name} (${t.calls})`)
                .join(', ')}
            </span>
          )}
        </div>
      ) : !isCompact && !isConnected ? (
        <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          Local MCP server runs automatically with the studio so your agent can inspect captures, tune data, and mark fixes ready for re-verify.
        </span>
      ) : null}

      {/* Unified Client Selector + Single Copy Action */}
      {showControls && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
            paddingTop: isConnected && !isCompact ? 6 : 0,
            borderTop: isConnected && !isCompact ? '1px solid var(--border-subtle)' : undefined,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              padding: 2,
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              flexWrap: 'wrap',
            }}
            role="tablist"
            aria-label="MCP client format"
          >
            {CLIENT_OPTIONS.map((opt) => {
              const active = client === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={active ? 'active' : 'ghost'}
                  onClick={() => setClient(opt.id)}
                  style={{
                    fontSize: 11,
                    padding: isCompact ? '3px 7px' : '3px 9px',
                    border: active ? '1px solid var(--accent-border)' : '1px solid transparent',
                  }}
                >
                  {isCompact ? opt.shortLabel : opt.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
            {gameDir && client !== 'stdio-json' && (
              <button
                type="button"
                role="switch"
                aria-checked={pinToProject}
                data-testid="mcp-pin-project-toggle"
                className={pinToProject ? 'active' : 'ghost'}
                title="Append ?gameDir= to the MCP URL so this agent stays scoped to this project without switching the Studio UI"
                onClick={() => setPinToProject((v) => !v)}
                style={{ fontSize: 11, padding: '3px 8px' }}
              >
                {pinToProject ? 'Pinned to project' : 'Pin to project'}
              </button>
            )}
            <button
              type="button"
              className={!isConnected ? 'primary' : ''}
              style={{ fontSize: 11.5, padding: '4px 11px' }}
              onClick={() => void handleCopy(client, activeSnippet)}
            >
              {copiedKey === client ? 'Copied ✓' : 'Copy Config'}
            </button>
            <button
              type="button"
              className="ghost"
              style={{ fontSize: 11.5, padding: '4px 9px' }}
              title="Copy a quick prompt to verify your agent can call mise_status and review_get_queue"
              onClick={() => void handleCopy('smoke-prompt', snippets.smokeTestPrompt)}
            >
              {copiedKey === 'smoke-prompt' ? 'Copied ✓' : 'Test Prompt'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
