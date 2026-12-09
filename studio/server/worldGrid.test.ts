import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseWorldGrid } from '../src/shared/worldGrid.ts';

describe('World & Grid map parser (Tilemap, Tiled, Square & Hex Tactical)', () => {
  it('parses simple tilemap JSON and ASCII grids', () => {
    const map = parseWorldGrid('levels/stage1.json', {
      id: 'stage1',
      name: 'Stage 1',
      tileSize: 32,
      grid: ['......', '..==..', '##..##'],
      entities: [{ id: 'p1', kind: 'spawn', label: 'Hero', col: 0, row: 1 }],
    });
    assert.ok(map);
    assert.equal(map.mode, 'tilemap');
    assert.equal(map.cols, 6);
    assert.equal(map.rows, 3);
    assert.equal(map.cells.length, 6);
    assert.equal(map.entities.length, 1);
  });

  it('parses Tiled JSON (.tmj) tile + object layers', () => {
    const map = parseWorldGrid('maps/cave.tmj', {
      width: 4,
      height: 2,
      tilewidth: 16,
      layers: [
        { type: 'tilelayer', width: 4, data: [0, 0, 0, 0, 1, 1, 0, 1] },
        { type: 'objectgroup', objects: [{ id: 1, name: 'Chest', type: 'pickup', x: 32, y: 0 }] },
      ],
    });
    assert.ok(map);
    assert.equal(map.mode, 'tilemap');
    assert.equal(map.cells.length, 3);
    assert.equal(map.entities.length, 1);
    assert.equal(map.entities[0].col, 2);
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
});
