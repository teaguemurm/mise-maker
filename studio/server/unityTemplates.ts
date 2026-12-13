import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedStudioContext } from './config.ts';

function escapeCSharpString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildMiseBridgeCs(projectSlug: string, apiPort = 4174): string {
  const safeSlug = escapeCSharpString(projectSlug || 'unity-game');
  return `#if UNITY_EDITOR || DEVELOPMENT_BUILD
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityEngine.Networking;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace MiseMaker
{
    /// <summary>
    /// Zero-dependency Mise Maker dev bridge for Unity Editor & Development Builds.
    /// Drop onto a persistent GameObject in your startup scene:
    /// - Backslash (\\): hitch-free async playtest capture + 3D metadata -> /api/captures/ingest-media
    /// - F10: pause (Time.timeScale = 0) + capture
    /// - Heartbeat (1.2s): live Unity Editor status & remote Snap Now -> /api/game/live-state
    /// - Console errors: forwards Unity Error/Exception logs -> /api/game/logs/ingest
    /// - Frame timings (1.0s): streams unscaled frame times -> /api/perf/ingest
    /// </summary>
    public sealed class MiseBridge : MonoBehaviour
    {
        [Header("Mise Maker Sidecar")]
        public string sidecarUrl = "http://127.0.0.1:${apiPort}";
        public string projectSlug = "${safeSlug}";
        public Transform playerTransform;
        public KeyCode silentCaptureKey = KeyCode.Backslash;
        public KeyCode pauseCaptureKey = KeyCode.F10;
        [Tooltip("Caps capture width to keep Retina/4K captures fast and lightweight (0 = native).")]
        public int maxCaptureWidth = 1920;

        private readonly List<float> _frameBatch = new List<float>(90);
        private float _perfFlushTimer;
        private float _heartbeatTimer = 1.2f;
        private bool _heartbeatInFlight;
        private bool _capturing;

        private void Awake()
        {
            DontDestroyOnLoad(gameObject);
            Application.logMessageReceived += HandleUnityLog;
        }

        private void OnDestroy()
        {
            Application.logMessageReceived -= HandleUnityLog;
        }

        private void OnApplicationQuit()
        {
            // Best-effort disconnect notification so Studio clears the Live badge promptly
            try
            {
                using var req = new UnityWebRequest($"{sidecarUrl}/api/game/live-state", "POST");
                byte[] body = Encoding.UTF8.GetBytes("{\\"disconnected\\":true}");
                req.uploadHandler = new UploadHandlerRaw(body);
                req.downloadHandler = new DownloadHandlerBuffer();
                req.SetRequestHeader("Content-Type", "application/json");
                req.timeout = 1;
                req.SendWebRequest();
            }
            catch
            {
                // Ignore quit errors when sidecar is offline
            }
        }

        private static bool WasCaptureKeyPressed(KeyCode legacyKey, bool isPauseKey)
        {
#if ENABLE_INPUT_SYSTEM
            var kb = Keyboard.current;
            if (kb != null)
            {
                return isPauseKey
                    ? kb.f10Key.wasPressedThisFrame
                    : kb.backslashKey.wasPressedThisFrame;
            }
#endif
#if ENABLE_LEGACY_INPUT_MANAGER
            return Input.GetKeyDown(legacyKey);
#else
            return false;
#endif
        }

        private void Update()
        {
            if (!_capturing && WasCaptureKeyPressed(silentCaptureKey, isPauseKey: false))
            {
                StartCoroutine(CaptureAndUpload(pause: false, prefix: null));
            }
            else if (!_capturing && WasCaptureKeyPressed(pauseCaptureKey, isPauseKey: true))
            {
                StartCoroutine(CaptureAndUpload(pause: true, prefix: null));
            }

            _frameBatch.Add(Time.unscaledDeltaTime * 1000f);
            _perfFlushTimer += Time.unscaledDeltaTime;
            if (_perfFlushTimer >= 1.0f && _frameBatch.Count > 0)
            {
                FlushPerfBatch();
                _perfFlushTimer = 0f;
            }

            _heartbeatTimer += Time.unscaledDeltaTime;
            if (!_heartbeatInFlight && _heartbeatTimer >= 1.2f)
            {
                _heartbeatTimer = 0f;
                StartCoroutine(SendHeartbeat());
            }
        }

        private static string GetSafeSceneName()
        {
            string name = SceneManager.GetActiveScene().name;
            return string.IsNullOrWhiteSpace(name) ? "Untitled" : name;
        }

        private IEnumerator SendHeartbeat()
        {
            _heartbeatInFlight = true;
            string sceneName = GetSafeSceneName();
            var cam = Camera.main;
            Vector3 cp = cam != null ? cam.transform.position : Vector3.zero;
            Vector3 cr = cam != null ? cam.transform.eulerAngles : Vector3.zero;
            float fov = cam != null ? cam.fieldOfView : 60f;
            Vector3 pp = playerTransform != null ? playerTransform.position : Vector3.zero;

            string json = "{"
                + $"\\"project\\":\\"{Escape(projectSlug)}\\","
                + $"\\"engine\\":\\"Unity {Escape(Application.unityVersion)}\\","
                + $"\\"level_id\\":\\"{Escape(sceneName)}\\","
                + $"\\"paused\\":{(Time.timeScale == 0f ? "true" : "false")},"
                + "\\"capabilities\\":[\\"snap_capture\\"],"
                + $"\\"camera\\":{{\\"position\\":[{Fmt(cp.x)},{Fmt(cp.y)},{Fmt(cp.z)}],\\"rotation\\":[{Fmt(cr.x, "F1")},{Fmt(cr.y, "F1")},{Fmt(cr.z, "F1")}],\\"fov\\":{Fmt(fov, "F1")}}},"
                + $"\\"player\\":{{\\"x\\":{Fmt(pp.x)},\\"y\\":{Fmt(pp.z)},\\"elevation\\":{Fmt(pp.y)}}}"
                + "}";

            using var req = new UnityWebRequest($"{sidecarUrl}/api/game/live-state", "POST");
            req.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(json));
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "application/json");
            req.timeout = 3;
            yield return req.SendWebRequest();

            if (req.result == UnityWebRequest.Result.Success && !_capturing)
            {
                string resp = req.downloadHandler.text ?? string.Empty;
                if (resp.Contains("mise/snap_capture"))
                {
                    bool shouldPause = resp.Contains("\\"pause\\":true");
                    StartCoroutine(CaptureAndUpload(pause: shouldPause, prefix: "studio"));
                }
            }
            _heartbeatInFlight = false;
        }

        private IEnumerator CaptureAndUpload(bool pause, string prefix)
        {
            _capturing = true;
            if (pause) Time.timeScale = 0f;

            // Snapshot metadata on the capture frame
            string sceneName = GetSafeSceneName();
            string namePrefix = string.IsNullOrEmpty(prefix) ? sceneName : $"{prefix}_{sceneName}";
            var cam = Camera.main;
            Vector3 cp = cam != null ? cam.transform.position : Vector3.zero;
            Vector3 cr = cam != null ? cam.transform.eulerAngles : Vector3.zero;
            float fov = cam != null ? cam.fieldOfView : 60f;
            Vector3 pp = playerTransform != null ? playerTransform.position : Vector3.zero;
            float fps = 1f / Mathf.Max(0.0001f, Time.unscaledDeltaTime);
            float timeScale = Time.timeScale;

            yield return new WaitForEndOfFrame();

            int capW = Mathf.Max(1, Screen.width);
            int capH = Mathf.Max(1, Screen.height);
            if (maxCaptureWidth > 0 && capW > maxCaptureWidth)
            {
                float ratio = (float)maxCaptureWidth / capW;
                capW = maxCaptureWidth;
                capH = Mathf.Max(1, Mathf.RoundToInt(capH * ratio));
            }

            byte[] rawRgba = null;
            bool flipVertical = false;

            if (SystemInfo.supportsAsyncGPUReadback)
            {
                RenderTexture rt = RenderTexture.GetTemporary(capW, capH, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
                ScreenCapture.CaptureScreenshotIntoRenderTexture(rt);
                AsyncGPUReadbackRequest readback = AsyncGPUReadback.Request(rt, 0, TextureFormat.RGBA32);
                while (!readback.done)
                {
                    yield return null;
                }
                if (!readback.hasError)
                {
                    rawRgba = readback.GetData<byte>().ToArray();
                    flipVertical = SystemInfo.graphicsUVStartsAtTop;
                }
                RenderTexture.ReleaseTemporary(rt);
            }

            if (rawRgba == null)
            {
                // Fallback for graphics backends without AsyncGPUReadback
                var tex = ScreenCapture.CaptureScreenshotAsTexture();
                capW = tex.width;
                capH = tex.height;
                rawRgba = tex.GetRawTextureData();
                Destroy(tex);
                flipVertical = false;
            }

            // Encode PNG off the main thread so gameplay never hitches
            int encW = capW;
            int encH = capH;
            bool doFlip = flipVertical;
            Task<byte[]> encodeTask = Task.Run(() =>
            {
                byte[] pixels = rawRgba;
                if (doFlip)
                {
                    int stride = encW * 4;
                    var flipped = new byte[pixels.Length];
                    for (int y = 0; y < encH; y++)
                    {
                        Buffer.BlockCopy(pixels, y * stride, flipped, (encH - 1 - y) * stride, stride);
                    }
                    pixels = flipped;
                }
                return ImageConversion.EncodeArrayToPNG(pixels, GraphicsFormat.R8G8B8A8_UNorm, (uint)encW, (uint)encH);
            });

            while (!encodeTask.IsCompleted)
            {
                yield return null;
            }

            if (encodeTask.IsFaulted || encodeTask.Result == null || encodeTask.Result.Length == 0)
            {
                Debug.LogWarning($"[MiseBridge] Capture PNG encode failed: {encodeTask.Exception?.GetBaseException().Message}");
                _capturing = false;
                yield break;
            }

            byte[] pngBytes = encodeTask.Result;
            string metaJson = "{"
                + $"\\"engine\\":\\"Unity {Escape(Application.unityVersion)}\\","
                + $"\\"source\\":\\"{(string.IsNullOrEmpty(prefix) ? "hotkey" : "studio")}\\","
                + $"\\"paused_on_capture\\":{(pause ? "true" : "false")},"
                + $"\\"scene\\":\\"{Escape(sceneName)}\\","
                + $"\\"level_id\\":\\"{Escape(sceneName)}\\","
                + $"\\"viewport\\":{{\\"width\\":{encW},\\"height\\":{encH}}},"
                + $"\\"camera\\":{{\\"position\\":[{Fmt(cp.x)},{Fmt(cp.y)},{Fmt(cp.z)}],\\"rotation\\":[{Fmt(cr.x, "F1")},{Fmt(cr.y, "F1")},{Fmt(cr.z, "F1")}],\\"fov\\":{Fmt(fov, "F1")}}},"
                + $"\\"player\\":{{\\"world_pos\\":[{Fmt(pp.x)},{Fmt(pp.y)},{Fmt(pp.z)}]}},"
                + $"\\"extra\\":{{\\"fps\\":{Fmt(fps, "F0")},\\"time_scale\\":{Fmt(timeScale)}}}"
                + "}";

            using var req = new UnityWebRequest($"{sidecarUrl}/api/captures/ingest-media", "POST");
            req.uploadHandler = new UploadHandlerRaw(pngBytes);
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "image/png");
            req.SetRequestHeader("X-Mise-Filename", $"{SanitizeFileStem(namePrefix)}.png");
            req.SetRequestHeader("X-Mise-Project", projectSlug);
            req.SetRequestHeader("X-Mise-Meta", Uri.EscapeDataString(metaJson));
            req.timeout = 8;
            yield return req.SendWebRequest();

            if (req.result != UnityWebRequest.Result.Success)
            {
                Debug.LogWarning($"[MiseBridge] Capture upload failed ({req.responseCode}): {req.error} {req.downloadHandler?.text}");
            }
            else
            {
                Debug.Log($"[MiseBridge] Captured {namePrefix} ({pngBytes.Length / 1024} KB) -> Mise Maker");
            }
            _capturing = false;
        }

        private void FlushPerfBatch()
        {
            var sb = new StringBuilder(1024);
            string sceneName = GetSafeSceneName();
            sb.Append("{\\"project\\":\\"").Append(Escape(projectSlug))
              .Append("\\",\\"engine\\":\\"Unity ").Append(Escape(Application.unityVersion))
              .Append("\\",\\"scene\\":\\"").Append(Escape(sceneName))
              .Append("\\",\\"frames\\":[");
            for (int i = 0; i < _frameBatch.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("{\\"frame_ms\\":").Append(Fmt(_frameBatch[i])).Append('}');
            }
            sb.Append("]}");
            _frameBatch.Clear();
            StartCoroutine(PostJson($"{sidecarUrl}/api/perf/ingest", sb.ToString()));
        }

        private void HandleUnityLog(string condition, string stackTrace, LogType type)
        {
            if (type != LogType.Error && type != LogType.Exception && type != LogType.Assert) return;
            string json = "{\\"entries\\":[{\\"level\\":\\"error\\",\\"source\\":\\"unity\\","
                + $"\\"message\\":\\"{Escape(condition)}\\","
                + $"\\"stack\\":\\"{Escape(stackTrace)}\\""
                + "}]}";
            StartCoroutine(PostJson($"{sidecarUrl}/api/game/logs/ingest", json));
        }

        private static IEnumerator PostJson(string url, string json)
        {
            using var req = new UnityWebRequest(url, "POST");
            byte[] body = Encoding.UTF8.GetBytes(json);
            req.uploadHandler = new UploadHandlerRaw(body);
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "application/json");
            req.timeout = 4;
            yield return req.SendWebRequest();
        }

        private static string Fmt(float v, string fmt = "F2")
        {
            return float.IsNaN(v) || float.IsInfinity(v)
                ? "0"
                : v.ToString(fmt, CultureInfo.InvariantCulture);
        }

        private static string SanitizeFileStem(string raw)
        {
            var sb = new StringBuilder(raw.Length);
            foreach (char c in raw)
            {
                sb.Append((char.IsLetterOrDigit(c) || c == '_' || c == '-') ? c : '_');
            }
            string s = sb.ToString().Trim('_');
            return string.IsNullOrEmpty(s) ? "unity_capture" : s;
        }

        private static string Escape(string s)
        {
            return (s ?? string.Empty)
                .Replace("\\\\", "\\\\\\\\")
                .Replace("\\"", "\\\\\\"")
                .Replace("\\n", "\\\\n")
                .Replace("\\r", "");
        }
    }
}
#endif
`;
}

export function buildMiseTuningSyncCs(dataDir = 'Assets/StreamingAssets'): string {
  const cleanDir = escapeCSharpString((dataDir || 'Assets/StreamingAssets').replace(/\\/g, '/').replace(/\/+$/, ''));
  return `#if UNITY_EDITOR
using System;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace MiseMaker.Editor
{
    /// <summary>
    /// Automatic two-way ScriptableObject <-> JSON mirror for Mise Maker's Tuning tab.
    /// - JSON edited in Mise Maker -> auto-updates the matching ScriptableObject via FromJsonOverwrite (preserves .meta GUIDs).
    /// - ScriptableObject edited & saved in Unity Inspector -> auto-exports updated JSON to ${cleanDir}/.
    /// - Initial bulk export: Mise Maker -> Export ScriptableObjects to JSON.
    /// </summary>
    public sealed class MiseTuningSync : AssetPostprocessor
    {
        internal const string MirrorFolder = "${cleanDir}";
        internal const string SourceDataFolder = "Assets/Data";
        private static bool _syncing;

        [MenuItem("Mise Maker/Export ScriptableObjects to JSON")]
        public static void ExportAll()
        {
            Directory.CreateDirectory(MirrorFolder);
            string[] searchFolders = AssetDatabase.IsValidFolder(SourceDataFolder)
                ? new[] { SourceDataFolder }
                : new[] { "Assets" };

            int exported = 0;
            foreach (var guid in AssetDatabase.FindAssets("t:ScriptableObject", searchFolders))
            {
                var assetPath = AssetDatabase.GUIDToAssetPath(guid);
                if (ExportSingleAsset(assetPath, forceCreate: true))
                {
                    exported++;
                }
            }
            AssetDatabase.Refresh();
            Debug.Log($"[MiseMaker] Exported {exported} ScriptableObject(s) to {MirrorFolder}/");
        }

        internal static bool ExportSingleAsset(string assetPath, bool forceCreate)
        {
            if (string.IsNullOrEmpty(assetPath) || !assetPath.EndsWith(".asset", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            var so = AssetDatabase.LoadAssetAtPath<ScriptableObject>(assetPath);
            if (so == null) return false;

            string jsonPath = Path.Combine(MirrorFolder, $"{so.name}.json");
            bool inSourceFolder = assetPath.StartsWith(SourceDataFolder + "/", StringComparison.OrdinalIgnoreCase);
            if (!forceCreate && !inSourceFolder && !File.Exists(jsonPath))
            {
                return false;
            }

            string nextJson = EditorJsonUtility.ToJson(so, true) + "\\n";
            if (File.Exists(jsonPath))
            {
                string prevJson = File.ReadAllText(jsonPath);
                if (prevJson.Trim() == nextJson.Trim()) return false;
            }

            Directory.CreateDirectory(MirrorFolder);
            string tmpPath = jsonPath + ".tmp";
            File.WriteAllText(tmpPath, nextJson);
            if (File.Exists(jsonPath)) File.Delete(jsonPath);
            File.Move(tmpPath, jsonPath);
            return true;
        }

        private static void OnPostprocessAllAssets(
            string[] importedAssets,
            string[] deletedAssets,
            string[] movedAssets,
            string[] movedFromAssetPaths)
        {
            if (_syncing) return;
            _syncing = true;
            try
            {
                bool dirtyAssets = false;
                bool wroteJson = false;
                string[] searchFolders = AssetDatabase.IsValidFolder(SourceDataFolder)
                    ? new[] { SourceDataFolder }
                    : new[] { "Assets" };

                foreach (var assetPath in importedAssets)
                {
                    // Direction 1: Mise Maker / Agent edited JSON -> update Unity ScriptableObject in-place
                    if (assetPath.StartsWith(MirrorFolder + "/", StringComparison.OrdinalIgnoreCase) &&
                        assetPath.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
                    {
                        var stem = Path.GetFileNameWithoutExtension(assetPath);
                        var guids = AssetDatabase.FindAssets($"{stem} t:ScriptableObject", searchFolders);
                        if (guids.Length == 0) continue;

                        ScriptableObject so = null;
                        foreach (var g in guids)
                        {
                            var candPath = AssetDatabase.GUIDToAssetPath(g);
                            var cand = AssetDatabase.LoadAssetAtPath<ScriptableObject>(candPath);
                            if (cand != null && string.Equals(cand.name, stem, StringComparison.OrdinalIgnoreCase))
                            {
                                so = cand;
                                break;
                            }
                        }
                        if (so == null) continue;

                        string nextJson = File.ReadAllText(assetPath);
                        string prevJson = EditorJsonUtility.ToJson(so, true);
                        if (nextJson.Trim() == prevJson.Trim()) continue;

                        EditorJsonUtility.FromJsonOverwrite(nextJson, so);
                        EditorUtility.SetDirty(so);
                        dirtyAssets = true;
                    }
                    // Direction 2: ScriptableObject .asset re-imported -> mirror back to JSON
                    else if (assetPath.EndsWith(".asset", StringComparison.OrdinalIgnoreCase))
                    {
                        if (ExportSingleAsset(assetPath, forceCreate: false))
                        {
                            wroteJson = true;
                        }
                    }
                }

                if (dirtyAssets) AssetDatabase.SaveAssets();
                if (wroteJson) EditorApplication.delayCall += () => AssetDatabase.Refresh();
            }
            finally
            {
                _syncing = false;
            }
        }
    }

    /// <summary>
    /// Automatically mirrors Inspector edits to JSON the moment you press Save (Cmd+S / Ctrl+S) in Unity.
    /// </summary>
    public sealed class MiseTuningSaveHook : AssetModificationProcessor
    {
        private static string[] OnWillSaveAssets(string[] paths)
        {
            if (paths == null || paths.Length == 0) return paths;
            foreach (var p in paths)
            {
                if (!p.EndsWith(".asset", StringComparison.OrdinalIgnoreCase)) continue;
                string capturedPath = p;
                EditorApplication.delayCall += () =>
                {
                    if (MiseTuningSync.ExportSingleAsset(capturedPath, forceCreate: false))
                    {
                        AssetDatabase.Refresh();
                    }
                };
            }
            return paths;
        }
    }
}
#endif
`;
}

export function scaffoldUnityScripts(
  gameDir: string,
  opts: {
    projectSlug: string;
    dataDir?: string;
    apiPort?: number;
    bridge?: boolean;
    tuningSync?: boolean;
    overwrite?: boolean;
  }
): { ok: true; created: string[]; skipped: string[] } {
  const created: string[] = [];
  const skipped: string[] = [];
  const wantBridge = opts.bridge !== false;
  const wantTuning = Boolean(opts.tuningSync);
  const overwrite = Boolean(opts.overwrite);

  const writeScript = (rel: string, content: string) => {
    const abs = path.join(gameDir, rel);
    if (fs.existsSync(abs) && !overwrite) {
      skipped.push(rel);
      return;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.tmp`;
    fs.writeFileSync(tmp, content, 'utf-8');
    fs.renameSync(tmp, abs);
    created.push(rel);
  };

  if (wantBridge) {
    writeScript('Assets/MiseMaker/MiseBridge.cs', buildMiseBridgeCs(opts.projectSlug, opts.apiPort ?? 4174));
  }
  if (wantTuning) {
    writeScript(
      'Assets/MiseMaker/Editor/MiseTuningSync.cs',
      buildMiseTuningSyncCs(opts.dataDir || 'Assets/StreamingAssets')
    );
  }

  return { ok: true, created, skipped };
}

export function scaffoldUnityScriptsForContext(
  ctx: ResolvedStudioContext,
  opts: { bridge?: boolean; tuningSync?: boolean; overwrite?: boolean } = {}
): { ok: true; created: string[]; skipped: string[] } {
  return scaffoldUnityScripts(ctx.gameDir, {
    projectSlug: ctx.config.project,
    dataDir: ctx.config.dataDir,
    apiPort: ctx.apiPort,
    ...opts,
  });
}
