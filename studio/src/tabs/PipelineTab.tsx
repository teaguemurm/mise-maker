import React, { useEffect, useState } from 'react';
import { copyToClipboard } from '../shared/clipboard.ts';
import { DecisionSettingsCard } from '../design/DecisionSettingsCard.tsx';
import { VoiceSettingsCard } from '../design/VoiceSettingsCard.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { McpConnectPanel } from '../design/McpConnectPanel.tsx';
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
import {
  formatModalitySourcesSummary,
  resolveModalitySourcing,
  slugifyProjectName,
  updateModalitySourcing,
} from '../shared/projectPresets.ts';
import type {
  ProjectInfoPayload,
  ProjectSetupPromptPayload,
  SourcingChannelKey,
  SystemCapabilities,
  TierOptionConfig,
} from '../shared/types.ts';
import { CORE_TABS, TOGGLEABLE_WORKSPACE_TABS, type StudioTabContext } from './registry.ts';

type PipelineSection = 'workspace' | 'sourcing' | 'info';

const SECTIONS: Array<{ id: PipelineSection; label: string }> = [
  { id: 'workspace', label: 'Studio & Agent' },
  { id: 'sourcing', label: 'Assets & Sourcing' },
  { id: 'info', label: 'Project Info' },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 14) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

export const PipelineTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  pipelineApi,
  customTabsApi,
  mcpStatusApi,
  toolRoot,
  runAction,
  updateTabsConfig,
  updateAssetsIgnoreConfig,
  onSelectTab,
  navigationTarget,
}) => {
  const [section, setSection] = useState<PipelineSection>('workspace');
  const { theme, setTheme } = useTheme();
  const [saveMsg, setSaveMsg] = useState('');
  const [tabsBusy, setTabsBusy] = useState(false);
  const [runningVerify, setRunningVerify] = useState(false);
  const [rebuildingCredits, setRebuildingCredits] = useState(false);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [customTabName, setCustomTabName] = useState('');
  const [customTabPurpose, setCustomTabPurpose] = useState('');
  const [customTabRecipe, setCustomTabRecipe] = useState<'ledger-list' | 'canvas-inspector' | 'diff-table'>('ledger-list');
  const [copiedCustomPrompt, setCopiedCustomPrompt] = useState(false);
  const [pickingLocalLib, setPickingLocalLib] = useState(false);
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
  const [projectInfo, setProjectInfo] = useState<ProjectInfoPayload | null>(null);
  const [projectInfoLoading, setProjectInfoLoading] = useState(false);
  const [projectInfoError, setProjectInfoError] = useState<string | null>(null);
  const [ignoreDraft, setIgnoreDraft] = useState('');
  const [ignoreBusy, setIgnoreBusy] = useState(false);
  const [ignoreMsg, setIgnoreMsg] = useState('');
  const [setupPromptData, setSetupPromptData] = useState<ProjectSetupPromptPayload | null>(null);
  const [setupPromptDraft, setSetupPromptDraft] = useState('');
  const [setupPromptLoading, setSetupPromptLoading] = useState(false);
  const [setupPromptError, setSetupPromptError] = useState<string | null>(null);
  const [copiedSetupPrompt, setCopiedSetupPrompt] = useState(false);

  useEffect(() => {
    if (navigationTarget?.tabId === 'pipeline' && navigationTarget.key === 'assets-ignore') {
      setSection('info');
    }
  }, [navigationTarget]);

  const handleSaveAssetsIgnore = async (nextPatterns: string[]) => {
    if (!updateAssetsIgnoreConfig) return;
    setIgnoreBusy(true);
    setIgnoreMsg('');
    try {
      const counts = await updateAssetsIgnoreConfig(nextPatterns);
      await ledgerApi.refresh();
      await loadProjectInfo();
      const tracked = counts.assetsTotal ?? ledgerApi.items.length;
      const ignored = counts.ignoredAssets ?? 0;
      setIgnoreMsg(`Saved · ${tracked.toLocaleString()} tracked, ${ignored.toLocaleString()} ignored`);
    } catch (err) {
      setIgnoreMsg(err instanceof Error ? err.message : 'Failed to save assetsIgnore');
    } finally {
      setIgnoreBusy(false);
    }
  };

  const loadProjectInfo = async () => {
    setProjectInfoLoading(true);
    setProjectInfoError(null);
    try {
      const resp = await fetch('/api/project/info');
      if (!resp.ok) throw new Error(await resp.text());
      const data = (await resp.json()) as ProjectInfoPayload;
      setProjectInfo(data);
    } catch (err) {
      setProjectInfoError(err instanceof Error ? err.message : 'Failed to load project info');
    } finally {
      setProjectInfoLoading(false);
    }
  };

  useEffect(() => {
    setSetupPromptData(null);
    setSetupPromptDraft('');
    setSetupPromptError(null);
    setCopiedSetupPrompt(false);
  }, [config.gameDir]);

  useEffect(() => {
    if (section !== 'workspace') return;
    const controller = new AbortController();
    let cancelled = false;
    setSetupPromptLoading(true);
    setSetupPromptError(null);
    fetch('/api/project/setup-prompt', { signal: controller.signal })
      .then(async (resp) => {
        if (!resp.ok) {
          throw new Error((await resp.text().catch(() => resp.statusText)) || `HTTP ${resp.status}`);
        }
        return (await resp.json()) as ProjectSetupPromptPayload;
      })
      .then((data) => {
        if (cancelled) return;
        setSetupPromptData(data);
        setSetupPromptDraft(data.prompt);
      })
      .catch((err) => {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return;
        setSetupPromptError(err instanceof Error ? err.message : 'Failed to load setup prompt');
      })
      .finally(() => {
        if (!cancelled) setSetupPromptLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [section, config.gameDir]);

  const handleCopySetupPrompt = async () => {
    const text = setupPromptDraft || setupPromptData?.prompt || '';
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedSetupPrompt(true);
      window.setTimeout(() => setCopiedSetupPrompt(false), 2000);
    } else {
      setSetupPromptError('Clipboard copy failed — expand the prompt below and copy manually.');
    }
  };

  useEffect(() => {
    if (section !== 'info') return;
    void loadProjectInfo();
  }, [section, config.gameDir]);

  useEffect(() => {
    fetch('/api/system/capabilities')
      .then((r) => (r.ok ? r.json() : null))
      .then((caps: SystemCapabilities | null) => {
        if (caps) setCapabilities(caps);
      })
      .catch(() => {});
  }, []);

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
    const ok = await copyToClipboard(prompt);
    if (ok) {
      setCopiedCustomPrompt(true);
      window.setTimeout(() => setCopiedCustomPrompt(false), 1800);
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

  const handleRebuildCredits = async () => {
    setRebuildingCredits(true);
    setSaveMsg('');
    try {
      const res = await runAction('rebuild-credits');
      if (res.ok) {
        await pipelineApi.refreshProvenance();
        setSaveMsg('Rebuilt assets/CREDITS.md');
      } else {
        setSaveMsg(`Failed to rebuild CREDITS.md: ${res.stderr || 'unknown error'}`);
      }
    } finally {
      setRebuildingCredits(false);
    }
  };

  const isPipelineSection = section === 'sourcing';
  const enabledLabsCount = TOGGLEABLE_WORKSPACE_TABS.filter((l) => (config.tabs || []).includes(l.id)).length;

  const pipelineSaveBar = (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
      {saveMsg && (
        <span
          style={{
            fontSize: 11.5,
            color: saveMsg.startsWith('Failed') || saveMsg.startsWith('Ingest failed') ? 'var(--status-redo)' : 'var(--status-approved)',
          }}
        >
          {saveMsg}
        </span>
      )}
      <button type="button" className="ghost" onClick={() => void pipelineApi.refresh()} style={{ fontSize: 11.5, padding: '4px 9px' }}>
        Reload
      </button>
      <button
        type="button"
        className={pipelineApi.dirty ? 'primary' : ''}
        disabled={pipelineApi.saving || !cfg || (!pipelineApi.dirty && pipelineApi.existsOnDisk)}
        onClick={() => void handleSave()}
        style={{ fontSize: 11.5, padding: '4px 12px' }}
      >
        {pipelineApi.saving ? 'Saving…' : pipelineApi.dirty ? 'Save Changes' : 'Saved'}
      </button>
    </div>
  );

  const leftPane = (
    <div style={{ padding: '14px 10px', display: 'flex', flexDirection: 'column', gap: 4, height: '100%' }}>
      <div
        className="section-heading"
        style={{
          padding: '0 8px 6px',
        }}
      >
        Settings
      </div>
      {SECTIONS.map((sec) => {
        const active = section === sec.id;
        return (
          <button
            key={sec.id}
            type="button"
            data-testid={`settings-section-${sec.id}`}
            className="ghost"
            onClick={() => setSection(sec.id)}
            style={{
              width: '100%',
              justifyContent: 'space-between',
              padding: '7px 10px',
              borderRadius: 'var(--radius-sm)',
              background: active ? 'var(--surface-tint-hover)' : 'transparent',
              color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
              fontWeight: active ? 600 : 500,
              fontSize: 12.5,
              borderLeft: active ? '2px solid var(--accent)' : '2px solid transparent',
            }}
          >
            <span>{sec.label}</span>
          </button>
        );
      })}

      {pipelineApi.dirty && !isPipelineSection && (
        <div
          style={{
            marginTop: 'auto',
            paddingTop: 10,
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <span style={{ fontSize: 11, color: 'var(--accent-text)', padding: '0 4px' }}>
            Unsaved pipeline.config.json edits
          </span>
          <button type="button" className="primary" disabled={pipelineApi.saving || !cfg} onClick={() => void handleSave()}>
            {pipelineApi.saving ? 'Saving…' : 'Save Settings *'}
          </button>
        </div>
      )}
    </div>
  );

  const centerPane = !cfg ? (
    <div style={{ padding: 28, color: 'var(--text-muted)' }}>Loading settings…</div>
  ) : (
    <div style={{ overflowY: 'auto', height: '100%' }}>
      <div
        style={{
          maxWidth: 840,
          padding: '24px 30px 44px',
          display: 'flex',
          flexDirection: 'column',
          gap: 24,
        }}
      >
      {/* SECTION 0: STUDIO & AGENT */}
      {section === 'workspace' && (
        <>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 16,
              flexWrap: 'wrap',
              paddingBottom: 14,
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600, letterSpacing: '-0.01em' }}>
                Studio &amp; Agent
              </h2>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                {config.title} · Agent MCP, theme, custom tabs, and optional labs
              </div>
            </div>
            <div
              data-testid="settings-theme-card"
              role="group"
              aria-label="Studio Theme"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: 3,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <button
                type="button"
                className={theme === 'dark' ? 'active' : 'ghost'}
                onClick={() => setTheme('dark')}
                style={{
                  padding: '3px 10px',
                  fontSize: 11.5,
                  border: theme === 'dark' ? '1px solid var(--accent-border)' : '1px solid transparent',
                }}
              >
                Matte Slate
              </button>
              <button
                type="button"
                className={theme === 'light' ? 'active' : 'ghost'}
                onClick={() => setTheme('light')}
                style={{
                  padding: '3px 10px',
                  fontSize: 11.5,
                  border: theme === 'light' ? '1px solid var(--accent-border)' : '1px solid transparent',
                }}
              >
                Poster Light
              </button>
            </div>
          </div>

          {/* Agent Connection (Local Bundled MCP Server) */}
          <McpConnectPanel
            status={mcpStatusApi?.status ?? null}
            toolRoot={toolRoot}
            gameDir={config.gameDir}
            variant="full"
            onRefreshStatus={mcpStatusApi?.refresh}
            dataTestId="settings-mcp-panel"
          />

          {/* Project Setup Prompt (Re-copy Kickoff / Integration Prompt) */}
          <section
            data-testid="settings-setup-prompt-card"
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>Project Setup Prompt</strong>
                  {setupPromptData && (
                    <span className="badge-neutral" style={{ fontSize: 10.5 }}>
                      {setupPromptData.kind === 'integration' ? 'Integration' : 'Kickoff'}
                    </span>
                  )}
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  Re-copy the agent kickoff or integration prompt for {config.title} into Claude Code, Cursor, Codex, or Antigravity.
                </span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {setupPromptLoading
                    ? 'Loading prompt…'
                    : setupPromptData
                      ? setupPromptData.source === 'saved'
                        ? `Saved in ${setupPromptData.savedPath}`
                        : 'Reconstructed from project config'
                      : setupPromptError
                        ? ''
                        : 'Ready'}
                </span>
              </div>
              <button
                type="button"
                className="primary"
                data-testid="settings-copy-setup-prompt-btn"
                disabled={setupPromptLoading || !setupPromptDraft}
                onClick={() => void handleCopySetupPrompt()}
                style={{ fontSize: 12, padding: '6px 12px', whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {copiedSetupPrompt ? 'Copied Setup Prompt ✓' : 'Copy Setup Prompt'}
              </button>
            </div>

            {setupPromptError && (
              <div
                style={{
                  fontSize: 11.5,
                  color: 'var(--status-redo)',
                  background: 'var(--status-redo-soft)',
                  border: '1px solid var(--status-redo-border)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '6px 10px',
                }}
              >
                {setupPromptError}
              </div>
            )}

            <Disclosure title="View or edit prompt before copying" defaultOpen={false}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8 }}>
                <textarea
                  data-testid="settings-setup-prompt-textarea"
                  rows={12}
                  className="mono"
                  value={setupPromptDraft}
                  onChange={(e) => setSetupPromptDraft(e.target.value)}
                  disabled={setupPromptLoading}
                  placeholder={setupPromptLoading ? 'Loading setup prompt…' : 'No setup prompt available.'}
                  style={{
                    width: '100%',
                    fontSize: 11.5,
                    lineHeight: 1.5,
                    resize: 'vertical',
                    padding: 10,
                  }}
                />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    {setupPromptData && setupPromptDraft !== setupPromptData.prompt && (
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => setSetupPromptDraft(setupPromptData.prompt)}
                        style={{ fontSize: 11.5, padding: '4px 8px' }}
                      >
                        Reset to original
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className="ghost"
                    disabled={setupPromptLoading || !setupPromptDraft}
                    onClick={() => void handleCopySetupPrompt()}
                    style={{ fontSize: 11.5, padding: '4px 10px', border: '1px solid var(--border-subtle)' }}
                  >
                    {copiedSetupPrompt ? 'Copied Setup Prompt ✓' : 'Copy Setup Prompt'}
                  </button>
                </div>
              </div>
            </Disclosure>
          </section>

          {/* Per-Game Custom Tabs (.mise-maker/tabs/*.tsx) */}
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <strong style={{ fontSize: 13 }}>Custom Tabs</strong>
                <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  .mise-maker/tabs/
                </span>
              </div>
              {customTabsApi && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void customTabsApi.refresh()}
                  style={{ fontSize: 11, padding: '2px 8px', color: 'var(--text-muted)' }}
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
                      padding: '10px 14px',
                      borderRadius: 'var(--radius-md)',
                      background: m.compileError ? 'var(--status-redo-soft)' : 'var(--bg-panel)',
                      border: `1px solid ${m.compileError ? 'var(--status-redo-border)' : 'var(--border-subtle)'}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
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
                      {m.description && (
                        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{m.description}</span>
                      )}
                      {m.mcpReadiness && !m.mcpReadiness.ready && m.mcpReadiness.suggestions.length > 0 && (
                        <span style={{ fontSize: 11, color: 'var(--accent-text)' }}>
                          Tip: {m.mcpReadiness.suggestions[0]}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => onSelectTab(m.id)}
                      style={{ fontSize: 11.5, padding: '4px 9px', flexShrink: 0 }}
                    >
                      Open
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px dashed var(--border-subtle)',
                  fontSize: 12,
                  color: 'var(--text-muted)',
                }}
              >
                No custom tabs yet. Expand the prompt builder below to have your agent scaffold one in{' '}
                <span className="mono">.mise-maker/tabs/</span>.
              </div>
            )}

            <div
              style={{
                padding: '8px 14px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <Disclosure title="+ Build a Custom Tab with Your Agent" defaultOpen={false}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 10 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Pattern:</span>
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
                        style={{ fontSize: 11.5, padding: '3px 9px' }}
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
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      Includes <span className="mono">CUSTOM_TABS.md</span>, <span className="mono">@mise-maker/sdk</span>, and{' '}
                      <span className="mono">tabMeta.mcp</span>.
                    </span>
                    <button type="button" className="primary" onClick={() => void handleCopyCustomTabPrompt()}>
                      {copiedCustomPrompt ? 'Copied Prompt ✓' : 'Copy Custom Tab Prompt'}
                    </button>
                  </div>
                </div>
              </Disclosure>
            </div>
          </section>

          {/* Workspaces & Optional Starter Labs */}
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 13 }}>Workspaces</strong>
              {saveMsg && section === 'workspace' && (
                <span
                  style={{
                    fontSize: 11,
                    color: saveMsg.startsWith('Failed') ? 'var(--status-redo)' : 'var(--status-approved)',
                  }}
                >
                  {saveMsg}
                </span>
              )}
            </div>

            <div
              style={{
                padding: '10px 14px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                <strong style={{ color: 'var(--text-primary)', fontWeight: 600 }}>Core (Always On):</strong>{' '}
                {CORE_TABS.map((t) => t.label).join(' · ')}
              </span>
            </div>

            <div
              style={{
                padding: '8px 14px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <Disclosure
                title={`Optional Workspaces & Starter Labs (${enabledLabsCount} of ${TOGGLEABLE_WORKSPACE_TABS.length} enabled)`}
                defaultOpen={false}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 10 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 2 }}>
                    Toggleable workspaces &amp; reference labs (auto-saved to <span className="mono">studio.config.json</span>). Prefer custom{' '}
                    <span className="mono">.mise-maker/tabs/*.tsx</span> tabs whenever a game outgrows a generic schema.
                  </span>
                  {TOGGLEABLE_WORKSPACE_TABS.map((lab) => {
                    const enabled = (config.tabs || []).includes(lab.id);
                    return (
                      <div
                        key={lab.id}
                        style={{
                          padding: '9px 12px',
                          borderRadius: 'var(--radius-sm)',
                          background: enabled ? 'var(--surface-tint)' : 'var(--bg-elevated)',
                          border: `1px solid ${enabled ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 12,
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: 12.5, color: enabled ? 'var(--accent-text)' : 'var(--text-primary)' }}>
                              {lab.label}
                            </strong>
                            <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                              {lab.schemaHint}
                            </span>
                          </div>
                          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{lab.description}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => void handleCopyLabSetupPrompt(lab.id)}
                            style={{ fontSize: 11, padding: '3px 7px', color: 'var(--text-muted)' }}
                            title="Copy a tailored agent prompt to wire this lab for this game"
                          >
                            {copiedLabPromptId === lab.id ? 'Copied ✓' : 'Prompt'}
                          </button>
                          {enabled && (
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => onSelectTab(lab.id)}
                              style={{ fontSize: 11, padding: '3px 7px' }}
                            >
                              Open →
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={tabsBusy}
                            className={enabled ? 'active' : ''}
                            onClick={() => void handleToggleLab(lab.id)}
                            style={{ fontSize: 11, padding: '4px 10px', minWidth: 62, justifyContent: 'center' }}
                          >
                            {enabled ? 'On' : 'Off'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Disclosure>
            </div>
          </section>

          <DecisionSettingsCard />
          <VoiceSettingsCard />
        </>
      )}

      {/* SECTION 1: SOURCING & TARGET TIERS */}
      {section === 'sourcing' && (
        <>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 16,
              flexWrap: 'wrap',
              paddingBottom: 14,
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600, letterSpacing: '-0.01em' }}>
                Assets &amp; Sourcing
              </h2>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                Local asset library, allowed sourcing channels, and Asset Review target tiers (<span className="mono">pipeline.config.json</span>)
              </div>
            </div>
            {pipelineSaveBar}
          </div>

          {/* Local Asset Library Folder */}
          <div
            style={{
              padding: 14,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, fontSize: 12.5 }}>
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
                {scanningLocalLib ? 'Scanning…' : 'Scan Inventory'}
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
            {localLibMsg && (
              <div
                style={{
                  fontSize: 11.5,
                  color: localLibMsg.startsWith('Scan failed') ? 'var(--status-redo)' : 'var(--status-approved)',
                }}
              >
                {localLibMsg}
              </div>
            )}
          </div>

          {(() => {
            const visualPolicy = resolveModalitySourcing(cfg.sourcing, 'visual');
            const audioPolicy = resolveModalitySourcing(cfg.sourcing, 'audio');
            const channelKindMap: Record<SourcingChannelKey, TierOptionConfig['kind']> = {
              allow_open_source: 'source_open',
              allow_paid_packs: 'source_paid',
              allow_ai_generation: 'ai_gen',
            };
            const toggleSettingsChannel = (
              modality: 'visual' | 'audio',
              channel: SourcingChannelKey
            ) => {
              const current = modality === 'visual' ? visualPolicy : audioPolicy;
              const nextEnabled = !current[channel];
              const targetKind = channelKindMap[channel];
              pipelineApi.setConfig((d) => {
                const nextSourcing = updateModalitySourcing(d.sourcing, modality, channel, nextEnabled);
                const syncList = (tiers: TierOptionConfig[]) =>
                  tiers.map((tier) => (tier.kind === targetKind ? { ...tier, enabled: nextEnabled } : tier));
                return {
                  ...d,
                  sourcing: nextSourcing,
                  target_tiers:
                    modality === 'visual'
                      ? {
                          ...d.target_tiers,
                          visual: syncList(d.target_tiers.visual || []),
                          model: syncList(d.target_tiers.model || []),
                        }
                      : {
                          ...d.target_tiers,
                          audio: syncList(d.target_tiers.audio || []),
                        },
                };
              });
            };

            return (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: 14,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: 10,
                  }}
                >
                  {(
                    [
                      ['allow_open_source', 'Open-Source / CC0 Packs'],
                      ['allow_paid_packs', 'Purchased / Store Packs'],
                      ['allow_ai_generation', 'AI Generation Pipeline (Opt-in)'],
                    ] as const
                  ).map(([field, label]) => {
                    const visOn = visualPolicy[field];
                    const audOn = audioPolicy[field];
                    const anyOn = visOn || audOn;
                    return (
                      <div
                        key={field}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                          padding: '10px 11px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-elevated)',
                          border: `1px solid ${anyOn ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                        }}
                      >
                        <strong
                          style={{
                            fontSize: 12,
                            color: anyOn ? 'var(--accent-text)' : 'var(--text-primary)',
                          }}
                        >
                          {label}
                        </strong>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <button
                            type="button"
                            data-testid={`settings-sourcing-visual-${field}`}
                            aria-pressed={visOn}
                            aria-label={`${label} — Visuals`}
                            onClick={() => toggleSettingsChannel('visual', field)}
                            style={{
                              justifyContent: 'center',
                              fontSize: 11,
                              padding: '5px 8px',
                              borderRadius: 'var(--radius-sm)',
                              background: visOn ? 'var(--accent-soft)' : 'var(--bg-panel)',
                              borderColor: visOn ? 'var(--accent-border)' : 'var(--border-subtle)',
                              color: visOn ? 'var(--accent-text)' : 'var(--text-muted)',
                              fontWeight: visOn ? 600 : 400,
                            }}
                          >
                            {visOn ? '✓ Visuals' : 'Visuals'}
                          </button>
                          <button
                            type="button"
                            data-testid={`settings-sourcing-audio-${field}`}
                            aria-pressed={audOn}
                            aria-label={`${label} — Audio`}
                            onClick={() => toggleSettingsChannel('audio', field)}
                            style={{
                              justifyContent: 'center',
                              fontSize: 11,
                              padding: '5px 8px',
                              borderRadius: 'var(--radius-sm)',
                              background: audOn ? 'var(--accent-soft)' : 'var(--bg-panel)',
                              borderColor: audOn ? 'var(--accent-border)' : 'var(--border-subtle)',
                              color: audOn ? 'var(--accent-text)' : 'var(--text-muted)',
                              fontWeight: audOn ? 600 : 400,
                            }}
                          >
                            {audOn ? '✓ Audio' : 'Audio'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                    paddingTop: 2,
                  }}
                >
                  <div data-testid="settings-sourcing-summary" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Visuals:</span>{' '}
                    {formatModalitySourcesSummary(visualPolicy)}
                    {' · '}
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Audio:</span>{' '}
                    {formatModalitySourcesSummary(audioPolicy)}
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={cfg.sourcing.auto_generate_credits}
                      onChange={(e) =>
                        pipelineApi.setConfig((d) => ({
                          ...d,
                          sourcing: { ...d.sourcing, auto_generate_credits: e.target.checked },
                        }))
                      }
                    />
                    <span>Auto-Generate assets/CREDITS.md</span>
                  </label>
                </div>
              </div>
            );
          })()}

          {/* Bring-Your-Own Asset Pipeline Setup Kit */}
          <div
            style={{
              padding: '10px 14px',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <Disclosure title="Asset Pipeline Setup Kit (Prompt for Your Agent)" defaultOpen={false}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 10 }}>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  Pick how you want to source or generate assets, then copy a tailored prompt referencing{' '}
                  <span className="mono">docs/agent/ASSET_PIPELINE.md</span>.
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
                          borderColor: selected ? 'var(--accent-border)' : 'var(--border-subtle)',
                        }}
                      >
                        <strong style={{ fontSize: 12, color: selected ? 'var(--accent-text)' : 'var(--text-primary)' }}>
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
            </Disclosure>
          </div>

          {/* Target Tier Customization per Modality */}
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>Verdict Target Tiers</strong>
            {(['visual', 'audio', 'model'] as const).map((mod) => {
              const list = cfg.target_tiers[mod] || [];
              const enabledCount = list.filter((t) => t.enabled).length;
              const modLabel = mod === 'model' ? '3D Model' : mod.charAt(0).toUpperCase() + mod.slice(1);
              return (
                <div
                  key={mod}
                  style={{
                    padding: '8px 14px',
                    background: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <Disclosure title={`${modLabel} Target Tiers (${enabledCount} enabled)`} defaultOpen={false}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 10 }}>
                      {list.map((tier: TierOptionConfig, idx: number) => (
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
                  </Disclosure>
                </div>
              );
            })}
          </section>

          {/* Provenance & CREDITS.md (Pure Node.js) */}
          <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <strong style={{ fontSize: 13 }}>Provenance &amp; CREDITS.md</strong>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                  Generated from <span className="mono">assets/provenance.json</span> ({Object.keys(pipelineApi.provenance.assets).length} tracked assets)
                </div>
              </div>
              <button
                type="button"
                disabled={rebuildingCredits}
                onClick={() => void handleRebuildCredits()}
                style={{ fontSize: 11.5, padding: '4px 10px' }}
              >
                {rebuildingCredits ? 'Rebuilding…' : 'Rebuild CREDITS.md'}
              </button>
            </div>
            <pre
              className="mono"
              style={{
                margin: 0,
                padding: 10,
                background: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                fontSize: 11,
                maxHeight: 220,
                overflow: 'auto',
                color: 'var(--text-secondary)',
                whiteSpace: 'pre-wrap',
              }}
            >
              {pipelineApi.provenance.creditsMarkdown}
            </pre>
          </section>
        </>
      )}

      {/* SECTION 2: PROJECT INFO */}
      {section === 'info' && (
        <div data-testid="settings-project-info-view" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Header */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingBottom: 14,
              borderBottom: '1px solid var(--border-subtle)',
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: 'var(--text-md)', fontWeight: 600, color: 'var(--text-primary)' }}>
                {projectInfo?.stack.title || config.title}
              </h2>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                Stack, codebase &amp; asset footprint, git repository status, and verification checks
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {projectInfo?.updatedAt && (
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Updated {formatRelativeTime(projectInfo.updatedAt)}
                </span>
              )}
              <button
                type="button"
                data-testid="project-info-refresh-btn"
                disabled={projectInfoLoading}
                onClick={() => void loadProjectInfo()}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              >
                {projectInfoLoading ? 'Refreshing…' : '↻ Refresh'}
              </button>
            </div>
          </div>

          {projectInfoError && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--status-redo-soft)',
                border: '1px solid var(--status-redo-border)',
                color: 'var(--status-redo)',
                fontSize: 12,
              }}
            >
              {projectInfoError}
            </div>
          )}

          {projectInfoLoading && !projectInfo ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', padding: '12px 0' }}>
              Inspecting project stack, footprint, and git status…
            </div>
          ) : projectInfo ? (
            <>
              {/* 1. Stack & Configuration */}
              <section
                data-testid="project-info-stack-card"
                style={{
                  padding: 16,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className="section-heading">Stack &amp; Configuration</span>
                  {projectInfo.stack.frameworks.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {projectInfo.stack.frameworks.map((fw) => (
                        <span key={fw} className="badge-neutral">
                          {fw}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: 10,
                  }}
                >
                  {[
                    {
                      label: 'Engine / Stack',
                      value: projectInfo.stack.engineLabel,
                      sub: projectInfo.stack.engineVersion || projectInfo.stack.engine,
                      monoSub: true,
                    },
                    {
                      label: 'Genre',
                      value: projectInfo.stack.genreLabel,
                      sub: projectInfo.stack.project,
                      monoSub: true,
                    },
                    {
                      label: 'Data Format',
                      value: projectInfo.stack.dataFormat,
                      sub: `${projectInfo.footprint.dataFiles} files · ${projectInfo.footprint.scenes} scenes`,
                      monoSub: false,
                    },
                    {
                      label: 'Custom Tabs',
                      value: String(projectInfo.footprint.customTabsCount),
                      sub:
                        projectInfo.footprint.customTabLabels.length > 0
                          ? projectInfo.footprint.customTabLabels.join(', ')
                          : 'None yet',
                      monoSub: false,
                    },
                  ].map((tile) => (
                    <div
                      key={tile.label}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-elevated)',
                        boxShadow: 'var(--shadow-card)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                        minWidth: 0,
                      }}
                    >
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{tile.label}</span>
                      <span
                        className="num"
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {tile.value}
                      </span>
                      <span
                        className={tile.monoSub ? 'mono' : ''}
                        title={tile.sub}
                        style={{
                          fontSize: 10.5,
                          color: 'var(--text-tertiary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {tile.sub}
                      </span>
                    </div>
                  ))}
                </div>

                {projectInfo.stack.commands.length > 0 && (
                  <div
                    style={{
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-input)',
                      overflow: 'hidden',
                    }}
                  >
                    {projectInfo.stack.commands.map((cmd, idx) => (
                      <div
                        key={cmd.id}
                        style={{
                          padding: '6px 10px',
                          borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 12,
                          fontSize: 11.5,
                        }}
                      >
                        <span className="mono" style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}>
                          commands.{cmd.id}
                        </span>
                        <span
                          className="mono"
                          title={cmd.command}
                          style={{
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {cmd.command}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 1.5 Asset Scan Exclusions (studio.config.json -> assetsIgnore) */}
              <section
                data-testid="project-info-assets-ignore-card"
                style={{
                  padding: 16,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <span className="section-heading">Asset Scan Exclusions</span>
                    <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                      Exclude raw vendor packs or intermediates inside <span className="mono">{config.assetsDir}/</span> via{' '}
                      <span className="mono">studio.config.json → assetsIgnore</span>.
                    </div>
                  </div>
                  <span className="num" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {ledgerApi.items.length.toLocaleString()} tracked
                  </span>
                </div>

                <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
                  {(config.assetsIgnore || []).length === 0 ? (
                    <div style={{ padding: '10px 0', fontSize: 12, color: 'var(--text-muted)' }}>
                      No exclusion patterns configured. All visual, audio, and 3D files under{' '}
                      <span className="mono">{config.assetsDir}/</span> are tracked.
                    </div>
                  ) : (
                    (config.assetsIgnore || []).map((pat) => (
                      <div
                        key={pat}
                        data-testid={`assets-ignore-row-${pat}`}
                        className="home-row"
                        style={{
                          padding: '7px 0',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <span className="mono" style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                          {pat}
                        </span>
                        <button
                          type="button"
                          className="ghost"
                          disabled={ignoreBusy}
                          onClick={() =>
                            void handleSaveAssetsIgnore((config.assetsIgnore || []).filter((p) => p !== pat))
                          }
                          style={{ height: 24, padding: '0 8px', fontSize: 11.5, color: 'var(--text-tertiary)' }}
                        >
                          Remove
                        </button>
                      </div>
                    ))
                  )}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const cleaned = ignoreDraft.trim();
                    if (!cleaned || ignoreBusy) return;
                    setIgnoreDraft('');
                    void handleSaveAssetsIgnore([...(config.assetsIgnore || []), cleaned]);
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                >
                  <input
                    type="text"
                    data-testid="assets-ignore-input"
                    value={ignoreDraft}
                    onChange={(e) => setIgnoreDraft(e.target.value)}
                    placeholder="e.g. polygon_* or raw_packs/**"
                    className="mono"
                    style={{ flex: 1, fontSize: 12, height: 30, padding: '0 10px' }}
                  />
                  <button
                    type="submit"
                    data-testid="assets-ignore-add-btn"
                    className="primary"
                    disabled={ignoreBusy || !ignoreDraft.trim()}
                    style={{ height: 30, padding: '0 12px', fontSize: 12 }}
                  >
                    {ignoreBusy ? 'Scanning…' : 'Add & Rescan'}
                  </button>
                </form>

                {ignoreMsg && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{ignoreMsg}</div>
                )}
              </section>

              {/* 2. Project Footprint */}
              <section
                data-testid="project-info-footprint-card"
                style={{
                  padding: 16,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className="section-heading">Project Footprint</span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {projectInfo.footprint.sourceTruncated
                      ? 'Capped at 2,500 source files (excludes vendor/build dirs)'
                      : 'Excludes node_modules, build outputs & .git'}
                  </span>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      boxShadow: 'var(--shadow-card)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Source Code</span>
                    <span className="num" style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {projectInfo.footprint.sourceLines.toLocaleString()}{' '}
                      <span style={{ fontSize: 11.5, fontWeight: 400, color: 'var(--text-tertiary)' }}>LOC</span>
                    </span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {projectInfo.footprint.sourceFiles.toLocaleString()} files · {formatBytes(projectInfo.footprint.sourceBytes)}
                    </span>
                  </div>

                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      boxShadow: 'var(--shadow-card)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Assets on Disk</span>
                    <span className="num" style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {formatBytes(projectInfo.footprint.assets.totalBytes)}
                    </span>
                    <span className="num" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {projectInfo.footprint.assets.total.toLocaleString()} files (
                      {projectInfo.footprint.assets.total > 0
                        ? `${Math.round((projectInfo.footprint.assets.approved / projectInfo.footprint.assets.total) * 100)}%`
                        : '0%'}{' '}
                      approved)
                    </span>
                  </div>

                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      boxShadow: 'var(--shadow-card)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Playtest Captures</span>
                    <span className="num" style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {formatBytes(projectInfo.footprint.capturesBytes)}
                    </span>
                    <span className="num" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {projectInfo.footprint.capturesCount}{' '}
                      {projectInfo.footprint.capturesCount === 1 ? 'capture' : 'captures'}
                    </span>
                  </div>

                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-elevated)',
                      boxShadow: 'var(--shadow-card)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Declarative Data</span>
                    <span className="num" style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {projectInfo.footprint.dataFiles}{' '}
                      <span style={{ fontSize: 11.5, fontWeight: 400, color: 'var(--text-tertiary)' }}>files</span>
                    </span>
                    <span className="num" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {projectInfo.footprint.scenes} authored {projectInfo.footprint.scenes === 1 ? 'scene' : 'scenes'}
                    </span>
                  </div>
                </div>

                {/* Language & Asset Modality Breakdown */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                    gap: 14,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      Source by language
                    </span>
                    <div
                      style={{
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--border-subtle)',
                        background: 'var(--bg-elevated)',
                        padding: '2px 10px',
                      }}
                    >
                      {projectInfo.footprint.languages.length === 0 ? (
                        <div style={{ padding: '8px 0', fontSize: 11.5, color: 'var(--text-muted)' }}>
                          No recognized source files found
                        </div>
                      ) : (
                        projectInfo.footprint.languages.slice(0, 6).map((lang, idx) => (
                          <div
                            key={lang.language}
                            style={{
                              padding: '7px 0',
                              borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              fontSize: 12,
                            }}
                          >
                            <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{lang.language}</span>
                            <span className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                              {lang.files} files · {lang.lines.toLocaleString()} LOC · {formatBytes(lang.bytes)}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      Assets by modality
                    </span>
                    <div
                      style={{
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--border-subtle)',
                        background: 'var(--bg-elevated)',
                        padding: '2px 10px',
                      }}
                    >
                      {(
                        [
                          ['model', '3D Models'],
                          ['visual', '2D Visuals'],
                          ['audio', 'Audio'],
                        ] as const
                      ).map(([mod, label], idx) => {
                        const stat = projectInfo.footprint.assets.byModality[mod];
                        return (
                          <div
                            key={mod}
                            style={{
                              padding: '7px 0',
                              borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              fontSize: 12,
                            }}
                          >
                            <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{label}</span>
                            <span className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                              {stat.count.toLocaleString()} files · {formatBytes(stat.bytes)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>

              {/* 3. Git Repository */}
              <section
                data-testid="project-info-git-card"
                style={{
                  padding: 16,
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <span className="section-heading">Git Repository</span>
                    {projectInfo.git.isGitRepo ? (
                      <>
                        {projectInfo.git.branch && (
                          <span className="badge-neutral mono">{projectInfo.git.branch}</span>
                        )}
                        <span className={`pill ${projectInfo.git.dirtyCount === 0 ? 'pill-approved' : 'pill-edit'} num`}>
                          {projectInfo.git.dirtyCount === 0
                            ? 'Clean tree'
                            : `${projectInfo.git.dirtyCount} modified`}
                        </span>
                        {typeof projectInfo.git.ahead === 'number' && projectInfo.git.ahead > 0 && (
                          <span className="badge-neutral mono">↑{projectInfo.git.ahead} ahead</span>
                        )}
                        {typeof projectInfo.git.behind === 'number' && projectInfo.git.behind > 0 && (
                          <span className="badge-neutral mono">↓{projectInfo.git.behind} behind</span>
                        )}
                      </>
                    ) : (
                      <span className="badge-neutral">Not initialized</span>
                    )}
                  </div>
                  {projectInfo.git.isGitRepo && projectInfo.git.commitCount !== null && (
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {projectInfo.git.commitCount.toLocaleString()} commits
                    </span>
                  )}
                </div>

                {!projectInfo.git.isGitRepo ? (
                  <div style={{ fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
                    This directory is not currently a Git repository. Initialize Git to track changed files by
                    workspace, commit history, and commit links on Review &amp; Notes.
                  </div>
                ) : (
                  <>
                    {projectInfo.git.remoteUrl && (
                      <div
                        style={{
                          padding: '6px 10px',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--border-subtle)',
                          background: 'var(--bg-input)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          fontSize: 11.5,
                        }}
                      >
                        <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>origin</span>
                        <span
                          className="mono"
                          title={projectInfo.git.remoteUrl}
                          style={{
                            color: 'var(--text-secondary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {projectInfo.git.remoteUrl}
                        </span>
                      </div>
                    )}
                    {projectInfo.git.recentCommits.length > 0 && (
                      <div
                        style={{
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--border-subtle)',
                          background: 'var(--bg-elevated)',
                          padding: '2px 10px',
                        }}
                      >
                        {projectInfo.git.recentCommits.slice(0, 6).map((c, idx) => (
                          <div
                            key={c.sha}
                            style={{
                              padding: '7px 0',
                              borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                              display: 'flex',
                              alignItems: 'baseline',
                              justifyContent: 'space-between',
                              gap: 12,
                              fontSize: 12,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, flex: 1 }}>
                              <span className="mono" style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                                {c.shortSha}
                              </span>
                              <span
                                style={{
                                  color: 'var(--text-primary)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {c.subject}
                              </span>
                            </div>
                            <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                              {c.author}, {formatRelativeTime(c.at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </section>
            </>
          ) : null}

          {/* 4. Verification, Paths & Toolchains */}
          <section
            data-testid="settings-verify-card"
            style={{
              padding: 16,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="section-heading">Verification &amp; Parity Audit</span>
                  {ledgerApi.ledger.last_verify ? (
                    <span
                      className={`pill ${ledgerApi.ledger.last_verify.ok ? 'pill-approved' : 'pill-redo'}`}
                      title={ledgerApi.ledger.last_verify.summary || ledgerApi.ledger.last_verify.command}
                    >
                      {ledgerApi.ledger.last_verify.ok
                        ? `Passed${ledgerApi.ledger.last_verify.ran_at ? ` · ${formatRelativeTime(ledgerApi.ledger.last_verify.ran_at)}` : ''}`
                        : `Failed (exit ${ledgerApi.ledger.last_verify.exit_code})`}
                    </span>
                  ) : (
                    <span className="badge-neutral">Not run</span>
                  )}
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                  Runs <span className="mono">commands.verify</span> (or <span className="mono">commands.linter</span>) plus the World &amp; Asset parity check.
                </span>
              </div>
              <button
                type="button"
                data-testid="settings-smoke-btn"
                disabled={runningVerify}
                onClick={async () => {
                  setRunningVerify(true);
                  try {
                    await runAction('verify');
                    await ledgerApi.refresh();
                  } finally {
                    setRunningVerify(false);
                  }
                }}
                style={{ height: 28, padding: '0 10px', fontSize: 12, flexShrink: 0 }}
              >
                {runningVerify ? 'Running…' : 'Run verification check'}
              </button>
            </div>
            {ledgerApi.ledger.last_verify?.summary && (
              <div
                className="mono"
                style={{
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                  padding: '6px 8px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  lineHeight: 1.45,
                  wordBreak: 'break-word',
                }}
                title={ledgerApi.ledger.last_verify.summary}
              >
                {ledgerApi.ledger.last_verify.summary}
              </div>
            )}

            <div
              style={{
                paddingTop: 10,
                marginTop: 2,
                borderTop: '1px solid var(--border-subtle)',
                fontSize: 11.5,
                color: 'var(--text-secondary)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <span className="section-heading" style={{ marginBottom: 2 }}>
                Paths &amp; Toolchains
              </span>
              <div>
                <strong style={{ color: 'var(--text-primary)' }}>Directory:</strong>{' '}
                <span className="mono">{projectInfo?.paths.gameDir || config.gameDir || config.project}</span>
              </div>
              <div style={{ color: 'var(--text-tertiary)' }}>
                Assets: <span className="mono">{config.assetsDir}</span> · Data:{' '}
                <span className="mono">{config.dataDir}</span> ({config.dataFormat.toUpperCase()}) · Captures:{' '}
                <span className="mono">{config.capturesDir}</span>
                {projectInfo?.paths.localLibraryPath && (
                  <>
                    {' '}
                    · Local library: <span className="mono">{projectInfo.paths.localLibraryPath}</span>
                  </>
                )}
              </div>
              {capabilities && (
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                  Node {capabilities.nodeVersion} · Scanner: {capabilities.scannerMode} · git:{' '}
                  {capabilities.hasGit ? 'ok' : 'no'} · ffmpeg: {capabilities.hasFfmpeg ? 'ok' : 'no'}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
      </div>
    </div>
  );

  return <SplitInspector left={leftPane} center={centerPane} leftWidth={210} />;
};
