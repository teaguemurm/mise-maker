import type { ResolvedStudioContext } from './config.ts';
import { validateLoopbackHttpUrl } from './security.ts';

export interface BrpProxyResponse {
  connected: boolean;
  url: string;
  result?: unknown;
  error?: string;
}

let nextRpcId = 1;

export async function callBevyRemote(
  ctx: ResolvedStudioContext,
  method: string,
  params?: unknown,
  timeoutMs = 2500
): Promise<BrpProxyResponse> {
  const rawUrl = (ctx.config.bevyRemoteUrl || '').trim();
  let url: string;
  try {
    url = validateLoopbackHttpUrl(rawUrl, 'bevyRemoteUrl');
  } catch (err) {
    return {
      connected: false,
      url: rawUrl,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: nextRpcId++,
      method,
      ...(params !== undefined ? { params } : {}),
    });
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: controller.signal,
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      return {
        connected: true,
        url,
        error: `Bevy Remote HTTP ${resp.status}${text ? `: ${text.slice(0, 160)}` : ''}`,
      };
    }
    const data = (await resp.json()) as { result?: unknown; error?: { message?: string } };
    if (data.error) {
      return { connected: true, url, error: data.error.message || JSON.stringify(data.error) };
    }
    return { connected: true, url, result: data.result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { connected: false, url, error: msg };
  } finally {
    clearTimeout(timer);
  }
}
