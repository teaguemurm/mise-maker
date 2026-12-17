import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadStudioContextForDir } from './config.ts';
import { type LedgerStateCache, readLedgerSync } from './ledger.ts';
import { collectProjectInfo, sanitizeGitRemoteUrl } from './projectInfo.ts';

function makeTempGame(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets', 'audio'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data', 'scenes'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'captures', '2026-12-17_12-00'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify(
      {
        project: 'demo-info',
        title: 'Demo Info Game',
        genre: '3d-action-rpg',
        engine: 'three',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        dataFormat: 'json',
        tabs: ['assets', 'tuning', 'levels', 'captures', 'performance', 'pipeline'],
        commands: {
          play: ['npm', 'run', 'dev'],
          linter: ['npm', 'run', 'typecheck'],
        },
      },
      null,
      2
    ),
    'utf-8'
  );

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'demo-info',
      dependencies: { three: '^0.174.0' },
      devDependencies: { typescript: '^5.7.0', vite: '^6.2.0' },
    }),
    'utf-8'
  );

  fs.writeFileSync(path.join(dir, 'src', 'main.ts'), 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n', 'utf-8');
  fs.writeFileSync(path.join(dir, 'src', 'fx.glsl'), 'void main() {\n  gl_FragColor = vec4(1.0);\n}\n', 'utf-8');
  // Vendor file in node_modules must be skipped
  fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.ts'), 'export const ignored = true;\n'.repeat(200), 'utf-8');

  fs.writeFileSync(path.join(dir, 'data', 'weapons.json'), JSON.stringify([{ id: 'rifle' }]), 'utf-8');
  fs.writeFileSync(path.join(dir, 'data', 'scenes', 'yard_01.json'), JSON.stringify({ id: 'yard_01', objects: [] }), 'utf-8');
  fs.writeFileSync(path.join(dir, 'assets', 'audio', 'shot.ogg'), Buffer.alloc(1024));
  fs.writeFileSync(
    path.join(dir, 'docs', 'captures', '2026-12-17_12-00', 'cap_01.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  );

  return dir;
}

test('sanitizeGitRemoteUrl strips embedded credentials while preserving clean HTTPS and SSH URLs', () => {
  assert.equal(
    sanitizeGitRemoteUrl('https://alice:ghp_secret123@github.com/org/repo.git'),
    'https://github.com/org/repo.git'
  );
  assert.equal(
    sanitizeGitRemoteUrl('https://token@gitlab.com/team/game.git'),
    'https://gitlab.com/team/game.git'
  );
  assert.equal(
    sanitizeGitRemoteUrl('git@github.com:org/repo.git'),
    'git@github.com:org/repo.git'
  );
  assert.equal(sanitizeGitRemoteUrl(''), null);
});

test('collectProjectInfo reports stack, bounded source/asset/capture footprint, and non-git fallback', async () => {
  const dir = makeTempGame('mise-proj-info-nongit-');
  try {
    const ctx = loadStudioContextForDir(dir);
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    const info = await collectProjectInfo(ctx, cache);

    assert.equal(info.stack.engine, 'three');
    assert.equal(info.stack.engineLabel, 'TypeScript + Three.js');
    assert.equal(info.stack.genreLabel, '3D Action RPG');
    assert.equal(info.stack.dataFormat, 'JSON');
    assert.ok(info.stack.frameworks.includes('Three.js'));
    assert.ok(info.stack.frameworks.includes('TypeScript'));
    assert.ok(info.stack.frameworks.includes('Vite'));
    assert.equal(info.stack.commands.length, 2);

    // Excludes node_modules
    assert.equal(info.footprint.sourceFiles, 2);
    assert.equal(info.footprint.sourceTruncated, false);
    assert.ok(info.footprint.languages.some((l) => l.language === 'TypeScript' && l.files === 1));
    assert.ok(info.footprint.languages.some((l) => l.language === 'Shaders' && l.files === 1));

    // Assets, data, scenes, captures
    assert.equal(info.footprint.assets.total, 1);
    assert.equal(info.footprint.assets.byModality.audio.count, 1);
    assert.equal(info.footprint.assets.byModality.audio.bytes, 1024);
    assert.equal(info.footprint.dataFiles, 2);
    assert.equal(info.footprint.scenes, 1);
    assert.equal(info.footprint.capturesCount, 1);
    assert.ok(info.footprint.capturesBytes > 0);

    assert.equal(info.git.isGitRepo, false);
    assert.equal(info.git.remoteUrl, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('collectProjectInfo reports git branch, commit count, dirty files, and sanitized origin remote', async () => {
  const dir = makeTempGame('mise-proj-info-git-');
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'dev@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test Dev'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', 'https://bot:secret_token@github.com/studio/demo.git'], {
      cwd: dir,
      stdio: 'ignore',
    });
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: dir, stdio: 'ignore' });

    // Create 1 modified tracked file so dirtyCount > 0
    fs.appendFileSync(path.join(dir, 'src', 'main.ts'), 'export const d = 4;\n', 'utf-8');

    const ctx = loadStudioContextForDir(dir);
    const cache: LedgerStateCache = {
      ledger: readLedgerSync(ctx.ledgerPath),
      items: [],
      waveformCache: new Map(),
    };
    const info = await collectProjectInfo(ctx, cache);

    assert.equal(info.git.isGitRepo, true);
    assert.equal(info.git.branch, 'main');
    assert.equal(info.git.commitCount, 1);
    assert.ok(info.git.dirtyCount >= 1);
    assert.equal(info.git.remoteUrl, 'https://github.com/studio/demo.git');
    assert.equal(info.git.recentCommits.length, 1);
    assert.equal(info.git.recentCommits[0].subject, 'Initial commit');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
