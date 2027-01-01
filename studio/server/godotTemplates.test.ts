import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { findInstalledGodotBinary } from './godotEditor.ts';
import { registerGodotAutoload, scaffoldGodotBridge, scaffoldMinimalGodotStarter } from './godotTemplates.ts';
import { createDefaultProjectRequest } from '../src/shared/projectPresets.ts';

describe('Godot 4 bridge & starter scaffolding (godotTemplates.ts)', () => {
  it('idempotently registers MiseBridge in project.godot [autoload] without duplicating', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-godot-autoload-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'project.godot'),
        'config_version=5\n\n[application]\nconfig/name="AutoTest"\n',
        'utf-8'
      );
      const first = registerGodotAutoload(dir);
      assert.equal(first.updated, true);
      assert.equal(first.alreadyPresent, false);

      const second = registerGodotAutoload(dir);
      assert.equal(second.updated, false);
      assert.equal(second.alreadyPresent, true);

      const content = fs.readFileSync(path.join(dir, 'project.godot'), 'utf-8');
      assert.equal((content.match(/MiseBridge=/g) || []).length, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scaffolds mise_bridge.gd and minimal runnable starter (verified with real Godot if installed)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-godot-starter-'));
    try {
      const req = { ...createDefaultProjectRequest(dir), title: 'Starter Quest', engine: 'godot' as const };
      const created = scaffoldMinimalGodotStarter(dir, req, 'starter-quest');
      assert.ok(created.includes('project.godot'));
      assert.ok(created.includes('scenes/main.tscn'));
      assert.ok(created.includes('scripts/main.gd'));
      assert.ok(created.includes('data/tuning.json'));
      assert.ok(created.includes('addons/mise_maker/mise_bridge.gd'));

      // Re-running bridge scaffold skips existing file cleanly
      const second = scaffoldGodotBridge(dir, { projectSlug: 'starter-quest' });
      assert.deepEqual(second.skipped, ['addons/mise_maker/mise_bridge.gd']);
      assert.equal(second.autoloadRegistered, true);

      // Verify direct verification jump & checkpoints support is baked into mise_bridge.gd
      const bridgeSrc = fs.readFileSync(path.join(dir, 'addons/mise_maker/mise_bridge.gd'), 'utf-8');
      assert.ok(bridgeSrc.includes('register_checkpoint'));
      assert.ok(bridgeSrc.includes('verify_jump_requested'));
      assert.ok(bridgeSrc.includes('MISE_VERIFY_TARGET'));
      assert.ok(bridgeSrc.includes('mise/jump_to'));
      assert.ok(bridgeSrc.includes('change_scene_to_file'));
      assert.ok(bridgeSrc.includes('"jump_to"'));
      assert.ok(bridgeSrc.includes('/api/game/verify-jump-next'));

      // Smoke-test real Godot 4 CLI headless parse when installed locally
      const godot = findInstalledGodotBinary();
      if (godot && godot.majorVersion === 4) {
        execFileSync(godot.binaryPath, ['--headless', '--path', dir, '--quit'], {
          stdio: 'pipe',
          timeout: 15000,
        });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
