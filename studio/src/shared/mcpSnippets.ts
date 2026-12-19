export interface McpSnippetOptions {
  endpoint?: string | null;
  toolRoot?: string | null;
  gameDir?: string | null;
  pinToProject?: boolean;
}

export interface McpSnippetsBundle {
  endpoint: string;
  claudeHttpCmd: string;
  codexTomlConfig: string;
  httpJsonConfig: string;
  stdioJsonConfig: string;
  askAgentPrompt: string;
  smokeTestPrompt: string;
}

export const DEFAULT_MCP_HTTP_ENDPOINT = 'http://127.0.0.1:4174/mcp';

export function buildMcpSnippets(opts: McpSnippetOptions = {}): McpSnippetsBundle {
  const baseEndpoint = (opts.endpoint || DEFAULT_MCP_HTTP_ENDPOINT).trim() || DEFAULT_MCP_HTTP_ENDPOINT;
  const endpoint =
    opts.pinToProject && opts.gameDir
      ? `${baseEndpoint}${baseEndpoint.includes('?') ? '&' : '?'}gameDir=${encodeURIComponent(opts.gameDir)}`
      : baseEndpoint;
  const claudeHttpCmd = `claude mcp add --transport http mise-maker ${endpoint}`;
  const codexTomlConfig = `[mcp_servers.mise-maker]\nurl = "${endpoint}"`;
  const httpJsonConfig = JSON.stringify(
    { mcpServers: { 'mise-maker': { url: endpoint } } },
    null,
    2
  );
  const mcpEntryPath = opts.toolRoot
    ? `${opts.toolRoot.replace(/\/+$/, '')}/studio/server/mcp.ts`
    : 'mise-maker/studio/server/mcp.ts';
  const stdioArgs = ['--experimental-strip-types', mcpEntryPath];
  if (opts.gameDir) {
    stdioArgs.push('--game-dir', opts.gameDir);
  }
  const stdioJsonConfig = JSON.stringify(
    { mcpServers: { 'mise-maker': { command: 'node', args: stdioArgs } } },
    null,
    2
  );
  const askAgentPrompt = `Connect to the local Mise Maker MCP server at ${endpoint}, then call mise_status to verify the connection.`;
  const smokeTestPrompt =
    'Call `mise_status` and `review_get_queue` on the Mise Maker MCP server, then summarize the active project and any open review items.';

  return {
    endpoint,
    claudeHttpCmd,
    codexTomlConfig,
    httpJsonConfig,
    stdioJsonConfig,
    askAgentPrompt,
    smokeTestPrompt,
  };
}
