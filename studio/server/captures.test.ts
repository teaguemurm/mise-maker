import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  archiveCaptureSession,
  clearActiveCaptureSession,
  countArchivedSessions,
  deleteCaptureBundle,
  ingestPlaytestCapture,
  listRichCaptures,
  startCaptureSession,
  summarizeCaptureSessions,
} from './captures.ts';
import type { ResolvedStudioContext } from './config.ts';
import { type LedgerStateCache, readLedgerSync, writeLedgerAtomic } from './ledger.ts';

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

    // Archive session -> moves folder to _archive/ and remaps ledger review key
    archiveCaptureSession(ctx, cache, s1, true);
    assert.equal(countArchivedSessions(ctx), 1);
    assert.equal(listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath)).length, 0);

    const withArch = listRichCaptures(ctx, readLedgerSync(ctx.ledgerPath), { includeArchived: true });
    assert.equal(withArch.length, 1);
    assert.equal(withArch[0].archived, true);
    assert.equal(withArch[0].rel, `_archive/${cap1.rel}`);
    assert.equal(withArch[0].review.note, 'Too bright');

    // Restore session -> remaps back
    archiveCaptureSession(ctx, cache, s1, false);
    assert.equal(countArchivedSessions(ctx), 0);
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
