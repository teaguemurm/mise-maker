import React, { useState } from 'react';
import { SplitInspector } from '../design/SplitInspector.tsx';
import type { AudioPresetConfig, TierOptionConfig } from '../shared/types.ts';
import { CORE_TABS, OPTIONAL_LAB_TABS, type StudioTabContext } from './registry.ts';

type PipelineSection = 'workspace' | 'sourcing' | 'visual' | 'audio' | 'ingest';

const SECTIONS: Array<{ id: PipelineSection; label: string; desc: string }> = [
  { id: 'workspace', label: 'Workspace & Modules', desc: 'Enable or hide specialized genre labs for this project' },
  { id: 'sourcing', label: 'Sourcing & Approaches', desc: 'Open-source, paid packs, library reuse, optional AI' },
  { id: 'visual', label: 'Visual Style & Packing', desc: 'Style prompts, pixel finishing & sprite grid defaults' },
  { id: 'audio', label: 'Audio Mastering', desc: 'Loudness, EQ & duration curves' },
  { id: 'ingest', label: 'Import Packs & Credits', desc: 'Import local .zip/folder packs + CREDITS.md' },
];

export const PipelineTab: React.FC<StudioTabContext> = ({
  config,
  pipelineApi,
  runAction,
  updateTabsConfig,
  onSelectTab,
}) => {
  const [section, setSection] = useState<PipelineSection>('workspace');
  const [saveMsg, setSaveMsg] = useState('');
  const [tabsBusy, setTabsBusy] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');

  // Pack Ingest Form state
  const [sourcePath, setSourcePath] = useState('');
  const [targetSubdir, setTargetSubdir] = useState('textures');
  const [finishMode, setFinishMode] = useState<'none' | 'pixelize' | 'pack-spritesheet' | 'audio-dsp'>('none');
  const [audioPreset, setAudioPreset] = useState('impact_dry');
  const [globPattern, setGlobPattern] = useState('*');
  const [sourceType, setSourceType] = useState<'cc0' | 'cc_by' | 'commercial' | 'hand_authored'>('cc0');
  const [licenseName, setLicenseName] = useState('CC0-1.0');
  const [authorName, setAuthorName] = useState('');
  const [packName, setPackName] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [attrRequired, setAttrRequired] = useState(false);
  const [ingesting, setIngesting] = useState(false);

  const cfg = pipelineApi.config;

  const handleToggleLab = async (tabId: string) => {
    setTabsBusy(true);
    setSaveMsg('');
    try {
      const current = new Set(config.tabs || []);
      if (current.has(tabId)) current.delete(tabId);
      else current.add(tabId);
      await updateTabsConfig(Array.from(current));
      setSaveMsg('Updated studio.config.json workspace modules');
    } finally {
      setTabsBusy(false);
    }
  };

  const handleSave = async () => {
    setSaveMsg('');
    const ok = await pipelineApi.saveConfig();
    setSaveMsg(ok ? 'Saved pipeline.config.json' : 'Failed to save pipeline.config.json');
  };

  const handleIngest = async () => {
    if (!sourcePath.trim()) {
      setSaveMsg('Enter a local path to a .zip archive, folder, or media file.');
      return;
    }
    setIngesting(true);
    setSaveMsg('');
    try {
      const res = await runAction('ingest-pack', {
        source: sourcePath.trim(),
        targetSubdir,
        finish: finishMode,
        audioPreset,
        glob: globPattern || '*',
        sourceType,
        license: licenseName,
        author: authorName || 'Unknown',
        packName,
        sourceUrl,
        attributionRequired: attrRequired,
      });
      if (res.ok) {
        await pipelineApi.refreshProvenance();
        setSaveMsg('Ingested pack & updated Asset Review Gate + CREDITS.md');
      } else {
        setSaveMsg(`Ingest failed: ${res.stderr || 'see toast'}`);
      }
    } finally {
      setIngesting(false);
    }
  };

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
        Studio &amp; Asset Settings
      </div>
      {SECTIONS.map((sec) => (
        <button
          key={sec.id}
          className={section === sec.id ? 'active' : ''}
          onClick={() => setSection(sec.id)}
          style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2, padding: '8px 10px', textAlign: 'left' }}
        >
          <strong style={{ fontSize: 12 }}>{sec.label}</strong>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{sec.desc}</span>
        </button>
      ))}

      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          Config: {pipelineApi.existsOnDisk ? 'pipeline.config.json' : 'Studio Defaults (unsaved)'}
        </div>
        <button
          className="primary"
          disabled={pipelineApi.saving || !cfg}
          onClick={() => void handleSave()}
        >
          {pipelineApi.saving ? 'Saving…' : pipelineApi.dirty ? 'Save Settings *' : 'Save Settings'}
        </button>
        <button className="ghost" onClick={() => void pipelineApi.refresh()}>Reload</button>
        {saveMsg && <div style={{ fontSize: 11, color: 'var(--accent-cyan)' }}>{saveMsg}</div>}
      </div>
    </div>
  );

  const centerPane = !cfg ? (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading pipeline configuration…</div>
  ) : (
    <div style={{ padding: 18, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* SECTION 0: WORKSPACE & MODULES */}
      {section === 'workspace' && (
        <>
          <div>
            <strong style={{ fontSize: 15 }}>Workspace Modules for {config.title}</strong>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              Core workspaces are always enabled for every project. Toggle specialized genre labs below — changes save immediately to <span className="mono">studio.config.json</span>.
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)', fontWeight: 600 }}>
              Core Workspaces (Always On)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
              {CORE_TABS.map((tab) => (
                <div
                  key={tab.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <strong style={{ fontSize: 12.5 }}>{tab.label}</strong>
                    <span className="pill pill-approved">Core</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    {tab.description}
                  </div>
                  {tab.schemaHint && (
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                      {tab.schemaHint}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)', fontWeight: 600 }}>
              Specialized Genre Labs (Optional per Project)
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {OPTIONAL_LAB_TABS.map((lab) => {
                const enabled = (config.tabs || []).includes(lab.id);
                return (
                  <div
                    key={lab.id}
                    style={{
                      padding: '11px 13px',
                      borderRadius: 'var(--radius-md)',
                      background: enabled ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                      border: `1px solid ${enabled ? 'rgba(240, 136, 62, 0.45)' : 'var(--border-subtle)'}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 13, color: enabled ? 'var(--accent)' : 'var(--text-primary)' }}>
                          {lab.label}
                        </strong>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {lab.schemaHint}
                        </span>
                      </div>
                      <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                        {lab.description}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      {enabled && (
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => onSelectTab(lab.id)}
                          style={{ fontSize: 11, padding: '4px 8px' }}
                        >
                          Open →
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={tabsBusy}
                        className={enabled ? 'primary' : ''}
                        onClick={() => void handleToggleLab(lab.id)}
                        style={{ fontSize: 11.5, padding: '5px 12px', minWidth: 74, justifyContent: 'center' }}
                      >
                        {enabled ? 'Enabled' : 'Enable'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              fontSize: 11.5,
              color: 'var(--text-secondary)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div>
              <strong>Project Paths:</strong>{' '}
              <span className="mono" style={{ color: 'var(--text-primary)' }}>{config.gameDir || config.project}</span>
            </div>
            <div style={{ color: 'var(--text-muted)' }}>
              Assets: <span className="mono">{config.assetsDir}</span> · Data: <span className="mono">{config.dataDir}</span> ({config.dataFormat.toUpperCase()}) · Captures: <span className="mono">{config.capturesDir}</span>
            </div>
          </div>
        </>
      )}

      {/* SECTION 1: SOURCING & TARGET TIERS */}
      {section === 'sourcing' && (
        <>
          <div>
            <strong style={{ fontSize: 15 }}>Sourcing Policies &amp; Enabled Asset Channels</strong>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              Mix existing open-source/CC0 packs, purchased packs, Drive archive reuse, and optional AI generation freely. Disabling a channel automatically filters its options out of the Asset Review Gate dropdown.
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 8,
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            {(
              [
                ['allow_drive_reuse', 'Allow Drive Archive Reuse (Tier 0A)'],
                ['allow_open_source', 'Allow Open-Source / CC0 Packs (Tier 0B)'],
                ['allow_paid_packs', 'Allow Purchased / Store Packs (Tier 0C)'],
                ['allow_ai_generation', 'Enable AI Generation Pipeline (Tiers 1–3)'],
                ['auto_generate_credits', 'Auto-Generate assets/CREDITS.md'],
                ['sync_to_drive', 'Sync New Assets to Google Drive'],
              ] as const
            ).map(([field, label]) => (
              <label key={field} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={cfg.sourcing[field]}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => ({
                      ...d,
                      sourcing: { ...d.sourcing, [field]: e.target.checked },
                    }))
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          {/* Target Tier Customization per Modality */}
          {(['visual', 'audio', 'model'] as const).map((mod) => (
            <div
              key={mod}
              style={{
                padding: 12,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--accent)' }}>
                {mod} VerdictPanel Target Tiers
              </strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {(cfg.target_tiers[mod] || []).map((tier: TierOptionConfig, idx: number) => (
                  <div
                    key={tier.value}
                    style={{ display: 'grid', gridTemplateColumns: '24px 150px 1fr 100px', gap: 8, alignItems: 'center' }}
                  >
                    <input
                      type="checkbox"
                      checked={tier.enabled}
                      onChange={(e) =>
                        pipelineApi.setConfig((d) => {
                          d.target_tiers[mod][idx].enabled = e.target.checked;
                          return d;
                        })
                      }
                    />
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {tier.value}
                    </span>
                    <input
                      type="text"
                      value={tier.label}
                      onChange={(e) =>
                        pipelineApi.setConfig((d) => {
                          d.target_tiers[mod][idx].label = e.target.value;
                          return d;
                        })
                      }
                    />
                    <span className="pill pill-unreviewed" style={{ justifyContent: 'center', fontSize: 9 }}>
                      {tier.kind}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </>
      )}

      {/* SECTION 2: VISUAL PIPELINE */}
      {section === 'visual' && (
        <>
          <div>
            <strong style={{ fontSize: 15 }}>Visual Generation, Pixelization &amp; Foot-Anchor Packing</strong>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              Changes saved here are read automatically by <code>gen_tex.py</code>, <code>pixelize.py</code> previews, <code>ingest_pack.py</code>, and <code>pack_spritesheet.py</code>.
            </div>
          </div>

          <div
            style={{
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: 10,
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Default Visual Tier
              <select
                value={cfg.visual.default_tier}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, visual: { ...d.visual, default_tier: e.target.value } }))
                }
              >
                {pipelineApi.getTargetTiers('visual').map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Local mflux Model
              <select
                value={cfg.visual.local_model}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, visual: { ...d.visual, local_model: e.target.value } }))
                }
              >
                <option value="flux3-image-klein">flux3-image-klein</option>
                <option value="qwen-image-2.1-turbo">qwen-image-2.1-turbo</option>
                <option value="krea-2">krea-2</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Gen Size (px)
              <input
                type="number"
                value={cfg.visual.gen_size}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, visual: { ...d.visual, gen_size: Number(e.target.value) } }))
                }
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Steps
              <input
                type="number"
                value={cfg.visual.steps}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, visual: { ...d.visual, steps: Number(e.target.value) } }))
                }
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, gridColumn: '1 / -1' }}>
              Master Palette Path (optional, e.g. assets/palettes/cindervault.png)
              <input
                type="text"
                list="available-palettes-list"
                value={cfg.visual.palette}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, visual: { ...d.visual, palette: e.target.value } }))
                }
                placeholder="Leave blank for adaptive color quantization"
              />
              <datalist id="available-palettes-list">
                {pipelineApi.availablePalettes.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, gridColumn: '1 / -1' }}>
              Style Prompt Prefix
              <input
                type="text"
                value={cfg.visual.style_prefix}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, visual: { ...d.visual, style_prefix: e.target.value } }))
                }
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, gridColumn: '1 / -1' }}>
              Style Prompt Suffix
              <input
                type="text"
                value={cfg.visual.style_suffix}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, visual: { ...d.visual, style_suffix: e.target.value } }))
                }
              />
            </label>
          </div>

          {/* Stackable LoRAs */}
          <div
            style={{
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 12 }}>Stackable LoRAs ({cfg.visual.loras.length})</strong>
              <button
                onClick={() =>
                  pipelineApi.setConfig((d) => {
                    d.visual.loras.push({
                      name: pipelineApi.availableLoras[0] || 'style_retro_albedo_v1.safetensors',
                      scale: 0.75,
                      trigger: '',
                      enabled: true,
                    });
                    return d;
                  })
                }
              >
                + Add LoRA
              </button>
            </div>
            <datalist id="available-loras-list">
              {pipelineApi.availableLoras.map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
            {cfg.visual.loras.map((lora, idx) => (
              <div
                key={idx}
                style={{ display: 'grid', gridTemplateColumns: '24px 1fr 80px 140px auto', gap: 6, alignItems: 'center' }}
              >
                <input
                  type="checkbox"
                  checked={lora.enabled}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.visual.loras[idx].enabled = e.target.checked;
                      return d;
                    })
                  }
                />
                <input
                  type="text"
                  list="available-loras-list"
                  value={lora.name}
                  placeholder="LoRA filename or path"
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.visual.loras[idx].name = e.target.value;
                      return d;
                    })
                  }
                />
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  max={2}
                  value={lora.scale}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.visual.loras[idx].scale = Number(e.target.value);
                      return d;
                    })
                  }
                />
                <input
                  type="text"
                  value={lora.trigger}
                  placeholder="trigger word"
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.visual.loras[idx].trigger = e.target.value;
                      return d;
                    })
                  }
                />
                <button
                  onClick={() =>
                    pipelineApi.setConfig((d) => {
                      d.visual.loras.splice(idx, 1);
                      return d;
                    })
                  }
                >
                  ✕
                </button>
              </div>
            ))}
          </div>

          {/* Pixelize & Foot-Anchor Sprite Packer Defaults */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div
              style={{
                padding: 12,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 8,
              }}
            >
              <strong style={{ gridColumn: '1 / -1', fontSize: 12 }}>pixelize.py Finishing Defaults</strong>
              <label style={{ fontSize: 11 }}>
                Size (px)
                <input
                  type="number"
                  value={cfg.visual.pixelize.size}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => ({
                      ...d,
                      visual: { ...d.visual, pixelize: { ...d.visual.pixelize, size: Number(e.target.value) } },
                    }))
                  }
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
              <label style={{ fontSize: 11 }}>
                Colors
                <input
                  type="number"
                  value={cfg.visual.pixelize.colors}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => ({
                      ...d,
                      visual: { ...d.visual, pixelize: { ...d.visual.pixelize, colors: Number(e.target.value) } },
                    }))
                  }
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
              <label style={{ fontSize: 11 }}>
                Alpha Threshold
                <input
                  type="number"
                  min={0}
                  max={255}
                  value={cfg.visual.pixelize.alpha_threshold}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => ({
                      ...d,
                      visual: {
                        ...d.visual,
                        pixelize: { ...d.visual.pixelize, alpha_threshold: Number(e.target.value) },
                      },
                    }))
                  }
                  style={{ width: '100%', marginTop: 2 }}
                />
              </label>
              <label style={{ fontSize: 11 }}>
                Dither
                <select
                  value={cfg.visual.pixelize.dither}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => ({
                      ...d,
                      visual: {
                        ...d.visual,
                        pixelize: { ...d.visual.pixelize, dither: e.target.value as 'none' | 'floyd' | 'bayer' },
                      },
                    }))
                  }
                  style={{ width: '100%', marginTop: 2 }}
                >
                  <option value="none">none</option>
                  <option value="floyd">floyd</option>
                  <option value="bayer">bayer</option>
                </select>
              </label>
              <label style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={cfg.visual.pixelize.auto_cutout_bg}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => ({
                      ...d,
                      visual: { ...d.visual, pixelize: { ...d.visual.pixelize, auto_cutout_bg: e.target.checked } },
                    }))
                  }
                />
                Auto-Cutout Matte Background
              </label>
            </div>

            <div
              style={{
                padding: 12,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 8,
              }}
            >
              <strong style={{ gridColumn: '1 / -1', fontSize: 12 }}>pack_spritesheet.py Foot-Anchor Defaults</strong>
              {(
                [
                  ['cell_w', 'Cell Width'],
                  ['cell_h', 'Cell Height'],
                  ['cols', 'Columns'],
                  ['foot_margin', 'Foot Margin (px)'],
                  ['target_height', 'Target Height'],
                  ['alpha_threshold', 'Alpha Cutoff'],
                ] as const
              ).map(([field, label]) => (
                <label key={field} style={{ fontSize: 11 }}>
                  {label}
                  <input
                    type="number"
                    value={cfg.visual.sprite_packer[field]}
                    onChange={(e) =>
                      pipelineApi.setConfig((d) => ({
                        ...d,
                        visual: {
                          ...d.visual,
                          sprite_packer: { ...d.visual.sprite_packer, [field]: Number(e.target.value) },
                        },
                      }))
                    }
                    style={{ width: '100%', marginTop: 2 }}
                  />
                </label>
              ))}
            </div>
          </div>
        </>
      )}

      {/* SECTION 3: AUDIO & DSP PRESETS */}
      {section === 'audio' && (
        <>
          <div>
            <strong style={{ fontSize: 15 }}>Audio Generation &amp; Local ffmpeg DSP Mastering Presets</strong>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              Every preset below overrides <code>tools/gen_audio.py finish --preset &lt;name&gt;</code> live.
            </div>
          </div>

          <div
            style={{
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'grid',
              gridTemplateColumns: '220px 120px 1fr',
              gap: 10,
            }}
          >
            <label style={{ fontSize: 11 }}>
              Default Audio Tier
              <select
                value={cfg.audio.default_tier}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, audio: { ...d.audio, default_tier: e.target.value } }))
                }
                style={{ width: '100%', marginTop: 3 }}
              >
                {pipelineApi.getTargetTiers('audio').map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ fontSize: 11 }}>
              Multi-Seed Count
              <input
                type="number"
                min={1}
                max={6}
                value={cfg.audio.candidates}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, audio: { ...d.audio, candidates: Number(e.target.value) } }))
                }
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
            <label style={{ fontSize: 11 }}>
              Dry-Foley Prompt Suffix
              <input
                type="text"
                value={cfg.audio.foley_suffix}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, audio: { ...d.audio, foley_suffix: e.target.value } }))
                }
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
          </div>

          {/* Editable DSP Presets Table */}
          <div
            style={{
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 12 }}>DSP Mastering Presets</strong>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  value={newPresetName}
                  onChange={(e) => setNewPresetName(e.target.value)}
                  placeholder="new_preset_name"
                  style={{ width: 150 }}
                />
                <button
                  onClick={() => {
                    const name = newPresetName.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
                    if (!name) return;
                    pipelineApi.setConfig((d) => ({
                      ...d,
                      audio: {
                        ...d.audio,
                        presets: {
                          ...d.audio.presets,
                          [name]: {
                            mode: 'sfx',
                            max_duration: 0.35,
                            target_lufs: -14.0,
                            highpass_hz: 60,
                            lowpass_hz: 8000,
                            fade_out_sec: 0.06,
                          },
                        },
                      },
                    }));
                    setNewPresetName('');
                  }}
                >
                  + Add Preset
                </button>
              </div>
            </div>

            <div
              className="mono"
              style={{
                display: 'grid',
                gridTemplateColumns: '125px 65px 80px 80px 85px 85px 75px 32px',
                gap: 6,
                fontSize: 10,
                color: 'var(--text-muted)',
              }}
            >
              <span>Preset</span>
              <span>Mode</span>
              <span>Max Sec</span>
              <span>LUFS</span>
              <span>HP (Hz)</span>
              <span>LP (Hz)</span>
              <span>Fade Out</span>
              <span />
            </div>

            {Object.entries(cfg.audio.presets).map(([name, p]: [string, AudioPresetConfig]) => (
              <div
                key={name}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '125px 65px 80px 80px 85px 85px 75px 32px',
                  gap: 6,
                  alignItems: 'center',
                }}
              >
                <span className="mono" style={{ fontSize: 11, fontWeight: 600 }}>
                  {name}
                </span>
                <select
                  value={p.mode}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.audio.presets[name].mode = e.target.value as 'sfx' | 'music';
                      return d;
                    })
                  }
                  style={{ padding: '4px 4px', fontSize: 11 }}
                >
                  <option value="sfx">sfx</option>
                  <option value="music">music</option>
                </select>
                <input
                  type="number"
                  step={0.05}
                  value={p.max_duration ?? ''}
                  placeholder="none"
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.audio.presets[name].max_duration = e.target.value === '' ? null : Number(e.target.value);
                      return d;
                    })
                  }
                />
                <input
                  type="number"
                  step={0.5}
                  value={p.target_lufs}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.audio.presets[name].target_lufs = Number(e.target.value);
                      return d;
                    })
                  }
                />
                <input
                  type="number"
                  step={10}
                  value={p.highpass_hz}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.audio.presets[name].highpass_hz = Number(e.target.value);
                      return d;
                    })
                  }
                />
                <input
                  type="number"
                  step={100}
                  value={p.lowpass_hz ?? ''}
                  placeholder="none"
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.audio.presets[name].lowpass_hz = e.target.value === '' ? null : Number(e.target.value);
                      return d;
                    })
                  }
                />
                <input
                  type="number"
                  step={0.01}
                  value={p.fade_out_sec}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => {
                      d.audio.presets[name].fade_out_sec = Number(e.target.value);
                      return d;
                    })
                  }
                />
                <button
                  onClick={() =>
                    pipelineApi.setConfig((d) => {
                      delete d.audio.presets[name];
                      return d;
                    })
                  }
                  title="Remove preset"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {/* SECTION 4: INGEST PACK & CREDITS */}
      {section === 'ingest' && (
        <>
          <div>
            <strong style={{ fontSize: 15 }}>Ingest Existing Asset Pack (.zip / Folder / File)</strong>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              Import open-source, CC0, purchased itch.io/store packs, or hand-authored art with optional palette/pixelize/packer/DSP finishing, provenance logging, and automatic <code>assets/CREDITS.md</code> generation.
            </div>
          </div>

          <div
            style={{
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 10,
            }}
          >
            <label style={{ gridColumn: '1 / -1', fontSize: 11 }}>
              Local Source Path (.zip archive, directory, or single file)
              <input
                type="text"
                value={sourcePath}
                onChange={(e) => setSourcePath(e.target.value)}
                placeholder="/Users/you/Downloads/kenney_tiny_dungeon.zip"
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
            <label style={{ fontSize: 11 }}>
              Target Folder under assets/
              <input
                type="text"
                value={targetSubdir}
                onChange={(e) => setTargetSubdir(e.target.value)}
                placeholder="textures, sprites, audio, ui"
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
            <label style={{ fontSize: 11 }}>
              Filename Glob Filter
              <input
                type="text"
                value={globPattern}
                onChange={(e) => setGlobPattern(e.target.value)}
                placeholder="* or *.png or *sword*"
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
            <label style={{ fontSize: 11 }}>
              Finishing Step (uses live Pipeline Config)
              <select
                value={finishMode}
                onChange={(e) =>
                  setFinishMode(e.target.value as 'none' | 'pixelize' | 'pack-spritesheet' | 'audio-dsp')
                }
                style={{ width: '100%', marginTop: 3 }}
              >
                <option value="none">Copy as-is (no re-encoding)</option>
                <option value="pixelize">pixelize.py (palette / downscale / alpha)</option>
                <option value="pack-spritesheet">pack_spritesheet.py (foot-anchor grid)</option>
                <option value="audio-dsp">gen_audio.py (ffmpeg DSP + .ogg)</option>
              </select>
            </label>
            <label style={{ fontSize: 11 }}>
              Audio DSP Preset (for audio-dsp)
              <select
                value={audioPreset}
                onChange={(e) => setAudioPreset(e.target.value)}
                style={{ width: '100%', marginTop: 3 }}
              >
                {Object.keys(cfg.audio.presets).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ fontSize: 11 }}>
              Source Type
              <select
                value={sourceType}
                onChange={(e) =>
                  setSourceType(e.target.value as 'cc0' | 'cc_by' | 'commercial' | 'hand_authored')
                }
                style={{ width: '100%', marginTop: 3 }}
              >
                <option value="cc0">Open-Source / CC0</option>
                <option value="cc_by">Open-Source / CC-BY (Attribution)</option>
                <option value="commercial">Purchased Commercial Pack</option>
                <option value="hand_authored">Hand-Authored / Original</option>
              </select>
            </label>
            <label style={{ fontSize: 11 }}>
              License
              <input
                type="text"
                value={licenseName}
                onChange={(e) => setLicenseName(e.target.value)}
                placeholder="CC0-1.0, CC-BY-4.0, Commercial (itch.io)"
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
            <label style={{ fontSize: 11 }}>
              Author / Studio
              <input
                type="text"
                value={authorName}
                onChange={(e) => setAuthorName(e.target.value)}
                placeholder="Kenney, Szadi art, Sonniss…"
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
            <label style={{ fontSize: 11 }}>
              Pack Name
              <input
                type="text"
                value={packName}
                onChange={(e) => setPackName(e.target.value)}
                placeholder="Tiny Dungeon Pack"
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
            <label style={{ gridColumn: '1 / -1', fontSize: 11 }}>
              Source URL (optional)
              <input
                type="text"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://kenney.nl/assets/..."
                style={{ width: '100%', marginTop: 3 }}
              />
            </label>
            <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={attrRequired}
                  onChange={(e) => setAttrRequired(e.target.checked)}
                />
                Attribution Required in CREDITS.md
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={async () => {
                    const res = await runAction('rebuild-credits');
                    if (res.ok) await pipelineApi.refreshProvenance();
                  }}
                >
                  Rebuild CREDITS.md
                </button>
                <button className="primary" disabled={ingesting} onClick={() => void handleIngest()}>
                  {ingesting ? 'Ingesting…' : 'Ingest Pack → Review Gate'}
                </button>
              </div>
            </div>
          </div>

          {/* Live CREDITS.md Preview */}
          <div
            style={{
              padding: 12,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <strong style={{ fontSize: 12 }}>
              assets/CREDITS.md ({Object.keys(pipelineApi.provenance.assets).length} tracked assets)
            </strong>
            <pre
              className="mono"
              style={{
                margin: '8px 0 0',
                padding: 10,
                background: 'var(--bg-input)',
                borderRadius: 5,
                fontSize: 11,
                maxHeight: 220,
                overflow: 'auto',
                color: 'var(--text-secondary)',
                whiteSpace: 'pre-wrap',
              }}
            >
              {pipelineApi.provenance.creditsMarkdown}
            </pre>
          </div>
        </>
      )}
    </div>
  );

  return <SplitInspector left={leftPane} center={centerPane} leftWidth={270} />;
};
