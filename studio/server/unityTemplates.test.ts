import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildMiseBridgeCs,
  buildMiseLogStreamCs,
  buildMiseSceneSyncCs,
  buildMiseTuningSyncCs,
  scaffoldUnityScripts,
} from './unityTemplates.ts';

describe('unity bridge & tuning sync templates', () => {
  it('generates MiseBridge.cs with correct endpoints, heartbeat, and remote snap polling', () => {
    const src = buildMiseBridgeCs('ironspire-unity', 4174);
    assert.ok(src.includes('http://127.0.0.1:4174'));
    assert.ok(src.includes('/api/game/live-state'));
    assert.ok(src.includes('/api/captures/ingest-media'));
    assert.ok(src.includes('X-Mise-Project'));
    assert.ok(src.includes('AsyncGPUReadback'));
    assert.ok(src.includes('Task.Run'));
    assert.ok(src.includes('ImageConversion.EncodeArrayToPNG'));
    assert.ok(src.includes('CultureInfo.InvariantCulture'));
    assert.ok(src.includes('/api/perf/ingest'));
    assert.ok(src.includes('/api/game/logs/ingest'));
    assert.ok(!src.includes('/api/game/browser-logs'), 'must use real /api/game/logs/ingest endpoint');
    assert.ok(src.includes('\\"snap_capture\\"'));
    assert.ok(src.includes('\\"jump_to\\"'));
    assert.ok(src.includes('RegisterCheckpoint'));
    assert.ok(src.includes('MISE_VERIFY_TARGET'));
    assert.ok(src.includes('mise/jump_to'));
    assert.ok(src.includes('LoadSceneAsync'));
    assert.ok(src.includes('mise/snap_capture'));
    assert.ok(src.includes('OnApplicationQuit'));
    assert.ok(src.includes('ENABLE_INPUT_SYSTEM'));
    assert.ok(src.includes('ENABLE_LEGACY_INPUT_MANAGER'));
    assert.ok(src.includes('public bool includeUi = true;'));
    assert.ok(src.includes('public bool showCapturePopup = true;'));
    assert.ok(src.includes('private void OnGUI()'));
    assert.ok(src.includes('ShowCaptureToast'));
  });

  it('generates MiseTuningSync.cs targeting the configured dataDir and EditorJsonUtility', () => {
    const src = buildMiseTuningSyncCs('Assets/MiseData');
    assert.ok(src.includes('Assets/MiseData'));
    assert.ok(src.includes('EditorJsonUtility.FromJsonOverwrite'));
    assert.ok(src.includes('EditorJsonUtility.ToJson'));
    assert.ok(src.includes('AssetPostprocessor'));
    assert.ok(src.includes('AssetModificationProcessor'));
    assert.ok(src.includes('OnWillSaveAssets'));
    assert.ok(src.includes('ExportSingleAsset'));
  });

  it('generates MiseSceneSync.cs for 1-way read-only Unity World Mirror snapshots (2D & 3D, zero-dep reflection)', () => {
    const src = buildMiseSceneSyncCs('Assets/StreamingAssets');
    assert.ok(src.includes('Assets/StreamingAssets/Scenes'));
    assert.ok(src.includes('EditorSceneManager.sceneSaved'));
    assert.ok(src.includes('ExportActiveSceneBatch'));
    assert.ok(src.includes('\\"readOnly\\": true'));
    assert.ok(src.includes('\\"coordinateSystem\\": \\"left-handed\\"'));
    assert.ok(src.includes('\\"engine\\": \\"unity\\"'));
    assert.ok(src.includes('\\"yAxis\\": \\"up\\"'));
    assert.ok(src.includes('\\"pixelsPerUnit\\": 64'));
    assert.ok(src.includes('UnityEngine.Collider2D, UnityEngine.Physics2DModule'));
    assert.ok(src.includes('UnityEngine.Tilemaps.Tilemap, UnityEngine.TilemapModule'));
    assert.ok(src.includes('ResolveSpriteAssetRel'));
    assert.ok(src.includes('SerializeTilemapPayload'));
    assert.ok(src.includes('ExportProceduralMeshObj'));
    assert.ok(src.includes('Assets/StreamingAssets/Scenes/_meshes'));
    assert.ok(src.includes('orthographicSize'));
    assert.ok(!src.includes('using UnityEngine.Tilemaps;'), 'must stay zero-dep for 3D projects without Tilemap module');
    assert.ok(src.includes('PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot'));
    assert.ok(src.includes('CultureInfo.InvariantCulture'));
  });

  it('generates MiseLogStream.cs for batched zero-setup Unity Editor, Play Mode & Compiler log streaming', () => {
    const src = buildMiseLogStreamCs('driftline', 4174);
    assert.ok(src.includes('[InitializeOnLoad]'));
    assert.ok(src.includes('Application.logMessageReceivedThreaded'));
    assert.ok(src.includes('CompilationPipeline.assemblyCompilationFinished'));
    assert.ok(src.includes('http://127.0.0.1:4174/api/game/logs/ingest'));
    assert.ok(src.includes('X-Mise-Project'));
    assert.ok(src.includes('\\"stream\\":\\"unity\\"'));
    assert.ok(src.includes('Mise Maker/Stream Logs to Studio'));
    assert.ok(src.includes('Mise Maker/Stream Info Logs'));
  });

  it('scaffolds Unity scripts non-destructively by default and supports explicit overwrite', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-unity-tpl-'));
    try {
      const first = scaffoldUnityScripts(dir, {
        projectSlug: 'test-unity',
        dataDir: 'Assets/MiseMaker/Data',
        apiPort: 4174,
        bridge: true,
        tuningSync: true,
        sceneSync: true,
      });
      assert.deepEqual(first.created, [
        'Assets/MiseMaker/MiseBridge.cs',
        'Assets/MiseMaker/Editor/MiseTuningSync.cs',
        'Assets/MiseMaker/Editor/MiseSceneSync.cs',
        'Assets/MiseMaker/Editor/MiseLogStream.cs',
      ]);
      assert.deepEqual(first.skipped, []);

      const bridgePath = path.join(dir, 'Assets/MiseMaker/MiseBridge.cs');
      fs.writeFileSync(bridgePath, '// user-customized bridge\n', 'utf-8');

      // Second run without overwrite must preserve user edits
      const second = scaffoldUnityScripts(dir, {
        projectSlug: 'test-unity',
        dataDir: 'Assets/MiseMaker/Data',
        apiPort: 4174,
        bridge: true,
        tuningSync: true,
        sceneSync: true,
      });
      assert.deepEqual(second.created, []);
      assert.deepEqual(second.skipped, [
        'Assets/MiseMaker/MiseBridge.cs',
        'Assets/MiseMaker/Editor/MiseTuningSync.cs',
        'Assets/MiseMaker/Editor/MiseSceneSync.cs',
        'Assets/MiseMaker/Editor/MiseLogStream.cs',
      ]);
      assert.equal(fs.readFileSync(bridgePath, 'utf-8'), '// user-customized bridge\n');

      // Explicit overwrite replaces the file
      const third = scaffoldUnityScripts(dir, {
        projectSlug: 'test-unity',
        dataDir: 'Assets/MiseMaker/Data',
        apiPort: 4174,
        bridge: true,
        tuningSync: false,
        logStream: false,
        overwrite: true,
      });
      assert.deepEqual(third.created, ['Assets/MiseMaker/MiseBridge.cs']);
      assert.ok(fs.readFileSync(bridgePath, 'utf-8').includes('MiseBridge'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
