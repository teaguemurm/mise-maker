import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findInstalledUnityEditor,
  hasUnityProjectLockfile,
  readUnityProjectVersion,
} from './unityEditor.ts';

describe('unity editor launcher & discovery', () => {
  it('parses m_EditorVersion from ProjectSettings/ProjectVersion.txt', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-unity-ver-'));
    try {
      assert.equal(readUnityProjectVersion(dir), null);
      fs.mkdirSync(path.join(dir, 'ProjectSettings'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'),
        'm_EditorVersion: 6000.0.32f1\nm_EditorVersionWithRevision: 6000.0.32f1 (abc123)\n',
        'utf-8'
      );
      assert.equal(readUnityProjectVersion(dir), '6000.0.32f1');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prefers matching Unity version and falls back to newest installed version in Hub directory', () => {
    const hub = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-unity-hub-'));
    try {
      for (const ver of ['2022.3.40f1', '6000.0.28f1', '6000.0.32f1']) {
        const binDir = path.join(hub, ver, 'Unity.app', 'Contents', 'MacOS');
        fs.mkdirSync(binDir, { recursive: true });
        fs.writeFileSync(path.join(binDir, 'Unity'), '', 'utf-8');
      }

      const exact = findInstalledUnityEditor('2022.3.40f1', { platform: 'darwin', hubRoot: hub });
      assert.equal(exact?.version, '2022.3.40f1');
      assert.ok(exact?.appPath?.endsWith('2022.3.40f1/Unity.app'));

      const fallback = findInstalledUnityEditor('6000.1.0f1', { platform: 'darwin', hubRoot: hub });
      assert.equal(fallback?.version, '6000.0.32f1');

      const newest = findInstalledUnityEditor(null, { platform: 'darwin', hubRoot: hub });
      assert.equal(newest?.version, '6000.0.32f1');
    } finally {
      fs.rmSync(hub, { recursive: true, force: true });
    }
  });

  it('detects Temp/UnityLockfile presence cleanly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-unity-lock-'));
    try {
      assert.equal(hasUnityProjectLockfile(dir), false);
      fs.mkdirSync(path.join(dir, 'Temp'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'Temp', 'UnityLockfile'), '', 'utf-8');
      assert.equal(hasUnityProjectLockfile(dir), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
