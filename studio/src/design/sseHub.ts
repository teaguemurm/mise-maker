type SseMessageListener = (ev: MessageEvent<string>) => void;

interface SharedSseChannel {
  es: EventSource | null;
  listeners: Set<SseMessageListener>;
  reconnectTimer: number | null;
  retryDelayMs: number;
}

const channels = new Map<string, SharedSseChannel>();

function attachEventSource(url: string, channel: SharedSseChannel): void {
  if (channel.es) {
    try {
      channel.es.close();
    } catch {
      // ignore close errors
    }
    channel.es = null;
  }
  let es: EventSource;
  try {
    es = new EventSource(url);
  } catch {
    return;
  }
  channel.es = es;
  es.onopen = () => {
    channel.retryDelayMs = 1000;
  };
  es.onmessage = (ev) => {
    for (const fn of Array.from(channel.listeners)) {
      try {
        fn(ev);
      } catch {
        // isolate subscriber failures
      }
    }
  };
  es.onerror = () => {
    // Only take over reconnection if the browser permanently closed the EventSource
    if (es.readyState !== EventSource.CLOSED) return;
    if (channels.get(url) !== channel || channel.listeners.size === 0) return;
    channel.es = null;
    if (channel.reconnectTimer !== null) return;
    const delay = channel.retryDelayMs;
    channel.retryDelayMs = Math.min(delay * 2, 15000);
    channel.reconnectTimer = window.setTimeout(() => {
      channel.reconnectTimer = null;
      if (channels.get(url) === channel && channel.listeners.size > 0) {
        attachEventSource(url, channel);
      }
    }, delay);
  };
}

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
  if (channel && channel.es && channel.es.readyState === EventSource.CLOSED && channel.reconnectTimer === null) {
    attachEventSource(url, channel);
  }
  if (!channel) {
    channel = {
      es: null,
      listeners: new Set<SseMessageListener>(),
      reconnectTimer: null,
      retryDelayMs: 1000,
    };
    channels.set(url, channel);
    attachEventSource(url, channel);
  }

  channel.listeners.add(listener);

  return () => {
    const active = channels.get(url);
    if (!active) return;
    active.listeners.delete(listener);
    if (active.listeners.size === 0) {
      if (active.reconnectTimer !== null) {
        window.clearTimeout(active.reconnectTimer);
        active.reconnectTimer = null;
      }
      if (active.es) {
        try {
          active.es.close();
        } catch {
          // ignore close failures
        }
        active.es = null;
      }
      channels.delete(url);
    }
  };
}
