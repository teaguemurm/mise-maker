import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  browseFsOnDisk,
  type BrowseFsEntry,
  type BrowseFsResult,
  type FileBrowserRequest,
  registerFileBrowserHandler,
} from './fileBrowserBridge.ts';
import { ModalShell } from './ModalShell.tsx';

interface PendingBrowserRequest {
  req: FileBrowserRequest;
  resolve: (value: string[] | null) => void;
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function pathBasename(p: string): string {
  const cleaned = p.replace(/[/\\]+$/, '');
  if (!cleaned) return p || '/';
  const parts = cleaned.split(/[/\\]/);
  return parts[parts.length - 1] || cleaned;
}

const FolderIcon: React.FC = () => (
  <svg
    width={14}
    height={14}
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
    style={{ flexShrink: 0, color: 'var(--text-tertiary)' }}
  >
    <path
      d="M1.75 4.25C1.75 3.42157 2.42157 2.75 3.25 2.75H6.1L7.6 4.5H12.75C13.5784 4.5 14.25 5.17157 14.25 6V11.75C14.25 12.5784 13.5784 13.25 12.75 13.25H3.25C2.42157 13.25 1.75 12.5784 1.75 11.75V4.25Z"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinejoin="round"
    />
  </svg>
);

const FileIcon: React.FC = () => (
  <svg
    width={14}
    height={14}
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
    style={{ flexShrink: 0, color: 'var(--text-muted)' }}
  >
    <path
      d="M4 2.25H9.25L12.5 5.5V12.75C12.5 13.3023 12.0523 13.75 11.5 13.75H4C3.44772 13.75 3 13.3023 3 12.75V3.25C3 2.69772 3.44772 2.25 4 2.25Z"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinejoin="round"
    />
    <path d="M9.25 2.25V5.5H12.5" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" />
  </svg>
);

const FileBrowserModal: React.FC<{
  req: FileBrowserRequest;
  onResolve: (result: string[] | null) => void;
}> = ({ req, onResolve }) => {
  const isDirMode = req.mode === 'directory';
  const isMultiFile = req.mode === 'files';
  const hasExtFilter = !isDirMode && Array.isArray(req.extensions) && req.extensions.length > 0;
  const normalizedExts = useMemo(
    () => (req.extensions || []).map((e) => e.replace(/^\./, '').trim().toLowerCase()).filter(Boolean),
    [req.extensions]
  );

  const [listing, setListing] = useState<BrowseFsResult | null>(null);
  const [pathDraft, setPathDraft] = useState(req.defaultPath || '');
  const [filterText, setFilterText] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [useExtFilter, setUseExtFilter] = useState(hasExtFilter);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDir, setSelectedDir] = useState<string | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const loadSeqRef = useRef(0);

  const loadDirectory = useCallback(
    async (targetPath: string | undefined, opts?: { strict?: boolean; hidden?: boolean; filterExts?: boolean }) => {
      const seq = ++loadSeqRef.current;
      const hidden = opts?.hidden ?? showHidden;
      const applyExtFilter = opts?.filterExts ?? useExtFilter;

      setLoading(true);
      setError(null);
      try {
        const res = await browseFsOnDisk({
          path: targetPath,
          includeFiles: !isDirMode,
          extensions: !isDirMode && applyExtFilter ? normalizedExts : undefined,
          showHidden: hidden,
          strict: opts?.strict,
        });
        if (seq !== loadSeqRef.current) return;
        setListing(res);
        setPathDraft(res.currentPath);
        setSelectedDir(null);
        setSelectedFiles([]);
        setFilterText('');
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [isDirMode, normalizedExts, showHidden, useExtFilter]
  );

  useEffect(() => {
    void loadDirectory(req.defaultPath, { strict: false });
    // Only run once when modal mounts for this request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Capture-phase Escape handler so closing the in-app file browser never dismisses
  // underlying modals (AttachProjectModal / NewGameModal) that also listen for Escape.
  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onResolve(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onResolve]);

  const visibleEntries = useMemo(() => {
    const all = listing?.entries || [];
    const q = filterText.trim().toLowerCase();
    if (!q) return all;
    return all.filter((e) => e.name.toLowerCase().includes(q));
  }, [listing, filterText]);

  const handleGoSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathDraft.trim();
    if (!trimmed) return;
    void loadDirectory(trimmed, { strict: true });
  };

  const handleToggleHidden = (next: boolean) => {
    setShowHidden(next);
    void loadDirectory(listing?.currentPath || req.defaultPath, { hidden: next });
  };

  const handleToggleExtFilter = (next: boolean) => {
    setUseExtFilter(next);
    void loadDirectory(listing?.currentPath || req.defaultPath, { filterExts: next });
  };

  const handleEntryClick = (entry: BrowseFsEntry) => {
    if (entry.kind === 'dir') {
      if (isDirMode) {
        setSelectedDir(entry.path);
      } else {
        void loadDirectory(entry.path, { strict: true });
      }
      return;
    }

    if (isMultiFile) {
      setSelectedFiles((prev) =>
        prev.includes(entry.path) ? prev.filter((p) => p !== entry.path) : [...prev, entry.path]
      );
    } else {
      setSelectedFiles([entry.path]);
    }
  };

  const handleEntryDoubleClick = (entry: BrowseFsEntry) => {
    if (entry.kind === 'dir') {
      void loadDirectory(entry.path, { strict: true });
      return;
    }
    if (!isMultiFile) {
      onResolve([entry.path]);
    }
  };

  const effectiveDirTarget = selectedDir || listing?.currentPath || null;
  const canConfirm = isDirMode ? Boolean(effectiveDirTarget) : selectedFiles.length > 0;

  const confirmLabel = isDirMode
    ? effectiveDirTarget
      ? `Select "${pathBasename(effectiveDirTarget)}"`
      : 'Select Folder'
    : isMultiFile
      ? selectedFiles.length === 0
        ? 'Select Files'
        : `Select ${selectedFiles.length} File${selectedFiles.length === 1 ? '' : 's'}`
      : 'Select File';

  const handleConfirm = () => {
    if (isDirMode) {
      if (effectiveDirTarget) onResolve([effectiveDirTarget]);
      return;
    }
    if (selectedFiles.length > 0) onResolve(selectedFiles);
  };

  const title =
    req.prompt?.trim() ||
    (isDirMode ? 'Select Folder' : isMultiFile ? 'Select Files' : 'Select File');

  const selectionSummary = isDirMode
    ? effectiveDirTarget || ''
    : selectedFiles.length === 1
      ? selectedFiles[0]
      : selectedFiles.length > 1
        ? `${selectedFiles.length} files selected`
        : '';

  return (
    <ModalShell
      onClose={() => onResolve(null)}
      ariaLabel={title}
      width={680}
      maxHeight="84vh"
      zIndex={200}
      dataTestId="in-app-file-browser-modal"
    >
      {/* Header */}
      <div
        style={{
          padding: '13px 16px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{title}</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
            In-app browser — native desktop file picker unavailable
          </div>
        </div>
        <button
          type="button"
          className="ghost"
          onClick={() => onResolve(null)}
          style={{ padding: '4px 8px', fontSize: 12, flexShrink: 0 }}
        >
          Close
        </button>
      </div>

      {/* Path Navigation + Roots + Filters */}
      <div
        style={{
          padding: '10px 16px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-elevated)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <form onSubmit={handleGoSubmit} style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="ghost"
            data-testid="file-browser-up-btn"
            disabled={!listing?.parentPath || loading}
            onClick={() => {
              if (listing?.parentPath) void loadDirectory(listing.parentPath, { strict: true });
            }}
            title="Go to parent folder"
            style={{
              padding: '6px 10px',
              fontSize: 12,
              border: '1px solid var(--border-subtle)',
              whiteSpace: 'nowrap',
            }}
          >
            ↑ Up
          </button>
          <input
            type="text"
            className="mono"
            data-testid="file-browser-path-input"
            value={pathDraft}
            onChange={(e) => setPathDraft(e.target.value)}
            placeholder="/path/to/folder"
            style={{ flex: 1, fontSize: 12, padding: '6px 9px', minWidth: 0 }}
          />
          <button
            type="submit"
            className="ghost"
            disabled={!pathDraft.trim() || loading}
            style={{
              padding: '6px 11px',
              fontSize: 12,
              border: '1px solid var(--border-subtle)',
            }}
          >
            Go
          </button>
        </form>

        {listing && listing.roots.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {listing.roots.map((root) => {
              const active = listing.currentPath === root.path;
              return (
                <button
                  key={root.path}
                  type="button"
                  className={active ? 'active' : 'ghost'}
                  onClick={() => void loadDirectory(root.path, { strict: true })}
                  style={{
                    fontSize: 11,
                    padding: '3px 8px',
                    borderRadius: 'var(--radius-xs)',
                    border: active ? '1px solid var(--accent-border)' : '1px solid var(--border-subtle)',
                    background: active ? 'var(--accent-soft)' : 'var(--surface-tint)',
                    color: active ? 'var(--accent-text)' : 'var(--text-secondary)',
                  }}
                >
                  {root.label}
                </button>
              );
            })}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter this folder…"
            style={{ flex: '1 1 180px', fontSize: 12, padding: '4px 8px', minWidth: 140 }}
          />
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11.5,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              userSelect: 'none',
            }}
          >
            <input
              type="checkbox"
              checked={showHidden}
              onChange={(e) => handleToggleHidden(e.target.checked)}
            />
            Show hidden
          </label>
          {hasExtFilter && (
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <button
                type="button"
                className="ghost"
                onClick={() => handleToggleExtFilter(true)}
                style={{
                  fontSize: 11,
                  padding: '3px 7px',
                  borderRadius: 'var(--radius-xs)',
                  border: useExtFilter
                    ? '1px solid var(--accent-border)'
                    : '1px solid var(--border-subtle)',
                  background: useExtFilter ? 'var(--accent-soft)' : 'transparent',
                  color: useExtFilter ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                Matching ({normalizedExts.map((e) => `.${e}`).join(', ')})
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => handleToggleExtFilter(false)}
                style={{
                  fontSize: 11,
                  padding: '3px 7px',
                  borderRadius: 'var(--radius-xs)',
                  border: !useExtFilter
                    ? '1px solid var(--accent-border)'
                    : '1px solid var(--border-subtle)',
                  background: !useExtFilter ? 'var(--accent-soft)' : 'transparent',
                  color: !useExtFilter ? 'var(--accent-text)' : 'var(--text-secondary)',
                }}
              >
                All files
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Entry List */}
      <div
        data-testid="file-browser-list"
        style={{
          flex: 1,
          minHeight: 240,
          overflowY: 'auto',
          padding: '6px 8px',
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          background: 'var(--bg-panel)',
        }}
      >
        {error && (
          <div
            style={{
              margin: '6px 4px',
              padding: '8px 10px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--status-redo-border)',
              background: 'var(--status-redo-soft)',
              color: 'var(--status-redo)',
              fontSize: 12,
            }}
          >
            {error}
          </div>
        )}

        {loading && !listing ? (
          <div style={{ padding: 24, textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
            Reading folder…
          </div>
        ) : visibleEntries.length === 0 ? (
          <div style={{ padding: 28, textAlign: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
            {filterText.trim()
              ? 'No items match your filter.'
              : isDirMode
                ? 'No subfolders here. You can select the current folder below.'
                : 'No matching items in this folder.'}
          </div>
        ) : (
          visibleEntries.map((entry) => {
            const isSelected =
              entry.kind === 'dir'
                ? isDirMode && selectedDir === entry.path
                : selectedFiles.includes(entry.path);
            return (
              <div
                key={entry.path}
                role="option"
                aria-selected={isSelected}
                onClick={() => handleEntryClick(entry)}
                onDoubleClick={() => handleEntryDoubleClick(entry)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 9px',
                  borderRadius: 'var(--radius-sm)',
                  cursor: 'pointer',
                  border: isSelected ? '1px solid var(--accent-border)' : '1px solid transparent',
                  background: isSelected ? 'var(--accent-soft)' : 'transparent',
                  userSelect: 'none',
                }}
              >
                {entry.kind === 'file' && isMultiFile && (
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => handleEntryClick(entry)}
                    onClick={(e) => e.stopPropagation()}
                    style={{ margin: 0 }}
                  />
                )}
                {entry.kind === 'dir' ? <FolderIcon /> : <FileIcon />}
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: 12.5,
                    fontWeight: entry.kind === 'dir' ? 500 : 400,
                    color: isSelected ? 'var(--accent-text)' : 'var(--text-primary)',
                  }}
                >
                  {entry.name}
                </span>
                {entry.kind === 'dir' && entry.hasStudioConfig && (
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      padding: '1px 6px',
                      borderRadius: 'var(--radius-xs)',
                      border: '1px solid var(--border-strong)',
                      background: 'var(--surface-tint)',
                      color: 'var(--text-secondary)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Mise Maker
                  </span>
                )}
                {entry.kind === 'file' && typeof entry.size === 'number' && (
                  <span
                    className="mono"
                    style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}
                  >
                    {formatBytes(entry.size)}
                  </span>
                )}
                {entry.kind === 'dir' && isDirMode && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      void loadDirectory(entry.path, { strict: true });
                    }}
                    style={{
                      fontSize: 11,
                      padding: '2px 7px',
                      borderRadius: 'var(--radius-xs)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Open →
                  </button>
                )}
              </div>
            );
          })
        )}

        {listing?.truncated && (
          <div style={{ padding: '6px 9px', fontSize: 11, color: 'var(--text-muted)' }}>
            Showing first 1,000 entries. Use the path bar or a subfolder to narrow down.
          </div>
        )}
      </div>

      {/* Footer */}
      <div
        style={{
          padding: '11px 16px',
          borderTop: '1px solid var(--border-subtle)',
          background: 'var(--bg-elevated)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div
          className="mono"
          title={selectionSummary}
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 11,
            color: 'var(--text-tertiary)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {selectionSummary}
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            className="ghost"
            data-testid="file-browser-cancel-btn"
            onClick={() => onResolve(null)}
            style={{ padding: '6px 12px', fontSize: 12 }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            data-testid="file-browser-confirm-btn"
            disabled={!canConfirm}
            onClick={handleConfirm}
            style={{ padding: '6px 14px', fontSize: 12, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

/**
 * Global host component mounted at the app root that serves in-app file/folder browser
 * requests whenever native OS pickers return HTTP 501.
 */
export const FileBrowserModalHost: React.FC = () => {
  const [pending, setPending] = useState<PendingBrowserRequest | null>(null);
  const queueRef = useRef<PendingBrowserRequest[]>([]);
  const activeRef = useRef<PendingBrowserRequest | null>(null);

  useEffect(() => {
    return registerFileBrowserHandler((req) => {
      return new Promise<string[] | null>((resolve) => {
        const entry: PendingBrowserRequest = { req, resolve };
        if (!activeRef.current) {
          activeRef.current = entry;
          setPending(entry);
        } else {
          queueRef.current.push(entry);
        }
      });
    });
  }, []);

  const handleResolve = useCallback((result: string[] | null) => {
    const current = activeRef.current;
    if (!current) return;
    activeRef.current = null;
    current.resolve(result);
    const next = queueRef.current.shift() || null;
    activeRef.current = next;
    setPending(next);
  }, []);

  if (!pending) return null;
  return <FileBrowserModal req={pending.req} onResolve={handleResolve} />;
};
