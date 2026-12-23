import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextMenu, copyClipboardText, useContextMenu } from '../design/ContextMenu.tsx';
import {
  DeltaBadge,
  HistogramChart,
  ScatterPlot,
  SortableTable,
} from '../design/DataCharts.tsx';
import { Disclosure } from '../design/Disclosure.tsx';
import { MiseMascot } from '../design/MiseMascot.tsx';
import { SplitInspector } from '../design/SplitInspector.tsx';
import { subscribeSse } from '../design/sseHub.ts';
import { VerdictPanel } from '../design/VerdictPanel.tsx';
import { buildLabSetupBundle, copyPromptText } from '../shared/labSetupPrompts.ts';
import {
  computeCorrelations,
  computePerfSummary,
  computePhaseBreakdown,
  computeZoneBreakdown,
  derivePerfAlerts,
  diffPerfRuns,
  downsampleTimelineFrames,
  extractWorstHitches,
  phaseColor,
  type TimelineBar,
} from '../shared/perfAnalysis.ts';
import type {
  AssetBudgetItem,
  AssetBudgetReport,
  LivePerfBrief,
  LivePerfStatus,
  PerfAlert,
  PerfCounterMetric,
  PerfFrameSample,
  PerfHitchSample,
  PerfPhaseSummary,
  PerfRunSnapshot,
  PerfRunSummary,
  PerfZoneSummary,
  ProcessPerfSample,
  ReviewStatus,
} from '../shared/types.ts';
import type { StudioTabContext } from './registry.ts';

type SubView = 'overview' | 'live' | 'budgets' | 'compare';
type TimelineMode = 'status' | 'phases';

interface SelectedPerfTarget {
  key: string;
  kind: 'frame' | 'phase' | 'zone' | 'alert' | 'asset' | 'run';
  title: string;
  subtitle: string;
  details: Array<{ label: string; value: string }>;
  phases?: Record<string, number>;
  warnings?: string[];
  assetKey?: string;
}

function fmtMs(v: number | undefined | null): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(1)} ms` : '—';
}

function fmtFps(v: number | undefined | null): string {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? `${Math.round(v)} fps` : '—';
}

function fmtBytes(bytes: number | undefined | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function budgetColor(ms: number, budgetMs: number, hitchMs: number): string {
  if (ms >= hitchMs) return 'var(--status-redo)';
  if (ms > budgetMs) return 'var(--status-edit)';
  return 'var(--status-approved)';
}

function severityColor(sev: 'critical' | 'warn' | 'info' | 'ok'): string {
  if (sev === 'critical') return 'var(--status-redo)';
  if (sev === 'warn') return 'var(--status-edit)';
  if (sev === 'ok') return 'var(--status-approved)';
  return 'var(--text-secondary)';
}

const FrameTimelineChart: React.FC<{
  frames: PerfFrameSample[];
  budgetMs: number;
  hitchMs: number;
  mode: TimelineMode;
  phaseColors: Map<string, string>;
  phaseOrder: string[];
  selectedFrameIndex: number | null;
  onSelectBar?: (bar: TimelineBar) => void;
  height?: number;
}> = ({
  frames,
  budgetMs,
  hitchMs,
  mode,
  phaseColors,
  phaseOrder,
  selectedFrameIndex,
  onSelectBar,
  height = 190,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const bars = useMemo(() => downsampleTimelineFrames(frames, 320), [frames]);

  const maxMs = useMemo(() => {
    const peak = bars.reduce((m, b) => Math.max(m, b.frame_ms), 0);
    return Math.max(hitchMs * 1.15, budgetMs * 1.6, peak * 1.08, 20);
  }, [bars, budgetMs, hitchMs]);

  if (bars.length === 0) {
    return (
      <div style={{ padding: 20, color: 'var(--text-muted)', fontSize: 12 }}>
        No per-frame samples recorded in this snapshot.
      </div>
    );
  }

  const width = 760;
  const padL = 42;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const barStep = plotW / bars.length;
  const barW = Math.max(1.2, barStep - (bars.length > 160 ? 0.3 : 1));
  const yOf = (ms: number) => padT + plotH - Math.min(1, Math.max(0, ms / maxMs)) * plotH;

  const hovered = hoveredIdx !== null ? bars[hoveredIdx] || null : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div
        style={{
          background: 'var(--bg-input)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-sm)',
          padding: 6,
        }}
      >
        <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height, display: 'block' }}>
          {/* Y-axis grid ticks */}
          {[0, maxMs * 0.5, maxMs].map((v, i) => {
            const y = yOf(v);
            return (
              <g key={i}>
                <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="var(--chart-grid)" />
                <text
                  x={padL - 5}
                  y={y + 3}
                  textAnchor="end"
                  fill="var(--text-tertiary)"
                  fontSize={9.5}
                  fontFamily="var(--font-mono)"
                >
                  {v.toFixed(0)}ms
                </text>
              </g>
            );
          })}

          {/* Frame bars */}
          {bars.map((bar, i) => {
            const x = padL + i * barStep;
            const isSel = selectedFrameIndex === bar.frameIndex;
            const isHov = hoveredIdx === i;

            if (mode === 'phases' && bar.phases && Object.keys(bar.phases).length > 0) {
              let cursorMs = 0;
              const segs: React.ReactNode[] = [];
              for (const pName of phaseOrder) {
                const val = bar.phases[pName];
                if (!val || val <= 0) continue;
                const yTop = yOf(cursorMs + val);
                const yBot = yOf(cursorMs);
                segs.push(
                  <rect
                    key={pName}
                    x={x}
                    y={yTop}
                    width={barW}
                    height={Math.max(0.8, yBot - yTop)}
                    fill={phaseColors.get(pName) || 'var(--text-secondary)'}
                    fillOpacity={isSel || isHov ? 1 : 0.82}
                  />
                );
                cursorMs += val;
              }
              if (bar.frame_ms > cursorMs + 0.1) {
                const yTop = yOf(bar.frame_ms);
                const yBot = yOf(cursorMs);
                segs.push(
                  <rect
                    key="_unattributed"
                    x={x}
                    y={yTop}
                    width={barW}
                    height={Math.max(0.8, yBot - yTop)}
                    fill="#475467"
                    fillOpacity={0.55}
                  />
                );
              }
              return (
                <g
                  key={i}
                  style={{ cursor: onSelectBar ? 'pointer' : 'default' }}
                  onMouseEnter={() => setHoveredIdx(i)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  onClick={() => onSelectBar?.(bar)}
                >
                  {segs}
                  {(isSel || isHov) && (
                    <rect
                      x={x - 0.5}
                      y={padT}
                      width={barW + 1}
                      height={plotH}
                      fill="none"
                      stroke={isSel ? 'var(--accent)' : 'var(--chart-hover)'}
                      strokeWidth={isSel ? 1.5 : 1}
                    />
                  )}
                </g>
              );
            }

            const yTop = yOf(bar.frame_ms);
            const h = Math.max(1.5, padT + plotH - yTop);
            const isHitch = bar.frame_ms >= hitchMs;
            const fill = isHitch
              ? 'var(--status-redo)'
              : bar.frame_ms > budgetMs
                ? 'var(--status-edit)'
                : 'var(--status-approved)';
            return (
              <g
                key={i}
                style={{ cursor: onSelectBar ? 'pointer' : 'default' }}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={() => onSelectBar?.(bar)}
              >
                <rect
                  x={x}
                  y={yTop}
                  width={barW}
                  height={h}
                  fill={fill}
                  fillOpacity={isSel || isHov ? 1 : 0.84}
                />
                {isHitch && (
                  <polygon
                    points={`${x + barW / 2},${Math.max(padT + 1, yTop - 6)} ${x + barW / 2 + 2.6},${Math.max(padT + 3.5, yTop - 3.4)} ${x + barW / 2},${Math.max(padT + 6, yTop - 0.8)} ${x + barW / 2 - 2.6},${Math.max(padT + 3.5, yTop - 3.4)}`}
                    fill="var(--status-redo)"
                  />
                )}
                {(isSel || isHov) && (
                  <rect
                    x={x - 0.5}
                    y={padT}
                    width={barW + 1}
                    height={plotH}
                    fill="none"
                    stroke={isSel ? 'var(--accent)' : 'var(--chart-hover)'}
                    strokeWidth={isSel ? 1.5 : 1}
                  />
                )}
              </g>
            );
          })}

          {/* Budget line */}
          <line
            x1={padL}
            y1={yOf(budgetMs)}
            x2={width - padR}
            y2={yOf(budgetMs)}
            stroke="var(--status-approved)"
            strokeWidth={1.1}
            strokeDasharray="4 3"
          />
          <text
            x={width - padR - 3}
            y={Math.max(padT + 10, yOf(budgetMs) - 3)}
            textAnchor="end"
            fill="var(--status-approved)"
            fontSize={10}
            fontFamily="var(--font-mono)"
          >
            Budget {budgetMs.toFixed(1)}ms
          </text>

          {/* Hitch line */}
          {hitchMs < maxMs && (
            <>
              <line
                x1={padL}
                y1={yOf(hitchMs)}
                x2={width - padR}
                y2={yOf(hitchMs)}
                stroke="var(--status-redo)"
                strokeWidth={1.1}
                strokeDasharray="3 3"
              />
              <text
                x={width - padR - 3}
                y={Math.max(padT + 10, yOf(hitchMs) - 3)}
                textAnchor="end"
                fill="var(--status-redo)"
                fontSize={10}
                fontFamily="var(--font-mono)"
              >
                Hitch {hitchMs.toFixed(0)}ms
              </text>
            </>
          )}

          {/* X-axis endpoints */}
          <text x={padL} y={height - 5} fill="var(--text-muted)" fontSize={10} fontFamily="var(--font-mono)">
            {(bars[0].t_ms / 1000).toFixed(1)}s
          </text>
          <text
            x={width - padR}
            y={height - 5}
            textAnchor="end"
            fill="var(--text-muted)"
            fontSize={10}
            fontFamily="var(--font-mono)"
          >
            {(bars[bars.length - 1].t_ms / 1000).toFixed(1)}s ({frames.length} frames)
          </text>
        </svg>
      </div>

      {/* Hover readout bar */}
      <div
        className="mono"
        style={{
          fontSize: 11,
          color: 'var(--text-secondary)',
          minHeight: 16,
          display: 'flex',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        {hovered ? (
          <>
            <span>
              Frame #{hovered.frameIndex} @ {(hovered.t_ms / 1000).toFixed(2)}s —{' '}
              <strong style={{ color: budgetColor(hovered.frame_ms, budgetMs, hitchMs) }}>
                {hovered.frame_ms.toFixed(2)} ms
              </strong>
              {hovered.sample.room_id || hovered.sample.scene
                ? ` · ${hovered.sample.room_id || hovered.sample.scene}`
                : ''}
            </span>
            <span>
              {hovered.sample.entities !== undefined ? `ent:${hovered.sample.entities} ` : ''}
              {hovered.sample.draw_calls !== undefined ? `dc:${hovered.sample.draw_calls} ` : ''}
              {hovered.sample.particles !== undefined ? `ptcl:${hovered.sample.particles} ` : ''}
              {hovered.sample.mem_mb !== undefined ? `mem:${hovered.sample.mem_mb.toFixed(1)}MB` : ''}
            </span>
          </>
        ) : (
          <span style={{ color: 'var(--text-muted)' }}>
            Click any bar on the timeline to inspect its phase breakdown and flag spikes.
          </span>
        )}
      </div>
    </div>
  );
};

const ProcessSparkline: React.FC<{ samples: ProcessPerfSample[]; isEditorManaged?: boolean }> = ({
  samples,
  isEditorManaged = false,
}) => {
  const valid = samples.filter((s) => typeof s.rss_mb === 'number' && s.rss_mb !== null);
  if (valid.length < 2) {
    return (
      <div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 11.5 }}>
        {isEditorManaged ? (
          'Play Mode runs inside your engine editor — frame timings, phases & draw calls stream above via MiseBridge.cs.'
        ) : (
          <>
            Waiting for process samples… Click <strong>▶ Play</strong> in the top bar to monitor live RSS &amp; CPU.
          </>
        )}
      </div>
    );
  }
  const width = 420;
  const height = 84;
  const padL = 44;
  const padR = 8;
  const padT = 8;
  const padB = 16;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const vals = valid.map((s) => s.rss_mb as number);
  const minV = Math.max(0, Math.min(...vals) * 0.9);
  const maxV = Math.max(minV + 5, Math.max(...vals) * 1.1);
  const pts = vals
    .map((v, idx) => {
      const x = padL + (idx / Math.max(1, vals.length - 1)) * plotW;
      const y = padT + plotH - ((v - minV) / (maxV - minV)) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height, display: 'block' }}>
      <line x1={padL} y1={padT} x2={width - padR} y2={padT} stroke="var(--chart-grid)" />
      <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} stroke="var(--chart-grid)" />
      <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth={1.8} />
      <text x={padL - 4} y={padT + 8} textAnchor="end" fill="var(--text-tertiary)" fontSize={9.5} fontFamily="var(--font-mono)">
        {maxV.toFixed(0)}MB
      </text>
      <text x={padL - 4} y={padT + plotH} textAnchor="end" fill="var(--text-tertiary)" fontSize={9.5} fontFamily="var(--font-mono)">
        {minV.toFixed(0)}MB
      </text>
    </svg>
  );
};

export const PerformanceTab: React.FC<StudioTabContext> = ({
  config,
  ledgerApi,
  toolRoot,
  runAction,
  onSelectTab,
}) => {
  const [runs, setRuns] = useState<PerfRunSummary[]>([]);
  const [hasRunner, setHasRunner] = useState(false);
  const [liveBrief, setLiveBrief] = useState<LivePerfBrief | null>(null);
  const [liveStatus, setLiveStatus] = useState<LivePerfStatus | null>(null);
  const [budgets, setBudgets] = useState<AssetBudgetReport | null>(null);
  const [budgetsLoading, setBudgetsLoading] = useState(false);
  const [procHistory, setProcHistory] = useState<ProcessPerfSample[]>([]);
  const [loaded, setLoaded] = useState(false);

  const [activeFile, setActiveFile] = useState('');
  const [baselineFile, setBaselineFile] = useState('');
  const [snapshots, setSnapshots] = useState<Record<string, PerfRunSnapshot>>({});
  const [subView, setSubViewState] = useState<SubView>('overview');
  const userPickedSubViewRef = useRef(false);
  const setSubView = useCallback((next: SubView) => {
    userPickedSubViewRef.current = true;
    setSubViewState(next);
  }, []);
  const [targetFpsOverride, setTargetFpsOverride] = useState<number | undefined>(undefined);
  const [timelineMode, setTimelineMode] = useState<TimelineMode>('phases');
  const [selectedFrameIndex, setSelectedFrameIndex] = useState<number | null>(null);
  const [selectedMetric, setSelectedMetric] = useState<PerfCounterMetric>('entities');
  const [budgetModality, setBudgetModality] = useState<'all' | 'visual' | 'audio' | 'model'>('all');
  const [budgetFlaggedOnly, setBudgetFlaggedOnly] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState<SelectedPerfTarget | null>(null);

  // Inline benchmark & live save controls
  const [benchLabel, setBenchLabel] = useState('benchmark');
  const [benchDuration, setBenchDuration] = useState(10);
  const [runningBench, setRunningBench] = useState(false);
  const [benchMsg, setBenchMsg] = useState('');
  const [liveSaveLabel, setLiveSaveLabel] = useState('playtest_perf');
  const [liveMsg, setLiveMsg] = useState('');
  const [copiedActionId, setCopiedActionId] = useState<string | null>(null);

  const ctxMenu = useContextMenu();

  const setupBundle = useMemo(
    () => buildLabSetupBundle('performance', config, toolRoot),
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
    if (!file) return;
    if (!force && snapshotsRef.current[file]) return;
    try {
      const resp = await fetch(`/api/perf/${encodeURIComponent(file)}`);
      if (!resp.ok || !mountedRef.current) return;
      const json = (await resp.json()) as { file: string; snapshot: PerfRunSnapshot };
      if (!mountedRef.current) return;
      setSnapshots((prev) => ({ ...prev, [file]: json.snapshot }));
    } catch {
      // ignore offline/aborted fetch
    }
  }, []);

  const loadPerfOverview = useCallback(async (forceRefreshSnapshots = false) => {
    try {
      const resp = await fetch('/api/perf');
      if (!resp.ok || !mountedRef.current) return;
      const json = (await resp.json()) as {
        runs?: PerfRunSummary[];
        hasRunner?: boolean;
        live?: LivePerfBrief;
      };
      if (!mountedRef.current) return;
      const list = json.runs || [];
      setRuns(list);
      setHasRunner(Boolean(json.hasRunner));
      if (json.live) setLiveBrief(json.live);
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
      // Smart first-run landing: when no snapshots exist yet and no live frames are buffered,
      // open zero-setup Asset Budgets so users immediately see actionable data.
      if (!userPickedSubViewRef.current) {
        if (list.length === 0 && (json.live?.frame_count || 0) === 0) {
          setSubViewState('budgets');
        } else if (list.length === 0 && (json.live?.frame_count || 0) > 0) {
          setSubViewState('live');
        }
      }
    } catch {
      // ignore offline sidecar
    } finally {
      if (mountedRef.current) setLoaded(true);
    }
  }, []);

  const loadLiveStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/perf/live');
      if (!resp.ok || !mountedRef.current) return;
      const json = (await resp.json()) as LivePerfStatus;
      if (!mountedRef.current) return;
      setLiveStatus(json);
      setLiveBrief({
        frame_count: json.frame_count,
        last_ingest_at: json.last_ingest_at,
        engine: json.engine,
        scene: json.scene,
        target_fps: json.target_fps,
        avg_ms: json.summary?.avg_ms ?? 0,
        p95_ms: json.summary?.p95_ms ?? 0,
        hitch_count: json.summary?.hitch_count ?? 0,
      });
    } catch {
      // ignore transient errors
    }
  }, []);

  const loadBudgets = useCallback(async () => {
    setBudgetsLoading(true);
    try {
      const resp = await fetch('/api/perf/budgets');
      if (!resp.ok || !mountedRef.current) return;
      const json = (await resp.json()) as AssetBudgetReport;
      if (!mountedRef.current) return;
      setBudgets(json);
    } catch {
      // ignore transient errors
    } finally {
      if (mountedRef.current) setBudgetsLoading(false);
    }
  }, []);

  const pollProcess = useCallback(async () => {
    try {
      const resp = await fetch('/api/perf/process');
      if (!resp.ok || !mountedRef.current) return;
      const sample = (await resp.json()) as ProcessPerfSample;
      if (!mountedRef.current) return;
      setProcHistory((prev) => [...prev.slice(-59), sample]);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadPerfOverview();
    void loadBudgets();
    void loadLiveStatus();
    void pollProcess();
  }, [loadPerfOverview, loadBudgets, loadLiveStatus, pollProcess]);

  // SSE subscription for file changes and live telemetry batches
  useEffect(() => {
    return subscribeSse('/api/perf/events', (ev) => {
      try {
        const msg = JSON.parse(ev.data) as { type?: string };
        if (msg.type === 'live') {
          void loadLiveStatus();
        } else if (msg.type === 'changed' || msg.type === 'deleted' || msg.type === 'project-switched') {
          void loadPerfOverview(true);
          if (msg.type === 'project-switched') {
            void loadBudgets();
            void loadLiveStatus();
            setProcHistory([]);
          }
        }
      } catch {
        void loadPerfOverview(true);
      }
    });
  }, [loadPerfOverview, loadLiveStatus, loadBudgets]);

  // Refresh managed game process status promptly when game logs report start/exit
  useEffect(() => {
    return subscribeSse('/api/game/logs/events', () => {
      void pollProcess();
    });
  }, [pollProcess]);

  // Poll managed game process RSS/CPU only while tab is mounted (faster on Live view)
  useEffect(() => {
    const intervalMs = subView === 'live' ? 1500 : 4000;
    const id = window.setInterval(() => {
      void pollProcess();
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [pollProcess, subView]);

  useEffect(() => {
    if (activeFile) void fetchSnapshot(activeFile);
  }, [activeFile, fetchSnapshot]);

  useEffect(() => {
    if (baselineFile && baselineFile !== activeFile) void fetchSnapshot(baselineFile);
  }, [baselineFile, activeFile, fetchSnapshot]);

  // Derived analytics (hoisted unconditionally above any conditional JSX)
  const activeRun = activeFile ? snapshots[activeFile] || null : null;
  const baselineRun =
    baselineFile && baselineFile !== activeFile ? snapshots[baselineFile] || null : null;

  const activeSummary = useMemo(
    () => (activeRun ? computePerfSummary(activeRun, targetFpsOverride) : null),
    [activeRun, targetFpsOverride]
  );
  const activePhases = useMemo(
    () => (activeRun ? computePhaseBreakdown(activeRun, targetFpsOverride) : []),
    [activeRun, targetFpsOverride]
  );
  const activeZones = useMemo(
    () => (activeRun ? computeZoneBreakdown(activeRun, targetFpsOverride) : []),
    [activeRun, targetFpsOverride]
  );
  const activeHitches = useMemo(
    () => (activeRun ? extractWorstHitches(activeRun, 30, targetFpsOverride) : []),
    [activeRun, targetFpsOverride]
  );
  const activeCorrelations = useMemo(
    () => (activeRun ? computeCorrelations(activeRun) : []),
    [activeRun]
  );
  const activeAlerts = useMemo(
    () => (activeRun ? derivePerfAlerts(activeRun, targetFpsOverride) : []),
    [activeRun, targetFpsOverride]
  );
  const perfDiff = useMemo(
    () => (activeRun && baselineRun ? diffPerfRuns(activeRun, baselineRun, targetFpsOverride) : null),
    [activeRun, baselineRun, targetFpsOverride]
  );

  const phaseOrder = useMemo(() => activePhases.map((p) => p.name), [activePhases]);
  const phaseColorMap = useMemo(() => {
    const map = new Map<string, string>();
    activePhases.forEach((p, idx) => map.set(p.name, phaseColor(idx)));
    return map;
  }, [activePhases]);

  const livePhaseOrder = useMemo(
    () => (liveStatus?.phases || []).map((p) => p.name),
    [liveStatus]
  );
  const livePhaseColorMap = useMemo(() => {
    const map = new Map<string, string>();
    (liveStatus?.phases || []).forEach((p, idx) => map.set(p.name, phaseColor(idx)));
    return map;
  }, [liveStatus]);

  // Keep selected correlation metric valid for current snapshot
  useEffect(() => {
    if (activeCorrelations.length > 0 && !activeCorrelations.some((c) => c.metric === selectedMetric)) {
      setSelectedMetric(activeCorrelations[0].metric);
    }
  }, [activeCorrelations, selectedMetric]);

  const scatterPoints = useMemo(() => {
    if (!activeRun?.frames) return [];
    const frames = activeRun.frames;
    const step = frames.length > 400 ? Math.ceil(frames.length / 400) : 1;
    const pts: Array<{
      id: string;
      x: number;
      y: number;
      label: string;
      group?: string;
      detail?: string;
    }> = [];
    for (let i = 0; i < frames.length; i += step) {
      const f = frames[i];
      const x = f[selectedMetric];
      if (typeof x !== 'number' || !Number.isFinite(x)) continue;
      pts.push({
        id: String(i),
        x,
        y: f.frame_ms,
        label: `Frame #${i}`,
        group: f.room_id || f.scene || 'Run',
        detail: `${f.frame_ms.toFixed(1)} ms @ ${selectedMetric}=${x}`,
      });
    }
    return pts;
  }, [activeRun, selectedMetric]);

  const filteredBudgetItems = useMemo(() => {
    const all = budgets?.items || [];
    return all.filter((it) => {
      if (budgetModality !== 'all' && it.modality !== budgetModality) return false;
      if (budgetFlaggedOnly && it.severity === 'ok') return false;
      return true;
    });
  }, [budgets, budgetModality, budgetFlaggedOnly]);

  const selectedReview = useMemo(() => {
    if (!selectedTarget) return null;
    return (
      ledgerApi.ledger.perf_reviews?.[selectedTarget.key] || {
        status: 'unreviewed' as ReviewStatus,
        tags: [],
        note: '',
        updated_at: '',
      }
    );
  }, [ledgerApi.ledger.perf_reviews, selectedTarget]);

  const latestProc = procHistory[procHistory.length - 1] || null;

  // Selection helpers
  const selectFrameSample = useCallback(
    (frameIndex: number, f: PerfFrameSample) => {
      const runLbl = activeRun?.label || 'run';
      setSelectedFrameIndex(frameIndex);
      const details: Array<{ label: string; value: string }> = [
        { label: 'Frame', value: `#${frameIndex} @ ${(f.t_ms / 1000).toFixed(2)}s` },
        { label: 'Total Time', value: `${f.frame_ms.toFixed(2)} ms (${f.frame_ms > 0 ? Math.round(1000 / f.frame_ms) : 0} fps)` },
      ];
      if (f.room_id || f.scene) details.push({ label: 'Location', value: f.room_id || f.scene || '' });
      if (f.entities !== undefined) details.push({ label: 'Entities', value: String(f.entities) });
      if (f.draw_calls !== undefined) details.push({ label: 'Draw Calls', value: String(f.draw_calls) });
      if (f.particles !== undefined) details.push({ label: 'Particles', value: String(f.particles) });
      if (f.triangles !== undefined) details.push({ label: 'Triangles', value: f.triangles.toLocaleString() });
      if (f.mem_mb !== undefined) details.push({ label: 'Memory', value: `${f.mem_mb.toFixed(1)} MB` });
      if (f.events?.length) details.push({ label: 'Events', value: f.events.join(', ') });

      setSelectedTarget({
        key: `${runLbl}::frame::${frameIndex}`,
        kind: 'frame',
        title: `Frame #${frameIndex} (${f.frame_ms.toFixed(1)} ms)`,
        subtitle: f.room_id || f.scene ? `Location: ${f.room_id || f.scene}` : `Run: ${runLbl}`,
        details,
        phases: f.phases,
      });
    },
    [activeRun]
  );

  const selectPhase = useCallback(
    (ph: PerfPhaseSummary) => {
      const runLbl = activeRun?.label || 'run';
      setSelectedTarget({
        key: `${runLbl}::phase::${ph.name}`,
        kind: 'phase',
        title: `Phase: ${ph.name}`,
        subtitle: `${ph.pct_of_frame}% of avg frame time (${ph.samples} samples)`,
        details: [
          { label: 'Average', value: fmtMs(ph.avg_ms) },
          { label: 'P95', value: fmtMs(ph.p95_ms) },
          { label: 'Spike Avg', value: fmtMs(ph.spike_avg_ms) },
          { label: 'Max', value: fmtMs(ph.max_ms) },
          { label: 'Frame Share', value: `${ph.pct_of_frame}%` },
        ],
      });
    },
    [activeRun]
  );

  const selectZone = useCallback(
    (z: PerfZoneSummary) => {
      const runLbl = activeRun?.label || 'run';
      setSelectedTarget({
        key: `${runLbl}::zone::${z.id}`,
        kind: 'zone',
        title: `Zone: ${z.id}`,
        subtitle: `${z.frames} frames · ${z.hitches} hitches`,
        details: [
          { label: 'Avg Frame', value: fmtMs(z.avg_ms) },
          { label: 'P95 Frame', value: fmtMs(z.p95_ms) },
          { label: 'Max Frame', value: fmtMs(z.max_ms) },
          { label: 'Hitches', value: String(z.hitches) },
          ...(z.top_phase ? [{ label: 'Dominant Phase', value: z.top_phase }] : []),
        ],
      });
    },
    [activeRun]
  );

  const selectAlert = useCallback((al: PerfAlert) => {
    setSelectedTarget({
      key: al.targetKey,
      kind: 'alert',
      title: al.title,
      subtitle: `${al.severity.toUpperCase()} · ${al.kind}`,
      details: [{ label: 'Diagnosis', value: al.detail }],
    });
  }, []);

  const selectBudgetItem = useCallback((item: AssetBudgetItem) => {
    const details: Array<{ label: string; value: string }> = [
      { label: 'Modality', value: `${item.modality} (.${item.ext})` },
      { label: 'Disk Size', value: fmtBytes(item.disk_bytes) },
    ];
    if (item.width && item.height) {
      details.push({
        label: 'Dimensions',
        value: `${item.width}×${item.height}${item.is_pot ? ' (PoT)' : ' (NPOT)'}`,
      });
    }
    if (item.vram_bytes) details.push({ label: 'Est. VRAM (RGBA+mips)', value: fmtBytes(item.vram_bytes) });
    if (item.mesh_count !== undefined) details.push({ label: 'Meshes', value: String(item.mesh_count) });
    if (item.triangle_count !== undefined)
      details.push({ label: 'Est. Triangles', value: item.triangle_count.toLocaleString() });
    if (item.embedded_images !== undefined)
      details.push({ label: 'Embedded Textures', value: String(item.embedded_images) });

    setSelectedTarget({
      key: `budget::${item.key}`,
      kind: 'asset',
      title: item.rel,
      subtitle: item.severity === 'ok' ? 'Within budget' : `${item.severity.toUpperCase()} budget flag`,
      details,
      warnings: item.warnings,
      assetKey: item.key,
    });
  }, []);

  // Actions
  const handleRunBenchmark = async () => {
    setRunningBench(true);
    setBenchMsg('');
    try {
      const res = await runAction('benchmark', {
        label: benchLabel || 'benchmark',
        durationS: benchDuration,
      });
      if (res.ok) {
        setBenchMsg(`Finished in ${(res.durationMs / 1000).toFixed(1)}s`);
        await loadPerfOverview(true);
      } else {
        setBenchMsg(`Failed (exit ${res.exitCode})`);
      }
    } finally {
      setRunningBench(false);
    }
  };

  const handleSaveLive = async () => {
    setLiveMsg('');
    try {
      const resp = await fetch('/api/perf/live/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: liveSaveLabel || 'live_capture' }),
      });
      const data = (await resp.json()) as { ok?: boolean; file?: string; error?: string };
      if (!resp.ok || !data.ok) {
        setLiveMsg(data.error || 'Could not save snapshot');
      } else {
        setLiveMsg(`Saved docs/perf/${data.file}`);
        await loadPerfOverview(true);
        if (data.file) setActiveFile(data.file);
      }
    } catch (err) {
      setLiveMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClearLive = async () => {
    await fetch('/api/perf/live/clear', { method: 'POST' });
    await loadLiveStatus();
    setLiveMsg('Cleared live buffer');
  };

  const handleDeleteSnapshot = async (fileName: string) => {
    try {
      const resp = await fetch(`/api/perf/${encodeURIComponent(fileName)}`, { method: 'DELETE' });
      if (resp.ok) {
        if (baselineFile === fileName) setBaselineFile('');
        if (activeFile === fileName) setActiveFile('');
        await loadPerfOverview(true);
      }
    } catch {
      // ignore
    }
  };

  const handleCopySetupAction = async (id: string, prompt: string) => {
    await copyPromptText(prompt);
    setCopiedActionId(id);
    window.setTimeout(() => setCopiedActionId((cur) => (cur === id ? null : cur)), 1800);
  };

  const quickFlagTarget = useCallback(
    async (key: string, status: ReviewStatus, tags: string[], note: string) => {
      await ledgerApi.setPerfVerdict({ key, status, tags, note });
    },
    [ledgerApi]
  );

  // =========================================================================
  // Left Sidebar (Live status strip + Benchmark + Recorded Runs — no duplicate nav)
  // =========================================================================
  const leftPane = (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 12, height: '100%', overflowY: 'auto' }}>
      {/* Compact Live Stream Strip */}
      <div
        style={{
          padding: '8px 10px',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: 99,
              flexShrink: 0,
              background:
                (liveBrief?.frame_count || 0) > 0
                  ? 'var(--status-approved)'
                  : latestProc?.running
                    ? 'var(--accent)'
                    : 'var(--text-muted)',
            }}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11.5, fontWeight: 600 }}>Live Stream</div>
            <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {(liveBrief?.frame_count || 0) > 0
                ? `${liveBrief!.frame_count}f · P95 ${liveBrief!.p95_ms}ms`
                : latestProc?.running
                  ? 'Process running'
                  : 'Idle'}
            </div>
          </div>
        </div>
        <button
          type="button"
          className={subView === 'live' ? 'active' : 'ghost'}
          style={{ fontSize: 10.5, padding: '2px 7px', flexShrink: 0 }}
          onClick={() => setSubView('live')}
        >
          Open →
        </button>
      </div>

      {/* Benchmark Runner (when configured) */}
      {hasRunner && (
        <div
          style={{
            padding: 9,
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>Run Benchmark</div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={benchLabel}
              onChange={(e) => setBenchLabel(e.target.value)}
              placeholder="label"
              style={{ flex: 1, minWidth: 0, fontSize: 11.5 }}
            />
            <input
              type="number"
              min={1}
              max={300}
              value={benchDuration}
              onChange={(e) => setBenchDuration(Number(e.target.value) || 10)}
              title="Duration (seconds)"
              style={{ width: 54, fontSize: 11.5 }}
            />
          </div>
          <button
            className="primary"
            disabled={runningBench}
            onClick={() => void handleRunBenchmark()}
            style={{ fontSize: 11.5, padding: '5px 8px' }}
          >
            {runningBench ? 'Running Benchmark…' : '▶ Run Benchmark'}
          </button>
          {benchMsg && <div className="mono" style={{ fontSize: 10.5, color: 'var(--status-approved)' }}>{benchMsg}</div>}
        </div>
      )}

      {/* Recorded Runs List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="section-heading">
            Recorded Runs ({runs.length})
          </span>
          {runs.length > 0 && (
            <button
              className="ghost"
              style={{ fontSize: 10.5, padding: '1px 5px' }}
              onClick={() => void loadPerfOverview(true)}
            >
              Refresh
            </button>
          )}
        </div>

        {runs.length === 0 ? (
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45, padding: '4px 2px' }}>
            No recorded runs in <span className="mono">docs/perf/</span> yet. Stream frames in <strong>Live Playtest</strong> and click <strong>Save Snapshot</strong>, or inspect zero-setup <strong>Asset Budgets</strong>.
          </div>
        ) : (
          runs.map((r) => {
            const isActive = r.file === activeFile;
            const isBase = r.file === baselineFile;
            const budgetMs = 1000 / (r.target_fps || 60);
            const hitchMs = Math.max(25, budgetMs * 1.5);
            const healthLabel =
              r.hitch_count > 0
                ? `${r.hitch_count} hitch${r.hitch_count === 1 ? '' : 'es'}`
                : r.p95_ms > budgetMs
                  ? 'Over budget'
                  : 'Smooth';
            const healthColor =
              r.hitch_count > 0
                ? 'var(--status-redo)'
                : r.p95_ms > budgetMs
                  ? 'var(--status-edit)'
                  : 'var(--status-approved)';
            return (
              <div
                key={r.file}
                onClick={() => {
                  setActiveFile(r.file);
                  if (subView === 'budgets' || subView === 'live') setSubView('overview');
                }}
                onContextMenu={(e) =>
                  ctxMenu.openMenu(
                    e,
                    [
                      {
                        id: 'set-active',
                        label: 'View as Active Run',
                        checked: isActive,
                        onSelect: () => {
                          setActiveFile(r.file);
                          if (subView === 'budgets' || subView === 'live') setSubView('overview');
                        },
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
                  background: isActive ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                  border: `1px solid ${isActive ? 'var(--accent-border)' : 'var(--border-subtle)'}`,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <strong style={{ fontSize: 12, color: isActive ? 'var(--accent-text)' : 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {r.label}
                  </strong>
                  <span
                    className="mono"
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      color: healthColor,
                      flexShrink: 0,
                    }}
                  >
                    {healthLabel}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span>{r.frame_count}f</span>
                  <span>·</span>
                  <span style={{ color: budgetColor(r.p95_ms, budgetMs, hitchMs) }}>P95 {r.p95_ms.toFixed(1)}ms</span>
                  {isBase && <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>[Baseline]</span>}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  // =========================================================================
  // Center Main Stage (Unified 4-mode navigation)
  // =========================================================================
  const flaggedBudgetCount = budgets ? budgets.totals.critical_count + budgets.totals.warn_count : 0;
  const subTabs: Array<{ id: SubView; label: string; badge?: string }> = [
    { id: 'overview', label: 'Frame Runs', badge: runs.length > 0 ? String(runs.length) : undefined },
    { id: 'live', label: 'Live Playtest', badge: (liveBrief?.frame_count || 0) > 0 ? 'LIVE' : undefined },
    {
      id: 'budgets',
      label: 'Asset Budgets',
      badge: flaggedBudgetCount > 0 ? `${flaggedBudgetCount} flagged` : undefined,
    },
    { id: 'compare', label: 'Compare', badge: perfDiff ? 'Δ' : undefined },
  ];

  const renderSetupBanner = () => (
    <div
      style={{
        padding: 18,
        borderRadius: 'var(--radius-md)',
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border-subtle)',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div>
        <strong style={{ fontSize: 14 }}>No Recorded Frame Runs Yet</strong>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4, lineHeight: 1.5 }}>
          <strong>Asset Budgets</strong> already works with zero setup. To record frame-time timelines and hitch spikes, enter play mode with your telemetry probe wired (e.g.{' '}
          <span className="mono">{config.engine === 'unity' ? 'MiseBridge.cs' : config.engine === 'godot' ? 'mise_bridge.gd' : '/api/perf/ingest'}</span>), then click <strong>Save Snapshot</strong> in <strong>Live Playtest</strong>.
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {setupBundle.actions.map((act) => (
          <button
            key={act.id}
            className={act.primary ? 'primary' : ''}
            onClick={() => void handleCopySetupAction(act.id, act.prompt)}
          >
            {copiedActionId === act.id ? '✓ Copied Prompt' : act.label}
          </button>
        ))}
        <button className="ghost" onClick={() => setSubView('live')}>
          Open Live Playtest →
        </button>
        <button className="ghost" onClick={() => setSubView('budgets')}>
          Open Asset Budgets →
        </button>
      </div>
    </div>
  );

  const centerPane = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Unified Top Mode Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '8px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {subTabs.map((t) => (
            <button
              key={t.id}
              data-testid={`perf-subtab-${t.id}`}
              className={subView === t.id ? 'active' : 'ghost'}
              onClick={() => setSubView(t.id)}
              style={{ fontSize: 12, padding: '5px 10px', display: 'flex', alignItems: 'center', gap: 6 }}
            >
              <span>{t.label}</span>
              {t.badge && (
                <span
                  className="mono"
                  style={{
                    fontSize: 10,
                    padding: '1px 5px',
                    borderRadius: 99,
                    background:
                      t.badge === 'LIVE' ? 'var(--status-approved-soft)' : 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    color: t.badge === 'LIVE' ? 'var(--status-approved)' : 'var(--text-secondary)',
                  }}
                >
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* ================= FRAME RUNS (UNIFIED OVERVIEW + DEEP DIVE) ================= */}
        {subView === 'overview' && (
          <>
            {!loaded ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Loading performance snapshots…</div>
            ) : !activeRun || !activeSummary ? (
              renderSetupBanner()
            ) : (
              <>
                {/* Plain-English Health Verdict Banner */}
                {(() => {
                  const isSmooth = activeSummary.hitch_count === 0 && activeSummary.p95_ms <= activeSummary.budget_ms;
                  const topSpikePhase = activePhases
                    .slice()
                    .sort((a, b) => b.spike_avg_ms - a.spike_avg_ms)[0];
                  const worstHitch = activeHitches[0];
                  return (
                    <div
                      data-testid="perf-verdict-banner"
                      style={{
                        padding: '12px 14px',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                        borderLeft: `3px solid ${isSmooth ? 'var(--status-approved)' : activeSummary.hitch_count > 0 ? 'var(--status-redo)' : 'var(--status-edit)'}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                        <MiseMascot
                          mood={isSmooth ? 'approve' : activeSummary.hitch_count > 0 ? 'alarm' : 'inspect'}
                          size={32}
                          title="Mise summarizing frame-time health"
                        />
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                            {isSmooth
                              ? `Smooth at ${activeSummary.target_fps} FPS — ${activeRun.label}`
                              : activeSummary.hitch_count > 0
                                ? `Stuttering above ${activeSummary.target_fps} FPS budget — ${activeRun.label}`
                                : `Slightly over ${activeSummary.target_fps} FPS budget — ${activeRun.label}`}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2, lineHeight: 1.45 }}>
                            {isSmooth
                              ? `95% of frames finish under ${activeSummary.p95_ms.toFixed(1)} ms (${activeSummary.budget_ms} ms budget), 0 hitches across ${activeSummary.frame_count} frames.`
                              : `${activeSummary.hitch_count} hitch frame${activeSummary.hitch_count === 1 ? '' : 's'} ≥ ${activeSummary.hitch_threshold_ms} ms (worst ${activeSummary.max_ms.toFixed(1)} ms).${topSpikePhase ? ` Biggest spike driver: ${topSpikePhase.name} (${topSpikePhase.spike_avg_ms.toFixed(1)} ms avg during spikes).` : ''} Click any bar or row below to inspect and flag for your agent.`}
                          </div>
                        </div>
                      </div>
                      {worstHitch && (
                        <button
                          type="button"
                          className="primary"
                          style={{ fontSize: 11.5, flexShrink: 0 }}
                          onClick={() => {
                            const raw = activeRun.frames?.[worstHitch.index];
                            if (raw) selectFrameSample(worstHitch.index, raw);
                          }}
                        >
                          Inspect Worst Hitch →
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* 4 Plain-English KPI Cards */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: 8 }}>
                  {[
                    {
                      label: 'Typical Frame (Avg)',
                      value: fmtMs(activeSummary.avg_ms),
                      sub: `~${Math.round(activeSummary.avg_fps)} fps · budget ${activeSummary.budget_ms} ms`,
                      color: budgetColor(activeSummary.avg_ms, activeSummary.budget_ms, activeSummary.hitch_threshold_ms),
                      delta: perfDiff?.deltas.avg_ms,
                    },
                    {
                      label: 'Slowest 5% (P95)',
                      value: fmtMs(activeSummary.p95_ms),
                      sub:
                        activeSummary.p95_ms <= activeSummary.budget_ms
                          ? 'Within target frame budget'
                          : `+${(activeSummary.p95_ms - activeSummary.budget_ms).toFixed(1)} ms over budget`,
                      color: budgetColor(activeSummary.p95_ms, activeSummary.budget_ms, activeSummary.hitch_threshold_ms),
                      delta: perfDiff?.deltas.p95_ms,
                    },
                    {
                      label: 'Visible Stutters (Hitches)',
                      value: String(activeSummary.hitch_count),
                      sub: `Frames ≥ ${activeSummary.hitch_threshold_ms} ms · worst ${activeSummary.max_ms.toFixed(1)} ms`,
                      color:
                        activeSummary.hitch_count === 0
                          ? 'var(--status-approved)'
                          : activeSummary.hitch_rate >= 0.05
                            ? 'var(--status-redo)'
                            : 'var(--status-edit)',
                      delta: perfDiff?.deltas.hitch_count,
                      unit: '',
                    },
                    {
                      label: '1% Low Smoothness',
                      value: fmtFps(activeSummary.one_pct_low_fps),
                      sub: `Target ≥ ${Math.round(activeSummary.target_fps * 0.9)} fps`,
                      color:
                        activeSummary.one_pct_low_fps < activeSummary.target_fps * 0.7
                          ? 'var(--status-redo)'
                          : activeSummary.one_pct_low_fps < activeSummary.target_fps * 0.9
                            ? 'var(--status-edit)'
                            : 'var(--status-approved)',
                      delta: perfDiff?.deltas.one_pct_low_fps,
                      higherIsBetter: true,
                      unit: ' fps',
                    },
                  ].map((k) => (
                    <div
                      key={k.label}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-tertiary)' }}>
                        {k.label}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'baseline', marginTop: 3 }}>
                        <span className="mono" style={{ fontSize: 16, fontWeight: 700, color: k.color }}>
                          {k.value}
                        </span>
                        {typeof k.delta === 'number' && (
                          <DeltaBadge
                            delta={k.delta}
                            higherIsBetter={k.higherIsBetter ?? false}
                            format={(v) => `${v.toFixed(k.unit === '' ? 0 : 1)}${k.unit ?? 'ms'}`}
                          />
                        )}
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        {k.sub}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Interactive Frame-Time Timeline (with inline Target FPS & Mode controls) */}
                <div
                  style={{
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <strong style={{ fontSize: 12.5 }}>Frame-Time Timeline</strong>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 8 }}>
                        {timelineMode === 'status'
                          ? 'Green = smooth · Gold = over budget · Red = hitch · Click any bar to inspect'
                          : 'Stacked by system phase · Click any bar to inspect'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Target:</span>
                        {[30, 60, 120].map((fps) => {
                          const effective = targetFpsOverride ?? activeRun.target_fps ?? 60;
                          return (
                            <button
                              key={fps}
                              className={effective === fps ? 'active' : 'ghost'}
                              style={{ fontSize: 10.5, padding: '2px 6px' }}
                              onClick={() => setTargetFpsOverride(fps)}
                            >
                              {fps}fps
                            </button>
                          );
                        })}
                      </div>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          className={timelineMode === 'status' ? 'active' : 'ghost'}
                          style={{ fontSize: 10.5, padding: '2px 7px' }}
                          onClick={() => setTimelineMode('status')}
                        >
                          Budget Health
                        </button>
                        <button
                          className={timelineMode === 'phases' ? 'active' : 'ghost'}
                          style={{ fontSize: 10.5, padding: '2px 7px' }}
                          onClick={() => setTimelineMode('phases')}
                        >
                          By Phase
                        </button>
                      </div>
                    </div>
                  </div>
                  {timelineMode === 'phases' && activePhases.length > 0 && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {activePhases.slice(0, 8).map((p) => (
                        <span key={p.name} className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 4 }}>
                          <span style={{ width: 8, height: 8, borderRadius: 2, background: phaseColorMap.get(p.name) }} />
                          {p.name}
                        </span>
                      ))}
                    </div>
                  )}
                  <FrameTimelineChart
                    frames={activeRun.frames || []}
                    budgetMs={activeSummary.budget_ms}
                    hitchMs={activeSummary.hitch_threshold_ms}
                    mode={timelineMode}
                    phaseColors={phaseColorMap}
                    phaseOrder={phaseOrder}
                    selectedFrameIndex={selectedFrameIndex}
                    onSelectBar={(bar) => selectFrameSample(bar.frameIndex, bar.sample)}
                  />
                </div>

                {/* Automated Perf Alerts (when present) */}
                {activeAlerts.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="section-heading">
                      Detected Bottlenecks &amp; Alerts ({activeAlerts.length})
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 8 }}>
                      {activeAlerts.map((al) => (
                        <div
                          key={al.id}
                          onClick={() => selectAlert(al)}
                          onContextMenu={(e) =>
                            ctxMenu.openMenu(
                              e,
                              [
                                {
                                  id: 'flag-alert',
                                  label: 'Flag for Optimization (Edit)',
                                  onSelect: () =>
                                    quickFlagTarget(al.targetKey, 'edit', ['cpu-spike'], `${al.title} — ${al.detail}`),
                                },
                                {
                                  id: 'copy-alert',
                                  label: 'Copy Diagnostic Summary',
                                  onSelect: () => void copyClipboardText(`${al.title}\n${al.detail}`),
                                },
                              ],
                              al.title
                            )
                          }
                          style={{
                            padding: '8px 10px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--bg-elevated)',
                            border: `1px solid ${selectedTarget?.key === al.targetKey ? 'var(--accent)' : 'var(--border-subtle)'}`,
                            borderLeft: `3px solid ${severityColor(al.severity)}`,
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>{al.title}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>{al.detail}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Phase Breakdown Table */}
                {activePhases.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span className="section-heading">
                      System / Phase Attribution (Where Time Goes)
                    </span>
                    <SortableTable<PerfPhaseSummary>
                      rows={activePhases}
                      rowKey={(r) => r.name}
                      initialSort={{ key: 'avg_ms', dir: 'desc' }}
                      selectedKey={selectedTarget?.kind === 'phase' ? selectedTarget.title.replace(/^Phase:\s*/, '') : null}
                      onRowClick={(ph) => selectPhase(ph)}
                      columns={[
                        {
                          key: 'name',
                          label: 'Phase / System',
                          render: (r) => (
                            <span
                              onContextMenu={(e) =>
                                ctxMenu.openMenu(
                                  e,
                                  [
                                    {
                                      id: 'flag-phase',
                                      label: 'Flag Phase for Optimization',
                                      onSelect: () =>
                                        quickFlagTarget(
                                          `${activeRun.label}::phase::${r.name}`,
                                          'edit',
                                          ['cpu-spike'],
                                          `Phase "${r.name}" avg ${r.avg_ms}ms (P95 ${r.p95_ms}ms, spike avg ${r.spike_avg_ms}ms, ${r.pct_of_frame}% of frame).`
                                        ),
                                    },
                                    {
                                      id: 'approve-phase',
                                      label: 'Mark Approved',
                                      onSelect: () =>
                                        quickFlagTarget(`${activeRun.label}::phase::${r.name}`, 'approved', [], ''),
                                    },
                                    {
                                      id: 'copy-phase',
                                      label: 'Copy Phase Stats',
                                      separatorBefore: true,
                                      onSelect: () =>
                                        void copyClipboardText(
                                          `Phase "${r.name}": avg ${r.avg_ms}ms, P95 ${r.p95_ms}ms, spike avg ${r.spike_avg_ms}ms, max ${r.max_ms}ms (${r.pct_of_frame}%)`
                                        ),
                                    },
                                  ],
                                  `Phase: ${r.name}`
                                )
                              }
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}
                            >
                              <span style={{ width: 8, height: 8, borderRadius: 2, background: phaseColorMap.get(r.name) || 'var(--text-secondary)' }} />
                              {r.name}
                            </span>
                          ),
                        },
                        { key: 'avg_ms', label: 'Avg', align: 'right', render: (r) => <span className="mono">{r.avg_ms.toFixed(2)} ms</span> },
                        { key: 'p95_ms', label: 'P95', align: 'right', render: (r) => <span className="mono">{r.p95_ms.toFixed(2)} ms</span> },
                        {
                          key: 'spike_avg_ms',
                          label: 'Spike Avg',
                          align: 'right',
                          render: (r) => {
                            const hot = r.avg_ms > 0.2 && r.spike_avg_ms / r.avg_ms >= 2.2;
                            return (
                              <span className="mono" style={{ color: hot ? 'var(--status-redo)' : 'var(--text-primary)', fontWeight: hot ? 700 : 400 }}>
                                {r.spike_avg_ms.toFixed(2)} ms
                              </span>
                            );
                          },
                        },
                        { key: 'max_ms', label: 'Max', align: 'right', render: (r) => <span className="mono">{r.max_ms.toFixed(2)} ms</span> },
                        { key: 'pct_of_frame', label: 'Share', align: 'right', render: (r) => <span className="mono">{r.pct_of_frame.toFixed(1)}%</span> },
                      ]}
                    />
                  </div>
                )}

                {/* Worst Hitches Queue */}
                {activeHitches.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span className="section-heading">
                      Worst Hitch Frames (Top {activeHitches.length})
                    </span>
                    <SortableTable<PerfHitchSample>
                      rows={activeHitches}
                      rowKey={(h) => String(h.index)}
                      initialSort={{ key: 'frame_ms', dir: 'desc' }}
                      maxHeight={240}
                      selectedKey={selectedFrameIndex !== null ? String(selectedFrameIndex) : null}
                      onRowClick={(h) => {
                        const raw = activeRun.frames?.[h.index];
                        if (raw) selectFrameSample(h.index, raw);
                      }}
                      columns={[
                        {
                          key: 'index',
                          label: 'Frame',
                          render: (h) => (
                            <span
                              className="mono"
                              onContextMenu={(e) =>
                                ctxMenu.openMenu(
                                  e,
                                  [
                                    {
                                      id: 'flag-hitch',
                                      label: 'Flag Hitch for Optimization',
                                      onSelect: () =>
                                        quickFlagTarget(
                                          `${activeRun.label}::frame::${h.index}`,
                                          'edit',
                                          ['cpu-spike'],
                                          `Frame #${h.index} spiked to ${h.frame_ms}ms${h.top_phase ? ` (${h.top_phase}: ${h.top_phase_ms}ms)` : ''}${h.room_id || h.scene ? ` in ${h.room_id || h.scene}` : ''}.`
                                        ),
                                    },
                                    {
                                      id: 'copy-hitch',
                                      label: 'Copy Hitch Summary',
                                      onSelect: () =>
                                        void copyClipboardText(
                                          `Hitch Frame #${h.index} @ ${(h.t_ms / 1000).toFixed(2)}s: ${h.frame_ms}ms${h.top_phase ? ` | top phase ${h.top_phase} (${h.top_phase_ms}ms)` : ''}${h.room_id || h.scene ? ` | zone ${h.room_id || h.scene}` : ''}`
                                        ),
                                    },
                                  ],
                                  `Frame #${h.index}`
                                )
                              }
                            >
                              #{h.index} ({(h.t_ms / 1000).toFixed(2)}s)
                            </span>
                          ),
                        },
                        {
                          key: 'frame_ms',
                          label: 'Frame ms',
                          align: 'right',
                          render: (h) => (
                            <span className="mono" style={{ color: 'var(--status-redo)', fontWeight: 700 }}>
                              {h.frame_ms.toFixed(1)} ms
                            </span>
                          ),
                        },
                        {
                          key: 'top_phase',
                          label: 'Dominant Phase',
                          render: (h) =>
                            h.top_phase ? (
                              <span className="mono">
                                {h.top_phase} ({h.top_phase_ms?.toFixed(1)}ms)
                              </span>
                            ) : (
                              '—'
                            ),
                        },
                        { key: 'room_id', label: 'Zone / Scene', render: (h) => h.room_id || h.scene || '—' },
                        {
                          key: 'events',
                          label: 'Events / Counters',
                          render: (h) => (
                            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                              {[
                                h.events?.join(', '),
                                h.entities !== undefined ? `ent:${h.entities}` : '',
                                h.draw_calls !== undefined ? `dc:${h.draw_calls}` : '',
                                h.particles !== undefined ? `ptcl:${h.particles}` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ') || '—'}
                            </span>
                          ),
                        },
                      ]}
                    />
                  </div>
                )}
                {/* Collapsible Deep Dive: Zones, Correlations & Frame Distribution */}
                <Disclosure
                  title={`Deep Dive: Zones (${activeZones.length}), Correlations (${activeCorrelations.length}) & Frame-Time Distribution`}
                  defaultOpen={false}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 6 }}>
                    {/* Zones / Rooms Breakdown */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span className="section-heading">
                        Performance by Zone / Scene ({activeZones.length})
                      </span>
                      {activeZones.length === 0 ? (
                        <div style={{ padding: 12, borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)', fontSize: 12, color: 'var(--text-muted)' }}>
                          No <span className="mono">room_id</span> or <span className="mono">scene</span> tags in this snapshot. Attach a scene or zone label per frame to pinpoint spatial hotspots.
                        </div>
                      ) : (
                        <SortableTable<PerfZoneSummary>
                          rows={activeZones}
                          rowKey={(z) => z.id}
                          initialSort={{ key: 'p95_ms', dir: 'desc' }}
                          selectedKey={selectedTarget?.kind === 'zone' ? selectedTarget.title.replace(/^Zone:\s*/, '') : null}
                          onRowClick={(z) => selectZone(z)}
                          columns={[
                            {
                              key: 'id',
                              label: 'Zone / Room',
                              render: (z) => (
                                <span
                                  style={{ fontWeight: 600 }}
                                  onContextMenu={(e) =>
                                    ctxMenu.openMenu(
                                      e,
                                      [
                                        {
                                          id: 'flag-zone',
                                          label: 'Flag Zone for Optimization',
                                          onSelect: () =>
                                            quickFlagTarget(
                                              `${activeRun.label}::zone::${z.id}`,
                                              'edit',
                                              ['gpu-bound'],
                                              `Zone "${z.id}" P95 ${z.p95_ms}ms, max ${z.max_ms}ms, ${z.hitches} hitches${z.top_phase ? ` (top phase: ${z.top_phase})` : ''}.`
                                            ),
                                        },
                                        {
                                          id: 'copy-zone',
                                          label: 'Copy Zone Stats',
                                          onSelect: () =>
                                            void copyClipboardText(
                                              `Zone "${z.id}": avg ${z.avg_ms}ms, P95 ${z.p95_ms}ms, max ${z.max_ms}ms, ${z.hitches} hitches`
                                            ),
                                        },
                                      ],
                                      `Zone: ${z.id}`
                                    )
                                  }
                                >
                                  {z.id}
                                </span>
                              ),
                            },
                            { key: 'frames', label: 'Frames', align: 'right', render: (z) => <span className="mono">{z.frames}</span> },
                            { key: 'avg_ms', label: 'Avg', align: 'right', render: (z) => <span className="mono">{z.avg_ms.toFixed(1)} ms</span> },
                            {
                              key: 'p95_ms',
                              label: 'P95',
                              align: 'right',
                              render: (z) => (
                                <span className="mono" style={{ fontWeight: 600, color: budgetColor(z.p95_ms, activeSummary.budget_ms, activeSummary.hitch_threshold_ms) }}>
                                  {z.p95_ms.toFixed(1)} ms
                                </span>
                              ),
                            },
                            { key: 'max_ms', label: 'Max', align: 'right', render: (z) => <span className="mono">{z.max_ms.toFixed(1)} ms</span> },
                            { key: 'hitches', label: 'Hitches', align: 'right', render: (z) => <span className="mono">{z.hitches}</span> },
                            { key: 'top_phase', label: 'Top Phase', render: (z) => <span className="mono">{z.top_phase || '—'}</span> },
                          ]}
                        />
                      )}
                    </div>

                    {/* Counter Correlations + Scatter */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <span className="section-heading">
                        Counter Scaling &amp; Correlations
                      </span>
                      {activeCorrelations.length === 0 ? (
                        <div style={{ padding: 12, borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)', fontSize: 12, color: 'var(--text-muted)' }}>
                          Include varying per-frame counters (<span className="mono">entities</span>, <span className="mono">draw_calls</span>, <span className="mono">particles</span>, <span className="mono">mem_mb</span>) to plot scaling correlations.
                        </div>
                      ) : (
                        <>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            {activeCorrelations.map((c) => {
                              const isSel = c.metric === selectedMetric;
                              const strong = Math.abs(c.r) >= 0.7;
                              return (
                                <button
                                  key={c.metric}
                                  className={isSel ? 'active' : ''}
                                  onClick={() => setSelectedMetric(c.metric)}
                                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px' }}
                                >
                                  <span style={{ fontSize: 12 }}>{c.label}</span>
                                  <span
                                    className="mono"
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 700,
                                      color: strong ? 'var(--status-redo)' : 'var(--text-secondary)',
                                    }}
                                  >
                                    r = {c.r.toFixed(2)}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                          <ScatterPlot
                            points={scatterPoints}
                            title={`Frame Time vs. ${activeCorrelations.find((c) => c.metric === selectedMetric)?.label || selectedMetric}`}
                            subtitle="Dots above the budget line represent hitch frames. Strong upward slope indicates this metric drives frame cost."
                            xLabel={activeCorrelations.find((c) => c.metric === selectedMetric)?.label || selectedMetric}
                            yLabel="Frame Time (ms)"
                            refY={activeSummary.budget_ms}
                            refYLabel={`${activeSummary.budget_ms.toFixed(1)}ms budget`}
                            quadrantLabels={{ topRight: '↑ High load + over budget' }}
                            yFormat={(v) => `${v.toFixed(1)}ms`}
                            height={230}
                            onSelect={(pt) => {
                              const idx = Number(pt.id);
                              const raw = activeRun.frames?.[idx];
                              if (raw) selectFrameSample(idx, raw);
                            }}
                          />
                        </>
                      )}
                    </div>

                    {/* Frame-Time Distribution */}
                    {(activeRun.frames?.length || 0) > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <span className="section-heading">
                          Frame-Time Distribution
                        </span>
                        <HistogramChart
                          values={(activeRun.frames || []).map((f) => f.frame_ms)}
                          bins={16}
                          unit="ms"
                          xLabel="Frame Time (ms)"
                          yLabel="Frames"
                          targetValue={activeSummary.budget_ms}
                          targetLabel={`${activeSummary.budget_ms.toFixed(1)}ms budget`}
                          height={156}
                          color="var(--accent)"
                        />
                      </div>
                    )}
                  </div>
                </Disclosure>
              </>
            )}
          </>
        )}

        {/* ================= LIVE MONITOR ================= */}
        {subView === 'live' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <strong style={{ fontSize: 15 }}>Live Telemetry &amp; Process Monitor</strong>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                  Receives batched frames at <span className="mono">POST http://127.0.0.1:{config.apiPort || 4174}/api/perf/ingest</span> (last 1,800 frames).
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  value={liveSaveLabel}
                  onChange={(e) => setLiveSaveLabel(e.target.value)}
                  placeholder="snapshot_label"
                  style={{ width: 150, fontSize: 12 }}
                />
                <button
                  className="primary"
                  disabled={!liveStatus || liveStatus.frame_count === 0}
                  onClick={() => void handleSaveLive()}
                >
                  Save Snapshot
                </button>
                <button
                  className="ghost"
                  disabled={!liveStatus || liveStatus.frame_count === 0}
                  onClick={() => void handleClearLive()}
                >
                  Clear
                </button>
              </div>
            </div>

            {liveMsg && (
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--status-approved)' }}>
                {liveMsg}
              </div>
            )}

            {/* Live Frame Strip */}
            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ fontSize: 12.5 }}>
                  Live Frame Stream{' '}
                  {liveStatus && liveStatus.frame_count > 0 && (
                    <span className="mono" style={{ fontWeight: 400, color: 'var(--text-muted)', marginLeft: 6 }}>
                      ({liveStatus.frame_count} buffered{liveStatus.engine ? ` · ${liveStatus.engine}` : ''}
                      {liveStatus.scene ? ` · ${liveStatus.scene}` : ''})
                    </span>
                  )}
                </strong>
                {liveStatus?.summary && (
                  <div className="mono" style={{ fontSize: 11.5, display: 'flex', gap: 12 }}>
                    <span>Avg {liveStatus.summary.avg_ms.toFixed(1)}ms ({Math.round(liveStatus.summary.avg_fps)} fps)</span>
                    <span style={{ color: budgetColor(liveStatus.summary.p95_ms, liveStatus.summary.budget_ms, liveStatus.summary.hitch_threshold_ms) }}>
                      P95 {liveStatus.summary.p95_ms.toFixed(1)}ms
                    </span>
                    <span>Hitches {liveStatus.summary.hitch_count}</span>
                  </div>
                )}
              </div>

              {liveStatus && liveStatus.recent_frames.length > 0 && liveStatus.summary ? (
                <>
                  <FrameTimelineChart
                    frames={liveStatus.recent_frames}
                    budgetMs={liveStatus.summary.budget_ms}
                    hitchMs={liveStatus.summary.hitch_threshold_ms}
                    mode={livePhaseOrder.length > 0 ? 'phases' : 'status'}
                    phaseColors={livePhaseColorMap}
                    phaseOrder={livePhaseOrder}
                    selectedFrameIndex={null}
                    height={165}
                  />
                  {liveStatus.phases.length > 0 && (
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      {liveStatus.phases.map((p) => (
                        <div
                          key={p.name}
                          className="mono"
                          style={{
                            fontSize: 11,
                            padding: '4px 8px',
                            borderRadius: 'var(--radius-sm)',
                            background: 'var(--bg-input)',
                            border: '1px solid var(--border-subtle)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          <span style={{ width: 8, height: 8, borderRadius: 2, background: livePhaseColorMap.get(p.name) }} />
                          <span>{p.name}</span>
                          <strong>{p.avg_ms.toFixed(2)}ms</strong>
                          <span style={{ color: 'var(--text-muted)' }}>({p.pct_of_frame}%)</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {(() => {
                    const latest = liveStatus.recent_frames[liveStatus.recent_frames.length - 1];
                    const chips: Array<{ label: string; value: string }> = [];
                    if (latest?.draw_calls !== undefined) {
                      chips.push({ label: 'Draw Calls', value: String(latest.draw_calls) });
                    } else if (liveStatus.summary.peak_draw_calls !== undefined) {
                      chips.push({ label: 'Peak Draw Calls', value: String(liveStatus.summary.peak_draw_calls) });
                    }
                    if (latest?.triangles !== undefined) {
                      chips.push({ label: 'Triangles', value: latest.triangles.toLocaleString() });
                    }
                    if (latest?.entities !== undefined) {
                      chips.push({ label: 'Entities', value: String(latest.entities) });
                    } else if (liveStatus.summary.peak_entities !== undefined) {
                      chips.push({ label: 'Peak Entities', value: String(liveStatus.summary.peak_entities) });
                    }
                    if (latest?.mem_mb !== undefined) {
                      chips.push({ label: 'JS Heap', value: `${latest.mem_mb.toFixed(1)} MB` });
                    }
                    if (chips.length === 0) return null;
                    return (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {chips.map((c) => (
                          <div
                            key={c.label}
                            className="mono"
                            style={{
                              fontSize: 11,
                              padding: '4px 8px',
                              borderRadius: 'var(--radius-sm)',
                              background: 'var(--bg-elevated)',
                              border: '1px solid var(--border-subtle)',
                              display: 'flex',
                              gap: 6,
                              alignItems: 'center',
                            }}
                          >
                            <span style={{ color: 'var(--text-muted)' }}>{c.label}</span>
                            <strong style={{ color: 'var(--text-primary)' }}>{c.value}</strong>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5, padding: '8px 2px' }}>
                  {config.engine === 'unity' ? (
                    'No live frames received yet. Press Play in Unity Editor with MiseBridge.cs attached, or copy the setup prompt below so your coding agent wires it in one step.'
                  ) : config.engine === 'godot' ? (
                    'No live frames received yet. Launch your Godot 4 game with addons/mise_maker/mise_bridge.gd Autoload enabled, or copy the setup prompt below.'
                  ) : (
                    <>
                      No live frames received yet. Launch your game with <strong>▶ Play</strong> (with the perf probe wired) or copy the setup prompt below so your coding agent wires it in one step.
                    </>
                  )}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                    {setupBundle.actions.map((act) => (
                      <button
                        key={act.id}
                        className={act.primary ? 'primary' : ''}
                        style={{ fontSize: 11.5 }}
                        onClick={() => void handleCopySetupAction(act.id, act.prompt)}
                      >
                        {copiedActionId === act.id ? '✓ Copied Prompt' : act.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Managed Local Process RSS / CPU */}
            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <strong style={{ fontSize: 12.5 }}>
                    {latestProc?.isWebProcess
                      ? 'Local Web Dev-Server Process'
                      : 'Managed Game Process (RSS & CPU)'}
                  </strong>
                  {latestProc?.isWebProcess && (
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 8 }}>
                      Browser FPS &amp; JS heap stream via Live Frame Stream above.
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {latestProc?.running && latestProc.pid && (
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                      PID {latestProc.pid} · RSS {latestProc.rss_mb ?? '—'} MB · CPU {latestProc.cpu_pct ?? '—'}%
                    </span>
                  )}
                  {latestProc?.url && /^https?:\/\//i.test(latestProc.url) && (
                    <a
                      href={latestProc.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ fontSize: 11.5, color: 'var(--accent-text)' }}
                    >
                      Open Game ↗
                    </a>
                  )}
                </div>
              </div>
              <ProcessSparkline samples={procHistory} isEditorManaged={config.engine === 'unity' || !config.commands?.play?.length} />
            </div>
          </>
        )}

        {/* ================= ASSET BUDGETS ================= */}
        {subView === 'budgets' && (
          <>
            {runs.length === 0 && (
              <div
                style={{
                  padding: '11px 13px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  <strong style={{ color: 'var(--text-primary)' }}>Showing zero-setup Asset Budgets</strong> — no runtime frame runs recorded yet. Stream frames during playtesting via{' '}
                  <span className="mono">{config.engine === 'unity' ? 'MiseBridge.cs' : config.engine === 'godot' ? 'mise_bridge.gd' : '/api/perf/ingest'}</span> to unlock Frame Runs &amp; Compare.
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  {setupBundle.actions[0] && (
                    <button
                      type="button"
                      className="primary"
                      style={{ fontSize: 11.5 }}
                      onClick={() => void handleCopySetupAction(setupBundle.actions[0].id, setupBundle.actions[0].prompt)}
                    >
                      {copiedActionId === setupBundle.actions[0].id ? '✓ Copied Prompt' : 'Copy Perf Probe Prompt'}
                    </button>
                  )}
                  <button type="button" className="ghost" style={{ fontSize: 11.5 }} onClick={() => setSubView('live')}>
                    Open Live Playtest →
                  </button>
                </div>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <strong style={{ fontSize: 15 }}>Static Asset &amp; Build Budgets</strong>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                  Zero-setup audit of <span className="mono">{config.assetsDir}/</span> — decoded RGBA+mipmap VRAM, NPOT textures, uncompressed audio, and GLB/glTF triangle counts.
                </div>
              </div>
              <button className="ghost" disabled={budgetsLoading} onClick={() => void loadBudgets()}>
                {budgetsLoading ? 'Scanning…' : 'Rescan Budgets'}
              </button>
            </div>

            {budgets && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
                  {[
                    { label: 'Total Assets', value: String(budgets.totals.count), sub: `${budgets.totals.visual_count} img · ${budgets.totals.audio_count} aud · ${budgets.totals.model_count} 3D` },
                    { label: 'Est. Decoded VRAM', value: fmtBytes(budgets.totals.vram_bytes), sub: 'RGBA8 + mipmaps' },
                    { label: 'Assets on Disk', value: fmtBytes(budgets.totals.disk_bytes), sub: `Audio ${fmtBytes(budgets.totals.audio_bytes)} · 3D ${fmtBytes(budgets.totals.model_bytes)}` },
                    {
                      label: 'Budget Flags',
                      value: String(budgets.totals.critical_count + budgets.totals.warn_count),
                      sub: `${budgets.totals.critical_count} critical · ${budgets.totals.warn_count} warn`,
                      color:
                        budgets.totals.critical_count > 0
                          ? 'var(--status-redo)'
                          : budgets.totals.warn_count > 0
                            ? 'var(--status-edit)'
                            : 'var(--status-approved)',
                    },
                  ].map((c) => (
                    <div
                      key={c.label}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-tertiary)' }}>
                        {c.label}
                      </div>
                      <div className="mono" style={{ fontSize: 16, fontWeight: 700, marginTop: 3, color: c.color || 'var(--text-primary)' }}>
                        {c.value}
                      </div>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>{c.sub}</div>
                    </div>
                  ))}
                </div>

                {budgets.build_outputs.length > 0 && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {budgets.build_outputs.map((b) => (
                      <div
                        key={b.path}
                        className="mono"
                        style={{
                          fontSize: 11,
                          padding: '5px 9px',
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--bg-elevated)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        <strong>{b.label}:</strong> {fmtBytes(b.bytes)}
                        {b.detail ? ` (${b.detail})` : ''}
                      </div>
                    ))}
                  </div>
                )}

                {/* Modality & Flag Filter */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {(['all', 'visual', 'audio', 'model'] as const).map((m) => (
                      <button
                        key={m}
                        className={budgetModality === m ? 'active' : 'ghost'}
                        style={{ fontSize: 11.5, padding: '3px 9px' }}
                        onClick={() => setBudgetModality(m)}
                      >
                        {m === 'all' ? 'All' : m === 'model' ? '3D Models' : m.charAt(0).toUpperCase() + m.slice(1)}
                      </button>
                    ))}
                  </div>
                  <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={budgetFlaggedOnly}
                      onChange={(e) => setBudgetFlaggedOnly(e.target.checked)}
                    />
                    Flagged only
                  </label>
                </div>

                <SortableTable<AssetBudgetItem>
                  rows={filteredBudgetItems}
                  rowKey={(it) => it.key}
                  initialSort={{ key: 'vram_bytes', dir: 'desc' }}
                  selectedKey={selectedTarget?.assetKey || null}
                  onRowClick={(it) => selectBudgetItem(it)}
                  emptyText={budgetFlaggedOnly ? 'No assets exceed budget thresholds.' : 'No assets found.'}
                  columns={[
                    {
                      key: 'rel',
                      label: 'Asset',
                      render: (it) => (
                        <span
                          className="mono"
                          title={it.rel}
                          style={{
                            fontSize: 11,
                            display: 'inline-block',
                            maxWidth: 120,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            verticalAlign: 'bottom',
                          }}
                          onContextMenu={(e) =>
                            ctxMenu.openMenu(
                              e,
                              [
                                {
                                  id: 'flag-asset',
                                  label: 'Flag for Optimization (Edit)',
                                  onSelect: () =>
                                    quickFlagTarget(
                                      `budget::${it.key}`,
                                      'edit',
                                      ['oversized-asset'],
                                      it.warnings.length > 0
                                        ? `${it.rel}: ${it.warnings.join('; ')}`
                                        : `Optimize ${it.rel} (${fmtBytes(it.disk_bytes)} disk${it.vram_bytes ? `, ${fmtBytes(it.vram_bytes)} VRAM` : ''}).`
                                    ),
                                },
                                {
                                  id: 'open-assets',
                                  label: 'Open Assets Tab',
                                  onSelect: () => onSelectTab('assets'),
                                },
                                {
                                  id: 'copy-path',
                                  label: 'Copy Asset Path',
                                  separatorBefore: true,
                                  onSelect: () => void copyClipboardText(it.key),
                                },
                              ],
                              it.rel
                            )
                          }
                        >
                          {it.rel}
                        </span>
                      ),
                    },
                    { key: 'modality', label: 'Type', render: (it) => <span className="mono" style={{ fontSize: 10.5 }}>{it.modality === 'visual' ? 'img' : it.modality === 'audio' ? 'aud' : it.modality}</span> },
                    {
                      key: 'dims',
                      label: 'Dims',
                      sortValue: (it) => (it.width && it.height ? it.width * it.height : it.triangle_count ?? 0),
                      render: (it) => (
                        <span className="mono" style={{ fontSize: 10.5 }}>
                          {it.width && it.height
                            ? `${it.width}×${it.height}${it.is_pot === false && Math.max(it.width, it.height) >= 512 ? ' NPOT' : ''}`
                            : it.triangle_count !== undefined
                              ? `${it.triangle_count.toLocaleString()} tris`
                              : `.${it.ext}`}
                        </span>
                      ),
                    },
                    {
                      key: 'disk_bytes',
                      label: 'Disk',
                      align: 'right',
                      render: (it) => <span className="mono" style={{ fontSize: 10.5 }}>{fmtBytes(it.disk_bytes)}</span>,
                    },
                    {
                      key: 'vram_bytes',
                      label: 'VRAM',
                      align: 'right',
                      sortValue: (it) => it.vram_bytes ?? it.disk_bytes,
                      render: (it) => <span className="mono" style={{ fontSize: 10.5 }}>{it.vram_bytes ? fmtBytes(it.vram_bytes) : '—'}</span>,
                    },
                    {
                      key: 'severity',
                      label: 'Budget',
                      render: (it) => (
                        <span
                          className="mono"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: severityColor(it.severity),
                          }}
                          title={it.warnings.join('\n')}
                        >
                          {it.severity === 'ok' ? 'OK' : it.warnings[0] || it.severity.toUpperCase()}
                        </span>
                      ),
                    },
                  ]}
                />
              </>
            )}
          </>
        )}

        {/* ================= COMPARE (BASELINE DIFF) ================= */}
        {subView === 'compare' && (
          <>
            {/* Explicit Run A vs Compare Baseline Picker right inside Compare */}
            {runs.length > 0 && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  <strong>Current Run:</strong>
                  <select value={activeFile} onChange={(e) => setActiveFile(e.target.value)} style={{ fontSize: 11.5 }}>
                    {runs.map((r) => (
                      <option key={r.file} value={r.file}>
                        {r.label} (P95 {r.p95_ms.toFixed(1)}ms)
                      </option>
                    ))}
                  </select>
                </label>
                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>vs.</span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  <strong>Compare Baseline:</strong>
                  <select value={baselineFile} onChange={(e) => setBaselineFile(e.target.value)} style={{ fontSize: 11.5 }}>
                    <option value="">(Choose baseline)</option>
                    {runs
                      .filter((r) => r.file !== activeFile)
                      .map((r) => (
                        <option key={r.file} value={r.file}>
                          {r.label} (P95 {r.p95_ms.toFixed(1)}ms)
                        </option>
                      ))}
                  </select>
                </label>
              </div>
            )}

            {!perfDiff || !activeRun || !baselineRun ? (
              <div style={{ padding: 18, borderRadius: 'var(--radius-md)', background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)', fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Select two recorded runs above (a <strong>Current Run</strong> and a <strong>Compare Baseline</strong>) to inspect before/after regressions and optimization wins.
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <strong style={{ fontSize: 15 }}>
                      {activeRun.label}{' '}
                      <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>vs</span>{' '}
                      {baselineRun.label}
                    </strong>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 10 }}>
                      {activeRun.git?.sha || 'current'} ← {baselineRun.git?.sha || 'baseline'}
                    </span>
                  </div>
                </div>

                {/* KPI Deltas */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: 8 }}>
                  {[
                    {
                      label: 'Avg Frame',
                      cur: fmtMs(perfDiff.currentSummary.avg_ms),
                      base: fmtMs(perfDiff.baselineSummary.avg_ms),
                      delta: perfDiff.deltas.avg_ms,
                      higherIsBetter: false,
                      fmt: (v: number) => `${v.toFixed(2)}ms`,
                    },
                    {
                      label: 'P95 Frame',
                      cur: fmtMs(perfDiff.currentSummary.p95_ms),
                      base: fmtMs(perfDiff.baselineSummary.p95_ms),
                      delta: perfDiff.deltas.p95_ms,
                      higherIsBetter: false,
                      fmt: (v: number) => `${v.toFixed(2)}ms`,
                    },
                    {
                      label: 'P99 Frame',
                      cur: fmtMs(perfDiff.currentSummary.p99_ms),
                      base: fmtMs(perfDiff.baselineSummary.p99_ms),
                      delta: perfDiff.deltas.p99_ms,
                      higherIsBetter: false,
                      fmt: (v: number) => `${v.toFixed(2)}ms`,
                    },
                    {
                      label: '1% Low FPS',
                      cur: fmtFps(perfDiff.currentSummary.one_pct_low_fps),
                      base: fmtFps(perfDiff.baselineSummary.one_pct_low_fps),
                      delta: perfDiff.deltas.one_pct_low_fps,
                      higherIsBetter: true,
                      fmt: (v: number) => `${v.toFixed(1)} fps`,
                    },
                    {
                      label: 'Hitches',
                      cur: String(perfDiff.currentSummary.hitch_count),
                      base: String(perfDiff.baselineSummary.hitch_count),
                      delta: perfDiff.deltas.hitch_count,
                      higherIsBetter: false,
                      fmt: (v: number) => `${Math.round(v)}`,
                    },
                  ].map((item) => (
                    <div
                      key={item.label}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-tertiary)' }}>{item.label}</div>
                      <div style={{ display: 'flex', alignItems: 'baseline', marginTop: 3 }}>
                        <span className="mono" style={{ fontSize: 15, fontWeight: 700 }}>{item.cur}</span>
                        <DeltaBadge delta={item.delta} higherIsBetter={item.higherIsBetter} format={item.fmt} />
                      </div>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        was {item.base}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Phase Deltas */}
                {perfDiff.phaseDeltas.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span className="section-heading">
                      Phase Regressions &amp; Wins
                    </span>
                    <SortableTable
                      rows={perfDiff.phaseDeltas}
                      rowKey={(p) => p.name}
                      initialSort={{ key: 'delta_avg_ms', dir: 'desc' }}
                      columns={[
                        { key: 'name', label: 'Phase', render: (p) => <strong>{p.name}</strong> },
                        { key: 'baseline_avg_ms', label: 'Baseline Avg', align: 'right', render: (p) => <span className="mono">{p.baseline_avg_ms.toFixed(2)} ms</span> },
                        { key: 'current_avg_ms', label: 'Current Avg', align: 'right', render: (p) => <span className="mono">{p.current_avg_ms.toFixed(2)} ms</span> },
                        {
                          key: 'delta_avg_ms',
                          label: 'Avg Δ',
                          align: 'right',
                          render: (p) => <DeltaBadge delta={p.delta_avg_ms} higherIsBetter={false} format={(v) => `${v.toFixed(2)}ms`} />,
                        },
                        {
                          key: 'delta_p95_ms',
                          label: 'P95 Δ',
                          align: 'right',
                          render: (p) => <DeltaBadge delta={p.delta_p95_ms} higherIsBetter={false} format={(v) => `${v.toFixed(2)}ms`} />,
                        },
                      ]}
                    />
                  </div>
                )}

                {/* Zone Deltas */}
                {perfDiff.zoneDeltas.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span className="section-heading">
                      Zone / Scene Deltas
                    </span>
                    <SortableTable
                      rows={perfDiff.zoneDeltas}
                      rowKey={(z) => z.id}
                      initialSort={{ key: 'delta_p95_ms', dir: 'desc' }}
                      columns={[
                        { key: 'id', label: 'Zone', render: (z) => <strong>{z.id}</strong> },
                        { key: 'baseline_p95_ms', label: 'Baseline P95', align: 'right', render: (z) => <span className="mono">{z.baseline_p95_ms.toFixed(1)} ms</span> },
                        { key: 'current_p95_ms', label: 'Current P95', align: 'right', render: (z) => <span className="mono">{z.current_p95_ms.toFixed(1)} ms</span> },
                        {
                          key: 'delta_p95_ms',
                          label: 'P95 Δ',
                          align: 'right',
                          render: (z) => <DeltaBadge delta={z.delta_p95_ms} higherIsBetter={false} format={(v) => `${v.toFixed(1)}ms`} />,
                        },
                        {
                          key: 'delta_hitches',
                          label: 'Hitches Δ',
                          align: 'right',
                          render: (z) => <DeltaBadge delta={z.delta_hitches} higherIsBetter={false} format={(v) => `${Math.round(v)}`} />,
                        },
                      ]}
                    />
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );

  // =========================================================================
  // Right Inspector Panel
  // =========================================================================
  const rightPane = (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12, height: '100%', overflowY: 'auto' }}>
      {selectedTarget && selectedReview ? (
        <>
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
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
              <div>
                <strong style={{ fontSize: 13 }}>{selectedTarget.title}</strong>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{selectedTarget.subtitle}</div>
              </div>
              {selectedTarget.assetKey && (
                <button
                  className="ghost"
                  style={{ fontSize: 10.5, padding: '2px 6px', flexShrink: 0 }}
                  onClick={() => onSelectTab('assets')}
                >
                  Assets →
                </button>
              )}
            </div>

            {selectedTarget.details.map((d) => (
              <div key={d.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}>
                <span style={{ color: 'var(--text-muted)' }}>{d.label}</span>
                <span className="mono" style={{ textAlign: 'right' }}>{d.value}</span>
              </div>
            ))}

            {selectedTarget.phases && Object.keys(selectedTarget.phases).length > 0 && (
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, marginTop: 2, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-tertiary)' }}>
                  Frame Phase Breakdown
                </div>
                {Object.entries(selectedTarget.phases)
                  .sort(([, a], [, b]) => b - a)
                  .map(([pName, ms]) => (
                    <div key={pName} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ width: 7, height: 7, borderRadius: 2, background: phaseColorMap.get(pName) || 'var(--text-secondary)' }} />
                        {pName}
                      </span>
                      <span className="mono">{ms.toFixed(2)} ms</span>
                    </div>
                  ))}
              </div>
            )}

            {selectedTarget.warnings && selectedTarget.warnings.length > 0 && (
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {selectedTarget.warnings.map((w, idx) => (
                  <div key={idx} style={{ fontSize: 11, color: 'var(--status-edit)' }}>
                    • {w}
                  </div>
                ))}
              </div>
            )}
          </div>

          <VerdictPanel
            title={selectedTarget.title}
            subtitle={selectedTarget.key}
            modality="performance"
            status={selectedReview.status}
            tags={selectedReview.tags}
            note={selectedReview.note}
            replies={selectedReview.replies}
            onDeleteReply={(rep) =>
              void ledgerApi.deleteInboxItemReply(
                {
                  uid: `perf_reviews:${selectedTarget.key}`,
                  bucket: selectedReview.status === 're-review' ? 're-verify' : 'agent',
                  section: 'perf_reviews',
                  tabId: 'performance',
                  sectionLabel: 'Performance',
                  key: selectedTarget.key,
                  title: selectedTarget.key,
                  status: selectedReview.status,
                  note: selectedReview.note || '',
                  tags: selectedReview.tags || [],
                },
                rep.id
              )
            }
            agentFix={selectedReview.agent_fix}
            source={selectedReview.source}
            showTargetTier={false}
            onChange={(patch) =>
              void ledgerApi.setPerfVerdict({
                key: selectedTarget.key,
                ...patch,
              })
            }
          />
        </>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            data-testid="perf-how-it-works"
            style={{
              padding: 11,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <span className="section-heading">How This Tab Works</span>
            <ol style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>Capture:</strong> Stream frames during playtesting (<strong>Live Playtest → Save Snapshot</strong>) or review zero-setup <strong>Asset Budgets</strong>.
              </li>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>Pinpoint:</strong> Click any red hitch bar, slow system phase, zone, or flagged asset row.
              </li>
              <li>
                <strong style={{ color: 'var(--text-primary)' }}>Flag &amp; Verify:</strong> Leave an optimization verdict for your agent, record a fresh run, and verify the win in <strong>Compare</strong>.
              </li>
            </ol>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
              {activeHitches[0] && activeRun && (
                <button
                  type="button"
                  style={{ fontSize: 11, padding: '3px 8px' }}
                  onClick={() => {
                    const raw = activeRun.frames?.[activeHitches[0].index];
                    if (raw) selectFrameSample(activeHitches[0].index, raw);
                  }}
                >
                  Inspect Worst Hitch →
                </button>
              )}
              {budgets && budgets.items.find((it) => it.severity !== 'ok') && (
                <button
                  type="button"
                  style={{ fontSize: 11, padding: '3px 8px' }}
                  onClick={() => {
                    const firstFlagged = budgets.items.find((it) => it.severity !== 'ok');
                    if (firstFlagged) {
                      setSubView('budgets');
                      selectBudgetItem(firstFlagged);
                    }
                  }}
                >
                  Inspect Top Budget Flag →
                </button>
              )}
            </div>
          </div>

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
            <strong style={{ fontSize: 12 }}>Agent Setup Prompts</strong>
            {setupBundle.actions.map((act) => (
              <button
                key={act.id}
                className={act.primary ? 'primary' : 'ghost'}
                style={{ fontSize: 11.5, textAlign: 'left', justifyContent: 'flex-start' }}
                onClick={() => void handleCopySetupAction(act.id, act.prompt)}
              >
                {copiedActionId === act.id ? '✓ Copied to Clipboard' : act.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      <SplitInspector left={leftPane} center={centerPane} right={rightPane} />
      <ContextMenu {...ctxMenu.menuProps} />
    </>
  );
};
