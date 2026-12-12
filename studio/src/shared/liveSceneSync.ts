import type { LiveSceneTransformPayload } from './types.ts';

let lastSentMs = 0;

/**
 * Push a live transform/property preview to the sidecar SSE broadcast
 * (and optionally forward to Bevy Remote). Safe fire-and-forget.
 */
export function broadcastLiveTransform(
  payload: LiveSceneTransformPayload,
  options?: { throttleMs?: number }
): void {
  const throttleMs = options?.throttleMs ?? 0;
  const now = performance.now();
  if (throttleMs > 0 && now - lastSentMs < throttleMs) return;
  lastSentMs = now;

  void fetch('/api/scene/live-transform', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, ts: Date.now() }),
  }).catch(() => {
    // Non-fatal if offline or game window closed
  });
}

/**
 * Save a structured JSON/RON data file back to disk via PUT /api/data/file.
 */
export async function saveStructuredDataFile(
  relPath: string,
  data: unknown,
  codecKind?: string
): Promise<void> {
  const resp = await fetch('/api/data/file', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: relPath,
      mode: 'structured',
      data,
      ...(codecKind ? { codecKind } : {}),
    }),
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(body || `Save failed (${resp.status})`);
  }
}
