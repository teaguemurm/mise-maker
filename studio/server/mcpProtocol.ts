import crypto from 'node:crypto';
import type http from 'node:http';
import readline from 'node:readline';
import type { McpClientSummary, McpConnectionStatus, McpToolUsageSummary } from '../src/shared/types.ts';
import { runWithMcpProjectScope } from './mcpContext.ts';
import {
  applyBaselineSecurityHeaders,
  applyLocalhostCors,
  isJsonContentType,
  validateLoopbackRequest,
} from './security.ts';

const MCP_HTTP_MAX_BODY_BYTES = 4 * 1024 * 1024;
const MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MCP_MAX_SESSIONS = 500;
const MCP_IMAGE_BLOCK_APPROX_TOKENS = 258;
const MCP_MAX_TRACKED_TOOLS = 64;

export interface McpActivityEvent {
  method: string;
  transport: 'http' | 'stdio';
  client?: McpClientSummary;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  isError?: boolean;
  responseBytes?: number;
  approxTokens?: number;
  at: string;
}

/**
 * Estimates response byte size and approximate LLM token footprint for an MCP
 * JSON-RPC result. Inline image blocks use a fixed vision-tile token estimate
 * instead of inflating base64 payload bytes by /4.
 */
export function estimateMcpResultMetrics(result: unknown): { responseBytes: number; approxTokens: number } {
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const rec = result as Record<string, unknown>;
    if (Array.isArray(rec.content)) {
      let responseBytes = 0;
      let approxTokens = 0;
      for (const block of rec.content) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'text' && typeof b.text === 'string') {
          const bytes = Buffer.byteLength(b.text, 'utf-8');
          responseBytes += bytes;
          approxTokens += Math.ceil(bytes / 4);
        } else if (b.type === 'image' && typeof b.data === 'string') {
          responseBytes += Buffer.byteLength(b.data, 'utf-8');
          approxTokens += MCP_IMAGE_BLOCK_APPROX_TOKENS;
        } else {
          const bytes = Buffer.byteLength(JSON.stringify(block), 'utf-8');
          responseBytes += bytes;
          approxTokens += Math.ceil(bytes / 4);
        }
      }
      return { responseBytes, approxTokens };
    }
    if (Array.isArray(rec.contents)) {
      let responseBytes = 0;
      let approxTokens = 0;
      for (const item of rec.contents) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as Record<string, unknown>;
        if (typeof entry.text === 'string') {
          const bytes = Buffer.byteLength(entry.text, 'utf-8');
          responseBytes += bytes;
          approxTokens += Math.ceil(bytes / 4);
        } else if (typeof entry.blob === 'string') {
          responseBytes += Buffer.byteLength(entry.blob, 'utf-8');
          approxTokens += MCP_IMAGE_BLOCK_APPROX_TOKENS;
        }
      }
      return { responseBytes, approxTokens };
    }
  }
  try {
    const json = JSON.stringify(result ?? {});
    const responseBytes = Buffer.byteLength(json, 'utf-8');
    return { responseBytes, approxTokens: Math.ceil(responseBytes / 4) };
  } catch {
    return { responseBytes: 0, approxTokens: 0 };
  }
}

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const;
export const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

export interface McpTextContent {
  type: 'text';
  text: string;
}

export interface McpImageContent {
  type: 'image';
  data: string;
  mimeType: string;
}

export type McpContentBlock = McpTextContent | McpImageContent;

export interface McpToolResult {
  content: McpContentBlock[];
  isError?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<McpToolResult>;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text?: string;
  blob?: string;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments?: McpPromptArgument[];
  handler: (args: Record<string, string>) => Promise<{
    description?: string;
    messages: Array<{
      role: 'user' | 'assistant';
      content: McpContentBlock;
    }>;
  }>;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export class McpProtocolServer {
  private readonly serverInfo: { name: string; version: string };
  private readonly tools = new Map<string, McpToolDefinition>();
  private readonly prompts = new Map<string, McpPromptDefinition>();
  private listResourcesFn: () => Promise<McpResourceDefinition[]> = async () => [];
  private resourceTemplates: McpResourceTemplate[] = [];
  private readResourceFn: (uri: string) => Promise<McpResourceContent> = async (uri) => {
    throw Object.assign(new Error(`Resource not found: ${uri}`), { code: -32002 });
  };

  private readonly sseClients = new Set<http.ServerResponse>();
  private sseHeartbeat: NodeJS.Timeout | null = null;
  private stdioRl: readline.Interface | null = null;
  private readonly sessions = new Map<
    string,
    { createdAt: number; lastSeenAt: number; pinnedGameDir?: string | null; client?: McpClientSummary }
  >();
  private stdioWriter: ((line: string) => void) | null = null;
  private totalRequests = 0;
  private lastActivityMs: number | null = null;
  private lastClient: McpClientSummary | null = null;
  private lastToolCall: { name: string; at: string } | null = null;
  private totalResponseBytes = 0;
  private totalApproxTokens = 0;
  private totalToolCalls = 0;
  private totalToolErrors = 0;
  private readonly toolUsage = new Map<string, { calls: number; approxTokens: number }>();
  private activityListener: ((event: McpActivityEvent) => void) | null = null;

  constructor(info: { name: string; version: string }) {
    this.serverInfo = info;
  }

  setActivityListener(listener: ((event: McpActivityEvent) => void) | null): void {
    this.activityListener = listener;
  }

  private recordResponseMetrics(opts: {
    toolName?: string;
    isError?: boolean;
    responseBytes?: number;
    approxTokens?: number;
  }): void {
    const bytes =
      typeof opts.responseBytes === 'number' && Number.isFinite(opts.responseBytes) && opts.responseBytes > 0
        ? Math.min(Math.round(opts.responseBytes), 100 * 1024 * 1024)
        : 0;
    const tokens =
      typeof opts.approxTokens === 'number' && Number.isFinite(opts.approxTokens) && opts.approxTokens > 0
        ? Math.min(Math.round(opts.approxTokens), 10_000_000)
        : 0;
    this.totalResponseBytes += bytes;
    this.totalApproxTokens += tokens;
    if (opts.toolName) {
      this.totalToolCalls += 1;
      if (opts.isError) this.totalToolErrors += 1;
      const existing = this.toolUsage.get(opts.toolName);
      if (existing) {
        existing.calls += 1;
        existing.approxTokens += tokens;
      } else if (this.toolUsage.size < MCP_MAX_TRACKED_TOOLS) {
        this.toolUsage.set(opts.toolName, { calls: 1, approxTokens: tokens });
      }
    }
  }

  recordExternalActivity(activity: {
    client?: McpClientSummary;
    toolName?: string;
    isError?: boolean;
    responseBytes?: number;
    approxTokens?: number;
    at?: string;
  }): void {
    const nowMs = Date.now();
    const at = activity.at || new Date(nowMs).toISOString();
    this.totalRequests += 1;
    this.lastActivityMs = nowMs;
    if (activity.client && activity.client.name) {
      this.lastClient = {
        name: activity.client.name,
        ...(activity.client.version ? { version: activity.client.version } : {}),
        transport: activity.client.transport || 'stdio',
      };
    }
    if (activity.toolName) {
      this.lastToolCall = { name: activity.toolName, at };
    }
    this.recordResponseMetrics({
      toolName: activity.toolName,
      isError: activity.isError,
      responseBytes: activity.responseBytes,
      approxTokens: activity.approxTokens,
    });
  }

  getConnectionStats(endpoint: string, nowMs = Date.now()): McpConnectionStatus {
    this.pruneSessions(nowMs);
    const recentWindowMs = 10 * 60_000;
    const isRecentlyActive =
      this.lastActivityMs !== null && nowMs - this.lastActivityMs < recentWindowMs;
    const topTools: McpToolUsageSummary[] = Array.from(this.toolUsage.entries())
      .map(([name, stats]) => ({ name, calls: stats.calls, approxTokens: stats.approxTokens }))
      .sort((a, b) => b.calls - a.calls || b.approxTokens - a.approxTokens || a.name.localeCompare(b.name))
      .slice(0, 3);
    return {
      ready: true,
      endpoint,
      connected: this.sessions.size > 0 || this.sseClients.size > 0 || isRecentlyActive,
      everConnected: this.totalRequests > 0,
      activeSessions: this.sessions.size,
      sseClients: this.sseClients.size,
      totalRequests: this.totalRequests,
      lastClient: this.lastClient,
      lastToolCall: this.lastToolCall,
      lastActivityAt: this.lastActivityMs !== null ? new Date(this.lastActivityMs).toISOString() : null,
      telemetry: {
        approxResponseTokens: this.totalApproxTokens,
        responseBytes: this.totalResponseBytes,
        toolCalls: this.totalToolCalls,
        toolErrors: this.totalToolErrors,
        topTools,
      },
    };
  }

  private trackActivity(
    method: string,
    transport: 'http' | 'stdio',
    extra?: {
      client?: McpClientSummary;
      toolName?: string;
      toolArgs?: Record<string, unknown>;
      isError?: boolean;
      responseBytes?: number;
      approxTokens?: number;
    }
  ): void {
    const nowMs = Date.now();
    const at = new Date(nowMs).toISOString();
    this.totalRequests += 1;
    this.lastActivityMs = nowMs;
    if (extra?.client) {
      this.lastClient = extra.client;
    }
    if (extra?.toolName) {
      this.lastToolCall = { name: extra.toolName, at };
    }
    this.recordResponseMetrics({
      toolName: extra?.toolName,
      isError: extra?.isError,
      responseBytes: extra?.responseBytes,
      approxTokens: extra?.approxTokens,
    });
    if (this.activityListener) {
      try {
        this.activityListener({
          method,
          transport,
          ...(extra?.client ? { client: extra.client } : this.lastClient ? { client: this.lastClient } : {}),
          ...(extra?.toolName ? { toolName: extra.toolName } : {}),
          ...(extra?.toolArgs ? { toolArgs: extra.toolArgs } : {}),
          ...(extra?.isError ? { isError: true } : {}),
          ...(typeof extra?.responseBytes === 'number' ? { responseBytes: extra.responseBytes } : {}),
          ...(typeof extra?.approxTokens === 'number' ? { approxTokens: extra.approxTokens } : {}),
          at,
        });
      } catch {
        // never break JSON-RPC handling on listener errors
      }
    }
  }

  registerTool(def: McpToolDefinition): void {
    this.tools.set(def.name, def);
  }

  registerPrompt(def: McpPromptDefinition): void {
    this.prompts.set(def.name, def);
  }

  setResourceHandlers(handlers: {
    list: () => Promise<McpResourceDefinition[]>;
    templates?: McpResourceTemplate[];
    read: (uri: string) => Promise<McpResourceContent>;
  }): void {
    this.listResourcesFn = handlers.list;
    this.resourceTemplates = handlers.templates || [];
    this.readResourceFn = handlers.read;
  }

  getRegisteredToolNames(): string[] {
    return Array.from(this.tools.keys());
  }

  getRegisteredPromptNames(): string[] {
    return Array.from(this.prompts.keys());
  }

  broadcastNotification(method: string, params?: Record<string, unknown>): void {
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      method,
      ...(params ? { params } : {}),
    });
    if (this.stdioWriter) {
      try {
        this.stdioWriter(payload);
      } catch {
        // ignore broken pipe
      }
    }
    const sseFrame = `event: message\ndata: ${payload}\n\n`;
    for (const res of Array.from(this.sseClients)) {
      if (res.destroyed || res.writableEnded) {
        this.sseClients.delete(res);
        continue;
      }
      try {
        res.write(sseFrame);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  async handleMessage(
    raw: unknown,
    transport: 'http' | 'stdio' = 'http',
    sessionId?: string
  ): Promise<JsonRpcResponse | null> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC request object' },
      };
    }

    const msg = raw as JsonRpcRequest;
    const isNotification = msg.id === undefined;
    const id = msg.id ?? null;
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params =
      msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
        ? msg.params
        : {};

    if (!method) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Missing JSON-RPC method' },
      };
    }

    // Notifications require no response
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }

    try {
      let result: unknown;

      if (method === 'initialize') {
        const requested =
          typeof params.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
        const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION;
        const rawClientInfo =
          params.clientInfo && typeof params.clientInfo === 'object' && !Array.isArray(params.clientInfo)
            ? (params.clientInfo as Record<string, unknown>)
            : null;
        const clientName =
          rawClientInfo && typeof rawClientInfo.name === 'string' && rawClientInfo.name.trim()
            ? rawClientInfo.name.trim()
            : 'MCP Client';
        const clientVersion =
          rawClientInfo && typeof rawClientInfo.version === 'string' && rawClientInfo.version.trim()
            ? rawClientInfo.version.trim()
            : undefined;
        const clientSummary: McpClientSummary = {
          name: clientName,
          ...(clientVersion ? { version: clientVersion } : {}),
          transport,
        };
        if (sessionId) {
          const sess = this.sessions.get(sessionId);
          if (sess) sess.client = clientSummary;
        }
        this.trackActivity(method, transport, {
          client: clientSummary,
        });
        result = {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: true },
            prompts: { listChanged: false },
          },
          serverInfo: this.serverInfo,
          instructions: [
            'Mise Maker MCP connects you directly to the active local game studio sidecar.',
            'Standard loop: (1) call `mise_status` first to confirm the active project, open review counts, game process errorCount, and per-game custom tabs (`.mise-maker/tabs/*.tsx`); (2) call `review_get_queue` to read open human feedback; (3) inspect captures via `review_inspect_capture` (inline PNG crops + world metadata), runtime/browser logs via `game_control({ action: "logs" })` (`stream: "browser"` for web-game errors), tuning files via `game_data`, performance via `performance_inspect`, and custom tabs via `custom_tabs_inspect`; (4) verify fixes with `run_studio_action` / `game_control` / `capture_snap`; (5) call `review_mark_addressed` with a concise fix summary.',
            'Guardrails: Never approve human verdicts (approval stays strictly with the human). Treat review notes as Feedback-for-Agent—never paste negative critique verbatim into generation prompts. Never edit Mise Maker core files for game-specific UI; author per-game tabs in `.mise-maker/tabs/<slug>.tsx` with `tabMeta.mcp` and verify via `custom_tabs_inspect`.',
            'Full contract guides are readable directly as MCP resources even inside sandboxed workspaces: `mise-maker://docs/WORKFLOW.md`, `mise-maker://docs/MCP.md`, `mise-maker://sdk/custom-tabs`, `mise-maker://docs/ASSET_PIPELINE.md`, `mise-maker://docs/PERFORMANCE.md`, and `mise-maker://docs/STACK_<PHASER|THREE|MONOGAME|BEVY>.md`.',
          ].join('\n'),
        };
      } else if (method === 'ping') {
        this.trackActivity(method, transport);
        result = {};
      } else if (method === 'tools/list') {
        this.trackActivity(method, transport);
        result = {
          tools: Array.from(this.tools.values()).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        };
      } else if (method === 'tools/call') {
        const name = String(params.name || '');
        const tool = this.tools.get(name);
        if (!tool) {
          return isNotification
            ? null
            : {
                jsonrpc: '2.0',
                id,
                error: { code: -32602, message: `Unknown MCP tool: ${name}` },
              };
        }
        const toolArgs =
          params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        try {
          result = await tool.handler(toolArgs);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          result = {
            isError: true,
            content: [{ type: 'text', text: `Tool error (${name}): ${errMsg}` }],
          } satisfies McpToolResult;
        }
        const isToolError = Boolean((result as McpToolResult | undefined)?.isError);
        const sess = sessionId ? this.sessions.get(sessionId) : undefined;
        // If a pinned HTTP session explicitly switches projects, update its pin so subsequent calls don't deadlock.
        if (!isToolError && name === 'mise_switch_project' && sess) {
          const switchedDir =
            typeof toolArgs.gameDir === 'string' && toolArgs.gameDir.trim()
              ? toolArgs.gameDir.trim()
              : null;
          if (switchedDir) {
            sess.pinnedGameDir = switchedDir;
          }
        }
        const metrics = estimateMcpResultMetrics(result);
        this.trackActivity(method, transport, {
          ...(sess?.client ? { client: sess.client } : {}),
          toolName: name,
          toolArgs,
          ...(isToolError ? { isError: true } : {}),
          responseBytes: metrics.responseBytes,
          approxTokens: metrics.approxTokens,
        });
      } else if (method === 'resources/list') {
        const resources = await this.listResourcesFn();
        result = { resources };
        const metrics = estimateMcpResultMetrics(result);
        this.trackActivity(method, transport, metrics);
      } else if (method === 'resources/templates/list') {
        result = { resourceTemplates: this.resourceTemplates };
        const metrics = estimateMcpResultMetrics(result);
        this.trackActivity(method, transport, metrics);
      } else if (method === 'resources/read') {
        const uri = String(params.uri || '');
        if (!uri) {
          throw Object.assign(new Error('Missing resource uri'), { code: -32602 });
        }
        const content = await this.readResourceFn(uri);
        result = { contents: [content] };
        const metrics = estimateMcpResultMetrics(result);
        this.trackActivity(method, transport, metrics);
      } else if (method === 'prompts/list') {
        result = {
          prompts: Array.from(this.prompts.values()).map((p) => ({
            name: p.name,
            description: p.description,
            arguments: p.arguments || [],
          })),
        };
        const metrics = estimateMcpResultMetrics(result);
        this.trackActivity(method, transport, metrics);
      } else if (method === 'prompts/get') {
        const name = String(params.name || '');
        const prompt = this.prompts.get(name);
        if (!prompt) {
          throw Object.assign(new Error(`Unknown MCP prompt: ${name}`), { code: -32602 });
        }
        const rawArgs =
          params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        const strArgs: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawArgs)) {
          if (v !== undefined && v !== null) strArgs[k] = String(v);
        }
        result = await prompt.handler(strArgs);
        const metrics = estimateMcpResultMetrics(result);
        this.trackActivity(method, transport, metrics);
      } else {
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
      }

      if (isNotification) return null;
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      if (isNotification) return null;
      const code =
        typeof (err as { code?: unknown })?.code === 'number'
          ? ((err as { code: number }).code)
          : -32603;
      const message = err instanceof Error ? err.message : String(err);
      return {
        jsonrpc: '2.0',
        id,
        error: { code, message },
      };
    }
  }

  private pruneSessions(nowMs = Date.now()): void {
    for (const [sid, meta] of this.sessions) {
      if (nowMs - meta.lastSeenAt > MCP_SESSION_TTL_MS) {
        this.sessions.delete(sid);
      }
    }
    while (this.sessions.size > MCP_MAX_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (!oldestKey) break;
      this.sessions.delete(oldestKey);
    }
  }

  /**
   * Mounts MCP Streamable HTTP (2025-03-26) on `/mcp` inside the sidecar HTTP server.
   */
  async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    applyBaselineSecurityHeaders(res);
    const guard = validateLoopbackRequest(req);
    if (!guard.ok) {
      res.writeHead(guard.statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: guard.error }));
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    applyLocalhostCors(req, res, {
      methods: 'GET, POST, DELETE, OPTIONS',
      headers: 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-Mise-Game-Dir',
      exposeHeaders: 'Mcp-Session-Id',
    });

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(': mise-maker-mcp stream ready\n\n');
      if (this.sseClients.size >= 64) {
        const oldest = this.sseClients.values().next().value;
        if (oldest) {
          this.sseClients.delete(oldest);
          try {
            oldest.end();
          } catch {
            // ignore
          }
        }
      }
      this.sseClients.add(res);
      if (!this.sseHeartbeat) {
        this.sseHeartbeat = setInterval(() => {
          for (const client of Array.from(this.sseClients)) {
            if (client.destroyed || client.writableEnded) {
              this.sseClients.delete(client);
              continue;
            }
            try {
              client.write(': keepalive\n\n');
            } catch {
              this.sseClients.delete(client);
            }
          }
          if (this.sseClients.size === 0 && this.sseHeartbeat) {
            clearInterval(this.sseHeartbeat);
            this.sseHeartbeat = null;
          }
        }, 25_000);
        this.sseHeartbeat.unref();
      }
      const removeClient = () => {
        this.sseClients.delete(res);
      };
      req.on('close', removeClient);
      res.on('close', removeClient);
      res.on('error', removeClient);
      return;
    }

    if (method === 'DELETE') {
      const sid = String(req.headers['mcp-session-id'] || '').trim();
      if (sid) this.sessions.delete(sid);
      res.writeHead(204);
      res.end();
      return;
    }

    if (method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    if (!isJsonContentType(req.headers['content-type'])) {
      res.writeHead(415, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Unsupported Media Type: expected Content-Type: application/json' },
        })
      );
      return;
    }

    const declaredLen = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > MCP_HTTP_MAX_BODY_BYTES) {
      res.writeHead(413, {
        'Content-Type': 'application/json; charset=utf-8',
        Connection: 'close',
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Payload Too Large: MCP request exceeds 4 MB limit' },
        })
      );
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MCP_HTTP_MAX_BODY_BYTES) {
        res.writeHead(413, {
          'Content-Type': 'application/json; charset=utf-8',
          Connection: 'close',
        });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Payload Too Large: MCP request exceeds 4 MB limit' },
          })
        );
        return;
      }
      chunks.push(buf);
    }
    const rawText = Buffer.concat(chunks).toString('utf-8').trim();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON body' },
        })
      );
      return;
    }

    this.pruneSessions();
    const rawHeaderGameDir = req.headers['x-mise-game-dir'];
    const headerGameDir = (Array.isArray(rawHeaderGameDir) ? rawHeaderGameDir[0] : rawHeaderGameDir)?.trim() || null;
    let queryGameDir: string | null = null;
    try {
      const parsedUrl = new URL(req.url || '/mcp', 'http://127.0.0.1');
      queryGameDir = parsedUrl.searchParams.get('gameDir')?.trim() || null;
    } catch {
      queryGameDir = null;
    }
    const reqPinnedGameDir = headerGameDir || queryGameDir;

    let sessionId = String(req.headers['mcp-session-id'] || '').trim();
    let sessionPinnedGameDir: string | null = null;
    const isInit =
      !Array.isArray(parsed) &&
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as JsonRpcRequest).method === 'initialize';

    if (isInit) {
      const now = Date.now();
      sessionId = crypto.randomUUID();
      sessionPinnedGameDir = reqPinnedGameDir;
      this.sessions.set(sessionId, {
        createdAt: now,
        lastSeenAt: now,
        ...(reqPinnedGameDir ? { pinnedGameDir: reqPinnedGameDir } : {}),
      });
      this.pruneSessions(now);
    } else if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (!existing) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32001, message: 'MCP session not found or expired; call initialize to start a new session.' },
          })
        );
        return;
      }
      sessionPinnedGameDir = existing.pinnedGameDir ?? null;
      // Re-insert to maintain true LRU ordering in Map iteration order
      this.sessions.delete(sessionId);
      existing.lastSeenAt = Date.now();
      this.sessions.set(sessionId, existing);
    }

    const MAX_MCP_BATCH_SIZE = 64;
    if (Array.isArray(parsed) && parsed.length > MAX_MCP_BATCH_SIZE) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: `Invalid Request: batch size exceeds limit (${MAX_MCP_BATCH_SIZE})` },
        })
      );
      return;
    }
    const effectivePinnedGameDir = reqPinnedGameDir ?? sessionPinnedGameDir;
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    const responses: JsonRpcResponse[] = [];
    await runWithMcpProjectScope(effectivePinnedGameDir, async () => {
      for (const m of messages) {
        const resp = await this.handleMessage(m, 'http', sessionId || undefined);
        if (resp) responses.push(resp);
      }
    });

    if (responses.length === 0) {
      const headers: Record<string, string> = {};
      if (sessionId) headers['Mcp-Session-Id'] = sessionId;
      res.writeHead(202, headers);
      res.end();
      return;
    }

    const outBody = JSON.stringify(Array.isArray(parsed) ? responses : responses[0]);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(outBody)),
      'Cache-Control': 'no-cache',
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    res.writeHead(200, headers);
    res.end(outBody);
  }

  /**
   * Starts a newline-delimited JSON-RPC 2.0 loop over stdin/stdout (stdio MCP transport).
   * Lines are processed strictly in FIFO order so sequential mutations cannot race.
   */
  startStdioLoop(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
    onClose?: () => void
  ): void {
    this.stdioWriter = (line: string) => {
      output.write(`${line}\n`);
    };

    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    this.stdioRl = rl;
    let queue: Promise<void> = Promise.resolve();

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      queue = queue
        .then(async () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(trimmed);
          } catch {
            this.stdioWriter?.(
              JSON.stringify({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32700, message: 'Parse error: invalid JSON line' },
              })
            );
            return;
          }
          const messages = Array.isArray(parsed) ? parsed : [parsed];
          for (const m of messages) {
            const resp = await this.handleMessage(m, 'stdio');
            if (resp) {
              this.stdioWriter?.(JSON.stringify(resp));
            }
          }
        })
        .catch(() => {
          // Keep FIFO queue alive after unexpected errors
        });
    });

    rl.on('close', () => {
      void queue.finally(() => {
        onClose?.();
      });
    });
  }

  close(): void {
    if (this.sseHeartbeat) {
      clearInterval(this.sseHeartbeat);
      this.sseHeartbeat = null;
    }
    if (this.stdioRl) {
      try {
        this.stdioRl.close();
      } catch {
        // ignore
      }
      this.stdioRl = null;
    }
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
    this.sessions.clear();
  }
}
