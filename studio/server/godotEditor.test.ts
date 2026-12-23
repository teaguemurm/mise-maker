import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { readGodotProjectMeta } from './godotEditor.ts';
import type { ResolvedStudioContext } from './config.ts';
import type { ToolchainReport } from '../src/shared/types.ts';
import { checkProjectPreflight } from './toolchains.ts';

function makeFakeReport(overrides: Partial<ToolchainReport> = {}): ToolchainReport {
  return {
    platform: 'darwin',
    node: { installed: true, version: '22.14.0', majorVersion: 22 },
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
      project: 'godot-preflight',
      title: 'Godot Preflight',
      genre: '2.5d-rpg',
      engine: 'godot',
      tabs: ['assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'],
      assetsDir: 'assets',
      dataDir: 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      dataFormat: 'json',
      defaultLevel: 'main',
      bevyRemoteUrl: '',
      capture: { silentHotkey: 'Backslash', pauseHotkey: 'F10', autoFocusNew: true },
      commands,
    },
  };
}

describe('Godot 4 editor metadata & preflight (godotEditor.ts)', () => {
  it('parses config/name, config/features, and run/main_scene from project.godot', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-godot-meta-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'project.godot'),
        `; Engine config\nconfig_version=5\n\n[application]\nconfig/name="Ember Vale"\nrun/main_scene="res://scenes/main.tscn"\nconfig/features=PackedStringArray("4.4", "Forward Plus")\n`,
        'utf-8'
      );
      const meta = readGodotProjectMeta(dir);
      assert.ok(meta);
      assert.equal(meta.name, 'Ember Vale');
      assert.equal(meta.mainScene, 'res://scenes/main.tscn');
      assert.deepEqual(meta.features, ['4.4', 'Forward Plus']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports ready when Godot 4 is installed and missing-runtime with OS hints when absent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-godot-preflight-'));
    try {
      const ctx = makeTempCtx(dir, { play: ['godot', '--path', '.'] });
      const missing = checkProjectPreflight(ctx, { report: makeFakeReport({ platform: 'darwin' }) });
      assert.equal(missing.status, 'missing-runtime');
      assert.equal(missing.runtimeLabel, 'Godot 4');
      assert.match(missing.installHintCmd || '', /brew install --cask godot/);

      const ready = checkProjectPreflight(ctx, {
        report: makeFakeReport({ godot: { installed: true, version: '4.7.2', majorVersion: 4 } }),
      });
      assert.equal(ready.status, 'ready');
      assert.equal(ready.runtimeLabel, 'Godot 4');
      assert.equal(ready.installedVersion, '4.7.2');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
