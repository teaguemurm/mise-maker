export type FileBrowserMode = 'directory' | 'file' | 'files';

export interface FileBrowserRequest {
  mode: FileBrowserMode;
  prompt?: string;
  defaultPath?: string;
  extensions?: string[];
}

export interface BrowseFsEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  size?: number;
  hasStudioConfig?: boolean;
}

export interface BrowseFsResult {
  ok: true;
  currentPath: string;
  parentPath: string | null;
  homePath: string;
  roots: Array<{ label: string; path: string }>;
  entries: BrowseFsEntry[];
  truncated: boolean;
}

type FileBrowserHandler = (req: FileBrowserRequest) => Promise<string[] | null>;

let activeHandler: FileBrowserHandler | null = null;

/**
 * Registers the mounted `FileBrowserModalHost` callback so `pickDirectoryOnDisk`,
 * `pickFileOnDisk`, and `pickFilesOnDisk` can fall back cleanly on HTTP 501.
 */
export function registerFileBrowserHandler(handler: FileBrowserHandler | null): () => void {
  activeHandler = handler;
  return () => {
    if (activeHandler === handler) {
      activeHandler = null;
    }
  };
}

/**
 * Opens the in-app folder/file browser modal. Resolves to selected absolute path(s),
 * or `null` if the user cancelled.
 */
export function openInAppFileBrowser(req: FileBrowserRequest): Promise<string[] | null> {
  if (!activeHandler) {
    return Promise.reject(
      new Error('No native desktop file picker is available and the in-app file browser is not mounted.')
    );
  }
  return activeHandler(req);
}

/**
 * Calls the loopback-only `POST /api/system/browse-fs` directory metadata endpoint.
 */
export async function browseFsOnDisk(opts: {
  path?: string;
  includeFiles?: boolean;
  extensions?: string[];
  showHidden?: boolean;
  strict?: boolean;
}): Promise<BrowseFsResult> {
  const resp = await fetch('/api/system/browse-fs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
  });

  const text = await resp.text();
  let data: Partial<BrowseFsResult> & { error?: string };
  try {
    data = JSON.parse(text) as Partial<BrowseFsResult> & { error?: string };
  } catch {
    throw new Error(`Failed to browse directory (HTTP ${resp.status})`);
  }

  if (!resp.ok || !data.ok || typeof data.currentPath !== 'string') {
    throw new Error(data.error || `Failed to browse directory (HTTP ${resp.status})`);
  }

  return data as BrowseFsResult;
}
