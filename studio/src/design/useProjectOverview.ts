import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectOverviewPayload } from '../shared/types.ts';

export interface ProjectOverviewApi {
  overview: ProjectOverviewPayload | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  markSeen: () => Promise<void>;
}

export function useProjectOverview(deps: {
  ledgerStamp?: string;
  mcpRequests?: number;
}): ProjectOverviewApi {
  const [overview, setOverview] = useState<ProjectOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const refresh = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;
    try {
      const resp = await fetch('/api/overview', { signal: controller.signal });
      if (seq !== seqRef.current || controller.signal.aborted) return;
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as ProjectOverviewPayload;
      if (seq !== seqRef.current || controller.signal.aborted) return;
      setOverview(data);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  const markSeen = useCallback(async () => {
    try {
      const resp = await fetch('/api/overview/seen', { method: 'POST' });
      if (resp.ok) {
        await refresh();
      }
    } catch {
      // ignore offline error
    }
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh, deps.ledgerStamp, deps.mcpRequests]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      seqRef.current += 1;
    };
  }, []);

  return useMemo(
    () => ({ overview, loading, error, refresh, markSeen }),
    [overview, loading, error, refresh, markSeen]
  );
}
