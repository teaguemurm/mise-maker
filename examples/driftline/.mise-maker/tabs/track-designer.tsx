import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SplitInspector, VerdictPanel, useCustomReview, useGameData, useHotkeys } from '@mise-maker/sdk';
import type { StudioTabContext } from '@mise-maker/sdk';

export const tabMeta = {
  id: 'track-designer',
  label: 'Track Designer',
  description: 'Interactive spline circuit designer editing Assets/StreamingAssets/Tracks/coastal_circuit.track.json for Unity TrackSplineBuilder.cs.',
  mcp: {
    whenToUse:
      'Use when reshaping circuit corners, tuning track widths/banking/boost pads, checking tight hairpin warnings, or resolving Track Designer corner review notes.',
    dataFiles: ['Tracks/coastal_circuit.track.json', 'Tuning/VehicleHandlingConfig.json'],
    reviewKeys:
      'Waypoint IDs (e.g. "quay_hairpin") persisted under docs/review_ledger.json -> custom_reviews["track-designer"].',
    suggestedActions: ['verify'],
    llmGuidance:
      'Keep corner widths >= 10m and tightest turn radius >= 9m unless intentionally designing a technical hairpin, and place boost pads on straightaways or wide corner exits.',
  },
};

interface TrackWaypoint {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  width: number;
  bankingDeg: number;
  surface: string;
  isBoostPad: boolean;
  isCheckpoint: boolean;
}

interface TrackDoc {
  id: string;
  name: string;
  description?: string;
  laps: number;
  closedLoop: boolean;
  defaultWidth: number;
  waypoints: TrackWaypoint[];
}

interface HandlingDoc {
  topSpeedKmh?: number;
  boostMultiplier?: number;
}

interface SamplePt {
  x: number;
  z: number;
  segIdx: number;
}

function catmullRomClosed(wps: TrackWaypoint[], samplesPerSeg = 14): SamplePt[] {
  const out: SamplePt[] = [];
  const n = wps.length;
  if (n < 3) return out;
  for (let i = 0; i < n; i++) {
    const p0 = wps[(i - 1 + n) % n];
    const p1 = wps[i];
    const p2 = wps[(i + 1) % n];
    const p3 = wps[(i + 2) % n];
    for (let s = 0; s < samplesPerSeg; s++) {
      const t = s / samplesPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const z =
        0.5 *
        (2 * p1.z +
          (-p0.z + p2.z) * t +
          (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
          (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
      out.push({ x, z, segIdx: i });
    }
  }
  return out;
}

function turnAngleDeg(prev: TrackWaypoint, cur: TrackWaypoint, next: TrackWaypoint): number {
  const ax = prev.x - cur.x;
  const az = prev.z - cur.z;
  const bx = next.x - cur.x;
  const bz = next.z - cur.z;
  const mag = Math.hypot(ax, az) * Math.hypot(bx, bz) || 1;
  const cos = Math.max(-1, Math.min(1, (ax * bx + az * bz) / mag));
  return Math.round(180 - (Math.acos(cos) * 180) / Math.PI);
}

export default function TrackDesignerTab(ctx: StudioTabContext) {
  const { data, setData, save, saving, dirty, loading, error } = useGameData<TrackDoc>(
    'Tracks/coastal_circuit.track.json'
  );
  const { data: handling } = useGameData<HandlingDoc>('Tuning/VehicleHandlingConfig.json');
  const { getReview, setVerdict } = useCustomReview('track-designer', ctx.ledgerApi);

  const waypoints = data?.waypoints || [];
  const [selectedId, setSelectedId] = useState<string>('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [pastHistory, setPastHistory] = useState<TrackDoc[]>([]);
  const [futureHistory, setFutureHistory] = useState<TrackDoc[]>([]);
  const dragSnapshotRef = useRef<TrackDoc | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    const nav = ctx.navigationTarget;
    if (!nav || nav.tabId !== 'track-designer' || !nav.key) return;
    if (waypoints.some((w) => w.id === nav.key)) {
      setSelectedId(nav.key);
    }
  }, [ctx.navigationTarget, waypoints]);

  const commitData = useCallback(
    (next: TrackDoc, recordHistory = true) => {
      if (recordHistory && data) {
        setPastHistory((prev) => [...prev.slice(-39), data]);
        setFutureHistory([]);
      }
      setData(next);
    },
    [data, setData]
  );

  const handleUndo = useCallback(() => {
    if (pastHistory.length === 0 || !data) return;
    const prev = pastHistory[pastHistory.length - 1];
    setPastHistory((h) => h.slice(0, -1));
    setFutureHistory((f) => [data, ...f.slice(0, 39)]);
    setData(prev);
  }, [pastHistory, data, setData]);

  const handleRedo = useCallback(() => {
    if (futureHistory.length === 0 || !data) return;
    const next = futureHistory[0];
    setFutureHistory((f) => f.slice(1));
    if (data) setPastHistory((h) => [...h.slice(-39), data]);
    setData(next);
  }, [futureHistory, data, setData]);

  useHotkeys(
    {
      'Mod+z': handleUndo,
      'Mod+Shift+z': handleRedo,
      'Mod+y': handleRedo,
    },
    true
  );

  const selected = useMemo(
    () => waypoints.find((w) => w.id === selectedId) || waypoints[0] || null,
    [waypoints, selectedId]
  );

  const sampled = useMemo(() => catmullRomClosed(waypoints, 14), [waypoints]);

  const metrics = useMemo(() => {
    let lengthM = 0;
    for (let i = 0; i < sampled.length; i++) {
      const a = sampled[i];
      const b = sampled[(i + 1) % sampled.length];
      lengthM += Math.hypot(b.x - a.x, b.z - a.z);
    }
    const angles = waypoints.map((w, i) =>
      waypoints.length >= 3
        ? turnAngleDeg(
            waypoints[(i - 1 + waypoints.length) % waypoints.length],
            w,
            waypoints[(i + 1) % waypoints.length]
          )
        : 0
    );
    const maxAngle = angles.length ? Math.max(...angles) : 0;
    const tightestRadius = Math.max(5.5, Number(((128 - maxAngle) * 0.22).toFixed(1)));
    const boostCount = waypoints.filter((w) => w.isBoostPad).length;
    const topMs = ((handling?.topSpeedKmh ?? 185) / 3.6) * 0.68 + boostCount * 1.1;
    const estLapSec = lengthM > 0 ? Number((lengthM / Math.max(12, topMs)).toFixed(1)) : 0;
    return {
      lapLengthMeters: Math.round(lengthM),
      angles,
      tightestRadius,
      boostCount,
      estLapSec,
    };
  }, [sampled, waypoints, handling?.topSpeedKmh]);

  // Coordinate mapping: Unity world XZ -> SVG 720x460 (Y flipped so +Z is North/Up)
  const bounds = useMemo(() => {
    if (!waypoints.length) return { minX: -65, maxX: 65, minZ: -50, maxZ: 50 };
    const xs = waypoints.map((w) => w.x);
    const zs = waypoints.map((w) => w.z);
    const pad = 18;
    return {
      minX: Math.min(...xs) - pad,
      maxX: Math.max(...xs) + pad,
      minZ: Math.min(...zs) - pad,
      maxZ: Math.max(...zs) + pad,
    };
  }, [waypoints]);

  const toSvg = (x: number, z: number): [number, number] => {
    const w = Math.max(20, bounds.maxX - bounds.minX);
    const h = Math.max(20, bounds.maxZ - bounds.minZ);
    const scale = Math.min(640 / w, 380 / h);
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    return [360 + (x - cx) * scale, 230 - (z - cz) * scale];
  };

  const fromSvg = (svgX: number, svgY: number): [number, number] => {
    const w = Math.max(20, bounds.maxX - bounds.minX);
    const h = Math.max(20, bounds.maxZ - bounds.minZ);
    const scale = Math.min(640 / w, 380 / h);
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    return [
      Math.round((cx + (svgX - 360) / scale) * 2) / 2,
      Math.round((cz - (svgY - 230) / scale) * 2) / 2,
    ];
  };

  const patchWaypoint = (id: string, patch: Partial<TrackWaypoint>, recordHistory = true) => {
    if (!data) return;
    commitData(
      {
        ...data,
        waypoints: data.waypoints.map((w) => (w.id === id ? { ...w, ...patch } : w)),
      },
      recordHistory
    );
  };

  const handleSplitSegment = () => {
    if (!data || !waypoints.length) return;
    const idx = Math.max(
      0,
      waypoints.findIndex((w) => w.id === (selected?.id || ''))
    );
    const a = waypoints[idx];
    const b = waypoints[(idx + 1) % waypoints.length];
    const newId = `corner_${Date.now().toString(36).slice(-4)}`;
    const inserted: TrackWaypoint = {
      id: newId,
      name: `Turn ${waypoints.length + 1}`,
      x: Math.round(((a.x + b.x) / 2) * 2) / 2,
      y: Math.round(((a.y + b.y) / 2) * 10) / 10,
      z: Math.round(((a.z + b.z) / 2) * 2) / 2,
      width: Math.round((a.width + b.width) / 2),
      bankingDeg: Math.round((a.bankingDeg + b.bankingDeg) / 2),
      surface: 'asphalt',
      isBoostPad: false,
      isCheckpoint: false,
    };
    const nextWps = [...waypoints];
    nextWps.splice(idx + 1, 0, inserted);
    commitData({ ...data, waypoints: nextWps });
    setSelectedId(newId);
  };

  const handleDeleteSelected = () => {
    if (!data || !selected || waypoints.length <= 4) return;
    const nextWps = waypoints.filter((w) => w.id !== selected.id);
    commitData({ ...data, waypoints: nextWps });
    setSelectedId(nextWps[0]?.id || '');
  };

  const onSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingId || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / rect.width) * 720;
    const svgY = ((e.clientY - rect.top) / rect.height) * 460;
    const [wx, wz] = fromSvg(svgX, svgY);
    patchWaypoint(draggingId, { x: wx, z: wz }, false);
  };

  const finishDrag = () => {
    if (draggingId && dragSnapshotRef.current && data && JSON.stringify(dragSnapshotRef.current) !== JSON.stringify(data)) {
      const snap = dragSnapshotRef.current;
      setPastHistory((prev) => [...prev.slice(-39), snap]);
      setFutureHistory([]);
    }
    dragSnapshotRef.current = null;
    setDraggingId(null);
  };

  const roadPathD = useMemo(() => {
    if (!sampled.length) return '';
    return (
      sampled
        .map((p, i) => {
          const [sx, sy] = toSvg(p.x, p.z);
          return `${i === 0 ? 'M' : 'L'} ${sx.toFixed(1)},${sy.toFixed(1)}`;
        })
        .join(' ') + ' Z'
    );
  }, [sampled, bounds]);

  if (loading) {
    return <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading Coastal Circuit track spline…</div>;
  }
  if (error || !data) {
    return (
      <div style={{ padding: 24, color: 'var(--status-redo)' }}>
        Could not load Tracks/coastal_circuit.track.json ({error || 'missing data'})
      </div>
    );
  }

  const leftPane = (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
          <strong style={{ fontSize: 13 }}>{data.name}</strong>
          <span className="pill pill-unreviewed mono" style={{ fontSize: 10 }}>
            {data.laps} Laps
          </span>
        </div>
        <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
          Tracks/coastal_circuit.track.json
        </div>
      </div>

      {/* Live Computed Circuit Telemetry */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <div style={{ padding: '7px 9px', borderRadius: 6, background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Lap Length</div>
          <div className="mono" style={{ fontSize: 14, fontWeight: 600 }}>{metrics.lapLengthMeters} m</div>
        </div>
        <div style={{ padding: '7px 9px', borderRadius: 6, background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Est. Lap</div>
          <div className="mono" style={{ fontSize: 14, fontWeight: 600 }}>{metrics.estLapSec} s</div>
        </div>
        <div style={{ padding: '7px 9px', borderRadius: 6, background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Tightest R</div>
          <div
            className="mono"
            style={{
              fontSize: 14,
              fontWeight: 600,
              color:
                metrics.tightestRadius < 10
                  ? 'var(--status-redo)'
                  : metrics.tightestRadius < 14
                    ? 'var(--accent-text)'
                    : 'var(--status-approved)',
            }}
          >
            {metrics.tightestRadius} m
          </div>
        </div>
        <div style={{ padding: '7px 9px', borderRadius: 6, background: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Boost Pads</div>
          <div className="mono" style={{ fontSize: 14, fontWeight: 600, color: 'var(--status-approved)' }}>
            {metrics.boostCount}
          </div>
        </div>
      </div>

      {/* Waypoint List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
            Waypoints ({waypoints.length})
          </span>
          <button type="button" className="ghost" style={{ fontSize: 11, padding: '2px 7px' }} onClick={handleSplitSegment}>
            + Split Segment
          </button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
          {waypoints.map((wp, idx) => {
            const ang = metrics.angles[idx] || 0;
            const sev = ang > 72 ? 'redo' : ang > 38 ? 'edit' : 'approved';
            const sevLabel = ang > 72 ? 'Hairpin' : ang > 38 ? 'Drift' : 'Fast';
            const active = selected?.id === wp.id;
            const rev = getReview(wp.id);
            return (
              <button
                key={wp.id}
                type="button"
                data-testid={`track-wp-${wp.id}`}
                className={active ? 'active' : 'ghost'}
                onClick={() => setSelectedId(wp.id)}
                style={{
                  width: '100%',
                  justifyContent: 'space-between',
                  padding: '6px 8px',
                  fontSize: 12,
                  gap: 6,
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {idx + 1}. {wp.name}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                  {wp.isBoostPad && <span title="Boost Pad" style={{ color: 'var(--accent-text)', fontSize: 11 }}>⚡</span>}
                  {rev.status === 'edit' && (
                    <span className="pill pill-edit" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                      Note
                    </span>
                  )}
                  <span className={`pill pill-${sev}`} style={{ fontSize: 9.5, padding: '1px 6px' }}>
                    {sevLabel}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  const centerPane = (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div
        style={{
          padding: '6px 10px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '4px 6px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>Circuit Spline Editor</strong>
          <span className="pill pill-approved" style={{ fontSize: 9.5, padding: '1px 6px' }}>Flat-Out</span>
          <span className="pill pill-edit" style={{ fontSize: 9.5, padding: '1px 6px' }}>Drift Corner</span>
          <span className="pill pill-redo" style={{ fontSize: 9.5, padding: '1px 6px' }}>Tight Hairpin</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="ghost"
            disabled={pastHistory.length === 0}
            onClick={handleUndo}
            title="Undo (Cmd/Ctrl+Z)"
            style={{ fontSize: 11, padding: '3px 8px' }}
          >
            Undo
          </button>
          <button
            type="button"
            className="ghost"
            disabled={futureHistory.length === 0}
            onClick={handleRedo}
            title="Redo (Cmd/Ctrl+Shift+Z)"
            style={{ fontSize: 11, padding: '3px 8px' }}
          >
            Redo
          </button>
          <button
            type="button"
            data-testid="track-save-btn"
            className={dirty ? 'primary' : ''}
            disabled={!dirty || saving}
            onClick={() => void save()}
            style={{ fontSize: 11.5, padding: '4px 12px' }}
          >
            {saving ? 'Saving…' : dirty ? 'Save Track*' : 'Saved'}
          </button>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, position: 'relative', background: 'var(--bg-input)', overflow: 'hidden', userSelect: 'none' }}>
        <svg
          ref={svgRef}
          data-testid="track-designer-svg"
          viewBox="0 0 720 460"
          style={{ width: '100%', height: '100%', display: 'block', userSelect: 'none', WebkitUserSelect: 'none' }}
          onPointerMove={onSvgPointerMove}
          onPointerUp={finishDrag}
          onPointerLeave={finishDrag}
        >
          <defs>
            <pattern id="td-grid" width="32" height="32" patternUnits="userSpaceOnUse">
              <path d="M 32 0 L 0 0 0 32" fill="none" stroke="var(--chart-grid)" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="720" height="460" fill="url(#td-grid)" />

          {/* Asphalt Ribbon */}
          {roadPathD && (
            <>
              <path d={roadPathD} fill="none" stroke="var(--border-strong)" strokeWidth="36" strokeLinejoin="round" />
              <path d={roadPathD} fill="none" stroke="var(--bg-elevated)" strokeWidth="30" strokeLinejoin="round" />
            </>
          )}

          {/* Curvature-Coded Centerline Segments */}
          {waypoints.map((wp, idx) => {
            const segPts = sampled.filter((p) => p.segIdx === idx);
            const nextPt = sampled.find((p) => p.segIdx === (idx + 1) % waypoints.length);
            if (nextPt) segPts.push(nextPt);
            if (segPts.length < 2) return null;
            const ang = metrics.angles[idx] || 0;
            const color = ang > 72 ? 'var(--status-redo)' : ang > 38 ? 'var(--accent)' : 'var(--status-approved)';
            const d = segPts
              .map((p, k) => {
                const [sx, sy] = toSvg(p.x, p.z);
                return `${k === 0 ? 'M' : 'L'} ${sx.toFixed(1)},${sy.toFixed(1)}`;
              })
              .join(' ');
            return <path key={wp.id} d={d} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" />;
          })}

          {/* Draggable Waypoint Handles */}
          {waypoints.map((wp, idx) => {
            const [sx, sy] = toSvg(wp.x, wp.z);
            const active = selected?.id === wp.id;
            return (
              <g
                key={wp.id}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  dragSnapshotRef.current = data;
                  setSelectedId(wp.id);
                  setDraggingId(wp.id);
                }}
              >
                <circle
                  cx={sx}
                  cy={sy}
                  r={active ? 11 : 8.5}
                  fill={active || wp.isBoostPad ? 'var(--accent)' : 'var(--bg-panel)'}
                  stroke={active ? 'var(--text-primary)' : 'var(--border-strong)'}
                  strokeWidth={active ? 2.4 : 1.6}
                />
                <text
                  x={sx}
                  y={sy + 3.5}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="700"
                  fill={active || wp.isBoostPad ? '#141312' : 'var(--text-primary)'}
                  style={{ pointerEvents: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
                >
                  {idx + 1}
                </text>
                <text
                  x={sx}
                  y={sy - 14}
                  textAnchor="middle"
                  fontSize="11"
                  fill={active ? 'var(--text-primary)' : 'var(--text-secondary)'}
                  fontWeight={active ? 600 : 400}
                  style={{ pointerEvents: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
                >
                  {wp.name}
                </text>
              </g>
            );
          })}
        </svg>

        <div
          className="mono"
          style={{
            position: 'absolute',
            left: 12,
            bottom: 10,
            padding: '4px 9px',
            borderRadius: 6,
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-subtle)',
            fontSize: 11,
            color: 'var(--text-secondary)',
            pointerEvents: 'none',
          }}
        >
          Drag waypoints to reshape corners · Unity TrackSplineBuilder.cs reads this file directly
        </div>
      </div>
    </div>
  );

  const selectedRev = selected ? getReview(selected.id) : null;
  const rightPane = selected ? (
    <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>{selected.name}</strong>
        <button
          type="button"
          className="ghost"
          disabled={waypoints.length <= 4}
          onClick={handleDeleteSelected}
          style={{ fontSize: 11, color: 'var(--status-redo)' }}
        >
          Delete
        </button>
      </div>
      <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        Unity World: ({selected.x}m, {selected.y}m, {selected.z}m)
      </div>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
        Corner Name
        <input
          type="text"
          value={selected.name}
          onChange={(e) => patchWaypoint(selected.id, { name: e.target.value })}
        />
      </label>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
        <span style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>Track Width</span>
          <span className="mono">{selected.width} m</span>
        </span>
        <input
          data-testid="track-wp-width-range"
          type="range"
          min={8}
          max={22}
          step={1}
          value={selected.width}
          onChange={(e) => patchWaypoint(selected.id, { width: Number(e.target.value) })}
        />
      </label>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
        <span style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>Corner Banking</span>
          <span className="mono">{selected.bankingDeg}°</span>
        </span>
        <input
          type="range"
          min={-12}
          max={18}
          step={1}
          value={selected.bankingDeg}
          onChange={(e) => patchWaypoint(selected.id, { bankingDeg: Number(e.target.value) })}
        />
      </label>

      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
        <span>Boost Pad on Segment</span>
        <input
          type="checkbox"
          checked={selected.isBoostPad}
          onChange={(e) => patchWaypoint(selected.id, { isBoostPad: e.target.checked })}
        />
      </label>

      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
        <span>Checkpoint Gate</span>
        <input
          type="checkbox"
          checked={selected.isCheckpoint}
          onChange={(e) => patchWaypoint(selected.id, { isCheckpoint: e.target.checked })}
        />
      </label>

      {selectedRev && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
          <VerdictPanel
            title={selected.name}
            subtitle="Corner review note for MCP"
            modality="level_entity"
            showTargetTier={false}
            status={selectedRev.status}
            tags={selectedRev.tags}
            note={selectedRev.note}
            onChange={(patch) => void setVerdict(selected.id, patch)}
          />
        </div>
      )}
    </div>
  ) : null;

  return <SplitInspector left={leftPane} center={centerPane} right={rightPane} leftWidth={265} rightWidth={310} />;
}
