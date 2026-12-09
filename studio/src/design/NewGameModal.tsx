import React, { useEffect, useMemo, useState } from 'react';
import {
  AUDIO_DEFAULT_TIERS,
  AUDIO_SCOPE_OPTIONS,
  createDefaultProjectRequest,
  ENGINE_PRESETS,
  GENRE_PRESETS,
  MILESTONE_OPTIONS,
  slugifyProjectName,
  VISUAL_DEFAULT_TIERS,
  VISUAL_STYLE_PRESETS,
} from '../shared/projectPresets.ts';
import type {
  CreateProjectRequest,
  CreateProjectResponse,
  NewGameEngine,
} from '../shared/types.ts';
import { useHotkeys } from './useHotkeys.ts';
import type { ProjectsApi } from './useProjects.ts';

export interface NewGameModalProps {
  open: boolean;
  onClose: () => void;
  projectsApi: ProjectsApi;
  activeGameDir: string;
  onSwitchProject: (gameDir: string) => Promise<void>;
}

const STEP_LABELS = ['1. Basics & Stack', '2. Art & Assets', '3. Milestone & Pitch'];

const OPTIONAL_TABS: Array<{ id: string; label: string; hint: string }> = [
  { id: 'sprites', label: 'Animation', hint: '2D sprite-sheet slicer, foot anchor & hitboxes' },
  { id: 'levels', label: 'World', hint: '2D room/wall/torch blueprint & spatial pins' },
  { id: 'combat', label: 'Combat', hint: 'Melee frame scrubber (windup/active/recovery/parry)' },
];

export const NewGameModal: React.FC<NewGameModalProps> = ({
  open,
  onClose,
  projectsApi,
  activeGameDir,
  onSwitchProject,
}) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [form, setForm] = useState<CreateProjectRequest>(() =>
    createDefaultProjectRequest(projectsApi.defaultParentDir)
  );
  const [slugEdited, setSlugEdited] = useState(false);
  const [editLocation, setEditLocation] = useState(false);
  const [showTabOverrides, setShowTabOverrides] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateProjectResponse | null>(null);
  const [promptDraft, setPromptDraft] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [switchingToNew, setSwitchingToNew] = useState(false);

  // Reset wizard whenever opened fresh
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setForm(createDefaultProjectRequest(projectsApi.defaultParentDir));
    setSlugEdited(false);
    setEditLocation(false);
    setShowTabOverrides(false);
    setCreating(false);
    setError(null);
    setCreated(null);
    setPromptDraft('');
    setCopiedPrompt(false);
    setCopiedPath(false);
    setSwitchingToNew(false);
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

  const selectGenrePreset = (genreId: string) => {
    const preset = GENRE_PRESETS.find((g) => g.id === genreId);
    if (!preset) return;
    setForm((prev) => ({
      ...prev,
      genre: preset.genre,
      tabs: [...preset.defaultTabs],
      visualStyle: preset.defaultVisualStyle,
    }));
  };

  const selectEngine = (engine: NewGameEngine) => {
    const preset = ENGINE_PRESETS[engine];
    setForm((prev) => ({
      ...prev,
      engine,
      dataFormat: engine === 'bevy' ? prev.dataFormat : preset.defaultDataFormat,
      enableCaptureViews: engine === 'bevy',
      enableBevyRemote: engine === 'bevy' ? prev.enableBevyRemote : false,
    }));
  };

  const toggleOptionalTab = (tabId: string) => {
    setForm((prev) => {
      const next = new Set(prev.tabs);
      if (next.has(tabId)) next.delete(tabId);
      else next.add(tabId);
      next.add('assets');
      return { ...prev, tabs: Array.from(next) };
    });
  };

  const toggleSource = (key: keyof CreateProjectRequest['sourcing']) => {
    setForm((prev) => ({
      ...prev,
      sourcing: {
        ...prev.sourcing,
        [key]: !prev.sourcing[key],
      },
    }));
  };

  const handleCreate = async () => {
    setError(null);
    if (!form.title.trim()) {
      setError('Give your game a working title first.');
      setStep(1);
      return;
    }
    setCreating(true);
    try {
      const payload: CreateProjectRequest = {
        ...form,
        title: form.title.trim(),
        slug: effectiveSlug,
        parentDir: form.parentDir.trim() || projectsApi.defaultParentDir,
      };
      const res = await projectsApi.createProject(payload);
      setCreated(res);
      setPromptDraft(res.kickoffPrompt);
      setStep(4);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(promptDraft);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2000);
    } catch {
      setError('Clipboard copy failed — select the prompt text and copy manually.');
    }
  };

  const handleCopyPath = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.project.gameDir);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // ignore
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

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 110,
        background: 'rgba(5, 7, 10, 0.78)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 700,
          maxWidth: '94vw',
          maxHeight: '88vh',
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.6)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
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
                ? 'Config files are ready — copy this prompt into a fresh Antigravity workspace opened on the new folder.'
                : 'Configure your folder, tabs, and asset sourcing once; get a tailored kickoff prompt for Antigravity.'}
            </span>
          </div>
          <button className="ghost" onClick={onClose} style={{ padding: '4px 8px', fontSize: 12 }}>
            Close <span className="kbd">Esc</span>
          </button>
        </div>

        {/* Stepper Bar (Steps 1–3) */}
        {step !== 4 && (
          <div
            style={{
              display: 'flex',
              gap: 6,
              padding: '10px 18px',
              background: '#0e1016',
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
                      ? 'var(--accent)'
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
                background: 'rgba(248, 81, 73, 0.12)',
                border: '1px solid rgba(248, 81, 73, 0.35)',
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
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
                      Parent Directory
                      <input
                        type="text"
                        className="mono"
                        value={form.parentDir}
                        onChange={(e) => setForm((prev) => ({ ...prev, parentDir: e.target.value }))}
                        style={{ fontSize: 11.5 }}
                      />
                    </label>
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Genre & Perspective</label>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setShowTabOverrides((v) => !v)}
                    style={{ fontSize: 11, padding: '2px 6px' }}
                  >
                    {showTabOverrides ? 'Hide Studio tabs' : `Studio tabs (${form.tabs.length + 2})`}
                  </button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  {GENRE_PRESETS.map((preset) => {
                    const selected = form.genre === preset.genre;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => selectGenrePreset(preset.id)}
                        style={{
                          flexDirection: 'column',
                          alignItems: 'flex-start',
                          gap: 3,
                          padding: '9px 11px',
                          textAlign: 'left',
                          borderRadius: 'var(--radius-md)',
                          background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: selected ? 'rgba(240, 136, 62, 0.55)' : 'var(--border-subtle)',
                        }}
                      >
                        <strong style={{ fontSize: 12.5, color: selected ? 'var(--accent)' : 'var(--text-primary)' }}>
                          {preset.label}
                        </strong>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                          {preset.summary}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {showTabOverrides && (
                  <div
                    style={{
                      padding: 10,
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      <strong>Assets</strong>, <strong>Captures</strong>, and <strong>Settings</strong> are always enabled. Toggle genre-specific tabs:
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {OPTIONAL_TABS.map((t) => {
                        const checked = form.tabs.includes(t.id);
                        return (
                          <label
                            key={t.id}
                            title={t.hint}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: 12,
                              padding: '4px 8px',
                              borderRadius: 'var(--radius-sm)',
                              background: 'var(--bg-panel)',
                              border: '1px solid var(--border-subtle)',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleOptionalTab(t.id)}
                            />
                            <span>{t.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>Engine / Tech Stack</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  {(Object.keys(ENGINE_PRESETS) as NewGameEngine[]).map((engId) => {
                    const eng = ENGINE_PRESETS[engId];
                    const selected = form.engine === engId;
                    return (
                      <button
                        key={engId}
                        type="button"
                        onClick={() => selectEngine(engId)}
                        style={{
                          flexDirection: 'column',
                          alignItems: 'flex-start',
                          gap: 2,
                          padding: '8px 10px',
                          textAlign: 'left',
                          borderRadius: 'var(--radius-md)',
                          background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: selected ? 'rgba(240, 136, 62, 0.55)' : 'var(--border-subtle)',
                        }}
                      >
                        <strong style={{ fontSize: 12, color: selected ? 'var(--accent)' : 'var(--text-primary)' }}>
                          {eng.label}
                        </strong>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                          {eng.subtitle}
                        </span>
                      </button>
                    );
                  })}
                </div>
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
                        hint: 'Strongly typed Rust game_data crate & codec binary (like Cindervault).',
                      },
                    ].map((opt) => {
                      const selected = form.dataFormat === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setForm((prev) => ({ ...prev, dataFormat: opt.id }))}
                          style={{
                            flexDirection: 'column',
                            alignItems: 'flex-start',
                            gap: 2,
                            padding: '8px 10px',
                            textAlign: 'left',
                            borderRadius: 'var(--radius-md)',
                            background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                            borderColor: selected ? 'rgba(240, 136, 62, 0.55)' : 'var(--border-subtle)',
                          }}
                        >
                          <strong style={{ fontSize: 12, color: selected ? 'var(--accent)' : 'var(--text-primary)' }}>
                            {opt.label}
                          </strong>
                          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{opt.hint}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {/* STEP 2: ART DIRECTION & ASSET SOURCING */}
          {step === 2 && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Where should assets come from?</label>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                    Saved directly to <span className="mono">pipeline.config.json</span> and enforced in the Kickoff Prompt.
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
                  {[
                    {
                      key: 'allow_open_source' as const,
                      title: 'Open-Source / CC0 Packs',
                      desc: 'Kenney, OpenGameArt, Freesound, Poly Pizza (auto-tracks CREDITS.md).',
                    },
                    {
                      key: 'allow_drive_reuse' as const,
                      title: 'Drive Asset Library Reuse',
                      desc: 'Check & reuse approved textures, models, and audio from your Drive catalog.',
                    },
                    {
                      key: 'allow_ai_generation' as const,
                      title: 'AI Generation',
                      desc: 'Local mflux, Colab batch/LoRA, Nano Banana, TangoFlux, ACE-Step.',
                    },
                    {
                      key: 'allow_paid_packs' as const,
                      title: 'Scout Paid Packs',
                      desc: 'Allow the agent to recommend itch.io / store packs for your approval.',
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
                          borderColor: enabled ? 'rgba(240, 136, 62, 0.5)' : 'var(--border-subtle)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                          <strong style={{ fontSize: 12, color: enabled ? 'var(--accent)' : 'var(--text-primary)' }}>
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
                        onClick={() => setForm((prev) => ({ ...prev, visualStyle: v.id }))}
                        style={{
                          flexDirection: 'column',
                          alignItems: 'flex-start',
                          gap: 2,
                          padding: '8px 10px',
                          textAlign: 'left',
                          borderRadius: 'var(--radius-md)',
                          background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: selected ? 'rgba(240, 136, 62, 0.55)' : 'var(--border-subtle)',
                        }}
                      >
                        <strong style={{ fontSize: 12, color: selected ? 'var(--accent)' : 'var(--text-primary)' }}>
                          {v.label}
                        </strong>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                          {v.summary}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>Audio Scope</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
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
                          borderColor: selected ? 'rgba(240, 136, 62, 0.55)' : 'var(--border-subtle)',
                        }}
                      >
                        <strong style={{ fontSize: 11.5, color: selected ? 'var(--accent)' : 'var(--text-primary)' }}>
                          {opt.label}
                        </strong>
                        <span style={{ fontSize: 10.5, color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                          {opt.summary}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* STEP 3: MILESTONE, INTEGRATIONS & PITCH */}
          {step === 3 && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>First Milestone Strategy</label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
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
                          padding: '9px 11px',
                          textAlign: 'left',
                          borderRadius: 'var(--radius-md)',
                          background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: selected ? 'rgba(240, 136, 62, 0.55)' : 'var(--border-subtle)',
                        }}
                      >
                        <strong style={{ fontSize: 12, color: selected ? 'var(--accent)' : 'var(--text-primary)' }}>
                          {opt.label}
                        </strong>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                          {opt.summary}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 600 }}>Console Integrations & Repo Setup</label>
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

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Your Game Idea (Optional)</label>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Leave blank to get a placeholder section in the prompt
                  </span>
                </div>
                <textarea
                  rows={5}
                  placeholder="Describe the core loop, player fantasy, controls, mood/references, or leave this blank and fill it in when pasting the prompt into Antigravity…"
                  value={form.pitch}
                  onChange={(e) => setForm((prev) => ({ ...prev, pitch: e.target.value }))}
                  style={{ width: '100%', resize: 'vertical', lineHeight: 1.45 }}
                />
              </div>
            </>
          )}

          {/* STEP 4: CREATED + KICKOFF PROMPT */}
          {step === 4 && created && (
            <>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'rgba(63, 185, 80, 0.1)',
                  border: '1px solid rgba(63, 185, 80, 0.3)',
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
                  Created: {created.createdFiles.map((f) => f).join(', ')}
                  {created.gitInitialized ? ' · git initialized' : ''}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>
                    Kickoff Prompt for Antigravity
                  </label>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {form.pitch.trim()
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
            background: '#0e1016',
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
                    Next →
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
                  ? 'Active in Console ✓'
                  : switchingToNew
                    ? 'Switching Console…'
                    : `Switch Console to ${created?.project.title || 'New Game'}`}
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button type="button" className="primary" onClick={() => void handleCopyPrompt()}>
                  {copiedPrompt ? 'Copied Kickoff Prompt ✓' : 'Copy Kickoff Prompt'}
                </button>
                <button type="button" onClick={onClose}>
                  Done
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
