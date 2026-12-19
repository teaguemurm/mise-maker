import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  extractOptionsFromData,
  filterAssetsForField,
  matchesFieldPath,
  matchesFileGlob,
  resolveFieldDescriptor,
} from '../src/shared/dataFields.ts';
import { loadStudioContextForDir, TOOL_ROOT } from './config.ts';
import { loadDataFieldsConfig, resolveDataFieldContext } from './dataFields.ts';

describe('smart data fields — matching & Layer 1/2 inference', () => {
  it('matches file globs and nested field path wildcards accurately', () => {
    assert.equal(matchesFileGlob('scenes/courtyard.json', 'scenes/*.json'), true);
    assert.equal(matchesFileGlob('data/scenes/courtyard.json', 'scenes/*.json'), true);
    assert.equal(matchesFileGlob('scenes/nested/a.json', 'scenes/*.json'), false);
    assert.equal(matchesFileGlob('scenes/nested/a.json', 'scenes/**/*.json'), true);
    assert.equal(matchesFileGlob('items.json', 'items.json'), true);

    assert.equal(matchesFieldPath(['objects', 2, 'loot'], 'objects[*].loot'), true);
    assert.equal(matchesFieldPath(['objects', 2, 'color'], 'objects[*].loot'), false);
    assert.equal(matchesFieldPath(['nodes', 0, 'choices', 1, 'next'], 'nodes[*].choices[*].next'), true);
    assert.equal(matchesFieldPath(['player_move_speed'], 'player_move_speed'), true);
    assert.equal(matchesFieldPath(['a', 'b', 'color'], '**.color'), true);
  });

  it('infers Layer 1 widgets zero-config (hex color, RGB tuple, asset, sibling enum, units, 0..1 range, tags, id)', () => {
    // Hex color
    const hexDesc = resolveFieldDescriptor({ keyName: 'color', path: ['color'], value: '#e3b341' });
    assert.equal(hexDesc.widget, 'color');
    assert.equal(hexDesc.colorFormat, 'hex');

    // Normalized RGB tuple
    const rgbDesc = resolveFieldDescriptor({
      keyName: 'ambient_tint',
      path: ['rooms', 0, 'ambient_tint'],
      value: [1.0, 0.88, 0.72],
    });
    assert.equal(rgbDesc.widget, 'color');
    assert.equal(rgbDesc.colorFormat, 'rgb-normalized');

    // Asset path
    const glbDesc = resolveFieldDescriptor({ keyName: 'asset', path: ['asset'], value: 'models/chest.glb' });
    assert.equal(glbDesc.widget, 'asset');
    assert.equal(glbDesc.assetModality, 'model');

    const sfxDesc = resolveFieldDescriptor({ keyName: 'sfx_hit', path: ['sfx_hit'], value: 'audio/hit.ogg' });
    assert.equal(sfxDesc.widget, 'asset');
    assert.equal(sfxDesc.assetModality, 'audio');

    // Sibling enum suggestions
    const siblings = [
      { id: 'a', kind: 'pickup' },
      { id: 'b', kind: 'enemy' },
      { id: 'c', kind: 'architecture' },
    ];
    const kindDesc = resolveFieldDescriptor({
      keyName: 'kind',
      path: ['objects', 0, 'kind'],
      value: 'pickup',
      siblingRecords: siblings,
    });
    assert.equal(kindDesc.widget, 'enum');
    assert.equal(kindDesc.allowCustom, true);
    assert.deepEqual(
      kindDesc.options.map((o) => o.value),
      ['architecture', 'enemy', 'pickup']
    );

    // Unit suffix & 0..1 range
    const framesDesc = resolveFieldDescriptor({ keyName: 'windup_frames', path: ['windup_frames'], value: 6 });
    assert.equal(framesDesc.widget, 'number');
    assert.equal(framesDesc.unit, 'f');
    assert.match(framesDesc.unitTooltip || '', /100ms @ 60fps/);

    const ratioDesc = resolveFieldDescriptor({ keyName: 'air_control', path: ['air_control'], value: 0.78 });
    assert.equal(ratioDesc.widget, 'range');
    assert.equal(ratioDesc.min, 0);
    assert.equal(ratioDesc.max, 1);

    // String array -> tags
    const tagsDesc = resolveFieldDescriptor({
      keyName: 'tags',
      path: ['tags'],
      value: ['relic', 'sunstone'],
    });
    assert.equal(tagsDesc.widget, 'tags');

    // Protected ID
    const idDesc = resolveFieldDescriptor({ keyName: 'id', path: ['objects', 0, 'id'], value: 'relic_chest' });
    assert.equal(idDesc.protectedIdentity, true);

    // Non-media engine paths (.asset, .prefab, .unity, .cs, .tscn) stay plain text (no false "Missing asset" warning)
    const unityAssetDesc = resolveFieldDescriptor({
      keyName: 'source_asset',
      path: ['source_asset'],
      value: 'Assets/Data/WeaponStats.asset',
    });
    assert.equal(unityAssetDesc.widget, 'text');

    const prefabDesc = resolveFieldDescriptor({
      keyName: 'enemy_prefab',
      path: ['enemy_prefab'],
      value: 'Assets/Prefabs/Boss.prefab',
    });
    assert.equal(prefabDesc.widget, 'text');

    // .fbx and .obj paths infer 3D model asset pickers
    const fbxDesc = resolveFieldDescriptor({
      keyName: 'model',
      path: ['model'],
      value: 'Assets/Art/watchtower.fbx',
    });
    assert.equal(fbxDesc.widget, 'asset');
    assert.equal(fbxDesc.assetModality, 'model');

    const objDesc = resolveFieldDescriptor({
      keyName: 'mesh',
      path: ['mesh'],
      value: 'Assets/Art/crate.obj',
    });
    assert.equal(objDesc.widget, 'asset');
    assert.equal(objDesc.assetModality, 'model');
  });

  it('extracts $self options and supports exact-match record filtering', () => {
    const doc = {
      items: [
        { id: 'a', name: 'Sunstone Signet', rarity: 'Relic', droppable: true },
        { id: 'b', name: 'Keep Master Key', rarity: 'Quest', droppable: false },
      ],
    };
    const filtered = extractOptionsFromData(doc, {
      path: 'items',
      valueKey: 'name',
      labelKey: 'name',
      detailKey: 'rarity',
      filter: { droppable: true },
    });
    assert.deepEqual(filtered, [{ value: 'Sunstone Signet', label: 'Sunstone Signet', detail: 'Relic' }]);
  });
});

describe('smart data fields — sidecar resolution & example games', () => {
  it('merges studio.config.json#dataFields with .mise-maker/data-fields.json (disk file takes precedence)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-df-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'assets', 'models'), { recursive: true });
      fs.mkdirSync(path.join(dir, '.mise-maker'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'studio.config.json'),
        JSON.stringify({
          project: 'df-test',
          title: 'DF Test',
          genre: '3d-action-rpg',
          dataFormat: 'json',
          dataFields: {
            'scenes/*.json': {
              'objects[*].kind': { widget: 'enum', options: ['inline_a'] },
            },
          },
        }),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, '.mise-maker', 'data-fields.json'),
        JSON.stringify({
          version: 1,
          files: {
            'scenes/*.json': {
              'objects[*].kind': { widget: 'enum', options: ['disk_a', 'disk_b'] },
            },
          },
        }),
        'utf-8'
      );
      const ctx = loadStudioContextForDir(dir);
      const payload = await resolveDataFieldContext(ctx, 'scenes/test.json');
      assert.equal(payload.hasConfig, true);
      assert.deepEqual(payload.rules['objects[*].kind']?.options, ['disk_a', 'disk_b']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves Sunstone Keep filtered loot dropdown and .glb model assets live', async () => {
    const ctx = loadStudioContextForDir(path.join(TOOL_ROOT, 'examples', 'sunstone-keep'));
    const loaded = loadDataFieldsConfig(ctx);
    assert.equal(loaded.hasConfig, true);
    assert.equal(loaded.warning, null);

    const fieldCtx = await resolveDataFieldContext(ctx, 'scenes/courtyard.json');
    assert.equal(fieldCtx.hasConfig, true);

    const lootOpts = fieldCtx.resolvedOptions['objects[*].loot'] || [];
    assert.ok(lootOpts.some((o) => o.value === 'Sunstone Signet'));
    assert.ok(lootOpts.some((o) => o.value === 'Gilded Goblet'));
    assert.equal(
      lootOpts.some((o) => o.value === 'Keep Master Key'),
      false,
      'droppable: false quest item must be filtered out of loot options'
    );

    const assetRule = resolveFieldDescriptor({
      keyName: 'asset',
      path: ['objects', 2, 'asset'],
      value: 'models/chest.glb',
      fieldContext: fieldCtx,
    });
    assert.equal(assetRule.widget, 'asset');
    const filteredModels = filterAssetsForField(fieldCtx.assets, assetRule);
    assert.ok(filteredModels.length >= 10);
    assert.ok(filteredModels.every((a) => a.rel.startsWith('models/') && a.rel.endsWith('.glb')));
  });

  it('resolves Lantern Ward $self dialogue/quest references and detects missing_boss_chamber', async () => {
    const ctx = loadStudioContextForDir(path.join(TOOL_ROOT, 'examples', 'lantern-ward'));
    const fieldCtx = await resolveDataFieldContext(ctx, 'quests/crypt_seal.json');
    assert.equal(fieldCtx.hasConfig, true);

    const questData = JSON.parse(
      fs.readFileSync(path.join(TOOL_ROOT, 'examples', 'lantern-ward', 'data', 'quests', 'crypt_seal.json'), 'utf-8')
    );
    const nextDesc = resolveFieldDescriptor({
      keyName: 'next',
      path: ['nodes', 1, 'next'],
      value: 'missing_boss_chamber',
      fieldContext: fieldCtx,
      draftData: questData,
    });
    assert.equal(nextDesc.widget, 'ref');
    assert.ok(nextDesc.options.some((o) => o.value === 'find_gate'));
    assert.ok(nextDesc.options.some((o) => o.value === 'gate_opened'));
    assert.equal(
      nextDesc.options.some((o) => o.value === 'missing_boss_chamber'),
      false,
      'broken target node should not appear in valid $self options'
    );
  });

  it('auto-expands drifted range bounds and unions unlisted static enum values', () => {
    const fieldContext = {
      fileRel: 'weapons.json',
      hasConfig: true,
      rules: {
        'weapons[*].damage': { widget: 'range' as const, min: 1, max: 100 },
        'weapons[*].archetype': { widget: 'enum' as const, options: ['rifle', 'shotgun'] },
      },
      resolvedOptions: {},
      assets: [],
    };
    const siblings = [
      { id: 'rail', damage: 132, archetype: 'sniper' },
      { id: 'm79', damage: 108, archetype: 'launcher' },
    ];

    const dmgDesc = resolveFieldDescriptor({
      keyName: 'damage',
      path: ['weapons', 0, 'damage'],
      value: 132,
      fieldContext,
      siblingRecords: siblings,
    });
    assert.equal(dmgDesc.widget, 'range');
    assert.equal(dmgDesc.max, 132);
    assert.match(dmgDesc.schemaDrift || '', /132/);

    const archDesc = resolveFieldDescriptor({
      keyName: 'archetype',
      path: ['weapons', 0, 'archetype'],
      value: 'sniper',
      fieldContext,
      siblingRecords: siblings,
    });
    assert.equal(archDesc.widget, 'enum');
    assert.ok(archDesc.options.some((o) => o.value === 'sniper'));
    assert.ok(archDesc.options.some((o) => o.value === 'launcher'));
    assert.match(archDesc.schemaDrift || '', /2 unlisted/);
  });
});
