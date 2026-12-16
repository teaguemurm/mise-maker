import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  computeCorrelations,
  computePerfSummary,
  computePhaseBreakdown,
  computeZoneBreakdown,
  derivePerfAlerts,
  diffPerfRuns,
  downsampleTimelineFrames,
  extractWorstHitches,
} from '../src/shared/perfAnalysis.ts';
import type { PerfFrameSample, PerfRunSnapshot } from '../src/shared/types.ts';
import { loadStudioContextForDir } from './config.ts';
import { type LedgerStateCache, readLedgerSync, updateSectionVerdict } from './ledger.ts';
import {
  auditAssetBudgets,
  deletePerfRun,
  listPerfRuns,
  LivePerfBuffer,
  readGltfStats,
  readPerfRun,
  savePerfRunAtomic,
} from './perf.ts';

function makeTempPerfGame(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-perf-test-'));
  fs.mkdirSync(path.join(dir, 'assets', 'textures'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', 'audio'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', 'models'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'perf'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify({
      project: 'perf-test',
      title: 'Perf Test Game',
      genre: '2d-action-roguelike',
      defaultLevel: 'level_01',
      assetsDir: 'assets',
      dataDir: 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      bevyRemoteUrl: 'http://127.0.0.1:15702',
      tabs: ['assets', 'tuning', 'captures', 'performance', 'pipeline'],
      dataFormat: 'json',
    }),
    'utf-8'
  );
  return dir;
}

function writeFakePngHeader(filePath: string, width: number, height: number): void {
  const buf = Buffer.alloc(32);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length + type
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  fs.writeFileSync(filePath, buf);
}

function writeMinimalGlb(filePath: string, indexCount: number): void {
  const gltf = {
    asset: { version: '2.0' },
    accessors: [{ count: indexCount, componentType: 5123, type: 'SCALAR' }],
    meshes: [{ primitives: [{ indices: 0, mode: 4 }] }],
    images: [{ mimeType: 'image/png' }],
  };
  let jsonStr = JSON.stringify(gltf);
  while (Buffer.byteLength(jsonStr) % 4 !== 0) jsonStr += ' ';
  const jsonBuf = Buffer.from(jsonStr, 'utf-8');
  const totalLen = 12 + 8 + jsonBuf.length;
  const out = Buffer.alloc(totalLen);
  out.write('glTF', 0, 'ascii');
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // 'JSON'
  jsonBuf.copy(out, 20);
  fs.writeFileSync(filePath, out);
}

function buildSampleSnapshot(label: string, spikeScale: number): PerfRunSnapshot {
  const frames: PerfFrameSample[] = [];
  for (let i = 0; i < 60; i++) {
    const isHitch = i === 20 || i === 40 || i === 50;
    const room = i >= 30 ? 'boss_hall' : 'entry_hall';
    const particles = isHitch ? 300 : 20 + i;
    const particleMs = isHitch ? 14 * spikeScale : 1.5 + i * 0.02;
    const renderMs = isHitch ? 9 * spikeScale : 4.2;
    const physicsMs = 2.0;
    const frameMs = physicsMs + particleMs + renderMs;
    frames.push({
      t_ms: i * 200, // 12 seconds total so mem slope triggers cleanly
      frame_ms: Math.round(frameMs * 100) / 100,
      phases: {
        physics: physicsMs,
        particles: Math.round(particleMs * 100) / 100,
        render: Math.round(renderMs * 100) / 100,
      },
      entities: 20 + (isHitch ? 40 : 0),
      draw_calls: 25 + Math.round(particles * 0.2),
      particles,
      mem_mb: Math.round((50 + i * 0.15) * 100) / 100,
      room_id: room,
      ...(isHitch ? { events: ['particle_burst'] } : {}),
    });
  }
  return {
    version: 1,
    label,
    created_at: '2026-04-01T14:00:00Z',
    source: 'benchmark',
    target_fps: 60,
    engine: 'phaser',
    frames,
  };
}

describe('perfAnalysis pure analytics engine', () => {
  it('computes percentiles, 1% low FPS, hitches, phase spike attribution, zones, correlations, alerts & diffs', () => {
    const base = buildSampleSnapshot('baseline', 1.3);
    const opt = buildSampleSnapshot('optimized', 0.45);

    const summary = computePerfSummary(base);
    assert.equal(summary.frame_count, 60);
    assert.equal(summary.hitch_count, 3);
    assert.ok(summary.p95_ms > summary.p50_ms);
    assert.ok(summary.one_pct_low_fps > 0 && summary.one_pct_low_fps < summary.avg_fps);
    assert.ok((summary.mem_slope_mb_per_min ?? 0) > 20, 'memory growth slope should be detected');

    const phases = computePhaseBreakdown(base);
    const ptcl = phases.find((p) => p.name === 'particles');
    assert.ok(ptcl, 'particles phase should exist');
    assert.ok(ptcl.spike_avg_ms > ptcl.avg_ms * 3, 'particles spike_avg_ms should reflect hitch explosion');

    const zones = computeZoneBreakdown(base);
    assert.equal(zones.length, 2);
    assert.equal(zones[0].id, 'boss_hall');

    const hitches = extractWorstHitches(base, 10);
    assert.equal(hitches.length, 3);
    assert.equal(hitches[0].top_phase, 'particles');

    const corrs = computeCorrelations(base);
    const ptclCorr = corrs.find((c) => c.metric === 'particles');
    assert.ok(ptclCorr && ptclCorr.r > 0.9, `expected strong particles correlation, got ${ptclCorr?.r}`);

    const alerts = derivePerfAlerts(base);
    assert.ok(alerts.some((a) => a.kind === 'phase' && a.title.includes('particles')));
    assert.ok(alerts.some((a) => a.kind === 'memory'));

    const diff = diffPerfRuns(opt, base);
    assert.ok(diff.deltas.p95_ms < 0 || diff.deltas.p99_ms < 0, 'optimized run should lower tail latency');
    assert.ok(diff.deltas.hitch_count < 0, 'optimized run should reduce hitches');
    const ptclDelta = diff.phaseDeltas.find((p) => p.name === 'particles');
    assert.ok(ptclDelta && ptclDelta.delta_avg_ms < 0);

    // Peak-preserving downsampling keeps hitch spikes visible
    const bars = downsampleTimelineFrames(base.frames || [], 12);
    assert.equal(bars.length, 12);
    assert.ok(
      Math.max(...bars.map((b) => b.frame_ms)) >= summary.max_ms - 0.01,
      'downsampling must preserve peak frame spike'
    );
  });
});

describe('perf server module: snapshots, live buffer, asset budgets & ledger', () => {
  it('saves, lists, reads, deletes snapshots and blocks path traversal', async () => {
    const dir = makeTempPerfGame();
    try {
      const ctx = loadStudioContextForDir(dir);
      const snap = buildSampleSnapshot('baseline', 1.2);
      const saved = savePerfRunAtomic(ctx, snap, 'baseline');
      assert.match(saved.file, /_baseline\.json$/);

      const list = listPerfRuns(ctx);
      assert.equal(list.length, 1);
      assert.equal(list[0].label, 'baseline');
      assert.equal(list[0].hitch_count, 3);

      const loaded = readPerfRun(ctx, saved.file);
      assert.equal(loaded.frames?.length, 60);

      assert.throws(() => readPerfRun(ctx, '../studio.config.json'), /Invalid performance snapshot/);

      deletePerfRun(ctx, saved.file);
      assert.equal(listPerfRuns(ctx).length, 0);

      // LivePerfBuffer ingest & freezeToSnapshot
      const live = new LivePerfBuffer();
      const ing = live.ingestBatch({
        engine: 'phaser',
        scene: 'stage_01',
        target_fps: 60,
        frames: snap.frames?.slice(0, 25),
      });
      assert.equal(ing.accepted, 25);
      assert.equal(live.getLiveStatus().frame_count, 25);

      const frozen = await live.freezeToSnapshot(ctx, 'from_live');
      assert.match(frozen.file, /_from_live\.json$/);
      assert.equal(listPerfRuns(ctx).length, 1);

      // Ledger persistence for perf_reviews
      const cache: LedgerStateCache = {
        ledger: readLedgerSync(ctx.ledgerPath),
        items: [],
        waveformCache: new Map(),
      };
      const updatedLedger = updateSectionVerdict(ctx, cache, 'perf_reviews', {
        key: 'baseline::phase::particles',
        status: 'edit',
        tags: ['cpu-spike', 'draw-calls'],
        note: 'Batch particle sprites into a single pool.',
      });
      assert.equal(updatedLedger.perf_reviews['baseline::phase::particles'].status, 'edit');
      const reloadedLedger = readLedgerSync(ctx.ledgerPath);
      assert.equal(
        reloadedLedger.perf_reviews['baseline::phase::particles'].note,
        'Batch particle sprites into a single pool.'
      );

      // Snapshot listing stays ordered by created_at even if an older snapshot has a newer mtimeMs on disk
      const perfDir = path.join(dir, 'docs', 'perf');
      const olderFile = path.join(perfDir, '20260401_1400_older.json');
      const newerFile = path.join(perfDir, '20260401_1430_newer.json');
      fs.writeFileSync(
        newerFile,
        JSON.stringify({ ...snap, label: 'newer_run', created_at: '2026-04-01T14:30:00.000Z' }),
        'utf-8'
      );
      fs.writeFileSync(
        olderFile,
        JSON.stringify({ ...snap, label: 'older_run', created_at: '2026-04-01T14:00:00.000Z' }),
        'utf-8'
      );
      const nowSec = Date.now() / 1000;
      fs.utimesSync(newerFile, nowSec - 10, nowSec - 10);
      fs.utimesSync(olderFile, nowSec + 10, nowSec + 10);
      const ordered = listPerfRuns(ctx).filter((r) => r.label === 'older_run' || r.label === 'newer_run');
      assert.deepEqual(
        ordered.map((r) => r.label),
        ['newer_run', 'older_run']
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('audits visual VRAM/NPOT, uncompressed audio, GLB mesh/triangle counts, and dist/ bundle size', () => {
    const dir = makeTempPerfGame();
    try {
      // Oversized NPOT 3000x1500 PNG -> critical VRAM + NPOT warning
      writeFakePngHeader(path.join(dir, 'assets', 'textures', 'huge_bg.png'), 3000, 1500);
      // Small PoT 64x64 PNG -> ok
      writeFakePngHeader(path.join(dir, 'assets', 'textures', 'tile.png'), 64, 64);
      // Heavy uncompressed 3MB WAV -> warn
      fs.writeFileSync(path.join(dir, 'assets', 'audio', 'bgm_uncompressed.wav'), Buffer.alloc(3 * 1024 * 1024));
      // Minimal valid GLB with 60,000 triangles (180,000 indices) -> warn
      const glbPath = path.join(dir, 'assets', 'models', 'boss.glb');
      writeMinimalGlb(glbPath, 180000);
      const glbStats = readGltfStats(glbPath);
      assert.equal(glbStats?.meshCount, 1);
      assert.equal(glbStats?.triangleCount, 60000);
      assert.equal(glbStats?.embeddedImages, 1);

      // Web dist bundle
      fs.writeFileSync(path.join(dir, 'dist', 'bundle.js'), Buffer.alloc(128 * 1024));

      const ctx = loadStudioContextForDir(dir);
      const report = auditAssetBudgets(ctx);
      assert.equal(report.totals.count, 4);
      assert.equal(report.totals.critical_count, 1);
      assert.equal(report.totals.warn_count, 2);
      assert.ok(report.totals.vram_bytes > 20 * 1024 * 1024);

      const huge = report.items.find((i) => i.rel === 'textures/huge_bg.png');
      assert.equal(huge?.severity, 'critical');
      assert.equal(huge?.is_pot, false);
      assert.ok(huge?.warnings.some((w) => w.includes('Oversized')));
      assert.ok(huge?.warnings.some((w) => w.includes('Non-power-of-two')));

      const wav = report.items.find((i) => i.rel === 'audio/bgm_uncompressed.wav');
      assert.equal(wav?.severity, 'warn');

      const glb = report.items.find((i) => i.rel === 'models/boss.glb');
      assert.equal(glb?.severity, 'warn');
      assert.equal(glb?.triangle_count, 60000);

      assert.equal(report.build_outputs.length, 1);
      assert.equal(report.build_outputs[0].path, 'dist');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scopes LivePerfBuffer to activeProject and clears stale frames on scene/engine switch', () => {
    const live = new LivePerfBuffer();
    live.setActiveProject('my-3d-game');

    // Reject foreign project batch
    const foreign = live.ingestBatch({
      project: 'other-game',
      engine: 'phaser',
      scene: 'stage_01',
      frames: [{ t_ms: 0, frame_ms: 8.5 }],
    });
    assert.equal(foreign.accepted, 0);
    assert.equal(foreign.ignored, true);

    // Reject stray bundled demo tab when game isn't running
    const strayDemo = live.ingestBatch(
      { engine: 'three', scene: 'sunstone_keep', frames: [{ t_ms: 0, frame_ms: 8.3 }] },
      { expectedProject: 'my-3d-game', isGameRunning: false }
    );
    assert.equal(strayDemo.accepted, 0);
    assert.equal(strayDemo.ignored, true);

    // Accept active project frames
    const ok1 = live.ingestBatch({
      project: 'my-3d-game',
      engine: 'three',
      scene: 'courtyard',
      frames: [{ t_ms: 0, frame_ms: 9.1 }, { t_ms: 16, frame_ms: 9.4 }],
    });
    assert.equal(ok1.accepted, 2);
    assert.equal(ok1.total_buffered, 2);

    // Switching scenes automatically resets stale frames from prior scene
    const ok2 = live.ingestBatch({
      project: 'my-3d-game',
      engine: 'three',
      scene: 'boss_arena',
      frames: [{ t_ms: 0, frame_ms: 11.2 }],
    });
    assert.equal(ok2.accepted, 1);
    assert.equal(ok2.total_buffered, 1);
    assert.equal(live.getLiveStatus().scene, 'boss_arena');

    // Switching projects clears buffer automatically
    live.setActiveProject('narrative-game');
    assert.equal(live.getLiveStatus().frame_count, 0);

    // Reject stray bundled demo tab (cinder_hop) even while another game IS running
    const strayWhileRunning = live.ingestBatch(
      { engine: 'phaser', scene: 'cinder_hop', frames: [{ t_ms: 0, frame_ms: 8.3 }] },
      { expectedProject: 'ashenvale-chronicles', isGameRunning: true }
    );
    assert.equal(strayWhileRunning.accepted, 0);
    assert.equal(strayWhileRunning.ignored, true);

    // Accept camelCase frame fields (frameMs, drawCalls, t) and count dropped malformed frames
    live.setActiveProject('ashenvale-chronicles');
    const camel = live.ingestBatch(
      {
        project: 'ashenvale-chronicles',
        engine: 'phaser',
        scene: 'ashenvale_town',
        frames: [
          { t: 100, frameMs: 12.5, drawCalls: 34, triangles: 62, entities: 31 },
          { bad: true },
        ],
      },
      { expectedProject: 'ashenvale-chronicles', isGameRunning: true }
    );
    assert.equal(camel.accepted, 1);
    assert.equal(camel.dropped, 1);
    const recent = live.getLiveStatus().recent_frames;
    assert.equal(recent.length, 1);
    assert.equal(recent[0].frame_ms, 12.5);
    assert.equal(recent[0].draw_calls, 34);
    assert.equal(recent[0].entities, 31);
  });
});
