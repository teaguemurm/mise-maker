import { useCallback, useEffect, useState } from 'react';
import type { McpConnectionStatus } from '../shared/types.ts';

export interface McpStatusApi {
  status: McpConnectionStatus | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

export function useMcpStatus(pollIntervalMs = 4000): McpStatusApi {
  const [status, setStatus] = useState<McpConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const resp = await fetch('/api/mcp/status');
      if (resp.ok) {
        const data = (await resp.json()) as McpConnectionStatus;
        setStatus(data);
      }
    } catch {
      // ignore transient offline sidecar
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refresh();
    }, pollIntervalMs);
    return () => window.clearInterval(id);
  }, [pollIntervalMs, refresh]);

  return { status, loading, refresh };
}
