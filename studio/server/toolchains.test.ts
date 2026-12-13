import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { ResolvedStudioContext } from './config.ts';
import type { ToolchainReport } from '../src/shared/types.ts';
import { checkProjectPreflight } from './toolchains.ts';
import { rebuildCreditsMarkdown } from './pipeline.ts';

function makeFakeReport(overrides: Partial<ToolchainReport> = {}): ToolchainReport {
  return {
    platform: 'darwin',
    node: { installed: true, version: 'v22.14.0', majorVersion: 22 },
    dotnet: { installed: false, version: null, majorVersion: null },
    cargo: { installed: false, version: null, majorVersion: null },
    godot: { installed: false, version: null, majorVersion: null },
    hasBrew: true,
    hasWinget: false,
    ...overrides,
  };
}

function makeTempCtx(gameDir: string, commands: ResolvedStudioContext['config']['commands']): ResolvedStudioContext {
  return {
    toolRoot: gameDir,
    gameDir,
    assetsDir: path.join(gameDir, 'assets'),
    rawDir: path.join(gameDir, 'assets', '_raw'),
    stagingDir: path.join(gameDir, 'assets', '_staging'),
    dataDir: path.join(gameDir, 'data'),
    capturesDir: path.join(gameDir, 'docs', 'captures'),
    previewDir: path.join(gameDir, 'docs', 'previews'),
    ledgerPath: path.join(gameDir, 'docs', 'review_ledger.json'),
    apiPort: 4174,
    config: {
      project: 'preflight-test',
      title: 'Preflight Test',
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
      commands,
    },
  };
}

describe('Toolchain Preflight & Pure-Node CREDITS Builder', () => {
  it('flags missing .NET 8 SDK and wrong .NET major version with OS-aware install hints', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-preflight-dotnet-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'Hexbound.csproj'),
        '<Project><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
        'utf-8'
      );
      const ctx = makeTempCtx(dir, { play: ['dotnet', 'run'] });

      // Missing dotnet on Windows -> winget hint
      const missingWin = checkProjectPreflight(ctx, {
        report: makeFakeReport({ platform: 'win32', hasBrew: false, hasWinget: true }),
      });
      assert.equal(missingWin.status, 'missing-runtime');
      assert.equal(missingWin.runtimeLabel, '.NET 8 SDK');
      assert.match(missingWin.installHintCmd || '', /winget install Microsoft\.DotNet\.SDK\.8/);
      assert.equal(missingWin.setupMode, 'runtime-install');

      // Wrong dotnet major version (e.g. .NET 7 only)
      const wrongMajor = checkProjectPreflight(ctx, {
        report: makeFakeReport({
          dotnet: { installed: true, version: '7.0.400', majorVersion: 7 },
        }),
      });
      assert.equal(wrongMajor.status, 'missing-runtime');
      assert.match(wrongMajor.title, /\.NET 8\+? SDK required/i);

      // .NET 8 installed, but obj/project.assets.json missing -> missing-deps with dotnet restore
      const needsRestore = checkProjectPreflight(ctx, {
        report: makeFakeReport({
          dotnet: { installed: true, version: '8.0.404', majorVersion: 8 },
        }),
      });
      assert.equal(needsRestore.status, 'missing-deps');
      assert.deepEqual(needsRestore.setupCmd, ['dotnet', 'restore']);

      // Once obj/project.assets.json exists -> ready
      fs.mkdirSync(path.join(dir, 'obj'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'obj', 'project.assets.json'), '{}', 'utf-8');
      const ready = checkProjectPreflight(ctx, {
        report: makeFakeReport({
          dotnet: { installed: true, version: '8.0.404', majorVersion: 8 },
        }),
      });
      assert.equal(ready.status, 'ready');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recognizes editor-managed Unity repos when commands.play is absent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-preflight-unity-'));
    try {
      fs.mkdirSync(path.join(dir, 'ProjectSettings'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'),
        'm_EditorVersion: 6000.0.25f1\n',
        'utf-8'
      );
      const ctx = makeTempCtx(dir, {});
      const res = checkProjectPreflight(ctx, { report: makeFakeReport() });
      assert.equal(res.status, 'editor-managed');
      assert.equal(res.runtimeLabel, 'Unity Editor');
      assert.match(res.detail, /MiseBridge\.cs/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('respects custom commands.setup for missing JS dependencies', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-preflight-node-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({ name: 'demo', dependencies: { phaser: '^3.88.0' } }),
        'utf-8'
      );
      const ctx = makeTempCtx(dir, {
        play: ['npm', 'run', 'dev'],
        setup: ['npm', 'ci'],
      });
      const res = checkProjectPreflight(ctx, { report: makeFakeReport() });
      assert.equal(res.status, 'missing-deps');
      assert.deepEqual(res.setupCmd, ['npm', 'ci']);
      assert.equal(res.setupMode, 'custom-setup');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rebuilds assets/CREDITS.md purely in Node from assets/provenance.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-credits-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'assets', 'provenance.json'),
        JSON.stringify(
          {
            version: 1,
            assets: {
              'assets/models/stairs.glb': {
                source_type: 'cc0',
                license: 'CC0-1.0',
                author: 'Kenney',
                pack_name: 'Mini Dungeon',
                source_url: 'https://kenney.nl/assets/mini-dungeon',
              },
              'assets/audio/step.wav': {
                source_type: 'generated',
                license: 'In-House',
                author: 'Studio',
                pack_name: 'Original Foley',
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );
      const ctx = makeTempCtx(dir, {});
      const out = rebuildCreditsMarkdown(ctx);
      assert.equal(out.assetCount, 2);
      assert.ok(fs.existsSync(out.creditsPath));
      const md = fs.readFileSync(out.creditsPath, 'utf-8');
      assert.match(md, /Mini Dungeon/);
      assert.match(md, /CC0-1\.0/);
      assert.match(md, /Kenney/);
      assert.match(md, /assets\/models\/stairs\.glb/);
      assert.match(md, /Original Foley/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
