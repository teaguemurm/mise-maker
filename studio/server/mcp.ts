import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { summarizeMcpToolArgs } from './activity.ts';
import { HttpProxyMcpBackend } from './mcpBackend.ts';
import { createMiseMcpServer } from './mcpServer.ts';

function parseArg(argv: string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return undefined;
}

const argv = process.argv.slice(2);
const apiUrl = (
  parseArg(argv, '--api-url') ||
  process.env.MISE_API_URL ||
  'http://127.0.0.1:4174'
).replace(/\/+$/, '');
const explicitGameDirRaw = parseArg(argv, '--game-dir') || process.env.STUDIO_GAME_DIR;
const gameDir = explicitGameDirRaw
  ? path.resolve(explicitGameDirRaw.replace(/^~(?=[/\\]|$)/, os.homedir()))
  : null;

const backend = new HttpProxyMcpBackend({ apiUrl, gameDir });
const mcpServer = createMiseMcpServer(backend);

function reportStdioActivity(event: {
  client?: { name: string; version?: string; transport: 'http' | 'stdio' };
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  isError?: boolean;
  responseBytes?: number;
  approxTokens?: number;
}): void {
  try {
    const parsed = new URL(`${apiUrl}/api/mcp/activity`);
    const toolArgsSummary =
      event.toolName && event.toolArgs ? summarizeMcpToolArgs(event.toolName, event.toolArgs) : undefined;
    const argGameDir =
      typeof event.toolArgs?.gameDir === 'string' && event.toolArgs.gameDir.trim()
        ? event.toolArgs.gameDir.trim()
        : null;
    const effectiveGameDir = argGameDir || backend.getCurrentGameDir() || gameDir;
    const payload = JSON.stringify({
      ...(event.client ? { client: event.client } : {}),
      ...(effectiveGameDir ? { gameDir: effectiveGameDir } : {}),
      ...(event.toolName ? { toolName: event.toolName } : {}),
      ...(toolArgsSummary ? { toolArgsSummary } : {}),
      ...(event.isError ? { isError: true } : {}),
      ...(typeof event.responseBytes === 'number' ? { responseBytes: event.responseBytes } : {}),
      ...(typeof event.approxTokens === 'number' ? { approxTokens: event.approxTokens } : {}),
    });
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: parsed.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        timeout: 1500,
      },
      (res) => {
        res.resume();
      }
    );
    req.on('error', () => {
      // ignore offline sidecar
    });
    req.on('timeout', () => {
      req.destroy();
    });
    req.end(payload);
  } catch {
    // ignore invalid URL or offline sidecar
  }
}

mcpServer.setActivityListener((event) => {
  if (event.method === 'initialize' || event.method === 'tools/call') {
    reportStdioActivity(event);
  }
});

// Subscribe to sidecar custom-tabs SSE so connected MCP clients receive
// notifications/resources/list_changed whenever .mise-maker/tabs/*.tsx changes.
let sseReq: http.ClientRequest | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let reconnectDelayMs = 5000;
let closed = false;

function connectCustomTabEvents(): void {
  if (closed) return;
  try {
    const parsed = new URL(`${apiUrl}/api/custom-tabs/events`);
    sseReq = http.get(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: parsed.pathname,
        headers: { Accept: 'text/event-stream' },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          // Back off longer when sidecar is in launcher mode (409) or offline.
          scheduleReconnect(res.statusCode === 409 ? Math.min(reconnectDelayMs * 2, 60_000) : undefined);
          return;
        }
        reconnectDelayMs = 5000;
        let buf = '';
        const MAX_SSE_BUF = 256 * 1024;
        res.on('data', (chunk) => {
          buf += String(chunk);
          if (buf.length > MAX_SSE_BUF) {
            buf = buf.slice(buf.length - MAX_SSE_BUF);
          }
          let idx: number;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            if (frame.includes('"type":"changed"')) {
              mcpServer.broadcastNotification('notifications/resources/list_changed');
            }
          }
        });
        res.on('end', () => scheduleReconnect());
        res.on('error', () => scheduleReconnect());
      }
    );
    sseReq.on('error', () => {
      scheduleReconnect();
    });
  } catch {
    scheduleReconnect();
  }
}

function scheduleReconnect(nextDelayMs?: number): void {
  if (closed || reconnectTimer) return;
  if (typeof nextDelayMs === 'number') {
    reconnectDelayMs = nextDelayMs;
  } else {
    reconnectDelayMs = Math.min(Math.round(reconnectDelayMs * 1.5), 60_000);
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectCustomTabEvents();
  }, reconnectDelayMs);
  reconnectTimer.unref?.();
}

connectCustomTabEvents();

const shutdown = () => {
  if (closed) return;
  closed = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (sseReq) sseReq.destroy();
  mcpServer.close();
  process.exit(0);
};

mcpServer.startStdioLoop(process.stdin, process.stdout, () => {
  shutdown();
});

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
