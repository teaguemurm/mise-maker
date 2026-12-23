import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Disclosure } from './Disclosure.tsx';
import { McpConnectPanel } from './McpConnectPanel.tsx';
import { ModalShell } from './ModalShell.tsx';
import { copyToClipboard } from '../shared/clipboard.ts';
import {
  AUDIO_DEFAULT_TIERS,
  AUDIO_SCOPE_OPTIONS,
  CORE_DEFAULT_TABS,
  createDefaultProjectRequest,
  ENGINE_PRESETS,
  FLAGSHIP_ENGINE_IDS,
  getDefaultTabsForEngine,
  MILESTONE_OPTIONS,
  slugifyProjectName,
  VISUAL_DEFAULT_TIERS,
  VISUAL_STYLE_PRESETS,
} from '../shared/projectPresets.ts';
import type {
  CreateProjectRequest,
  CreateProjectResponse,
  NewGameEngine,
  ReferenceFileAttachment,
  ReferenceLinkItem,
} from '../shared/types.ts';
import { useHotkeys } from './useHotkeys.ts';
import type { McpStatusApi } from './useMcpStatus.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface NewGameModalProps {
  open: boolean;
  onClose: () => void;
  projectsApi: ProjectsApi;
  mcpStatusApi?: McpStatusApi;
  toolRoot?: string;
  activeGameDir: string;
  onSwitchProject: (gameDir: string) => Promise<void>;
  inline?: boolean;
  backLabel?: string;
}

const STEP_LABELS = ['1. Basics & Stack', '2. Art & Assets', '3. Milestone, GDD & Refs'];

const OPTIONAL_TABS: Array<{ id: string; label: string; hint: string; for2DOnly?: boolean }> = [
  { id: 'design', label: 'Design Audit', hint: 'Living GAME_DESIGN.md, editable craft rubric & structured agent design audits' },
  { id: 'narrative', label: 'Narrative Graph', hint: 'Branching dialogue/quest flow graph, static linter & playthrough simulator (data/dialogue/)' },
  { id: 'sprites', label: '2D Sprite Lab', hint: '2D sprite-sheet slicer, foot anchor & hitboxes (data/sprites/)', for2DOnly: true },
  { id: 'combat', label: 'Action & Feel Lab', hint: '60fps melee/ranged timing, movement feel & hitstop scrubber (data/combat/)' },
  { id: 'balance', label: 'Balance & Curves', hint: 'Power-vs-cost scatter plots & outlier inspection across data tables' },
  { id: 'simulations', label: 'Simulations', hint: 'Monte Carlo balance runs, win-rate diffs & live ▶ Run Sim' },
];

function inferDefaultGenre(engine: NewGameEngine, tabs: string[]): string {
  if (tabs.includes('narrative') && engine !== 'three') return '2d-narrative';
  if (engine === 'three' || engine === 'unity') return '3d-action-rpg';
  if (engine === 'phaser') return '2d-game';
  if (engine === 'monogame' || engine === 'bevy' || engine === 'godot') return '2.5d-rpg';
  return 'custom';
}

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_GDD_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_ASSET_ZIP_UPLOAD_BYTES = 100 * 1024 * 1024;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export const NewGameModal: React.FC<NewGameModalProps> = ({
  open,
  onClose,
  projectsApi,
  mcpStatusApi,
  toolRoot,
  activeGameDir,
  onSwitchProject,
  inline = false,
  backLabel = '← Back',
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [form, setForm] = useState<CreateProjectRequest>(() =>
    createDefaultProjectRequest(projectsApi.defaultParentDir, projectsApi.defaultLocalLibraryPath)
  );
  const [slugEdited, setSlugEdited] = useState(false);
  const [visualStyleTouched, setVisualStyleTouched] = useState(false);
  const [editLocation, setEditLocation] = useState(false);
  const [refUrlDraft, setRefUrlDraft] = useState('');
  const [refNoteDraft, setRefNoteDraft] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateProjectResponse | null>(null);
  const [promptDraft, setPromptDraft] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [switchingToNew, setSwitchingToNew] = useState(false);
  const [pickingDirTarget, setPickingDirTarget] = useState<'parent' | 'folder' | 'zip' | 'gdd' | null>(null);
  const [assetPathDraft, setAssetPathDraft] = useState('');
  const [zipDragOver, setZipDragOver] = useState(false);
  const [gddDragOver, setGddDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const gddInputRef = useRef<HTMLInputElement | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0;
    }
  }, [step]);

  // Reset wizard whenever opened fresh
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setForm(
      createDefaultProjectRequest(projectsApi.defaultParentDir, projectsApi.defaultLocalLibraryPath)
    );
    setSlugEdited(false);
    setVisualStyleTouched(false);
    setEditLocation(false);
    setRefUrlDraft('');
    setRefNoteDraft('');
    setCreating(false);
    setError(null);
    setCreated(null);
    setPromptDraft('');
    setCopiedPrompt(false);
    setCopiedPath(false);
    setSwitchingToNew(false);
    setPickingDirTarget(null);
    setAssetPathDraft('');
    setZipDragOver(false);
    setGddDragOver(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (open && projectsApi.defaultParentDir) {
      setForm((prev) => (prev.parentDir ? prev : { ...prev, parentDir: projectsApi.defaultParentDir }));
    }
  }, [open, projectsApi.defaultParentDir]);

  useHotkeys({ Escape: onClose }, open);

  const effectiveSlug = useMemo(
    () => (slugEdited ? form.slug : slugifyProjectName(form.title)),
    [slugEdited, form.slug, form.title]
  );

  const targetDirPreview = useMemo(() => {
    const parent = (form.parentDir || projectsApi.defaultParentDir || '..').replace(/\/+$/, '');
    return `${parent}/${effectiveSlug}`;
  }, [form.parentDir, projectsApi.defaultParentDir, effectiveSlug]);

  const availableVisualTiers = useMemo(
    () => VISUAL_DEFAULT_TIERS.filter((t) => !t.sourceFlag || form.sourcing[t.sourceFlag]),
    [form.sourcing]
  );

  const availableAudioTiers = useMemo(
    () => AUDIO_DEFAULT_TIERS.filter((t) => !t.sourceFlag || form.sourcing[t.sourceFlag]),
    [form.sourcing]
  );

  // Keep selected default tiers aligned with enabled sources
  useEffect(() => {
    if (availableVisualTiers.length > 0 && !availableVisualTiers.some((t) => t.value === form.defaultVisualTier)) {
      setForm((prev) => ({ ...prev, defaultVisualTier: availableVisualTiers[0].value }));
    }
  }, [availableVisualTiers, form.defaultVisualTier]);

  useEffect(() => {
    if (availableAudioTiers.length > 0 && !availableAudioTiers.some((t) => t.value === form.defaultAudioTier)) {
      setForm((prev) => ({ ...prev, defaultAudioTier: availableAudioTiers[0].value }));
    }
  }, [availableAudioTiers, form.defaultAudioTier]);

  if (!open) return null;

  const selectEngine = (engine: NewGameEngine) => {
    const preset = ENGINE_PRESETS[engine];
    const engineBaseTabs = getDefaultTabsForEngine(engine);
    setForm((prev) => {
      const optionalExtras = prev.tabs.filter(
        (t) => !CORE_DEFAULT_TABS.includes(t) && !(engine === 'three' && t === 'sprites')
      );
      const nextTabs = Array.from(new Set([...engineBaseTabs, ...optionalExtras]));
      return {
        ...prev,
        engine,
        tabs: nextTabs,
        genre: inferDefaultGenre(engine, nextTabs),
        dataFormat: engine === 'bevy' ? prev.dataFormat : preset.defaultDataFormat,
        visualStyle:
          !visualStyleTouched && preset.defaultVisualStyle ? preset.defaultVisualStyle : prev.visualStyle,
        enableCaptureViews: engine === 'bevy',
        enableBevyRemote: engine === 'bevy' ? prev.enableBevyRemote : false,
        scaffoldStarter: engine === 'unity' ? true : prev.engine === 'unity' ? false : prev.scaffoldStarter,
      };
    });
  };

  const toggleOptionalTab = (tabId: string) => {
    setForm((prev) => {
      const next = new Set(prev.tabs);
      if (next.has(tabId)) next.delete(tabId);
      else next.add(tabId);
      for (const coreTab of getDefaultTabsForEngine(prev.engine)) next.add(coreTab);
      const nextTabs = Array.from(next);
      return {
        ...prev,
        tabs: nextTabs,
        genre: inferDefaultGenre(prev.engine, nextTabs),
      };
    });
  };

  const toggleSource = (key: 'allow_local_library' | 'allow_open_source' | 'allow_paid_packs' | 'allow_ai_generation') => {
    setForm((prev) => ({
      ...prev,
      sourcing: {
        ...prev.sourcing,
        [key]: !prev.sourcing[key],
      },
    }));
  };

  const addReferenceLink = () => {
    const urlOrTitle = refUrlDraft.trim();
    if (!urlOrTitle) return;
    const item: ReferenceLinkItem = {
      id: `ref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      urlOrTitle,
      note: refNoteDraft.trim(),
    };
    setForm((prev) => ({
      ...prev,
      referenceLinks: [...(prev.referenceLinks || []), item],
    }));
    setRefUrlDraft('');
    setRefNoteDraft('');
  };

  const removeReferenceLink = (id: string) => {
    setForm((prev) => ({
      ...prev,
      referenceLinks: (prev.referenceLinks || []).filter((r) => r.id !== id),
    }));
  };

  const handleAttachFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    const added: ReferenceFileAttachment[] = [];
    for (const file of Array.from(files)) {
      if (file.size > MAX_UPLOAD_BYTES) {
        setError(`Skipped "${file.name}" (exceeds 12 MB limit). Paste its local path as a link instead.`);
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        added.push({
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataBase64: dataUrl,
          note: '',
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    if (added.length > 0) {
      setForm((prev) => ({
        ...prev,
        referenceFiles: [...(prev.referenceFiles || []), ...added],
      }));
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const updateAttachedFileNote = (index: number, note: string) => {
    setForm((prev) => ({
      ...prev,
      referenceFiles: (prev.referenceFiles || []).map((f, idx) =>
        idx === index ? { ...f, note } : f
      ),
    }));
  };

  const removeAttachedFile = (index: number) => {
    setForm((prev) => ({
      ...prev,
      referenceFiles: (prev.referenceFiles || []).filter((_, idx) => idx !== index),
    }));
  };

  const handleBrowseParentDir = async () => {
    setPickingDirTarget('parent');
    setError(null);
    try {
      const picked = await projectsApi.pickDirectory({
        prompt: 'Select Parent Folder for New Game',
        defaultPath: form.parentDir.trim() || projectsApi.defaultParentDir || undefined,
      });
      if (picked) {
        setForm((prev) => ({ ...prev, parentDir: picked }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingDirTarget(null);
    }
  };

  const appendAssetSourcePaths = (incoming: string[]) => {
    const cleaned = incoming.map((p) => p.trim()).filter(Boolean);
    if (cleaned.length === 0) return;
    setForm((prev) => {
      const existing = prev.assetSourcePaths || [];
      const merged = [...existing];
      for (const p of cleaned) {
        if (!merged.includes(p)) merged.push(p);
      }
      return { ...prev, assetSourcePaths: merged };
    });
  };

  const handleAddAssetPathDraft = () => {
    const trimmed = assetPathDraft.trim();
    if (!trimmed) return;
    appendAssetSourcePaths([trimmed]);
    setAssetPathDraft('');
  };

  const handleBrowseAssetFolder = async () => {
    setPickingDirTarget('folder');
    setError(null);
    try {
      const lastPath = (form.assetSourcePaths || []).slice(-1)[0] || assetPathDraft.trim();
      const picked = await projectsApi.pickDirectory({
        prompt: 'Select Starter Asset Folder to Copy Into Project',
        defaultPath:
          lastPath ||
          projectsApi.defaultLocalLibraryPath ||
          projectsApi.defaultParentDir ||
          undefined,
      });
      if (picked) {
        appendAssetSourcePaths([picked]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingDirTarget(null);
    }
  };

  const handleZipFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setError(null);
    const added: Array<{ name: string; dataBase64: string }> = [];
    for (const file of files) {
      if (!file.name.toLowerCase().endsWith('.zip')) {
        setError(`Skipped "${file.name}" (not a .zip archive). Drop .zip files or choose a folder instead.`);
        continue;
      }
      if (file.size > MAX_ASSET_ZIP_UPLOAD_BYTES) {
        setError(
          `Skipped "${file.name}" (exceeds 100 MB browser upload limit). Click "Choose .zip(s)…" to pick larger archives directly from disk.`
        );
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        added.push({ name: file.name, dataBase64: dataUrl });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    if (added.length > 0) {
      setForm((prev) => ({
        ...prev,
        assetZipUploads: [...(prev.assetZipUploads || []), ...added],
      }));
    }
  };

  const handleChooseAssetZips = async () => {
    setPickingDirTarget('zip');
    setError(null);
    try {
      const lastPath = (form.assetSourcePaths || []).slice(-1)[0] || assetPathDraft.trim();
      const pickedList = await projectsApi.pickFiles({
        prompt: 'Select One or More Starter Asset Packs (.zip) to Copy Into Project',
        extensions: ['zip'],
        defaultPath:
          lastPath ||
          projectsApi.defaultLocalLibraryPath ||
          projectsApi.defaultParentDir ||
          undefined,
      });
      if (pickedList.length > 0) {
        appendAssetSourcePaths(pickedList);
      }
    } catch {
      // Fallback to browser multi-file input if native OS file picker isn't available
      zipInputRef.current?.click();
    } finally {
      setPickingDirTarget(null);
    }
  };

  const removeAssetSourcePath = (idx: number) => {
    setForm((prev) => ({
      ...prev,
      assetSourcePaths: (prev.assetSourcePaths || []).filter((_, i) => i !== idx),
    }));
  };

  const removeAssetZipUpload = (idx: number) => {
    setForm((prev) => ({
      ...prev,
      assetZipUploads: (prev.assetZipUploads || []).filter((_, i) => i !== idx),
    }));
  };

  const handleClearProvidedAssets = () => {
    setForm((prev) => ({
      ...prev,
      assetSourcePath: '',
      assetSourcePaths: [],
      assetZipUpload: undefined,
      assetZipUploads: [],
    }));
    setAssetPathDraft('');
    if (zipInputRef.current) zipInputRef.current.value = '';
  };

  const handleGddFileSelected = async (file: File | null) => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_GDD_UPLOAD_BYTES) {
      setError(`GDD "${file.name}" exceeds the 20 MB limit.`);
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setForm((prev) => ({
        ...prev,
        gddSourcePath: '',
        gddUpload: {
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataBase64: dataUrl,
        },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleChooseGddFile = async () => {
    setPickingDirTarget('gdd');
    setError(null);
    try {
      const picked = await projectsApi.pickFile({
        prompt: 'Select Game Design Doc (GDD) to Copy Into Project',
        extensions: ['md', 'markdown', 'txt', 'pdf', 'docx'],
        defaultPath: form.gddSourcePath?.trim() || projectsApi.defaultParentDir || undefined,
      });
      if (picked) {
        setForm((prev) => ({ ...prev, gddSourcePath: picked, gddUpload: undefined }));
      }
    } catch {
      // Fallback to browser file input when native OS file picker isn't available
      gddInputRef.current?.click();
    } finally {
      setPickingDirTarget(null);
    }
  };

  const handleClearGdd = () => {
    setForm((prev) => ({ ...prev, gddSourcePath: '', gddUpload: undefined }));
    if (gddInputRef.current) gddInputRef.current.value = '';
  };

  const handleCreate = async () => {
    setError(null);
    if (!form.title.trim()) {
      setError('Give your game a working title first.');
      setStep(1);
      return;
    }

    // Include any unsubmitted link currently typed in the draft box
    const pendingLinks = [...(form.referenceLinks || [])];
    if (refUrlDraft.trim()) {
      pendingLinks.push({
        id: `ref_${Date.now().toString(36)}`,
        urlOrTitle: refUrlDraft.trim(),
        note: refNoteDraft.trim(),
      });
    }

    const finalAssetPaths = [...(form.assetSourcePaths || [])];
    if (assetPathDraft.trim() && !finalAssetPaths.includes(assetPathDraft.trim())) {
      finalAssetPaths.push(assetPathDraft.trim());
    }

    setCreating(true);
    try {
      const payload: CreateProjectRequest = {
        ...form,
        title: form.title.trim(),
        slug: effectiveSlug,
        parentDir: form.parentDir.trim() || projectsApi.defaultParentDir,
        assetSourcePath: undefined,
        assetSourcePaths: finalAssetPaths.length > 0 ? finalAssetPaths : undefined,
        assetZipUpload: undefined,
        assetZipUploads: (form.assetZipUploads || []).length > 0 ? form.assetZipUploads : undefined,
        styleExplicitlyChosen: visualStyleTouched,
        gddSourcePath: form.gddSourcePath?.trim() || undefined,
        gddUpload: form.gddUpload || undefined,
        referenceLinks: pendingLinks,
      };
      const res = await projectsApi.createProject(payload);
      setCreated(res);
      setPromptDraft(res.kickoffPrompt);
      setStep(4);
      // Automatically switch the active Studio console & MCP server to the newly created project
      try {
        await onSwitchProject(res.project.gameDir);
      } catch {
        // user can still click Switch manually if auto-switch fails
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCopyPrompt = async () => {
    const ok = await copyToClipboard(promptDraft);
    if (ok) {
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2000);
    } else {
      setError('Clipboard copy failed — select the prompt text and copy manually.');
    }
  };

  const handleCopyPath = async () => {
    if (!created) return;
    const ok = await copyToClipboard(created.project.gameDir);
    if (ok) {
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    }
  };

  const handleSwitchToCreated = async () => {
    if (!created) return;
    setSwitchingToNew(true);
    setError(null);
    try {
      await onSwitchProject(created.project.gameDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingToNew(false);
    }
  };

  const isAlreadyActive = Boolean(created && activeGameDir === created.project.gameDir);
  const referenceLinks = form.referenceLinks || [];
  const referenceFiles = form.referenceFiles || [];

  return (
    <ModalShell
      onClose={onClose}
      ariaLabel="Create New Game"
      width={720}
      maxHeight={inline ? '92vh' : '88vh'}
      zIndex={110}
      inline={inline}
      dataTestId="new-game-modal"
    >
        {/* Modal Header */}
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <strong style={{ fontSize: 15 }}>
              {step === 4 && created ? `Created: ${created.project.title}` : 'Start a New Game Project'}
            </strong>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              {step === 4
                ? 'Baseline configs & AGENTS.md / CLAUDE.md are ready — copy this prompt into Claude Code, Cursor, Codex, or Antigravity.'
                : 'Configure your folder, engine, asset sourcing, and references; get a harness-agnostic kickoff prompt.'}
            </span>
          </div>
          <button
            className="ghost"
            onClick={onClose}
            style={{ padding: '4px 8px', fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            {inline && step !== 4 ? backLabel : 'Close'} <span className="kbd">Esc</span>
          </button>
        </div>

        {/* Stepper Bar (Steps 1–3) */}
        {step !== 4 && (
          <div
            style={{
              display: 'flex',
              gap: 6,
              padding: '10px 18px',
              background: 'var(--bg-base)',
              borderBottom: '1px solid var(--border-subtle)',
              flexShrink: 0,
            }}
          >
            {STEP_LABELS.map((label, idx) => {
              const s = (idx + 1) as 1 | 2 | 3;
              const active = step === s;
              const completed = step > s;
              return (
                <button
                  key={label}
                  className={active ? 'active' : 'ghost'}
                  onClick={() => setStep(s)}
                  style={{
                    flex: 1,
                    justifyContent: 'center',
                    padding: '6px 10px',
                    fontSize: 12,
                    fontWeight: active ? 600 : 500,
                    color: active
                      ? 'var(--accent-text)'
                      : completed
                        ? 'var(--text-primary)'
                        : 'var(--text-muted)',
                  }}
                >
                  {completed ? '✓ ' : ''}
                  {label}
                </button>
              );
            })}
          </div>
        )}

        {/* Scrollable Body */}
        <div
          ref={bodyScrollRef}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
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

          {/* STEP 1: BASICS & STACK */}
          {step === 1 && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>Working Title</label>
                <input
                  type="text"
                  autoFocus
                  placeholder="e.g. Starlight Syndicate, Moss & Lantern, Orbital Salvage…"
                  value={form.title}
                  onChange={(e) => {
                    const nextTitle = e.target.value;
                    setForm((prev) => ({
                      ...prev,
                      title: nextTitle,
                      slug: slugEdited ? prev.slug : slugifyProjectName(nextTitle),
                    }));
                  }}
                  style={{ width: '100%', padding: '8px 10px', fontSize: 13.5 }}
                />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    Folder: {targetDirPreview}
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setEditLocation((v) => !v)}
                    style={{ fontSize: 11, padding: '2px 6px', flexShrink: 0 }}
                  >
                    {editLocation ? 'Hide path' : 'Edit folder'}
                  </button>
                </div>

                {editLocation && (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 180px',
                      gap: 8,
                      padding: 10,
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <label htmlFor="new-game-parent-dir" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        Parent Directory
                      </label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          id="new-game-parent-dir"
                          type="text"
                          className="mono"
                          value={form.parentDir}
                          onChange={(e) => setForm((prev) => ({ ...prev, parentDir: e.target.value }))}
                          style={{ flex: 1, fontSize: 11.5 }}
                        />
                        <button
                          type="button"
                          className="ghost"
                          disabled={pickingDirTarget !== null}
                          onClick={() => void handleBrowseParentDir()}
                          style={{
                            padding: '4px 9px',
                            fontSize: 11,
                            border: '1px solid var(--border-subtle)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {pickingDirTarget === 'parent' ? 'Choosing…' : 'Browse…'}
                        </button>
                      </div>
                    </div>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
                      Folder Slug
                      <input
                        type="text"
                        className="mono"
                        value={effectiveSlug}
                        onChange={(e) => {
                          setSlugEdited(true);
                          setForm((prev) => ({ ...prev, slug: e.target.value.toLowerCase() }));
                        }}
                        style={{ fontSize: 11.5 }}
                      />
                    </label>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Engine / Tech Stack</label>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Built-in presets include capture bridge, live sync &amp; stack guides
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  {FLAGSHIP_ENGINE_IDS.filter((id) => id !== 'custom').map((engId) => {
                    const eng = ENGINE_PRESETS[engId];
                    const selected = form.engine === engId;
                    const categoryLabel = eng.category === 'web' ? 'Web' : eng.category === 'native' ? 'Native' : null;
                    return (
                      <button
                        key={engId}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => selectEngine(engId)}
                        style={{
                          flexDirection: 'column',
                          alignItems: 'flex-start',
                          gap: 4,
                          padding: '10px 11px',
                          textAlign: 'left',
                          borderRadius: 'var(--radius-md)',
                          background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: selected ? 'var(--accent-border)' : 'var(--border-subtle)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 6 }}>
                          <strong style={{ fontSize: 12.5, color: selected ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                            {eng.label}
                          </strong>
                          {categoryLabel && (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                padding: '1px 6px',
                                borderRadius: 999,
                                background: selected ? 'var(--accent-soft)' : 'var(--bg-panel)',
                                color: selected ? 'var(--accent-text)' : 'var(--text-tertiary)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              {categoryLabel}
                            </span>
                          )}
                        </div>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                          {eng.subtitle}
                        </span>
                        {eng.bestFor && (
                          <span style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.3 }}>
                            <strong style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Best for:</strong> {eng.bestFor}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {(() => {
                  const customEng = ENGINE_PRESETS.custom;
                  const selected = form.engine === 'custom';
                  return (
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => selectEngine('custom')}
                      style={{
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        gap: 3,
                        padding: '9px 11px',
                        textAlign: 'left',
                        borderRadius: 'var(--radius-md)',
                        background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                        borderColor: selected ? 'var(--accent-border)' : 'var(--border-subtle)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', width: '100%', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 12, color: selected ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                          {customEng.label}
                        </strong>
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {customEng.subtitle}
                        </span>
                      </div>
                      {customEng.bestFor && (
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.3 }}>
                          <strong style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Best for:</strong> {customEng.bestFor}
                        </span>
                      )}
                    </button>
                  );
                })()}

                {form.engine === 'custom' && (
                  <input
                    type="text"
                    placeholder="Optional: specify engine or framework (e.g. Godot 4, PixiJS, LÖVE2D, Raylib, Unity)…"
                    value={form.customEngine || ''}
                    onChange={(e) => setForm((prev) => ({ ...prev, customEngine: e.target.value }))}
                    style={{ width: '100%', padding: '7px 10px', fontSize: 12 }}
                  />
                )}
              </div>

              {form.engine === 'bevy' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Declarative Data Format</label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    {[
                      {
                        id: 'json' as const,
                        label: 'JSON (Fastest Start)',
                        hint: 'Zero data_codec boilerplate; instant reads/writes from the console.',
                      },
                      {
                        id: 'ron' as const,
                        label: 'RON + data_codec',
                        hint: 'Strongly typed Rust game_data crate & codec binary for validated RON editing.',
                      },
                    ].map((opt) => {
                      const selected = form.dataFormat === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setForm((prev) => ({ ...prev, dataFormat: opt.id }))}
                          style={{
                            flexDirection: 'column',
                            alignItems: 'flex-start',
                            gap: 2,
                            padding: '8px 10px',
                            textAlign: 'left',
                            borderRadius: 'var(--radius-md)',
                            background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                            borderColor: selected ? 'var(--accent-border)' : 'var(--border-subtle)',
                          }}
                        >
                          <strong style={{ fontSize: 12, color: selected ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                            {opt.label}
                          </strong>
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{opt.hint}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div
                style={{
                  padding: '10px 11px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                    Core Workspaces
                  </span>
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    <strong>Assets</strong> · <strong>Tuning</strong>
                    {(!ENGINE_PRESETS[form.engine]?.defaultTabs || ENGINE_PRESETS[form.engine].defaultTabs!.includes('levels')) && (
                      <>
                        {' '}
                        · <strong>World &amp; Scene</strong>
                      </>
                    )}{' '}
                    · <strong>Captures</strong> · <strong>Performance</strong> · <strong>Settings</strong>
                  </span>
                </div>
                {form.engine === 'unity' && (
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    <strong>World &amp; Scene</strong> opens as a <strong>1-way Read-Only Unity Mirror</strong> (<span className="mono">MiseSceneSync.cs</span>) for 3D inspection, hierarchy paths &amp; spatial pins while Unity stays your scene editor.
                  </span>
                )}
                {form.engine === 'godot' && (
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    <strong>World &amp; Scene</strong> reads Godot <span className="mono">.tscn</span> scenes directly (read-only with node paths, 2.5D <span className="mono">Sprite3D</span> &amp; spatial pins) alongside optional live-editable <span className="mono">data/scenes/*.json</span> files.
                  </span>
                )}
                {ENGINE_PRESETS[form.engine]?.nativeSceneEditor && form.engine !== 'unity' && form.engine !== 'godot' && (
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    <strong>World &amp; Scene</strong> is off by default for {ENGINE_PRESETS[form.engine].label} since your engine editor handles scenes natively (re-enable anytime in Settings).
                  </span>
                )}
                <Disclosure
                  title={`Optional Starter Labs (Examples${OPTIONAL_TABS.filter((t) => form.tabs.includes(t.id)).length > 0 ? ` · ${OPTIONAL_TABS.filter((t) => form.tabs.includes(t.id)).length} selected` : ''})`}
                  defaultOpen={false}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      Leave unchecked to start clean — you can toggle these anytime in Settings or let your agent author tailored tabs in <span className="mono">.mise-maker/tabs/*.tsx</span>.
                    </span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
                  {OPTIONAL_TABS.filter((t) => !(t.for2DOnly && form.engine === 'three')).map((t) => {
                        const checked = form.tabs.includes(t.id);
                        return (
                          <button
                            key={t.id}
                            type="button"
                            aria-pressed={checked}
                            title={t.hint}
                            onClick={() => toggleOptionalTab(t.id)}
                            style={{
                              fontSize: 11.5,
                              padding: '4px 9px',
                              borderRadius: 'var(--radius-sm)',
                              background: checked ? 'var(--accent-soft)' : 'var(--bg-panel)',
                              borderColor: checked ? 'var(--accent-border)' : 'var(--border-subtle)',
                              color: checked ? 'var(--accent-text)' : 'var(--text-secondary)',
                              fontWeight: checked ? 600 : 400,
                            }}
                          >
                            {checked ? '✓ ' : '+ '}
                            {t.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </Disclosure>
              </div>
            </>
          )}

          {/* STEP 2: ART DIRECTION & ASSET SOURCING */}
          {step === 2 && (() => {
            const queuedPaths = form.assetSourcePaths || [];
            const queuedUploads = form.assetZipUploads || [];
            const totalQueuedPacks = queuedPaths.length + queuedUploads.length;
            const hasProvidedAssets = totalQueuedPacks > 0 || Boolean(assetPathDraft.trim());
            const strictProvidedOnly = Boolean(hasProvidedAssets && form.strictProvidedAssetsOnly !== false);
            const targetAssetsDirLabel = form.engine === 'unity' ? 'Assets' : 'assets';

            const sourcingAndStyleBlock = (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>
                      {hasProvidedAssets ? 'Fallback Asset Sources (for Missing Gaps)' : 'Where should assets come from?'}
                    </label>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                      Saved directly to <span className="mono">pipeline.config.json</span> and enforced in the Kickoff Prompt.
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                    {[
                      {
                        key: 'allow_open_source' as const,
                        title: 'Open-Source / CC0 Packs',
                        desc: 'Kenney, OpenGameArt, Freesound, Poly Pizza (auto-tracks CREDITS.md).',
                      },
                      {
                        key: 'allow_paid_packs' as const,
                        title: 'Scout Paid Packs',
                        desc: 'Allow the agent to recommend itch.io / store packs for your approval.',
                      },
                      {
                        key: 'allow_ai_generation' as const,
                        title: 'AI Generation (Opt-in)',
                        desc: 'Bring your own local or API generators (setup prompt in Settings).',
                      },
                    ].map((src) => {
                      const enabled = form.sourcing[src.key];
                      return (
                        <button
                          key={src.key}
                          type="button"
                          onClick={() => toggleSource(src.key)}
                          style={{
                            flexDirection: 'column',
                            alignItems: 'flex-start',
                            gap: 3,
                            padding: '9px 11px',
                            textAlign: 'left',
                            borderRadius: 'var(--radius-md)',
                            background: enabled ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                            borderColor: enabled ? 'var(--accent-border)' : 'var(--border-subtle)',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                            <strong style={{ fontSize: 12, color: enabled ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                              {src.title}
                            </strong>
                            <span className={enabled ? 'pill pill-approved' : 'pill pill-unreviewed'}>
                              {enabled ? 'On' : 'Off'}
                            </span>
                          </div>
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                            {src.desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                    Default Visual Sourcing Priority
                    {availableVisualTiers.length === 1 ? (
                      <div
                        style={{
                          padding: '6px 10px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-elevated)',
                          border: '1px solid var(--border-subtle)',
                          fontSize: 12,
                          fontWeight: 400,
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {availableVisualTiers[0].label}
                      </div>
                    ) : (
                      <select
                        value={form.defaultVisualTier}
                        onChange={(e) => setForm((prev) => ({ ...prev, defaultVisualTier: e.target.value }))}
                        disabled={availableVisualTiers.length === 0}
                        style={{ fontWeight: 400, fontSize: 12 }}
                      >
                        {availableVisualTiers.length === 0 ? (
                          <option value="">Procedural / Code-drawn only</option>
                        ) : (
                          availableVisualTiers.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))
                        )}
                      </select>
                    )}
                  </label>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                    Default Audio Sourcing Priority
                    <select
                      value={form.defaultAudioTier}
                      onChange={(e) => setForm((prev) => ({ ...prev, defaultAudioTier: e.target.value }))}
                      style={{ fontWeight: 400, fontSize: 12 }}
                    >
                      {availableAudioTiers.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Visual Style</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                    {VISUAL_STYLE_PRESETS.map((v) => {
                      const selected = form.visualStyle === v.id;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => {
                            setVisualStyleTouched(true);
                            setForm((prev) => ({ ...prev, visualStyle: v.id }));
                          }}
                          style={{
                            flexDirection: 'column',
                            alignItems: 'flex-start',
                            gap: 2,
                            padding: '8px 10px',
                            textAlign: 'left',
                            borderRadius: 'var(--radius-md)',
                            background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                            borderColor: selected ? 'var(--accent-border)' : 'var(--border-subtle)',
                          }}
                        >
                          <strong style={{ fontSize: 12, color: selected ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                            {v.label}
                          </strong>
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                            {v.summary}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {form.visualStyle === 'other' && (
                    <input
                      type="text"
                      placeholder="Describe your visual style (e.g. 1-bit Obra Dinn dithering, PS1 vertex-lit 3D, botanical ink & watercolor)…"
                      value={form.customVisualStyle || ''}
                      onChange={(e) => setForm((prev) => ({ ...prev, customVisualStyle: e.target.value }))}
                      style={{ width: '100%', padding: '7px 10px', fontSize: 12 }}
                    />
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Audio Scope</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                    {AUDIO_SCOPE_OPTIONS.map((opt) => {
                      const selected = form.audioScope === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setForm((prev) => ({ ...prev, audioScope: opt.id }))}
                          style={{
                            flexDirection: 'column',
                            alignItems: 'flex-start',
                            gap: 2,
                            padding: '8px 10px',
                            textAlign: 'left',
                            borderRadius: 'var(--radius-md)',
                            background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                            borderColor: selected ? 'var(--accent-border)' : 'var(--border-subtle)',
                          }}
                        >
                          <strong style={{ fontSize: 11.5, color: selected ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                            {opt.label}
                          </strong>
                          <span style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                            {opt.summary}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {form.audioScope === 'other' && (
                    <input
                      type="text"
                      placeholder="Describe your audio plan (e.g. Dynamic synth stems + radio voice lines, rhythm-synced loops)…"
                      value={form.customAudioScope || ''}
                      onChange={(e) => setForm((prev) => ({ ...prev, customAudioScope: e.target.value }))}
                      style={{ width: '100%', padding: '7px 10px', fontSize: 12 }}
                    />
                  )}
                </div>
              </div>
            );

            return (
              <>
                <div
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('Files')) {
                      e.preventDefault();
                      setZipDragOver(true);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget === e.target) setZipDragOver(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setZipDragOver(false);
                    if (e.dataTransfer.files?.length) {
                      void handleZipFilesSelected(e.dataTransfer.files);
                    }
                  }}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: zipDragOver ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                    border: zipDragOver
                      ? '1.5px dashed var(--accent)'
                      : hasProvidedAssets
                        ? '1px solid var(--accent-border)'
                        : '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <input
                    ref={zipInputRef}
                    type="file"
                    multiple
                    accept=".zip,application/zip"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleZipFilesSelected(e.target.files);
                      }
                      e.target.value = '';
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <label htmlFor="new-game-asset-source" style={{ fontSize: 12.5, fontWeight: 600 }}>
                      Starter Assets — .zip(s) or Folders (Optional)
                    </label>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      Copied into <span className="mono">{targetAssetsDirLabel}/</span> · not a live link
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      id="new-game-asset-source"
                      data-testid="new-game-asset-source-input"
                      type="text"
                      className="mono"
                      placeholder="Drop .zip pack(s) here, or paste path to a .zip or folder"
                      value={assetPathDraft}
                      onChange={(e) => setAssetPathDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && assetPathDraft.trim()) {
                          e.preventDefault();
                          handleAddAssetPathDraft();
                        }
                      }}
                      style={{ flex: 1, minWidth: 180, fontSize: 11.5, padding: '6px 9px' }}
                    />
                    {assetPathDraft.trim() && (
                      <button
                        type="button"
                        className="ghost"
                        onClick={handleAddAssetPathDraft}
                        style={{
                          padding: '6px 10px',
                          fontSize: 11.5,
                          border: '1px solid var(--border-subtle)',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        + Add
                      </button>
                    )}
                    <button
                      type="button"
                      className="ghost"
                      data-testid="new-game-choose-zip-btn"
                      disabled={pickingDirTarget !== null}
                      onClick={() => void handleChooseAssetZips()}
                      style={{
                        padding: '6px 10px',
                        fontSize: 11.5,
                        border: '1px solid var(--border-subtle)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {pickingDirTarget === 'zip' ? 'Choosing…' : 'Choose .zip(s)…'}
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      data-testid="new-game-browse-folder-btn"
                      disabled={pickingDirTarget !== null}
                      onClick={() => void handleBrowseAssetFolder()}
                      style={{
                        padding: '6px 10px',
                        fontSize: 11.5,
                        border: '1px solid var(--border-subtle)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {pickingDirTarget === 'folder' ? 'Choosing…' : 'Add Folder…'}
                    </button>
                  </div>

                  {hasProvidedAssets ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {totalQueuedPacks > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)' }}>
                            <span>
                              {totalQueuedPacks === 1
                                ? `1 pack will be copied into ${targetAssetsDirLabel}/`
                                : `${totalQueuedPacks} packs will be copied into ${targetAssetsDirLabel}/<pack>/`}
                            </span>
                            <button
                              type="button"
                              className="ghost"
                              data-testid="new-game-clear-assets-btn"
                              onClick={handleClearProvidedAssets}
                              style={{ padding: '1px 6px', fontSize: 10.5 }}
                            >
                              Clear all
                            </button>
                          </div>
                          {queuedUploads.map((up, idx) => (
                            <div
                              key={`up-${idx}-${up.name}`}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                padding: '5px 8px',
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--bg-panel)',
                                border: '1px solid var(--border-subtle)',
                                fontSize: 11.5,
                              }}
                            >
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                                <span className="badge-neutral" style={{ fontSize: 9.5, padding: '1px 5px', flexShrink: 0 }}>ZIP</span>
                                <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)' }} title={up.name}>
                                  {up.name}
                                </span>
                              </span>
                              <button
                                type="button"
                                className="ghost"
                                onClick={() => removeAssetZipUpload(idx)}
                                aria-label={`Remove ${up.name}`}
                                style={{ padding: '1px 6px', fontSize: 11, flexShrink: 0 }}
                              >
                                ×
                              </button>
                            </div>
                          ))}
                          {queuedPaths.map((p, idx) => {
                            const isZip = p.toLowerCase().endsWith('.zip');
                            return (
                              <div
                                key={`path-${idx}-${p}`}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '5px 8px',
                                  borderRadius: 'var(--radius-sm)',
                                  background: 'var(--bg-panel)',
                                  border: '1px solid var(--border-subtle)',
                                  fontSize: 11.5,
                                }}
                              >
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                                  <span className="badge-neutral" style={{ fontSize: 9.5, padding: '1px 5px', flexShrink: 0 }}>
                                    {isZip ? 'ZIP' : 'DIR'}
                                  </span>
                                  <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)' }} title={p}>
                                    {p}
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  className="ghost"
                                  onClick={() => removeAssetSourcePath(idx)}
                                  aria-label={`Remove ${p}`}
                                  style={{ padding: '1px 6px', fontSize: 11, flexShrink: 0 }}
                                >
                                  ×
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 8,
                          padding: '8px 10px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-panel)',
                          border: '1px solid var(--border-subtle)',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          data-testid="new-game-strict-assets-only"
                          checked={strictProvidedOnly}
                          onChange={(e) =>
                            setForm((prev) => ({
                              ...prev,
                              strictProvidedAssetsOnly: e.target.checked,
                            }))
                          }
                          style={{ marginTop: 2 }}
                        />
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <strong style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                            Only use provided assets
                          </strong>
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                            Do not download, scout, or generate external assets. If the plan requires any asset not found in this pack, pause and tell me before building.
                          </span>
                        </span>
                      </label>
                    </div>
                  ) : (
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                      Provide a <span className="mono">.zip</span> archive or folder of sprites, 3D models, or audio. Assets are copied straight into your new game folder so the project stays self-contained.
                    </span>
                  )}
                </div>

                {!hasProvidedAssets ? (
                  sourcingAndStyleBlock
                ) : strictProvidedOnly ? (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 11.5,
                      color: 'var(--text-secondary)',
                      lineHeight: 1.45,
                    }}
                  >
                    Art style and external sourcing are skipped because your game is locked to the provided assets. Uncheck{' '}
                    <strong>Only use provided assets</strong> above if you want to allow fallback sourcing for missing gaps.
                  </div>
                ) : (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-panel)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <Disclosure
                      title="Fallback sourcing, art style & audio (for gaps not covered by your pack)"
                      defaultOpen
                    >
                      <div style={{ paddingTop: 10 }}>{sourcingAndStyleBlock}</div>
                    </Disclosure>
                  </div>
                )}
              </>
            );
          })()}

          {/* STEP 3: MILESTONE, REFERENCES & PITCH */}
          {step === 3 && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>First Milestone Strategy</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                  {MILESTONE_OPTIONS.map((opt) => {
                    const selected = form.milestone === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setForm((prev) => ({ ...prev, milestone: opt.id }))}
                        style={{
                          flexDirection: 'column',
                          alignItems: 'flex-start',
                          gap: 3,
                          padding: '9px 10px',
                          textAlign: 'left',
                          borderRadius: 'var(--radius-md)',
                          background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: selected ? 'var(--accent-border)' : 'var(--border-subtle)',
                        }}
                      >
                        <strong style={{ fontSize: 11.5, color: selected ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                          {opt.label}
                        </strong>
                        <span style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                          {opt.summary}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {form.milestone === 'other' && (
                  <input
                    type="text"
                    placeholder="Describe your first milestone target (e.g. Physics movement toy, Card combat loop in 1 encounter)…"
                    value={form.customMilestone || ''}
                    onChange={(e) => setForm((prev) => ({ ...prev, customMilestone: e.target.value }))}
                    style={{ width: '100%', padding: '7px 10px', fontSize: 12 }}
                  />
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>Studio Integrations &amp; Repo Setup</label>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 8,
                    padding: 10,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={form.enableCaptureHotkey}
                      onChange={(e) => setForm((prev) => ({ ...prev, enableCaptureHotkey: e.target.checked }))}
                    />
                    <span>
                      <strong>Playtest screenshot hotkey</strong>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        Save PNGs to <span className="mono">docs/captures/</span> for visual feedback.
                      </div>
                    </span>
                  </label>

                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={form.initGit}
                      onChange={(e) => setForm((prev) => ({ ...prev, initGit: e.target.checked }))}
                    />
                    <span>
                      <strong>Initialize Git repo</strong>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        Run <span className="mono">git init</span> + engine <span className="mono">.gitignore</span>.
                      </div>
                    </span>
                  </label>

                  {(form.engine === 'three' || form.engine === 'phaser') && (
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        data-testid="new-game-scaffold-starter"
                        checked={Boolean(form.scaffoldStarter)}
                        onChange={(e) => setForm((prev) => ({ ...prev, scaffoldStarter: e.target.checked }))}
                      />
                      <span>
                        <strong>Scaffold minimal runnable starter</strong>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          Writes minimal <span className="mono">package.json</span>, Vite config, bridge &amp; starter scene.
                        </div>
                      </span>
                    </label>
                  )}

                  {form.engine === 'unity' && (
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        data-testid="new-game-scaffold-unity-bridge"
                        checked={Boolean(form.scaffoldStarter)}
                        onChange={(e) => setForm((prev) => ({ ...prev, scaffoldStarter: e.target.checked }))}
                      />
                      <span>
                        <strong>Scaffold <span className="mono">Assets/MiseMaker/MiseBridge.cs</span></strong>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          Drop-in zero-dependency Unity Play Mode bridge for <span className="mono">\</span>/<span className="mono">F10</span> captures, live heartbeat, remote <strong>Snap Now</strong>, console errors &amp; perf.
                        </div>
                      </span>
                    </label>
                  )}

                  {form.engine === 'godot' && (
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        data-testid="new-game-scaffold-godot-starter"
                        checked={Boolean(form.scaffoldStarter)}
                        onChange={(e) => setForm((prev) => ({ ...prev, scaffoldStarter: e.target.checked }))}
                      />
                      <span>
                        <strong>Scaffold minimal Godot 4 starter + <span className="mono">mise_bridge.gd</span></strong>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          Writes runnable <span className="mono">project.godot</span>, <span className="mono">scenes/main.tscn</span>, <span className="mono">scripts/main.gd</span>, <span className="mono">data/tuning.json</span> &amp; <span className="mono">mise_bridge.gd</span> Autoload.
                        </div>
                      </span>
                    </label>
                  )}

                  {form.engine === 'bevy' && (
                    <>
                      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={form.enableCaptureViews}
                          onChange={(e) => setForm((prev) => ({ ...prev, enableCaptureViews: e.target.checked }))}
                        />
                        <span>
                          <strong>Automated <span className="mono">--capture-views</span></strong>
                          <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                            Agent renders &amp; visually verifies its own frames.
                          </div>
                        </span>
                      </label>

                      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={form.enableBevyRemote}
                          onChange={(e) => setForm((prev) => ({ ...prev, enableBevyRemote: e.target.checked }))}
                        />
                        <span>
                          <strong>Live <span className="mono">bevy_remote</span> bridge</strong>
                          <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                            Optional — skip for faster initial prototyping.
                          </div>
                        </span>
                      </label>
                    </>
                  )}
                </div>
              </div>

              {/* Reference Material, Links & Local Files */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: 12,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <label style={{ fontSize: 12, fontWeight: 600 }}>Reference Material, Links &amp; Moodboard (Optional)</label>
                    <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 1 }}>
                      Saved to <span className="mono">docs/REFERENCES.md</span> &amp; <span className="mono">docs/references/</span> and linked in the Kickoff Prompt.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    style={{ fontSize: 11.5, padding: '4px 9px', flexShrink: 0 }}
                  >
                    + Attach Files…
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/*,.pdf,.md,.txt,.json,.ron"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleAttachFiles(e.target.files)}
                  />
                </div>

                {/* Add Link / Inspiration Row */}
                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr auto', gap: 6 }}>
                  <input
                    type="text"
                    placeholder="URL, game title, or local path (https://…, Steam/itch, Hades…)"
                    value={refUrlDraft}
                    onChange={(e) => setRefUrlDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addReferenceLink();
                      }
                    }}
                    style={{ fontSize: 11.5 }}
                  />
                  <input
                    type="text"
                    placeholder="Note (e.g. color palette, UI clarity, combat feel)"
                    value={refNoteDraft}
                    onChange={(e) => setRefNoteDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addReferenceLink();
                      }
                    }}
                    style={{ fontSize: 11.5 }}
                  />
                  <button
                    type="button"
                    disabled={!refUrlDraft.trim()}
                    onClick={addReferenceLink}
                    style={{ fontSize: 11.5, padding: '5px 10px' }}
                  >
                    + Add
                  </button>
                </div>

                {/* Added Links List */}
                {referenceLinks.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {referenceLinks.map((ref) => (
                      <div
                        key={ref.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '5px 8px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-panel)',
                          border: '1px solid var(--border-subtle)',
                          fontSize: 11.5,
                        }}
                      >
                        <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{ref.urlOrTitle}</span>
                          {ref.note && <span style={{ color: 'var(--text-secondary)' }}> — {ref.note}</span>}
                        </div>
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => removeReferenceLink(ref.id)}
                          title="Remove reference"
                          style={{ padding: '1px 5px', fontSize: 11 }}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Attached Local Files List */}
                {referenceFiles.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {referenceFiles.map((file, idx) => {
                      const isImage = file.mimeType.startsWith('image/');
                      return (
                        <div
                          key={`${file.name}-${idx}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '5px 8px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--bg-panel)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          {isImage ? (
                            <img
                              src={file.dataBase64}
                              alt={file.name}
                              style={{
                                width: 32,
                                height: 32,
                                objectFit: 'cover',
                                borderRadius: 4,
                                border: '1px solid var(--border-subtle)',
                                flexShrink: 0,
                              }}
                            />
                          ) : (
                            <span
                              className="mono"
                              style={{
                                width: 32,
                                height: 32,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                borderRadius: 4,
                                background: 'var(--bg-elevated)',
                                fontSize: 10,
                                color: 'var(--text-muted)',
                                flexShrink: 0,
                              }}
                            >
                              DOC
                            </span>
                          )}
                          <span
                            className="mono"
                            style={{
                              fontSize: 11,
                              color: 'var(--text-primary)',
                              maxWidth: 180,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              flexShrink: 0,
                            }}
                            title={file.name}
                          >
                            {file.name}
                          </span>
                          <input
                            type="text"
                            placeholder="Optional note about this file…"
                            value={file.note || ''}
                            onChange={(e) => updateAttachedFileNote(idx, e.target.value)}
                            style={{ flex: 1, fontSize: 11, padding: '4px 7px' }}
                          />
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => removeAttachedFile(idx)}
                            title="Remove file"
                            style={{ padding: '2px 6px', fontSize: 11 }}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Game Design Document (GDD) Upload / Copy */}
              {(() => {
                const gddPathTrimmed = (form.gddSourcePath || '').trim();
                const hasGdd = Boolean(form.gddUpload || gddPathTrimmed);
                const gddDisplayName =
                  form.gddUpload?.name ||
                  gddPathTrimmed.split(/[/\\]/).filter(Boolean).pop() ||
                  '';
                const gddLower = gddDisplayName.toLowerCase();
                const isMarkdownGdd =
                  gddLower.endsWith('.md') ||
                  gddLower.endsWith('.markdown') ||
                  gddLower.endsWith('.txt');
                const gddDestLabel = hasGdd
                  ? isMarkdownGdd
                    ? 'docs/GAME_DESIGN.md'
                    : `docs/gdd/${gddDisplayName}`
                  : 'docs/GAME_DESIGN.md';

                return (
                  <>
                    <div
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes('Files')) {
                          e.preventDefault();
                          setGddDragOver(true);
                        }
                      }}
                      onDragLeave={(e) => {
                        if (e.currentTarget === e.target) setGddDragOver(false);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setGddDragOver(false);
                        const dropped = e.dataTransfer.files?.[0];
                        if (dropped) void handleGddFileSelected(dropped);
                      }}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        padding: 12,
                        borderRadius: 'var(--radius-md)',
                        background: gddDragOver ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                        border: gddDragOver
                          ? '1.5px dashed var(--accent)'
                          : hasGdd
                            ? '1px solid var(--accent-border)'
                            : '1px solid var(--border-subtle)',
                      }}
                    >
                      <input
                        ref={gddInputRef}
                        type="file"
                        accept=".md,.markdown,.txt,.pdf,.docx,.rtf,.odt"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const picked = e.target.files?.[0] || null;
                          if (picked) void handleGddFileSelected(picked);
                          e.target.value = '';
                        }}
                      />
                      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <label htmlFor="new-game-gdd-path" style={{ fontSize: 12, fontWeight: 600 }}>
                          Game Design Doc (GDD) (Optional)
                        </label>
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          Copied to <span className="mono">{gddDestLabel}</span> · used as source of truth
                        </span>
                      </div>

                      {form.gddUpload ? (
                        <div
                          data-testid="new-game-gdd-attached"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '6px 9px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--bg-panel)',
                            border: '1px solid var(--border-subtle)',
                            fontSize: 11.5,
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                            <span className="badge-neutral" style={{ fontSize: 9.5, padding: '1px 5px', flexShrink: 0 }}>
                              {isMarkdownGdd ? 'MD' : 'DOC'}
                            </span>
                            <span
                              className="mono"
                              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)' }}
                              title={form.gddUpload.name}
                            >
                              {form.gddUpload.name}
                            </span>
                          </span>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="ghost"
                              data-testid="new-game-upload-gdd-btn"
                              disabled={pickingDirTarget !== null}
                              onClick={() => void handleChooseGddFile()}
                              style={{ padding: '2px 7px', fontSize: 11 }}
                            >
                              Replace…
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              data-testid="new-game-clear-gdd-btn"
                              onClick={handleClearGdd}
                              aria-label="Remove GDD"
                              style={{ padding: '2px 6px', fontSize: 11 }}
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <input
                            id="new-game-gdd-path"
                            data-testid="new-game-gdd-path-input"
                            type="text"
                            className="mono"
                            placeholder="Drop a GDD (.md, .txt, .pdf, .docx) here, or paste its file path"
                            value={form.gddSourcePath || ''}
                            onChange={(e) =>
                              setForm((prev) => ({
                                ...prev,
                                gddSourcePath: e.target.value,
                                gddUpload: undefined,
                              }))
                            }
                            style={{ flex: 1, minWidth: 180, fontSize: 11.5, padding: '6px 9px' }}
                          />
                          {gddPathTrimmed && (
                            <button
                              type="button"
                              className="ghost"
                              data-testid="new-game-clear-gdd-btn"
                              onClick={handleClearGdd}
                              aria-label="Clear GDD path"
                              style={{
                                padding: '6px 8px',
                                fontSize: 11.5,
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              ×
                            </button>
                          )}
                          <button
                            type="button"
                            className="ghost"
                            data-testid="new-game-upload-gdd-btn"
                            disabled={pickingDirTarget !== null}
                            onClick={() => void handleChooseGddFile()}
                            style={{
                              padding: '6px 10px',
                              fontSize: 11.5,
                              border: '1px solid var(--border-subtle)',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {pickingDirTarget === 'gdd' ? 'Choosing…' : 'Upload GDD…'}
                          </button>
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                        <label style={{ fontSize: 12, fontWeight: 600 }}>
                          {hasGdd ? 'Additional Focus & Milestone Notes (Optional)' : 'Your Game Idea (Optional)'}
                        </label>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {hasGdd
                            ? 'Your GDD is already linked as the source of truth'
                            : 'Leave blank to get a placeholder section in the prompt'}
                        </span>
                      </div>
                      <textarea
                        rows={hasGdd ? 3 : 4}
                        placeholder={
                          hasGdd
                            ? 'Optional scope focus or overrides for Milestone 1 (e.g. "Start with the core combat room only", "Defer crafting until Milestone 2")…'
                            : 'Describe the core loop, player fantasy, controls, mood/references, or leave this blank and fill it in when pasting the prompt into your coding agent…'
                        }
                        value={form.pitch}
                        onChange={(e) => setForm((prev) => ({ ...prev, pitch: e.target.value }))}
                        style={{ width: '100%', resize: 'vertical', lineHeight: 1.45 }}
                      />
                    </div>
                  </>
                );
              })()}
            </>
          )}

          {/* STEP 4: CREATED + KICKOFF PROMPT */}
          {step === 4 && created && (
            <>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--status-approved-soft)',
                  border: '1px solid var(--status-approved-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--status-approved)' }}>
                    ✓ Project scaffolded cleanly
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void handleCopyPath()}
                    style={{ fontSize: 11, padding: '2px 8px' }}
                  >
                    {copiedPath ? 'Path Copied ✓' : 'Copy Folder Path'}
                  </button>
                </div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-primary)', wordBreak: 'break-all' }}>
                  {created.project.gameDir}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  Created: {created.createdFiles.slice(0, 12).join(', ')}
                  {created.createdFiles.length > 12 ? ` (+${created.createdFiles.length - 12} more)` : ''}
                  {created.gitInitialized ? ' · git initialized' : ''}
                </div>
                {created.importedGdd && (
                  <div style={{ fontSize: 11.5, color: 'var(--status-approved)', fontWeight: 500 }}>
                    Copied GDD <span className="mono">{created.importedGdd.originalName}</span> to{' '}
                    <span className="mono">{created.importedGdd.rel}</span> (referenced as source of truth in Kickoff Prompt).
                  </div>
                )}
                {created.importedAssets && created.importedAssets.copiedCount > 0 && (
                  <div style={{ fontSize: 11.5, color: 'var(--status-approved)', fontWeight: 500 }}>
                    Copied {created.importedAssets.copiedCount} starter asset{created.importedAssets.copiedCount === 1 ? '' : 's'} from{' '}
                    <span className="mono">{created.importedAssets.sourceLabel}</span> into{' '}
                    <span className="mono">{created.config.assetsDir}/</span> (self-contained, indexed in{' '}
                    <span className="mono">docs/imported_assets.json</span>).
                  </div>
                )}
              </div>

              {mcpStatusApi && (
                <McpConnectPanel
                  status={mcpStatusApi.status}
                  toolRoot={toolRoot || projectsApi.toolRoot}
                  gameDir={created.project.gameDir}
                  variant="compact"
                  title="1. Connect Your Coding Agent (Local MCP)"
                  onRefreshStatus={mcpStatusApi.refresh}
                  dataTestId="new-game-handoff-mcp-panel"
                />
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>
                    {mcpStatusApi ? '2. Kickoff Prompt for Your Coding Agent' : 'Kickoff Prompt for Your Coding Agent'}
                  </label>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {form.pitch.trim() || created.importedGdd
                      ? 'Ready to copy — or tweak directly below'
                      : 'Add your game description under “My Game Idea”, then copy'}
                  </span>
                </div>
                <textarea
                  rows={14}
                  value={promptDraft}
                  onChange={(e) => setPromptDraft(e.target.value)}
                  className="mono"
                  style={{
                    width: '100%',
                    fontSize: 11.5,
                    lineHeight: 1.5,
                    resize: 'vertical',
                    padding: 10,
                  }}
                />
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div
          style={{
            padding: '12px 18px',
            borderTop: '1px solid var(--border-subtle)',
            background: 'var(--bg-elevated)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
          }}
        >
          {step !== 4 ? (
            <>
              <div>
                {step > 1 ? (
                  <button type="button" onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3) : s))}>
                    ← Back
                  </button>
                ) : (
                  <button type="button" className="ghost" onClick={onClose}>
                    Cancel
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {step < 3 ? (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      if (step === 1 && !form.title.trim()) {
                        setError('Give your game a working title first.');
                        return;
                      }
                      setError(null);
                      setStep((s) => ((s + 1) as 2 | 3));
                    }}
                  >
                    Next
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={creating}
                    onClick={() => void handleCreate()}
                  >
                    {creating ? 'Creating Project…' : 'Create Project & Generate Prompt'}
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={switchingToNew || isAlreadyActive}
                onClick={() => void handleSwitchToCreated()}
                className={isAlreadyActive ? 'active' : undefined}
              >
                {isAlreadyActive
                  ? 'Active in Studio ✓'
                  : switchingToNew
                    ? 'Switching Studio…'
                    : `Switch Studio to ${created?.project.title || 'New Game'}`}
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="primary"
                  onClick={async () => {
                    await handleCopyPrompt();
                    if (!isAlreadyActive) await handleSwitchToCreated();
                  }}
                >
                  {copiedPrompt ? 'Copied Kickoff Prompt ✓' : 'Copy Kickoff Prompt'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!isAlreadyActive) await handleSwitchToCreated();
                    onClose();
                  }}
                >
                  {isAlreadyActive ? `Open ${created?.project.title || 'Project'}` : 'Done'}
                </button>
              </div>
            </>
          )}
        </div>
    </ModalShell>
  );
};
