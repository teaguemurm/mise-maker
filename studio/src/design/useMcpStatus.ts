import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { McpConnectionStatus } from '../shared/types.ts';

export interface McpStatusApi {
  status: McpConnectionStatus | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

export function useMcpStatus(pollIntervalMs = 4000): McpStatusApi {
  const [status, setStatus] = useState<McpConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const lastJsonRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const resp = await fetch('/api/mcp/status');
      if (resp.ok && mountedRef.current) {
        const data = (await resp.json()) as McpConnectionStatus;
        const json = JSON.stringify(data);
        if (json !== lastJsonRef.current) {
          lastJsonRef.current = json;
          setStatus(data);
        }
      }
    } catch {
      // ignore transient offline sidecar
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refresh();
    }, pollIntervalMs);
    const onVis = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void refresh();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [pollIntervalMs, refresh]);

  return useMemo(() => ({ status, loading, refresh }), [status, loading, refresh]);
}
