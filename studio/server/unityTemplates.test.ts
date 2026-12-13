import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildMiseBridgeCs,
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
    assert.ok(src.includes('mise/snap_capture'));
    assert.ok(src.includes('OnApplicationQuit'));
    assert.ok(src.includes('ENABLE_INPUT_SYSTEM'));
    assert.ok(src.includes('ENABLE_LEGACY_INPUT_MANAGER'));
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

  it('scaffolds Unity scripts non-destructively by default and supports explicit overwrite', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-unity-tpl-'));
    try {
      const first = scaffoldUnityScripts(dir, {
        projectSlug: 'test-unity',
        dataDir: 'Assets/MiseMaker/Data',
        apiPort: 4174,
        bridge: true,
        tuningSync: true,
      });
      assert.deepEqual(first.created, [
        'Assets/MiseMaker/MiseBridge.cs',
        'Assets/MiseMaker/Editor/MiseTuningSync.cs',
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
      });
      assert.deepEqual(second.created, []);
      assert.deepEqual(second.skipped, [
        'Assets/MiseMaker/MiseBridge.cs',
        'Assets/MiseMaker/Editor/MiseTuningSync.cs',
      ]);
      assert.equal(fs.readFileSync(bridgePath, 'utf-8'), '// user-customized bridge\n');

      // Explicit overwrite replaces the file
      const third = scaffoldUnityScripts(dir, {
        projectSlug: 'test-unity',
        dataDir: 'Assets/MiseMaker/Data',
        apiPort: 4174,
        bridge: true,
        tuningSync: false,
        overwrite: true,
      });
      assert.deepEqual(third.created, ['Assets/MiseMaker/MiseBridge.cs']);
      assert.ok(fs.readFileSync(bridgePath, 'utf-8').includes('MiseBridge'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
