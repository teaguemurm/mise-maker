import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadStudioContextForDir } from './config.ts';
import { auditProjectParity } from './sceneParity.ts';

function makeTempProject(
  stack: 'three' | 'bevy' | 'monogame' | 'phaser',
  files: Record<string, string>
): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dc-parity-${stack}-`));
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'studio.config.json'),
    JSON.stringify(
      {
        project: `parity-${stack}`,
        title: `Parity ${stack}`,
        genre: 'action',
        assetsDir: 'assets',
        dataDir: 'data',
        capturesDir: 'docs/captures',
        ledgerPath: 'docs/review_ledger.json',
        tabs: ['assets', 'levels'],
        demo: { stack, assetStrategy: 'open-source' },
      },
      null,
      2
    )
  );
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return {
    dir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe('stack-aware Scene & Asset Parity Auditor', () => {
  it('catches hardcoded Three.js world geometry and inline-only Web Audio, and passes once data-driven', () => {
    const bad = makeTempProject('three', {
      'data/scenes/courtyard.json': JSON.stringify({
        id: 'courtyard',
        dimension: '3d',
        objects: [{ id: 'chest', asset: 'models/chest.glb', position: [0, 0, 0] }],
      }),
      'assets/models/chest.glb': 'glb-stub',
      'src/main.ts': `
        const extraWall = new THREE.Mesh(new THREE.BoxGeometry(5, 2, 1), mat);
        async function rebuildScene(data) {
          for (const obj of data.objects) {
            const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
          }
        }
      `,
      'src/sfx.ts': `
        const osc = ctx.createOscillator();
      `,
    });
    try {
      const report = auditProjectParity(loadStudioContextForDir(bad.dir));
      assert.equal(report.ok, false);
      assert.ok(report.errors.some((e) => e.code === 'hardcoded-scene-entity'));
      assert.ok(report.errors.some((e) => e.code === 'inline-only-audio'));
    } finally {
      bad.cleanup();
    }

    const good = makeTempProject('three', {
      'data/scenes/courtyard.json': JSON.stringify({
        id: 'courtyard',
        dimension: '3d',
        objects: [{ id: 'chest', asset: 'models/chest.glb', position: [0, 0, 0] }],
      }),
      'assets/models/chest.glb': 'glb-stub',
      'assets/audio/hit.ogg': 'ogg-stub',
      'src/main.ts': `
        // @mise-fx ephemeral particle cube
        const fx = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), mat);
        async function rebuildScene(data) {
          for (const obj of data.objects) {
            const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
          }
        }
      `,
      'src/sfx.ts': `
        fetch('/assets/audio/hit.ogg');
      `,
    });
    try {
      const report = auditProjectParity(loadStudioContextForDir(good.dir));
      assert.equal(report.ok, true, JSON.stringify(report.errors));
      assert.equal(report.assetCounts.audio, 1);
    } finally {
      good.cleanup();
    }
  });

  it('catches hardcoded Bevy to_world(x, y) spawns and missing asset references', () => {
    const bad = makeTempProject('bevy', {
      'data/levels/sanctuary.json': JSON.stringify({
        id: 'sanctuary',
        rooms: [{ id: 'r1', floor_texture: 'textures/missing_floor.png' }],
      }),
      'src/main.rs': `
        fn spawn_world() {
          let mara_pos = to_world(160.0, 212.0);
          asset_server.load("textures/missing_npc.png");
        }
      `,
    });
    try {
      const report = auditProjectParity(loadStudioContextForDir(bad.dir));
      assert.equal(report.ok, false);
      assert.ok(report.errors.some((e) => e.code === 'data-missing-asset'));
      assert.ok(report.errors.some((e) => e.code === 'code-missing-asset'));
      assert.ok(report.errors.some((e) => e.code === 'hardcoded-scene-entity'));
    } finally {
      bad.cleanup();
    }
  });

  it('catches missing res://assets/... references in Godot .gd scripts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-parity-godot-'));
    try {
      fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'project.godot'), 'config/name="Parity Godot"\n');
      fs.writeFileSync(
        path.join(dir, 'studio.config.json'),
        JSON.stringify({ project: 'parity-godot', title: 'Parity Godot', engine: 'godot', assetsDir: 'assets', dataDir: 'data' })
      );
      fs.writeFileSync(
        path.join(dir, 'scripts', 'main.gd'),
        'extends Node\nfunc _ready():\n\tload("res://assets/sprites/missing.png")\n'
      );
      const report = auditProjectParity(loadStudioContextForDir(dir));
      assert.equal(report.stack, 'godot');
      assert.equal(report.ok, false);
      assert.ok(report.errors.some((e) => e.code === 'code-missing-asset'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
