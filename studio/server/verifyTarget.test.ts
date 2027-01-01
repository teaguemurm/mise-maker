import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildJumpRpcParams,
  decodeVerifyTargetParam,
  encodeVerifyTargetParam,
  formatVerifyTargetSummary,
  resolveEffectiveVerifyTarget,
  resolveJumpDispatchMethod,
  sanitizeLiveCheckpoints,
  sanitizeVerifyTarget,
  validateVerifyTargetInput,
} from '../src/shared/verifyTarget.ts';
import { defaultLedger, markLedgerItemAddressed, writeLedgerAtomic } from './ledger.ts';
import type { ResolvedStudioContext } from './config.ts';

function makeTempCtx(): { dir: string; ctx: ResolvedStudioContext } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-verify-target-'));
  const docsDir = path.join(dir, 'docs');
  const capturesDir = path.join(docsDir, 'captures');
  const dataDir = path.join(dir, 'data');
  const assetsDir = path.join(dir, 'assets');
  fs.mkdirSync(capturesDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  const ledgerPath = path.join(docsDir, 'review_ledger.json');
  writeLedgerAtomic(ledgerPath, defaultLedger());
  const ctx: ResolvedStudioContext = {
    toolRoot: dir,
    gameDir: dir,
    assetsDir,
    dataDir,
    capturesDir,
    ledgerPath,
    rawDir: null,
    stagingDir: path.join(assetsDir, '_staging'),
    previewDir: path.join(dir, '.preview'),
    apiPort: 4174,
    config: {
      project: 'test-game',
      title: 'Test Game',
      genre: 'action',
      engine: 'godot',
      defaultLevel: 'main',
      assetsDir: 'assets',
      dataDir: 'data',
      capturesDir: 'docs/captures',
      ledgerPath: 'docs/review_ledger.json',
      bevyRemoteUrl: '',
      tabs: ['home', 'review', 'assets', 'tuning', 'captures', 'pipeline'],
      capture: { silentHotkey: 'Backslash', pauseHotkey: 'F10', autoFocusNew: false, includeUi: true },
      dataFormat: 'json',
    },
  };
  return { dir, ctx };
}

describe('verifyTarget helpers', () => {
  it('sanitizes valid targets and strips forbidden prototype keys', () => {
    const raw = JSON.parse(
      '{"scene":"res://scenes/boss.tscn","checkpoint":"phase_2","label":"Boss Phase 2","position":[1.5,2,3.5],"state":{"hp":10,"__proto__":{"polluted":true},"nested":{"ok":true}},"url_params":{"stage":"2"}}'
    ) as unknown;
    const cleaned = sanitizeVerifyTarget(raw);
    assert.ok(cleaned);
    assert.equal(cleaned.scene, 'res://scenes/boss.tscn');
    assert.equal(cleaned.checkpoint, 'phase_2');
    assert.deepEqual(cleaned.position, [1.5, 2, 3.5]);
    assert.deepEqual(cleaned.state, { hp: 10, nested: { ok: true } });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.deepEqual(cleaned.url_params, { stage: '2' });
  });

  it('rejects non-mise/ rpc.method and oversized state on strict validation', () => {
    assert.throws(
      () => validateVerifyTargetInput({ rpc: { method: 'system/exec' } }),
      /mise\//
    );
    assert.throws(
      () => validateVerifyTargetInput({ state: { blob: 'x'.repeat(20_000) } }),
      /exceeds/
    );
    const validRpc = validateVerifyTargetInput({ rpc: { method: 'mise/open_shop', params: { tab: 'weapons' } } });
    assert.deepEqual(validRpc?.rpc, { method: 'mise/open_shop', params: { tab: 'weapons' } });
  });

  it('sanitizes live checkpoints and deduplicates by id', () => {
    const cps = sanitizeLiveCheckpoints([
      { id: 'spawn', label: 'Spawn', scene: 'main' },
      { id: 'spawn', label: 'Duplicate' },
      { id: '', label: 'Missing ID' },
      { id: 'boss', label: 'Boss Room', description: 'Phase 1 intro' },
    ]);
    assert.equal(cps.length, 2);
    assert.deepEqual(cps[0], { id: 'spawn', label: 'Spawn', scene: 'main' });
    assert.deepEqual(cps[1], { id: 'boss', label: 'Boss Room', description: 'Phase 1 intro' });
  });

  it('resolves effective target with precedence agent > capture > pin', () => {
    const agentRes = resolveEffectiveVerifyTarget(
      {
        agentFix: {
          summary: 'Fixed',
          verify_target: { checkpoint: 'shrine_ignited', scene: 'main' },
          addressed_at: '2026-01-01T00:00:00Z',
        },
        pin: {
          id: 'p1',
          level: 'dungeon',
          room_id: 'hall',
          x: 5,
          y: 6,
          elevation: 0,
          status: 'open',
          category: 'bug',
          note: 'fix',
          updated_at: '2026-01-01T00:00:00Z',
        },
      },
      {
        captured_at: '2026-01-01T00:00:00Z',
        source: 'hotkey',
        scene: 'courtyard',
        player: { x: 1, y: 2 },
      }
    );
    assert.equal(agentRes?.origin, 'agent');
    assert.equal(agentRes?.target.checkpoint, 'shrine_ignited');

    const capRes = resolveEffectiveVerifyTarget(
      {},
      {
        captured_at: '2026-01-01T00:00:00Z',
        source: 'hotkey',
        scene: 'courtyard',
        player: { world_pos: [3, 0.7, -1] },
        camera: { position: [0, 5, 8], fov: 46 },
        repro: { state: { wave: 3 } },
      }
    );
    assert.equal(capRes?.origin, 'capture');
    assert.equal(capRes?.target.scene, 'courtyard');
    assert.deepEqual(capRes?.target.position, [3, 0.7, -1]);
    assert.deepEqual(capRes?.target.state, { wave: 3 });

    const pinRes = resolveEffectiveVerifyTarget({
      pin: {
        id: 'p1',
        level: 'crypt',
        room_id: 'altar',
        x: 4,
        y: 1.5,
        z: -2,
        elevation: 0,
        status: 'open',
        category: 'lighting',
        note: 'dark',
        updated_at: '2026-01-01T00:00:00Z',
      },
    });
    assert.equal(pinRes?.origin, 'pin');
    assert.equal(pinRes?.target.scene, 'crypt');
    assert.deepEqual(pinRes?.target.position, [4, 1.5, -2]);
  });

  it('enforces honest capability gating in resolveJumpDispatchMethod', () => {
    const t = { scene: 'main', position: [1, 2, 3] as [number, number, number], camera: { position: [0, 4, 8] as [number, number, number] } };
    assert.equal(resolveJumpDispatchMethod(t, ['jump_to']), 'mise/jump_to');
    assert.equal(resolveJumpDispatchMethod(t, ['teleport_player']), 'mise/teleport_player');
    assert.equal(resolveJumpDispatchMethod(t, ['teleport_camera']), 'mise/teleport_camera');
    assert.equal(resolveJumpDispatchMethod(t, ['pause', 'reload_data']), null);
    assert.deepEqual(buildJumpRpcParams('mise/teleport_player', t), { x: 1, y: 2, z: 3, position: [1, 2, 3] });
    assert.equal(formatVerifyTargetSummary({ scene: 'res://scenes/boss.tscn', position: [2, 1.5] }), 'boss · (2, 1.5)');
  });

  it('round-trips base64url verify target param cleanly', () => {
    const t = { scene: 'main', checkpoint: 'shrine_ignited', label: 'Shrine ✓', position: [1.2, 0.7, -3.4] as [number, number, number] };
    const encoded = encodeVerifyTargetParam(t);
    const decoded = decodeVerifyTargetParam(encoded);
    assert.deepEqual(decoded, t);
    assert.equal(decodeVerifyTargetParam('not-valid-base64!!!'), undefined);
  });

  it('persists verify_target through markLedgerItemAddressed', () => {
    const { dir, ctx } = makeTempCtx();
    try {
      const cache = { ledger: defaultLedger(), items: [], waveformCache: new Map() };
      const out = markLedgerItemAddressed(ctx, cache, {
        section: 'general_notes',
        note: 'Fixed shrine glow',
        summary: 'Tuned shrine omni light',
        verifyHint: 'Walk to the shrine',
        verifyTarget: { scene: 'main', checkpoint: 'shrine_ignited', label: 'Shrine Ignited' },
      });
      assert.equal(out.updated.status, 're-review');
      const savedNote = out.ledger.general_notes[0];
      assert.deepEqual(savedNote.agent_fix?.verify_target, {
        scene: 'main',
        checkpoint: 'shrine_ignited',
        label: 'Shrine Ignited',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
