import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildMcpToolActivityInput,
  ProjectActivityStore,
  sectionToTabId,
} from './activity.ts';
import { classifyFileTarget, getRecentGitCommits } from './changes.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('ProjectActivityStore persists events, coalesces bursty file edits, and stores lastSeenAt', () => {
  const cacheRoot = makeTempDir('mise-activity-cache-');
  const gameDir = makeTempDir('mise-activity-game-');
  try {
    const store = new ProjectActivityStore({ cacheRoot });
    assert.equal(store.list(gameDir).length, 0);
    assert.equal(store.getLastSeenAt(gameDir), null);

    const t0 = '2026-12-13T00:00:00.000Z';
    const t1 = '2026-12-13T00:00:04.000Z';
    store.record(gameDir, {
      kind: 'file_changed',
      actor: { kind: 'agent', name: 'File watcher' },
      title: 'Modified data/movement.json',
      tabId: 'tuning',
      targetKey: 'movement.json',
      at: t0,
    });
    // Rapid second edit on the same file within 10s should coalesce instead of flooding
    store.record(gameDir, {
      kind: 'file_changed',
      actor: { kind: 'agent', name: 'File watcher' },
      title: 'Modified data/movement.json',
      tabId: 'tuning',
      targetKey: 'movement.json',
      at: t1,
    });

    const listAfterCoalesce = store.list(gameDir);
    assert.equal(listAfterCoalesce.length, 1);
    assert.equal(listAfterCoalesce[0].at, t1);

    // Distinct agent fix event appends on top
    store.record(gameDir, {
      kind: 'agent_fix',
      actor: { kind: 'agent', name: 'Claude Code', transport: 'http' },
      title: 'Marked player_dash.png addressed',
      detail: 'Crisper silhouette',
      tabId: 'assets',
      targetKey: 'textures/player_dash.png',
      status: 're-review',
      at: '2026-12-13T00:01:00.000Z',
    });

    // Re-open with a fresh store instance to verify disk persistence
    const reopened = new ProjectActivityStore({ cacheRoot });
    const events = reopened.list(gameDir);
    assert.equal(events.length, 2);
    assert.equal(events[0].actor.name, 'Claude Code');
    assert.equal(events[0].tabId, 'assets');
    assert.equal(events[1].kind, 'file_changed');

    const seenTs = reopened.markSeen(gameDir, '2026-12-13T00:02:00.000Z');
    assert.equal(seenTs, '2026-12-13T00:02:00.000Z');
    assert.equal(store.getLastSeenAt(gameDir), '2026-12-13T00:02:00.000Z');
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test('classifyFileTarget maps project paths to the right Studio tabs and target keys', () => {
  assert.deepEqual(classifyFileTarget('assets/textures/hero.png'), {
    bucket: 'assets',
    tabId: 'assets',
    targetKey: 'textures/hero.png',
  });
  assert.deepEqual(classifyFileTarget('data/scenes/courtyard.json'), {
    bucket: 'data',
    tabId: 'levels',
    targetKey: 'data/scenes/courtyard.json',
  });
  assert.deepEqual(classifyFileTarget('data/dialogue/innkeeper.json'), {
    bucket: 'data',
    tabId: 'narrative',
    targetKey: 'dialogue/innkeeper.json',
  });
  assert.deepEqual(classifyFileTarget('data/sprites/hero.json'), {
    bucket: 'data',
    tabId: 'sprites',
    targetKey: 'sprites/hero.json',
  });
  assert.deepEqual(classifyFileTarget('data/movement.json'), {
    bucket: 'data',
    tabId: 'combat',
    targetKey: 'movement.json',
  });
  assert.deepEqual(classifyFileTarget('data/enemies.json'), {
    bucket: 'data',
    tabId: 'tuning',
    targetKey: 'enemies.json',
  });
  assert.deepEqual(classifyFileTarget('docs/captures/session1/shot.png'), {
    bucket: 'docs',
    tabId: 'captures',
    targetKey: 'session1/shot.png',
  });
  assert.deepEqual(classifyFileTarget('.mise-maker/tabs/deck-curve.tsx'), {
    bucket: 'other',
    tabId: 'deck-curve',
    targetKey: '.mise-maker/tabs/deck-curve.tsx',
  });
  assert.deepEqual(classifyFileTarget('src/player/dash.ts'), {
    bucket: 'code',
  });
});

test('buildMcpToolActivityInput filters noisy reads and classifies substantive agent tools', () => {
  assert.equal(
    buildMcpToolActivityInput({ toolName: 'mise_status', actorName: 'Cursor' }),
    null
  );
  assert.equal(
    buildMcpToolActivityInput({
      toolName: 'game_data',
      args: { action: 'read', rel: 'movement.json' },
      actorName: 'Cursor',
    }),
    null
  );

  const fixEv = buildMcpToolActivityInput({
    toolName: 'review_mark_addressed',
    args: { section: 'assets', key: 'textures/hero.png', summary: 'Polished rim light' },
    actorName: 'Claude Code',
    transport: 'http',
  });
  assert.ok(fixEv);
  assert.equal(fixEv.kind, 'agent_fix');
  assert.equal(fixEv.tabId, 'assets');
  assert.equal(fixEv.targetKey, 'textures/hero.png');
  assert.equal(fixEv.actor.name, 'Claude Code');

  const verifyEv = buildMcpToolActivityInput({
    toolName: 'run_studio_action',
    args: { action: 'verify' },
    actorName: 'Codex',
  });
  assert.ok(verifyEv);
  assert.equal(verifyEv.kind, 'verify_run');
  assert.equal(verifyEv.status, 'ok');

  assert.equal(sectionToTabId('capture_annotation'), 'captures');
  assert.equal(sectionToTabId('level_pins'), 'levels');
  assert.equal(sectionToTabId('general_notes'), 'review');

  const deliveryEv = buildMcpToolActivityInput({
    toolName: 'review_mark_addressed',
    args: {
      section: 'general_notes',
      note: 'Upgraded Three.js bloom & rain puddles',
      summary: 'Added EffectComposer GTAO + selective bloom.',
    },
    actorName: 'Antigravity',
    transport: 'http',
  });
  assert.ok(deliveryEv);
  assert.equal(deliveryEv.kind, 'agent_fix');
  assert.equal(deliveryEv.tabId, 'review');
  assert.match(deliveryEv.title, /^Logged delivery: Upgraded Three\.js bloom/);

  const batchEv = buildMcpToolActivityInput({
    toolName: 'review_mark_addressed',
    args: {
      items: [
        { section: 'data_reviews', key: 'movement.json', summary: 'Tuned jump buffer.' },
        { section: 'general_notes', note: 'Hit-stop sparks', summary: 'Added 45ms hit-stop.' },
        { section: 'general_notes', scope: 'level', levelId: 'stage_01', note: 'Shrine lighting', summary: 'Raised torch intensity.' },
      ],
    },
    actorName: 'Antigravity',
    transport: 'http',
  });
  assert.ok(batchEv);
  assert.equal(batchEv.tabId, 'review');
  assert.equal(batchEv.title, 'Logged 3 items for verification');
  assert.ok(batchEv.detail?.includes('movement.json'));
  assert.ok(batchEv.detail?.includes('Hit-stop sparks'));

  const levelNoteEv = buildMcpToolActivityInput({
    toolName: 'review_mark_addressed',
    args: {
      section: 'general_notes',
      scope: 'level',
      levelId: 'courtyard',
      note: 'Widened archway clearance',
      summary: 'Widened gate gap by 24px.',
    },
    actorName: 'Claude Code',
  });
  assert.ok(levelNoteEv);
  assert.equal(levelNoteEv.tabId, 'levels');
  assert.equal(levelNoteEv.targetKey, 'courtyard');
});

test('getRecentGitCommits parses commit history and marks commits newer than lastSeenAt', async () => {
  const nonGitDir = makeTempDir('mise-nongit-');
  const gitDir = makeTempDir('mise-git-');
  try {
    const empty = await getRecentGitCommits(nonGitDir, 5, null);
    assert.deepEqual(empty, []);

    execFileSync('git', ['init'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'dev@example.com'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test Dev'], { cwd: gitDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(gitDir, 'README.md'), 'hello\n', 'utf-8');
    execFileSync('git', ['add', '.'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'Initial game setup'], {
      cwd: gitDir,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: '2026-12-12T10:00:00Z',
        GIT_COMMITTER_DATE: '2026-12-12T10:00:00Z',
      },
    });
    fs.writeFileSync(path.join(gitDir, 'README.md'), 'updated\n', 'utf-8');
    execFileSync('git', ['add', '.'], { cwd: gitDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'Tune player dash speed'], {
      cwd: gitDir,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: '2026-12-12T12:00:00Z',
        GIT_COMMITTER_DATE: '2026-12-12T12:00:00Z',
      },
    });

    const commits = await getRecentGitCommits(gitDir, 5, '2026-12-12T11:00:00Z');
    assert.equal(commits.length, 2);
    assert.equal(commits[0].subject, 'Tune player dash speed');
    assert.equal(commits[0].isNew, true);
    assert.equal(commits[1].subject, 'Initial game setup');
    assert.equal(commits[1].isNew, false);
  } finally {
    fs.rmSync(nonGitDir, { recursive: true, force: true });
    fs.rmSync(gitDir, { recursive: true, force: true });
  }
});

test('ProjectActivityStore seeds from .mise-maker/seed-activity.json when cache is empty and restores on clear()', () => {
  const cacheRoot = makeTempDir('mise-activity-seed-cache-');
  const gameDir = makeTempDir('mise-activity-seed-game-');
  try {
    fs.mkdirSync(path.join(gameDir, '.mise-maker'), { recursive: true });
    fs.writeFileSync(
      path.join(gameDir, '.mise-maker', 'seed-activity.json'),
      JSON.stringify([
        {
          kind: 'agent_fix',
          actor: { kind: 'agent', name: 'Mise Agent', transport: 'http' },
          title: 'Marked assets/audio/jump.ogg addressed',
          detail: 'Proposed 2 staging candidates',
          tabId: 'assets',
          targetKey: 'assets/audio/jump.ogg',
          status: 're-review',
          relativeMinutesAgo: 20,
        },
        {
          kind: 'verify_run',
          actor: { kind: 'agent', name: 'Mise Agent' },
          title: 'Ran smoke check and parity audit',
          tabId: 'levels',
          status: 'ok',
          relativeMinutesAgo: 45,
        },
      ]),
      'utf-8'
    );

    const store = new ProjectActivityStore({ cacheRoot });
    const seeded = store.list(gameDir);
    assert.equal(seeded.length, 2);
    assert.equal(seeded[0].title, 'Marked assets/audio/jump.ogg addressed');
    assert.ok(Date.parse(seeded[0].at) > Date.parse(seeded[1].at));

    // Live record() prepends above seeded events
    store.record(gameDir, {
      kind: 'mcp_tool',
      actor: { kind: 'agent', name: 'Playwright Agent', transport: 'http' },
      title: 'Read open review queue',
    });
    const afterRecord = store.list(gameDir);
    assert.equal(afterRecord.length, 3);
    assert.equal(afterRecord[0].actor.name, 'Playwright Agent');

    // clear() removes local cache so next list() re-seeds cleanly
    store.clear(gameDir);
    const afterClear = store.list(gameDir);
    assert.equal(afterClear.length, 2);
    assert.equal(afterClear[0].title, 'Marked assets/audio/jump.ogg addressed');
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});

test('ProjectActivityStore filters legacy .meta and _meshes/ file_changed events on read', () => {
  const cacheRoot = makeTempDir('mise-act-legacy-cache-');
  const gameDir = makeTempDir('mise-act-legacy-game-');
  try {
    const store = new ProjectActivityStore({ cacheRoot });
    // Seed an event so the cache file is created on disk
    store.record(gameDir, {
      kind: 'file_changed',
      actor: { kind: 'agent', name: 'File watcher' },
      title: 'Modified data/tuning.json',
      targetKey: 'tuning.json',
    });
    // Inject legacy noisy .meta and _meshes/ events directly into persisted JSON
    const actDir = path.join(cacheRoot, 'activity');
    const files = fs.readdirSync(actDir).filter((f) => f.endsWith('.json'));
    assert.equal(files.length, 1);
    const filePath = path.join(actDir, files[0]);
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
      version: number;
      lastSeenAt: string | null;
      events: Array<Record<string, unknown>>;
    };
    raw.events.push(
      {
        id: 'legacy_meta',
        at: new Date().toISOString(),
        kind: 'file_changed',
        actor: { kind: 'agent', name: 'File watcher' },
        title: 'Modified data/VehicleHandlingConfig.json.meta',
        targetKey: 'VehicleHandlingConfig.json.meta',
      },
      {
        id: 'legacy_mesh',
        at: new Date().toISOString(),
        kind: 'file_changed',
        actor: { kind: 'agent', name: 'File watcher' },
        title: 'Modified data/Scenes/_meshes/track.obj',
        targetKey: 'Scenes/_meshes/track.obj',
      }
    );
    fs.writeFileSync(filePath, JSON.stringify(raw, null, 2), 'utf-8');

    const listed = store.list(gameDir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].title, 'Modified data/tuning.json');
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
    fs.rmSync(gameDir, { recursive: true, force: true });
  }
});
