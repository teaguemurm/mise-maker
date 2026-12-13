import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  alignSceneObjects,
  deleteSceneObjects,
  distributeSceneObjects,
  duplicateSceneObjects,
  groupSceneObjects,
  listCustomGroups,
  parseSceneDocument,
  patchSceneObjectsProperty,
  patchSceneObjectsTransform,
} from '../src/shared/sceneModel.ts';

function makeSampleScene() {
  return {
    id: 'courtyard',
    name: 'Courtyard',
    dimension: '3d',
    objects: [
      { id: 'lamp_a', label: 'Lamp A', kind: 'light', position: [0, 2, 0] },
      { id: 'hero', label: 'Hero', kind: 'player', position: [2, 0, 1] },
      { id: 'wall_n', label: 'North Wall', kind: 'architecture', position: [4, 0, -4], locked: true },
      { id: 'lamp_b', label: 'Lamp B', kind: 'light', position: [10, 4, 6] },
      { id: 'lamp_c', label: 'Lamp C', kind: 'light', position: [3, 1, 2] },
    ],
  };
}

describe('sceneModel batch & grouping helpers', () => {
  it('groups objects by custom group first, then canonical 2D/3D kind order', () => {
    const raw = makeSampleScene();
    (raw.objects[0] as Record<string, unknown>).group = 'Courtyard Lights';
    (raw.objects[3] as Record<string, unknown>).group = 'Courtyard Lights';

    const doc = parseSceneDocument('scenes/courtyard.json', raw)!;
    assert.ok(doc);
    assert.deepEqual(listCustomGroups(doc.objects), ['Courtyard Lights']);

    const groups = groupSceneObjects(doc.objects);
    assert.deepEqual(
      groups.map((g) => ({ key: g.key, label: g.label, custom: g.isCustomGroup, count: g.items.length })),
      [
        { key: 'group:Courtyard Lights', label: 'Courtyard Lights', custom: true, count: 2 },
        { key: 'kind:player', label: 'Player', custom: false, count: 1 },
        { key: 'kind:architecture', label: 'Architecture', custom: false, count: 1 },
        { key: 'kind:light', label: 'Light', custom: false, count: 1 },
      ]
    );
  });

  it('atomically assigns and removes custom group property across multiple objects', () => {
    const raw = makeSampleScene();
    const doc = parseSceneDocument('scenes/courtyard.json', raw)!;
    const targets = doc.objects.filter((o) => o.kind === 'light');

    const groupedRaw = patchSceneObjectsProperty(raw, targets, 'group', 'Torch Ring');
    const groupedDoc = parseSceneDocument('scenes/courtyard.json', groupedRaw)!;
    assert.deepEqual(listCustomGroups(groupedDoc.objects), ['Torch Ring']);
    assert.equal(groupedDoc.objects.filter((o) => o.group === 'Torch Ring').length, 3);

    const clearedRaw = patchSceneObjectsProperty(
      groupedRaw,
      groupedDoc.objects.filter((o) => o.group === 'Torch Ring'),
      'group',
      undefined
    );
    const clearedDoc = parseSceneDocument('scenes/courtyard.json', clearedRaw)!;
    assert.deepEqual(listCustomGroups(clearedDoc.objects), []);
    assert.equal('group' in (clearedRaw.objects[0] as Record<string, unknown>), false);
  });

  it('duplicates multiple non-contiguous objects without index shift corruption', () => {
    const raw = makeSampleScene();
    const doc = parseSceneDocument('scenes/courtyard.json', raw)!;
    const targets = [doc.objects[0], doc.objects[3], doc.objects[4]];

    const { nextDoc, newIds } = duplicateSceneObjects(raw, targets, [1, 0, -1], '3d', 'deg');
    assert.equal(newIds.length, 3);
    assert.equal(new Set(newIds).size, 3);
    assert.equal(nextDoc.objects.length, 8);

    const parsed = parseSceneDocument('scenes/courtyard.json', nextDoc)!;
    const clonedA = parsed.objects.find((o) => o.id === newIds[0])!;
    const clonedB = parsed.objects.find((o) => o.id === newIds[1])!;
    assert.deepEqual(clonedA.position, [1, 2, -1]);
    assert.deepEqual(clonedB.position, [11, 4, 5]);
  });

  it('deletes multiple objects safely without index shift corruption', () => {
    const raw = makeSampleScene();
    const doc = parseSceneDocument('scenes/courtyard.json', raw)!;
    const targets = [doc.objects[0], doc.objects[2], doc.objects[4]];

    const nextDoc = deleteSceneObjects(raw, targets);
    assert.deepEqual(
      nextDoc.objects.map((o) => o.id),
      ['hero', 'lamp_b']
    );
  });

  it('applies batch transforms, align, and distribute while respecting locked objects', () => {
    const raw = makeSampleScene();
    const doc = parseSceneDocument('scenes/courtyard.json', raw)!;

    // Batch offset skips locked wall_n
    const offsetRaw = patchSceneObjectsTransform(
      raw,
      [doc.objects[0], doc.objects[2]],
      (o) => ({ position: [o.position[0] + 5, o.position[1], o.position[2]] }),
      '3d',
      'deg'
    );
    const offsetDoc = parseSceneDocument('scenes/courtyard.json', offsetRaw)!;
    assert.equal(offsetDoc.objects[0].position[0], 5);
    assert.equal(offsetDoc.objects[2].position[0], 4); // wall_n stayed locked

    // Align X to center across lamp_a (0), lamp_b (10), lamp_c (3) -> center = 5
    const lights = doc.objects.filter((o) => o.kind === 'light');
    const alignedRaw = alignSceneObjects(raw, lights, 0, 'center', '3d', 'deg');
    const alignedDoc = parseSceneDocument('scenes/courtyard.json', alignedRaw)!;
    assert.deepEqual(
      alignedDoc.objects.filter((o) => o.kind === 'light').map((o) => o.position[0]),
      [5, 5, 5]
    );

    // Distribute X across lamp_a (0), lamp_c (3), lamp_b (10) -> 0, 5, 10
    const distRaw = distributeSceneObjects(raw, lights, 0, '3d', 'deg');
    const distDoc = parseSceneDocument('scenes/courtyard.json', distRaw)!;
    assert.deepEqual(
      distDoc.objects.filter((o) => o.kind === 'light').map((o) => o.position[0]),
      [0, 10, 5]
    );
  });
});
