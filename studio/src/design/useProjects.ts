import { useCallback, useEffect, useState } from 'react';
import type {
  CreateProjectRequest,
  CreateProjectResponse,
  ProjectsListPayload,
  ProjectSummary,
  StudioConfig,
} from '../shared/types.ts';

export interface ProjectsApi {
  projects: ProjectSummary[];
  activeGameDir: string;
  defaultParentDir: string;
  toolRoot: string;
  loading: boolean;
  switching: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  switchProject: (gameDir: string) => Promise<StudioConfig | null>;
  createProject: (req: CreateProjectRequest) => Promise<CreateProjectResponse>;
}

export function useProjects(): ProjectsApi {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeGameDir, setActiveGameDir] = useState('');
  const [defaultParentDir, setDefaultParentDir] = useState('');
  const [toolRoot, setToolRoot] = useState('');
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyList = useCallback((payload: ProjectsListPayload) => {
    setProjects(payload.projects || []);
    setActiveGameDir(payload.activeGameDir || '');
    setDefaultParentDir(payload.defaultParentDir || '');
    setToolRoot(payload.toolRoot || '');
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/projects');
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as ProjectsListPayload;
      applyList(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [applyList]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const switchProject = useCallback(
    async (gameDir: string): Promise<StudioConfig | null> => {
      setSwitching(true);
      setError(null);
      try {
        const resp = await fetch('/api/projects/switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ gameDir }),
        });
        const data = (await resp.json()) as {
          config?: StudioConfig;
          projects?: ProjectsListPayload;
          error?: string;
        };
        if (!resp.ok || !data.config) {
          throw new Error(data.error || `Failed to switch project (${resp.status})`);
        }
        if (data.projects) {
          applyList(data.projects);
        } else {
          await refresh();
        }
        return data.config;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        throw new Error(msg);
      } finally {
        setSwitching(false);
      }
    },
    [applyList, refresh]
  );

  const createProject = useCallback(
    async (req: CreateProjectRequest): Promise<CreateProjectResponse> => {
      setError(null);
      const resp = await fetch('/api/projects/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
      });
      const data = (await resp.json()) as CreateProjectResponse & {
        projects?: ProjectsListPayload;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Failed to create project (${resp.status})`);
      }
      if (data.projects) {
        applyList(data.projects);
      } else {
        await refresh();
      }
      return data;
    },
    [applyList, refresh]
  );

  return {
    projects,
    activeGameDir,
    defaultParentDir,
    toolRoot,
    loading,
    switching,
    error,
    refresh,
    switchProject,
    createProject,
  };
}
