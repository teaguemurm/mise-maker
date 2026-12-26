import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildMcpToolActivityInput, summarizeMcpToolArgs } from './activity.ts';
import { ensurePrivateDir, readJsonOrQuarantine, writeFileAtomic } from './atomicFs.ts';
import { buildBrowserBridgeScript } from './browserBridge.ts';
import { resolveGitCommitRef } from './changes.ts';
import { getInFlightActions, runAllowlistedCommand } from './commands.ts';
import { getRuntimeStatePath, loadStudioContextForDir, writeRuntimeState } from './config.ts';
import { getCompiledCustomTabBundle, runCustomTabMcpSummary } from './customTabs.ts';
import {
  defaultLedger,
  type LedgerStateCache,
  markLedgerItemAddressed,
  readLedgerSync,
  updateAssetVerdict,
  updateSectionVerdict,
} from './ledger.ts';
import { assertSafeObjectKey, validateLoopbackRequest } from './security.ts';
import { matchesFieldPath, matchesFileGlob } from '../src/shared/dataFields.ts';
import {
  buildGitHubIssueUrl,
  MAX_GITHUB_URL_LENGTH,
  redactStackTrace,
} from '../src/shared/feedback.ts';
import { matchHotkeyBinding } from '../src/design/useHotkeys.ts';

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-wave3-'));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'captures'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.mise-maker', 'tabs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify(
      {
        project: 'wave3-test',
        title: 'Wave 3 Test',
        genre: 'platformer',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['assets', 'tuning', 'captures', 'pipeline'],
        dataFormat: 'json',
      },
      null,
      2
    ),
    'utf-8'
  );
  return dir;
}

describe('Wave 3 security, concurrency & hygiene regression suite', () => {
  it('blocks prototype pollution keys across ledger helpers without mutating Object.prototype', () => {
    const dir = makeTempProject();
    try {
      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = {
        ledger: defaultLedger(),
        items: [],
        waveformCache: new Map(),
      };
      for (const bad of ['__proto__', 'constructor', 'prototype', 'a\0b', '']) {
        assert.throws(() => assertSafeObjectKey(bad, 'test key'), /Invalid test key/);
      }
      for (const bad of ['__proto__', 'constructor', 'prototype']) {
        assert.throws(() => updateAssetVerdict(ctx, cache, { key: bad, status: 'edit', note: 'pwn' }));
        assert.throws(() => updateSectionVerdict(ctx, cache, 'data_reviews', { key: bad, status: 'edit' }));
        assert.throws(() =>
          markLedgerItemAddressed(ctx, cache, { section: 'assets', key: bad, summary: 'pwn' })
        );
      }
      assert.equal(({} as Record<string, unknown>).status, undefined);
      assert.equal(({} as Record<string, unknown>).note, undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('normalizes URL paths in Sec-Fetch-Site guard and rejects malformed request URLs with 400', () => {
    const makeReq = (url: string, headers: Record<string, string>) =>
      ({ url, method: 'GET', headers }) as unknown as http.IncomingMessage;

    const traversal = validateLoopbackRequest(
      makeReq('/api/x/../config', { host: '127.0.0.1:4174', 'sec-fetch-site': 'cross-site' })
    );
    assert.equal(traversal.ok, false);
    if (!traversal.ok) assert.equal(traversal.statusCode, 403);

    const uncovered = validateLoopbackRequest(
      makeReq('/api/projects', { host: '127.0.0.1:4174', 'sec-fetch-site': 'cross-site' })
    );
    assert.equal(uncovered.ok, false);
    if (!uncovered.ok) assert.equal(uncovered.statusCode, 403);

    const malformed = validateLoopbackRequest(makeReq('//[', { host: '127.0.0.1:4174' }));
    assert.equal(malformed.ok, false);
    if (!malformed.ok) assert.equal(malformed.statusCode, 400);
  });

  it('contains custom-tab esbuild imports inside gameDir and isolates MCP companions in worker_threads', async () => {
    const dir = makeTempProject();
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-wave3-outside-'));
    try {
      const secretPath = path.join(outsideDir, 'secret.json');
      fs.writeFileSync(secretPath, JSON.stringify({ secret: 'top-secret' }), 'utf-8');
      const escapeRel = path.relative(path.join(dir, '.mise-maker', 'tabs'), secretPath).replace(/\\/g, '/');

      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'tabs', 'escape-tab.tsx'),
        `import React from 'react';\nimport secret from '${escapeRel}';\nexport const tabMeta = { id: 'escape-tab', label: 'Escape' };\nexport default function EscapeTab() { return <div>{JSON.stringify(secret)}</div>; }\n`,
        'utf-8'
      );

      const ctx = loadStudioContextForDir(dir);
      const bundle = await getCompiledCustomTabBundle(ctx, 'escape-tab.js');
      assert.ok(bundle);
      assert.ok(bundle.manifest.compileError, 'expected esbuild containment error');
      assert.ok(!bundle.code.includes('top-secret'), 'secret content must never enter compiled bundle');

      // Working companion executes in Worker and supports sync listDataFiles + async readData RPC
      fs.writeFileSync(
        path.join(dir, 'data', 'items.json'),
        JSON.stringify({ count: 42 }),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'tabs', '_ok-tab.mcp.ts'),
        `export async function summarize(ctx: any) { const files = ctx.listDataFiles(); const doc = await ctx.readData('items.json'); return { fileCount: files.length, count: doc.count }; }\n`,
        'utf-8'
      );
      const okSummary = await runCustomTabMcpSummary(ctx, 'ok-tab', defaultLedger());
      assert.equal(okSummary.available, true);
      assert.equal(okSummary.error, undefined);
      assert.deepEqual(okSummary.summary, { fileCount: 1, count: 42 });

      // Infinite-loop companion is terminated cleanly on timeout without hanging the process
      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'tabs', '_hang-tab.mcp.ts'),
        `export function summarize() { while (true) {} }\n`,
        'utf-8'
      );
      const t0 = Date.now();
      const hangSummary = await runCustomTabMcpSummary(ctx, 'hang-tab', defaultLedger());
      assert.equal(hangSummary.available, true);
      assert.match(hangSummary.error || '', /timed out/i);
      assert.ok(Date.now() - t0 < 8000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('deduplicates .corrupt.<sha8> backups and rejects root JSON arrays for plain-object files', () => {
    const dir = makeTempProject();
    try {
      const target = path.join(dir, 'docs', 'review_ledger.json');
      writeFileAtomic(target, '{broken json');
      assert.throws(() => readJsonOrQuarantine(target, defaultLedger), /Corrupt JSON/i);
      assert.throws(() => readJsonOrQuarantine(target, defaultLedger), /Corrupt JSON/i);
      const corruptFiles = fs.readdirSync(path.join(dir, 'docs')).filter((f) => f.includes('.corrupt.'));
      assert.equal(corruptFiles.length, 1, 'repeated reads must not flood .corrupt.* files');

      writeFileAtomic(target, '[]');
      assert.throws(() => readLedgerSync(target), /Corrupt JSON/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects leading-dash git commit refs and evaluates pathological globs/paths quickly', async () => {
    const dir = makeTempProject();
    try {
      assert.equal(await resolveGitCommitRef(dir, '--all'), null);
      assert.equal(await resolveGitCommitRef(dir, '-p'), null);

      const t0 = performance.now();
      const matched = matchesFileGlob('a/a/a/a/a/a/a/a/a/a/a/a/b.json', '**/a/**/a/**/a/**/a/**/a/**/c.json');
      const pathMatched = matchesFieldPath(
        ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'x'],
        '**.**.**.**.**.**.y'
      );
      assert.equal(matched, false);
      assert.equal(pathMatched, false);
      assert.ok(performance.now() - t0 < 50);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('inlines <img> elements before replacing secondary <canvas>/<video> and skips password inputs', () => {
    const script = buildBrowserBridgeScript();
    const imgInlineIdx = script.indexOf("const cloneImgs = Array.from(bodyClone.querySelectorAll('img'))");
    const canvasReplaceIdx = script.indexOf('cloneC.replaceWith(imgRep)');
    assert.ok(imgInlineIdx > 0 && canvasReplaceIdx > 0 && imgInlineIdx < canvasReplaceIdx);
    assert.ok(script.includes("src.type === 'password'"));
    assert.ok(script.includes("startsWith('data:image/')"));
  });

  it('redacts forward-slash Windows paths and enforces MAX_GITHUB_URL_LENGTH on Bug and Feature URLs', () => {
    const redacted = redactStackTrace('Error at C:/Users/alice/Documents/secret-game/main.ts:12:4');
    assert.ok(!redacted.includes('alice'));
    assert.ok(redacted.includes('<local>/main.ts:12:4'));

    const hugeBug = buildGitHubIssueUrl({
      category: 'Bug report',
      summary: 'Crash',
      contextLabel: 'Studio · Assets',
      details: 'x'.repeat(3000),
      diagnostics: '\n'.repeat(4000) + 'stack line '.repeat(800),
      environmentLine: 'macOS / Chrome',
    });
    assert.equal(hugeBug.truncated, true);
    assert.ok(hugeBug.url.length <= MAX_GITHUB_URL_LENGTH);

    const hugeFeature = buildGitHubIssueUrl({
      category: 'Feature request',
      summary: 'Add feature ' + '🎉'.repeat(100),
      contextLabel: 'Studio · Home',
      details: '😀'.repeat(1800),
    });
    assert.ok(hugeFeature.url.length <= MAX_GITHUB_URL_LENGTH);
  });

  it('filters read-only game_data MCP calls using operation/path args in ProjectActivityStore', () => {
    const listSummary = summarizeMcpToolArgs('game_data', { operation: 'list' });
    assert.equal(listSummary, 'list');
    assert.equal(
      buildMcpToolActivityInput({
        toolName: 'game_data',
        actorName: 'MCP Test',
        args: { operation: 'read', path: 'player.json' },
      }),
      null
    );
    const writeEv = buildMcpToolActivityInput({
      toolName: 'game_data',
      actorName: 'MCP Test',
      args: { operation: 'patch', path: 'player.json' },
    });
    assert.ok(writeEv);
    assert.equal(writeEv.targetKey, 'player.json');
  });

  it('matches plain hotkeys and modifier chords accurately in useHotkeys', () => {
    const key = (
      k: string,
      mods: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}
    ) => ({
      key: k,
      metaKey: Boolean(mods.metaKey),
      ctrlKey: Boolean(mods.ctrlKey),
      shiftKey: Boolean(mods.shiftKey),
      altKey: Boolean(mods.altKey),
    });

    // Plain keys ignore modifier chords
    assert.equal(matchHotkeyBinding('z', key('z')), true);
    assert.equal(matchHotkeyBinding('z', key('Z')), true);
    assert.equal(matchHotkeyBinding('z', key('z', { metaKey: true })), false);
    assert.equal(matchHotkeyBinding('z', key('z', { ctrlKey: true })), false);
    assert.equal(matchHotkeyBinding('z', key('z', { altKey: true })), false);

    // Mod+z matches macOS and Windows/Linux without colliding with Shift/Alt chords
    assert.equal(matchHotkeyBinding('Mod+z', key('z', { metaKey: true })), true);
    assert.equal(matchHotkeyBinding('Mod+z', key('z', { ctrlKey: true })), true);
    assert.equal(matchHotkeyBinding('Mod+z', key('z')), false);
    assert.equal(matchHotkeyBinding('Mod+z', key('z', { metaKey: true, shiftKey: true })), false);
    assert.equal(matchHotkeyBinding('Mod+z', key('z', { ctrlKey: true, altKey: true })), false);

    // Redo chords and literal punctuation keys
    assert.equal(matchHotkeyBinding('Mod+Shift+z', key('Z', { metaKey: true, shiftKey: true })), true);
    assert.equal(matchHotkeyBinding('Mod+Shift+z', key('z', { ctrlKey: true, shiftKey: true })), true);
    assert.equal(matchHotkeyBinding('Mod+Shift+z', key('z', { metaKey: true })), false);
    assert.equal(matchHotkeyBinding('Mod+y', key('y', { ctrlKey: true })), true);
    assert.equal(matchHotkeyBinding('+', key('+')), true);
    assert.equal(matchHotkeyBinding('?', key('?', { shiftKey: true })), true);
  });

  it('enforces owner-only 0700 cache/preview dir permissions and 0600 runtime files on POSIX', () => {
    const dir = makeTempProject();
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-priv-cache-'));
    const nested = path.join(cacheDir, 'private-sub');
    const prevCache = process.env.MISE_MAKER_CACHE;
    process.env.MISE_MAKER_CACHE = nested;
    try {
      ensurePrivateDir(nested);
      const ctx = loadStudioContextForDir(dir);
      writeRuntimeState({
        pid: process.pid,
        apiPort: 4999,
        uiPort: 4999,
        detached: false,
        startedAt: new Date().toISOString(),
      });
      const runtimePath = getRuntimeStatePath(4999);
      assert.equal(fs.existsSync(runtimePath), true);
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(nested).mode & 0o777, 0o700);
        assert.equal(fs.statSync(ctx.previewDir).mode & 0o777, 0o700);
        assert.equal(fs.statSync(runtimePath).mode & 0o777, 0o600);
      }
    } finally {
      if (prevCache === undefined) delete process.env.MISE_MAKER_CACHE;
      else process.env.MISE_MAKER_CACHE = prevCache;
      fs.rmSync(cacheDir, { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects overlapping subprocess actions for the same project with 409 and releases lock after completion', async () => {
    const dir = makeTempProject();
    try {
      // Configure a short 250ms node script as `verify`
      const cfgPath = path.join(dir, 'studio.config.json');
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      cfg.commands = {
        verify: [process.execPath, '-e', 'setTimeout(() => console.log("verify-ok"), 250)'],
      };
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');

      const ctx = loadStudioContextForDir(dir);
      const cache: LedgerStateCache = {
        ledger: readLedgerSync(ctx.ledgerPath),
        items: [],
        waveformCache: new Map(),
      };

      const firstRun = runAllowlistedCommand(ctx, cache, 'verify');
      assert.equal(getInFlightActions(ctx.gameDir).some((a) => a.action === 'verify'), true);

      await assert.rejects(
        () => runAllowlistedCommand(ctx, cache, 'verify'),
        (err: unknown) =>
          (err as { statusCode?: number; code?: string })?.statusCode === 409 &&
          (err as { code?: string })?.code === 'ACTION_IN_PROGRESS'
      );

      const res = await firstRun;
      assert.equal(res.ok, true);
      assert.equal(getInFlightActions(ctx.gameDir).length, 0);

      // Subsequent run after completion succeeds cleanly
      const second = await runAllowlistedCommand(ctx, cache, 'verify');
      assert.equal(second.ok, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
