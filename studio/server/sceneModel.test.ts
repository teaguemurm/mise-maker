import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addSceneObject,
  createUndoState,
  deleteSceneObject,
  duplicateSceneObject,
  extractBasicProperties,
  parseSceneDocument,
  patchSceneObjectProperty,
  patchSceneObjectTransform,
  pushUndoState,
  redoStep,
  scenePosToThree,
  sceneRotDegToThreeEuler,
  threePosToScene,
  undoStep,
} from '../src/shared/sceneModel.ts';

describe('Unified 2D/3D Scene Model & Non-Destructive Path Patching', () => {
  it('auto-detects 3D scenes, preserves custom keys and encodings on transform & property patches', () => {
    const raw = {
      id: 'courtyard',
      name: 'Courtyard 3D',
      dimension: '3d',
      rotationUnit: 'deg',
      customMetadata: { keepMe: true },
      objects: [
        {
          id: 'relic_chest',
          label: 'Relic Chest',
          kind: 'pickup',
          asset: 'models/chest.glb',
          position: [0, 0, -3.5],
          rotation: [0, 15, 0],
          scale: [1, 1, 1],
          locked: false,
          nestedLootTable: [{ item: 'signet', chance: 1 }],
        },
        {
          id: 'brazier',
          label: 'Brazier',
          kind: 'light',
          position: { x: -1.5, y: 1.6, z: -2.5 },
          color: '#ff9438',
          lightIntensity: 2.4,
        },
      ],
    };

    const doc = parseSceneDocument('scenes/courtyard.json', raw);
    assert.ok(doc);
    assert.equal(doc.dimension, '3d');
    assert.equal(doc.objects.length, 2);
    assert.equal(doc.objects[0].encoding.posStyle, 'vec3');
    assert.equal(doc.objects[1].encoding.posStyle, 'xyz-obj');

    // Patch vec3 transform without clobbering nestedLootTable or customMetadata
    const moved = patchSceneObjectTransform(raw, doc.objects[0], {
      position: [2.5, 0.5, -1.25],
      rotationDeg: [0, 90, 0],
      scale: [1.5, 1.5, 1.5],
    });
    assert.deepEqual(moved.objects[0].position, [2.5, 0.5, -1.25]);
    assert.deepEqual(moved.objects[0].rotation, [0, 90, 0]);
    assert.deepEqual(moved.objects[0].scale, [1.5, 1.5, 1.5]);
    assert.deepEqual(moved.objects[0].nestedLootTable, [{ item: 'signet', chance: 1 }]);
    assert.deepEqual(moved.customMetadata, { keepMe: true });

    // Patch xyz-obj position preserves object format
    const movedBrazier = patchSceneObjectTransform(moved, doc.objects[1], {
      position: [3, 2, -1],
    });
    assert.deepEqual(movedBrazier.objects[1].position, { x: 3, y: 2, z: -1 });

    // Patch basic property
    const toggled = patchSceneObjectProperty(movedBrazier, doc.objects[0], 'locked', true);
    assert.equal(toggled.objects[0].locked, true);

    // Basic property extraction excludes transform & nested arrays
    const basic = extractBasicProperties(doc.objects[0].rawObject);
    assert.ok(basic.some((p) => p.key === 'locked'));
    assert.ok(basic.some((p) => p.key === 'asset'));
    assert.ok(!basic.some((p) => p.key === 'position'));
    assert.ok(!basic.some((p) => p.key === 'nestedLootTable'));
  });

  it('respects radian rotationUnit when reading and patching 3D scenes', () => {
    const raw = {
      id: 'rad_scene',
      dimension: '3d',
      rotationUnit: 'rad',
      objects: [{ id: 'statue', position: [0, 0, 0], rotation: [0, Math.PI / 2, 0] }],
    };
    const doc = parseSceneDocument('scenes/rad.json', raw);
    assert.ok(doc);
    assert.equal(Math.round(doc.objects[0].rotationDeg[1]), 90);

    const next = patchSceneObjectTransform(raw, doc.objects[0], { rotationDeg: [0, 180, 0] }, '3d', 'rad');
    assert.ok(Math.abs(next.objects[0].rotation[1] - Math.PI) < 0.001);
  });

  it('supports 2D freeform scenes, duplicate, delete, and undo/redo stack', () => {
    const raw = {
      id: 'arena_2d',
      name: 'Arena 2D',
      dimension: '2d',
      objects: [{ id: 'turret_1', label: 'Turret', kind: 'enemy', position: [100, 200], angle: 45 }],
    };
    const doc = parseSceneDocument('scenes/arena.json', raw);
    assert.ok(doc);
    assert.equal(doc.dimension, '2d');
    assert.equal(doc.objects[0].rotationDeg[2], 45);

    const { nextDoc: dupDoc, newId } = duplicateSceneObject(raw, doc.objects[0], [16, 16, 0], '2d');
    assert.equal(newId, 'turret_2');
    assert.equal(dupDoc.objects.length, 2);
    assert.deepEqual(dupDoc.objects[1].position, [116, 216]);

    const reparsed = parseSceneDocument('scenes/arena.json', dupDoc)!;
    const delDoc = deleteSceneObject(dupDoc, reparsed.objects[1]);
    assert.equal(delDoc.objects.length, 1);

    // Undo / redo stack
    let u = createUndoState(raw);
    u = pushUndoState(u, dupDoc);
    u = pushUndoState(u, delDoc);
    assert.equal(u.present.objects.length, 1);
    u = undoStep(u);
    assert.equal(u.present.objects.length, 2);
    u = undoStep(u);
    assert.equal(u.present.objects.length, 1);
    u = redoStep(u);
    assert.equal(u.present.objects.length, 2);
  });

  it('adds new 3D objects with unique IDs and parses locked flag cleanly', () => {
    const raw = {
      id: 'sky_courtyard',
      name: 'Sky Courtyard',
      dimension: '3d',
      objects: [
        { id: 'light_1', label: 'Sun Key', kind: 'light', shape: 'light', position: [0, 5, 0], locked: true },
      ],
    };
    const doc = parseSceneDocument('scenes/sky_courtyard.json', raw)!;
    assert.equal(doc.objects[0].locked, true);

    const { nextDoc, newId } = addSceneObject(raw, doc, {
      idPrefix: 'light',
      label: 'Point Light',
      kind: 'light',
      shape: 'light',
      position: [2, 2.5, -1],
      extra: { lightIntensity: 2.2 },
    });
    assert.equal(newId, 'light_2');
    assert.equal(nextDoc.objects.length, 2);
    const reparsed = parseSceneDocument('scenes/sky_courtyard.json', nextDoc)!;
    assert.deepEqual(reparsed.objects[1].position, [2, 2.5, -1]);
    assert.equal(reparsed.objects[1].locked, false);
  });

  it('parses top-level camera objects and adds camera objects into objects[] cleanly', () => {
    const raw = {
      id: 'cam_scene',
      name: 'Camera Test',
      dimension: '3d',
      camera: { position: [0, 8, 12], target: [0, 1, 0], fov: 48 },
      objects: [{ id: 'pillar_1', label: 'Pillar', kind: 'architecture', position: [0, 0, 0] }],
    };
    const doc = parseSceneDocument('scenes/cam_scene.json', raw)!;
    assert.equal(doc.objects.length, 2);
    assert.equal(doc.objects[0].id, '__scene_camera__');
    assert.equal(doc.objects[0].shape, 'camera');
    assert.deepEqual(doc.objects[0].position, [0, 8, 12]);

    const { nextDoc, newId } = addSceneObject(raw, doc, {
      idPrefix: 'camera',
      label: 'Cutscene Cam',
      kind: 'camera',
      shape: 'camera',
      position: [4, 3, 6],
      extra: { fov: 35 },
    });
    assert.equal(newId, 'camera_1');
    assert.equal(nextDoc.objects.length, 2);
    assert.equal(nextDoc.camera.fov, 48);
  });

  it('parses read-only Unity mirrors with hierarchy metadata and left-handed coordinate helpers', () => {
    const raw = {
      id: 'coastal_circuit',
      name: 'Coastal Circuit (Unity)',
      dimension: '3d',
      engine: 'unity',
      readOnly: true,
      coordinateSystem: 'left-handed',
      sourceScene: 'Assets/Scenes/CoastalCircuit.unity',
      exportedAt: '2026-12-15T20:00:00Z',
      objects: [
        {
          id: 'start_gantry',
          label: 'Start/Finish Gantry',
          kind: 'architecture',
          asset: 'Art/Models/overheadLights.fbx',
          hierarchyPath: 'Circuit/Landmarks/StartFinishGantry',
          prefabPath: 'Assets/Prefabs/StartGantry.prefab',
          tag: 'Checkpoint',
          layer: 'Environment',
          components: ['MeshRenderer', 'BoxCollider'],
          position: [12.5, 0, 28.0],
          rotation: [0, 90, 0],
          scale: [1, 1, 1],
        },
      ],
    };

    const doc = parseSceneDocument('Scenes/CoastalCircuit.scene.json', raw)!;
    assert.equal(doc.dimension, '3d');
    assert.equal(doc.editable, false);
    assert.equal(doc.coordinateSystem, 'left-handed');
    assert.equal(doc.sourceEngine, 'unity');
    assert.equal(doc.sourceScene, 'Assets/Scenes/CoastalCircuit.unity');
    assert.match(doc.readOnlyReason || '', /Unity/i);
    assert.equal(doc.objects[0].hierarchyPath, 'Circuit/Landmarks/StartFinishGantry');
    assert.equal(doc.objects[0].prefabPath, 'Assets/Prefabs/StartGantry.prefab');
    assert.equal(doc.objects[0].tag, 'Checkpoint');
    assert.equal(doc.objects[0].layer, 'Environment');
    assert.deepEqual(doc.objects[0].components, ['MeshRenderer', 'BoxCollider']);

    // Coordinate helpers flip Z cleanly and round-trip without drift
    const threePos = scenePosToThree([12.5, 2, 28.0], 'left-handed');
    assert.deepEqual(threePos, [12.5, 2, -28.0]);
    assert.deepEqual(threePosToScene(threePos, 'left-handed'), [12.5, 2, 28.0]);
    assert.deepEqual(scenePosToThree([12.5, 2, 28.0], 'right-handed'), [12.5, 2, 28.0]);

    const unityEuler = sceneRotDegToThreeEuler([15, 90, -10], 'left-handed');
    assert.equal(unityEuler.order, 'YXZ');
    assert.ok(Math.abs(unityEuler.x - (-15 * Math.PI) / 180) < 1e-6);
    assert.ok(Math.abs(unityEuler.y - (-90 * Math.PI) / 180) < 1e-6);
    assert.ok(Math.abs(unityEuler.z - (-10 * Math.PI) / 180) < 1e-6);
  });
});
