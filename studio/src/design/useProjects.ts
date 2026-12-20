import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AttachProjectRequest,
  CreateProjectRequest,
  CreateProjectResponse,
  InspectProjectResponse,
  ProjectsListPayload,
  ProjectSummary,
  RemoveProjectRequest,
  RemoveProjectResponse,
  ResetDemoResponse,
  StudioConfig,
  UnattachedSiblingFolder,
} from '../shared/types.ts';
import { openInAppFileBrowser } from './fileBrowserBridge.ts';
import { subscribeSse } from './sseHub.ts';

export interface ProjectsApi {
  projects: ProjectSummary[];
  unattachedSiblings: UnattachedSiblingFolder[];
  activeGameDir: string;
  defaultParentDir: string;
  defaultLocalLibraryPath: string;
  toolRoot: string;
  hideDemos: boolean;
  loading: boolean;
  switching: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  setHideDemos: (next: boolean) => Promise<void>;
  switchProject: (gameDir: string) => Promise<StudioConfig | null>;
  createProject: (req: CreateProjectRequest) => Promise<CreateProjectResponse>;
  inspectProject: (gameDir: string) => Promise<InspectProjectResponse>;
  attachProject: (
    req: AttachProjectRequest
  ) => Promise<{ config: StudioConfig; createdFiles: string[]; integrationPrompt: string }>;
  removeProject: (req: RemoveProjectRequest) => Promise<RemoveProjectResponse>;
  resetDemo: (gameDir: string) => Promise<ResetDemoResponse>;
  pickDirectory: (opts?: { prompt?: string; defaultPath?: string }) => Promise<string | null>;
  pickFile: (opts?: { prompt?: string; defaultPath?: string; extensions?: string[] }) => Promise<string | null>;
  pickFiles: (opts?: { prompt?: string; defaultPath?: string; extensions?: string[] }) => Promise<string[]>;
}

async function fetchProjectJson<T>(
  url: string,
  init: RequestInit | undefined,
  fallbackError: string
): Promise<{ resp: Response; data: T }> {
  let resp: Response;
  try {
    resp = await fetch(url, init);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not reach the Mise Maker server (${detail}). Make sure Mise Maker is running (\`npm start\`) and reload this page.`
    );
  }

  const text = await resp.text();
  if (!text.trim()) {
    if (!resp.ok) {
      throw new Error(
        `Mise Maker sidecar API is unreachable (HTTP ${resp.status}). Make sure the console is running (\`npm start\`) and try again.`
      );
    }
    throw new Error(`${fallbackError} (empty server response)`);
  }

  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    if (!resp.ok) {
      throw new Error(
        `Mise Maker sidecar API returned HTTP ${resp.status}. Make sure the console is running (\`npm start\`) and try again.`
      );
    }
    throw new Error(`${fallbackError} (invalid JSON response)`);
  }

  return { resp, data };
}

export async function pickDirectoryOnDisk(opts?: {
  prompt?: string;
  defaultPath?: string;
}): Promise<string | null> {
  const { resp, data } = await fetchProjectJson<{
    ok?: boolean;
    path?: string | null;
    cancelled?: boolean;
    error?: string;
  }>(
    '/api/system/pick-directory',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts || {}),
    },
    'Failed to open folder picker'
  );
  if (resp.status === 501) {
    const picked = await openInAppFileBrowser({
      mode: 'directory',
      prompt: opts?.prompt,
      defaultPath: opts?.defaultPath,
    });
    return picked?.[0] ?? null;
  }
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Failed to open folder picker (${resp.status})`);
  }
  if (data.cancelled || !data.path) return null;
  return data.path;
}

async function pickFileOnDisk(opts?: {
  prompt?: string;
  defaultPath?: string;
  extensions?: string[];
}): Promise<string | null> {
  const { resp, data } = await fetchProjectJson<{
    ok?: boolean;
    path?: string | null;
    cancelled?: boolean;
    error?: string;
  }>(
    '/api/system/pick-file',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts || {}),
    },
    'Failed to open file picker'
  );
  if (resp.status === 501) {
    const picked = await openInAppFileBrowser({
      mode: 'file',
      prompt: opts?.prompt,
      defaultPath: opts?.defaultPath,
      extensions: opts?.extensions,
    });
    return picked?.[0] ?? null;
  }
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Failed to open file picker (${resp.status})`);
  }
  if (data.cancelled || !data.path) return null;
  return data.path;
}

async function pickFilesOnDisk(opts?: {
  prompt?: string;
  defaultPath?: string;
  extensions?: string[];
}): Promise<string[]> {
  const { resp, data } = await fetchProjectJson<{
    ok?: boolean;
    path?: string | null;
    paths?: string[];
    cancelled?: boolean;
    error?: string;
  }>(
    '/api/system/pick-file',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(opts || {}), multiple: true }),
    },
    'Failed to open file picker'
  );
  if (resp.status === 501) {
    const picked = await openInAppFileBrowser({
      mode: 'files',
      prompt: opts?.prompt,
      defaultPath: opts?.defaultPath,
      extensions: opts?.extensions,
    });
    return picked ?? [];
  }
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `Failed to open file picker (${resp.status})`);
  }
  if (data.cancelled) return [];
  if (Array.isArray(data.paths) && data.paths.length > 0) return data.paths;
  return data.path ? [data.path] : [];
}

export const HIDE_DEMOS_STORAGE_KEY = 'mise-maker:hide-demos-in-switcher';

function readStoredHideDemos(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(HIDE_DEMOS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredHideDemos(next: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(HIDE_DEMOS_STORAGE_KEY, next ? '1' : '0');
    }
  } catch {
    // ignore storage restrictions
  }
}

export function useProjects(): ProjectsApi {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [unattachedSiblings, setUnattachedSiblings] = useState<UnattachedSiblingFolder[]>([]);
  const [activeGameDir, setActiveGameDir] = useState('');
  const [defaultParentDir, setDefaultParentDir] = useState('');
  const [defaultLocalLibraryPath, setDefaultLocalLibraryPath] = useState('');
  const [toolRoot, setToolRoot] = useState('');
  const [hideDemos, setHideDemosState] = useState<boolean>(readStoredHideDemos);
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingHideDemosWriteRef = useRef(false);
  const migratedHideDemosRef = useRef(false);
  const refreshSeqRef = useRef(0);
  const switchCountRef = useRef(0);
  const switchSeqRef = useRef(0);

  const persistHideDemos = useCallback(async (next: boolean): Promise<void> => {
    pendingHideDemosWriteRef.current = true;
    try {
      const { resp, data } = await fetchProjectJson<{
        ok?: boolean;
        hideDemos?: boolean;
        projects?: ProjectsListPayload;
        error?: string;
      }>(
        '/api/projects/preferences',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hideDemos: next }),
        },
        'Failed to save project preferences'
      );
      if (resp.ok && data.ok && typeof data.hideDemos === 'boolean') {
        setHideDemosState(data.hideDemos);
        writeStoredHideDemos(data.hideDemos);
        if (data.projects) {
          setProjects(data.projects.projects || []);
          setUnattachedSiblings(data.projects.unattachedSiblings || []);
          setActiveGameDir(data.projects.activeGameDir || '');
          setDefaultParentDir(data.projects.defaultParentDir || '');
          setDefaultLocalLibraryPath(data.projects.defaultLocalLibraryPath || '');
          setToolRoot(data.projects.toolRoot || '');
        }
      }
    } catch {
      // keep local preference even if sidecar is temporarily unreachable
    } finally {
      pendingHideDemosWriteRef.current = false;
    }
  }, []);

  const applyList = useCallback(
    (payload: ProjectsListPayload) => {
      setProjects(payload.projects || []);
      setUnattachedSiblings(payload.unattachedSiblings || []);
      setActiveGameDir(payload.activeGameDir || '');
      setDefaultParentDir(payload.defaultParentDir || '');
      setDefaultLocalLibraryPath(payload.defaultLocalLibraryPath || '');
      setToolRoot(payload.toolRoot || '');
      if (!pendingHideDemosWriteRef.current) {
        if (typeof payload.hideDemos === 'boolean') {
          setHideDemosState(payload.hideDemos);
          writeStoredHideDemos(payload.hideDemos);
        } else if (!migratedHideDemosRef.current && readStoredHideDemos()) {
          migratedHideDemosRef.current = true;
          void persistHideDemos(true);
        }
      }
    },
    [persistHideDemos]
  );

  const setHideDemos = useCallback(
    async (next: boolean): Promise<void> => {
      migratedHideDemosRef.current = true;
      setHideDemosState(next);
      writeStoredHideDemos(next);
      await persistHideDemos(next);
    },
    [persistHideDemos]
  );

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    setLoading(true);
    setError(null);
    const maxAttempts = 3;
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (seq !== refreshSeqRef.current) return;
        try {
          const { resp, data } = await fetchProjectJson<ProjectsListPayload & { error?: string }>(
            '/api/projects',
            undefined,
            'Failed to load projects'
          );
          if (seq !== refreshSeqRef.current) return;
          if (resp.ok) {
            applyList(data);
            return;
          }
          const retryable =
            resp.status === 500 || resp.status === 502 || resp.status === 503 || resp.status === 504;
          if (retryable && attempt < maxAttempts - 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 350 * (attempt + 1)));
            continue;
          }
          throw new Error(data.error || `Failed to load projects (${resp.status})`);
        } catch (err) {
          if (seq !== refreshSeqRef.current) return;
          const isTransientNetwork =
            err instanceof Error &&
            /unreachable|Could not reach|HTTP 50[0234]|ECONNREFUSED|Failed to fetch/i.test(err.message);
          if (isTransientNetwork && attempt < maxAttempts - 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 350 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      if (seq === refreshSeqRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (seq === refreshSeqRef.current) setLoading(false);
    }
  }, [applyList]);

  useEffect(() => {
    void refresh();
    let timer: number | null = null;
    const scheduleRefresh = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void refresh();
      }, 250);
    };
    const unsubscribe = subscribeSse('/api/ledger/events', (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string };
        if (
          msg.type &&
          msg.type !== 'connected' &&
          msg.type !== 'project_switched' &&
          msg.type !== 'logs_updated'
        ) {
          scheduleRefresh();
        }
      } catch {
        // ignore keepalive
      }
    });
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      unsubscribe();
    };
  }, [refresh]);

  const switchProject = useCallback(
    async (gameDir: string): Promise<StudioConfig | null> => {
      const seq = ++switchSeqRef.current;
      refreshSeqRef.current += 1; // supersede any in-flight list refresh
      switchCountRef.current += 1;
      setSwitching(true);
      setError(null);
      // Let React unmount the active tab and run AbortController cleanups before the sidecar swaps activeCtx
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      try {
        const { resp, data } = await fetchProjectJson<{
          config?: StudioConfig;
          projects?: ProjectsListPayload;
          error?: string;
        }>(
          '/api/projects/switch',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gameDir }),
          },
          'Failed to switch project'
        );
        if (!resp.ok || !data.config) {
          throw new Error(data.error || `Failed to switch project (${resp.status})`);
        }
        if (seq !== switchSeqRef.current) return null;
        if (data.projects) {
          applyList(data.projects);
        } else {
          await refresh();
        }
        return data.config;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (seq === switchSeqRef.current) setError(msg);
        throw new Error(msg);
      } finally {
        switchCountRef.current = Math.max(0, switchCountRef.current - 1);
        if (switchCountRef.current === 0) setSwitching(false);
      }
    },
    [applyList, refresh]
  );

  const createProject = useCallback(
    async (req: CreateProjectRequest): Promise<CreateProjectResponse> => {
      setError(null);
      const { resp, data } = await fetchProjectJson<
        CreateProjectResponse & {
          projects?: ProjectsListPayload;
          error?: string;
        }
      >(
        '/api/projects/create',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req),
        },
        'Failed to create project'
      );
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
    const { resp, data } = await fetchProjectJson<InspectProjectResponse & { error?: string }>(
      '/api/projects/inspect',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameDir }),
      },
      'Failed to inspect folder'
    );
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
        const { resp, data } = await fetchProjectJson<{
          config?: StudioConfig;
          projects?: ProjectsListPayload;
          createdFiles?: string[];
          integrationPrompt?: string;
          error?: string;
        }>(
          '/api/projects/attach',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(req),
          },
          'Failed to attach project'
        );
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

  const removeProject = useCallback(
    async (req: RemoveProjectRequest): Promise<RemoveProjectResponse> => {
      setSwitching(true);
      setError(null);
      try {
        const { resp, data } = await fetchProjectJson<RemoveProjectResponse & { error?: string }>(
          '/api/projects/remove',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(req),
          },
          'Failed to remove project'
        );
        if (!resp.ok || !data.ok) {
          throw new Error(data.error || `Failed to remove project (${resp.status})`);
        }
        if (data.projects) {
          applyList(data.projects);
        } else {
          await refresh();
        }
        return data;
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

  const resetDemo = useCallback(
    async (gameDir: string): Promise<ResetDemoResponse> => {
      setSwitching(true);
      setError(null);
      try {
        const { resp, data } = await fetchProjectJson<ResetDemoResponse & { error?: string }>(
          '/api/projects/reset-demo',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gameDir }),
          },
          'Failed to reset demo'
        );
        if (!resp.ok || !data.ok) {
          throw new Error(data.error || `Failed to reset demo (${resp.status})`);
        }
        if (data.projects) {
          applyList(data.projects);
        } else {
          await refresh();
        }
        return data;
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

  const pickDirectory = useCallback(
    (opts?: { prompt?: string; defaultPath?: string }) => pickDirectoryOnDisk(opts),
    []
  );

  const pickFile = useCallback(
    (opts?: { prompt?: string; defaultPath?: string; extensions?: string[] }) => pickFileOnDisk(opts),
    []
  );

  const pickFiles = useCallback(
    (opts?: { prompt?: string; defaultPath?: string; extensions?: string[] }) => pickFilesOnDisk(opts),
    []
  );

  return useMemo(
    () => ({
      projects,
      unattachedSiblings,
      activeGameDir,
      defaultParentDir,
      defaultLocalLibraryPath,
      toolRoot,
      hideDemos,
      loading,
      switching,
      error,
      refresh,
      setHideDemos,
      switchProject,
      createProject,
      inspectProject,
      attachProject,
      removeProject,
      resetDemo,
      pickDirectory,
      pickFile,
      pickFiles,
    }),
    [
      projects,
      unattachedSiblings,
      activeGameDir,
      defaultParentDir,
      defaultLocalLibraryPath,
      toolRoot,
      hideDemos,
      loading,
      switching,
      error,
      refresh,
      setHideDemos,
      switchProject,
      createProject,
      inspectProject,
      attachProject,
      removeProject,
      resetDemo,
      pickDirectory,
      pickFile,
      pickFiles,
    ]
  );
}
