import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ResolvedStudioContext } from './config.ts';
import { GameProcessManager } from './gameProcess.ts';

function makeTempCtx(gameDir: string, playCmd: string[]): ResolvedStudioContext {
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
      project: 'test-game',
      title: 'Test Game',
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
      commands: { play: playCmd },
    },
  };
}

test('GameProcessManager pre-flight detects missing package.json and missing node_modules', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-gameproc-test-'));
  try {
    const mgr = new GameProcessManager(makeTempCtx(tmpDir, ['npm', 'run', 'dev']));
    const noPkg = mgr.start();
    assert.equal(noPkg.state, 'exited');
    assert.equal(noPkg.needsInstall, false);
    assert.ok(noPkg.logs.some((l) => l.text.includes('no package.json found')));

    fs.writeFileSync(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ name: 'test-game', dependencies: { three: '^0.180.0' }, scripts: { dev: 'vite' } }),
      'utf-8'
    );
    const noNodeMods = mgr.start();
    assert.equal(noNodeMods.state, 'exited');
    assert.equal(noNodeMods.needsInstall, true);
    assert.ok(noNodeMods.logs.some((l) => l.text.includes('node_modules/ missing')));
    assert.ok(noNodeMods.logs.some((l) => l.text.includes('Run npm install')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
