import type {
  PerfAlert,
  PerfComputedSummary,
  PerfCorrelation,
  PerfCounterMetric,
  PerfDiffResult,
  PerfFrameSample,
  PerfHitchSample,
  PerfPhaseDelta,
  PerfPhaseSummary,
  PerfRunSnapshot,
  PerfZoneDelta,
  PerfZoneSummary,
} from './types.ts';

const COUNTER_LABELS: Record<PerfCounterMetric, string> = {
  entities: 'Entities',
  draw_calls: 'Draw Calls',
  particles: 'Particles',
  triangles: 'Triangles',
  mem_mb: 'Memory (MB)',
};

export const PHASE_PALETTE = [
  '#58d1eb',
  '#f0883e',
  '#a371f7',
  '#3fb950',
  '#e3b341',
  '#f778ba',
  '#79c0ff',
  '#f85149',
];

export function phaseColor(index: number): string {
  return PHASE_PALETTE[index % PHASE_PALETTE.length];
}

export function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const clamped = Math.max(0, Math.min(1, p));
  const idx = clamped * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  const frac = idx - lo;
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
}

export function resolvePerfThresholds(
  snapshot: Pick<PerfRunSnapshot, 'target_fps' | 'hitch_threshold_ms'>,
  targetFpsOverride?: number
): { target_fps: number; budget_ms: number; hitch_threshold_ms: number } {
  const rawFps = targetFpsOverride ?? snapshot.target_fps ?? 60;
  const target_fps = Number.isFinite(rawFps) && rawFps > 0 ? Math.round(rawFps) : 60;
  const budget_ms = 1000 / target_fps;
  const explicitHitch =
    targetFpsOverride == null && typeof snapshot.hitch_threshold_ms === 'number' && snapshot.hitch_threshold_ms > 0
      ? snapshot.hitch_threshold_ms
      : undefined;
  const hitch_threshold_ms = explicitHitch ?? Math.max(25, Math.round(budget_ms * 1.5 * 10) / 10);
  return { target_fps, budget_ms, hitch_threshold_ms };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function linearRegressionSlope(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    num += dx * (ys[i] - my);
    den += dx * dx;
  }
  if (den <= 1e-9) return null;
  return num / den;
}

export function computePerfSummary(
  snapshot: PerfRunSnapshot,
  targetFpsOverride?: number
): PerfComputedSummary {
  const { target_fps, budget_ms, hitch_threshold_ms } = resolvePerfThresholds(snapshot, targetFpsOverride);
  const frames = (snapshot.frames || []).filter(
    (f) => f && typeof f.frame_ms === 'number' && Number.isFinite(f.frame_ms) && f.frame_ms >= 0
  );

  if (frames.length === 0) {
    const s = snapshot.summary || {};
    const avg_ms = typeof s.avg_ms === 'number' && Number.isFinite(s.avg_ms) ? s.avg_ms : 0;
    const p95_ms = typeof s.p95_ms === 'number' && Number.isFinite(s.p95_ms) ? s.p95_ms : avg_ms;
    const p99_ms = typeof s.p99_ms === 'number' && Number.isFinite(s.p99_ms) ? s.p99_ms : p95_ms;
    const max_ms = typeof s.max_ms === 'number' && Number.isFinite(s.max_ms) ? s.max_ms : p99_ms;
    const frame_count = typeof s.frame_count === 'number' ? s.frame_count : 0;
    const hitch_count = typeof s.hitch_count === 'number' ? s.hitch_count : 0;
    return {
      frame_count,
      duration_s: snapshot.duration_s ?? s.duration_s ?? 0,
      target_fps,
      budget_ms: round2(budget_ms),
      hitch_threshold_ms: round2(hitch_threshold_ms),
      avg_ms: round2(avg_ms),
      avg_fps: typeof s.avg_fps === 'number' ? round2(s.avg_fps) : avg_ms > 0 ? round2(1000 / avg_ms) : 0,
      p50_ms: round2(typeof s.p50_ms === 'number' ? s.p50_ms : avg_ms),
      p95_ms: round2(p95_ms),
      p99_ms: round2(p99_ms),
      max_ms: round2(max_ms),
      one_pct_low_fps:
        typeof s.one_pct_low_fps === 'number'
          ? round2(s.one_pct_low_fps)
          : p99_ms > 0
            ? round2(1000 / p99_ms)
            : 0,
      hitch_count,
      hitch_rate: typeof s.hitch_rate === 'number' ? s.hitch_rate : frame_count > 0 ? hitch_count / frame_count : 0,
      over_budget_rate: typeof s.over_budget_rate === 'number' ? s.over_budget_rate : 0,
      peak_entities: s.peak_entities,
      peak_draw_calls: s.peak_draw_calls,
      peak_particles: s.peak_particles,
      peak_triangles: s.peak_triangles,
      peak_mem_mb: s.peak_mem_mb,
      mem_slope_mb_per_min: s.mem_slope_mb_per_min,
    };
  }

  const msValues = frames.map((f) => f.frame_ms);
  const sorted = [...msValues].sort((a, b) => a - b);
  let sumMs = 0;
  let hitchCount = 0;
  let overBudgetCount = 0;
  let peakEntities: number | undefined;
  let peakDrawCalls: number | undefined;
  let peakParticles: number | undefined;
  let peakTriangles: number | undefined;
  let peakMem: number | undefined;

  const memTsSec: number[] = [];
  const memVals: number[] = [];

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    sumMs += f.frame_ms;
    if (f.frame_ms >= hitch_threshold_ms) hitchCount++;
    if (f.frame_ms > budget_ms) overBudgetCount++;
    if (typeof f.entities === 'number' && Number.isFinite(f.entities)) {
      peakEntities = peakEntities === undefined ? f.entities : Math.max(peakEntities, f.entities);
    }
    if (typeof f.draw_calls === 'number' && Number.isFinite(f.draw_calls)) {
      peakDrawCalls = peakDrawCalls === undefined ? f.draw_calls : Math.max(peakDrawCalls, f.draw_calls);
    }
    if (typeof f.particles === 'number' && Number.isFinite(f.particles)) {
      peakParticles = peakParticles === undefined ? f.particles : Math.max(peakParticles, f.particles);
    }
    if (typeof f.triangles === 'number' && Number.isFinite(f.triangles)) {
      peakTriangles = peakTriangles === undefined ? f.triangles : Math.max(peakTriangles, f.triangles);
    }
    if (typeof f.mem_mb === 'number' && Number.isFinite(f.mem_mb)) {
      peakMem = peakMem === undefined ? f.mem_mb : Math.max(peakMem, f.mem_mb);
      const tMs = typeof f.t_ms === 'number' && Number.isFinite(f.t_ms) ? f.t_ms : i * budget_ms;
      memTsSec.push(tMs / 1000);
      memVals.push(f.mem_mb);
    }
  }

  const avgMs = sumMs / frames.length;
  const p50 = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  const p99 = percentile(sorted, 0.99);
  const maxMs = sorted[sorted.length - 1];

  // 1% low FPS = 1000 / mean(slowest 1% of frames)
  const worstCount = Math.max(1, Math.ceil(sorted.length * 0.01));
  let worstSum = 0;
  for (let i = sorted.length - worstCount; i < sorted.length; i++) {
    worstSum += sorted[i];
  }
  const worstAvgMs = worstSum / worstCount;
  const onePctLowFps = worstAvgMs > 0 ? 1000 / worstAvgMs : 0;

  let durationS = snapshot.duration_s;
  if (typeof durationS !== 'number' || !Number.isFinite(durationS) || durationS <= 0) {
    const firstT = frames[0].t_ms;
    const lastT = frames[frames.length - 1].t_ms;
    if (Number.isFinite(firstT) && Number.isFinite(lastT) && lastT > firstT) {
      durationS = (lastT - firstT) / 1000;
    } else {
      durationS = sumMs / 1000;
    }
  }

  let memSlopePerMin: number | undefined;
  if (memTsSec.length >= 6) {
    const spanS = memTsSec[memTsSec.length - 1] - memTsSec[0];
    if (spanS >= 3) {
      const slopePerSec = linearRegressionSlope(memTsSec, memVals);
      if (slopePerSec !== null && Number.isFinite(slopePerSec)) {
        memSlopePerMin = round2(slopePerSec * 60);
      }
    }
  }

  return {
    frame_count: frames.length,
    duration_s: round2(durationS),
    target_fps,
    budget_ms: round2(budget_ms),
    hitch_threshold_ms: round2(hitch_threshold_ms),
    avg_ms: round2(avgMs),
    avg_fps: avgMs > 0 ? round2(1000 / avgMs) : 0,
    p50_ms: round2(p50),
    p95_ms: round2(p95),
    p99_ms: round2(p99),
    max_ms: round2(maxMs),
    one_pct_low_fps: round2(onePctLowFps),
    hitch_count: hitchCount,
    hitch_rate: frames.length > 0 ? hitchCount / frames.length : 0,
    over_budget_rate: frames.length > 0 ? overBudgetCount / frames.length : 0,
    peak_entities: peakEntities,
    peak_draw_calls: peakDrawCalls,
    peak_particles: peakParticles,
    peak_triangles: peakTriangles,
    peak_mem_mb: peakMem !== undefined ? round2(peakMem) : undefined,
    mem_slope_mb_per_min: memSlopePerMin,
  };
}

export function computePhaseBreakdown(
  snapshot: PerfRunSnapshot,
  targetFpsOverride?: number
): PerfPhaseSummary[] {
  const { hitch_threshold_ms } = resolvePerfThresholds(snapshot, targetFpsOverride);
  const frames = snapshot.frames || [];
  const buckets = new Map<string, { all: number[]; spike: number[]; sum: number; spikeSum: number }>();

  let totalFrameMs = 0;
  let validFrames = 0;
  for (const f of frames) {
    if (!f || typeof f.frame_ms !== 'number' || !Number.isFinite(f.frame_ms)) continue;
    totalFrameMs += f.frame_ms;
    validFrames++;
    if (!f.phases || typeof f.phases !== 'object') continue;
    const isSpike = f.frame_ms >= hitch_threshold_ms;
    for (const [name, rawVal] of Object.entries(f.phases)) {
      if (typeof rawVal !== 'number' || !Number.isFinite(rawVal) || rawVal < 0) continue;
      let b = buckets.get(name);
      if (!b) {
        b = { all: [], spike: [], sum: 0, spikeSum: 0 };
        buckets.set(name, b);
      }
      b.all.push(rawVal);
      b.sum += rawVal;
      if (isSpike) {
        b.spike.push(rawVal);
        b.spikeSum += rawVal;
      }
    }
  }

  if (buckets.size === 0 && Array.isArray(snapshot.phases) && snapshot.phases.length > 0) {
    const avgFrame = snapshot.summary?.avg_ms || snapshot.phases.reduce((a, p) => a + (p.avg_ms || 0), 0);
    return snapshot.phases
      .map((p) => ({
        name: p.name,
        avg_ms: round2(p.avg_ms),
        p95_ms: round2(p.p95_ms ?? p.avg_ms),
        max_ms: round2(p.max_ms ?? p.p95_ms ?? p.avg_ms),
        spike_avg_ms: round2(p.spike_avg_ms ?? p.p95_ms ?? p.avg_ms),
        pct_of_frame:
          typeof p.pct_of_frame === 'number'
            ? round2(p.pct_of_frame)
            : avgFrame > 0
              ? round2((p.avg_ms / avgFrame) * 100)
              : 0,
        samples: snapshot.summary?.frame_count ?? 0,
      }))
      .sort((a, b) => b.avg_ms - a.avg_ms);
  }

  const avgFrameMs = validFrames > 0 ? totalFrameMs / validFrames : 0;
  const out: PerfPhaseSummary[] = [];
  for (const [name, b] of buckets.entries()) {
    const sorted = [...b.all].sort((a, c) => a - c);
    const avg = b.sum / b.all.length;
    const p95 = percentile(sorted, 0.95);
    const max = sorted[sorted.length - 1];
    const spikeAvg = b.spike.length > 0 ? b.spikeSum / b.spike.length : avg;
    out.push({
      name,
      avg_ms: round2(avg),
      p95_ms: round2(p95),
      max_ms: round2(max),
      spike_avg_ms: round2(spikeAvg),
      pct_of_frame: avgFrameMs > 0 ? round2((avg / avgFrameMs) * 100) : 0,
      samples: b.all.length,
    });
  }

  out.sort((a, b) => b.avg_ms - a.avg_ms || b.spike_avg_ms - a.spike_avg_ms);
  return out;
}

export function computeZoneBreakdown(
  snapshot: PerfRunSnapshot,
  targetFpsOverride?: number
): PerfZoneSummary[] {
  const { hitch_threshold_ms } = resolvePerfThresholds(snapshot, targetFpsOverride);
  const frames = snapshot.frames || [];
  const groups = new Map<string, { ms: number[]; hitches: number; phaseSums: Map<string, number> }>();

  for (const f of frames) {
    if (!f || typeof f.frame_ms !== 'number' || !Number.isFinite(f.frame_ms)) continue;
    const zoneId = (f.room_id || f.scene || '').trim();
    if (!zoneId) continue;
    let g = groups.get(zoneId);
    if (!g) {
      g = { ms: [], hitches: 0, phaseSums: new Map() };
      groups.set(zoneId, g);
    }
    g.ms.push(f.frame_ms);
    if (f.frame_ms >= hitch_threshold_ms) g.hitches++;
    if (f.phases) {
      for (const [pName, pVal] of Object.entries(f.phases)) {
        if (typeof pVal === 'number' && Number.isFinite(pVal)) {
          g.phaseSums.set(pName, (g.phaseSums.get(pName) || 0) + pVal);
        }
      }
    }
  }

  if (groups.size === 0 && Array.isArray(snapshot.zones) && snapshot.zones.length > 0) {
    return [...snapshot.zones].sort((a, b) => b.p95_ms - a.p95_ms);
  }

  const out: PerfZoneSummary[] = [];
  for (const [id, g] of groups.entries()) {
    const sorted = [...g.ms].sort((a, b) => a - b);
    const sum = g.ms.reduce((a, b) => a + b, 0);
    let topPhase: string | undefined;
    let topPhaseVal = -1;
    for (const [pName, pSum] of g.phaseSums.entries()) {
      if (pSum > topPhaseVal) {
        topPhaseVal = pSum;
        topPhase = pName;
      }
    }
    out.push({
      id,
      frames: g.ms.length,
      avg_ms: round2(sum / g.ms.length),
      p95_ms: round2(percentile(sorted, 0.95)),
      max_ms: round2(sorted[sorted.length - 1]),
      hitches: g.hitches,
      top_phase: topPhase,
    });
  }
  out.sort((a, b) => b.p95_ms - a.p95_ms || b.hitches - a.hitches);
  return out;
}

export function extractWorstHitches(
  snapshot: PerfRunSnapshot,
  limit = 30,
  targetFpsOverride?: number
): PerfHitchSample[] {
  const { budget_ms, hitch_threshold_ms } = resolvePerfThresholds(snapshot, targetFpsOverride);
  const frames = snapshot.frames || [];
  const hitches: PerfHitchSample[] = [];

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f || typeof f.frame_ms !== 'number' || f.frame_ms < hitch_threshold_ms) continue;
    let topPhase: string | undefined;
    let topPhaseMs: number | undefined;
    if (f.phases) {
      for (const [k, v] of Object.entries(f.phases)) {
        if (typeof v === 'number' && Number.isFinite(v) && (topPhaseMs === undefined || v > topPhaseMs)) {
          topPhase = k;
          topPhaseMs = round2(v);
        }
      }
    }
    hitches.push({
      index: i,
      t_ms: round2(f.t_ms),
      frame_ms: round2(f.frame_ms),
      over_budget_ms: round2(Math.max(0, f.frame_ms - budget_ms)),
      top_phase: topPhase,
      top_phase_ms: topPhaseMs,
      phases: f.phases,
      entities: f.entities,
      draw_calls: f.draw_calls,
      particles: f.particles,
      triangles: f.triangles,
      mem_mb: f.mem_mb,
      scene: f.scene,
      room_id: f.room_id,
      events: f.events,
    });
  }

  hitches.sort((a, b) => b.frame_ms - a.frame_ms);
  return hitches.slice(0, limit);
}

export function computeCorrelations(snapshot: PerfRunSnapshot): PerfCorrelation[] {
  const frames = snapshot.frames || [];
  const metrics: PerfCounterMetric[] = ['entities', 'draw_calls', 'particles', 'triangles', 'mem_mb'];
  const out: PerfCorrelation[] = [];

  for (const metric of metrics) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const f of frames) {
      const x = f[metric];
      if (typeof x === 'number' && Number.isFinite(x) && typeof f.frame_ms === 'number' && Number.isFinite(f.frame_ms)) {
        xs.push(x);
        ys.push(f.frame_ms);
      }
    }
    if (xs.length < 5) continue;
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    if (maxX - minX <= 1e-9) continue;

    const n = xs.length;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let cov = 0;
    let vx = 0;
    let vy = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - mx;
      const dy = ys[i] - my;
      cov += dx * dy;
      vx += dx * dx;
      vy += dy * dy;
    }
    if (vx <= 1e-9 || vy <= 1e-9) continue;
    const r = cov / Math.sqrt(vx * vy);
    const slope = cov / vx;
    out.push({
      metric,
      label: COUNTER_LABELS[metric],
      r: round2(r),
      samples: n,
      slope: Math.round(slope * 10000) / 10000,
      minX: round2(minX),
      maxX: round2(maxX),
    });
  }

  out.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
  return out;
}

export function derivePerfAlerts(
  snapshot: PerfRunSnapshot,
  targetFpsOverride?: number
): PerfAlert[] {
  const summary = computePerfSummary(snapshot, targetFpsOverride);
  const phases = computePhaseBreakdown(snapshot, targetFpsOverride);
  const zones = computeZoneBreakdown(snapshot, targetFpsOverride);
  const correlations = computeCorrelations(snapshot);
  const alerts: PerfAlert[] = [];
  const label = snapshot.label || 'run';

  if (summary.frame_count === 0 && summary.avg_ms === 0) return alerts;

  if (summary.p95_ms > summary.budget_ms * 1.25) {
    alerts.push({
      id: 'p95_over_budget',
      severity: 'critical',
      kind: 'budget',
      title: `P95 frame time (${summary.p95_ms} ms) exceeds ${summary.target_fps} FPS budget`,
      detail: `Budget is ${summary.budget_ms} ms; P95 is ${summary.p95_ms} ms and 1% low is ${summary.one_pct_low_fps} fps.`,
      targetKey: `${label}::budget::p95`,
    });
  } else if (summary.p99_ms > summary.budget_ms * 1.15) {
    alerts.push({
      id: 'p99_over_budget',
      severity: 'warn',
      kind: 'budget',
      title: `P99 frame time (${summary.p99_ms} ms) exceeds ${summary.target_fps} FPS budget`,
      detail: `Average is smooth (${summary.avg_ms} ms), but tail frames reach ${summary.p99_ms} ms (max ${summary.max_ms} ms).`,
      targetKey: `${label}::budget::p99`,
    });
  }

  if (summary.hitch_count > 0 && summary.hitch_rate >= 0.02) {
    alerts.push({
      id: 'hitch_rate',
      severity: summary.hitch_rate >= 0.06 ? 'critical' : 'warn',
      kind: 'hitch',
      title: `${summary.hitch_count} hitch frames (${(summary.hitch_rate * 100).toFixed(1)}% ≥ ${summary.hitch_threshold_ms} ms)`,
      detail: `Worst frame peaked at ${summary.max_ms} ms (${round2(summary.max_ms - summary.budget_ms)} ms over budget).`,
      targetKey: `${label}::hitches`,
    });
  }

  // Flag phases that balloon disproportionately during hitches
  if (summary.hitch_count > 0) {
    for (const ph of phases) {
      if (ph.spike_avg_ms >= 5 && ph.avg_ms > 0.2 && ph.spike_avg_ms / ph.avg_ms >= 2.2) {
        const mult = round2(ph.spike_avg_ms / ph.avg_ms);
        alerts.push({
          id: `phase_spike_${ph.name}`,
          severity: ph.spike_avg_ms >= summary.budget_ms * 0.5 ? 'critical' : 'warn',
          kind: 'phase',
          title: `Phase "${ph.name}" spikes ${mult}× during hitches`,
          detail: `Normally ${ph.avg_ms} ms avg, jumps to ${ph.spike_avg_ms} ms during hitch frames (max ${ph.max_ms} ms).`,
          targetKey: `${label}::phase::${ph.name}`,
        });
      }
    }
  }

  // Flag dominant phase consuming >45% of frame when over budget
  const topPhase = phases[0];
  if (topPhase && topPhase.pct_of_frame >= 45 && summary.p95_ms > summary.budget_ms) {
    alerts.push({
      id: `phase_dominant_${topPhase.name}`,
      severity: 'warn',
      kind: 'phase',
      title: `"${topPhase.name}" consumes ${topPhase.pct_of_frame}% of total frame time`,
      detail: `Averaging ${topPhase.avg_ms} ms (P95 ${topPhase.p95_ms} ms) — primary optimization lever.`,
      targetKey: `${label}::phase::${topPhase.name}`,
    });
  }

  // Memory leak slope alert
  if (
    typeof summary.mem_slope_mb_per_min === 'number' &&
    summary.mem_slope_mb_per_min >= 2.0 &&
    summary.duration_s >= 5
  ) {
    alerts.push({
      id: 'mem_slope',
      severity: summary.mem_slope_mb_per_min >= 10 ? 'critical' : 'warn',
      kind: 'memory',
      title: `Memory trending upward (+${summary.mem_slope_mb_per_min} MB/min)`,
      detail: `Peak memory reached ${summary.peak_mem_mb ?? '—'} MB across ${summary.duration_s}s — check for leaked allocations or unfreed caches.`,
      targetKey: `${label}::memory::slope`,
    });
  }

  // Strong counter correlation alert
  const topCorr = correlations.find((c) => c.r >= 0.7);
  if (topCorr && summary.p95_ms > summary.budget_ms) {
    alerts.push({
      id: `corr_${topCorr.metric}`,
      severity: 'info',
      kind: 'correlation',
      title: `Frame time strongly tracks ${topCorr.label} (r = ${topCorr.r})`,
      detail: `${topCorr.label} ranged ${topCorr.minX}–${topCorr.maxX} (+${round2(topCorr.slope * 100)} ms per 100 ${topCorr.label.toLowerCase()}).`,
      targetKey: `${label}::correlation::${topCorr.metric}`,
    });
  }

  // Slow zone outlier
  if (zones.length >= 2) {
    const worstZone = zones[0];
    if (worstZone.p95_ms > summary.budget_ms * 1.15) {
      alerts.push({
        id: `zone_${worstZone.id}`,
        severity: worstZone.p95_ms > summary.budget_ms * 1.4 ? 'critical' : 'warn',
        kind: 'zone',
        title: `Zone "${worstZone.id}" is hottest (P95 ${worstZone.p95_ms} ms)`,
        detail: `${worstZone.hitches} hitches across ${worstZone.frames} frames${worstZone.top_phase ? ` · top phase: ${worstZone.top_phase}` : ''}.`,
        targetKey: `${label}::zone::${worstZone.id}`,
      });
    }
  }

  return alerts;
}

export function diffPerfRuns(
  current: PerfRunSnapshot,
  baseline: PerfRunSnapshot,
  targetFpsOverride?: number
): PerfDiffResult {
  const currentSummary = computePerfSummary(current, targetFpsOverride);
  const baselineSummary = computePerfSummary(baseline, targetFpsOverride);

  const curPhases = new Map(computePhaseBreakdown(current, targetFpsOverride).map((p) => [p.name, p]));
  const basePhases = new Map(computePhaseBreakdown(baseline, targetFpsOverride).map((p) => [p.name, p]));
  const allPhaseNames = Array.from(new Set([...curPhases.keys(), ...basePhases.keys()]));

  const phaseDeltas: PerfPhaseDelta[] = allPhaseNames
    .map((name) => {
      const c = curPhases.get(name);
      const b = basePhases.get(name);
      const cAvg = c?.avg_ms ?? 0;
      const bAvg = b?.avg_ms ?? 0;
      const cP95 = c?.p95_ms ?? 0;
      const bP95 = b?.p95_ms ?? 0;
      return {
        name,
        current_avg_ms: round2(cAvg),
        baseline_avg_ms: round2(bAvg),
        delta_avg_ms: round2(cAvg - bAvg),
        current_p95_ms: round2(cP95),
        baseline_p95_ms: round2(bP95),
        delta_p95_ms: round2(cP95 - bP95),
      };
    })
    .sort((a, b) => Math.abs(b.delta_avg_ms) - Math.abs(a.delta_avg_ms));

  const curZones = new Map(computeZoneBreakdown(current, targetFpsOverride).map((z) => [z.id, z]));
  const baseZones = new Map(computeZoneBreakdown(baseline, targetFpsOverride).map((z) => [z.id, z]));
  const allZoneIds = Array.from(new Set([...curZones.keys(), ...baseZones.keys()]));

  const zoneDeltas: PerfZoneDelta[] = allZoneIds
    .map((id) => {
      const c = curZones.get(id);
      const b = baseZones.get(id);
      const cP95 = c?.p95_ms ?? 0;
      const bP95 = b?.p95_ms ?? 0;
      const cH = c?.hitches ?? 0;
      const bH = b?.hitches ?? 0;
      return {
        id,
        current_p95_ms: round2(cP95),
        baseline_p95_ms: round2(bP95),
        delta_p95_ms: round2(cP95 - bP95),
        current_hitches: cH,
        baseline_hitches: bH,
        delta_hitches: cH - bH,
      };
    })
    .sort((a, b) => Math.abs(b.delta_p95_ms) - Math.abs(a.delta_p95_ms));

  return {
    currentSummary,
    baselineSummary,
    deltas: {
      avg_ms: round2(currentSummary.avg_ms - baselineSummary.avg_ms),
      p95_ms: round2(currentSummary.p95_ms - baselineSummary.p95_ms),
      p99_ms: round2(currentSummary.p99_ms - baselineSummary.p99_ms),
      one_pct_low_fps: round2(currentSummary.one_pct_low_fps - baselineSummary.one_pct_low_fps),
      hitch_count: currentSummary.hitch_count - baselineSummary.hitch_count,
      hitch_rate: currentSummary.hitch_rate - baselineSummary.hitch_rate,
      peak_mem_mb:
        currentSummary.peak_mem_mb !== undefined && baselineSummary.peak_mem_mb !== undefined
          ? round2(currentSummary.peak_mem_mb - baselineSummary.peak_mem_mb)
          : null,
      peak_draw_calls:
        currentSummary.peak_draw_calls !== undefined && baselineSummary.peak_draw_calls !== undefined
          ? Math.round(currentSummary.peak_draw_calls - baselineSummary.peak_draw_calls)
          : null,
    },
    phaseDeltas,
    zoneDeltas,
  };
}

/**
 * Downsample long frame histories into visual buckets while preserving the peak
 * frame_ms (and that peak frame's phases/index) in each bucket so hitches never disappear.
 */
export interface TimelineBar {
  bucketIndex: number;
  frameIndex: number;
  t_ms: number;
  frame_ms: number;
  avg_ms: number;
  phases?: Record<string, number>;
  sample: PerfFrameSample;
}

export function downsampleTimelineFrames(frames: PerfFrameSample[], maxBars = 360): TimelineBar[] {
  if (frames.length === 0) return [];
  if (frames.length <= maxBars) {
    return frames.map((f, idx) => ({
      bucketIndex: idx,
      frameIndex: idx,
      t_ms: f.t_ms,
      frame_ms: f.frame_ms,
      avg_ms: f.frame_ms,
      phases: f.phases,
      sample: f,
    }));
  }
  const bucketSize = frames.length / maxBars;
  const bars: TimelineBar[] = [];
  for (let b = 0; b < maxBars; b++) {
    const start = Math.floor(b * bucketSize);
    const end = Math.min(frames.length, Math.floor((b + 1) * bucketSize));
    if (start >= end) continue;
    let peakIdx = start;
    let sum = 0;
    for (let i = start; i < end; i++) {
      sum += frames[i].frame_ms;
      if (frames[i].frame_ms > frames[peakIdx].frame_ms) {
        peakIdx = i;
      }
    }
    const peak = frames[peakIdx];
    bars.push({
      bucketIndex: b,
      frameIndex: peakIdx,
      t_ms: peak.t_ms,
      frame_ms: peak.frame_ms,
      avg_ms: round2(sum / (end - start)),
      phases: peak.phases,
      sample: peak,
    });
  }
  return bars;
}
