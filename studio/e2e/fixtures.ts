import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, Response } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_ROOT = path.resolve(__dirname, '..');
export const TOOL_ROOT = path.resolve(STUDIO_ROOT, '..');

export const E2E_API_PORT = Number(process.env.E2E_API_PORT || 4274);
export const E2E_UI_PORT = Number(process.env.E2E_UI_PORT || 5273);
export const E2E_API_URL = `http://127.0.0.1:${E2E_API_PORT}`;
export const E2E_UI_URL = `http://127.0.0.1:${E2E_UI_PORT}`;

export function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to bind ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

export interface TempProjectHandle {
  tmpRoot: string;
  gameDir: string;
  cleanup: () => void;
}

/**
 * Copies one of the bundled demo games into an isolated temp directory so E2E
 * tests never mutate `examples/`.
 */
const SKIP_EXAMPLE_COPY_DIRS = new Set(['node_modules', 'dist', 'bin', 'obj', 'Obj', 'Library', 'Temp', 'Logs', 'UserSettings', 'target', '.vite', '.godot']);

export function cloneExampleToTemp(
  slug: 'ashenvale-chronicles' | 'cinder-hop' | 'driftline' | 'ember-vale' | 'hexbound' | 'lantern-ward' | 'sunstone-keep'
): TempProjectHandle {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `mise-maker-pw-${slug}-`));
  const gameDir = path.join(tmpRoot, slug);
  const srcDir = path.join(TOOL_ROOT, 'examples', slug);
  fs.cpSync(srcDir, gameDir, {
    recursive: true,
    filter: (p) => {
      const rel = path.relative(srcDir, p);
      return !rel || !rel.split(path.sep).some((seg) => SKIP_EXAMPLE_COPY_DIRS.has(seg));
    },
  });
  const nm = path.join(srcDir, 'node_modules');
  if (fs.existsSync(nm)) {
    fs.symlinkSync(
      nm,
      path.join(gameDir, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
  }
  return {
    tmpRoot,
    gameDir,
    cleanup: () => {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

export async function switchSidecarProject(gameDir: string): Promise<void> {
  const resp = await fetch(`${E2E_API_URL}/api/projects/switch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gameDir }),
  });
  if (!resp.ok) {
    throw new Error(`Failed to switch E2E sidecar project to ${gameDir}: ${await resp.text()}`);
  }
}

let mcpSeq = 1;
let cachedSessionId: string | null = null;

export async function callMcp<T = unknown>(
  method: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  if (!cachedSessionId && method !== 'initialize') {
    await callMcp('initialize', {
      protocolVersion: '2025-03-26',
      clientInfo: { name: 'playwright-e2e', version: '1.0' },
    });
  }
  const resp = await fetch(`${E2E_API_URL}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cachedSessionId ? { 'Mcp-Session-Id': cachedSessionId } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: mcpSeq++,
      method,
      params,
    }),
  });
  if (!resp.ok) {
    throw new Error(`MCP HTTP ${resp.status}: ${await resp.text()}`);
  }
  const sid = resp.headers.get('mcp-session-id');
  if (sid) cachedSessionId = sid;
  const json = (await resp.json()) as { result?: T; error?: { code: number; message: string } };
  if (json.error) {
    throw new Error(`MCP RPC error ${json.error.code}: ${json.error.message}`);
  }
  return json.result as T;
}

export interface PageErrorTracker {
  pageErrors: string[];
  consoleErrors: string[];
  failedApiCalls: string[];
  assertClean: () => void;
}

/**
 * Watches for uncaught page errors, React/console errors, and unexpected HTTP >= 400
 * API calls (ignoring expected offline-Bevy/abort noises if explicitly allowed).
 */
export function attachErrorWatchers(
  page: Page,
  opts: { allowConsolePatterns?: RegExp[]; allowApiPatterns?: RegExp[] } = {}
): PageErrorTracker {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedApiCalls: string[] = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.stack || err.message || String(err));
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (opts.allowConsolePatterns?.some((re) => re.test(txt))) return;
      consoleErrors.push(txt);
    }
  });

  page.on('response', (resp: Response) => {
    const url = resp.url();
    if (!url.includes('/api/')) return;
    if (resp.status() >= 400) {
      const entry = `${resp.status()} ${resp.request().method()} ${new URL(url).pathname}`;
      if (opts.allowApiPatterns?.some((re) => re.test(entry))) return;
      failedApiCalls.push(entry);
    }
  });

  return {
    pageErrors,
    consoleErrors,
    failedApiCalls,
    assertClean() {
      const issues: string[] = [];
      if (pageErrors.length) issues.push(`pageErrors:\n${pageErrors.join('\n')}`);
      if (consoleErrors.length) issues.push(`consoleErrors:\n${consoleErrors.join('\n')}`);
      if (failedApiCalls.length) issues.push(`failedApiCalls:\n${failedApiCalls.join('\n')}`);
      if (issues.length) {
        throw new Error(`Browser page errors detected:\n${issues.join('\n\n')}`);
      }
    },
  };
}
