import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  archiveCapture,
  archiveCaptureSession,
  bulkArchiveCaptures,
  bulkDeleteCaptures,
  clearActiveCaptureSession,
  countArchivedSessions,
  deleteCaptureBundle,
  deleteCaptureViewpoint,
  ExternalCaptureFolderWatcher,
  ingestPlaytestCapture,
  ingestPlaytestMedia,
  listCaptureViewpoints,
  listRichCaptures,
  maybeAutoArchiveCapture,
  moveCapturesToSession,
  saveOverviewPng,
  saveReferencePng,
  snapLiveCapture,
  startCaptureSession,
  summarizeCaptureSessions,
  upsertCaptureViewpoint,
} from './captures.ts';
import { buildBrowserBridgeScript } from './browserBridge.ts';
import { DEFAULT_CAPTURE_CONFIG, updateCaptureConfigAtomic, type ResolvedStudioContext } from './config.ts';
import {
  buildOpenReviewQueue,
  type LedgerStateCache,
  readLedgerSync,
  updateCaptureReview,
  upsertCaptureAnnotation,
  writeLedgerAtomic,
} from './ledger.ts';
import { countOpenCaptureIssues } from '../src/shared/reviewQueue.ts';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeCtx(dir: string): ResolvedStudioContext {
  return {
    toolRoot: dir,
    gameDir: dir,
    assetsDir: path.join(dir, 'assets'),
    rawDir: path.join(dir, 'assets', '_raw'),
    stagingDir: path.join(dir, 'assets', '_staging'),
    dataDir: path.join(dir, 'data'),
    capturesDir: path.join(dir, 'docs', 'captures'),
    previewDir: path.join(dir, 'docs', 'previews'),
    ledgerPath: path.join(dir, 'docs', 'review_ledger.json'),
    apiPort: 4174,
    config: {
      project: 'cap-test',
      title: 'Cap Test',
      genre: 'other',
      tabs: ['assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'],
      assetsDir: 'assets',
      dataDir: 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      dataFormat: 'json',
      defaultLevel: 'default',
      bevyRemoteUrl: '',
      capture: { silentHotkey: 'Backslash', pauseHotkey: 'F10', autoFocusNew: true },
    },
  };
}

test('capture sessions: ingest, list, archive/restore with ledger remap, delete & prune empty folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-cap-sessions-'));
  try {
    const ctx = makeCtx(dir);
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };

    const s1 = startCaptureSession(ctx, 'boss-lighting');
    assert.ok(s1.endsWith('_boss-lighting'));

    const cap1 = ingestPlaytestCapture(ctx, {
      pngBase64: TINY_PNG_BASE64,
      namePrefix: 'playtest',
      meta: { level_id: 'arena', source: 'hotkey' },
    });
    assert.equal(cap1.session, s1);
    assert.ok(cap1.rel.startsWith(`${s1}/`));

    // Attach a ledger review to cap1
    const ledger = readLedgerSync(ctx.ledgerPath);
    ledger.capture_reviews[cap1.rel] = {
      status: 'edit',
      tags: ['lighting'],
      note: 'Too bright',
      annotations: [],
      updated_at: new Date().toISOString(),
    };
    writeLedgerAtomic(ctx.ledgerPath, ledger);

    const listed = listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath));
    assert.equal(listed.length, 1);
    assert.equal(listed[0].session, s1);
    assert.equal(listed[0].archived, false);

    const summaries = summarizeCaptureSessions(ctx, listed);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].active, true);
    assert.equal(summaries[0].openCount, 1);

    // Archive session -> moves folder to _archive/, remaps ledger key, and excludes from active open queue
    archiveCaptureSession(ctx, cache, s1, true);
    assert.equal(countArchivedSessions(ctx), 1);
    assert.equal(listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath)).length, 0);
    assert.equal(buildOpenReviewQueue(readLedgerSync(ctx.ledgerPath), 'captures').counts.capture_reviews, 0);

    const withArch = listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath), { includeArchived: true });
    assert.equal(withArch.length, 1);
    assert.equal(withArch[0].archived, true);
    assert.equal(withArch[0].rel, `_archive/${cap1.rel}`);
    assert.equal(withArch[0].review.note, 'Too bright');

    // Restore session -> remaps back and re-enters active open queue
    archiveCaptureSession(ctx, cache, s1, false);
    assert.equal(countArchivedSessions(ctx), 0);
    assert.equal(buildOpenReviewQueue(readLedgerSync(ctx.ledgerPath), 'captures').counts.capture_reviews, 1);
    const restored = listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath));
    assert.equal(restored.length, 1);
    assert.equal(restored[0].rel, cap1.rel);
    assert.equal(restored[0].review.note, 'Too bright');

    // Traversal rejection on delete
    assert.throws(() => deleteCaptureBundle(ctx, cache, '../evil.png'));
    assert.throws(() => deleteCaptureBundle(ctx, cache, '_crops/a.png'));
    assert.throws(() => deleteCaptureBundle(ctx, cache, 'flat.png'));

    // Delete last capture prunes empty session folder
    deleteCaptureBundle(ctx, cache, cap1.rel);
    assert.equal(fs.existsSync(path.join(ctx.capturesDir, s1)), false);
    clearActiveCaptureSession(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('captures preserve full Unity/custom metadata, ingest .mp4/.webm videos, and persist annotation timestamp_sec', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-cap-video-meta-'));
  try {
    const ctx = makeCtx(dir);
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };

    const s1 = startCaptureSession(ctx, 'unity-playtest');

    // 1. Ingest PNG with rich Unity metadata + custom extra fields
    const imgCap = ingestPlaytestCapture(ctx, {
      pngBase64: TINY_PNG_BASE64,
      namePrefix: 'Boss_Cathedral',
      meta: {
        engine: 'Unity 6000.0.28f1',
        scene: 'Boss_Cathedral',
        level_id: 'Boss_Cathedral',
        viewport: { width: 1920, height: 1080 },
        camera: { position: [16.2, 6.8, -11.5], rotation: [15, 0, 0], fov: 60 },
        player: { world_pos: [12.4, 0.9, -4.1], hp: 64, max_hp: 100 },
        extra: { phase: 2, boss_ai: 'lunge' },
      },
    });
    assert.equal(imgCap.meta?.engine, 'Unity 6000.0.28f1');
    assert.equal(imgCap.meta?.scene, 'Boss_Cathedral');
    assert.deepEqual(imgCap.meta?.extra, { phase: 2, boss_ai: 'lunge' });

    // 2. Ingest binary MP4 video clip with metadata
    const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const vidCap = ingestPlaytestMedia(ctx, {
      filename: 'boss_dodge_clip.mp4',
      buffer: fakeMp4,
      session: s1,
      meta: {
        engine: 'Unity 6000.0.28f1',
        scene: 'Boss_Cathedral',
        duration_sec: 8.0,
        fps: 60,
        extra: { build: 'dev-42' },
      },
    });
    assert.equal(vidCap.mediaType, 'video');
    assert.match(vidCap.rel, /\.mp4$/);

    // 3. Persist timestamped annotation on the video capture
    const { annotation } = upsertCaptureAnnotation(ctx, cache, {
      rel: vidCap.rel,
      annotation: {
        crop: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 },
        timestamp_sec: 3.42,
        category: 'collision',
        tags: ['hitbox'],
        note: 'Sword connects 2 frames early',
        status: 'open',
      },
    });
    assert.equal(annotation.timestamp_sec, 3.42);

    // 4. listRichCaptures returns both image and video with preserved metadata & timestamp_sec
    const listed = listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath));
    assert.equal(listed.length, 2);
    const listedImg = listed.find((c) => c.rel === imgCap.rel);
    const listedVid = listed.find((c) => c.rel === vidCap.rel);
    assert.equal(listedImg?.mediaType, 'image');
    assert.equal(listedImg?.meta?.engine, 'Unity 6000.0.28f1');
    assert.deepEqual(listedImg?.meta?.extra, { phase: 2, boss_ai: 'lunge' });
    assert.equal(listedVid?.mediaType, 'video');
    assert.equal(listedVid?.meta?.duration_sec, 8.0);
    assert.equal(listedVid?.review.annotations[0]?.timestamp_sec, 3.42);

    // 5. Delete video capture bundle cleanly
    deleteCaptureBundle(ctx, cache, vidCap.rel);
    assert.equal(listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath)).length, 1);
    clearActiveCaptureSession(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('single capture archive/restore moves media + metadata, remaps ledger, and merges with session archive', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-cap-single-arch-'));
  try {
    const ctx = makeCtx(dir);
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };

    const s1 = startCaptureSession(ctx, 'combat-pass');
    const cap1 = ingestPlaytestCapture(ctx, {
      pngBase64: TINY_PNG_BASE64,
      namePrefix: 'shot_a',
      meta: { level_id: 'arena', source: 'hotkey' },
    });
    const cap2 = ingestPlaytestCapture(ctx, {
      pngBase64: TINY_PNG_BASE64,
      namePrefix: 'shot_b',
      meta: { level_id: 'arena', source: 'hotkey' },
    });

    const ledger = readLedgerSync(ctx.ledgerPath);
    ledger.capture_reviews[cap1.rel] = {
      status: 're-review',
      tags: ['lighting'],
      note: 'Check rim light',
      annotations: [],
      updated_at: new Date().toISOString(),
    };
    writeLedgerAtomic(ctx.ledgerPath, ledger);

    // Archive only cap1 -> cap2 stays active, cap1 moves to _archive/<session>/ with its .meta.json
    const archRes = archiveCapture(ctx, cache, cap1.rel, true);
    assert.equal(archRes.rel, `_archive/${cap1.rel}`);
    assert.equal(archRes.ledger.capture_reviews[cap1.rel], undefined);
    assert.equal(archRes.ledger.capture_reviews[archRes.rel]?.note, 'Check rim light');
    assert.equal(countArchivedSessions(ctx), 1);

    const activeOnly = listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath));
    assert.deepEqual(
      activeOnly.map((c) => c.rel),
      [cap2.rel]
    );

    const allCaps = listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath), { includeArchived: true });
    const archivedCap1 = allCaps.find((c) => c.rel === archRes.rel);
    assert.ok(archivedCap1);
    assert.equal(archivedCap1?.archived, true);
    assert.equal(archivedCap1?.meta?.level_id, 'arena');

    // Archiving the remaining session merges cap2 into existing _archive/<session>/ without 409 conflict
    archiveCaptureSession(ctx, cache, s1, true);
    assert.equal(listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath)).length, 0);
    assert.equal(listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath), { includeArchived: true }).length, 2);

    // Restoring single capture moves cap1 back to active session while cap2 stays archived
    const restRes = archiveCapture(ctx, cache, archRes.rel, false);
    assert.equal(restRes.rel, cap1.rel);
    assert.equal(
      listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath)).map((c) => c.rel).join(','),
      cap1.rel
    );
    assert.equal(countArchivedSessions(ctx), 1);

    clearActiveCaptureSession(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ExternalCaptureFolderWatcher skips pre-existing clips, auto-ingests new stabilized clips, and supports explicit import', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-watch-game-'));
  const obsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-obs-clips-'));
  let watcher: ExternalCaptureFolderWatcher | null = null;
  try {
    // Pre-existing recording present BEFORE watching starts — must NOT be auto-imported
    const preExistingMp4 = path.join(obsDir, 'old_recording.mp4');
    fs.writeFileSync(preExistingMp4, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]));

    const ctx = makeCtx(dir);
    ctx.config.capture.watchDir = obsDir;
    fs.mkdirSync(ctx.capturesDir, { recursive: true });
    fs.mkdirSync(path.dirname(ctx.ledgerPath), { recursive: true });
    writeLedgerAtomic(ctx.ledgerPath, readLedgerSync(ctx.ledgerPath));

    const ingestedRels: string[] = [];
    watcher = new ExternalCaptureFolderWatcher(ctx, {
      stabilityMs: 50,
      pollIntervalMs: 80,
      onIngested: (_c, ing) => ingestedRels.push(ing.rel),
    });

    const initialStatus = watcher.getStatus();
    assert.equal(initialStatus.configured, true);
    assert.equal(initialStatus.active, true);
    assert.equal(initialStatus.existingMediaCount, 1);
    assert.equal(initialStatus.ingestedCount, 0);

    // Wait briefly and confirm pre-existing clip was NOT auto-imported
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(ingestedRels.length, 0);

    // Drop a brand-new OBS clip into obsDir -> should stabilize & auto-ingest
    const newClipPath = path.join(obsDir, 'boss_fight_replay.mp4');
    fs.writeFileSync(newClipPath, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));

    const deadline = Date.now() + 2500;
    while (ingestedRels.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(ingestedRels.length, 1, 'expected new OBS clip to be auto-ingested');
    assert.match(ingestedRels[0], /boss_fight_replay.*\.mp4$/);

    const listed = listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath));
    assert.equal(listed.length, 1);
    assert.equal(listed[0].meta?.source, 'watch_folder');
    assert.equal(watcher.getStatus().ingestedCount, 1);

    // Explicit opt-in import pulls latest clip on demand
    const manual = watcher.importRecentExisting(1);
    assert.equal(manual.imported.length, 1);
    assert.equal(watcher.getStatus().ingestedCount, 2);

    clearActiveCaptureSession(dir);
  } finally {
    watcher?.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(obsDir, { recursive: true, force: true });
  }
});

test('capture config defaults includeUi to true and persists updates atomically', () => {
  assert.equal(DEFAULT_CAPTURE_CONFIG.includeUi, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-cap-cfg-'));
  const ctx = makeCtx(dir);
  try {
    fs.writeFileSync(path.join(dir, 'studio.config.json'), JSON.stringify(ctx.config, null, 2));
    const updatedOff = updateCaptureConfigAtomic(ctx, { includeUi: false });
    assert.equal(updatedOff.includeUi, false);
    assert.equal(ctx.config.capture.includeUi, false);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'studio.config.json'), 'utf-8')) as {
      capture: { includeUi?: boolean };
    };
    assert.equal(saved.capture.includeUi, false);

    const updatedOn = updateCaptureConfigAtomic(ctx, { includeUi: true });
    assert.equal(updatedOn.includeUi, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('snapLiveCapture forwards includeUi=true by default and respects explicit override', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-cap-snap-'));
  const ctx = makeCtx(dir);
  try {
    let seenParams: { pause: boolean; namePrefix: string; includeUi: boolean } | null = null;
    await snapLiveCapture(ctx, {
      pause: false,
      namePrefix: 'verify',
      requestWebCapture: async (p) => {
        seenParams = p;
        return { ok: true, rel: '2026-12-17_22-00/verify.png', meta: null };
      },
    });
    assert.deepEqual(seenParams, { pause: false, namePrefix: 'verify', includeUi: true });

    await snapLiveCapture(ctx, {
      pause: true,
      namePrefix: 'clean',
      includeUi: false,
      requestWebCapture: async (p) => {
        seenParams = p;
        return { ok: true, rel: '2026-12-17_22-00/clean.png', meta: null };
      },
    });
    assert.deepEqual(seenParams, { pause: true, namePrefix: 'clean', includeUi: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildBrowserBridgeScript exposes UI-included capture and Shadow DOM popup helper', () => {
  const js = buildBrowserBridgeScript();
  assert.ok(js.includes('export async function captureViewportPng'));
  assert.ok(js.includes('export function showCapturePopup'));
  assert.ok(js.includes('export async function fetchCaptureConfig'));
  assert.ok(js.includes('export async function captureAndUpload'));
  assert.ok(js.includes('data-mise-overlay'));
  assert.ok(js.includes('attachShadow'));
  assert.ok(js.includes('foreignObject'));
  assert.ok(js.includes('window.__miseMakerBridge'));
  // Ensure opaque canvas ancestors are forced transparent and captureBasePng takes priority
  assert.ok(js.includes('loadDataUrlImage(baseCanvasPng)'));
  assert.ok(js.includes('anc = cloneC.parentElement'));
  assert.ok(js.includes('stripInvalidXmlChars'));
  assert.ok(js.includes('child instanceof Element'));
  // Validate generated JS syntax cleanly (strip ESM export syntax for Function parse check)
  const checkable = js
    .replace(/\bexport\s+default\s+/g, '')
    .replace(/\bexport\s+(?=(?:async\s+)?function\b)/g, '');
  assert.doesNotThrow(() => new Function(checkable));
});

test('refs, overview PNG, enrichment hooks, bulk ops, and viewpoints CRUD work end-to-end', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-cap-enh-'));
  try {
    const ctx = makeCtx(dir);
    fs.mkdirSync(path.dirname(ctx.ledgerPath), { recursive: true });
    const cache: LedgerStateCache = {
      items: [],
      ledger: readLedgerSync(ctx.ledgerPath),
      lastScanAtMs: 0,
      waveformCache: new Map(),
    };

    const s1 = startCaptureSession(ctx, 'enh');
    const c1 = ingestPlaytestCapture(
      ctx,
      {
        pngBase64: TINY_PNG_BASE64,
        namePrefix: 'shot_a',
        meta: { level_id: 'courtyard', source: 'hotkey' },
      },
      {
        getRecentLogTail: () => [{ level: 'warn', text: 'shadow bias low' }],
        getLiveFps: () => 58.6,
      }
    );
    assert.equal(c1.meta?.logs_tail?.[0]?.text, 'shadow bias low');
    assert.equal(c1.meta?.fps, 58.6);

    const refRel = saveReferencePng(ctx, 'ref_test_1', TINY_PNG_BASE64);
    assert.ok(refRel.startsWith('_refs/'));
    const ovRel = saveOverviewPng(ctx, c1.rel, TINY_PNG_BASE64);
    assert.ok(ovRel.startsWith('_crops/ov_'));

    const annOut = upsertCaptureAnnotation(ctx, cache, {
      rel: c1.rel,
      annotation: {
        crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        shape: { kind: 'arrow', x1: 0.15, y1: 0.25, x2: 0.22, y2: 0.18 },
        reference_images: [refRel],
        world_pos_3d: [1.5, 0, -2.5],
        ui_hits: ['#hud-stamina (120x16, z:20)'],
        note: 'Shift stamina bar',
      },
    });
    assert.equal(annOut.annotation.shape?.kind, 'arrow');
    assert.deepEqual(annOut.annotation.reference_images, [refRel]);
    assert.deepEqual(annOut.annotation.world_pos_3d, [1.5, 0, -2.5]);

    // Deleting capture bundle unlinks ref PNG as well
    const c2 = ingestPlaytestCapture(ctx, { pngBase64: TINY_PNG_BASE64, namePrefix: 'shot_b' });
    const c3 = ingestPlaytestCapture(ctx, { pngBase64: TINY_PNG_BASE64, namePrefix: 'shot_c' });

    // Move c2 to a fresh session
    const moved = moveCapturesToSession(ctx, cache, [c2.rel], '2026-12-28_15-00_moved');
    assert.equal(moved.moved.length, 1);
    assert.ok(moved.moved[0].to.startsWith('2026-12-28_15-00_moved/'));

    // Bulk archive skips c1 when force=false (open issue) and succeeds when force=true
    const skippedArch = bulkArchiveCaptures(ctx, cache, [c1.rel], true, false);
    assert.equal(skippedArch.skipped.length, 1);
    const forcedArch = bulkArchiveCaptures(ctx, cache, [c3.rel], true, true);
    assert.equal(forcedArch.moved.length, 1);

    // Bulk delete c1 removes its _refs PNG cleanly
    const delRes = bulkDeleteCaptures(ctx, cache, [c1.rel]);
    assert.equal(delRes.deleted.length, 1);
    assert.equal(fs.existsSync(path.join(ctx.capturesDir, refRel)), false);

    // Golden Viewpoints CRUD
    const savedVp = upsertCaptureViewpoint(ctx, {
      name: 'Courtyard Arch',
      level_id: 'courtyard',
      camera: { position: [10, 4, 8], target: [0, 1, 0], fov: 50 },
    });
    assert.equal(listCaptureViewpoints(ctx).length, 1);
    const delVp = deleteCaptureViewpoint(ctx, savedVp.viewpoint.id);
    assert.equal(delVp.deleted, true);
    assert.equal(listCaptureViewpoints(ctx).length, 0);

    assert.ok(s1);
    clearActiveCaptureSession(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('maybeAutoArchiveCapture keeps capture active until the final open issue resolves, then auto-archives', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-cap-autoarch-'));
  try {
    const ctx = makeCtx(dir);
    fs.mkdirSync(path.dirname(ctx.ledgerPath), { recursive: true });
    const cache: LedgerStateCache = {
      items: [],
      ledger: readLedgerSync(ctx.ledgerPath),
      lastScanAtMs: 0,
      waveformCache: new Map(),
    };

    const s1 = startCaptureSession(ctx, 'auto-archive');
    const cap = ingestPlaytestCapture(ctx, {
      pngBase64: TINY_PNG_BASE64,
      namePrefix: 'multi_issue',
      meta: { level_id: 'arena', source: 'hotkey' },
    });

    // Add 2 crop annotations + 1 whole-capture issue (3 total open issues)
    updateCaptureReview(ctx, cache, { rel: cap.rel, status: 'edit', note: 'Whole frame too dark' });
    const c1 = upsertCaptureAnnotation(ctx, cache, {
      rel: cap.rel,
      annotation: { crop: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, category: 'visual', note: 'Crop 1' },
    });
    const c2 = upsertCaptureAnnotation(ctx, cache, {
      rel: cap.rel,
      annotation: { crop: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, category: 'collision', note: 'Crop 2' },
    });
    assert.equal(countOpenCaptureIssues(readLedgerSync(ctx.ledgerPath).capture_reviews[cap.rel]), 3);

    // Resolving whole-capture while 2 crops remain open must NOT auto-archive
    updateCaptureReview(ctx, cache, { rel: cap.rel, status: 'approved' });
    const afterWhole = maybeAutoArchiveCapture(ctx, cache, cap.rel);
    assert.equal(afterWhole.autoArchived, false);
    assert.equal(afterWhole.rel, cap.rel);
    assert.equal(countOpenCaptureIssues(afterWhole.ledger.capture_reviews[cap.rel]), 2);

    // Resolving crop 1 while crop 2 remains open must NOT auto-archive
    upsertCaptureAnnotation(ctx, cache, {
      rel: cap.rel,
      annotation: { ...c1.annotation, status: 'resolved' },
    });
    const afterCrop1 = maybeAutoArchiveCapture(ctx, cache, cap.rel);
    assert.equal(afterCrop1.autoArchived, false);
    assert.equal(countOpenCaptureIssues(afterCrop1.ledger.capture_reviews[cap.rel]), 1);

    // Resolving crop 2 (last open issue) automatically archives the capture
    upsertCaptureAnnotation(ctx, cache, {
      rel: cap.rel,
      annotation: { ...c2.annotation, status: 'resolved' },
    });
    const afterCrop2 = maybeAutoArchiveCapture(ctx, cache, cap.rel);
    assert.equal(afterCrop2.autoArchived, true);
    assert.equal(afterCrop2.rel, `_archive/${cap.rel}`);
    assert.equal(listRichCaptures(ctx, afterCrop2.ledger).length, 0);
    assert.equal(listRichCaptures(ctx, afterCrop2.ledger, { includeArchived: true }).length, 1);

    // Queue is now empty
    const queue = buildOpenReviewQueue(afterCrop2.ledger);
    assert.equal(queue.counts.capture_reviews || 0, 0);

    // Calling again on already-archived rel is a clean no-op
    const again = maybeAutoArchiveCapture(ctx, cache, afterCrop2.rel);
    assert.equal(again.autoArchived, false);

    assert.ok(s1);
    clearActiveCaptureSession(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
