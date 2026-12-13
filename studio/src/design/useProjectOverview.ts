import { useCallback, useEffect, useState } from 'react';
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

  const refresh = useCallback(async () => {
    try {
      const resp = await fetch('/api/overview');
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as ProjectOverviewPayload;
      setOverview(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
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

  return { overview, loading, error, refresh, markSeen };
}
