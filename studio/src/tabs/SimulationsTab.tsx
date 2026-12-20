import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import {
  DeltaBadge,
  HeatmapGrid,
  HistogramChart,
  ScatterPlot,
  SortableTable,
  StackedDriverBar,
} from '../design/DataCharts.tsx';
import { LabEmptyState } from '../design/LabEmptyState.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { subscribeSse } from '../design/sseHub.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { buildLabSetupBundle, copyPromptText } from '../shared/labSetupPrompts.ts';
import { deriveSimAlerts, diffSimulationRuns } from '../shared/simDiff.ts';
import type {
  ReviewStatus,
  SimAlert,
  SimEntitySummary,
  SimRunSnapshot,
  SimRunSummary,
  SimScenarioSummary,
  SimSmellRow,
} from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

type SubView = 'overview' | 'entities' | 'scenarios' | 'diagnostics' | 'compare';

interface SelectedSimTarget {
  key: string;
  title: string;
  subtitle: string;
  contextLine?: string;
}

function fmtPct(v: number | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—';
}

function fmtNum(v: number | undefined, digits = 2): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—';
}

function fmtKpiVal(value: number, unit?: string): string {
  if (!Number.isFinite(value)) return '—';
  if (unit === '%') return `${(value * 100).toFixed(1)}%`;
  if (unit === 'count') return Math.round(value).toLocaleString();
  const formatted = Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1);
  return unit ? `${formatted}${unit === 's' || unit === 'ms' ? unit : ` ${unit}`}` : formatted;
}

function wrPillColor(wr: number | undefined): string {
  if (typeof wr !== 'number' || !Number.isFinite(wr)) return 'var(--text-muted)';
  if (wr >= 0.72 || wr <= 0.28) return 'var(--status-redo)';
  if (wr >= 0.62 || wr <= 0.38) return 'var(--status-edit)';
  return 'var(--status-approved)';
}

export const SimulationsTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  toolRoot,
  runAction,
  onSelectTab,
}) => {
  const [runs, setRuns] = useState<SimRunSummary[]>([]);
  const [hasRunner, setHasRunner] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [activeFile, setActiveFile] = useState('');
  const [baselineFile, setBaselineFile] = useState('');
  const ctxMenu = useContextMenu();
  const [snapshots, setSnapshots] = useState<Record<string, SimRunSnapshot>>({});
  const [subView, setSubView] = useState<SubView>('overview');
  const [groupFilter, setGroupFilter] = useState('all');
  const [smellFilter, setSmellFilter] = useState('all');
  const [selectedMatrixId, setSelectedMatrixId] = useState('');
  const [selectedCell, setSelectedCell] = useState<{ row: string; col: string } | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<SelectedSimTarget | null>(null);

  // Run-sim inline controls
  const [simLabel, setSimLabel] = useState('run');
  const [simSeeds, setSimSeeds] = useState(25);
  const [runningSim, setRunningSim] = useState(false);
  const [simMsg, setSimMsg] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const setupBundle = useMemo(
    () => buildLabSetupBundle('simulations', config, toolRoot),
    [config, toolRoot]
  );

  const snapshotsRef = useRef(snapshots);
  snapshotsRef.current = snapshots;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchSnapshot = useCallback(async (file: string, force = false) => {
    if (!file || file.startsWith('local:')) return;
    if (!force && snapshotsRef.current[file]) return;
    try {
      const resp = await fetch(`/api/simulations/${encodeURIComponent(file)}`);
      if (!resp.ok || !mountedRef.current) return;
      const json = (await resp.json()) as { file: string; snapshot: SimRunSnapshot };
      if (!mountedRef.current) return;
      setSnapshots((prev) => ({ ...prev, [file]: json.snapshot }));
    } catch {
      // ignore transient error
    }
  }, []);

  const loadRunsList = useCallback(async (forceRefreshSnapshots = false) => {
    try {
      const resp = await fetch('/api/simulations');
      if (!resp.ok || !mountedRef.current) return;
      const json = (await resp.json()) as { runs?: SimRunSummary[]; hasRunner?: boolean };
      if (!mountedRef.current) return;
      const list = json.runs || [];
      setRuns(list);
      setHasRunner(Boolean(json.hasRunner));
      if (forceRefreshSnapshots) {
        snapshotsRef.current = {};
        setSnapshots({});
      }
      setActiveFile((prev) => {
        if (prev && list.some((r) => r.file === prev)) return prev;
        return list[0]?.file || '';
      });
      setBaselineFile((prev) => {
        if (prev && list.some((r) => r.file === prev)) return prev;
        return list.length >= 2 ? list[1].file : '';
      });
    } catch {
      // ignore offline sidecar
    } finally {
      if (mountedRef.current) setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadRunsList();
  }, [loadRunsList]);

  useEffect(() => {
    return subscribeSse('/api/simulations/events', () => {
      void loadRunsList(true);
    });
  }, [loadRunsList]);

  useEffect(() => {
    if (activeFile) void fetchSnapshot(activeFile);
  }, [activeFile, fetchSnapshot]);

  useEffect(() => {
    if (baselineFile && baselineFile !== activeFile) void fetchSnapshot(baselineFile);
  }, [baselineFile, activeFile, fetchSnapshot]);

  const activeRun = activeFile ? snapshots[activeFile] || null : null;
  const baselineRun =
    baselineFile && baselineFile !== activeFile ? snapshots[baselineFile] || null : null;

  const alerts = useMemo(() => (activeRun ? deriveSimAlerts(activeRun) : []), [activeRun]);
  const runDiff = useMemo(
    () => (activeRun && baselineRun ? diffSimulationRuns(activeRun, baselineRun) : null),
    [activeRun, baselineRun]
  );

  const handleRunSim = async () => {
    setRunningSim(true);
    setSimMsg('');
    try {
      const res = await runAction('simulate', {
        label: simLabel.trim() || 'run',
        seeds: simSeeds,
      });
      if (res.ok) {
        setSimMsg(`Completed in ${(res.durationMs / 1000).toFixed(1)}s`);
        await loadRunsList(true);
      } else {
        setSimMsg(`Failed (exit ${res.exitCode}): ${res.stderr || res.stdout || 'Unknown error'}`);
      }
    } finally {
      setRunningSim(false);
    }
  };

  const handleDropFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as SimRunSnapshot;
      const key = `local:${file.name}`;
      setSnapshots((prev) => ({ ...prev, [key]: parsed }));
      setRuns((prev) => [
        {
          file: key,
          label: parsed.label || file.name,
          created_at: parsed.created_at || new Date().toISOString(),
          mtimeMs: Date.now(),
          sizeBytes: file.size,
          git: parsed.git,
          seed_count: parsed.seed_count ?? 0,
          trial_count: parsed.trial_count ?? 0,
          suites: parsed.suites || [],
          elapsed_s: parsed.elapsed_s ?? 0,
          alert_count: deriveSimAlerts(parsed).length,
          smell_count: (parsed.smells || []).length,
        },
        ...prev.filter((r) => r.file !== key),
      ]);
      if (activeFile && activeFile !== key) setBaselineFile(activeFile);
      setActiveFile(key);
    } catch (err) {
      setSimMsg(`Could not parse JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteSnapshot = async (fileName: string) => {
    if (fileName.startsWith('local:')) {
      setRuns((prev) => prev.filter((r) => r.file !== fileName));
      setSnapshots((prev) => {
        const next = { ...prev };
        delete next[fileName];
        return next;
      });
      if (baselineFile === fileName) setBaselineFile('');
      if (activeFile === fileName) setActiveFile('');
      return;
    }
    try {
      const resp = await fetch(`/api/simulations/${encodeURIComponent(fileName)}`, { method: 'DELETE' });
      if (resp.ok) {
        if (baselineFile === fileName) setBaselineFile('');
        if (activeFile === fileName) setActiveFile('');
        await loadRunsList(true);
      }
    } catch {
      // ignore network error
    }
  };

  const handleCopySetup = async () => {
    await copyPromptText(setupBundle.primaryPrompt);
    setCopiedPrompt(true);
    window.setTimeout(() => setCopiedPrompt(false), 1800);
  };

  const selectAlert = (a: SimAlert) => {
    if (!activeRun) return;
    setSelectedTarget({
      key: `${activeRun.label}::alert::${a.id}`,
      title: `Alert: ${a.area}`,
      subtitle: a.message,
      contextLine: `Run "${activeRun.label}" (${activeRun.git?.sha || 'local'})`,
    });
  };

  const selectEntity = (e: SimEntitySummary) => {
    if (!activeRun) return;
    setSelectedTarget({
      key: `${activeRun.label}::entity::${e.id}`,
      title: e.name,
      subtitle: `WR ${fmtPct(e.win_rate)} · Eff ${fmtNum(e.efficiency)} · Cost ${e.cost ?? '—'} · n=${e.samples ?? '—'}`,
      contextLine: `Run "${activeRun.label}"${baselineRun ? ` vs "${baselineRun.label}"` : ''}`,
    });
  };

  const selectScenario = (s: SimScenarioSummary) => {
    if (!activeRun) return;
    setSelectedTarget({
      key: `${activeRun.label}::scenario::${s.id}${s.strategy ? `::${s.strategy}` : ''}`,
      title: s.label,
      subtitle: `WR ${fmtPct(s.win_rate)} · Timeout ${fmtPct(s.timeout_rate)} · σ=${fmtNum(s.outcome_sd)} · ${s.difficulty || 'default'} / ${s.strategy || 'default'}`,
      contextLine: `Run "${activeRun.label}"`,
    });
  };

  const selectSmell = (sm: SimSmellRow) => {
    if (!activeRun) return;
    setSelectedTarget({
      key: `${activeRun.label}::smell::${sm.scenario_id}::seed_${sm.seed}`,
      title: `Smell [${sm.kind}] — ${sm.label || sm.scenario_id}`,
      subtitle: `Seed ${sm.seed} · ${sm.detail}`,
      contextLine: `Reproduce scenario "${sm.scenario_id}" with seed ${sm.seed} (run "${activeRun.label}")`,
    });
  };

  const currentReview = useMemo(() => {
    if (!selectedTarget) return null;
    return (
      ledgerApi.ledger.simulation_reviews?.[selectedTarget.key] || {
        status: 'unreviewed' as ReviewStatus,
        tags: [],
        note: '',
        updated_at: '',
      }
    );
  }, [ledgerApi.ledger.simulation_reviews, selectedTarget]);

  // Entities & diagnostics view prep (must stay above any early return to satisfy Rules of Hooks)
  const entities = activeRun?.entities || [];
  const entityGroups = useMemo(
    () => ['all', ...Array.from(new Set(entities.map((e) => e.group).filter((g): g is string => Boolean(g))))],
    [entities]
  );
  const filteredEntities = useMemo(
    () => entities.filter((e) => groupFilter === 'all' || e.group === groupFilter),
    [entities, groupFilter]
  );
  const baseEntityMap = useMemo(
    () => new Map((baselineRun?.entities || []).map((e) => [e.id, e])),
    [baselineRun]
  );

  const matrices = activeRun?.matrices || [];
  const activeMatrix =
    matrices.find((m) => m.id === selectedMatrixId) || matrices[0] || null;

  const smells = activeRun?.smells || [];
  const smellKinds = useMemo(
    () => ['all', ...Array.from(new Set(smells.map((s) => s.kind)))],
    [smells]
  );
  const filteredSmells = useMemo(
    () => smells.filter((s) => smellFilter === 'all' || s.kind === smellFilter),
    [smells, smellFilter]
  );

  const baseKpiMap = useMemo(
    () => new Map((baselineRun?.kpis || []).map((k) => [k.id, k])),
    [baselineRun]
  );

  if (loaded && runs.length === 0) {
    return (
      <LabEmptyState
        title="Monte Carlo & Simulation Lab — No Simulation Snapshots Yet"
        description="Drop headless Monte Carlo run snapshots into docs/simulations/*.json (or wire commands.simulate in studio.config.json) to inspect entity win rates, pairwise matchup heatmaps, before/after tuning diffs, and exact smell-test repro seeds — and feed outliers directly to your LLM."
        expectedPath={setupBundle.expectedPath}
        contractDoc={setupBundle.contractDocRel}
        wiringPrompt={setupBundle.primaryPrompt}
        promptActions={setupBundle.actions}
        onOpenTuning={() => onSelectTab('tuning')}
        onOpenSettings={() => onSelectTab('pipeline')}
      />
    );
  }

  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Simulation Runs ({runs.length})
          </span>
          <button
            type="button"
            className="ghost"
            style={{ fontSize: 11, padding: '2px 6px' }}
            onClick={() => void loadRunsList(true)}
          >
            Refresh
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {runs.map((r) => {
            const isActive = r.file === activeFile;
            const isBase = r.file === baselineFile && baselineFile !== activeFile;
            return (
              <div
                key={r.file}
                onClick={() => setActiveFile(r.file)}
                onContextMenu={(e) =>
                  ctxMenu.openMenu(
                    e,
                    [
                      {
                        id: 'set-active',
                        label: 'View as Active Run',
                        checked: isActive,
                        onSelect: () => setActiveFile(r.file),
                      },
                      {
                        id: 'set-baseline',
                        label: isBase ? 'Clear Baseline Comparison' : 'Set as Comparison Baseline',
                        checked: isBase,
                        disabled: isActive && !isBase,
                        onSelect: () => setBaselineFile(isBase ? '' : r.file),
                      },
                      {
                        id: 'copy-file',
                        label: 'Copy Snapshot Filename',
                        separatorBefore: true,
                        onSelect: () => void copyClipboardText(r.file),
                      },
                      {
                        id: 'delete-run',
                        label: 'Delete Snapshot',
                        confirmLabel: 'Click again to delete',
                        danger: true,
                        separatorBefore: true,
                        onSelect: () => handleDeleteSnapshot(r.file),
                      },
                    ],
                    r.label
                  )
                }
                style={{
                  padding: '8px 9px',
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border-subtle)'}`,
                  background: isActive ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <strong style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {r.label}
                  </strong>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {isBase && <span className="pill pill-re-review">Base</span>}
                    {r.alert_count > 0 && <span className="pill pill-edit">{r.alert_count}!</span>}
                  </div>
                </div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  {r.trial_count > 0 ? `${r.trial_count} trials · ` : ''}
                  {r.seed_count > 0 ? `${r.seed_count}s · ` : ''}
                  {r.git?.sha || 'local'}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Compare Baseline Selector */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
          Compare Baseline
        </label>
        <select value={baselineFile} onChange={(e) => setBaselineFile(e.target.value)} style={{ fontSize: 11.5 }}>
          <option value="">None (no diff)</option>
          {runs
            .filter((r) => r.file !== activeFile)
            .map((r) => (
              <option key={r.file} value={r.file}>
                {r.label} ({r.git?.sha || 'local'})
              </option>
            ))}
        </select>
      </div>

      {/* Optional One-Click Runner */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
          Run Headless Sim
        </div>
        {hasRunner ? (
          <>
            <input
              type="text"
              value={simLabel}
              onChange={(e) => setSimLabel(e.target.value)}
              placeholder="Run label (e.g. nerf_bow)"
              style={{ fontSize: 11.5 }}
            />
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="number"
                min={1}
                max={5000}
                value={simSeeds}
                onChange={(e) => setSimSeeds(Math.max(1, Number(e.target.value) || 1))}
                style={{ width: 72, fontSize: 11.5 }}
                title="Seeds per scenario"
              />
              <button
                type="button"
                className="primary"
                disabled={runningSim}
                onClick={() => void handleRunSim()}
                style={{ flex: 1, justifyContent: 'center', fontSize: 11.5 }}
              >
                {runningSim ? 'Running…' : '▶ Run Sim'}
              </button>
            </div>
            {simMsg && (
              <div style={{ fontSize: 11, color: simMsg.startsWith('Failed') ? 'var(--status-redo)' : 'var(--status-approved)' }}>
                {simMsg}
              </div>
            )}
          </>
        ) : (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            Add <code className="mono">commands.simulate</code> in <code className="mono">studio.config.json</code> for one-click runs, or load a local snapshot below.
          </div>
        )}

        <label
          style={{
            marginTop: 4,
            fontSize: 11,
            color: 'var(--text-secondary)',
            padding: '6px 8px',
            borderRadius: 'var(--radius-sm)',
            border: '1px dashed var(--border-strong)',
            textAlign: 'center',
            cursor: 'pointer',
          }}
        >
          Load local .json snapshot…
          <input
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleDropFile(f);
              e.target.value = '';
            }}
          />
        </label>
      </div>
    </div>
  );

  const centerPane = !activeRun ? (
    <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading simulation snapshot…</div>
  ) : (
    <div style={{ padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Header + Sub-View Tabs */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <strong style={{ fontSize: 15 }}>{activeRun.label}</strong>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
            {activeRun.trial_count ? `${activeRun.trial_count.toLocaleString()} trials · ` : ''}
            {activeRun.seed_count ? `${activeRun.seed_count} seeds · ` : ''}
            {activeRun.git?.sha ? `${activeRun.git.sha}${activeRun.git.dirty ? '*' : ''} · ` : ''}
            {activeRun.elapsed_s ? `${activeRun.elapsed_s.toFixed(1)}s wall · ` : ''}
            {activeRun.created_at ? new Date(activeRun.created_at).toLocaleString() : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(
            [
              ['overview', `Overview (${alerts.length})`],
              ['entities', `Entities & Matchups (${entities.length})`],
              ['scenarios', `Scenarios (${(activeRun.scenarios || []).length})`],
              ['diagnostics', `Diagnostics & Smells (${smells.length})`],
              ['compare', `Compare${baselineRun ? ' ✓' : ''}`],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              className={subView === id ? 'active' : ''}
              onClick={() => setSubView(id)}
              style={{ fontSize: 11.5 }}
            >
              {lbl}
            </button>
          ))}
          <button type="button" className="ghost" style={{ fontSize: 11.5 }} onClick={() => void handleCopySetup()}>
            {copiedPrompt ? 'Copied Setup Prompt!' : 'Setup Prompt'}
          </button>
        </div>
      </div>

      {/* OVERVIEW */}
      {subView === 'overview' && (
        <>
          {(activeRun.kpis || []).length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              {(activeRun.kpis || []).map((kpi) => {
                const prev = baseKpiMap.get(kpi.id);
                return (
                  <div
                    key={kpi.id}
                    style={{
                      padding: '10px 12px',
                      background: 'var(--bg-panel)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', fontWeight: 500 }}>
                      {kpi.label}
                    </div>
                    <div className="mono" style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>
                      {fmtKpiVal(kpi.value, kpi.unit)}
                      {prev && (
                        <DeltaBadge
                          delta={kpi.value - prev.value}
                          higherIsBetter={kpi.higher_is_better ?? true}
                          format={(d) =>
                            kpi.unit === '%' ? `${(d * 100).toFixed(1)}pp` : `${d.toFixed(1)}${kpi.unit || ''}`
                          }
                        />
                      )}
                    </div>
                    {kpi.sublabel && (
                      <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                        {kpi.sublabel}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Alerts */}
          <div
            style={{
              padding: 13,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 13 }}>Outlier & Balance Alerts</strong>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Click any alert to attach LLM feedback</span>
            </div>
            {alerts.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--status-approved)' }}>
                No major balance outliers or simulation smells flagged in this run.
              </div>
            ) : (
              alerts.map((a) => {
                const key = `${activeRun.label}::alert::${a.id}`;
                const isSel = selectedTarget?.key === key;
                return (
                  <div
                    key={a.id}
                    onClick={() => selectAlert(a)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-sm)',
                      background: isSel ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                      border: `1px solid ${isSel ? 'var(--accent)' : 'var(--border-subtle)'}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ fontSize: 12 }}>
                      <strong>{a.area}:</strong> {a.message}
                    </span>
                    <span
                      className={`pill ${
                        a.severity === 'high' ? 'pill-redo' : a.severity === 'med' ? 'pill-edit' : 'pill-re-review'
                      }`}
                    >
                      {a.severity}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {/* Tuning Snapshot Chips */}
          {activeRun.tuning_snapshot && Object.keys(activeRun.tuning_snapshot).length > 0 && (
            <div
              style={{
                padding: 13,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <strong style={{ fontSize: 13 }}>Tuned Parameters Snapshot</strong>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2, marginBottom: 8 }}>
                Captured at simulation time for exact before/after diffs.
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {Object.entries(activeRun.tuning_snapshot)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([k, v]) => {
                    const prevVal = baselineRun?.tuning_snapshot?.[k];
                    const changed = baselineRun && prevVal !== undefined && prevVal !== v;
                    return (
                      <span
                        key={k}
                        className="mono"
                        style={{
                          fontSize: 11,
                          padding: '3px 7px',
                          borderRadius: 5,
                          background: 'var(--bg-elevated)',
                          border: `1px solid ${changed ? 'var(--accent)' : 'var(--border-subtle)'}`,
                          color: changed ? 'var(--accent)' : 'var(--text-primary)',
                        }}
                      >
                        <span style={{ color: 'var(--text-muted)' }}>{k}:</span> {String(v)}
                        {changed && <span style={{ color: 'var(--text-muted)' }}> (was {String(prevVal)})</span>}
                      </span>
                    );
                  })}
              </div>
            </div>
          )}
        </>
      )}

      {/* ENTITIES & MATCHUPS */}
      {subView === 'entities' && (
        <>
          {entityGroups.length > 1 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {entityGroups.map((g) => (
                <button
                  key={g}
                  type="button"
                  className={groupFilter === g ? 'active' : ''}
                  onClick={() => setGroupFilter(g)}
                  style={{ fontSize: 11 }}
                >
                  {g === 'all' ? 'All Groups' : g}
                </button>
              ))}
            </div>
          )}

          {filteredEntities.some((e) => typeof e.win_rate === 'number' && typeof e.efficiency === 'number') && (
            <div
              style={{
                padding: 13,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <strong style={{ fontSize: 13 }}>Win Rate vs. Efficiency</strong>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>
                Top-right = overperforming for cost. Click any point to leave targeted LLM feedback.
              </div>
              <ScatterPlot
                points={filteredEntities
                  .filter((e) => typeof e.win_rate === 'number' && typeof e.efficiency === 'number')
                  .map((e) => ({
                    id: e.id,
                    x: e.efficiency!,
                    y: e.win_rate!,
                    label: e.name,
                    group: e.group || 'Default',
                    detail: `Cost: ${e.cost ?? '—'} · n=${e.samples ?? '—'}`,
                  }))}
                xLabel="Efficiency (Output / Cost)"
                yLabel="Win Rate (%)"
                yFormat={(v) => `${Math.round(v * 100)}%`}
                refY={0.5}
                refYLabel="50% balanced"
                quadrantLabels={{
                  topRight: '↑ Overperforming for cost',
                  bottomLeft: '↓ Underperforming',
                }}
                selectedId={
                  selectedTarget?.key.includes('::entity::')
                    ? selectedTarget.key.split('::entity::')[1]
                    : null
                }
                onSelect={(pt) => {
                  const found = filteredEntities.find((e) => e.id === pt.id);
                  if (found) selectEntity(found);
                }}
              />
            </div>
          )}

          {activeMatrix && (
            <div
              style={{
                padding: 13,
                background: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <strong style={{ fontSize: 13 }}>{activeMatrix.title}</strong>
                  {activeMatrix.description && (
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{activeMatrix.description}</div>
                  )}
                </div>
                {matrices.length > 1 && (
                  <select
                    value={activeMatrix.id}
                    onChange={(e) => setSelectedMatrixId(e.target.value)}
                    style={{ fontSize: 11 }}
                  >
                    {matrices.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <HeatmapGrid
                rows={activeMatrix.rows}
                cols={activeMatrix.cols}
                rowLabels={activeMatrix.labels}
                colLabels={activeMatrix.labels}
                rowAxisLabel="Row unit"
                colAxisLabel="Col opponent"
                legendLabels={['0% Row loses', '50% Even matchup', '100% Row wins']}
                cells={activeMatrix.cells}
                selectedCell={selectedCell}
                onSelectCell={(row, col, cell) => {
                  setSelectedCell({ row, col });
                  const rLbl = activeMatrix.labels?.[row] || row;
                  const cLbl = activeMatrix.labels?.[col] || col;
                  setSelectedTarget({
                    key: `${activeRun.label}::matrix::${activeMatrix.id}::${row}_vs_${col}`,
                    title: `${rLbl} vs ${cLbl}`,
                    subtitle: `Value ${(cell.value * 100).toFixed(1)}%${cell.samples ? ` (n=${cell.samples})` : ''}${cell.detail ? ` · ${cell.detail}` : ''}`,
                    contextLine: `Matrix "${activeMatrix.title}" in run "${activeRun.label}"`,
                  });
                }}
              />
            </div>
          )}

          <div
            style={{
              padding: 13,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
              Entity Performance Table
            </strong>
            <SortableTable
              rows={filteredEntities}
              rowKey={(e) => e.id}
              selectedKey={
                selectedTarget?.key.includes('::entity::')
                  ? selectedTarget.key.split('::entity::')[1]
                  : null
              }
              onRowClick={selectEntity}
              initialSort={{ key: 'win_rate', dir: 'desc' }}
              columns={[
                { key: 'name', label: 'Entity', align: 'left', render: (e) => <strong>{e.name}</strong> },
                { key: 'group', label: 'Group', align: 'left', render: (e) => e.group || '—' },
                { key: 'cost', label: 'Cost', render: (e) => (e.cost !== undefined ? String(e.cost) : '—') },
                {
                  key: 'win_rate',
                  label: 'Win Rate',
                  sortValue: (e) => e.win_rate ?? -1,
                  render: (e) => {
                    const prev = baseEntityMap.get(e.id);
                    return (
                      <span>
                        <strong style={{ color: wrPillColor(e.win_rate) }}>{fmtPct(e.win_rate)}</strong>
                        {prev?.win_rate !== undefined && e.win_rate !== undefined && (
                          <DeltaBadge delta={e.win_rate - prev.win_rate} />
                        )}
                      </span>
                    );
                  },
                },
                {
                  key: 'efficiency',
                  label: 'Efficiency',
                  sortValue: (e) => e.efficiency ?? -1,
                  render: (e) => {
                    const prev = baseEntityMap.get(e.id);
                    return (
                      <span>
                        {fmtNum(e.efficiency)}
                        {prev?.efficiency !== undefined && e.efficiency !== undefined && (
                          <DeltaBadge delta={e.efficiency - prev.efficiency} format={(d) => d.toFixed(2)} />
                        )}
                      </span>
                    );
                  },
                },
                { key: 'pick_rate', label: 'Pick %', render: (e) => fmtPct(e.pick_rate) },
                { key: 'survival', label: 'Survival', render: (e) => fmtPct(e.survival) },
                { key: 'samples', label: 'N', render: (e) => (e.samples !== undefined ? String(e.samples) : '—') },
              ]}
            />
          </div>
        </>
      )}

      {/* SCENARIOS & PACING */}
      {subView === 'scenarios' && (
        <>
          <div
            style={{
              padding: 13,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
              Scenarios & Encounters
            </strong>
            <SortableTable
              rows={activeRun.scenarios || []}
              rowKey={(s) => `${s.id}::${s.difficulty || ''}::${s.strategy || ''}`}
              onRowClick={selectScenario}
              initialSort={{ key: 'win_rate', dir: 'asc' }}
              columns={[
                { key: 'label', label: 'Scenario', align: 'left', render: (s) => <strong>{s.label}</strong> },
                { key: 'suite', label: 'Suite', align: 'left', render: (s) => s.suite || '—' },
                { key: 'difficulty', label: 'Diff', align: 'left', render: (s) => s.difficulty || '—' },
                { key: 'strategy', label: 'Strategy', align: 'left', render: (s) => s.strategy || '—' },
                {
                  key: 'win_rate',
                  label: 'Win Rate',
                  sortValue: (s) => s.win_rate ?? -1,
                  render: (s) => <strong style={{ color: wrPillColor(s.win_rate) }}>{fmtPct(s.win_rate)}</strong>,
                },
                { key: 'timeout_rate', label: 'Timeout %', render: (s) => fmtPct(s.timeout_rate) },
                { key: 'avg_duration', label: 'Avg Dur', render: (s) => fmtNum(s.avg_duration, 1) },
                { key: 'outcome_sd', label: 'Outcome σ', render: (s) => fmtNum(s.outcome_sd, 3) },
                { key: 'samples', label: 'N', render: (s) => (s.samples !== undefined ? String(s.samples) : '—') },
              ]}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
            {(activeRun.distributions || []).map((dist) => (
              <div
                key={dist.id}
                style={{
                  padding: 13,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <strong style={{ fontSize: 13, display: 'block', marginBottom: 6 }}>{dist.title}</strong>
                <HistogramChart
                  values={dist.values}
                  unit={dist.unit || ''}
                  xLabel={dist.unit ? `${dist.title} (${dist.unit})` : dist.title}
                  yLabel="Runs"
                />
              </div>
            ))}

            {(activeRun.drivers || []).map((drv) => (
              <div
                key={drv.id}
                style={{
                  padding: 13,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>{drv.title}</strong>
                <StackedDriverBar items={drv.items} />
              </div>
            ))}
          </div>
        </>
      )}

      {/* DIAGNOSTICS & SMELLS */}
      {subView === 'diagnostics' && (
        <>
          <div
            style={{
              padding: 13,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <strong style={{ fontSize: 13 }}>Seed Variance & Swinginess</strong>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2, marginBottom: 8 }}>
              High outcome σ highlights knife-edge encounters, swingy RNG, or brittle AI pathing.
            </div>
            <SortableTable
              rows={(activeRun.scenarios || []).filter((s) => typeof s.outcome_sd === 'number')}
              rowKey={(s) => `${s.id}::${s.difficulty || ''}::${s.strategy || ''}`}
              onRowClick={selectScenario}
              initialSort={{ key: 'outcome_sd', dir: 'desc' }}
              emptyText="No outcome_sd metrics recorded in scenarios."
              columns={[
                { key: 'label', label: 'Scenario', align: 'left', render: (s) => <strong>{s.label}</strong> },
                { key: 'strategy', label: 'Strategy', align: 'left', render: (s) => s.strategy || '—' },
                { key: 'win_rate', label: 'Win Rate', render: (s) => fmtPct(s.win_rate) },
                {
                  key: 'outcome_sd',
                  label: 'Outcome σ',
                  render: (s) => <strong>{fmtNum(s.outcome_sd, 3)}</strong>,
                },
                { key: 'timeout_rate', label: 'Timeout %', render: (s) => fmtPct(s.timeout_rate) },
              ]}
            />
          </div>

          <div
            style={{
              padding: 13,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <div>
                <strong style={{ fontSize: 13 }}>Smell-Test Repro Queue ({filteredSmells.length})</strong>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Exact scenario + seed to reproduce stuck AI, timeouts, 0-damage entities, or softlocks.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {smellKinds.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={smellFilter === k ? 'active' : ''}
                    onClick={() => setSmellFilter(k)}
                    style={{ fontSize: 11 }}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
            <SortableTable
              rows={filteredSmells}
              rowKey={(sm, idx) => `${sm.scenario_id}::${sm.seed}::${idx}`}
              onRowClick={selectSmell}
              initialSort={{ key: 'kind', dir: 'asc' }}
              emptyText="No simulation smells recorded in this run."
              columns={[
                {
                  key: 'kind',
                  label: 'Kind',
                  align: 'left',
                  render: (sm) => <span className="pill pill-redo">{sm.kind}</span>,
                },
                {
                  key: 'scenario_id',
                  label: 'Scenario',
                  align: 'left',
                  render: (sm) => <strong>{sm.label || sm.scenario_id}</strong>,
                },
                { key: 'seed', label: 'Seed', render: (sm) => <code>{String(sm.seed)}</code> },
                { key: 'duration', label: 'Dur', render: (sm) => fmtNum(sm.duration, 1) },
                { key: 'detail', label: 'Detail', align: 'left' },
              ]}
            />
          </div>
        </>
      )}

      {/* COMPARE RUNS */}
      {subView === 'compare' && (
        !baselineRun || !runDiff ? (
          <div
            style={{
              padding: 24,
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text-secondary)',
              fontSize: 12.5,
            }}
          >
            Select a <strong>Compare Baseline</strong> run in the left sidebar to diff tuned parameters and inspect ranked win-rate movers.
          </div>
        ) : (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
              <div
                style={{
                  padding: 13,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
                  Tuning Parameter Diff ({runDiff.tuningDiff.length})
                </strong>
                <SortableTable
                  rows={runDiff.tuningDiff}
                  rowKey={(r) => r.key}
                  emptyText="No tuning_snapshot changes between runs."
                  columns={[
                    { key: 'key', label: 'Parameter', align: 'left', render: (r) => <code className="mono">{r.key}</code> },
                    { key: 'before', label: 'Baseline', render: (r) => String(r.before ?? '—') },
                    {
                      key: 'after',
                      label: 'Active',
                      render: (r) => <strong style={{ color: 'var(--accent)' }}>{String(r.after ?? '—')}</strong>,
                    },
                  ]}
                />
              </div>

              <div
                style={{
                  padding: 13,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
                  Entity Stat Diff ({runDiff.entityStatDiff.length})
                </strong>
                <SortableTable
                  rows={runDiff.entityStatDiff}
                  rowKey={(r) => `${r.entity}::${r.field}`}
                  emptyText="No entities_snapshot changes between runs."
                  columns={[
                    { key: 'entity', label: 'Entity', align: 'left', render: (r) => <strong>{r.entity}</strong> },
                    { key: 'field', label: 'Field', align: 'left', render: (r) => <code className="mono">{r.field}</code> },
                    { key: 'before', label: 'Baseline', render: (r) => String(r.before ?? '—') },
                    {
                      key: 'after',
                      label: 'Active',
                      render: (r) => <strong style={{ color: 'var(--accent)' }}>{String(r.after ?? '—')}</strong>,
                    },
                  ]}
                />
              </div>
            </div>

            {runDiff.entityMovers.length > 0 && (
              <div
                style={{
                  padding: 13,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
                  Biggest Entity Movers
                </strong>
                <SortableTable
                  rows={runDiff.entityMovers}
                  rowKey={(r) => r.id}
                  onRowClick={(r) => {
                    const ent = entities.find((e) => e.id === r.id);
                    if (ent) selectEntity(ent);
                  }}
                  initialSort={{ key: 'wrDelta', dir: 'desc' }}
                  columns={[
                    { key: 'name', label: 'Entity', align: 'left', render: (r) => <strong>{r.name}</strong> },
                    { key: 'group', label: 'Group', align: 'left' },
                    { key: 'wrBefore', label: 'Baseline WR', render: (r) => fmtPct(r.wrBefore) },
                    { key: 'wrAfter', label: 'Active WR', render: (r) => fmtPct(r.wrAfter) },
                    {
                      key: 'wrDelta',
                      label: 'WR Δ',
                      sortValue: (r) => Math.abs(r.wrDelta || 0),
                      render: (r) => <DeltaBadge delta={r.wrDelta} />,
                    },
                    {
                      key: 'effDelta',
                      label: 'Eff Δ',
                      render: (r) => <DeltaBadge delta={r.effDelta} format={(d) => d.toFixed(2)} />,
                    },
                  ]}
                />
              </div>
            )}

            {runDiff.scenarioMovers.length > 0 && (
              <div
                style={{
                  padding: 13,
                  background: 'var(--bg-panel)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <strong style={{ fontSize: 13, display: 'block', marginBottom: 8 }}>
                  Biggest Scenario Movers
                </strong>
                <SortableTable
                  rows={runDiff.scenarioMovers}
                  rowKey={(r) => r.key}
                  initialSort={{ key: 'wrDelta', dir: 'desc' }}
                  columns={[
                    { key: 'label', label: 'Scenario', align: 'left', render: (r) => <strong>{r.label}</strong> },
                    { key: 'difficulty', label: 'Diff', align: 'left' },
                    { key: 'strategy', label: 'Strategy', align: 'left' },
                    { key: 'wrBefore', label: 'Baseline WR', render: (r) => fmtPct(r.wrBefore) },
                    { key: 'wrAfter', label: 'Active WR', render: (r) => fmtPct(r.wrAfter) },
                    {
                      key: 'wrDelta',
                      label: 'WR Δ',
                      sortValue: (r) => Math.abs(r.wrDelta || 0),
                      render: (r) => <DeltaBadge delta={r.wrDelta} />,
                    },
                    {
                      key: 'timeoutDelta',
                      label: 'Timeout Δ',
                      render: (r) => <DeltaBadge delta={r.timeoutDelta} higherIsBetter={false} />,
                    },
                  ]}
                />
              </div>
            )}
          </>
        )
      )}
    </div>
  );

  const rightPane = selectedTarget && currentReview ? (
    <VerdictPanel
      title={selectedTarget.title}
      subtitle={selectedTarget.subtitle}
      modality="simulation"
      showTargetTier={false}
      status={currentReview.status}
      tags={currentReview.tags}
      note={currentReview.note}
      replies={currentReview.replies}
      onDeleteReply={(rep) =>
        void ledgerApi.deleteInboxItemReply(
          {
            uid: `simulation_reviews:${selectedTarget.key}`,
            bucket: currentReview.status === 're-review' ? 're-verify' : 'agent',
            section: 'simulation_reviews',
            tabId: 'simulations',
            sectionLabel: 'Simulations',
            key: selectedTarget.key,
            title: selectedTarget.key,
            status: currentReview.status,
            note: currentReview.note || '',
            tags: currentReview.tags || [],
          },
          rep.id
        )
      }
      onChange={(patch) =>
        void ledgerApi.setSimulationVerdict({
          key: selectedTarget.key,
          ...patch,
        })
      }
      extra={
        selectedTarget.contextLine ? (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4 }}>
            {selectedTarget.contextLine}
          </div>
        ) : null
      }
    />
  ) : (
    <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.5 }}>
      Click any <strong>alert</strong>, <strong>entity</strong>, <strong>heatmap cell</strong>,{' '}
      <strong>scenario</strong>, or <strong>smell-test seed</strong> to attach targeted balance feedback for your LLM.
    </div>
  );

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
