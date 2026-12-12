import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deleteWorldGridEntity,
  duplicateWorldGridEntity,
  parseWorldGrid,
  patchWorldGridEntityPosition,
  patchWorldGridEntityProperty,
} from '../src/shared/worldGrid.ts';

describe('World & Grid map parser & non-destructive entity patcher', () => {
  it('parses simple tilemap JSON and patches entity col/row without disturbing grid or custom keys', () => {
    const raw = {
      id: 'stage1',
      name: 'Stage 1',
      tileSize: 32,
      grid: ['......', '..==..', '##..##'],
      entities: [{ id: 'p1', kind: 'spawn', label: 'Hero', col: 0, row: 1, customFlag: 42 }],
    };
    const map = parseWorldGrid('levels/stage1.json', raw);
    assert.ok(map);
    assert.equal(map.mode, 'tilemap');
    assert.equal(map.editable, true);
    assert.equal(map.cols, 6);
    assert.equal(map.rows, 3);
    assert.equal(map.cells.length, 6);
    assert.equal(map.entities.length, 1);

    const moved = patchWorldGridEntityPosition(raw, map.entities[0], 3, 2, map.tileSize);
    assert.equal(moved.entities[0].col, 3);
    assert.equal(moved.entities[0].row, 2);
    assert.equal(moved.entities[0].customFlag, 42);
    assert.deepEqual(moved.grid, raw.grid);

    const edited = patchWorldGridEntityProperty(moved, map.entities[0], 'label', 'Hero Renamed');
    assert.equal(edited.entities[0].label, 'Hero Renamed');

    const { nextDoc: duped, newId } = duplicateWorldGridEntity(edited, map.entities[0], map.cols, map.rows, map.tileSize);
    assert.equal(newId, 'p1_2');
    assert.equal(duped.entities.length, 2);

    const reparsed = parseWorldGrid('levels/stage1.json', duped)!;
    const deleted = deleteWorldGridEntity(duped, reparsed.entities[1]);
    assert.equal(deleted.entities.length, 1);
  });

  it('parses Tiled JSON (.tmj) tile + object layers and patches pixel x/y non-destructively', () => {
    const raw = {
      width: 4,
      height: 2,
      tilewidth: 16,
      layers: [
        { type: 'tilelayer', width: 4, data: [0, 0, 0, 0, 1, 1, 0, 1] },
        { type: 'objectgroup', objects: [{ id: 1, name: 'Chest', type: 'pickup', x: 32, y: 0 }] },
      ],
    };
    const map = parseWorldGrid('maps/cave.tmj', raw);
    assert.ok(map);
    assert.equal(map.mode, 'tilemap');
    assert.equal(map.editable, true);
    assert.equal(map.externalFormat, 'tiled');
    assert.equal(map.entities[0].col, 2);

    const moved = patchWorldGridEntityPosition(raw, map.entities[0], 3, 1, map.tileSize);
    const objLayer = moved.layers[1] as { objects: Array<{ x: number; y: number }> };
    assert.equal(objLayer.objects[0].x, 48);
    assert.equal(objLayer.objects[0].y, 16);
  });

  it('marks LDtk (.ldtk) maps strictly read-only', () => {
    const map = parseWorldGrid('maps/world.ldtk', {
      defaultGridSize: 16,
      levels: [
        {
          identifier: 'Level_0',
          pxWid: 64,
          pxHei: 64,
          layerInstances: [{ __cWid: 4, intGridCsv: [1, 0, 0, 0] }],
        },
      ],
    });
    assert.ok(map);
    assert.equal(map.editable, false);
    assert.equal(map.externalFormat, 'ldtk');
  });

  it('parses hex tactical boards and skips room blueprints', () => {
    const hex = parseWorldGrid('boards/bridge.json', {
      id: 'bridge',
      name: 'Bridge Ambush',
      gridType: 'hex',
      cols: 7,
      rows: 5,
      tiles: [{ col: 3, row: 2, terrain: 'bridge' }],
      entities: [{ id: 'u1', kind: 'ally', label: 'Legionary', col: 1, row: 2 }],
    });
    assert.ok(hex);
    assert.equal(hex.mode, 'tactical-hex');
    assert.equal(hex.editable, true);
    assert.equal(hex.cells.length, 1);
    assert.equal(hex.entities.length, 1);

    // Room Blueprint LevelDef returns null so LevelBlueprintTab handles it natively
    const roomDef = parseWorldGrid('levels/wing_01.json', {
      id: 'wing_01',
      tile_size: 32,
      rooms: [],
      walls: [],
    });
    assert.equal(roomDef, null);
  });

  it('extracts optional WYSIWYG tile textures, defaultTexture, and entity sprite/frame metadata', () => {
    const map = parseWorldGrid('levels/stage_01.json', {
      id: 'stage_01',
      tileSize: 32,
      defaultTexture: 'textures/hex_stone.png',
      legend: {
        '1': { label: 'Grass', color: '#3fb950', texture: 'textures/grass_tile.png' },
      },
      layers: [{ name: 'terrain', grid: [[0, 1]] }],
      entities: [
        {
          id: 'hero',
          kind: 'spawn',
          label: 'Hero',
          col: 0,
          row: 0,
          sprite: 'sprites/hero_sheet.png',
          frameWidth: 24,
          frameHeight: 24,
        },
      ],
    });
    assert.ok(map);
    assert.equal(map.defaultTexture, 'textures/hex_stone.png');
    assert.equal(map.cells[0]?.texture, 'textures/grass_tile.png');
    assert.equal(map.entities[0]?.sprite, 'sprites/hero_sheet.png');
    assert.equal(map.entities[0]?.spriteFrameWidth, 24);
    assert.equal(map.entities[0]?.spriteFrameHeight, 24);
  });
});
