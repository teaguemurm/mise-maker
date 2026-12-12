import React, { useEffect, useState } from 'react';
import { Disclosure } from '../design/Disclosure.tsx';
import { MiseMascot } from '../design/MiseMascot.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { pickDirectoryOnDisk } from '../design/useProjects.ts';
import { useTheme } from '../design/useTheme.ts';
import {
  ASSET_PIPELINE_RECIPES,
  buildAssetPipelineSetupPrompt,
  buildLabSetupBundle,
  copyPromptText,
  type AssetPipelineRecipeId,
} from '../shared/labSetupPrompts.ts';
import { slugifyProjectName } from '../shared/projectPresets.ts';
import type { AudioPresetConfig, SystemCapabilities, TierOptionConfig } from '../shared/types.ts';
import { CORE_TABS, OPTIONAL_LAB_TABS, type StudioTabContext } from './registry.ts';

type PipelineSection = 'workspace' | 'sourcing' | 'finishing';
type FinishingSubTab = 'visual' | 'audio' | 'ingest';

const SECTIONS: Array<{ id: PipelineSection; label: string; desc: string; optionalBadge?: string }> = [
  { id: 'workspace', label: 'Agent, MCP & Workspaces', desc: 'Connect agent via MCP, custom tabs & core workspaces' },
  { id: 'sourcing', label: 'Assets & Sourcing', desc: 'Local library, sourcing policy & target tiers' },
  { id: 'finishing', label: 'Python Finishing Add-On', desc: 'Optional uv visual/audio DSP & pack ingest', optionalBadge: 'Optional' },
];

export const PipelineTab: React.FC<StudioTabContext> = ({
  config,
  pipelineApi,
  customTabsApi,
  toolRoot,
  runAction,
  updateTabsConfig,
  onSelectTab,
}) => {
  const [section, setSection] = useState<PipelineSection>('workspace');
  const { theme, setTheme } = useTheme();
  const [finishingSubTab, setFinishingSubTab] = useState<FinishingSubTab>('visual');
  const [saveMsg, setSaveMsg] = useState('');
  const [tabsBusy, setTabsBusy] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [customTabName, setCustomTabName] = useState('');
  const [customTabPurpose, setCustomTabPurpose] = useState('');
  const [customTabRecipe, setCustomTabRecipe] = useState<'ledger-list' | 'canvas-inspector' | 'diff-table'>('ledger-list');
  const [copiedCustomPrompt, setCopiedCustomPrompt] = useState(false);
  const [pickingLocalLib, setPickingLocalLib] = useState(false);
  const [copiedMcpKey, setCopiedMcpKey] = useState<string | null>(null);
  const [copiedLabPromptId, setCopiedLabPromptId] = useState<string | null>(null);
  const [pipelineRecipe, setPipelineRecipe] = useState<AssetPipelineRecipeId>('cloud-api');
  const [pipelineToolsHint, setPipelineToolsHint] = useState('');
  const [copiedPipelinePrompt, setCopiedPipelinePrompt] = useState(false);
  const [newTierDrafts, setNewTierDrafts] = useState<
    Record<'visual' | 'audio' | 'model', { label: string; kind: TierOptionConfig['kind'] }>
  >({
    visual: { label: '', kind: 'ai_gen' },
    audio: { label: '', kind: 'ai_gen' },
    model: { label: '', kind: 'ai_gen' },
  });
  const [scanningLocalLib, setScanningLocalLib] = useState(false);
  const [localLibMsg, setLocalLibMsg] = useState('');

  useEffect(() => {
    fetch('/api/system/capabilities')
      .then((r) => (r.ok ? r.json() : null))
      .then((caps: SystemCapabilities | null) => {
        if (caps) setCapabilities(caps);
      })
      .catch(() => {});
  }, []);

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
      setSaveMsg('Saved workspace modules to studio.config.json');
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setSaveMsg(`Failed to save workspace modules (${detail}). Try restarting Mise Maker.`);
    } finally {
      setTabsBusy(false);
    }
  };

  const handleSave = async () => {
    setSaveMsg('');
    const ok = await pipelineApi.saveConfig();
    setSaveMsg(ok ? 'Saved pipeline.config.json' : 'Failed to save pipeline.config.json');
  };

  const handleCopyLabSetupPrompt = async (labId: string) => {
    const bundle = buildLabSetupBundle(labId, config, toolRoot);
    await copyPromptText(bundle.primaryPrompt);
    setCopiedLabPromptId(labId);
    window.setTimeout(() => setCopiedLabPromptId((prev) => (prev === labId ? null : prev)), 1800);
  };

  const handleCopyPipelineSetupPrompt = async () => {
    const prompt = buildAssetPipelineSetupPrompt({
      recipeId: pipelineRecipe,
      config,
      customTools: pipelineToolsHint,
      toolRoot,
    });
    await copyPromptText(prompt);
    setCopiedPipelinePrompt(true);
    window.setTimeout(() => setCopiedPipelinePrompt(false), 1800);
  };

  const handleAddCustomTier = (mod: 'visual' | 'audio' | 'model') => {
    const draft = newTierDrafts[mod];
    const label = draft.label.trim();
    if (!label) return;
    const slug = slugifyProjectName(label);
    pipelineApi.setConfig((d) => {
      const list = d.target_tiers[mod] || [];
      if (list.some((t) => t.value === slug)) return d;
      list.push({ value: slug, label, enabled: true, kind: draft.kind });
      d.target_tiers[mod] = list;
      return d;
    });
    setNewTierDrafts((prev) => ({ ...prev, [mod]: { ...prev[mod], label: '' } }));
  };

  const handleCopyCustomTabPrompt = async () => {
    const label = customTabName.trim() || 'Balance Lab';
    const slug = slugifyProjectName(label);
    const purpose =
      customTabPurpose.trim() ||
      `Inspect, visualize, and edit key ${config.dataDir}/*.${config.dataFormat} files with live ledger feedback.`;
    const customTabsDoc = toolRoot
      ? `${toolRoot}/docs/agent/CUSTOM_TABS.md`
      : 'mise-maker/docs/agent/CUSTOM_TABS.md';
    const mcpDoc = toolRoot
      ? `${toolRoot}/docs/agent/MCP.md`
      : 'mise-maker/docs/agent/MCP.md';
    const recipeMeta: Record<typeof customTabRecipe, { label: string; guidance: string }> = {
      'ledger-list': {
        label: 'Recipe A: Ledger Triage List',
        guidance: 'Use `SplitInspector` + `useGameData` + `VerdictPanel` (passing `agentFix={review.agent_fix}`) + `useCustomReview` for fast item-by-item editing and review triage.',
      },
      'canvas-inspector': {
        label: 'Recipe B: Canvas / Grid Inspector',
        guidance: 'Use `SplitInspector` + `CanvasStage` + `assetUrl` + `VerdictPanel` + `useCustomReview` for visual spatial/sprite/tile/board inspection.',
      },
      'diff-table': {
        label: 'Recipe C: Metrics & Diff Table',
        guidance: 'Use `SortableTable` + `ScatterPlot`/`DeltaBadge` + `VerdictPanel` + `useCustomReview` (plus a `_<slug>.mcp.ts` `summarize(ctx)` companion) for balance/economy outlier auditing.',
      },
    };
    const chosenRecipe = recipeMeta[customTabRecipe];
    const prompt = [
      `Please build a custom Mise Maker tab for **${config.title}** at \`.mise-maker/tabs/${slug}.tsx\`.`,
      '',
      `- **Tab Label:** ${label} (\`id: "${slug}"\`)`,
      `- **Starter Pattern:** ${chosenRecipe.label} — ${chosenRecipe.guidance}`,
      `- **Purpose & Data:** ${purpose}`,
      `- **Authoring Guide:** Read \`${customTabsDoc}\` (and \`${mcpDoc}\`) first and import only from \`react\` and \`@mise-maker/sdk\`.`,
      '- **MCP Discoverability (`tabMeta.mcp`):** Populate `tabMeta.mcp` (`whenToUse`, `dataFiles`, `reviewKeys`, `suggestedActions`, `llmGuidance`) so Mise Maker MCP automatically knows when to surface this tab to future LLM sessions. If the tab computes domain outliers/curves/metrics useful to an LLM, also add a lightweight `.mise-maker/tabs/_' + slug + '.mcp.ts` exporting `export async function summarize(ctx)`.',
      `- **Verification:** Confirm zero compile/runtime errors and \`mcpReadiness.ready === true\` via the MCP tool \`custom_tabs_inspect({ tabId: "${slug}", includeSummary: true })\` (or \`GET http://127.0.0.1:4174/api/custom-tabs\`) so it hot-reloads directly into the console.`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedCustomPrompt(true);
      setTimeout(() => setCopiedCustomPrompt(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  const handleCopyMcpSnippet = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMcpKey(key);
      setTimeout(() => setCopiedMcpKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // clipboard blocked
    }
  };

  const handleBrowseLocalLibrary = async () => {
    setPickingLocalLib(true);
    setLocalLibMsg('');
    try {
      const picked = await pickDirectoryOnDisk({
        prompt: 'Select Local Asset Library Folder',
        defaultPath: (cfg?.sourcing.local_library_path || '').trim() || undefined,
      });
      if (picked) {
        pipelineApi.setConfig((d) => ({
          ...d,
          sourcing: {
            ...d.sourcing,
            local_library_path: picked,
            allow_local_library: true,
          },
        }));
      }
    } catch (err) {
      setLocalLibMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingLocalLib(false);
    }
  };

  const handleScanLocalLibrary = async () => {
    const libraryPath = (cfg?.sourcing.local_library_path || '').trim();
    if (!libraryPath) {
      setLocalLibMsg('Enter a local folder path first.');
      return;
    }
    setScanningLocalLib(true);
    setLocalLibMsg('');
    try {
      const resp = await fetch('/api/pipeline/scan-local-library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ libraryPath }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        inventoryPath?: string;
        inventory?: { totalFiles: number; counts: { visual: number; audio: number; model: number } };
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        setLocalLibMsg(`Scan failed: ${data.error || resp.statusText}`);
      } else if (data.inventory) {
        const c = data.inventory.counts;
        setLocalLibMsg(
          `Indexed ${data.inventory.totalFiles} files (${c.visual} visual, ${c.audio} audio, ${c.model} 3D) → ${data.inventoryPath}`
        );
      }
    } catch (err) {
      setLocalLibMsg(`Scan failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setScanningLocalLib(false);
    }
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
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 6 }}>
            <strong style={{ fontSize: 12 }}>{sec.label}</strong>
            {sec.optionalBadge && (
              <span className="mono" style={{ fontSize: 9.5, color: 'var(--text-muted)', opacity: 0.85 }}>
                {capabilities && !capabilities.hasUv ? 'no uv' : sec.optionalBadge}
              </span>
            )}
          </div>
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
      {/* SECTION 0: AGENT, MCP & WORKSPACES */}
      {section === 'workspace' && (
        <>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <strong style={{ fontSize: 15 }}>Agent, MCP &amp; Workspaces for {config.title}</strong>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                Connect your coding agent over local MCP, author bespoke per-game tabs in{' '}
                <span className="mono">.mise-maker/tabs/*.tsx</span>, or toggle optional starter labs below.
              </div>
            </div>
            <div
              data-testid="settings-theme-card"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 10,
                padding: '6px 10px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <MiseMascot mood="default" size={28} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Studio Theme
                </span>
                <div style={{ display: 'inline-flex', gap: 4 }}>
                  <button
                    type="button"
                    className={theme === 'dark' ? 'active' : 'ghost'}
                    onClick={() => setTheme('dark')}
                    style={{ padding: '2px 8px', fontSize: 11 }}
                  >
                    Matte Slate
                  </button>
                  <button
                    type="button"
                    className={theme === 'light' ? 'active' : 'ghost'}
                    onClick={() => setTheme('light')}
                    style={{ padding: '2px 8px', fontSize: 11 }}
                  >
                    Poster Light
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Connect Your Agent (Local Bundled MCP Server) */}
          {(() => {
            const mcpHttpUrl = 'http://127.0.0.1:4174/mcp';
            const claudeHttpCmd = `claude mcp add --transport http mise-maker ${mcpHttpUrl}`;
            const codexTomlConfig = `[mcp_servers.mise-maker]\nurl = "${mcpHttpUrl}"`;
            const httpJsonConfig = JSON.stringify(
              { mcpServers: { 'mise-maker': { url: mcpHttpUrl } } },
              null,
              2
            );
            const mcpEntryPath = toolRoot
              ? `${toolRoot.replace(/\/+$/, '')}/studio/server/mcp.ts`
              : 'mise-maker/studio/server/mcp.ts';
            const stdioArgs = ['--experimental-strip-types', mcpEntryPath];
            if (config.gameDir) stdioArgs.push('--game-dir', config.gameDir);
            const stdioJsonConfig = JSON.stringify(
              { mcpServers: { 'mise-maker': { command: 'node', args: stdioArgs } } },
              null,
              2
            );
            return (
              <div
                style={{
                  padding: 12,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 12.5 }}>Connect Your Agent (Local Bundled MCP)</strong>
                    <span className="pill pill-approved">Live on /mcp</span>
                  </div>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--accent-cyan)' }}>
                    {mcpHttpUrl}
                  </span>
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  Zero-dependency local MCP server launched automatically with the studio. Agents can inspect captures,
                  tune data, run smoke checks, and mark fixes ready for <span className="mono">re-review</span> — while never self-approving human verdicts.
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <button
                    type="button"
                    className="primary"
                    style={{ fontSize: 11, padding: '4px 10px' }}
                    onClick={() => void handleCopyMcpSnippet('claude-http', claudeHttpCmd)}
                  >
                    {copiedMcpKey === 'claude-http' ? 'Copied ✓' : 'Copy Claude Code (HTTP)'}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    style={{ fontSize: 11, padding: '4px 10px' }}
                    onClick={() => void handleCopyMcpSnippet('codex-toml', codexTomlConfig)}
                  >
                    {copiedMcpKey === 'codex-toml' ? 'Copied ✓' : 'Copy Codex (TOML)'}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    style={{ fontSize: 11, padding: '4px 10px' }}
                    onClick={() => void handleCopyMcpSnippet('http-json', httpJsonConfig)}
                  >
                    {copiedMcpKey === 'http-json' ? 'Copied ✓' : 'Copy HTTP MCP JSON (Cursor / Antigravity)'}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    style={{ fontSize: 11, padding: '4px 10px' }}
                    onClick={() => void handleCopyMcpSnippet('stdio-json', stdioJsonConfig)}
                  >
                    {copiedMcpKey === 'stdio-json' ? 'Copied ✓' : 'Copy Stdio MCP JSON (Offline Fallback)'}
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Per-Game Custom Tabs (.mise-maker/tabs/*.tsx) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)', fontWeight: 600 }}>
                Custom Project Tabs (<span className="mono">.mise-maker/tabs/</span>)
              </div>
              {customTabsApi && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void customTabsApi.refresh()}
                  style={{ fontSize: 11, padding: '2px 8px' }}
                >
                  Refresh
                </button>
              )}
            </div>

            {customTabsApi && customTabsApi.manifests.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {customTabsApi.manifests.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-md)',
                      background: m.compileError ? 'rgba(248, 81, 73, 0.08)' : 'var(--bg-elevated)',
                      border: `1px solid ${m.compileError ? 'rgba(248, 81, 73, 0.4)' : 'var(--border-subtle)'}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 12.5 }}>{m.label}</strong>
                        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {m.file}
                        </span>
                        {m.compileError ? (
                          <span className="pill pill-redo">Compile Error</span>
                        ) : m.runtimeError ? (
                          <span className="pill pill-redo">Runtime Error</span>
                        ) : (
                          <span className="pill pill-approved">Live</span>
                        )}
                        {m.mcpReadiness && (
                          <span
                            className={`pill ${m.mcpReadiness.ready ? 'pill-approved' : 'pill-edit'}`}
                            title={
                              m.mcpReadiness.suggestions.length > 0
                                ? m.mcpReadiness.suggestions.join(' • ')
                                : 'Ready for MCP discovery (tabMeta.mcp populated)'
                            }
                          >
                            {m.mcpReadiness.ready
                              ? `MCP Ready (${m.mcpReadiness.score}%)`
                              : `MCP Hint (${m.mcpReadiness.score}%)`}
                          </span>
                        )}
                        {m.hasMcpCompanion && (
                          <span className="pill" title={m.mcpCompanionFile || 'Computed MCP summary hook active'}>
                            MCP Summary
                          </span>
                        )}
                      </div>
                      <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{m.description}</span>
                      {m.mcp?.whenToUse && (
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          <strong>MCP:</strong> {m.mcp.whenToUse}
                        </span>
                      )}
                      {m.mcpReadiness && !m.mcpReadiness.ready && m.mcpReadiness.suggestions.length > 0 && (
                        <span style={{ fontSize: 10.5, color: 'var(--status-edit)' }}>
                          Tip: {m.mcpReadiness.suggestions[0]}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => onSelectTab(m.id)}
                      style={{ fontSize: 11, padding: '4px 8px', flexShrink: 0 }}
                    >
                      Open →
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px dashed var(--border-strong)',
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                }}
              >
                No per-game custom tabs yet. Use the prompt builder below to have your coding agent scaffold a tailored tab in{' '}
                <span className="mono">.mise-maker/tabs/</span> (hot-reloads automatically).
              </div>
            )}

            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 12 }}>+ Build Custom Tab Prompt</strong>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Starter pattern:</span>
                {(
                  [
                    ['ledger-list', 'Ledger Triage List'],
                    ['canvas-inspector', 'Canvas / Grid Inspector'],
                    ['diff-table', 'Metrics & Diff Table'],
                  ] as const
                ).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    className={customTabRecipe === id ? 'active' : 'ghost'}
                    onClick={() => setCustomTabRecipe(id)}
                    style={{ fontSize: 11, padding: '3px 8px' }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 8 }}>
                <input
                  type="text"
                  placeholder="Tab name (e.g. Deck Balancer)"
                  value={customTabName}
                  onChange={(e) => setCustomTabName(e.target.value)}
                  style={{ fontSize: 12, padding: '6px 9px' }}
                />
                <input
                  type="text"
                  placeholder="What should it inspect/edit? (e.g. data/cards.json curves & synergies)"
                  value={customTabPurpose}
                  onChange={(e) => setCustomTabPurpose(e.target.value)}
                  style={{ fontSize: 12, padding: '6px 9px' }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Copies a ready-to-paste prompt referencing <span className="mono">docs/agent/CUSTOM_TABS.md</span>,{' '}
                  <span className="mono">@mise-maker/sdk</span>, and <span className="mono">tabMeta.mcp</span>.
                </span>
                <button type="button" className="primary" onClick={() => void handleCopyCustomTabPrompt()}>
                  {copiedCustomPrompt ? 'Copied Prompt ✓' : 'Copy Custom Tab Prompt'}
                </button>
              </div>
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

          {/* Optional Starter Genre Labs — Second-Class Examples tucked in Disclosure */}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <Disclosure
              title={`Optional Starter Labs (Examples · ${OPTIONAL_LAB_TABS.filter((l) => (config.tabs || []).includes(l.id)).length} enabled)`}
              defaultOpen={false}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6 }}>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  Toggleable reference workbenches — off by default for new projects. Prefer bespoke{' '}
                  <span className="mono">.mise-maker/tabs/*.tsx</span> tabs whenever your game outgrows a generic schema.
                </span>
                {OPTIONAL_LAB_TABS.map((lab) => {
                  const enabled = (config.tabs || []).includes(lab.id);
                  return (
                    <div
                      key={lab.id}
                      style={{
                        padding: '10px 12px',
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
                          <strong style={{ fontSize: 12.5, color: enabled ? 'var(--accent)' : 'var(--text-primary)' }}>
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
                        <button
                          type="button"
                          className="ghost"
                          onClick={() => void handleCopyLabSetupPrompt(lab.id)}
                          style={{ fontSize: 11, padding: '4px 8px' }}
                          title="Copy a tailored agent prompt to wire this lab for this game"
                        >
                          {copiedLabPromptId === lab.id ? 'Copied Prompt!' : 'Copy Setup Prompt'}
                        </button>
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
            </Disclosure>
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
            {capabilities && (
              <div style={{ color: 'var(--text-muted)', marginTop: 2 }}>
                <strong>Environment:</strong> Node <span className="mono">{capabilities.nodeVersion}</span> · Scanner:{' '}
                <span className="mono">{capabilities.scannerMode}</span> · Optional add-on tools:{' '}
                <span className="mono">
                  git:{capabilities.hasGit ? 'ok' : 'no'} · uv:{capabilities.hasUv ? 'ok' : 'not installed'} · ffmpeg:{capabilities.hasFfmpeg ? 'ok' : 'not installed'}
                </span>
              </div>
            )}
          </div>
        </>
      )}

      {/* SECTION 1: SOURCING & TARGET TIERS */}
      {section === 'sourcing' && (
        <>
          <div>
            <strong style={{ fontSize: 15 }}>Sourcing Policies &amp; Enabled Asset Channels</strong>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              Mix your Local Asset Library, open-source/CC0 packs, purchased packs, and optional bring-your-own AI generation freely. Disabling a channel automatically filters its options out of the Asset Review Gate dropdown.
            </div>
          </div>

          {/* Local Asset Library Folder */}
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
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={Boolean(cfg.sourcing.allow_local_library)}
                  onChange={(e) =>
                    pipelineApi.setConfig((d) => ({
                      ...d,
                      sourcing: { ...d.sourcing, allow_local_library: e.target.checked },
                    }))
                  }
                />
                <span>Scan Local Asset Library First</span>
              </label>
              <button
                type="button"
                className="ghost"
                disabled={scanningLocalLib || !(cfg.sourcing.local_library_path || '').trim()}
                onClick={() => void handleScanLocalLibrary()}
                style={{ fontSize: 11.5, padding: '4px 10px' }}
              >
                {scanningLocalLib ? 'Scanning…' : 'Scan → docs/local_asset_inventory.json'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                className="mono"
                placeholder="e.g. ~/GameAssets or ~/Downloads/kenney-packs"
                value={cfg.sourcing.local_library_path || ''}
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({
                    ...d,
                    sourcing: {
                      ...d.sourcing,
                      local_library_path: e.target.value,
                      allow_local_library: Boolean(e.target.value.trim()) || d.sourcing.allow_local_library,
                    },
                  }))
                }
                style={{ flex: 1, fontSize: 11.5, padding: '6px 9px' }}
              />
              <button
                type="button"
                className="ghost"
                disabled={pickingLocalLib}
                onClick={() => void handleBrowseLocalLibrary()}
                style={{
                  fontSize: 11.5,
                  padding: '6px 11px',
                  border: '1px solid var(--border-subtle)',
                  whiteSpace: 'nowrap',
                }}
              >
                {pickingLocalLib ? 'Choosing…' : 'Browse…'}
              </button>
            </div>
            {localLibMsg && <div style={{ fontSize: 11.5, color: 'var(--accent-cyan)' }}>{localLibMsg}</div>}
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
                ['allow_open_source', 'Allow Open-Source / CC0 Packs'],
                ['allow_paid_packs', 'Allow Purchased / Store Packs'],
                ['allow_ai_generation', 'Enable AI Generation Pipeline (Opt-in)'],
                ['auto_generate_credits', 'Auto-Generate assets/CREDITS.md'],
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

          {/* Bring-Your-Own Asset Pipeline Setup Kit */}
          <div
            style={{
              padding: 13,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 13 }}>Asset Pipeline Setup Kit (For Your Coding Agent)</strong>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                docs/agent/ASSET_PIPELINE.md
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Mise Maker stays provider-agnostic: pick how you want to generate or source assets, copy the tailored setup prompt below, and paste it into your coding agent to wire your own scripts in <span className="mono">scripts/</span> and register your providers in <span className="mono">pipeline.config.json</span>.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 8 }}>
              {ASSET_PIPELINE_RECIPES.map((rec) => {
                const selected = pipelineRecipe === rec.id;
                return (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() => setPipelineRecipe(rec.id)}
                    style={{
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: 3,
                      padding: '9px 11px',
                      textAlign: 'left',
                      borderRadius: 'var(--radius-sm)',
                      background: selected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                      borderColor: selected ? 'rgba(240, 136, 62, 0.5)' : 'var(--border-subtle)',
                    }}
                  >
                    <strong style={{ fontSize: 12, color: selected ? 'var(--accent)' : 'var(--text-primary)' }}>
                      {rec.label}
                    </strong>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                      {rec.summary}
                    </span>
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                type="text"
                value={pipelineToolsHint}
                onChange={(e) => setPipelineToolsHint(e.target.value)}
                placeholder={
                  ASSET_PIPELINE_RECIPES.find((r) => r.id === pipelineRecipe)?.placeholder ||
                  'Optional: list your preferred tools / APIs'
                }
                style={{ flex: 1, minWidth: 240, fontSize: 11.5, padding: '6px 9px' }}
              />
              <button
                type="button"
                className="primary"
                onClick={() => void handleCopyPipelineSetupPrompt()}
                style={{ fontSize: 11.5, padding: '6px 12px', whiteSpace: 'nowrap' }}
              >
                {copiedPipelinePrompt ? '✓ Copied Setup Prompt' : 'Copy Pipeline Setup Prompt'}
              </button>
            </div>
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
                    style={{ display: 'grid', gridTemplateColumns: '24px 150px 1fr 100px 30px', gap: 8, alignItems: 'center' }}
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
                    <button
                      type="button"
                      title="Remove tier"
                      onClick={() =>
                        pipelineApi.setConfig((d) => {
                          d.target_tiers[mod].splice(idx, 1);
                          return d;
                        })
                      }
                      style={{ padding: '3px 6px', fontSize: 11 }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px auto', gap: 6, marginTop: 4 }}>
                  <input
                    type="text"
                    value={newTierDrafts[mod].label}
                    onChange={(e) =>
                      setNewTierDrafts((prev) => ({
                        ...prev,
                        [mod]: { ...prev[mod], label: e.target.value },
                      }))
                    }
                    placeholder={`Add custom ${mod} tier (e.g. ComfyUI Flux, ElevenLabs SFX)`}
                    style={{ fontSize: 11.5 }}
                  />
                  <select
                    value={newTierDrafts[mod].kind}
                    onChange={(e) =>
                      setNewTierDrafts((prev) => ({
                        ...prev,
                        [mod]: { ...prev[mod], kind: e.target.value as TierOptionConfig['kind'] },
                      }))
                    }
                    style={{ fontSize: 11 }}
                  >
                    <option value="ai_gen">ai_gen</option>
                    <option value="procedural">procedural</option>
                    <option value="finish">finish</option>
                    <option value="manual">manual</option>
                    <option value="source_open">source_open</option>
                    <option value="source_paid">source_paid</option>
                    <option value="source_local">source_local</option>
                  </select>
                  <button type="button" onClick={() => handleAddCustomTier(mod)} style={{ fontSize: 11.5 }}>
                    + Add Tier
                  </button>
                </div>
              </div>
            </div>
          ))}
        </>
      )}

      {/* SECTION 2: OPTIONAL PYTHON FINISHING ADD-ON */}
      {section === 'finishing' && (
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 'var(--radius-md)',
            background: capabilities && !capabilities.hasUv ? 'rgba(210, 153, 34, 0.08)' : 'var(--bg-panel)',
            border: `1px solid ${capabilities && !capabilities.hasUv ? 'rgba(210, 153, 34, 0.4)' : 'var(--border-subtle)'}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 14 }}>Optional Python Finishing Add-On</strong>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                addons/python-finishing/
              </span>
            </div>
            {capabilities && (
              <span className={`pill ${capabilities.hasUv ? 'pill-approved' : 'pill-edit'}`}>
                {capabilities.hasUv ? 'uv detected' : 'uv not installed (optional)'}
              </span>
            )}
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            Mise Maker runs 100% on Node.js with zero Python required. Install{' '}
            <span className="mono">uv</span> (and optionally <span className="mono">ffmpeg</span>) only if you want
            local pixelization previews, sprite packing, audio DSP mastering, or automated pack ingest.
          </span>
          <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
            {(
              [
                { id: 'visual', label: 'Visual Style & Packing' },
                { id: 'audio', label: 'Audio Mastering' },
                { id: 'ingest', label: 'Import Packs & Credits' },
              ] as const
            ).map((sub) => (
              <button
                key={sub.id}
                type="button"
                className={finishingSubTab === sub.id ? 'active' : 'ghost'}
                onClick={() => setFinishingSubTab(sub.id)}
                style={{ fontSize: 11.5, padding: '4px 10px' }}
              >
                {sub.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* SUB-SECTION: VISUAL PIPELINE */}
      {section === 'finishing' && finishingSubTab === 'visual' && (
        <>
          <div>
            <strong style={{ fontSize: 15 }}>Visual Generation, Pixelization &amp; Foot-Anchor Packing</strong>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              Changes saved here are read automatically by <code>pixelize.py</code> previews, <code>ingest_pack.py</code>, <code>pack_spritesheet.py</code>, and any custom generator scripts wired to <code>pipeline.config.json</code>.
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
              Generator / Model (Optional)
              <input
                type="text"
                value={cfg.visual.local_model}
                placeholder="e.g. gpt-image-1, flux, comfyui-workflow"
                onChange={(e) =>
                  pipelineApi.setConfig((d) => ({ ...d, visual: { ...d.visual, local_model: e.target.value } }))
                }
              />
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
              Master Palette Path (optional, e.g. assets/palettes/master.png)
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
                      name: pipelineApi.availableLoras[0] || '',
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

      {/* SUB-SECTION: AUDIO & DSP PRESETS */}
      {section === 'finishing' && finishingSubTab === 'audio' && (
        <>
          <div>
            <strong style={{ fontSize: 15 }}>Audio Generation &amp; Local ffmpeg DSP Mastering Presets</strong>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              Every preset below overrides <code>addons/python-finishing/gen_audio.py finish --preset &lt;name&gt;</code> live.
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

      {/* SUB-SECTION: INGEST PACK & CREDITS */}
      {section === 'finishing' && finishingSubTab === 'ingest' && (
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
