import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { extractNarrativeGraph } from '../src/shared/narrativeGraph.ts';
import { diffPerfRuns } from '../src/shared/perfAnalysis.ts';
import { diffSimulationRuns } from '../src/shared/simDiff.ts';
import type {
  EnemiesFile,
  LevelDef,
  SimRunSnapshot,
  SpriteSheetDef,
  WeaponsFile,
} from '../src/shared/types.ts';
import { parseSceneDocument } from '../src/shared/sceneModel.ts';
import { parseWorldGrid } from '../src/shared/worldGrid.ts';
import { listRichCaptures } from './captures.ts';
import { runAllowlistedCommand } from './commands.ts';
import { loadStudioContextForDir, TOOL_ROOT } from './config.ts';
import { getCompiledCustomTabBundle, listCustomTabs } from './customTabs.ts';
import { loadDataFieldsConfig, resolveDataFieldContext } from './dataFields.ts';
import { readDesignWorkspacePayload } from './designAudit.ts';
import { listAllTuningFiles, readSchemaFile, readTuningFile } from './gameData.ts';
import { GameProcessManager } from './gameProcess.ts';
import { findInstalledGodotBinary } from './godotEditor.ts';
import { discoverGodotTscnScenes } from './godotTscn.ts';
import { rescanAssets, updateSectionVerdict } from './ledger.ts';
import { scanAssetsNode } from './nodeAssetScanner.ts';
import { readPipelinePayload, readProvenancePayload } from './pipeline.ts';
import { auditAssetBudgets, listPerfRuns, readPerfRun } from './perf.ts';
import { discoverProjects, inspectExistingProject } from './projects.ts';
import { auditProjectParity } from './sceneParity.ts';
import { listSimulationRuns, readSimulationRun } from './simulations.ts';

const SKIP_COPY_DIRS = new Set([
  'node_modules',
  'dist',
  'bin',
  'obj',
  'Obj',
  'Library',
  'Temp',
  'Logs',
  'UserSettings',
  '.utmp',
  '.godot',
  'target',
  '.vite',
]);

function copyExampleToTemp(slug: string): { dir: string; cleanup: () => void } {
  const src = path.join(TOOL_ROOT, 'examples', slug);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dc-ex-${slug}-`));
  fs.cpSync(src, tmp, {
    recursive: true,
    filter: (sourcePath) => {
      const rel = path.relative(src, sourcePath);
      if (!rel) return true;
      return !rel.split(path.sep).some((seg) => SKIP_COPY_DIRS.has(seg));
    },
  });
  const srcNodeModules = path.join(src, 'node_modules');
  if (fs.existsSync(srcNodeModules)) {
    fs.symlinkSync(
      srcNodeModules,
      path.join(tmp, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
  }
  return {
    dir: tmp,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

describe('bundled demo & test games (examples/)', () => {
  it('discovers all 7 bundled examples tagged isExample with distinct asset strategies', () => {
    const tmpReg = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mise-maker-ex-reg-')), 'projects.json');
    try {
      const list = discoverProjects(null, {
        toolRoot: TOOL_ROOT,
        scanParentDir: path.dirname(tmpReg),
        registryPath: tmpReg,
      });
      const examples = list.projects.filter((p) => p.isExample);
      assert.equal(examples.length, 7);
      const bySlug = Object.fromEntries(examples.map((p) => [p.project, p]));
      assert.equal(bySlug['ashenvale-chronicles']?.demo?.assetStrategy, 'generated');
      assert.equal(bySlug['ashenvale-chronicles']?.demo?.stack, 'phaser');
      assert.equal(bySlug['cinder-hop']?.demo?.assetStrategy, 'open-source');
      assert.equal(bySlug['cinder-hop']?.demo?.stack, 'phaser');
      assert.equal(bySlug['driftline']?.demo?.assetStrategy, 'open-source');
      assert.equal(bySlug['driftline']?.demo?.stack, 'unity');
      assert.equal(bySlug['ember-vale']?.demo?.assetStrategy, 'open-source');
      assert.equal(bySlug['ember-vale']?.demo?.stack, 'godot');
      assert.equal(bySlug['hexbound']?.demo?.assetStrategy, 'generated');
      assert.equal(bySlug['hexbound']?.demo?.stack, 'monogame');
      assert.equal(bySlug['lantern-ward']?.demo?.assetStrategy, 'mixed');
      assert.equal(bySlug['lantern-ward']?.demo?.stack, 'bevy');
      assert.equal(bySlug['sunstone-keep']?.demo?.assetStrategy, 'open-source');
      assert.equal(bySlug['sunstone-keep']?.demo?.stack, 'three');

      assert.equal(inspectExistingProject(path.join(TOOL_ROOT, 'examples', 'ashenvale-chronicles')).detectedEngine, 'phaser');
      assert.equal(inspectExistingProject(path.join(TOOL_ROOT, 'examples', 'cinder-hop')).detectedEngine, 'phaser');
      assert.equal(inspectExistingProject(path.join(TOOL_ROOT, 'examples', 'driftline')).detectedEngine, 'unity');
      assert.equal(inspectExistingProject(path.join(TOOL_ROOT, 'examples', 'ember-vale')).detectedEngine, 'godot');
      assert.equal(inspectExistingProject(path.join(TOOL_ROOT, 'examples', 'sunstone-keep')).detectedEngine, 'three');
      assert.equal(inspectExistingProject(path.join(TOOL_ROOT, 'examples', 'hexbound')).detectedEngine, 'monogame');
      assert.equal(inspectExistingProject(path.join(TOOL_ROOT, 'examples', 'lantern-ward')).detectedEngine, 'bevy');
    } finally {
      fs.rmSync(path.dirname(tmpReg), { recursive: true, force: true });
    }
  });

  it('validates Cinder Hop (100% Open-Source CC0): sprites, combat, movement, tilemaps, staging & captures', async () => {
    const { dir, cleanup } = copyExampleToTemp('cinder-hop');
    try {
      const ctx = loadStudioContextForDir(dir);
      const pipe = readPipelinePayload(ctx);
      assert.equal(pipe.config.sourcing.allow_open_source, true);
      assert.equal(pipe.config.sourcing.allow_ai_generation, false);

      const prov = readProvenancePayload(ctx);
      assert.ok(Object.keys(prov.assets).length >= 10);
      assert.ok(Object.values(prov.assets).every((e) => e.source_type === 'cc0' && e.license === 'CC0-1.0'));
      assert.match(prov.creditsMarkdown, /Kenney/);

      const { ledger, items } = scanAssetsNode(ctx);
      const jump = items.find((i) => i.rel === 'audio/jump.ogg');
      assert.ok(jump, 'jump.ogg should be discovered');
      assert.equal(jump.candidates?.length, 2, 'jump.ogg should link 2 staging candidates');

      // Sprites & referenced PNG textures
      const hero = await readSchemaFile<SpriteSheetDef>(ctx, 'sprite', 'sprites/hero.json');
      const knight = await readSchemaFile<SpriteSheetDef>(ctx, 'sprite', 'sprites/knight.json');
      assert.ok(hero.clips.length >= 4);
      assert.ok(knight.clips.length >= 2);
      assert.ok(fs.existsSync(path.join(ctx.assetsDir, hero.texture)));
      assert.ok(fs.existsSync(path.join(ctx.assetsDir, knight.texture)));

      // Combat melee + ranged + enemies
      const weapons = await readSchemaFile<WeaponsFile>(ctx, 'weapons', 'combat/weapons.json');
      const enemies = await readSchemaFile<EnemiesFile>(ctx, 'enemies', 'combat/enemies.json');
      assert.ok(weapons.weapons[0].attacks.some((a) => a.kind === 'melee'));
      assert.ok(weapons.weapons[0].attacks.some((a) => a.kind === 'ranged' && typeof a.projectile_speed === 'number'));
      assert.equal(enemies.enemies[0].id, 'ash_knight');

      // Tilemap JSON + Tiled .tmj + movement physics
      const stage1Doc = await readTuningFile(ctx, 'levels/stage_01.json');
      const stage2Doc = await readTuningFile(ctx, 'levels/stage_02_tiled.tmj');
      const g1 = parseWorldGrid('levels/stage_01.json', stage1Doc.data);
      const g2 = parseWorldGrid('levels/stage_02_tiled.tmj', stage2Doc.data);
      assert.equal(g1?.mode, 'tilemap');
      assert.equal(g2?.mode, 'tilemap');
      const moveDoc = await readTuningFile(ctx, 'movement.json');
      assert.equal(moveDoc.mode, 'structured');

      // Pre-seeded captures with camera/viewport metadata
      const caps = listRichCaptures(ctx, ledger);
      assert.ok(caps.length >= 2);
      assert.ok(caps[0].meta?.camera && caps[0].meta?.viewport);

      // Design workspace
      const design = await readDesignWorkspacePayload(ctx, { ledger, items, waveformCache: new Map() });
      assert.equal(design.gdd.exists, true);
      assert.equal(design.audit?.suggestions.length, 3);

      // Pre-seeded performance snapshots & baseline diff
      const perfRuns = listPerfRuns(ctx);
      assert.equal(perfRuns.length, 2);
      assert.equal(perfRuns[0].label, 'batched_particles');
      assert.equal(perfRuns[1].label, 'baseline_stage01');
      const perfCurr = readPerfRun(ctx, perfRuns[0].file);
      const perfBase = readPerfRun(ctx, perfRuns[1].file);
      const perfDiff = diffPerfRuns(perfCurr, perfBase);
      assert.ok(perfDiff.deltas.p95_ms < 0, 'batched_particles should improve P95 over baseline');
      assert.ok(perfDiff.deltas.hitch_count < 0, 'batched_particles should reduce hitches');

      // Playable Phaser + Vite dev server launches cleanly, reports running state & local URL, and stops cleanly
      assert.ok(fs.existsSync(path.join(dir, 'src', 'main.ts')));
      assert.ok(fs.existsSync(path.join(dir, 'src', 'miseBridge.ts')));
      const parity = auditProjectParity(ctx);
      assert.equal(parity.ok, true, `Cinder Hop parity errors: ${JSON.stringify(parity.errors)}`);
      if (fs.existsSync(path.join(dir, 'node_modules'))) {
        const proc = new GameProcessManager(ctx);
        try {
          const started = await proc.startAndWait(6000);
          assert.equal(started.state, 'running');
          assert.match(started.url || '', /^http:\/\/127\.0\.0\.1:\d+/);
        } finally {
          await proc.stop();
        }
      }
    } finally {
      cleanup();
    }
  });

  it('validates Hexbound (100% Generated): hex/square grids, TOML tuning, simulations diff + live runner, and custom tab', async () => {
    const { dir, cleanup } = copyExampleToTemp('hexbound');
    try {
      const ctx = loadStudioContextForDir(dir);
      const pipe = readPipelinePayload(ctx);
      assert.equal(pipe.config.sourcing.allow_open_source, false);
      assert.equal(pipe.config.sourcing.allow_ai_generation, true);

      const prov = readProvenancePayload(ctx);
      assert.ok(Object.keys(prov.assets).length >= 10);
      assert.ok(Object.values(prov.assets).every((e) => e.license === 'Generated-In-House'));

      const { items } = scanAssetsNode(ctx);
      const cardSfx = items.find((i) => i.rel === 'audio/card_play.wav');
      assert.ok(cardSfx, 'card_play.wav should be discovered');
      assert.equal(cardSfx.candidates?.length, 2, 'card_play.wav should link 2 staging candidates');

      // Hex + Square tactical grids
      const hexDoc = await readTuningFile(ctx, 'boards/bridge_ambush.json');
      const sqDoc = await readTuningFile(ctx, 'boards/vault_puzzle.json');
      assert.equal(parseWorldGrid('boards/bridge_ambush.json', hexDoc.data)?.mode, 'tactical-hex');
      assert.equal(parseWorldGrid('boards/vault_puzzle.json', sqDoc.data)?.mode, 'tactical-square');

      // Multi-format TOML tuning file
      const allData = listAllTuningFiles(ctx);
      assert.ok(allData.some((f) => f.rel === 'rules.toml'));
      const tomlDoc = await readTuningFile(ctx, 'rules.toml');
      assert.equal(tomlDoc.format, 'toml');

      // Pre-baked simulation snapshots & diff
      const runs = listSimulationRuns(ctx);
      assert.equal(runs.length, 2);
      const curr = readSimulationRun(ctx, runs[0].file);
      const base = readSimulationRun(ctx, runs[1].file);
      const diff = diffSimulationRuns(curr, base);
      assert.ok(diff.tuningDiff.length > 0 || diff.entityStatDiff.length > 0);
      assert.ok(diff.entityMovers.length > 0);

      // Execute live Monte Carlo runner into temp output
      const liveOut = path.join(dir, 'docs', 'simulations', '2026-04-03_test_live.json');
      execFileSync('node', [path.join(dir, 'scripts', 'run_sim.mjs')], {
        env: { ...process.env, MISE_MAKER_SIM_LABEL: 'test_live', MISE_MAKER_SIM_SEEDS: '10', MISE_MAKER_SIM_OUT: liveOut },
      });
      const liveSnap = JSON.parse(fs.readFileSync(liveOut, 'utf-8')) as SimRunSnapshot;
      assert.equal(liveSnap.version, 1);
      assert.equal(liveSnap.label, 'test_live');
      assert.ok((liveSnap.entities?.length || 0) >= 8);

      // Custom .mise-maker/tabs/deck-curve.tsx compiles cleanly via esbuild
      const { tabs } = await listCustomTabs(ctx);
      assert.equal(tabs.length, 1);
      assert.equal(tabs[0].id, 'deck-curve');
      assert.equal(tabs[0].compileError, undefined);
      const compiled = await getCompiledCustomTabBundle(ctx, 'deck-curve');
      assert.ok(compiled?.code);
      assert.match(compiled.code, /DeckCurveTab|deck-curve/);

      // C# + MonoGame flagship project files
      assert.ok(fs.existsSync(path.join(dir, 'Hexbound.csproj')));
      assert.ok(fs.existsSync(path.join(dir, 'Program.cs')));
      assert.ok(fs.existsSync(path.join(dir, 'src', 'HexboundGame.cs')));
      assert.ok(fs.existsSync(path.join(dir, 'src', 'MiseBridge.cs')));
      assert.ok(fs.existsSync(path.join(dir, 'tests', 'Hexbound.Tests.csproj')));
      const parity = auditProjectParity(ctx);
      assert.equal(parity.ok, true, `Hexbound parity errors: ${JSON.stringify(parity.errors)}`);
      if (process.env.MISE_MAKER_TEST_NATIVE === '1') {
        execFileSync('dotnet', ['test', path.join(dir, 'tests', 'Hexbound.Tests.csproj')], { stdio: 'pipe' });
      }
    } finally {
      cleanup();
    }
  });

  it('validates Lantern Ward (Mixed + 3D): narrative clean + linter errors, Room Blueprint LevelDef, 3D GLB & custom rubric', async () => {
    const { dir, cleanup } = copyExampleToTemp('lantern-ward');
    try {
      const ctx = loadStudioContextForDir(dir);
      const pipe = readPipelinePayload(ctx);
      assert.equal(pipe.config.sourcing.allow_open_source, true);
      assert.equal(pipe.config.sourcing.allow_ai_generation, true);

      const prov = readProvenancePayload(ctx);
      const types = new Set(Object.values(prov.assets).map((e) => e.source_type));
      assert.ok(types.has('cc0') && types.has('generated'), 'Lantern Ward provenance must contain both cc0 and generated assets');

      const { ledger, items } = scanAssetsNode(ctx);
      const mods = new Set(items.map((i) => i.modality));
      assert.ok(mods.has('visual') && mods.has('audio') && mods.has('model'), 'Lantern Ward should exercise visual, audio, and 3D model modalities');

      // Also verify full rescanAssets() normalizes .glb to modality 'model' & preserves narrative/design/perf reviews
      const scanCache = { ledger, items, waveformCache: new Map() };
      updateSectionVerdict(ctx, scanCache, 'perf_reviews', {
        key: 'lantern::budget::test',
        status: 'edit',
        tags: ['oversized-asset'],
        note: 'Preserve perf_reviews across uv rescan',
      });
      const fullScan = await rescanAssets(ctx, scanCache);
      const glbItem = fullScan.items.find((i) => i.rel.endsWith('relic_chest.glb'));
      assert.ok(glbItem, 'relic_chest.glb should appear in rescanAssets');
      assert.equal(glbItem.modality, 'model', 'relic_chest.glb must have modality "model"');
      assert.ok(Object.keys(fullScan.ledger.narrative_reviews).length >= 2, 'rescanAssets must preserve narrative_reviews');
      assert.ok(Object.keys(fullScan.ledger.design_reviews).length >= 1, 'rescanAssets must preserve design_reviews');
      assert.equal(
        fullScan.ledger.perf_reviews['lantern::budget::test']?.status,
        'edit',
        'rescanAssets must preserve perf_reviews'
      );

      // Static multi-modality asset budget audit (visual + audio + 3D GLB)
      const budgetReport = auditAssetBudgets(ctx);
      assert.ok(budgetReport.totals.visual_count > 0);
      assert.ok(budgetReport.totals.audio_count > 0);
      assert.ok(budgetReport.totals.model_count > 0);
      const glbBudget = budgetReport.items.find((i) => i.rel.endsWith('relic_chest.glb'));
      assert.ok(glbBudget && (glbBudget.mesh_count ?? 0) >= 1, 'GLB budget audit should parse mesh count');

      // Narrative Graph: clean dialogue + WIP quest with linter issues
      const innDoc = await readTuningFile(ctx, 'dialogue/innkeeper.json');
      const questDoc = await readTuningFile(ctx, 'quests/crypt_seal.json');
      const innGraph = extractNarrativeGraph('dialogue/innkeeper.json', innDoc.data);
      const questGraph = extractNarrativeGraph('quests/crypt_seal.json', questDoc.data);
      assert.ok(innGraph);
      assert.equal(
        innGraph.issues.filter((i) => i.severity !== 'info').length,
        0,
        'innkeeper.json should have zero errors or warnings'
      );
      assert.ok(questGraph);
      const kinds = new Set(questGraph.issues.map((i) => i.kind));
      assert.ok(kinds.has('broken-link'), 'crypt_seal.json should trigger broken-link');
      assert.ok(kinds.has('orphan'), 'crypt_seal.json should trigger orphan');
      assert.ok(kinds.has('dead-end'), 'crypt_seal.json should trigger dead-end');

      // Top-down Room Blueprint (LevelDef)
      const level = await readSchemaFile<LevelDef>(ctx, 'level', 'levels/sanctuary.json');
      assert.equal(level.rooms.length, 3);
      assert.equal(level.gates.length, 1);
      assert.equal(level.secret_walls.length, 1);
      assert.equal(level.torches.length, 3);

      // Custom design rubric & audit
      const design = await readDesignWorkspacePayload(ctx, { ledger, items, waveformCache: new Map() });
      assert.equal(design.rubricExistsOnDisk, true);
      assert.ok(design.rubric.categories.some((c) => c.id === 'mystery-clues-pacing'));
      assert.equal(design.audit?.suggestions.length, 3);

      // Rust + Bevy flagship project files
      assert.ok(fs.existsSync(path.join(dir, 'Cargo.toml')));
      assert.ok(fs.existsSync(path.join(dir, 'src', 'main.rs')));
      assert.ok(fs.existsSync(path.join(dir, 'src', 'level_data.rs')));
      assert.ok(fs.existsSync(path.join(dir, 'src', 'mise_bridge.rs')));
      assert.equal(level.npcs?.length, 1, 'Lantern Ward sanctuary.json should author Mara in npcs[]');
      const parity = auditProjectParity(ctx);
      assert.equal(parity.ok, true, `Lantern Ward parity errors: ${JSON.stringify(parity.errors)}`);
      if (process.env.MISE_MAKER_TEST_NATIVE === '1') {
        execFileSync('cargo', ['test', '--manifest-path', path.join(dir, 'Cargo.toml')], { stdio: 'pipe' });
      }
    } finally {
      cleanup();
    }
  });

  it('validates Sunstone Keep (3D CC0): 3D scene parsing, Kenney Mini Dungeon .glb models, provenance & playable boot', async () => {
    const { dir, cleanup } = copyExampleToTemp('sunstone-keep');
    try {
      const ctx = loadStudioContextForDir(dir);
      const prov = readProvenancePayload(ctx);
      assert.ok(Object.keys(prov.assets).length >= 12);
      assert.ok(Object.values(prov.assets).every((e) => e.source_type === 'cc0' && e.license === 'CC0-1.0'));
      assert.match(prov.creditsMarkdown, /Kenney/);

      const { items } = scanAssetsNode(ctx);
      const glbModels = items.filter((i) => i.modality === 'model');
      const audioFiles = items.filter((i) => i.modality === 'audio');
      assert.ok(glbModels.length >= 12, 'Sunstone Keep should discover >= 12 Kenney Mini Dungeon .glb models');
      assert.ok(audioFiles.length >= 4, 'Sunstone Keep should discover >= 4 CC0 audio files under assets/audio/');
      const parity = auditProjectParity(ctx);
      assert.equal(parity.ok, true, `Sunstone Keep parity errors: ${JSON.stringify(parity.errors)}`);

      const sceneDoc = await readTuningFile(ctx, 'scenes/courtyard.json');
      assert.equal(sceneDoc.mode, 'structured');
      const parsed3d = parseSceneDocument('scenes/courtyard.json', sceneDoc.data);
      assert.ok(parsed3d);
      assert.equal(parsed3d.dimension, '3d');
      assert.ok(parsed3d.objects.length >= 10);
      assert.ok(parsed3d.objects.some((o) => o.id === 'relic_chest' && o.assetRel === 'models/chest.glb'));

      assert.ok(fs.existsSync(path.join(dir, 'src', 'main.ts')));
      assert.ok(fs.existsSync(path.join(dir, 'src', 'miseBridge.ts')));

      // Verify Sunstone Keep stair ramp height (yaw-aware 0 -> 0.9m) and side/back solid colliders
      const THREE = await import('three');
      const { CourtyardCollisionWorld } = await import('../../examples/sunstone-keep/src/collision.ts');
      const collisionWorld = new CourtyardCollisionWorld();
      const stairMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 0.9, 1));
      stairMesh.position.y = 0.45; // local bounds [-0.5..0.5, 0..0.9, -0.5..0.5]
      const stairRoot = new THREE.Group();
      stairRoot.add(stairMesh);
      stairRoot.position.set(0, 0, 4);
      stairRoot.rotation.set(0, Math.PI, 0); // rotated 180° like entry_stairs: low end at -Z (z=2.9), high end at +Z (z=5.1)
      stairRoot.scale.set(2.2, 1.0, 2.2);
      collisionWorld.upsertFromObject('entry_stairs', stairRoot, {
        asset: 'models/stairs.glb',
        kind: 'prop',
      });
      const lowY = collisionWorld.sampleGroundY(0, 3.0);
      const midY = collisionWorld.sampleGroundY(0, 4.0);
      const highY = collisionWorld.sampleGroundY(0, 5.0);
      assert.ok(lowY < 0.15, `Expected low end of stairs near 0m, got ${lowY}`);
      assert.ok(midY > 0.35 && midY < 0.55, `Expected midpoint of stairs near 0.45m, got ${midY}`);
      assert.ok(highY > 0.78 && highY <= 0.91, `Expected top of stairs near 0.9m, got ${highY}`);
      // Side cheek wall blocks walking laterally through the upper stair flank
      const sideAttempt = collisionWorld.resolveCircleMovement(1.05, 4.4, 0.35);
      assert.equal(sideAttempt.hit, true, 'Expected side stair cheek collider to block lateral entry');
      assert.ok(sideAttempt.x > 1.15, `Expected side stair collider to push player out, got x=${sideAttempt.x}`);

      // Verify smart data-fields schema across Sunstone Keep
      const df = loadDataFieldsConfig(ctx);
      assert.equal(df.hasConfig, true);
      assert.equal(df.warning, null);
      const courtyardFields = await resolveDataFieldContext(ctx, 'scenes/courtyard.json', items);
      assert.ok((courtyardFields.resolvedOptions['objects[*].loot']?.length ?? 0) >= 4);

      // Verify all 7 bundled examples ship valid .mise-maker/data-fields.json schemas
      for (const slug of ['ashenvale-chronicles', 'cinder-hop', 'driftline', 'ember-vale', 'hexbound', 'lantern-ward', 'sunstone-keep']) {
        const exCtx = loadStudioContextForDir(path.join(TOOL_ROOT, 'examples', slug));
        const exDf = loadDataFieldsConfig(exCtx);
        assert.equal(exDf.hasConfig, true, `${slug} should include .mise-maker/data-fields.json`);
        assert.equal(exDf.warning, null, `${slug} data-fields.json should parse cleanly`);
      }
      if (fs.existsSync(path.join(dir, 'node_modules'))) {
        const proc = new GameProcessManager(ctx);
        try {
          const started = await proc.startAndWait(6000);
          assert.equal(started.state, 'running');
          assert.match(started.url || '', /^http:\/\/127\.0\.0\.1:\d+/);
        } finally {
          await proc.stop();
        }
      }
    } finally {
      cleanup();
    }
  });

  it('validates Ashenvale Chronicles (2D JRPG Showcase): 3 maps, 25 assets, multi-NPC dialogue, custom tab & parity', async () => {
    const { dir, cleanup } = copyExampleToTemp('ashenvale-chronicles');
    try {
      const ctx = loadStudioContextForDir(dir);
      const prov = readProvenancePayload(ctx);
      assert.ok(Object.keys(prov.assets).length >= 24, 'Ashenvale provenance should track >= 24 assets');

      const { ledger, items } = scanAssetsNode(ctx);
      assert.ok(items.filter((i) => i.modality === 'visual').length >= 18);
      assert.ok(items.filter((i) => i.modality === 'audio').length >= 6);

      // 3 data-driven 2D maps with authored 2D cameras & WYSIWYG floor/sprite metadata
      for (const sceneRel of ['scenes/ashenvale_town.json', 'scenes/sunlit_meadow.json', 'scenes/sunken_crypt.json']) {
        const doc = await readTuningFile(ctx, sceneRel);
        const parsed = parseSceneDocument(sceneRel, doc.data);
        assert.ok(parsed, `${sceneRel} should parse`);
        assert.equal(parsed.dimension, '2d');
        assert.ok(parsed.bounds && parsed.bounds.width > 0 && parsed.bounds.height > 0, `${sceneRel} should expose bounds`);
        assert.ok(parsed.backgroundTexture, `${sceneRel} should expose biome/backgroundTexture for WYSIWYG`);
        assert.equal(parsed.tileSize, 64, `${sceneRel} should expose 64px tileSize`);
        assert.ok(parsed.objects.some((o) => o.shape === 'camera'), `${sceneRel} should define a 2D camera`);
        assert.ok(
          parsed.objects.some((o) => o.kind === 'player' && o.assetRel === 'sprites/hero_sheet.png' && o.spriteFrame === 0 && o.frameSize?.[0] === 24),
          `${sceneRel} player spawn should expose spritesheet frame metadata`
        );
      }

      // Multi-NPC entryNodes on town_square.json produce 0 false-positive orphans & extract requiresFlags/setFlags
      const townDlg = await readTuningFile(ctx, 'dialogue/town_square.json');
      const townGraph = extractNarrativeGraph('dialogue/town_square.json', townDlg.data);
      assert.ok(townGraph);
      assert.equal(townGraph.issues.filter((i) => i.kind === 'orphan').length, 0, 'Multi-NPC entryNodes should have 0 orphans');
      assert.ok(townGraph.allFlags.includes('quest_herbs_active'), 'setFlags should be extracted into allFlags');
      assert.ok(townGraph.allFlags.includes('has_moonleaf'), 'requiresFlags should be extracted into allFlags');

      // Custom tab Quest Ledger compiles cleanly and exposes MCP companion
      const { tabs: customTabs } = await listCustomTabs(ctx);
      const questTab = customTabs.find((t) => t.id === 'quest-ledger');
      assert.ok(questTab, 'quest-ledger custom tab should be discovered');
      assert.equal(questTab.hasMcpCompanion, true);
      const bundle = await getCompiledCustomTabBundle(ctx, 'quest-ledger');
      assert.ok(bundle && bundle.code.length > 100);

      // Session captures & zero parity drift
      const caps = listRichCaptures(ctx, ledger);
      assert.ok(caps.length >= 2, 'Ashenvale should ship starter session captures');
      const parity = auditProjectParity(ctx);
      assert.equal(parity.ok, true, `Ashenvale parity errors: ${JSON.stringify(parity.errors)}`);
    } finally {
      cleanup();
    }
  });

  it('validates Driftline (Unity 6 CC0 Kenney Racer): Read-Only 3D World Mirror, Track Designer custom tab, ScriptableObject tuning & .meta filtering', async () => {
    const { dir, cleanup } = copyExampleToTemp('driftline');
    try {
      const ctx = loadStudioContextForDir(dir);
      const pipe = readPipelinePayload(ctx);
      assert.equal(pipe.existsOnDisk, true);
      assert.equal(pipe.config.sourcing.allow_open_source, true);
      assert.equal(pipe.config.sourcing.allow_ai_generation, false);
      const inspected = inspectExistingProject(dir);
      assert.equal(inspected.detectedEngine, 'unity');
      assert.equal(inspected.detectedEngineVersion, 'Unity 6000.3.10f1');

      const prov = readProvenancePayload(ctx);
      assert.ok(Object.keys(prov.assets).length >= 16);
      assert.ok(Object.values(prov.assets).every((e) => e.source_type === 'cc0' && e.license === 'CC0-1.0'));
      assert.match(prov.creditsMarkdown, /Kenney/);

      // Asset scanner discovers real Kenney .glb/.fbx/.png/.ogg assets and skips all .meta sidecars
      const { ledger, items } = scanAssetsNode(ctx);
      assert.ok(items.filter((i) => i.modality === 'model').length >= 12);
      assert.ok(items.filter((i) => i.modality === 'audio').length >= 4);
      assert.ok(items.every((i) => !i.rel.endsWith('.meta')), 'Unity .meta files must never appear in Assets tab');
      const boostSfx = items.find((i) => i.rel === 'Audio/boost_whoosh.ogg');
      assert.ok(boostSfx, 'boost_whoosh.ogg should be discovered');
      assert.equal(boostSfx.candidates?.length, 2, 'boost_whoosh.ogg should link 2 staging candidates');

      // Read-Only Unity 3D World Mirror
      const sceneFile = await readTuningFile(ctx, 'Scenes/CoastalCircuit.scene.json');
      const parsedScene = parseSceneDocument('Scenes/CoastalCircuit.scene.json', sceneFile.data);
      assert.ok(parsedScene);
      assert.equal(parsedScene.dimension, '3d');
      assert.equal(parsedScene.editable, false);
      assert.equal(parsedScene.coordinateSystem, 'left-handed');
      assert.equal(parsedScene.sourceEngine, 'unity');
      assert.equal(parsedScene.sourceScene, 'Assets/Scenes/CoastalCircuit.unity');
      assert.ok(parsedScene.objects.length >= 15);
      assert.ok(parsedScene.objects.some((o) => o.hierarchyPath === 'Circuit/Landmarks/StartFinishGantry'));

      // Custom Track Designer tab compiles cleanly + MCP companion computes circuit telemetry
      const { tabs: customTabs } = await listCustomTabs(ctx);
      const trackTab = customTabs.find((t) => t.id === 'track-designer');
      assert.ok(trackTab, 'track-designer custom tab should be discovered');
      assert.equal(trackTab.compileError, undefined);
      assert.equal(trackTab.hasMcpCompanion, true);
      const bundle = await getCompiledCustomTabBundle(ctx, 'track-designer');
      assert.ok(bundle && bundle.code.length > 200);

      // Unity captures, Before/After perf runs, bridge scripts & parity audit
      const caps = listRichCaptures(ctx, ledger);
      assert.ok(caps.length >= 2);
      assert.match(String(caps[0].meta?.engine || ''), /Unity 6000/);

      const perfRuns = listPerfRuns(ctx);
      assert.equal(perfRuns.length, 2);
      const pooledRun = perfRuns.find((r) => r.label === 'pooled_skid_trails');
      const baselineRun = perfRuns.find((r) => r.label === 'baseline_skid_particles');
      assert.ok(pooledRun && baselineRun);
      const perfDiff = diffPerfRuns(readPerfRun(ctx, pooledRun.file), readPerfRun(ctx, baselineRun.file));
      assert.ok(perfDiff.deltas.p95_ms < 0, 'pooled_skid_trails should improve P95 over baseline');

      assert.ok(fs.existsSync(path.join(dir, 'Assets', 'MiseMaker', 'MiseBridge.cs')));
      assert.ok(fs.existsSync(path.join(dir, 'Assets', 'MiseMaker', 'Editor', 'MiseTuningSync.cs')));
      assert.ok(fs.existsSync(path.join(dir, 'Assets', 'MiseMaker', 'Editor', 'MiseSceneSync.cs')));
      assert.ok(fs.existsSync(path.join(dir, 'Assets', 'MiseMaker', 'Editor', 'MiseLogStream.cs')));

      // Every m_LocalRotation quaternion in CoastalCircuit.unity must be unit-normalized (prevents Unity QuaternionToEuler warnings)
      const unitySceneText = fs.readFileSync(path.join(dir, 'Assets', 'Scenes', 'CoastalCircuit.unity'), 'utf-8');
      const rotMatches = [
        ...unitySceneText.matchAll(/m_LocalRotation:\s*\{x:\s*([-\d.]+),\s*y:\s*([-\d.]+),\s*z:\s*([-\d.]+),\s*w:\s*([-\d.]+)\}/g),
      ];
      assert.ok(rotMatches.length >= 4, 'CoastalCircuit.unity should contain normalized Transform quaternions');
      for (const m of rotMatches) {
        const magSq = Number(m[1]) ** 2 + Number(m[2]) ** 2 + Number(m[3]) ** 2 + Number(m[4]) ** 2;
        assert.ok(Math.abs(magSq - 1) < 1e-4, `Quaternion ${m[0]} is not normalized (|q|^2 = ${magSq})`);
      }

      const parity = auditProjectParity(ctx);
      assert.equal(parity.ok, true, `Driftline parity errors: ${JSON.stringify(parity.errors)}`);

      const verifyRes = await runAllowlistedCommand(
        ctx,
        { ledger, items, waveformCache: new Map() },
        'verify'
      );
      assert.equal(verifyRes.ok, true, `Driftline verify check should pass without Cargo: ${verifyRes.stderr}`);
      assert.equal(verifyRes.exitCode, 0);
    } finally {
      cleanup();
    }
  });

  it('validates Ember Vale (Godot 4 2.5D Hybrid): direct .tscn parsing, Sprite3D, live encounters JSON, CC0 provenance & parity', async () => {
    const { dir, cleanup } = copyExampleToTemp('ember-vale');
    try {
      const ctx = loadStudioContextForDir(dir);
      const prov = readProvenancePayload(ctx);
      assert.ok(Object.keys(prov.assets).length >= 16);
      assert.ok(Object.values(prov.assets).every((e) => e.source_type === 'cc0' && e.license === 'CC0-1.0'));
      assert.match(prov.creditsMarkdown, /Kenney/);

      const { items } = scanAssetsNode(ctx);
      assert.ok(items.some((i) => i.modality === 'model' && i.rel.endsWith('.glb')));
      assert.ok(items.some((i) => i.modality === 'visual' && i.rel === 'sprites/hero_sheet.png'));
      assert.ok(items.some((i) => i.modality === 'audio' && i.rel.endsWith('.ogg')));

      // Direct .tscn scene reading (no mirror export required)
      const tscnScenes = discoverGodotTscnScenes(ctx);
      assert.ok(tscnScenes.length >= 1, 'Should discover scenes/main.tscn directly');
      const mainScene = tscnScenes[0].scene;
      assert.equal(mainScene.sourceEngine, 'godot');
      assert.equal(mainScene.editable, false);
      assert.equal(mainScene.dimension, '3d');
      assert.ok(mainScene.objects.some((o) => o.kind === 'sprite3d' && o.label === 'Hero'));
      assert.ok(mainScene.objects.some((o) => o.assetRel === 'models/gate.glb'));
      assert.ok(mainScene.objects.some((o) => o.shape === 'light'));

      // Live-editable 2.5D JSON encounters scene
      const encDoc = await readTuningFile(ctx, 'scenes/encounters.json');
      assert.equal(encDoc.mode, 'structured');
      const parsedEnc = parseSceneDocument('scenes/encounters.json', encDoc.data);
      assert.ok(parsedEnc);
      assert.equal(parsedEnc.editable, true);
      assert.ok(parsedEnc.objects.some((o) => o.spriteBillboard === 'y' && o.assetRel === 'sprites/hero_sheet.png'));

      const perfRuns = listPerfRuns(ctx);
      assert.equal(perfRuns.length, 1);

      assert.ok(fs.existsSync(path.join(dir, 'addons', 'mise_maker', 'mise_bridge.gd')));
      const parity = auditProjectParity(ctx);
      assert.equal(parity.ok, true, `Ember Vale parity errors: ${JSON.stringify(parity.errors)}`);

      const godot = findInstalledGodotBinary();
      if (godot && godot.majorVersion === 4) {
        execFileSync(godot.binaryPath, ['--headless', '--path', dir, '--quit'], {
          stdio: 'pipe',
          timeout: 15000,
        });
      }
    } finally {
      cleanup();
    }
  });
});
