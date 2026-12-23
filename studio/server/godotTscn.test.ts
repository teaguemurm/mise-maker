import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { decodeGodotTileMapData, discoverGodotTscnScenes, parseGodotTscnFile } from './godotTscn.ts';
import { parseSceneDocument } from '../src/shared/sceneModel.ts';
import { loadStudioContextForDir } from './config.ts';

describe('Godot 4 direct .tscn parser (godotTscn.ts)', () => {
  it('parses 3D .tscn Transform3D row-major rotation, parent composition, .glb instances, lights, cameras & Sprite3D', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-godot-tscn-3d-'));
    try {
      fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'scenes', 'main.tscn'),
        `[gd_scene load_steps=2 format=3]

[ext_resource type="PackedScene" path="res://assets/models/wall.glb" id="1_wall"]
[ext_resource type="Texture2D" path="res://assets/sprites/hero_sheet.png" id="2_hero"]
[ext_resource type="Script" path="res://scripts/hero.gd" id="3_script"]

[node name="Main" type="Node3D"]

[node name="Camera3D" type="Camera3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 10)
fov = 48.0

[node name="Group" type="Node3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 0, -3)

[node name="EastWall" parent="Group" instance=ExtResource("1_wall")]
transform = Transform3D(0, 0, 1, 0, 1, 0, -1, 0, 0, 1, 0, 2)

[node name="Torch" type="OmniLight3D" parent="Group"]
position = Vector3(0, 2.5, 0)
light_color = Color(1, 0.5, 0, 1)
light_energy = 3.2

[node name="Hero" type="Sprite3D" parent="." groups=["player"]]
position = Vector3(0, 0.72, 1.5)
script = ExtResource("3_script")
texture = ExtResource("2_hero")
pixel_size = 0.06
billboard = 2
hframes = 4
vframes = 1
frame = 2
flip_h = true
centered = true
`,
        'utf-8'
      );

      const doc = parseGodotTscnFile(dir, 'scenes/main.tscn', { assetsDirRel: 'assets' });
      assert.ok(doc, 'SceneDocument should parse cleanly');
      assert.equal(doc.dimension, '3d');
      assert.equal(doc.sourceEngine, 'godot');
      assert.equal(doc.coordinateSystem, 'right-handed');
      assert.equal(doc.editable, false);
      assert.equal(doc.sourceScene, 'res://scenes/main.tscn');

      const cam = doc.objects.find((o) => o.label === 'Camera3D');
      assert.ok(cam);
      assert.equal(cam.shape, 'camera');
      assert.equal(cam.rawObject.fov, 48);
      assert.deepEqual(cam.position, [0, 5, 10]);

      const wall = doc.objects.find((o) => o.label === 'EastWall');
      assert.ok(wall);
      assert.equal(wall.assetRel, 'models/wall.glb');
      assert.equal(wall.hierarchyPath, 'Main/Group/EastWall');
      // Parent (2,0,-3) + local (1,0,2) = (3,0,-1)
      assert.deepEqual(wall.position, [3, 0, -1]);
      // Row-major Transform3D(0,0,1, 0,1,0, -1,0,0) = +90 deg around Y
      assert.equal(wall.rotationDeg[1], 90);

      const torch = doc.objects.find((o) => o.label === 'Torch');
      assert.ok(torch);
      assert.equal(torch.shape, 'light');
      assert.deepEqual(torch.position, [2, 2.5, -3]);
      assert.equal(torch.rawObject.lightIntensity, 3.2);

      const hero = doc.objects.find((o) => o.label === 'Hero');
      assert.ok(hero);
      assert.equal(hero.kind, 'sprite3d');
      assert.equal(hero.assetRel, 'sprites/hero_sheet.png');
      assert.equal(hero.spriteBillboard, 'y');
      assert.equal(hero.pixelSize, 0.06);
      assert.equal(hero.hframes, 4);
      assert.equal(hero.vframes ?? 1, 1);
      assert.equal(hero.spriteFrame, 2);
      assert.equal(hero.flipX, true);
      assert.equal(hero.tag, 'player');
      assert.equal(hero.rawObject.script, 'res://scripts/hero.gd');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('expands recursive instanced .tscn sub-scenes and decodes TileMapLayer PackedByteArray', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-godot-tscn-sub-'));
    try {
      fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'project.godot'),
        'config_version=5\n[application]\nconfig/name="Sub Test"\nrun/main_scene="res://scenes/world.tscn"\n',
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, 'studio.config.json'),
        JSON.stringify({ project: 'sub-test', title: 'Sub Test', engine: 'godot', assetsDir: 'assets', dataDir: 'data' }),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, 'scenes', 'prop.tscn'),
        `[gd_scene format=3]

[ext_resource type="Texture2D" path="res://assets/sprites/barrel.png" id="1_b"]

[node name="Barrel" type="Sprite3D"]
texture = ExtResource("1_b")
pixel_size = 0.05
`,
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, 'scenes', 'world.tscn'),
        `[gd_scene format=3]

[ext_resource type="PackedScene" path="res://scenes/prop.tscn" id="1_prop"]

[node name="World" type="Node3D"]

[node name="NorthBarrel" parent="." instance=ExtResource("1_prop")]
position = Vector3(-3, 0.5, -2)
`,
        'utf-8'
      );

      const ctx = loadStudioContextForDir(dir);
      const discovered = discoverGodotTscnScenes(ctx);
      assert.ok(discovered.length >= 1);
      assert.equal(discovered[0].fileRel, 'scenes/world.tscn');
      const barrel = discovered[0].scene.objects.find((o) => o.label === 'NorthBarrel');
      assert.ok(barrel);
      assert.equal(barrel.assetRel, 'sprites/barrel.png');
      assert.equal(barrel.prefabPath, 'res://scenes/prop.tscn');
      assert.deepEqual(barrel.position, [-3, 0.5, -2]);

      // Build a 2-cell Godot 4.3+ TileMapLayer PackedByteArray
      const buf = Buffer.alloc(2 + 12 * 2);
      buf.writeUInt16LE(0, 0);
      buf.writeInt16LE(1, 2); buf.writeInt16LE(2, 4); buf.writeUInt16LE(0, 6); buf.writeUInt16LE(0, 8); buf.writeUInt16LE(0, 10); buf.writeUInt16LE(0, 12);
      buf.writeInt16LE(3, 14); buf.writeInt16LE(4, 16); buf.writeUInt16LE(0, 18); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(0, 22); buf.writeUInt16LE(0, 24);
      const rawArr = `PackedByteArray(${Array.from(buf).join(', ')})`;
      const tm = decodeGodotTileMapData(rawArr);
      assert.ok(tm);
      assert.equal(tm.cells.length, 2);
      assert.deepEqual(tm.origin, [1, 2]);
      assert.equal(tm.cols, 3);
      assert.equal(tm.rows, 3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves full object metadata across discoverGodotTscnScenes -> parseSceneDocument round-trip', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-godot-roundtrip-'));
    try {
      fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'project.godot'),
        'config_version=5\n[application]\nconfig/name="RoundTrip"\nrun/main_scene="res://scenes/main.tscn"\n',
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, 'studio.config.json'),
        JSON.stringify({ project: 'roundtrip', title: 'RoundTrip', engine: 'godot', assetsDir: 'assets', dataDir: 'data' }),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(dir, 'scenes', 'main.tscn'),
        `[gd_scene format=3]

[ext_resource type="Texture2D" path="res://assets/sprites/hero.png" id="1_h"]

[node name="Main" type="Node3D"]

[node name="Cam" type="Camera3D" parent="."]
position = Vector3(0, 5, 9)
fov = 52.0

[node name="Torch" type="OmniLight3D" parent="."]
position = Vector3(1, 2, 0)
light_color = Color(1, 0.5, 0.1, 1)
light_energy = 2.75

[node name="Hero" type="Sprite3D" parent="." groups=["player"]]
position = Vector3(0, 0.72, 2)
centered = true
pixel_size = 0.06
billboard = 2
texture = ExtResource("1_h")
hframes = 4
vframes = 1
frame = 1
flip_h = true
`,
        'utf-8'
      );
      const ctx = loadStudioContextForDir(dir);
      const discovered = discoverGodotTscnScenes(ctx);
      assert.equal(discovered.length, 1);
      const roundTripped = parseSceneDocument(discovered[0].fileRel, discovered[0].rawDoc);
      assert.ok(roundTripped, 'Round-tripped SceneDocument should parse cleanly');
      assert.equal(roundTripped.editable, false);
      assert.equal(roundTripped.sourceEngine, 'godot');

      const cam = roundTripped.objects.find((o) => o.label === 'Cam');
      assert.ok(cam);
      assert.equal(cam.shape, 'camera');
      assert.equal(cam.rawObject.fov, 52);

      const torch = roundTripped.objects.find((o) => o.label === 'Torch');
      assert.ok(torch);
      assert.equal(torch.shape, 'light');
      assert.equal(torch.rawObject.lightIntensity, 2.75);

      const hero = roundTripped.objects.find((o) => o.label === 'Hero');
      assert.ok(hero);
      assert.equal(hero.spriteBillboard, 'y');
      assert.equal(hero.pixelSize, 0.06);
      assert.equal(hero.hframes, 4);
      assert.equal(hero.flipX, true);
      assert.equal(hero.rawObject.spriteCentered, true);
      assert.equal(hero.hierarchyPath, 'Main/Hero');
      assert.deepEqual(hero.components, ['Sprite3D']);
      assert.equal(hero.tag, 'player');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
