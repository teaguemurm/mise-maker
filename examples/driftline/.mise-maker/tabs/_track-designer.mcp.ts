/**
 * Server-side MCP computed summary companion for `.mise-maker/tabs/track-designer.tsx`.
 * Exposed automatically via `custom_tabs_inspect` so coding agents receive circuit
 * geometry telemetry, tight-corner / choke-point warnings, and open corner review notes.
 */

interface TrackWaypoint {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  width: number;
  bankingDeg: number;
  isBoostPad?: boolean;
  isCheckpoint?: boolean;
}

interface TrackDoc {
  id?: string;
  name?: string;
  laps?: number;
  waypoints?: TrackWaypoint[];
}

interface HandlingDoc {
  topSpeedKmh?: number;
}

interface SummaryHelperCtx {
  readData: (rel: string) => Promise<unknown>;
  customReviews: Record<string, { status: string; note: string; tags: string[] }>;
}

function cornerAngle(prev: TrackWaypoint, cur: TrackWaypoint, next: TrackWaypoint): number {
  const ax = prev.x - cur.x;
  const az = prev.z - cur.z;
  const bx = next.x - cur.x;
  const bz = next.z - cur.z;
  const mag = Math.hypot(ax, az) * Math.hypot(bx, bz) || 1;
  const cos = Math.max(-1, Math.min(1, (ax * bx + az * bz) / mag));
  return Math.round(180 - (Math.acos(cos) * 180) / Math.PI);
}

export async function summarize(ctx: SummaryHelperCtx) {
  const track = (await ctx.readData('Tracks/coastal_circuit.track.json')) as TrackDoc | null;
  const handling = (await ctx.readData('Tuning/VehicleHandlingConfig.json')) as HandlingDoc | null;
  const wps = Array.isArray(track?.waypoints) ? track.waypoints : [];

  let lapLengthMeters = 0;
  for (let i = 0; i < wps.length; i++) {
    const a = wps[i];
    const b = wps[(i + 1) % wps.length];
    lapLengthMeters += Math.hypot(b.x - a.x, b.z - a.z);
  }
  lapLengthMeters = Math.round(lapLengthMeters);

  const geometryWarnings: Array<{ waypointId: string; name: string; issue: string }> = [];
  let maxTurnDeg = 0;

  for (let i = 0; i < wps.length; i++) {
    const wp = wps[i];
    if (wps.length >= 3) {
      const ang = cornerAngle(wps[(i - 1 + wps.length) % wps.length], wp, wps[(i + 1) % wps.length]);
      if (ang > maxTurnDeg) maxTurnDeg = ang;
      if (ang > 82) {
        geometryWarnings.push({
          waypointId: wp.id,
          name: wp.name,
          issue: `Sharp hairpin (${ang} deg turn) — check exit barrier clearance and drift grip.`,
        });
      }
    }
    if (wp.width < 10) {
      geometryWarnings.push({
        waypointId: wp.id,
        name: wp.name,
        issue: `Narrow road section (${wp.width}m width) — consider widening to >= 10m for overtakes.`,
      });
    }
  }

  const boostPadCount = wps.filter((w) => w.isBoostPad).length;
  const tightestTurnRadiusMeters = Math.max(5.5, Number(((128 - maxTurnDeg) * 0.22).toFixed(1)));
  const avgSpeedMs = ((handling?.topSpeedKmh ?? 185) / 3.6) * 0.68 + boostPadCount * 1.1;
  const estimatedLapSeconds = lapLengthMeters > 0 ? Number((lapLengthMeters / Math.max(12, avgSpeedMs)).toFixed(1)) : 0;

  const openReviewKeys = Object.entries(ctx.customReviews || {})
    .filter(([, rev]) => rev.status === 'edit' || rev.status === 'redo' || rev.status === 're-review')
    .map(([key]) => key);

  return {
    trackName: track?.name || 'Coastal Circuit',
    waypointCount: wps.length,
    lapLengthMeters,
    boostPadCount,
    tightestTurnRadiusMeters,
    estimatedLapSeconds,
    geometryWarnings,
    openReviewKeys,
  };
}
