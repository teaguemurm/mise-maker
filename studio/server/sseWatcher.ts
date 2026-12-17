import type http from 'node:http';
import { applyLocalhostCors } from './security.ts';

const DEFAULT_KEEPALIVE_MS = 25_000;
const MAX_SSE_CLIENTS = 64;

/**
 * Shared Server-Sent Events client hub with proper `req`/`res` error & close cleanup,
 * `destroyed`/`writableEnded` checks, an unref'd keepalive timer, and clean shutdown.
 */
export class SseClientHub {
  private readonly clients = new Set<http.ServerResponse>();
  private heartbeat: NodeJS.Timeout | null = null;
  private readonly keepaliveMs: number;

  constructor(keepaliveMs = DEFAULT_KEEPALIVE_MS) {
    this.keepaliveMs = keepaliveMs;
  }

  get size(): number {
    return this.clients.size;
  }

  add(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    initialEvent?: Record<string, unknown> | string,
    opts?: { cors?: boolean }
  ): void {
    if (opts?.cors) {
      applyLocalhostCors(req, res, { methods: 'GET, OPTIONS' });
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    if (typeof initialEvent === 'string') {
      res.write(initialEvent);
    } else if (initialEvent) {
      res.write(`data: ${JSON.stringify(initialEvent)}\n\n`);
    } else {
      res.write(': connected\n\n');
    }

    // Evict oldest client if cap exceeded
    if (this.clients.size >= MAX_SSE_CLIENTS) {
      const oldest = this.clients.values().next().value;
      if (oldest) {
        this.clients.delete(oldest);
        try {
          oldest.end();
        } catch {
          // ignore
        }
      }
    }

    this.clients.add(res);
    const cleanup = () => {
      this.clients.delete(res);
      this.maybeStopHeartbeat();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    this.ensureHeartbeat();
  }

  broadcast(payloadObj: Record<string, unknown>): void {
    if (this.clients.size === 0) return;
    this.broadcastRaw(`data: ${JSON.stringify(payloadObj)}\n\n`);
  }

  broadcastRaw(rawFrame: string): void {
    for (const client of Array.from(this.clients)) {
      if (client.destroyed || client.writableEnded) {
        this.clients.delete(client);
        continue;
      }
      try {
        client.write(rawFrame);
      } catch {
        this.clients.delete(client);
      }
    }
    this.maybeStopHeartbeat();
  }

  closeAll(): void {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const client of Array.from(this.clients)) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }

  private ensureHeartbeat(): void {
    if (this.heartbeat || this.clients.size === 0) return;
    this.heartbeat = setInterval(() => {
      this.broadcastRaw(': keepalive\n\n');
    }, this.keepaliveMs);
    this.heartbeat.unref();
  }

  private maybeStopHeartbeat(): void {
    if (this.clients.size === 0 && this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }
}
