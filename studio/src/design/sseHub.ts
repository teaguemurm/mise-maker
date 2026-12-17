type SseMessageListener = (ev: MessageEvent<string>) => void;

interface SharedSseChannel {
  es: EventSource | null;
  listeners: Map<string, Set<SseMessageListener>>;
  boundEvents: Set<string>;
  reconnectTimer: number | null;
  retryDelayMs: number;
}

const channels = new Map<string, SharedSseChannel>();

function countChannelListeners(channel: SharedSseChannel): number {
  let total = 0;
  for (const set of channel.listeners.values()) total += set.size;
  return total;
}

function bindEventName(es: EventSource, channel: SharedSseChannel, eventName: string): void {
  if (channel.boundEvents.has(eventName)) return;
  channel.boundEvents.add(eventName);
  const dispatch = (ev: Event) => {
    const msgEv = ev as MessageEvent<string>;
    const bucket = channel.listeners.get(eventName);
    if (!bucket) return;
    for (const fn of Array.from(bucket)) {
      try {
        fn(msgEv);
      } catch {
        // isolate subscriber failures
      }
    }
  };
  if (eventName === 'message') {
    es.onmessage = dispatch;
  } else {
    es.addEventListener(eventName, dispatch);
  }
}

function attachEventSource(url: string, channel: SharedSseChannel): void {
  if (channel.es) {
    try {
      channel.es.close();
    } catch {
      // ignore close errors
    }
    channel.es = null;
  }
  channel.boundEvents.clear();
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
  for (const eventName of channel.listeners.keys()) {
    bindEventName(es, channel, eventName);
  }
  es.onerror = () => {
    // Only take over reconnection if the browser permanently closed the EventSource
    if (es.readyState !== EventSource.CLOSED) return;
    if (channels.get(url) !== channel || countChannelListeners(channel) === 0) return;
    channel.es = null;
    channel.boundEvents.clear();
    if (channel.reconnectTimer !== null) return;
    const delay = channel.retryDelayMs;
    channel.retryDelayMs = Math.min(delay * 2, 15000);
    channel.reconnectTimer = window.setTimeout(() => {
      channel.reconnectTimer = null;
      if (channels.get(url) === channel && countChannelListeners(channel) > 0) {
        attachEventSource(url, channel);
      }
    }, delay);
  };
}

/**
 * Ref-counted EventSource hub so multiple hooks/components listening to the same
 * SSE endpoint (e.g. `/api/ledger/events`, `/api/captures/events`, or `/api/scene/events`)
 * share a single HTTP/1.1 connection and never exhaust the browser's 6-connection-per-origin pool.
 */
export function subscribeSse(
  url: string,
  listener: SseMessageListener,
  eventName = 'message'
): () => void {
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
      listeners: new Map<string, Set<SseMessageListener>>(),
      boundEvents: new Set<string>(),
      reconnectTimer: null,
      retryDelayMs: 1000,
    };
    channels.set(url, channel);
    attachEventSource(url, channel);
  }

  let bucket = channel.listeners.get(eventName);
  if (!bucket) {
    bucket = new Set<SseMessageListener>();
    channel.listeners.set(eventName, bucket);
  }
  bucket.add(listener);
  if (channel.es) {
    bindEventName(channel.es, channel, eventName);
  }

  return () => {
    const active = channels.get(url);
    if (!active) return;
    const set = active.listeners.get(eventName);
    if (set) {
      set.delete(listener);
      if (set.size === 0) active.listeners.delete(eventName);
    }
    if (countChannelListeners(active) === 0) {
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
      active.boundEvents.clear();
      channels.delete(url);
    }
  };
}
