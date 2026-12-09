import { useCallback, useEffect, useState } from 'react';
import type {
  AttachProjectRequest,
  CreateProjectRequest,
  CreateProjectResponse,
  InspectProjectResponse,
  ProjectsListPayload,
  ProjectSummary,
  StudioConfig,
  UnattachedSiblingFolder,
} from '../shared/types.ts';

export interface ProjectsApi {
  projects: ProjectSummary[];
  unattachedSiblings: UnattachedSiblingFolder[];
  activeGameDir: string;
  defaultParentDir: string;
  defaultLocalLibraryPath: string;
  toolRoot: string;
  loading: boolean;
  switching: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  switchProject: (gameDir: string) => Promise<StudioConfig | null>;
  createProject: (req: CreateProjectRequest) => Promise<CreateProjectResponse>;
  inspectProject: (gameDir: string) => Promise<InspectProjectResponse>;
  attachProject: (
    req: AttachProjectRequest
  ) => Promise<{ config: StudioConfig; createdFiles: string[]; integrationPrompt: string }>;
}

export function useProjects(): ProjectsApi {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [unattachedSiblings, setUnattachedSiblings] = useState<UnattachedSiblingFolder[]>([]);
  const [activeGameDir, setActiveGameDir] = useState('');
  const [defaultParentDir, setDefaultParentDir] = useState('');
  const [defaultLocalLibraryPath, setDefaultLocalLibraryPath] = useState('');
  const [toolRoot, setToolRoot] = useState('');
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyList = useCallback((payload: ProjectsListPayload) => {
    setProjects(payload.projects || []);
    setUnattachedSiblings(payload.unattachedSiblings || []);
    setActiveGameDir(payload.activeGameDir || '');
    setDefaultParentDir(payload.defaultParentDir || '');
    setDefaultLocalLibraryPath(payload.defaultLocalLibraryPath || '');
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

  const inspectProject = useCallback(async (gameDir: string): Promise<InspectProjectResponse> => {
    const resp = await fetch('/api/projects/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameDir }),
    });
    const data = (await resp.json()) as InspectProjectResponse & { error?: string };
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || `Failed to inspect folder (${resp.status})`);
    }
    return data;
  }, []);

  const attachProject = useCallback(
    async (
      req: AttachProjectRequest
    ): Promise<{ config: StudioConfig; createdFiles: string[]; integrationPrompt: string }> => {
      setSwitching(true);
      setError(null);
      try {
        const resp = await fetch('/api/projects/attach', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req),
        });
        const data = (await resp.json()) as {
          config?: StudioConfig;
          projects?: ProjectsListPayload;
          createdFiles?: string[];
          integrationPrompt?: string;
          error?: string;
        };
        if (!resp.ok || !data.config) {
          throw new Error(data.error || `Failed to attach project (${resp.status})`);
        }
        if (data.projects) {
          applyList(data.projects);
        } else {
          await refresh();
        }
        return {
          config: data.config,
          createdFiles: data.createdFiles || [],
          integrationPrompt: data.integrationPrompt || '',
        };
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

  return {
    projects,
    unattachedSiblings,
    activeGameDir,
    defaultParentDir,
    defaultLocalLibraryPath,
    toolRoot,
    loading,
    switching,
    error,
    refresh,
    switchProject,
    createProject,
    inspectProject,
    attachProject,
  };
}
