import React, { useCallback, useEffect, useState } from 'react';
import { Disclosure } from './Disclosure.tsx';
import { McpConnectPanel } from './McpConnectPanel.tsx';
import { ModalShell } from './ModalShell.tsx';
import { copyToClipboard } from '../shared/clipboard.ts';
import { ENGINE_PRESETS, GENRE_PRESETS, getDefaultTabsForEngine } from '../shared/projectPresets.ts';
import type {
  AttachProjectRequest,
  InspectProjectResponse,
  NewGameEngine,
  StudioConfig,
} from '../shared/types.ts';
import { OPTIONAL_LAB_TABS } from '../tabs/registry.ts';
import { useHotkeys } from './useHotkeys.ts';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface AttachProjectModalProps {
  open: boolean;
  onClose: () => void;
  projectsApi: ProjectsApi;
  mcpStatusApi?: McpStatusApi;
  toolRoot?: string;
  onSwitchProject: (gameDir: string) => Promise<void>;
  onAttached: (config: StudioConfig) => void;
  inline?: boolean;
  backLabel?: string;
  initialPath?: string;
}

export const AttachProjectModal: React.FC<AttachProjectModalProps> = ({
  open,
  onClose,
  projectsApi,
  mcpStatusApi,
  toolRoot,
  onSwitchProject,
  onAttached,
  inline = false,
  backLabel = '← Back',
  initialPath,
}) => {
  const [pathInput, setPathInput] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [pickingLibrary, setPickingLibrary] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspected, setInspected] = useState<InspectProjectResponse | null>(null);

  // Editable form state populated after inspection
  const [title, setTitle] = useState('');
  const [genre, setGenre] = useState('other');
  const [engine, setEngine] = useState<NewGameEngine>('custom');
  const [dataFormat, setDataFormat] = useState<'ron' | 'json'>('json');
  const [assetsDir, setAssetsDir] = useState('assets');
  const [dataDir, setDataDir] = useState('data');
  const [playCmdText, setPlayCmdText] = useState('');
  const [selectedLabs, setSelectedLabs] = useState<string[]>([]);
  const [createPipelineConfig, setCreatePipelineConfig] = useState(true);
  const [localLibraryPath, setLocalLibraryPath] = useState('');
  const [writeAgentDocs, setWriteAgentDocs] = useState(true);
  const [attachedResult, setAttachedResult] = useState<{
    config: StudioConfig;
    createdFiles: string[];
    integrationPrompt: string;
  } | null>(null);
  const [promptDraft, setPromptDraft] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const runInspect = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      setPathInput(trimmed);
      setInspecting(true);
      setError(null);
      try {
        const res = await projectsApi.inspectProject(trimmed);
        setInspected(res);
        setTitle(res.detectedTitle);
        setGenre(res.detectedGenre);
        setEngine(res.detectedEngine);
        setDataFormat(res.detectedDataFormat);
        setAssetsDir(res.detectedAssetsDir);
        setDataDir(res.detectedDataDir);
        setPlayCmdText(res.detectedPlayCmd.join(' '));
        setSelectedLabs(
          res.hasStudioConfig
            ? res.detectedTabs.filter((t) => OPTIONAL_LAB_TABS.some((l) => l.id === t))
            : []
        );
        setCreatePipelineConfig(!res.hasPipelineConfig);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setInspected(null);
      } finally {
        setInspecting(false);
      }
    },
    [projectsApi]
  );

  const runInspectRef = React.useRef(runInspect);
  runInspectRef.current = runInspect;
  const prevOpenRef = React.useRef(false);

  useEffect(() => {
    if (!open) {
      prevOpenRef.current = false;
      return;
    }
    // Only reset/re-inspect on open transition (or initialPath change before attaching) so attaching never clears attachedResult
    if (prevOpenRef.current) return;
    prevOpenRef.current = true;
    setPathInput(initialPath?.trim() || '');
    setInspecting(false);
    setPickingFolder(false);
    setPickingLibrary(false);
    setAttaching(false);
    setError(null);
    setInspected(null);
    setLocalLibraryPath(projectsApi.defaultLocalLibraryPath || '');
    setWriteAgentDocs(true);
    setAttachedResult(null);
    setPromptDraft('');
    setCopiedPrompt(false);
    if (initialPath?.trim()) {
      void runInspectRef.current(initialPath.trim());
    }
  }, [open, initialPath, projectsApi.defaultLocalLibraryPath]);

  useHotkeys({ Escape: onClose }, open);

  if (!open) return null;

  const handleBrowseFolder = async () => {
    setPickingFolder(true);
    setError(null);
    try {
      const picked = await projectsApi.pickDirectory({
        prompt: 'Select Existing Game Folder',
        defaultPath: pathInput.trim() || projectsApi.defaultParentDir || undefined,
      });
      if (picked) {
        await runInspect(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingFolder(false);
    }
  };

  const handleBrowseLibrary = async () => {
    setPickingLibrary(true);
    setError(null);
    try {
      const picked = await projectsApi.pickDirectory({
        prompt: 'Select Local Asset Library Folder',
        defaultPath:
          localLibraryPath.trim() ||
          projectsApi.defaultLocalLibraryPath ||
          projectsApi.defaultParentDir ||
          undefined,
      });
      if (picked) {
        setLocalLibraryPath(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingLibrary(false);
    }
  };

  const toggleLab = (tabId: string) => {
    setSelectedLabs((prev) =>
      prev.includes(tabId) ? prev.filter((id) => id !== tabId) : [...prev, tabId]
    );
  };

  const handleOpenExisting = async () => {
    if (!inspected) return;
    setAttaching(true);
    setError(null);
    try {
      await onSwitchProject(inspected.gameDir);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttaching(false);
    }
  };

  const handleAttach = async () => {
    if (!inspected || !inspected.exists || inspected.isToolRoot) return;
    setAttaching(true);
    setError(null);
    try {
      const playCmd = playCmdText
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const baseTabs = getDefaultTabsForEngine(engine);
      const req: AttachProjectRequest = {
        gameDir: inspected.gameDir,
        title: title.trim() || inspected.detectedTitle,
        genre,
        engine,
        dataFormat,
        assetsDir: assetsDir.trim() || 'assets',
        dataDir: dataDir.trim() || 'data',
        tabs: Array.from(new Set([...baseTabs, ...selectedLabs])),
        playCmd: playCmd.length > 0 ? playCmd : undefined,
        createPipelineConfig,
        localLibraryPath: localLibraryPath.trim() || undefined,
        writeAgentDocs,
        appendHarnessPointers: writeAgentDocs,
      };
      const res = await projectsApi.attachProject(req);
      onAttached(res.config);
      setAttachedResult(res);
      setPromptDraft(res.integrationPrompt || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttaching(false);
    }
  };

  const handleCopyPrompt = async () => {
    const ok = await copyToClipboard(promptDraft);
    if (ok) {
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 1800);
    } else {
      setError('Clipboard copy failed — select the prompt text and copy manually.');
    }
  };

  return (
    <ModalShell
      onClose={onClose}
      ariaLabel="Attach Existing Project"
      width={640}
      maxHeight={inline ? '92vh' : '88vh'}
      zIndex={110}
      inline={inline}
      dataTestId="attach-project-modal"
    >
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div>
            <strong style={{ fontSize: 15 }}>Attach Existing Game Folder</strong>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
              Point Mise Maker at any existing game repository — auto-detects engine, assets, and data without modifying your code.
            </div>
          </div>
          <button
            className="ghost"
            onClick={onClose}
            style={{ padding: '4px 8px', fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            {inline && !attachedResult ? backLabel : 'Close'} <span className="kbd">Esc</span>
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {attachedResult ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--status-approved-soft)',
                  border: '1px solid var(--status-approved-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <strong style={{ fontSize: 13, color: 'var(--status-approved)' }}>
                  ✓ Attached {attachedResult.config.title}
                </strong>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                  {attachedResult.config.gameDir}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  Files added/updated:{' '}
                  {attachedResult.createdFiles.length > 0 ? attachedResult.createdFiles.join(', ') : 'none (existing config kept)'}
                </div>
              </div>

              {mcpStatusApi && (
                <McpConnectPanel
                  status={mcpStatusApi.status}
                  toolRoot={toolRoot || projectsApi.toolRoot}
                  gameDir={attachedResult.config.gameDir}
                  variant="compact"
                  title="1. Connect Your Coding Agent (Local MCP)"
                  onRefreshStatus={mcpStatusApi.refresh}
                  dataTestId="attach-handoff-mcp-panel"
                />
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>
                    {mcpStatusApi ? '2. Integration Prompt for Your Coding Agent' : 'Integration Prompt for Your Coding Agent'}
                  </label>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Paste into Claude Code, Cursor, Codex, or Antigravity
                  </span>
                </div>
                <textarea
                  rows={14}
                  value={promptDraft}
                  onChange={(e) => setPromptDraft(e.target.value)}
                  className="mono"
                  style={{ width: '100%', fontSize: 11.5, lineHeight: 1.5, padding: 10, resize: 'vertical' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="primary" onClick={() => void handleCopyPrompt()}>
                  {copiedPrompt ? 'Copied Prompt ✓' : 'Copy Integration Prompt'}
                </button>
                <button type="button" className="ghost" onClick={onClose}>
                  Open Project in Studio
                </button>
              </div>
            </div>
          ) : (
            <>
              <form
            onSubmit={(e) => {
              e.preventDefault();
              void runInspect(pathInput);
            }}
            style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
          >
            <label htmlFor="attach-folder-path" style={{ fontSize: 12, fontWeight: 600 }}>Folder Path</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                id="attach-folder-path"
                type="text"
                autoFocus
                className="mono"
                placeholder={
                  projectsApi.defaultParentDir
                    ? `${projectsApi.defaultParentDir}/my-existing-game`
                    : '/path/to/my-existing-game'
                }
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                style={{ flex: 1, fontSize: 12, padding: '7px 10px' }}
              />
              <button
                type="button"
                className="ghost"
                disabled={pickingFolder || inspecting}
                onClick={() => void handleBrowseFolder()}
                title="Choose a folder using your system file picker"
                style={{
                  padding: '7px 12px',
                  fontSize: 12,
                  border: '1px solid var(--border-subtle)',
                  whiteSpace: 'nowrap',
                }}
              >
                {pickingFolder ? 'Choosing…' : 'Browse…'}
              </button>
              <button
                type="submit"
                className="primary"
                disabled={!pathInput.trim() || inspecting || pickingFolder}
                style={{ padding: '7px 14px', fontSize: 12 }}
              >
                {inspecting ? 'Inspecting…' : 'Inspect'}
              </button>
            </div>
          </form>

          {projectsApi.unattachedSiblings.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>
                Detected folders next to Mise Maker:
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {projectsApi.unattachedSiblings.map((sib) => (
                  <button
                    key={sib.gameDir}
                    type="button"
                    className={inspected?.gameDir === sib.gameDir ? 'active' : 'ghost'}
                    onClick={() => void runInspect(sib.gameDir)}
                    style={{
                      fontSize: 11.5,
                      padding: '4px 9px',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <span>{sib.name}</span>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {sib.detectedEngine}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--status-redo-soft)',
                border: '1px solid var(--status-redo-border)',
                color: 'var(--status-redo)',
                fontSize: 12,
              }}
            >
              {error}
            </div>
          )}

          {inspected && !inspected.exists && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--status-redo-soft)',
                border: '1px solid var(--status-redo-border)',
                color: 'var(--status-redo)',
                fontSize: 12,
              }}
            >
              Folder not found on disk: <span className="mono">{inspected.gameDir}</span>
            </div>
          )}

          {inspected && inspected.exists && inspected.isToolRoot && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--status-redo-soft)',
                border: '1px solid var(--status-redo-border)',
                color: 'var(--status-redo)',
                fontSize: 12,
              }}
            >
              That path points to the <span className="mono">mise-maker</span> tool repository itself. Choose a game project folder instead.
            </div>
          )}

          {inspected && inspected.exists && !inspected.isToolRoot && inspected.hasStudioConfig && (
            <div
              style={{
                padding: 14,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--status-approved-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <strong style={{ fontSize: 13.5 }}>{inspected.detectedTitle}</strong>
                <span className="pill pill-approved">Already Configured</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Found an existing <span className="mono">studio.config.json</span> ({inspected.counts.assetFiles} assets, {inspected.counts.dataFiles} data files).
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                <button
                  type="button"
                  className="primary"
                  disabled={attaching}
                  onClick={() => void handleOpenExisting()}
                >
                  {attaching ? 'Opening…' : 'Open Project'}
                </button>
              </div>
            </div>
          )}

          {inspected && inspected.exists && !inspected.isToolRoot && !inspected.hasStudioConfig && (
            <div
              style={{
                padding: 14,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>Detected Project Setup</strong>
                  {inspected.detectedEngineVersion && (
                    <span className="badge-neutral">{inspected.detectedEngineVersion}</span>
                  )}
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                  Found {inspected.counts.assetFiles} asset{inspected.counts.assetFiles === 1 ? '' : 's'}, {inspected.counts.dataFiles} data file{inspected.counts.dataFiles === 1 ? '' : 's'}
                </span>
              </div>

              {/* Essential Inputs Only — Agent discovers & fills in the rest */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  Project Title
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    style={{ fontSize: 12 }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  Engine / Stack
                  <select
                    value={engine}
                    onChange={(e) => {
                      const next = e.target.value as NewGameEngine;
                      setEngine(next);
                      const presetCmd = ENGINE_PRESETS[next].playCmd;
                      setPlayCmdText(presetCmd ? presetCmd.join(' ') : '');
                      if (next !== 'bevy' && dataFormat === 'ron') setDataFormat('json');
                    }}
                    style={{ fontSize: 12 }}
                  >
                    {(Object.keys(ENGINE_PRESETS) as NewGameEngine[]).map((id) => (
                      <option key={id} value={id}>
                        {ENGINE_PRESETS[id].label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {engine === 'unity' && (
                <div
                  style={{
                    padding: '9px 11px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                    fontSize: 11.5,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.45,
                  }}
                >
                  <strong style={{ color: 'var(--text-primary)' }}>Unity Editor workflow:</strong> Play Mode runs directly
                  inside Unity. Your agent will refine <span className="mono">studio.config.json</span> and wire{' '}
                  <span className="mono">MiseBridge.cs</span> using <span className="mono">STACK_UNITY.md</span> while
                  preserving all <span className="mono">.meta</span> GUIDs.
                </div>
              )}

              {engine === 'godot' && (
                <div
                  style={{
                    padding: '9px 11px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                    fontSize: 11.5,
                    color: 'var(--text-secondary)',
                    lineHeight: 1.45,
                  }}
                >
                  <strong style={{ color: 'var(--text-primary)' }}>Godot 4 (GDScript) workflow:</strong> Existing{' '}
                  <span className="mono">.tscn</span> scenes are read directly in <strong>World &amp; Scene</strong> (no
                  mirror plugin required). Add <span className="mono">mise_bridge.gd</span> in one click from{' '}
                  <strong>Captures</strong> (see <span className="mono">STACK_GODOT.md</span>) while keeping{' '}
                  <span className="mono">.import</span>/<span className="mono">.uid</span> sidecars intact.
                </div>
              )}

              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface-tint)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <Disclosure title="Advanced / Override Paths (optional — your agent fills these in)" defaultOpen={false}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 10 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        Assets Directory (relative)
                        <input
                          type="text"
                          className="mono"
                          value={assetsDir}
                          onChange={(e) => setAssetsDir(e.target.value)}
                          style={{ fontSize: 11.5 }}
                        />
                      </label>

                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        Data Directory (relative)
                        <input
                          type="text"
                          className="mono"
                          value={dataDir}
                          onChange={(e) => setDataDir(e.target.value)}
                          style={{ fontSize: 11.5 }}
                        />
                      </label>

                      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        Genre (optional)
                        <select value={genre} onChange={(e) => setGenre(e.target.value)} style={{ fontSize: 12 }}>
                          {GENRE_PRESETS.map((g) => (
                            <option key={g.id} value={g.genre}>
                              {g.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      {(engine === 'bevy' || inspected.hasDataCodec) && (
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                          Primary Data Format
                          <select
                            value={dataFormat}
                            onChange={(e) => setDataFormat(e.target.value === 'ron' ? 'ron' : 'json')}
                            style={{ fontSize: 12 }}
                          >
                            <option value="json">JSON</option>
                            <option value="ron">RON {inspected.hasDataCodec ? '(data_codec detected)' : '(raw / optional codec)'}</option>
                          </select>
                        </label>
                      )}
                    </div>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      Play Command (optional — leave blank for Unity Editor or manual launch)
                      <input
                        type="text"
                        className="mono"
                        placeholder="e.g. npm run dev, dotnet run, cargo run, godot --path ."
                        value={playCmdText}
                        onChange={(e) => setPlayCmdText(e.target.value)}
                        style={{ fontSize: 11.5 }}
                      />
                    </label>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        Optional Starter Labs (leave unchecked to start clean and add custom tabs in{' '}
                        <span className="mono">.mise-maker/tabs/*.tsx</span>):
                      </span>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                        {OPTIONAL_LAB_TABS.map((lab) => {
                          const on = selectedLabs.includes(lab.id);
                          return (
                            <button
                              key={lab.id}
                              type="button"
                              title={lab.description}
                              onClick={() => toggleLab(lab.id)}
                              style={{
                                fontSize: 11.5,
                                padding: '4px 9px',
                                background: on ? 'var(--accent-soft)' : 'var(--bg-panel)',
                                borderColor: on ? 'var(--accent-border)' : 'var(--border-subtle)',
                                color: on ? 'var(--accent-text)' : 'var(--text-secondary)',
                                fontWeight: on ? 600 : 400,
                              }}
                            >
                              {on ? '✓ ' : '+ '}
                              {lab.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <label htmlFor="attach-local-library" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        Local Asset Library Folder (optional — pre-scanned into docs/local_asset_inventory.json)
                      </label>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          id="attach-local-library"
                          type="text"
                          className="mono"
                          placeholder="e.g. ~/GameAssets (leave blank to skip)"
                          value={localLibraryPath}
                          onChange={(e) => setLocalLibraryPath(e.target.value)}
                          style={{ flex: 1, fontSize: 11.5 }}
                        />
                        <button
                          type="button"
                          className="ghost"
                          disabled={pickingLibrary}
                          onClick={() => void handleBrowseLibrary()}
                          style={{
                            padding: '5px 10px',
                            fontSize: 11.5,
                            border: '1px solid var(--border-subtle)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {pickingLibrary ? 'Choosing…' : 'Browse…'}
                        </button>
                      </div>
                    </div>

                    {!inspected.hasPipelineConfig && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={createPipelineConfig}
                          onChange={(e) => setCreatePipelineConfig(e.target.checked)}
                        />
                        <span>Also initialize default <span className="mono">pipeline.config.json</span></span>
                      </label>
                    )}
                  </div>
                </Disclosure>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={writeAgentDocs}
                  onChange={(e) => setWriteAgentDocs(e.target.checked)}
                />
                <span>
                  Write non-destructive agent docs (<span className="mono">docs/MISE_MAKER.md</span>,{' '}
                  <span className="mono">.mise-maker/README.md</span>, and guarded{' '}
                  <span className="mono">AGENTS.md</span>/<span className="mono">CLAUDE.md</span> pointer)
                </span>
              </label>

              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 11.5,
                  color: 'var(--text-secondary)',
                }}
              >
                <strong style={{ color: 'var(--text-primary)' }}>Non-destructive:</strong> Existing configs and{' '}
                <span className="mono">CLAUDE.md</span> / <span className="mono">AGENTS.md</span> content are never
                overwritten — your agent fills in project-specific paths and commands via the Integration Prompt.
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="ghost" onClick={onClose}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={attaching}
                  onClick={() => void handleAttach()}
                >
                  {attaching ? 'Attaching…' : 'Attach & Get Integration Prompt'}
                </button>
              </div>
            </div>
          )}
            </>
          )}
        </div>
    </ModalShell>
  );
};
