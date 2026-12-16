type SseMessageListener = (ev: MessageEvent<string>) => void;

interface SharedSseChannel {
  es: EventSource;
  listeners: Set<SseMessageListener>;
}

const channels = new Map<string, SharedSseChannel>();

/**
 * Ref-counted EventSource hub so multiple hooks/components listening to the same
 * SSE endpoint (e.g. `/api/ledger/events` or `/api/scene/events`) share a single
 * HTTP/1.1 connection and never exhaust the browser's 6-connection-per-origin pool.
 */
export function subscribeSse(url: string, listener: SseMessageListener): () => void {
  if (typeof EventSource === 'undefined') {
    return () => {};
  }

  let channel = channels.get(url);
  if (!channel) {
    let es: EventSource;
    try {
      es = new EventSource(url);
    } catch {
      return () => {};
    }
    const listeners = new Set<SseMessageListener>();
    es.onmessage = (ev) => {
      for (const fn of Array.from(listeners)) {
        try {
          fn(ev);
        } catch {
          // isolate subscriber failures
        }
      }
    };
    channel = { es, listeners };
    channels.set(url, channel);
  }

  channel.listeners.add(listener);

  return () => {
    const active = channels.get(url);
    if (!active) return;
    active.listeners.delete(listener);
    if (active.listeners.size === 0) {
      try {
        active.es.close();
      } catch {
        // ignore close failures
      }
      channels.delete(url);
    }
  };
}
